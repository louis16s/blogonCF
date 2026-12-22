"use client";

import { ArrowLeft, ArrowRight, ArrowSquareOut, CaretRight, Eye, EyeSlash, FileText, LockKey, Rss } from "@phosphor-icons/react";
import { FormEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChildDatabase, ChildPage, ContentBlock, Post, SiteConfig } from "../data/types";
import { withoutHiddenNotionBlocks } from "../../shared/contentVisibility.js";
import { useArticleToc } from "./ArticleTocContext";
import { whenNearViewport } from "./whenNearViewport";
import { loadLinkPreview, type LinkPreview } from "./linkPreviewClient";
import { videoEmbedUrl } from "../../shared/videoEmbed.js";

type ArticleClientProps = {
  slug: string;
  contentKind?: "post" | "page";
  initialPost?: Post;
  initialBlocks?: ContentBlock[];
  initialHeadings?: TocItem[];
  initialHeadingsPending?: boolean;
  initialNextCursor?: string;
  initialLocked?: boolean;
  initialFetched?: boolean;
  initialError?: string;
  initialTruncated?: boolean;
  siteConfig?: SiteConfig;
};

type ExternalFeed = { url: string; title: string; source: string; items: Array<{ id: string; title: string; url: string; published: string; summary: string }> };

function abortableDelay(delay: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = window.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delay);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function requestChildPage(endpoint: string, payload: Record<string, unknown>, signal: AbortSignal): Promise<ChildPage> {
  const send = (body: Record<string, unknown>) => fetch(endpoint, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  let response = await send(payload);
  let data = await response.json();
  if (response.status === 404 && Array.isArray(payload.trail) && payload.trail.length) {
    response = await send({ ...payload, trail: [] });
    data = await response.json();
  }
  if (!response.ok) throw new Error(response.status === 403 ? "解锁会话已失效，请刷新页面后重新输入密码" : data.error || "子页面读取失败");
  return data.child;
}

async function requestChildHeadings(endpoint: string, payload: Record<string, unknown>, signal: AbortSignal): Promise<TocItem[]> {
  // Heading indexes are built incrementally on the Worker. Avoid a tight
  // request loop while D1 resumes the job. The Worker checkpoints progress
  // after each bounded batch, so allow enough polls for large nested pages
  // while keeping the number of extra invocations finite.
  for (let attempt = 0; attempt < 12; attempt++) {
    const response = await fetch(`${endpoint}?headings=1`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal });
    const data = await response.json();
    if (response.status === 202) {
      const retryAfter = Number(response.headers.get("retry-after"));
      const delay = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(4000, retryAfter * 1000)
        : Math.min(4000, 250 * 2 ** attempt);
      await abortableDelay(delay, signal);
      continue;
    }
    if (!response.ok) throw new Error(data.error || "目录暂时无法读取");
    return Array.isArray(data.child?.headings) ? data.child.headings : [];
  }
  throw new Error("目录仍在建立，请稍后重新打开此页面");
}

function scrollToArticleStart() {
  window.requestAnimationFrame(() => {
    const article = document.querySelector<HTMLElement>(".article-shell article");
    if (!article) return;
    const top = Math.max(0, article.getBoundingClientRect().top + window.scrollY - 18);
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top, behavior: reducedMotion ? "auto" : "smooth" });
  });
}

// Commit a cursor only after a successful response. A failed request remains
// retryable; a self-loop or longer cycle cannot restart automatic pagination.
function recordContinuationCursor(seen: Set<string>, cursor: string, nextCursor?: string | null) {
  if (seen.has(cursor) || nextCursor === cursor || (nextCursor && seen.has(nextCursor))) {
    throw new Error("内容分页没有前进，请稍后重试。");
  }
  seen.add(cursor);
}

function childContinuationSet(seen: Map<string, Set<string>>, id: string): Set<string> {
  let page = seen.get(id);
  if (!page) { page = new Set(); seen.set(id, page); }
  return page;
}

