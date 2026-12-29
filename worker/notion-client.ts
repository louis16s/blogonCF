/** Typed, bounded access to the Notion API. */
/* eslint-disable @typescript-eslint/no-explicit-any -- Notion responses are normalized at the gateway boundary. */

const NOTION_VERSION = "2026-03-11";

const NOTION_REQUEST_TIMEOUT_MS = 8_000;
const NOTION_MAX_ATTEMPTS = 2;
const NOTION_MAX_RETRY_DELAY_MS = 3_000;
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504, 529]);

export class NotionBackoffError extends Error {
  constructor(status: number, readonly retryAfter: number) {
    super(`Notion ${status}: retry after ${retryAfter}s`);
  }
}

export type NotionEnvironment = { NOTION_TOKEN?: string };

export async function notionFetch(env: NotionEnvironment, path: string, init: RequestInit = {}): Promise<any> {
  if (!env.NOTION_TOKEN) throw new Error("Notion connection is not configured");

  const route = path.split("?", 1)[0];
  const expectsList = route.endsWith("/query") || route.endsWith("/children") || route === "/search";

  const headers = new Headers(init.headers);
  headers.set("authorization", `Bearer ${env.NOTION_TOKEN}`);
  headers.set("notion-version", NOTION_VERSION);
  if (!headers.has("content-type")) headers.set("content-type", "application/json");
  const requestHeaders = Object.fromEntries(headers);

  for (let attempt = 0; attempt < NOTION_MAX_ATTEMPTS; attempt++) {
    init.signal?.throwIfAborted();
    const timeout = AbortSignal.timeout(NOTION_REQUEST_TIMEOUT_MS);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    let delay = 300 * (2 ** attempt) + Math.floor(Math.random() * 120);
    const lastAttempt = attempt === NOTION_MAX_ATTEMPTS - 1;
    let failure: unknown;

    let retryable = true;
    try {
      const response = await fetch(`https://api.notion.com/v1${path}`, { ...init, headers: requestHeaders, signal });
      if (response.ok) {
        const payload = await response.json();
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          throw new TypeError("Invalid response from Notion");
        }
        if (expectsList && (
          !Array.isArray(payload.results)
          || (payload.has_more && !normalizeNotionCursor(payload.next_cursor))
        )) {
          throw new TypeError("Invalid list response from Notion");
        }
        return payload;
      }

      const payload = await response.json().catch(() => ({}));
      retryable = RETRYABLE_STATUS.has(response.status);
      const backoff = response.status === 429 || response.status === 529;
      delay = retryDelay(response.headers.get("retry-after"))
        ?? (backoff ? retryDelay(String(payload?.additional_data?.retry_after ?? "")) ?? 1000 : delay);
      failure = backoff
        ? new NotionBackoffError(response.status, Math.max(1, Math.ceil(delay / 1000)))
        : new Error(`Notion ${response.status}: ${safeNotionMessage(payload)}`);
    } catch (reason) {
      failure = reason instanceof DOMException && reason.name === "TimeoutError"
        ? new Error("Notion request timed out")
        : reason;
    }

    init.signal?.throwIfAborted();
    if (!retryable || lastAttempt || delay > NOTION_MAX_RETRY_DELAY_MS) throw failure;
    await waitBeforeRetry(delay, init.signal);
  }
  throw new Error("Notion request failed after retries");
}

export function normalizeNotionId(value: unknown): string {
  if (typeof value !== "string") return "";
  const compact = value.replaceAll("-", "").toLocaleLowerCase();
  if (!/^[a-f0-9]{32}$/.test(compact)) return "";
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}

export function normalizeNotionCursor(value: unknown): string {
  if (value == null || value === "") return "";
  if (typeof value !== "string" || value.length > 256 || !/^[A-Za-z0-9_-]+$/.test(value)) return "";
  return value;
}

export function richText(value: any): string {
  return Array.isArray(value)
    ? value.map((item) => item?.plain_text || item?.text?.content || "").join("")
    : typeof value === "string" ? value : "";
}

export function title(property: any): string {
  return richText(property?.title);
}

export function plain(property: any): string {
  return richText(property?.rich_text || property?.title || property);
}

function safeNotionMessage(payload: unknown): string {
  if (!payload || typeof payload !== "object") return "request failed";
  const message = (payload as { message?: unknown }).message;
  return typeof message === "string" ? message.replace(/[\r\n\u0000-\u001f\u007f]+/g, " ").slice(0, 240) : "request failed";
}

export function retryDelay(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

export async function waitBeforeRetry(delay: number, signal?: AbortSignal | null): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, delay);
    function abort() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", abort, { once: true });
  });
}
