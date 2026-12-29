"use client";

import { ArrowLeft, ArrowRight, ArrowSquareOut, CaretRight, Eye, EyeSlash, FileText, LockKey, MapPin, Rss } from "@phosphor-icons/react";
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
  initialError?: string;
  initialRetryAfter?: number;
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

// Only replay read-only requests. Password submissions never enter this path.
async function readContent(endpoint: string, init: RequestInit & { signal: AbortSignal }): Promise<Response> {
  const response = await fetch(endpoint, init);
  const seconds = Number(response.headers.get("retry-after"));
  if (response.status !== 503 || !(seconds > 0 && seconds <= 60)) return response;
  await response.body?.cancel();
  await abortableDelay(seconds * 1000, init.signal);
  return fetch(endpoint, init);
}

async function requestChildPage(endpoint: string, payload: Record<string, unknown>, signal: AbortSignal): Promise<ChildPage> {
  const send = (body: Record<string, unknown>) => readContent(endpoint, {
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

async function requestHeadings(endpoint: string, signal: AbortSignal, payload?: Record<string, unknown>): Promise<TocItem[]> {
  // Heading indexes are built incrementally on the Worker. Avoid a tight
  // request loop while D1 resumes the job. The Worker checkpoints progress
  // after each bounded batch, so allow enough polls for large nested pages
  // while keeping the number of extra invocations finite.
  for (let attempt = 0; attempt < 12; attempt++) {
    const response = await readContent(`${endpoint}?headings=1`, {
      credentials: "same-origin", signal,
      ...(payload ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) } : {}),
    });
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
    const result = payload ? data.child : data;
    if (!Array.isArray(result?.headings)) throw new Error("目录数据不完整");
    return result.headings;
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

export function ArticleClient({ slug, contentKind = "post", initialPost, initialBlocks = [], initialHeadings = [], initialHeadingsPending = false, initialNextCursor, initialLocked = false, initialError = "", initialRetryAfter = 0, initialTruncated = false, siteConfig }: ArticleClientProps) {
  const articleToc = useArticleToc();
  const [post, setPost] = useState<Post | undefined>(initialPost);
  const [blocks, setBlocks] = useState<ContentBlock[]>(initialBlocks);
  const [headings, setHeadings] = useState<TocItem[]>(initialHeadings);
  const [locked, setLocked] = useState(initialLocked);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(initialError);
  const [retryPending, setRetryPending] = useState(!initialPost && initialRetryAfter > 0 && initialRetryAfter <= 60);
  const [truncated, setTruncated] = useState(initialTruncated);
  const [nextCursor, setNextCursor] = useState(initialNextCursor);
  const [continuationLoading, setContinuationLoading] = useState(false);
  const [continuationError, setContinuationError] = useState("");
  const [headingsPending, setHeadingsPending] = useState(initialHeadingsPending);
  const [childTrail, setChildTrail] = useState<ChildPage[]>([]);
  const [childOpening, setChildOpening] = useState(false);
  const [childContinuationLoading, setChildContinuationLoading] = useState(false);
  const [childContinuationError, setChildContinuationError] = useState("");
  const [childError, setChildError] = useState("");
  const [feeds, setFeeds] = useState<ExternalFeed[]>([]);
  const [feedsLoading, setFeedsLoading] = useState(false);
  const retryVersion = articleToc?.retryVersion ?? 0;
  const childTrailRef = useRef<ChildPage[]>([]);
  const childRequestRef = useRef<AbortController | null>(null);
  const rootRequestRef = useRef<AbortController | null>(null);
  const rootCursorsRef = useRef(new Set<string>());
  const childCursorsRef = useRef(new Map<string, Set<string>>());
  const contentEndpoint = contentKind === "page" ? "/api/content/page" : "/api/content/post";
  const childEndpoint = contentKind === "page" ? "/api/content/page-child" : "/api/content/child";
  const setTocHeadings = articleToc?.setHeadings;
  const setTocStatus = articleToc?.setStatus;
  const setPendingHeadingId = articleToc?.setPendingHeadingId;
  const pendingHeadingId = articleToc?.pendingHeadingId;
  const activeChild = childTrail.at(-1);
  const activeId = activeChild?.id;
  const directory = activeChild ? activeChild.headings : headings;
  const needsDirectory = activeChild
    ? activeChild.headingsPending ?? Boolean(activeChild.nextCursor || activeChild.truncated)
    : headingsPending;

  const commitTrail = useCallback((trail: ChildPage[]) => {
    childTrailRef.current = trail;
    setChildTrail(trail);
  }, []);

  const updateChild = useCallback((id: string, update: (child: ChildPage) => ChildPage) => {
    const current = childTrailRef.current;
    const child = current.at(-1);
    if (child?.id === id) commitTrail([...current.slice(0, -1), update(child)]);
  }, [commitTrail]);

  // A complete body already contains its entire outline. Only a pending
  // index needs polling. Changing pages cancels that work, independently of
  // reading or paginating the body.
  useEffect(() => {
    if (locked || childOpening) {
      setTocHeadings?.([]);
      setTocStatus?.("ready");
      return;
    }
    setTocHeadings?.(directory || []);
    if (!needsDirectory) {
      setTocStatus?.("ready");
      return;
    }
    const controller = new AbortController();
    const child = childTrailRef.current.at(-1);
    const endpoint = child ? childEndpoint : `${contentEndpoint}/${encodeURIComponent(slug)}`;
    const payload = child ? {
      slug, pageId: child.id, accessSignature: child.accessSignature,
      trail: childTrailRef.current.slice(0, -1).map((page) => page.id),
    } : undefined;
    setTocStatus?.("loading");
    void requestHeadings(endpoint, controller.signal, payload).then((items) => {
      if (controller.signal.aborted) return;
      if (child) updateChild(child.id, (page) => ({ ...page, headings: items, headingsPending: false }));
      else {
        setHeadings(items);
        setHeadingsPending(false);
      }
    }).catch(() => {
      if (!controller.signal.aborted) setTocStatus?.("error");
    });
    return () => controller.abort();
  }, [activeId, childEndpoint, childOpening, contentEndpoint, directory, locked, needsDirectory, retryVersion, setTocHeadings, setTocStatus, slug, updateChild]);

  const cancelChildNavigation = useCallback(() => {
    childRequestRef.current?.abort();
    childRequestRef.current = null;
    setPendingHeadingId?.("");
    setChildOpening(false);
    setChildContinuationLoading(false);
    setChildContinuationError("");
    setChildError("");
  }, [setPendingHeadingId]);

  const restoreChildPath = useCallback((pageIds: string[], push = false, accessSignature?: string) => {
    cancelChildNavigation();
    const current = childTrailRef.current;
    let shared = 0;
    while (shared < pageIds.length && current[shared]?.id === pageIds[shared]) shared++;
    const restored = current.slice(0, shared);
    const show = () => {
      commitTrail(restored);
      if (push) {
        const url = new URL(window.location.href);
        url.hash = "";
        url.searchParams.delete("child");
        const children = restored.map((item) => item.id);
        for (const id of children) url.searchParams.append("child", id);
        const readerRoot = url.pathname;
        // Mark both sides of the local entry. Back to the root is still
        // reader history, while a different route belongs to the app router.
        if (window.history.state?.readerRoot !== readerRoot) {
          window.history.replaceState({ ...window.history.state, readerRoot }, "");
        }
        window.history.pushState({ readerRoot, children }, "", url);
      }
    };
    if (shared === pageIds.length) { show(); return; }
    const controller = new AbortController();
    childRequestRef.current = controller;
    setChildOpening(true);
    void (async () => {
      try {
        // The common prefix is already open. Request only missing ancestors.
        for (let index = shared; index < pageIds.length; index++) {
          const child = await requestChildPage(childEndpoint, {
            slug, pageId: pageIds[index], trail: restored.map((page) => page.id),
            accessSignature: index === pageIds.length - 1 ? accessSignature : undefined,
          }, controller.signal);
          if (controller.signal.aborted) return;
          childCursorsRef.current.delete(child.id);
          restored.push(child);
        }
        show();
      } catch (reason) {
        if (!controller.signal.aborted) setChildError(reason instanceof Error ? reason.message : "子页面暂时无法读取");
      } finally {
        if (childRequestRef.current === controller) {
          childRequestRef.current = null;
          setChildOpening(false);
        }
      }
    })();
  }, [cancelChildNavigation, childEndpoint, commitTrail, slug]);

  const loadChild = useCallback<OpenChild>((pageId, accessSignature, updateHistory = true, authorizedTrail) => {
    const trail = authorizedTrail || childTrailRef.current.map((item) => item.id);
    const previous = trail.indexOf(pageId);
    const path = previous >= 0 ? trail.slice(0, previous + 1) : [...trail, pageId];
    restoreChildPath(path, updateHistory, accessSignature);
    scrollToArticleStart();
  }, [restoreChildPath]);

  const loadMoreChild = useCallback(() => {
    const currentChild = childTrailRef.current.at(-1);
    if (!currentChild?.nextCursor || childRequestRef.current) return;
    const controller = new AbortController();
    childRequestRef.current = controller;
    setChildContinuationError("");
    setChildContinuationLoading(true);
    requestChildPage(childEndpoint, {
      slug, pageId: currentChild.id, accessSignature: currentChild.accessSignature,
      trail: childTrailRef.current.slice(0, -1).map((item) => item.id), cursor: currentChild.nextCursor,
    }, controller.signal).then((page) => {
      if (controller.signal.aborted) return;
      if (page.id !== currentChild.id) throw new Error("子页面内容已更新，请重新打开。");
      recordContinuationCursor(childContinuationSet(childCursorsRef.current, currentChild.id), currentChild.nextCursor!, page.nextCursor);
      updateChild(page.id, (child) => ({
        ...child, blocks: [...child.blocks, ...page.blocks], nextCursor: page.nextCursor,
        truncated: Boolean(child.truncated || page.truncated),
      }));
    }).catch((reason) => {
      if (!controller.signal.aborted) setChildContinuationError(reason.message || "后续内容暂时无法读取");
    }).finally(() => {
      if (childRequestRef.current === controller) {
        childRequestRef.current = null;
        setChildContinuationLoading(false);
      }
    });
  }, [childEndpoint, slug, updateChild]);

  const loadMoreContent = useCallback(() => {
    if (!nextCursor || rootRequestRef.current) return;
    const controller = new AbortController();
    rootRequestRef.current = controller;
    setContinuationError("");
    setContinuationLoading(true);
    const endpoint = `${contentEndpoint}/${encodeURIComponent(slug)}?cursor=${encodeURIComponent(nextCursor)}`;
    readContent(endpoint, { credentials: "same-origin", signal: controller.signal })
      .then(async (response) => {
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok || data.locked || !Array.isArray(data.blocks)) throw new Error(data.error || "后续内容暂时无法读取");
        recordContinuationCursor(rootCursorsRef.current, nextCursor, data.nextCursor);
        setBlocks((current) => [...current, ...data.blocks]);
        setNextCursor(data.nextCursor);
        setTruncated((current) => Boolean(current || data.truncated));
      })
      .catch((reason) => { if (!controller.signal.aborted) setContinuationError(reason.message || "后续内容暂时无法读取"); })
      .finally(() => {
        if (rootRequestRef.current === controller) {
          rootRequestRef.current = null;
          setContinuationLoading(false);
        }
      });
  }, [contentEndpoint, nextCursor, slug]);

  // Only the latest click owns the scroll. Recheck the DOM after React commits
  // each chunk, using exactly the same single-flight loaders as auto-prefetch.
  useEffect(() => {
    if (!pendingHeadingId || locked || childOpening) return;
    const frame = window.requestAnimationFrame(() => {
      const target = document.getElementById(pendingHeadingId);
      if (target) {
        for (let parent = target.parentElement; parent; parent = parent.parentElement) {
          if (parent instanceof HTMLDetailsElement) parent.open = true;
        }
        const url = new URL(window.location.href);
        url.hash = pendingHeadingId;
        window.history.replaceState(window.history.state, "", url);
        target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
        setPendingHeadingId?.("");
        return;
      }
      if (activeChild ? childContinuationLoading : continuationLoading) return;
      const failed = activeChild ? childContinuationError : continuationError;
      if (!failed) {
        if (activeChild?.nextCursor) { loadMoreChild(); return; }
        if (!activeChild && nextCursor) { loadMoreContent(); return; }
        setChildError("目录标题已更新，请重新打开这篇文章。");
      }
      setPendingHeadingId?.("");
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeChild, childContinuationError, childContinuationLoading, childOpening, continuationError, continuationLoading, loadMoreChild, loadMoreContent, locked, nextCursor, pendingHeadingId, setPendingHeadingId]);

  const load = useCallback(async (password?: string) => {
    if (rootRequestRef.current) return;
    setRetryPending(false);
    const controller = new AbortController();
    rootRequestRef.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError("");
    try {
      const response = await fetch(`${contentEndpoint}/${encodeURIComponent(slug)}`, {
        credentials: "same-origin", cache: "no-store", signal,
        ...(password ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password }) } : {}),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.post) throw new Error(data?.error || "正文暂时无法读取，请重试。");
      if (password && !data.locked) {
        const verification = await fetch(`/api/content/unlock-session?slug=${encodeURIComponent(slug)}&kind=${contentKind}`, { credentials: "same-origin", cache: "no-store", signal });
        const verified = await verification.json().catch(() => null);
        if (!verification.ok || !verified?.unlocked) throw new Error("安全会话未能建立，请允许本站 Cookie 后重试");
      }
      if (signal.aborted) return;
      rootCursorsRef.current.clear();
      setContinuationError("");
      setPost(data.post);
      setLocked(Boolean(data.locked));
      setBlocks(data.blocks || []);
      setHeadings(data.headings || []);
      setHeadingsPending(Boolean(data.headingsPending));
      setNextCursor(data.nextCursor);
      setTruncated(Boolean(data.truncated));
    } catch (reason) {
      if (!signal.aborted) setError(reason instanceof Error && !(reason instanceof TypeError) ? reason.message : "正文暂时无法读取，请重试。");
    } finally {
      if (rootRequestRef.current === controller) {
        rootRequestRef.current = null;
        if (!signal.aborted) setLoading(false);
      }
    }
  }, [contentEndpoint, contentKind, slug]);

  // Never refetch a valid SSR document. Honor an explicit upstream cooldown once.
  useEffect(() => {
    if (!retryPending || post) return;
    const timer = window.setTimeout(() => void load(), initialRetryAfter * 1000);
    return () => window.clearTimeout(timer);
  }, [initialRetryAfter, load, post, retryPending]);

  useEffect(() => {
    if (locked || !post) return;
    const readerRoot = window.location.pathname;
    const syncChildFromUrl = (event?: Event) => {
      if (window.location.pathname !== readerRoot || (event && window.history.state?.readerRoot !== readerRoot)) return;
      event?.preventDefault();
      const ids = new URL(window.location.href).searchParams.getAll("child").filter(Boolean).slice(0, 8);
      if (!event && !ids.length) return;
      restoreChildPath(ids);
      if (event && !window.location.hash) scrollToArticleStart();
    };
    syncChildFromUrl();
    window.addEventListener("blog:traverse", syncChildFromUrl);
    return () => window.removeEventListener("blog:traverse", syncChildFromUrl);
  }, [locked, post, restoreChildPath]);

  useEffect(() => () => {
    rootRequestRef.current?.abort();
    childRequestRef.current?.abort();
  }, []);

  const isNewsPage = contentKind === "page" && /资讯|news|links/i.test(`${slug} ${post?.title || ""}`);
  const visibleBlocks = useMemo(() => isNewsPage ? withoutHiddenNotionBlocks(blocks) : blocks, [blocks, isNewsPage]);
  useEffect(() => {
    if (!isNewsPage || !post || locked || siteConfig?.rssEnabled === false) return;
    const controller = new AbortController();
    const loadingTimer = window.setTimeout(() => setFeedsLoading(true), 80);
    fetch(`/api/content/rss-feeds?slug=${encodeURIComponent(slug)}`, { signal: controller.signal })
      .then((response) => response.ok ? response.json() : Promise.reject())
      .then((data) => { if (!controller.signal.aborted) setFeeds(Array.isArray(data.feeds) ? data.feeds : []); })
      .catch(() => { if (!controller.signal.aborted) setFeeds([]); })
      .finally(() => { window.clearTimeout(loadingTimer); if (!controller.signal.aborted) setFeedsLoading(false); });
    return () => { window.clearTimeout(loadingTimer); controller.abort(); };
  }, [isNewsPage, locked, post, siteConfig?.rssEnabled, slug]);

  const closeChild = () => {
    if (window.history.state?.readerRoot === window.location.pathname && window.history.state.children?.length === childTrailRef.current.length) {
      window.history.back();
      return;
    }
    cancelChildNavigation();
    const next = childTrailRef.current.slice(0, -1);
    commitTrail(next);
    const url = new URL(window.location.href);
    url.hash = "";
    url.searchParams.delete("child");
    const children = next.map((item) => item.id);
    for (const id of children) url.searchParams.append("child", id);
    window.history.replaceState({ ...window.history.state, readerRoot: url.pathname }, "", url);
    scrollToArticleStart();
  };

  if (loading && !post) return <p className="article-state">正在从 Notion 读取{contentKind === "page" ? "页面" : "文章"}…</p>;
  if (retryPending && !post) return <p className="article-state" role="status">内容源请求较多，稍后会自动重试。</p>;
  if (!post) return <div className="article-state content-retry">
    <p role="status">{error || (contentKind === "page" ? "没有找到这个页面。" : "没有找到这篇文章。")}</p>
    {error ? <button type="button" onClick={() => void load()}>重试读取</button> : null}
  </div>;

  const isChildView = childOpening || Boolean(activeChild);

  return <>
    {!isChildView ? <header className="article-head">
      <p className="eyebrow">{contentKind === "page" ? `${siteConfig?.author.toUpperCase() || "NOTION"} · PAGE` : `${post.category} · ${post.date}`}</p>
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

function ResourceLink({ url, caption, map = false }: { url: string; caption?: string; map?: boolean }) {
  const Icon = map ? MapPin : FileText;
  const action = map ? "在 Google 地图中打开" : "下载附件";
  return <a className="bookmark resource-link" href={url} target="_blank" rel="noreferrer">
    <span className="bookmark-preview" aria-hidden><Icon size={18} /></span>
    <span className="bookmark-copy"><strong>{caption || action}</strong>{caption && caption !== action ? <small>{action}</small> : null}</span>
    <ArrowSquareOut aria-hidden size={16} />
  </a>;
}

function NotionEmbed({ url, caption, className }: { url: string; caption?: string; className: string }) {
  // Maps share links redirect to the full app and cannot serve as iframe players.
  const parsed = new URL(url, "https://localhost");
  if (parsed.hostname === "maps.app.goo.gl" || (parsed.hostname === "goo.gl" && parsed.pathname.startsWith("/maps/"))) {
    return <ResourceLink url={url} caption={caption} map />;
  }
  return <figure className={`${className} notion-embed`}>
    <iframe src={url} title={caption || "Notion 嵌入内容"} loading="lazy" allowFullScreen sandbox="allow-forms allow-popups allow-same-origin allow-scripts" />
    <a className="media-source-link" href={url} target="_blank" rel="noreferrer">打开原网页<ArrowSquareOut aria-hidden size={15} /></a>
    {caption ? <figcaption>{caption}</figcaption> : null}
  </figure>;
}

function NotionImage({ src, alt, caption }: { src: string; alt: string; caption?: string }) {
  const [failed, setFailed] = useState(false);
  const checkImage = useCallback((image: HTMLImageElement | null) => {
    // SSR images can finish (or fail) before React attaches event listeners.
    if (image?.complete && !image.naturalWidth) setFailed(true);
  }, []);
  return <figure className="notion-photo">
    {failed ? <div className="content-retry">
      <p role="status">图片暂时无法显示</p>
      <button type="button" onClick={() => setFailed(false)}>重新加载图片</button>
    </div> : (
      // Signed Notion URLs do not provide dimensions required by next/image.
      // eslint-disable-next-line @next/next/no-img-element
      <img ref={checkImage} src={src} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} />
    )}
    {caption ? <figcaption>{caption}</figcaption> : null}
  </figure>;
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
    case "image": return block.url ? <NotionImage key={block.url} src={block.url} alt={block.caption || "文章图片"} caption={block.caption} /> : null;
    case "bookmark": return <BookmarkCard block={block} className={className} />;
    case "embed": return block.url ? <NotionEmbed url={block.url} caption={block.caption} className={className} /> : null;
    case "video": return <NotionVideo block={block} className={className} />;
    case "audio": return block.url ? <figure className={`${className} notion-media notion-audio`}><audio src={block.url} controls preload="metadata">浏览器无法播放这段音频。</audio>{block.caption ? <figcaption>{block.caption}</figcaption> : null}</figure> : null;
    case "pdf": return block.url ? <figure className={`${className} notion-pdf`}><iframe src={block.url} title={block.caption || "PDF 文档"} loading="lazy" /><a href={block.url} target="_blank" rel="noreferrer">在新窗口打开 PDF<ArrowSquareOut aria-hidden size={15} /></a>{block.caption ? <figcaption>{block.caption}</figcaption> : null}</figure> : null;
    case "file": return block.url ? <ResourceLink url={block.url} caption={block.caption} /> : null;
    case "child_page": {
      if (!block.pageId) return null;
      const path = [...(databaseContext?.trail || []), block.pageId];
      const query = new URLSearchParams(path.map((id) => ["child", id]));
      return <a className={`${className} notion-child-page`} href={`?${query}`} onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpenChild(block.pageId!, block.accessSignature);
      }}>{block.icon ? <span className="notion-child-page-icon" aria-hidden>{block.icon}</span> : null}<strong>{block.caption || "子页面"}</strong><CaretRight aria-hidden size={16} /></a>;
    }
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