export function ArticleClient({ slug, contentKind = "post", initialPost, initialBlocks = [], initialHeadings = [], initialHeadingsPending = false, initialNextCursor, initialLocked = false, initialFetched = false, initialError = "", initialTruncated = false, siteConfig }: ArticleClientProps) {
  const articleToc = useArticleToc();
  const [post, setPost] = useState<Post | undefined>(initialPost);
  const [blocks, setBlocks] = useState<ContentBlock[]>(initialBlocks);
  const [headings, setHeadings] = useState<TocItem[]>(initialHeadings);
  const [locked, setLocked] = useState(initialLocked);
  const [loading, setLoading] = useState(!initialFetched);
  const [error, setError] = useState(initialError);
  const [truncated, setTruncated] = useState(initialTruncated);
  const [nextCursor, setNextCursor] = useState(initialNextCursor);
  const [continuationLoading, setContinuationLoading] = useState(false);
  const [continuationError, setContinuationError] = useState("");
  const [headingsPending, setHeadingsPending] = useState(initialHeadingsPending);
  const [headingsError, setHeadingsError] = useState(false);
  const [childTrail, setChildTrail] = useState<ChildPage[]>([]);
  const [childOpening, setChildOpening] = useState(false);
  const [childContinuationLoading, setChildContinuationLoading] = useState(false);
  const [childContinuationError, setChildContinuationError] = useState("");
  const [childError, setChildError] = useState("");
  const [feeds, setFeeds] = useState<ExternalFeed[]>([]);
  const [feedsLoading, setFeedsLoading] = useState(false);
  const retryVersion = articleToc?.retryVersion ?? 0;
  const childIdRef = useRef("");
  const childTrailRef = useRef<ChildPage[]>([]);
  const childRequestRef = useRef<AbortController | null>(null);
  const childHeadingRequestRef = useRef<AbortController | null>(null);
  const pendingHeadingIdRef = useRef("");
  const handledTocRetryRef = useRef(retryVersion);
  const nextCursorRef = useRef(initialNextCursor);
  const continuationLoadedRef = useRef(false);
  const rootCursorsRef = useRef(new Set<string>());
  const childCursorsRef = useRef(new Map<string, Set<string>>());
  const contentEndpoint = contentKind === "page" ? "/api/content/page" : "/api/content/post";
  const childEndpoint = contentKind === "page" ? "/api/content/page-child" : "/api/content/child";
  const setTocHeadings = articleToc?.setHeadings;
  const setTocStatus = articleToc?.setStatus;
  const setPendingHeadingId = articleToc?.setPendingHeadingId;
  const setRootCursor = useCallback((cursor?: string) => {
    nextCursorRef.current = cursor;
    setNextCursor(cursor);
  }, []);

  useEffect(() => {
    rootCursorsRef.current.clear();
    childCursorsRef.current.clear();
  }, [slug, contentKind]);

  useEffect(() => {
    const activeChild = childTrail.at(-1);
    if (activeChild) setTocHeadings?.(activeChild.headings || []);
    else {
      setTocHeadings?.(headings);
      setTocStatus?.(headingsPending ? "loading" : headingsError ? "error" : "ready");
    }
  }, [childTrail, headings, headingsError, headingsPending, setTocHeadings, setTocStatus]);

  useEffect(() => {
    if (!headingsPending || locked || childTrail.length > 0) return;
    const controller = new AbortController();
    const read = async () => {
      for (let attempt = 0; attempt < 12; attempt++) {
        const response = await fetch(`${contentEndpoint}/${encodeURIComponent(slug)}?headings=1`, { credentials: "same-origin", signal: controller.signal });
        const data = await response.json();
        if (response.status === 202) {
          const seconds = Number(response.headers.get("retry-after"));
          await abortableDelay(Number.isFinite(seconds) && seconds > 0 ? Math.min(4000, seconds * 1000) : Math.min(4000, 250 * 2 ** attempt), controller.signal);
          continue;
        }
        if (!response.ok) throw new Error(data.error || "目录暂时无法读取");
        setHeadings(Array.isArray(data.headings) ? data.headings : []);
        setHeadingsPending(false);
        return;
      }
      throw new Error("目录仍在建立，请稍后刷新重试");
    };
    void read().catch(() => {
      if (!controller.signal.aborted) { setHeadingsPending(false); setHeadingsError(true); setTocStatus?.("error"); }
    });
    return () => controller.abort();
  }, [childTrail.length, contentEndpoint, headingsPending, locked, setTocStatus, slug]);

  useEffect(() => {
    if (retryVersion === handledTocRetryRef.current) return;
    handledTocRetryRef.current = retryVersion;
    setError("");
    const activeChild = childTrailRef.current.at(-1);
    if (!activeChild) {
      setHeadingsError(false);
      setHeadingsPending(true);
      return;
    }

    childHeadingRequestRef.current?.abort();
    const controller = new AbortController();
    childHeadingRequestRef.current = controller;
    setChildError("");
    setTocStatus?.("loading");
    void requestChildHeadings(childEndpoint, {
      slug,
      pageId: activeChild.id,
      accessSignature: activeChild.accessSignature,
      trail: childTrailRef.current.slice(0, -1).map((item) => item.id),
    }, controller.signal).then((fullHeadings) => {
      setChildTrail((current) => {
        const index = current.findIndex((item) => item.id === activeChild.id);
        if (index < 0) return current;
        const next = [...current];
        next[index] = { ...next[index], headings: fullHeadings };
        childTrailRef.current = next;
        return next;
      });
      setTocStatus?.("ready");
    }).catch((reason) => {
      if (reason.name !== "AbortError") { setChildError(reason.message || "目录暂时无法读取"); setTocStatus?.("error"); }
    }).finally(() => {
      if (childHeadingRequestRef.current === controller) childHeadingRequestRef.current = null;
    });
    return () => controller.abort();
  }, [childEndpoint, retryVersion, setTocStatus, slug]);

  const navigateToHeading = useCallback(async (id: string) => {
    pendingHeadingIdRef.current = id;
    setPendingHeadingId?.(id);
    const finishNavigation = () => {
      if (pendingHeadingIdRef.current !== id) return;
      pendingHeadingIdRef.current = "";
      setPendingHeadingId?.("");
    };
    const findAndScroll = () => {
      const target = document.getElementById(id);
      if (!target) return false;
      const url = new URL(window.location.href);
      url.hash = id;
      window.history.replaceState(window.history.state, "", url);
      target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" });
      finishNavigation();
      return true;
    };
    const findAfterRender = async () => {
      for (let frame = 0; frame < 4; frame++) {
        if (findAndScroll()) return true;
        await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
      }
      return findAndScroll();
    };
    if (findAndScroll() || childRequestRef.current || continuationLoading) return;
    const activeChild = childTrailRef.current.at(-1);
    if (activeChild) {
      const controller = new AbortController();
      childRequestRef.current = controller;
      setChildContinuationError("");
      setChildContinuationLoading(true);
      let current = activeChild;
      try {
        while (!findAndScroll() && current.nextCursor) {
          const cursor = current.nextCursor;
          const page = await requestChildPage(childEndpoint, { slug, pageId: current.id, accessSignature: current.accessSignature, trail: childTrailRef.current.map((item) => item.id), cursor }, controller.signal);
          recordContinuationCursor(childContinuationSet(childCursorsRef.current, current.id), cursor, page.nextCursor);
          current = { ...current, blocks: [...current.blocks, ...page.blocks], nextCursor: page.nextCursor, truncated: Boolean(current.truncated || page.truncated) };
          const index = childTrailRef.current.findIndex((item) => item.id === current.id);
          if (index < 0) break;
          const next = [...childTrailRef.current];
          next[index] = current;
          childTrailRef.current = next;
          setChildTrail(next);
          if (await findAfterRender()) break;
        }
        if (!await findAfterRender() && !current.nextCursor) {
          finishNavigation();
          setChildError("目录标题已从 Notion 更新，请重新打开这篇文章");
        }
      } catch (reason) {
        if (reason instanceof Error && reason.name !== "AbortError") {
          finishNavigation();
          setChildContinuationError(reason.message || "章节暂时无法定位");
        }
      } finally {
        if (childRequestRef.current === controller) childRequestRef.current = null;
        setChildContinuationLoading(false);
      }
      return;
    }
    setContinuationError("");
    setContinuationLoading(true);
    try {
      while (!findAndScroll() && nextCursorRef.current) {
        const cursor = nextCursorRef.current;
        const endpoint = `${contentEndpoint}/${encodeURIComponent(slug)}?cursor=${encodeURIComponent(cursor)}`;
        const response = await fetch(endpoint, { credentials: "same-origin", cache: "no-store" });
        const data = await response.json();
        if (!response.ok || data.locked) throw new Error(data.error || "后续内容暂时无法读取");
        recordContinuationCursor(rootCursorsRef.current, cursor, data.nextCursor);
        continuationLoadedRef.current = true;
        setBlocks((currentBlocks) => [...currentBlocks, ...(data.blocks || [])]);
        setRootCursor(data.nextCursor);
        setTruncated((currentTruncated) => Boolean(currentTruncated || data.truncated));
        if (await findAfterRender()) break;
      }
      if (!await findAfterRender() && !nextCursorRef.current) {
        finishNavigation();
        setError("目录标题已从 Notion 更新，请刷新后重试");
      }
    } catch (reason) {
      if (reason instanceof Error && reason.name !== "AbortError") {
        finishNavigation();
        setContinuationError(reason.message || "章节暂时无法定位");
      }
    } finally {
      setContinuationLoading(false);
    }
  }, [childEndpoint, contentEndpoint, continuationLoading, setPendingHeadingId, setRootCursor, slug]);

  // Auto-prefetch and TOC navigation share the same continuation channel. If
  // a click arrives while a chunk is in flight, keep it queued and resume as
  // soon as that request commits instead of silently discarding the click.
  useEffect(() => {
    const id = pendingHeadingIdRef.current;
    if (!id || childRequestRef.current || childOpening || childContinuationLoading || continuationLoading) return;
    const frame = window.requestAnimationFrame(() => { void navigateToHeading(id); });
    return () => window.cancelAnimationFrame(frame);
  }, [childContinuationLoading, childOpening, childTrail, continuationLoading, navigateToHeading, nextCursor]);

  useEffect(() => {
    const onNavigate = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (id) void navigateToHeading(id);
    };
    window.addEventListener("article-toc:navigate", onNavigate);
    return () => window.removeEventListener("article-toc:navigate", onNavigate);
  }, [navigateToHeading]);

  const loadChild = useCallback((pageId: string, accessSignature?: string, updateHistory = true, authorizedTrail?: string[]) => {
    pendingHeadingIdRef.current = "";
    setPendingHeadingId?.("");
    childRequestRef.current?.abort();
    childHeadingRequestRef.current?.abort();
    const controller = new AbortController();
    childRequestRef.current = controller;
    setChildOpening(true); setChildContinuationLoading(false); setChildContinuationError(""); setChildError("");
    scrollToArticleStart();
    const requestTrail = authorizedTrail || childTrailRef.current.map((item) => item.id);
    requestChildPage(childEndpoint, { slug, pageId, accessSignature, trail: requestTrail }, controller.signal)
      .then((child) => {
        childCursorsRef.current.delete(child.id);
        childIdRef.current = child.id;
        setChildTrail((current) => {
          const previous = current.findIndex((item) => item.id === child.id);
          const next = previous >= 0 ? current.slice(0, previous + 1) : [...current, child];
          childTrailRef.current = next;
          return next;
        });
        if (updateHistory) {
          const url = new URL(window.location.href);
          url.searchParams.delete("child");
          for (const id of [...requestTrail, child.id]) url.searchParams.append("child", id);
          window.history.pushState({ children: [...requestTrail, child.id] }, "", url);
        }
        // The TOC is always fetched independently. A page can be truncated by
        // deeply nested blocks even when its top-level nextCursor is empty.
        const headingController = new AbortController();
        childHeadingRequestRef.current = headingController;
        void requestChildHeadings(childEndpoint, { slug, pageId: child.id, accessSignature: child.accessSignature, trail: childTrailRef.current.map((item) => item.id) }, headingController.signal)
          .then((fullHeadings) => {
            setChildTrail((current) => {
              const index = current.findIndex((item) => item.id === child.id);
              if (index < 0) return current;
              const next = [...current];
              next[index] = { ...next[index], headings: fullHeadings };
              childTrailRef.current = next;
              return next;
            });
            setTocStatus?.("ready");
          })
          .catch((reason) => {
            if (reason.name !== "AbortError") {
              setChildError(reason.message || "目录暂时无法读取");
              setTocStatus?.("error");
            }
          })
          .finally(() => { if (childHeadingRequestRef.current === headingController) childHeadingRequestRef.current = null; });
        setTocStatus?.("loading");
      })
      .catch((reason) => { if (reason.name !== "AbortError") setChildError(reason.message || "子页面暂时无法读取"); })
      .finally(() => {
        if (childRequestRef.current === controller) {
          childRequestRef.current = null;
          setChildOpening(false);
        }
      });
  }, [childEndpoint, setPendingHeadingId, setTocStatus, slug]);

  const restoreChildPath = useCallback((pageIds: string[]) => {
    childRequestRef.current?.abort();
    childHeadingRequestRef.current?.abort();
    const controller = new AbortController();
    childRequestRef.current = controller;
    setChildOpening(true);
    setChildError("");
    void (async () => {
      try {
        const restored: ChildPage[] = [];
        childCursorsRef.current.clear();
        for (let index = 0; index < pageIds.length; index++) {
          const pageId = pageIds[index];
          const child = await requestChildPage(childEndpoint, { slug, pageId, trail: pageIds.slice(0, index) }, controller.signal);
          restored.push(child);
        }
        const active = restored.at(-1);
        if (!active) return;
        childIdRef.current = active.id;
        childTrailRef.current = restored;
        setChildTrail(restored);
        setTocStatus?.("loading");
        const fullHeadings = await requestChildHeadings(childEndpoint, { slug, pageId: active.id, accessSignature: active.accessSignature, trail: pageIds.slice(0, -1) }, controller.signal);
        const completed = restored.map((item, index) => index === restored.length - 1 ? { ...item, headings: fullHeadings } : item);
        childTrailRef.current = completed;
        setChildTrail(completed);
        setTocStatus?.("ready");
      } catch (reason) {
        if (reason instanceof Error && reason.name !== "AbortError") {
          setChildError(reason.message || "子页面暂时无法读取");
          setTocStatus?.("error");
        }
      } finally {
        if (childRequestRef.current === controller) {
          childRequestRef.current = null;
          setChildOpening(false);
        }
      }
    })();
  }, [childEndpoint, setTocStatus, slug]);

  const loadMoreChild = useCallback(() => {
    const currentChild = childTrailRef.current.at(-1);
    if (!currentChild?.nextCursor || childRequestRef.current) return;
    const controller = new AbortController();
    childRequestRef.current = controller;
    setChildContinuationError("");
    setChildContinuationLoading(true);
    requestChildPage(childEndpoint, { slug, pageId: currentChild.id, accessSignature: currentChild.accessSignature, trail: childTrailRef.current.map((item) => item.id), cursor: currentChild.nextCursor }, controller.signal)
      .then((page) => {
        recordContinuationCursor(childContinuationSet(childCursorsRef.current, currentChild.id), currentChild.nextCursor!, page.nextCursor);
        setChildTrail((current) => {
        const index = current.findIndex((item) => item.id === page.id);
        if (index < 0) return current;
        const next = [...current];
        next[index] = { ...next[index], blocks: [...next[index].blocks, ...page.blocks], nextCursor: page.nextCursor, truncated: Boolean(next[index].truncated || page.truncated) };
        childTrailRef.current = next;
        return next;
        });
      })
      .catch((reason) => { if (reason.name !== "AbortError") setChildContinuationError(reason.message || "后续内容暂时无法读取"); })
      .finally(() => {
        if (childRequestRef.current === controller) {
          childRequestRef.current = null;
          setChildContinuationLoading(false);
        }
      });
  }, [childEndpoint, slug]);

  const loadMoreContent = useCallback(() => {
    if (!nextCursor || continuationLoading) return;
    setContinuationError("");
    setContinuationLoading(true);
    const separator = `${contentEndpoint}/${encodeURIComponent(slug)}`;
    fetch(`${separator}?cursor=${encodeURIComponent(nextCursor)}`, { credentials: "same-origin", cache: "default" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || data.locked) throw new Error(data.error || "后续内容暂时无法读取");
        recordContinuationCursor(rootCursorsRef.current, nextCursor, data.nextCursor);
        continuationLoadedRef.current = true;
        setBlocks((current) => [...current, ...(data.blocks || [])]);
        setRootCursor(data.nextCursor);
        setTruncated((current) => Boolean(current || data.truncated));
      })
      .catch((reason) => setContinuationError(reason.message || "后续内容暂时无法读取"))
      .finally(() => setContinuationLoading(false));
  }, [contentEndpoint, continuationLoading, nextCursor, setRootCursor, slug]);

  const load = (password?: string) => {
    setLoading(true); setError("");
    setContinuationError("");
    continuationLoadedRef.current = false;
    rootCursorsRef.current.clear();
    fetch(`${contentEndpoint}/${encodeURIComponent(slug)}`, password ? { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) } : { credentials: "same-origin" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "文章读取失败");
        if (password && !data.locked) {
          const verification = await fetch(`/api/content/unlock-session?slug=${encodeURIComponent(slug)}&kind=${contentKind}`, { credentials: "same-origin", cache: "no-store" });
          const verified = await verification.json();
          if (!verification.ok || !verified.unlocked) throw new Error("安全会话未能建立，请允许本站 Cookie 后重试");
          setPost(data.post); setLocked(Boolean(data.locked)); setBlocks(data.blocks || []); setHeadings(data.headings || []); setHeadingsPending(Boolean(data.headingsPending)); setHeadingsError(false); setRootCursor(data.nextCursor); setTruncated(Boolean(data.truncated));
          return;
        }
        setPost(data.post); setLocked(Boolean(data.locked)); setBlocks(data.blocks || []); setHeadings(data.headings || []); setHeadingsPending(Boolean(data.headingsPending)); setHeadingsError(false); setRootCursor(data.nextCursor); setTruncated(Boolean(data.truncated));
      })
      .catch((reason) => setError(reason.message || "文章暂时无法读取"))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    // SSR already loaded this article. Periodic refreshes caused open tabs to
    // repeatedly traverse Notion and could overwrite long-article state. The
    // scheduled snapshot handles updates; navigation/reload is explicit.
    if (initialFetched) return;
    const controller = new AbortController();
    fetch(`${contentEndpoint}/${encodeURIComponent(slug)}`, { signal: controller.signal, cache: "default", credentials: "same-origin" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "文章读取失败");
        setPost(data.post);
        setLocked(Boolean(data.locked));
        if (!continuationLoadedRef.current) {
          setBlocks(data.blocks || []);
          setHeadings(data.headings || []);
          setHeadingsPending(Boolean(data.headingsPending));
          setRootCursor(data.nextCursor);
        }
        setTruncated((current) => continuationLoadedRef.current ? Boolean(current || data.truncated) : Boolean(data.truncated));
        setError("");
      })
      .catch((reason) => {
        if (reason instanceof Error && reason.name !== "AbortError") setError("文章暂时无法读取，请刷新页面重试。");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [contentEndpoint, initialFetched, setRootCursor, slug]);

  useEffect(() => {
    const syncChildFromUrl = () => {
      const childIds = new URL(window.location.href).searchParams.getAll("child").filter(Boolean).slice(0, 8);
      const pageId = childIds.at(-1) || "";
      if (!pageId) { childIdRef.current = ""; childTrailRef.current = []; setChildTrail([]); setChildError(""); return; }
      if (!locked && post && childIdRef.current !== pageId) {
        const previous = childTrailRef.current.findIndex((item) => item.id === pageId);
        if (previous >= 0) {
          const next = childTrailRef.current.slice(0, previous + 1);
          childTrailRef.current = next;
          childIdRef.current = pageId;
          setChildTrail(next);
        } else if (childIds.length > 1) restoreChildPath(childIds);
        else loadChild(pageId, undefined, false);
      }
    };
    syncChildFromUrl();
    window.addEventListener("popstate", syncChildFromUrl);
    return () => window.removeEventListener("popstate", syncChildFromUrl);
  }, [locked, post, loadChild, restoreChildPath]);

  useEffect(() => () => {
    childRequestRef.current?.abort();
    childHeadingRequestRef.current?.abort();
  }, []);

  const isNewsPage = contentKind === "page" && /资讯|news|links/i.test(`${slug} ${post?.title || ""}`);
  const visibleBlocks = useMemo(() => isNewsPage ? withoutHiddenNotionBlocks(blocks) : blocks, [blocks, isNewsPage]);
  useEffect(() => {
    if (!isNewsPage || siteConfig?.rssEnabled === false) return;
    const controller = new AbortController();
    const loadingTimer = window.setTimeout(() => setFeedsLoading(true), 80);
    fetch(`/api/content/rss-feeds?slug=${encodeURIComponent(slug)}`, { signal: controller.signal })
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((data) => { if (!controller.signal.aborted) setFeeds(Array.isArray(data.feeds) ? data.feeds : []); })
      .catch(() => { if (!controller.signal.aborted) setFeeds([]); })
      .finally(() => { window.clearTimeout(loadingTimer); if (!controller.signal.aborted) setFeedsLoading(false); });
    return () => { window.clearTimeout(loadingTimer); controller.abort(); };
  }, [isNewsPage, siteConfig?.rssEnabled, slug]);

  const closeChild = () => {
    pendingHeadingIdRef.current = "";
    setPendingHeadingId?.("");
    childRequestRef.current?.abort();
    childHeadingRequestRef.current?.abort();
    childRequestRef.current = null;
    childHeadingRequestRef.current = null;
    setChildOpening(false);
    setChildTrail((current) => {
      const next = current.slice(0, -1);
      const url = new URL(window.location.href);
      const previous = next.at(-1);
      childIdRef.current = previous?.id || "";
      childTrailRef.current = next;
      url.searchParams.delete("child");
      for (const item of next) url.searchParams.append("child", item.id);
      window.history.replaceState(previous ? { children: next.map((item) => item.id) } : {}, "", url);
      return next;
    });
    setChildError("");
    setTocStatus?.("ready");
    scrollToArticleStart();
  };

  if (loading && !post) return <p className="article-state">正在从 Notion 读取{contentKind === "page" ? "页面" : "文章"}…</p>;
  if (!post) return <p className="article-state">{error || (contentKind === "page" ? "没有找到这个页面。" : "没有找到这篇文章。")}</p>;

  const activeChild = childTrail.at(-1);
  const isChildView = childOpening || Boolean(activeChild);

  return <>
    {!isChildView ? <header className="article-head">
      <p className="eyebrow">{contentKind === "page" ? "LOUIS16S · PAGE" : `${post.category} · ${post.date}`}</p>
      <div className="article-title-row">
        <h1>{contentKind === "page" && post.icon ? <span className="page-title-icon" aria-hidden>{post.icon}</span> : null}{post.title}</h1>
        {post.summary ? <p className="article-summary">{post.summary}</p> : null}
      </div>
      {post.tags.length ? <div className="tags">{post.tags.map((tag) => <span key={tag}>#{tag}</span>)}</div> : null}
    </header> : null}
    {locked ? <PasswordForm onSubmit={load} error={error} loading={loading} /> : childOpening ? <ChildLoading /> : activeChild ? <ChildDocument child={activeChild} parentTitle={childTrail.at(-2)?.title || post.title} onBack={closeChild} onOpenChild={loadChild} onLoadMore={loadMoreChild} continuationLoading={childContinuationLoading} continuationError={childContinuationError} error={childError} databaseContext={{ slug, contentKind, trail: childTrail.map((item) => item.id) }} breadcrumb={[post.title, ...childTrail.map((item) => item.title)]} /> : blocks.length ? <div className="notion-content"><Blocks blocks={visibleBlocks} onOpenChild={loadChild} databaseContext={{ slug, contentKind, trail: [] }} breadcrumb={[post.title]} />{isNewsPage && siteConfig?.rssEnabled !== false ? <ExternalRssFeeds feeds={feeds} loading={feedsLoading} /> : null}{truncated ? <ContentLimitNotice /> : null}{childError ? <p className="child-page-error" role="alert">{childError}</p> : null}<ContentPrefetchSentinel pending={Boolean(nextCursor)} loading={continuationLoading} error={continuationError} onLoad={loadMoreContent} /></div> : <div className="article-state"><p>{loading ? "正在同步正文…" : error || "正文需要配置 Notion 连接后显示。"}</p></div>}
  </>;
}

function ExternalRssFeeds({ feeds, loading }: { feeds: ExternalFeed[]; loading: boolean }) {
  if (loading) return <section className="external-feeds is-loading" aria-label="正在读取订阅" aria-busy="true"><div /><div /><div /></section>;
  if (!feeds.length) return null;
  return <section className="external-feeds" aria-labelledby="external-feeds-title">
    <header><p className="eyebrow"><Rss aria-hidden size={14} /> RSS READER</p><h2 id="external-feeds-title">订阅动态</h2></header>
    {feeds.flatMap((feed) => feed.items.map((item) => <a className="external-feed-item" key={item.id} href={item.url} target="_blank" rel="noreferrer"><span><small>{feed.title || feed.source}{item.published ? ` · ${formatFeedDate(item.published)}` : ""}</small><strong>{item.title}</strong>{item.summary ? <em>{item.summary}</em> : null}</span><ArrowSquareOut aria-hidden size={16} /></a>))}
  </section>;
}

function formatFeedDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "short", day: "numeric" }).format(date);
}

