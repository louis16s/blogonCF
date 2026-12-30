/** Batched page metadata reads for child-page titles and emoji. */
/* eslint-disable @typescript-eslint/no-explicit-any -- Raw pages stay inside the Notion gateway. */

import { normalizeNotionCursor, normalizeNotionId, NotionBackoffError, notionFetch, type NotionEnvironment } from "./notion-client";

const CACHE_TTL_MS = 10 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const pageCache = new Map<string, { expiresAt: number; page: any }>();

export async function readNotionPageMetadata(env: NotionEnvironment, pageIds: string[]): Promise<Map<string, any | null>> {
  const requested = [...new Set(pageIds.map(normalizeNotionId).filter(Boolean))];
  const result = new Map<string, any | null>();
  if (!env.NOTION_TOKEN) return new Map(requested.map((id) => [id, null]));
  const cacheKey = (id: string) => JSON.stringify([env.NOTION_TOKEN, id]);
  const missing: string[] = [];
  const now = Date.now();

  for (const pageId of requested) {
    const cached = pageCache.get(cacheKey(pageId));
    if (cached && cached.expiresAt > now) result.set(pageId, cached.page);
    else missing.push(pageId);
  }

  // Optional titles and emoji must not fan out into one request per page
  // when Notion has already instructed the caller to back off.
  let throttled = false;
  if (missing.length >= 3) {
    try { await fillFromSearch(env, new Set(missing), result); }
    catch (reason) { throttled = reason instanceof NotionBackoffError; }
  }
  const unresolved = missing.filter((pageId) => !result.has(pageId));
  await mapWithConcurrency(unresolved, 2, async (pageId) => {
    if (throttled) { result.set(pageId, null); return; }
    try {
      const page = await notionFetch(env, `/pages/${pageId}`);
      result.set(pageId, page.object === "page" && normalizeNotionId(page.id) === pageId ? page : null);
    } catch (reason) {
      if (reason instanceof NotionBackoffError) throttled = true;
      result.set(pageId, null);
    }
  });

  for (const pageId of missing) {
    const page = result.get(pageId);
    if (page) remember(cacheKey(pageId), page);
  }
  return result;
}

async function fillFromSearch(env: NotionEnvironment, wanted: Set<string>, result: Map<string, any | null>): Promise<void> {
  const seenCursors = new Set<string>();
  let cursor = "";
  for (let page = 0; page < 5 && wanted.size; page++) {
    const payload = await notionFetch(env, "/search", {
      method: "POST",
      body: JSON.stringify({
        filter: { property: "object", value: "page" },
        page_size: 100,
        ...(cursor ? { start_cursor: cursor } : {}),
      }),
    });
    for (const item of payload.results) {
      if (item?.object !== "page") continue;
      const pageId = normalizeNotionId(item?.id);
      if (wanted.delete(pageId)) result.set(pageId, item);
    }
    cursor = payload.has_more ? normalizeNotionCursor(payload.next_cursor) : "";
    if (!cursor || seenCursors.has(cursor)) return;
    seenCursors.add(cursor);
  }
}

function remember(key: string, page: any): void {
  pageCache.delete(key);
  pageCache.set(key, { page, expiresAt: Date.now() + CACHE_TTL_MS });
  while (pageCache.size > MAX_CACHE_ENTRIES) {
    const oldest = pageCache.keys().next().value;
    if (oldest === undefined) break;
    pageCache.delete(oldest);
  }
}

async function mapWithConcurrency<T>(items: T[], concurrency: number, mapper: (item: T) => Promise<void>): Promise<void> {
  let nextIndex = 0;
  const run = async () => {
    while (nextIndex < items.length) await mapper(items[nextIndex++]);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
}