function ChildLoading() {
  return <section className="child-document child-document-loading" aria-busy="true" aria-label="正在读取子页面">
    <span className="child-loading-mark" aria-hidden><FileText size={20} /></span>
    <h2>正在展开页面</h2>
    <p>正在整理标题与正文，请稍候。</p>
    <div className="child-loading-lines" aria-hidden><span /><span /><span /></div>
  </section>;
}

type DatabaseContext = { slug: string; contentKind: "post" | "page"; trail: string[] };
type OpenChild = (pageId: string, accessSignature?: string, updateHistory?: boolean, authorizedTrail?: string[]) => void;

function ChildDocument({ child, parentTitle, onBack, onOpenChild, onLoadMore, continuationLoading, continuationError, error, databaseContext, breadcrumb }: { child: ChildPage; parentTitle: string; onBack: () => void; onOpenChild: OpenChild; onLoadMore: () => void; continuationLoading: boolean; continuationError: string; error: string; databaseContext: DatabaseContext; breadcrumb: string[] }) {
  return <section className="child-document" aria-labelledby={`child-${child.id}`}>
    <nav className="child-document-nav" aria-label="子页面导航">
      <button type="button" onClick={onBack} aria-label={`返回 ${parentTitle}`}>
        <span className="child-back-icon" aria-hidden><ArrowLeft size={17} /></span>
        <span><small>返回上一级</small><strong>{parentTitle}</strong></span>
      </button>
    </nav>
    <header className="child-document-head">
      {child.icon ? <span className="child-document-icon" aria-hidden>{child.icon}</span> : null}
      <h2 id={`child-${child.id}`}>{child.title}</h2>
    </header>
    <div className="child-document-body">
      <div className="notion-content"><Blocks blocks={child.blocks} onOpenChild={onOpenChild} databaseContext={databaseContext} breadcrumb={breadcrumb} /></div>
    </div>
    {child.truncated ? <ContentLimitNotice /> : null}
    <ContentPrefetchSentinel pending={Boolean(child.nextCursor)} loading={continuationLoading} error={continuationError} onLoad={onLoadMore} />
    {error ? <p className="child-page-error" role="alert">{error}</p> : null}
  </section>;
}

function ContentPrefetchSentinel({ pending, loading, error = "", onLoad }: { pending: boolean; loading: boolean; error?: string; onLoad: () => void }) {
  const sentinelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !pending || loading || error) return;
    if (!("IntersectionObserver" in window)) { onLoad(); return; }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) onLoad();
    }, { rootMargin: "2400px 0px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [error, loading, onLoad, pending]);
  if (!pending && !loading) return null;
  return <div ref={sentinelRef} className="content-prefetch-sentinel" aria-live="polite">{error ? <div className="content-retry" role="alert"><p>{error}</p><button type="button" onClick={onLoad}>重试读取</button></div> : loading ? "正在准备后续内容…" : null}</div>;
}

function ContentLimitNotice() {
  return <p className="content-limit-notice" role="status">这篇 Notion 内容超出单次同步上限，当前页面可能未完整显示。请稍后重试或拆分页面。</p>;
}

function PasswordForm({ onSubmit, error, loading }: { onSubmit: (value: string) => void; error: string; loading: boolean }) {
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const submit = (event: FormEvent) => { event.preventDefault(); if (!loading) onSubmit(password); };
  return <form className="password-card" onSubmit={submit}>
    <div className="password-card-head">
      <span className="password-lock" aria-hidden><LockKey size={22} weight="duotone" /></span>
      <div><p className="eyebrow">PRIVATE NOTE</p><h2>这篇文章需要密码</h2><p>输入访问密码，按 Enter 也可以直接解锁。</p></div>
    </div>
    <div className="password-card-fields">
      <label htmlFor="article-password">访问密码</label>
      <div className="password-input-wrap">
        <input id="article-password" type={visible ? "text" : "password"} autoComplete="current-password" enterKeyHint="go" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} aria-describedby="password-hint" required />
        <button className="password-visibility" type="button" onClick={() => setVisible((value) => !value)} aria-label={visible ? "隐藏密码" : "显示密码"}>{visible ? <EyeSlash aria-hidden size={19} /> : <Eye aria-hidden size={19} />}</button>
      </div>
      <button className="password-submit" type="submit" disabled={loading}>{loading ? "正在验证…" : <><span>解锁文章</span><ArrowRight aria-hidden size={17} /></>}</button>
    </div>
    <p id="password-hint" className="password-hint">验证成功后会建立短期安全会话；密码不会写入浏览器存储。</p>
    {error && <p className="password-error" role="alert">{error}</p>}
  </form>;
}

type TocItem = { id: string; label: string; level: number };

function Blocks({ blocks, onOpenChild, databaseContext, breadcrumb = [] }: { blocks: ContentBlock[]; onOpenChild: OpenChild; databaseContext?: DatabaseContext; breadcrumb?: string[] }) {
  const output: ReactNode[] = [];
  for (let index = 0; index < blocks.length;) {
    const block = blocks[index];
    const listType = block.type === "bulleted_list_item" ? "ul" : block.type === "numbered_list_item" ? "ol" : "";
    if (!listType) {
      output.push(<Block key={block.id} block={block} onOpenChild={onOpenChild} databaseContext={databaseContext} breadcrumb={breadcrumb} />);
      index += 1;
      continue;
    }
    const items: ContentBlock[] = [];
    while (index < blocks.length && blocks[index].type === block.type) items.push(blocks[index++]);
    const List = listType;
    output.push(<List key={`${block.id}-list`} className="notion-list">{items.map((item) => <li key={item.id}><Rich value={item.richText} onOpenChild={onOpenChild} />{item.children?.length ? <Blocks blocks={item.children} onOpenChild={onOpenChild} databaseContext={databaseContext} breadcrumb={breadcrumb} /> : null}</li>)}</List>);
  }
  return <>{output}</>;
}

function Rich({ value = [], onOpenChild }: { value?: ContentBlock["richText"]; onOpenChild: OpenChild }) {
  return <>{value?.map((item, index) => {
    let node = item.equation ? <EquationBlock expression={item.equation} inline /> : <>{item.text}</>;
    if (item.code) node = <code>{node}</code>;
    if (item.bold) node = <strong>{node}</strong>;
    if (item.italic) node = <em>{node}</em>;
    if (item.strikethrough) node = <s>{node}</s>;
    if (item.underline) node = <u>{node}</u>;
    const className = item.color ? `notion-color-${item.color}` : undefined;
    if (!item.href) return <span className={className} key={index}>{node}</span>;
    const pageId = notionPageIdFromHref(item.href);
    if (pageId) return <a className={className} key={index} href={`?child=${encodeURIComponent(pageId)}`} onClick={(event) => { event.preventDefault(); onOpenChild(pageId, item.accessSignature); }}>{node}</a>;
    const external = /^https?:\/\//i.test(item.href);
    return <a className={className} key={index} href={item.href} target={external ? "_blank" : undefined} rel={external ? "noreferrer" : undefined}>{node}</a>;
  })}</>;
}

function notionPageIdFromHref(href: string): string {
  try {
    const url = new URL(href);
    if (!/(^|\.)notion\.(?:so|site|com)$/i.test(url.hostname)) return "";
    const match = url.pathname.replaceAll("-", "").match(/([a-f0-9]{32})(?:\/)?$/i);
    if (!match) return "";
    const id = match[1].toLocaleLowerCase();
    return `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`;
  } catch { return ""; }
}

function bookmarkSource(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

function bookmarkFavicon(url: string): string {
  try {
    return `${new URL(url).origin}/favicon.ico`;
  } catch {
    return "";
  }
}

function BookmarkFavicon({ url }: { url: string }) {
  const favicon = bookmarkFavicon(url);
  return <span className="bookmark-preview" aria-hidden><ArrowSquareOut size={16} />{favicon ? (
    // The favicon is discovered at runtime and has no stable dimensions for next/image.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={favicon} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />
  ) : null}</span>;
}

function BookmarkCard({ block, className }: { block: ContentBlock; className: string }) {
  const card = useRef<HTMLAnchorElement>(null);
  const [result, setResult] = useState<{ url: string; preview: LinkPreview }>();
  const preview = result && result.url === block.url ? result.preview : undefined;
  const url = block.url || "";
  const signature = block.previewSignature || "";
  useEffect(() => {
    if (!url || !signature || !card.current) return;
    let active = true;
    const stop = whenNearViewport(card.current, () => {
      loadLinkPreview(url, signature)
        .then((preview) => { if (active) setResult({ url, preview }); })
        .catch(() => undefined);
    });
    return () => { active = false; stop(); };
  }, [signature, url]);
  if (!url) return null;
  const source = preview?.source || bookmarkSource(url);
  const title = preview?.title || block.caption || source;
  const subtitle = preview?.subtitle && preview.subtitle !== title && preview.subtitle !== source ? preview.subtitle : "";
  return <a ref={card} className={`${className} bookmark`} href={url} target="_blank" rel="noreferrer">
    <BookmarkFavicon url={url} />
    <span className="bookmark-copy"><strong>{title}</strong>{subtitle ? <em>{subtitle}</em> : null}{title !== source ? <small>{source}</small> : null}</span>
    <ArrowSquareOut aria-hidden size={16} />
  </a>;
}

function NotionImage({ src, alt, caption }: { src: string; alt: string; caption?: string }) {
  // Signed Notion URLs do not provide dimensions required by next/image.
  // eslint-disable-next-line @next/next/no-img-element
  return <figure><img src={src} alt={alt} loading="lazy" decoding="async" />{caption ? <figcaption>{caption}</figcaption> : null}</figure>;
}

function EquationBlock({ expression, inline = false }: { expression: string; inline?: boolean }) {
  const [html, setHtml] = useState("");
  useEffect(() => {
    let active = true;
    Promise.all([import("katex/dist/katex.min.css"), import("katex")]).then(([, { default: katex }]) => {
      if (active) setHtml(katex.renderToString(expression, { throwOnError: false, strict: "ignore", trust: false, displayMode: !inline }));
    }).catch(() => undefined);
    return () => { active = false; };
  }, [expression, inline]);
  const Tag = inline ? "span" : "div";
  return <Tag className={inline ? "equation-inline" : "equation"} aria-label={`数学公式：${expression}`}>{html ? <span dangerouslySetInnerHTML={{ __html: html }} /> : expression}</Tag>;
}

function NotionVideo({ block, className }: { block: ContentBlock; className: string }) {
  const [failed, setFailed] = useState(false);
  if (!block.url) return null;
  const embed = videoEmbedUrl(block.url);
  return <figure className={`${className} notion-media`}>
    {embed ? <iframe src={embed} title={block.caption || "视频"} loading="lazy" allow="fullscreen; encrypted-media; picture-in-picture" allowFullScreen sandbox="allow-scripts allow-same-origin allow-presentation" /> : failed ? <p role="status">浏览器暂时无法播放这个视频。</p> : <video src={block.url} controls preload="metadata" onError={() => setFailed(true)} />}
    <a className="media-source-link" href={block.url} target="_blank" rel="noreferrer">打开视频来源<ArrowSquareOut aria-hidden size={15} /></a>
    {block.caption ? <figcaption>{block.caption}</figcaption> : null}
  </figure>;
}

function ChildDatabaseBlock({ block, context, onOpenChild }: { block: ContentBlock; context: DatabaseContext; onOpenChild: OpenChild }) {
  const [database, setDatabase] = useState<ChildDatabase>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const seenCursors = useRef(new Set<string>());
  const load = useCallback(async (cursor?: string) => {
    if (inFlight.current || !block.databaseId) return;
    inFlight.current = true;
    setLoading(true); setError("");
    try {
      const response = await fetch("/api/content/database", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...context, databaseId: block.databaseId, ...(cursor ? { cursor } : {}) }) });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error || "数据库读取失败");
      const page: ChildDatabase = value.database;
      if (cursor) recordContinuationCursor(seenCursors.current, cursor, page.nextCursor);
      else seenCursors.current.clear();
      setDatabase((previous) => {
        if (!cursor || !previous) return page;
        const seen = new Set(previous.rows.map((row) => row.id));
        const rows = [...previous.rows];
        for (const row of page.rows) {
          if (seen.has(row.id)) continue;
          rows.push(row);
          seen.add(row.id);
        }
        return { ...page, rows };
      });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "数据库读取失败"); }
    finally { inFlight.current = false; setLoading(false); }
  }, [block.databaseId, context]);
  if (!database) return <div className="notion-child-database"><button type="button" onClick={() => void load()} disabled={loading}><FileText aria-hidden size={18} /><span><small>NOTION DATABASE</small><strong>{block.caption || "子数据库"}</strong></span><CaretRight aria-hidden size={16} /></button>{error ? <p role="alert">{error}</p> : null}</div>;
  return <section className="notion-child-database is-open"><header><small>NOTION DATABASE</small><h3>{database.title}</h3></header><div className="notion-database-grid">{database.rows.map((row) => <article key={row.id}><h4>{row.href ? <a href={row.href}>{row.icon ? <span aria-hidden>{row.icon}</span> : null}{row.title}</a> : <button type="button" onClick={() => onOpenChild(row.id, undefined, true, context.trail)}>{row.icon ? <span aria-hidden>{row.icon}</span> : null}{row.title}</button>}</h4>{row.fields.map((field) => <p key={field.name}><small>{field.name}</small><span>{field.value}</span></p>)}</article>)}</div><ContentPrefetchSentinel pending={Boolean(database.nextCursor)} loading={loading} error={error} onLoad={() => void load(database.nextCursor || undefined)} /></section>;
}

function Block({ block, onOpenChild, databaseContext, breadcrumb }: { block: ContentBlock; onOpenChild: OpenChild; databaseContext?: DatabaseContext; breadcrumb: string[] }) {
  const children = block.children?.length ? <Blocks blocks={block.children} onOpenChild={onOpenChild} databaseContext={databaseContext} breadcrumb={breadcrumb} /> : null;
  const className = block.color ? `notion-block notion-color-${block.color}` : "notion-block";
  switch (block.type) {
    case "paragraph": return <div className={className}><p><Rich value={block.richText} onOpenChild={onOpenChild} /></p>{children}</div>;
    case "heading_1": return <div className={className}><h2 id={block.id}><Rich value={block.richText} onOpenChild={onOpenChild} /></h2>{children}</div>;
    case "heading_2": return <div className={className}><h3 id={block.id}><Rich value={block.richText} onOpenChild={onOpenChild} /></h3>{children}</div>;
    case "heading_3": return <div className={className}><h4 id={block.id}><Rich value={block.richText} onOpenChild={onOpenChild} /></h4>{children}</div>;
    case "to_do": return <div className={`${className} notion-todo`}><input type="checkbox" checked={Boolean(block.checked)} readOnly aria-label={block.checked ? "已完成" : "未完成"} /><div><Rich value={block.richText} onOpenChild={onOpenChild} />{children}</div></div>;
    case "quote": return <div className={className}><blockquote><Rich value={block.richText} onOpenChild={onOpenChild} />{children}</blockquote></div>;
    case "callout": return <aside className={`${className} callout`}><span>{block.icon}</span><div><Rich value={block.richText} onOpenChild={onOpenChild} />{children}</div></aside>;
    case "toggle": return <details className={`${className} notion-toggle`} open><summary><Rich value={block.richText} onOpenChild={onOpenChild} /></summary><div>{children}</div></details>;
    case "code": return <figure className={`${className} notion-code`}><pre><code data-language={block.language}><Rich value={block.richText} onOpenChild={onOpenChild} /></code></pre>{block.caption ? <figcaption>{block.caption}</figcaption> : null}</figure>;
    case "divider": return <hr />;
    case "image": return block.url ? <NotionImage src={block.url} alt={block.caption || "文章图片"} caption={block.caption} /> : null;
    case "bookmark": return <BookmarkCard block={block} className={className} />;
    case "embed": return block.url ? <figure className={`${className} notion-embed`}><iframe src={block.url} title={block.caption || "Notion 嵌入内容"} loading="lazy" allowFullScreen sandbox="allow-forms allow-popups allow-same-origin allow-scripts" />{block.caption ? <figcaption>{block.caption}</figcaption> : null}</figure> : null;
    case "video": return <NotionVideo block={block} className={className} />;
    case "audio": return block.url ? <figure className={`${className} notion-media notion-audio`}><audio src={block.url} controls preload="metadata">浏览器无法播放这段音频。</audio>{block.caption ? <figcaption>{block.caption}</figcaption> : null}</figure> : null;
    case "pdf": return block.url ? <figure className={`${className} notion-pdf`}><iframe src={block.url} title={block.caption || "PDF 文档"} loading="lazy" /><a href={block.url} target="_blank" rel="noreferrer">在新窗口打开 PDF<ArrowSquareOut aria-hidden size={15} /></a>{block.caption ? <figcaption>{block.caption}</figcaption> : null}</figure> : null;
    case "file": return block.url ? <a className="bookmark" href={block.url} target="_blank" rel="noreferrer"><span><strong>{block.caption || "下载附件"}</strong><small>{bookmarkSource(block.url)}</small></span><ArrowSquareOut aria-hidden size={16} /></a> : null;
    case "child_page": return block.pageId ? <a className={`${className} notion-child-page`} href={`?child=${encodeURIComponent(block.pageId)}`} onClick={(event) => { event.preventDefault(); onOpenChild(block.pageId!, block.accessSignature); }}>{block.icon ? <span className="notion-child-page-icon" aria-hidden>{block.icon}</span> : null}<strong>{block.caption || "子页面"}</strong><CaretRight aria-hidden size={16} /></a> : null;
    case "child_database": return block.databaseId && databaseContext ? <ChildDatabaseBlock block={block} context={databaseContext} onOpenChild={onOpenChild} /> : null;
    case "equation": return <EquationBlock expression={block.caption || ""} />;
    case "table": return <div className="notion-table" role="table">{children}</div>;
    case "table_row": return <div className="notion-table-row" role="row">{block.children?.map((cell, index) => <div role="cell" key={`${block.id}-${index}`}><Rich value={cell.richText} onOpenChild={onOpenChild} /></div>)}</div>;
    case "column_list": return <div className={`${className} columns`}>{children}</div>;
    case "column": return <div className="column">{children}</div>;
    case "synced_block": case "template": return <div className={className}>{children}</div>;
    case "table_of_contents": return null;
    case "breadcrumb": return <nav className={`${className} notion-breadcrumb`} aria-label="页面层级">{breadcrumb.map((item, index) => <span key={`${item}-${index}`}>{index ? " / " : ""}{item}</span>)}</nav>;
    case "unsupported": return <aside className="unsupported">此内容块暂不支持显示。</aside>;
    default: return children ? <div>{children}</div> : <aside className="unsupported">未识别的内容块：{block.type}</aside>;
  }
}
