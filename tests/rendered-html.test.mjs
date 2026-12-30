import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { createSharedRequest, readDisclosureState, writeDisclosureState } from "../app/components/clientState.js";
import { completeIntro, INTRO_BOOTSTRAP_SCRIPT, INTRO_DURATION_MS, THEME_BOOTSTRAP_SCRIPT } from "../app/components/introState.js";
import { buildWordCloud, normalizeSearchText } from "../shared/wordCloud.js";
import { withoutHiddenNotionBlocks } from "../shared/contentVisibility.js";

const workerUrl = new URL("../dist/server/index.js", import.meta.url);

async function loadWorker() {
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}-${Math.random()}`);
  return (await import(workerUrl.href)).default;
}

const assets = { fetch: async () => new Response("Not found", { status: 404 }) };
const context = { waitUntil() {}, passThroughOnException() {} };

function assertDocumentTitle(html, expected) {
  // Streamed text and React's initial HTML can spell the same apostrophe
  // differently. Keep the entire title and its uniqueness under test.
  const titles = Array.from(html.matchAll(/<title>([^<]*)<\/title>/gi),
    ([, value]) => value.replace(/&(?:apos|#39|#x27);/gi, "'"));
  assert.deepEqual(titles, [expected]);
}

function createRateLimitDb() {
  const rows = new Map();
  return {
    prepare(sql) {
      let values = [];
      return {
        bind(...params) { values = params; return this; },
        async first() {
          if (sql.includes("INSERT INTO request_rate_limits")) return { request_count: 1, window_start: values[1] };
          if (sql.includes("SELECT attempt_count")) return rows.get(values[0]) || null;
          const current = rows.get(values[0]);
          const next = !current || current.window_start <= values[2]
            ? { attempt_count: 1, window_start: values[1] }
            : { ...current, attempt_count: current.attempt_count + 1 };
          rows.set(values[0], next);
          return next;
        },
        async run() {
          if (sql.includes("WHERE key =")) rows.delete(values[0]);
          if (sql.includes("window_start <=")) for (const [key, row] of rows) if (row.window_start <= values[0] && key !== values[1]) rows.delete(key);
          return { success: true };
        },
      };
    },
  };
}

test("server-renders a safe loading state without stale Notion content", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(new Request("http://localhost/", { headers: { accept: "text/html" } }), { ASSETS: assets }, context);
  assert.equal(response.status, 200);
  const html = await response.text();
  assertDocumentTitle(html, "louis16s' blog");
  assert.doesNotMatch(html, /blog 复活啦/, "a missing Notice must not invent an announcement");
  assert.match(html, /请先配置 Notion 内容源/);
  assert.match(html, /prefers-reduced-motion/);
  assert.ok(html.indexOf("prefers-reduced-motion") < html.indexOf("site-intro"), "pre-paint decision must run before the intro markup");
  assert.doesNotMatch(html, /2026槟城/);
  assert.match(html, /http:\/\/localhost\/og\.jpg/);
  assert.doesNotMatch(html, /codex-preview|react-loading-skeleton|Your site is taking shape/);
});

test("local production server renders when the platform does not inject an env object", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    undefined,
    context,
  );
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /请先配置 Notion 内容源/);
});

test("blog custom domains redirect HTTP to HTTPS while preserving request target", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(new Request("http://blog.530555.xyz/blog/Y-1?from=old-link"), { ASSETS: assets }, context);
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), "https://blog.530555.xyz/blog/Y-1?from=old-link");
  assert.equal(response.headers.get("cache-control"), "no-store");

  const sibling = await worker.fetch(new Request("http://other.530555.xyz/"), { ASSETS: assets }, context);
  assert.notEqual(sibling.status, 308, "unrelated subdomains must not be redirected by the blog rule");
});

test("HTTPS HTML on blog domains receives short-lived, host-scoped HSTS", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(new Request("https://blog.530555.xyz/", { headers: { accept: "text/html" } }), { ASSETS: assets }, context);
  assert.equal(response.headers.get("strict-transport-security"), "max-age=86400");

  const otherHost = await worker.fetch(new Request("https://other.530555.xyz/", { headers: { accept: "text/html" } }), { ASSETS: assets }, context);
  assert.equal(otherHost.headers.get("strict-transport-security"), null);
});

test("every non-lazy browser chunk stays below the 500 KiB initial-load budget", async () => {
  const manifestUrl = new URL("../dist/client/.vite/manifest.json", import.meta.url);
  const manifest = JSON.parse(await readFile(manifestUrl, "utf8"));
  const oversized = [];
  for (const [source, chunk] of Object.entries(manifest)) {
    if (!chunk?.file?.endsWith(".js") || chunk.isDynamicEntry) continue;
    const size = (await stat(new URL(`../dist/client/${chunk.file}`, import.meta.url))).size;
    if (size > 500 * 1024) oversized.push({ source, file: chunk.file, size });
  }
  assert.deepEqual(oversized, []);
});

test("news-page hide markers remove their whole display region while keeping source blocks immutable", () => {
  const blocks = [
    { id: "before", richText: [{ text: "公开介绍" }] },
    { id: "open", richText: [{ text: "———[hide]———" }], children: [{ id: "nested-feed", type: "bookmark", url: "https://feeds.example/feed.xml" }] },
    { id: "feed", type: "bookmark", url: "https://feeds.example/feed.xml" },
    { id: "close", richText: [{ text: "------[HIDE]------" }] },
    { id: "after", richText: [{ text: "公开结尾" }] },
  ];
  assert.deepEqual(withoutHiddenNotionBlocks(blocks).map((block) => block.id), ["before", "after"]);
  assert.equal(blocks.length, 5, "RSS discovery must still receive the original blocks");
  assert.equal(blocks[1].children[0].id, "nested-feed", "hidden nested RSS sources must remain available to the worker");
});

test("homepage raw HTML contains the live Notion article index, tools, and footer config", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    const body = String(init.body || "");
    if (url.includes("/data_sources/config-source/query")) return Response.json({ results: [
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "AUTHOR" }] }, "配置值": { rich_text: [{ plain_text: "测试作者" }] } } },
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "SINCE" }] }, "配置值": { rich_text: [{ plain_text: "2021" }] } } },
    ] });
    if (body.includes('"Published"') && !body.includes('"Post"')) return Response.json({ results: [
      { id: "notice", icon: { type: "emoji", emoji: "📣" }, properties: { type: { select: { name: "Notice" } }, title: { title: [{ plain_text: "测试公告" }] }, summary: { rich_text: [{ plain_text: "公告副句" }] }, date: { date: { start: "2026-08-13" } } } },
      { id: "link", icon: { type: "emoji", emoji: "🧰" }, properties: {
        type: { select: { name: "Link" } }, title: { title: [{ plain_text: "测试工具" }] }, slug: { rich_text: [{ plain_text: "https://tool.example" }] }, summary: { rich_text: [{ plain_text: "外部工具" }] },
      } },
    ] });
    return Response.json({ results: [
      { id: "penang", icon: { type: "emoji", emoji: "🌴" }, properties: { title: { title: [{ plain_text: "2026槟城" }] }, slug: { rich_text: [{ plain_text: "Penang" }] }, summary: { rich_text: [] }, category: { select: { name: "旅行游记" } }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] } } },
      { id: "locked", properties: { title: { title: [{ plain_text: "Y-1" }] }, slug: { rich_text: [{ plain_text: "Y-1" }] }, summary: { rich_text: [{ plain_text: "hidden" }] }, category: { select: { name: "输入密码" } }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [{ plain_text: "hidden" }] } } },
      { id: "77777777-7777-4777-8777-777777777777", properties: { title: { title: [{ plain_text: "nikon F3p" }] }, slug: { rich_text: [] }, summary: { rich_text: [] }, category: { select: { name: "相机分享" } }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] } } },
    ] });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/", { headers: { accept: "text/html" } }), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id", NOTION_CONFIG_DATA_SOURCE_ID: "config-source" }, context);
    const html = await response.text();
    assert.match(html, /2026槟城/);
    assert.match(html, /🌴/, "Notion page emoji should be present in the rendered article card");
    assert.match(html, /Y-1/);
    assert.doesNotMatch(html, />hidden</, "locked article metadata must not reveal a password-like summary");
    assert.match(html, /nikon F3p/);
    assert.match(html, /测试工具/);
    assert.match(html, /测试公告/);
    assert.match(html, /公告副句/);
    assert.match(html, /📣/);
    assert.match(html, /测试作者/);
    assert.match(html, /2021/);
  } finally { globalThis.fetch = originalFetch; }
});

test("public site bootstrap deduplicates upstream Notion reads within its freshness window", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async (input, init = {}) => {
    upstreamCalls += 1;
    const url = String(input);
    const body = String(init.body || "");
    if (url.includes("/data_sources/config-source/query")) return Response.json({ results: [] });
    if (body.includes('"Published"') && !body.includes('"Post"')) return Response.json({ results: [] });
    return Response.json({ results: [{ id: "cached-post", properties: {
      title: { title: [{ plain_text: "缓存文章" }] }, slug: { rich_text: [{ plain_text: "cached" }] }, summary: { rich_text: [] },
      category: { select: { name: "开发" } }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] },
    } }] });
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "cache-source", NOTION_CONFIG_DATA_SOURCE_ID: "config-source" };
    const first = await worker.fetch(new Request("http://localhost/api/content/posts"), env, context);
    const second = await worker.fetch(new Request("http://localhost/api/content/posts"), env, context);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal((await second.json()).posts[0].slug, "cached");
    assert.equal(upstreamCalls, 3, "posts, navigation, and config should each be read only once");
  } finally { globalThis.fetch = originalFetch; }
});

test("a disabled intro sends no camera and an article reuses the public sidebar snapshot", async () => {
  const worker = await loadWorker();
  const previousFetch = globalThis.fetch;
  let indexReads = 0;
  const post = { id: "post", properties: {
    title: { title: [{ plain_text: "示例文章" }] }, slug: { rich_text: [{ plain_text: "reader" }] },
    type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
  } };
  globalThis.fetch = async (input, init = {}) => {
    if (String(input).includes("/data_sources/config-off/query")) return Response.json({ results: [{ properties: {
      "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "INTRO_ENABLED" }] },
      "配置值": { rich_text: [{ plain_text: "false" }] },
    } }] });
    if (String(input).includes("/children")) return Response.json({ results: [] });
    const body = String(init.body);
    if (!body.includes('"slug"')) indexReads++;
    if (body.includes('"Post"')) return Response.json({ results: [post] });
    return Response.json({ results: [{ id: "about", properties: {
      type: { select: { name: "Page" } }, title: { title: [{ plain_text: "关于作者" }] },
      slug: { rich_text: [{ plain_text: "me" }] },
    } }] });
  };
  try {
    const env = { NOTION_TOKEN: "fixture", NOTION_CONFIG_DATA_SOURCE_ID: "config-off", NOTION_DATA_SOURCE_ID: "fixture-site" };
    const home = await worker.fetch(new Request("http://localhost/"), env, context);
    const markup = await home.text();
    assert.match(markup, /示例文章/);
    assert.doesNotMatch(markup, /class="site-intro"|s3-.*?\.webp|intro-playing/);
    const firstReads = indexReads;
    const article = await worker.fetch(new Request("http://localhost/blog/reader"), env, context);
    const html = await article.text();
    assert.match(html, /关于作者/);
    assert.match(html, /1 篇公开文章/);
    assert.equal(indexReads, firstReads, "rendering the article shell must not re-query the index");
  } finally { globalThis.fetch = previousFetch; }
});

test("homepage edge hits do not read Notion config before checking the cache", async () => {
  const previousCaches = globalThis.caches;
  const previousFetch = globalThis.fetch;
  const entries = new Map();
  const pending = [];
  let upstreamCalls = 0;
  globalThis.caches = { default: {
    async match(key) { return entries.get(key.url)?.clone(); },
    async put(key, response) { entries.set(key.url, response.clone()); },
  } };
  globalThis.fetch = async (input, init = {}) => {
    upstreamCalls += 1;
    const url = String(input);
    const body = String(init.body || "");
    if (url.includes("/data_sources/cache-config/query")) return Response.json({ results: [] });
    if (body.includes('"Published"') && !body.includes('"Post"')) return Response.json({ results: [] });
    return Response.json({ results: [] });
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "cache-source", NOTION_CONFIG_DATA_SOURCE_ID: "cache-config" };
    const makeContext = () => ({ waitUntil(promise) { pending.push(promise); }, passThroughOnException() {} });
    const firstWorker = await loadWorker();
    const first = await firstWorker.fetch(new Request("https://blog.example/api/content/posts"), env, makeContext());
    assert.equal(first.status, 200);
    await Promise.all(pending.splice(0));
    const warmedCalls = upstreamCalls;

    const nextWorker = await loadWorker();
    const second = await nextWorker.fetch(new Request("https://blog.example/api/content/posts"), env, makeContext());
    assert.equal(second.status, 200);
    assert.equal(second.headers.get("x-blog-cache"), "hit");
    assert.equal(upstreamCalls, warmedCalls, "an edge hit should avoid Notion config lookup as well as content queries");
    const switched = await nextWorker.fetch(new Request("https://blog.example/api/content/posts"), { ...env, NOTION_DATA_SOURCE_ID: "other-source" }, makeContext());
    assert.equal(switched.status, 200);
    assert.equal(switched.headers.get("x-blog-cache"), "miss", "switching the content source must not reuse another source's homepage snapshot");
    assert.ok(upstreamCalls > warmedCalls);
  } finally {
    globalThis.caches = previousCaches;
    globalThis.fetch = previousFetch;
  }
});

test("social preview image is correctly sized and kept below the initial multi-megabyte asset", async () => {
  const image = await readFile(new URL("../public/og.jpg", import.meta.url));
  assert.ok(image.length < 250_000, `expected an optimized social image, received ${image.length} bytes`);
});

test("client refresh failures preserve the last verified homepage and article content", async () => {
  const [blog, article] = await Promise.all([
    readFile(new URL("../app/components/BlogExplorer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/ArticleClient.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(blog, /setSyncState\("unavailable"\)/);
  assert.doesNotMatch(blog, /\.catch\(\(\) => \{ setPosts\(\[\]\)/);
  assert.match(article, /正文暂时无法读取，请重试/);
  assert.match(article, /onClick=\{\(\) => void load\(\)\}>重试读取/);
  assert.doesNotMatch(article, /setInterval\(refresh/);
  assert.doesNotMatch(article, /setPost\(undefined\)|setBlocks\(\[\]\)|setLocked\(false\)/);
});

test("Notion images use native lazy loading after Worker-side HEIC conversion", async () => {
  const article = await readFile(new URL("../app/components/ArticleClient.tsx", import.meta.url), "utf8");
  assert.match(article, /loading="lazy" decoding="async"/);
  assert.doesNotMatch(article, /heic-to|NotionHeicImage|URL\.createObjectURL/);
  assert.doesNotMatch(article, /CONTENT_REFRESH_INTERVAL_MS|setInterval\(refresh/);
});

test("overview renders every article immediately while retaining search and category filters", async () => {
  const [blog, footer] = await Promise.all([
    readFile(new URL("../app/components/BlogExplorer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/ContentFooter.tsx", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(blog, /items\.slice\(/);
  assert.match(blog, /\{items\.map\(\(post, index\)/);
  assert.doesNotMatch(blog, /<p>\{post\.summary/);
  assert.match(blog, /\/api\/content\/search\?q=/);
  assert.match(blog, /contentMatches\.has\(post\.id\)/);
  assert.match(blog, /placeholder="搜索标题、正文…"/);
  assert.doesNotMatch(blog, /resource-strip|工具与订阅/);
  assert.match(blog, /siteLinks=\{siteLinks\}/);
  const [sidebar, bootstrapHook] = await Promise.all([
    readFile(new URL("../app/components/SiteSidebar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/siteBootstrap.ts", import.meta.url), "utf8"),
  ]);
  assert.match(sidebar, /SITE_LABELS\.tools/);
  assert.match(sidebar, /link\.kind === "tool"/);
  assert.doesNotMatch(sidebar, /快速访问|blog-sidebar-quick-open|quick-links/);
  assert.match(bootstrapHook, /export function useSiteBootstrap/);
  assert.match(bootstrapHook, /initialLinks \?\? remote\?\.links \?\? \[\]/);
  assert.match(sidebar, /const bootstrap = useSiteBootstrap/);
  assert.doesNotMatch(sidebar, /loadSiteBootstrap\(\)/, "sidebar config, navigation, and counts must share one hook");
  assert.doesNotMatch(sidebar, /categories\.slice/);
  assert.match(sidebar, /className="mobile-menu"/);
  assert.match(sidebar, />菜单</);
  assert.match(sidebar, /mobile-menu-disclosure mobile-category-list/);
  assert.doesNotMatch(sidebar, /mobile-category-list" open/);
  assert.doesNotMatch(sidebar, /文章归档|历史归档/);
  assert.match(sidebar, /SITE_LABELS\.rss/);
  assert.match(sidebar, /SITE_LABELS\.categories/);
  assert.match(sidebar, /className="sidebar-section sidebar-categories"/);
  assert.doesNotMatch(sidebar, /sidebar-browse-title|sidebar-browse-panel|>浏览</);
  assert.match(sidebar, /key: "blog\.sidebar\.categories\.v2", defaultOpen: config\.categoriesDefaultOpen/);
  assert.match(sidebar, /categories\.map\(\(item\)/);
  assert.match(blog, /categories=\{siteConfig\.categoriesEnabled \? categories : \[\]\}/);
  assert.match(blog, /onCategoryChange=\{selectCategory\}/);
  assert.doesNotMatch(blog, /className="filter-row"|className="filters"/);
  assert.match(sidebar, /className="mobile-menu-group mobile-menu-disclosure"/);
  assert.match(sidebar, /aboutLink && \(\s*<a href=\{aboutLink\.href\}/);
  assert.match(sidebar, /<a href=\{aboutLink\.href\}.*aboutLink\.title/s);
  assert.doesNotMatch(sidebar, /Notion<\/a> 创造，Cloudflare 带它兜风。/);
  assert.match(footer, /<FooterCredit text=\{config\.footerCredit\}/);
  assert.match(footer, /function FooterCredit/);
  assert.match(sidebar, /\$\{resolvedPostCount\} 篇公开文章/);
  assert.match(sidebar, /Notion 实时同步中/);
  assert.match(sidebar, /href=\{config\.repositoryUrl\}[\s\S]*repositoryLabel\(config\.repositoryUrl\)/);
  assert.ok(sidebar.indexOf("newsLink.href") < sidebar.indexOf("rssLink.href"), "RSS should follow the news link");
  assert.ok(sidebar.indexOf('className="sidebar-cloud-link"') < sidebar.indexOf('className="sidebar-section sidebar-tools"'), "word cloud should precede tools");
  assert.doesNotMatch(sidebar, /sidebar-home-link|showHomeLink|返回主页/);
  assert.ok(sidebar.indexOf("repositoryLabel(config.repositoryUrl)") < sidebar.lastIndexOf("rssLink ?"), "RSS should follow the configured repository in the sidebar footer");
  assert.doesNotMatch(sidebar, /©/);
  assert.doesNotMatch(blog, /className="sync-meta"/);
  assert.doesNotMatch(sidebar, /className="mobile-tools"/);
  assert.match(blog, /const visible = useMemo/);
  assert.match(blog, /category === ALL \|\| post\.category === category/);
  assert.match(blog, /post\.tags/);
  assert.doesNotMatch(blog, /SortMode|最新优先|最早优先|sort-select/);
  assert.doesNotMatch(blog, /同步 Notion 中的跳转菜单/);
  assert.doesNotMatch(blog, /首页全部展开/);
  assert.match(footer, /config\.postCountText\.replaceAll\("\{count\}", String\(postCount\)\)/);
  assert.match(footer, /config\.footerQuotes/);
  assert.match(footer, /Math\.random\(\) \* quotes\.length/);
  assert.match(footer, /© \{config\.author\} \{years\}/);
  assert.doesNotMatch(footer, /© \{config\.author\} · \{years\}/);
  assert.match(blog, /<ContentFooter id="about" siteConfig=\{siteConfig\} postCount=\{posts\.length\}/);
  assert.doesNotMatch(blog, /最近常出现|buildWordCloud\(posts\)/);
  assert.match(blog, /<WordCloudDialog open=\{wordCloudOpen\}/);
  assert.match(sidebar, /config\.wordCloudEnabled[\s\S]*href=\{wordCloudHref\}[\s\S]*SITE_LABELS\.wordCloud/);
  assert.match(blog, /post\.icon \? <span className="post-emoji"/, "article cards should render the Notion page emoji when present");
  assert.doesNotMatch(blog, /post\.icon \|\|/, "article cards without a Notion emoji must not invent one");
  assert.doesNotMatch(blog, /categoryIcons|post-icon|Heart|MapTrifold/, "category guesses must not replace Notion icons");
  assert.doesNotMatch(sidebar, />站点地图</, "the XML sitemap should not be presented as visitor navigation");
});

test("daylight theme uses a clear reference-led palette and word cloud offers six layouts", async () => {
  const [css, cloud] = await Promise.all([
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
    readFile(new URL("../app/components/WordCloudDialog.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(css, /--site-light-bg: #fafaf9/);
  assert.match(css, /--site-light-surface: #ffffff/);
  assert.match(css, /--site-light-accent: #b96745/);
  assert.match(css, /:root\[data-palette="forest"\]/);
  assert.match(css, /:root\[data-palette="ocean"\]/);
  assert.match(css, /\.post-emoji \{/);
  for (const mode of ["pile", "drift", "rows", "cascade", "constellation", "rank"]) {
    assert.match(cloud, new RegExp(`id: "${mode}"`));
  }
  assert.match(css, /\.word-cloud-canvas\.mode-cascade/);
  assert.match(css, /\.word-cloud-canvas\.mode-constellation/);
  assert.match(css, /\.word-cloud-canvas\.mode-rank/);
  assert.match(css, /@media \(max-width: 420px\)/);
  assert.match(cloud, /\{posts\.length\} 篇公开文章/);
  assert.match(cloud, /\{sourceCount\} 篇参与词频/);
  assert.match(css, /@media \(max-height: 680px\)/);
  assert.match(css, /@media \(max-width: 900px\) and \(max-height: 520px\)/);
  assert.match(css, /overscroll-behavior-inline: contain/);
  assert.match(cloud, /createPortal/);
  assert.match(cloud, /document\.body/);
});

test("word cloud ranks only article titles and bodies deterministically", () => {
  const cloud = buildWordCloud([
    { id: "one", title: "旅行与相机", body: "用相机看旅行", summary: "摘要禁词 摘要禁词", category: "分类禁词", tags: ["标签禁词"] },
    { id: "two", title: "胶片相机散步", body: "旅行时带着胶片相机", summary: "摘要禁词", category: "分类禁词", tags: ["标签禁词"] },
    { id: "three", title: "旅行照片", body: "旅行中的照片", summary: "摘要禁词", category: "分类禁词", tags: ["标签禁词"] },
  ], 8);
  assert.equal(cloud[0].word, "旅行");
  assert.ok(cloud.every((item) => item.count >= 2 && item.level >= 1 && item.level <= 5));
  assert.ok(cloud.some((item) => item.word === "相机"));
  assert.ok(!cloud.some((item) => ["摘要禁词", "分类禁词", "标签禁词"].includes(item.word)));
  assert.ok(cloud.every((item) => item.tone >= 0 && item.tone <= 5 && item.tilt >= -4 && item.tilt <= 4));
  assert.deepEqual(cloud, buildWordCloud([
    { id: "one", title: "旅行与相机", body: "用相机看旅行" },
    { id: "two", title: "胶片相机散步", body: "旅行时带着胶片相机" },
    { id: "three", title: "旅行照片", body: "旅行中的照片" },
  ], 8));
});

test("every generated word uses the same Unicode normalization as article search", () => {
  const posts = [
    { id: "one", title: "ＡＩ ＡＩ 与 Cafe\u0301", body: "兼容字符 兼容字符", summary: "属性禁词", category: "属性禁词", tags: ["属性禁词"] },
  ];
  const cloud = buildWordCloud(posts);
  const corpus = normalizeSearchText(posts.flatMap((post) => [post.title, post.body]).join(" "));
  assert.ok(cloud.some((item) => item.word === "ai"));
  assert.ok(cloud.every((item) => corpus.includes(normalizeSearchText(item.word))), "clickable cloud words must match their normalized source corpus");
  assert.equal(normalizeSearchText("  ＡＩ  "), "ai");
});

test("rangefinder intro uses independent mechanical controls, lasts at least five seconds, and remains motion-safe", async () => {
  const [layout, home, intro, css, asset, favicon] = await Promise.all([
    readFile(new URL("../app/layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/IntroSequence.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
    readFile(new URL("../app/components/Rangefinder.tsx", import.meta.url), "utf8"),
    readFile(new URL("../public/favicon.svg", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(layout, /IntroSequence|INTRO_BOOTSTRAP_SCRIPT/);
  assert.match(layout, /THEME_BOOTSTRAP_SCRIPT/);
  assert.match(layout, /suppressHydrationWarning/);
  assert.match(home, /payload\?\.config\.introEnabled !== false[\s\S]*<IntroSequence /);
  assert.match(home, /INTRO_BOOTSTRAP_SCRIPT/);
  assert.match(intro, /INTRO_DURATION_MS/);
  assert.match(intro, /useLayoutEffect/, "in-app navigation must start the homepage intro before paint");
  assert.doesNotMatch(intro, /\buseEffect\b/, "a passive effect can flash homepage content before the intro");
  assert.match(intro, /completeIntro\(document\.documentElement/);
  assert.ok(INTRO_DURATION_MS >= 5_000);
  assert.match(intro, />跳过<\/button>/);
  assert.match(intro, /<Rangefinder texture=\{texture\} \/>/);
  assert.match(intro, /<strong>\{title\}<\/strong>/);
  assert.doesNotMatch(intro, /FRAME 01/);
  assert.match(intro, /正在对焦生活/);
  assert.match(intro, /intro-progress/);
  assert.doesNotMatch(intro, /intro-camera-rig|intro-lens-aperture|intro-aperture-blade|intro-shutter/);
  assert.match(css, /@keyframes intro-camera-journey/);
  assert.match(css, /@keyframes intro-caption-journey/);
  assert.match(css, /@keyframes intro-progress/);
  assert.match(css, /html\[data-intro="playing"\] \.site-intro \{ display: grid; \}/);
  assert.match(css, /\.site-intro \{ display: none !important; \}/);
  for (const part of ["s3-wind", "s3-focus", "s3-release"]) {
    assert.ok(asset.includes(part));
    assert.ok(css.includes("." + part + " { animation:"));
  }
  assert.match(asset, /<animateTransform attributeName="transform" type="rotate"/);
  assert.match(asset, /<animate attributeName="d"/);
  assert.match(css, /@keyframes focal-plane/);
  assert.match(favicon, /class="blade"/);
  assert.match(favicon, /prefers-color-scheme: dark/);
});

test("mobile header uses explicit labels, predictable links, and touch-sized controls", async () => {
  const [sidebar, blog, css] = await Promise.all([
    readFile(new URL("../app/components/SiteSidebar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/BlogExplorer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.match(sidebar, /<span>菜单<\/span>/);
  assert.doesNotMatch(sidebar, /文章归档|历史归档|快速访问/);
  assert.match(sidebar, /config\.rssEnabled && rssLink/);
  assert.match(sidebar, /<summary><span>\{SITE_LABELS\.tools\}<\/span><small>\{toolLinks\.length\}<\/small><CaretDown/);
  assert.match(sidebar, /\{SITE_LABELS\.tools\} <small>\{toolLinks\.length\}<\/small>/);
  assert.match(sidebar, /<small>外部<\/small>/);
  assert.match(sidebar, /aboutLink && \(\s*<a href=\{aboutLink\.href\}/, "unconfigured About links must not be invented on mobile");
  assert.doesNotMatch(sidebar, /href="\/#about"/);
  assert.match(sidebar, /event\.target instanceof Element && event\.target\.closest\("a, button"\)/, "mobile menu should close after a destination or category is chosen");
  assert.doesNotMatch(sidebar, /className="mobile-tools"/);
  assert.match(blog, /className="theme-label"/);
  assert.match(blog, /className="welcome-tagline"/);
  assert.match(css, /\.welcome \{ min-height: 42px;/);
  assert.match(css, /\.search-box \{ width: 270px; height: 42px;/);
  assert.match(css, /\.icon-button \{ width: 42px; height: 42px;/);
  assert.match(css, /\.sidebar-sync-meta \{[^}]*padding-top: 12px;[^}]*border-top: 1px solid var\(--line\);/);
  assert.match(css, /\.sidebar-main \{[^}]*overflow: visible;/);
  assert.match(css, /\.site-sidebar \{ position: fixed; inset: 14px 14px auto; z-index: 200;/);
  assert.match(css, /\.blog-main, \.article-shell \{ position: relative; z-index: 1;/);
  assert.match(css, /\.mobile-menu>summary \{ min-height: 44px;/);
  assert.match(css, /\.mobile-menu-list a \{ min-height: 38px;/);
  assert.match(css, /\.mobile-menu:not\(\[open\]\) \.mobile-menu-list \{ display: none; \}/);
  assert.match(css, /\.mobile-category-list button \{ min-height: 38px;/);
  assert.match(css, /\.footer-signature \{ align-self: flex-end; margin-left: auto; \}/);
});

test("homepage article cards keep their motion-safe transition without duplicate document requests", async () => {
  const [explorer, transition, css] = await Promise.all([
    readFile(new URL("../app/components/BlogExplorer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/ArticleOpenTransition.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(explorer, /warmArticleDocument|onPreload|cache: "force-cache"/, "no-store documents must not be fetched twice for navigation");
  assert.match(explorer, /ARTICLE_TRANSITION_MS = 500/);
  assert.match(explorer, /window\.location\.assign\(href\)/, "article transitions must finish with a context-safe document navigation");
  assert.match(explorer, /window\.addEventListener\("pageshow", resetArticleTransition\)/, "bfcache restores must clear the completed transition layer");
  assert.match(explorer, /articleNavigationAttemptRef\.current !== navigationAttempt/, "a restored page must invalidate suspended navigation work");
  assert.match(explorer, /articleOpeningRef\.current = false/);
  assert.match(explorer, /setArticleOpening\(null\)/);
  assert.match(explorer, /prefers-reduced-motion: reduce/);
  assert.doesNotMatch(explorer, /from "next\/navigation"|router\.prefetch/, "the homepage must not eagerly prefetch RSC article routes");
  assert.match(explorer, /<ArticleOpenTransition opening=\{articleOpening\}/);
  assert.match(transition, /aria-label=\{`正在打开《\$\{opening\.title\}》`\}/);
  assert.match(transition, /--flight-top/);
  assert.match(css, /@keyframes article-flight-open/);
  assert.match(css, /@keyframes article-flight-focus/);
  assert.match(css, /@keyframes article-flight-aperture/);
  assert.match(css, /\.article-flight-grain::before/);
  assert.match(css, /backdrop-filter: blur\(12px\)/);
  assert.match(css, /body\.intro-playing, body\.article-transition-playing \{ overflow: hidden; \}/);
});

test("HTML document responses share one cache variant across warmup and navigation Accept headers", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(new Request("http://localhost/", { headers: { accept: "text/html" } }), { ASSETS: assets }, context);
  const vary = response.headers.get("vary") || "";
  assert.doesNotMatch(vary, /(?:^|,)\s*Accept\s*(?:,|$)/i);
  assert.match(response.headers.get("content-type") || "", /text\/html/);
});

test("intro bootstrap plays on reload and respects reduced motion", () => {
  const runBootstrap = (reducedMotion = false) => {
    const document = { documentElement: { dataset: {} }, addEventListener() {} };
    const window = {
      matchMedia: () => ({ matches: reducedMotion }),
      setTimeout() {},
    };
    vm.runInNewContext(INTRO_BOOTSTRAP_SCRIPT, { document, window });
    return { document, window };
  };

  const firstVisit = runBootstrap();
  assert.equal(firstVisit.document.documentElement.dataset.intro, "playing");

  const bodyClasses = new Set(["intro-playing"]);
  completeIntro(firstVisit.document.documentElement, {
    classList: { remove: (name) => bodyClasses.delete(name) },
  });
  assert.equal(firstVisit.document.documentElement.dataset.intro, "complete");
  assert.equal(bodyClasses.has("intro-playing"), false);

  const reload = runBootstrap();
  assert.equal(reload.document.documentElement.dataset.intro, "playing", "a full reload plays the opening again");

  const reduced = runBootstrap(true);
  assert.equal(reduced.document.documentElement.dataset.intro, "complete", "reduced motion is hidden on the first frame");
});

test("theme bootstrap remains global when the intro is homepage-only", () => {
  const document = { documentElement: { dataset: {} } };
  const window = {
    localStorage: { getItem: () => "dark" },
    matchMedia: () => ({ matches: false }),
  };
  vm.runInNewContext(THEME_BOOTSTRAP_SCRIPT, { document, window });
  assert.equal(document.documentElement.dataset.theme, "dark");
  assert.equal(document.documentElement.dataset.intro, undefined);
});

test("shared client requests deduplicate concurrency and retry after failure", async () => {
  let calls = 0;
  const shared = createSharedRequest(async () => {
    calls++;
    if (calls === 1) throw new Error("temporary");
    return "ready";
  });
  const firstPair = await Promise.allSettled([shared(), shared()]);
  assert.equal(calls, 1);
  assert.deepEqual(firstPair.map(({ status }) => status), ["rejected", "rejected"]);
  assert.equal(await shared(), "ready");
  assert.equal(calls, 2, "a rejected request must not poison future refreshes");
  assert.equal(await shared(), "ready");
  assert.equal(calls, 2, "a successful request remains shared");
});

test("disclosure persistence uses the current key and survives storage errors", () => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };
  assert.equal(readDisclosureState(storage, "current", false), false);
  values.set("current", "true");
  assert.equal(readDisclosureState(storage, "current", false), true);
  writeDisclosureState(storage, "current", false);
  assert.equal(values.get("current"), "false");

  const blockedStorage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
  assert.equal(readDisclosureState(blockedStorage, "current", true), true);
  assert.doesNotThrow(() => writeDisclosureState(blockedStorage, "current", false));
});

test("article raw HTML contains live title, summary, and public Notion content", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => String(input).includes("/children")
    ? Response.json({ results: [{ id: "paragraph", type: "paragraph", has_children: false, paragraph: { rich_text: [{ plain_text: "服务端正文内容", annotations: {} }] } }], has_more: false })
    : Response.json({ results: [{ id: "penang", properties: {
      title: { title: [{ plain_text: "2026槟城" }] }, slug: { rich_text: [{ plain_text: "Penang" }] }, summary: { rich_text: [{ plain_text: "南洋旧梦" }] }, category: { select: { name: "旅行游记" } }, tags: { multi_select: [{ name: "旅行" }] }, date: { date: { start: "2026-07-12" } }, password: { rich_text: [] },
    } }] });
  try {
    const response = await worker.fetch(new Request("http://localhost/blog/Penang", { headers: { accept: "text/html" } }), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    const html = await response.text();
    assert.match(response.headers.get("content-security-policy"), /frame-ancestors 'self'/);
    assert.match(response.headers.get("content-security-policy"), /https:\/\/static\.cloudflareinsights\.com/);
    assert.match(response.headers.get("content-security-policy"), /https:\/\/cloudflareinsights\.com/);
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assertDocumentTitle(html, "2026槟城 · louis16s' blog");
    assert.match(html, /<meta name="description" content="南洋旧梦"/);
    assert.match(html, /<h1>2026槟城<\/h1>/);
    assert.match(html, /服务端正文内容/);
    assert.doesNotMatch(html, /正在从 Notion 读取文章/);
    assert.doesNotMatch(html, /site-intro|网站开场动画|rangefinder-intro/, "article routes must not render the homepage intro");
  } finally { globalThis.fetch = originalFetch; }
});

test("browsers and link previews get the title, icon and sharing metadata in the initial head", async () => {
  const worker = await loadWorker();
  for (const agent of ["Mozilla/5.0", "Twitterbot/1.0"]) {
    const request = new Request("http://localhost/", { headers: { accept: "text/html", "user-agent": agent } });
    const response = await worker.fetch(request, { ASSETS: assets }, context);
    assert.equal(response.status, 200);
    const html = await response.text();
    const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1];
    assert.ok(head, agent);
    assertDocumentTitle(head, "louis16s' blog");
    assert.match(head, /<link [^>]*rel="icon"[^>]*href="(?:http:\/\/localhost)?\/favicon\.svg"/);
    assert.match(head, /<meta [^>]*property="og:title"/);
    assert.match(head, /<link [^>]*rel="canonical"[^>]*href="http:\/\/localhost\/?"/);
  }
});

test("Vinext RSC data routes resolve the underlying article slug", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const queryBodies = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("/children")) return Response.json({ results: [], has_more: false });
    queryBodies.push(String(init.body || ""));
    const matchesArticle = queryBodies.at(-1).includes('"Penang"') && !queryBodies.at(-1).includes("Penang.rsc");
    return Response.json({ results: matchesArticle ? [{ id: "penang", properties: {
      title: { title: [{ plain_text: "2026槟城" }] }, slug: { rich_text: [{ plain_text: "Penang" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] },
    } }] : [] });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/blog/Penang.rsc?_rsc", {
      headers: { accept: "text/x-component", rsc: "1" },
    }), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 200);
    assert.ok(queryBodies.some((body) => body.includes('"Penang"')));
    assert.ok(queryBodies.every((body) => !body.includes("Penang.rsc")));
  } finally { globalThis.fetch = originalFetch; }
});

test("article header stays compact and the password form supports keyboard submission", async () => {
  const [article, linkPreviewClient, articlePage, contentPage, css] = await Promise.all([
    readFile(new URL("../app/components/ArticleClient.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/linkPreviewClient.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/blog/[slug]/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/NotionContentPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.match(article, /className="article-title-row"/);
  assert.match(article, /className="article-summary"/);
  assert.match(article, /<form className="password-card" onSubmit=\{submit\}>/);
  assert.match(article, /enterKeyHint="go"/);
  assert.match(article, /type="submit"/);
  assert.match(article, /按 Enter 也可以直接解锁/);
  assert.match(article, /autoFocus/);
  assert.match(css, /\.article-title-row \{ display: grid;/);
  assert.match(css, /\.article-shell article \{[^}]*padding: 8px 0 70px;/);
  assert.match(articlePage, /<NotionContentPage slug=\{decoded\}/);
  assert.doesNotMatch(articlePage, /showHomeLink/);
  assert.match(contentPage, /<SiteSidebar siteConfig=\{payload\.config\} siteLinks=\{payload\.links\} postCount=\{payload\.postCount\} \/>/);
  assert.doesNotMatch(contentPage, /showHomeLink|返回主页/);
  assert.doesNotMatch(articlePage, /返回全部文章|article-return/);
  assert.doesNotMatch(contentPage, /返回全部文章|article-return/);
  assert.doesNotMatch(css, /\.sidebar-home-link/);
  assert.match(article, /className="bookmark-preview"/);
  assert.match(article, /className="bookmark-copy"/);
  assert.match(linkPreviewClient, /\/api\/content\/link-preview\?url=/);
  assert.match(linkPreviewClient, /MAX_CONCURRENT_REQUESTS = 4/);
  assert.doesNotMatch(article, /bookmarkSource\(block\.url\)\} · \{block\.url\}/);
  assert.match(css, /\.password-card-fields \{ display: grid;/);
  assert.match(css, /\.password-card \.password-submit/);
});

test("about and other Published Notion pages render inside the site shell", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const pageId = "99999999-9999-4999-8999-999999999994";
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes(`/blocks/${pageId}/children`)) return Response.json({ results: [
      { id: "about-paragraph", type: "paragraph", has_children: false, paragraph: { rich_text: [{ plain_text: "这是本站渲染的关于我正文。", annotations: { bold: true } }] } },
      { id: "about-bookmark", type: "bookmark", has_children: false, bookmark: { url: "https://www.ifanr.com/", caption: [] } },
    ], has_more: false });
    if (url.includes("/data_sources/source-id/query")) {
      const body = JSON.parse(init.body);
      assert.ok(body.filter.and.some((item) => item.property === "type" && item.select?.equals === "Page"));
      return Response.json({ results: [{ id: pageId, properties: {
        type: { select: { name: "Page" } }, status: { select: { name: "Published" } },
        title: { title: [{ plain_text: "关于我_" }] }, slug: { rich_text: [{ plain_text: "me" }] }, summary: { rich_text: [{ plain_text: "关于 louis16s" }] }, icon: { rich_text: [{ plain_text: "fas fa-info" }] },
      } }], has_more: false });
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
    const response = await worker.fetch(new Request("http://localhost/about", { headers: { accept: "text/html" } }), env, context);
    assert.equal(response.status, 200);
    const html = await response.text();
    assertDocumentTitle(html, "关于我 · louis16s' blog");
    assert.match(html, /LOUIS16S · PAGE/);
    assert.match(html, /关于 louis16s/);
    assert.match(html, /这是本站渲染的关于我正文。/);
    assert.match(html, /Ifanr/);
    assert.match(html, /ifanr\.com/);
    assert.doesNotMatch(html, /sidebar-home-link|返回主页/);
    assert.doesNotMatch(html, /返回全部文章/);
    assert.doesNotMatch(html, /href="https:\/\/www\.notion\.so\/99999999/);
    assert.doesNotMatch(html, /fas fa-info/);
    assert.doesNotMatch(html, /site-intro|网站开场动画|rangefinder-intro/, "about and page routes must not render the homepage intro");

    const api = await worker.fetch(new Request("http://localhost/api/content/page/about"), env, context);
    assert.equal(api.status, 200);
    assert.equal(api.headers.get("cache-control"), "no-store");
    const payload = await api.json();
    assert.equal(payload.post.title, "关于我");
    assert.equal(payload.post.slug, "me");
    assert.equal(payload.post.icon, "");
    assert.equal(payload.blocks[0].richText[0].text, "这是本站渲染的关于我正文。");
    assert.equal(payload.blocks[1].caption, "Ifanr");
  } finally { globalThis.fetch = originalFetch; }
});

test("about navigation uses a document link to avoid Safari soft-router URL errors", async () => {
  const sidebar = await readFile(new URL("../app/components/SiteSidebar.tsx", import.meta.url), "utf8");
  assert.match(sidebar, /<a href=\{aboutLink\.href\} target=\{aboutLink\.external \? "_blank" : undefined\}/);
  assert.doesNotMatch(sidebar, /<Link href=\{aboutLink\.href\}/);
});

test("site page routing keeps all Published Page content internal while tools remain external", async () => {
  const [workerSource, pageScreen, articleRoute, aboutRoute, genericRoute] = await Promise.all([
    readFile(new URL("../worker/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/components/NotionContentPage.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/blog/[slug]/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/about/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/page/[slug]/page.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(workerSource, /const isInternalPage = contentType === "Page"/);
  assert.doesNotMatch(workerSource, /"Menu"|"SubMenu"/);
  assert.match(workerSource, /isInternalPage \? "nav" as const : "tool"/);
  assert.match(pageScreen, /contentKind: "post" \| "page"/);
  assert.match(aboutRoute, /NotionContentPage slug="about"/);
  assert.match(genericRoute, /NotionContentPage slug=\{decoded\}/);
  assert.match(articleRoute, /contentKind="post"/);
  assert.doesNotMatch(pageScreen, /Notion · Cloudflare/);
  assert.doesNotMatch(articleRoute, /Notion · Cloudflare/);
});

test("locked article raw HTML renders only its password gate", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ results: [{ id: "locked", properties: {
    title: { title: [{ plain_text: "私密文章" }] }, slug: { rich_text: [{ plain_text: "private" }] }, summary: { rich_text: [{ plain_text: "公开摘要" }] }, category: { select: { name: "输入密码" } }, tags: { multi_select: [] }, date: { date: { start: "2026-01-01" } }, password: { rich_text: [{ plain_text: "secret" }] },
  } }] }); };
  try {
    const response = await worker.fetch(new Request("http://localhost/blog/private", { headers: { accept: "text/html" } }), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    const html = await response.text();
    assertDocumentTitle(html, "私密文章 · louis16s' blog");
    assert.match(html, /这篇文章需要密码/);
    assert.doesNotMatch(html, /绝密正文不得泄露/);
    assert.equal(calls, 1, "locked SSR must not fetch block children");
  } finally { globalThis.fetch = originalFetch; }
});

test("missing article raw HTML returns a real 404", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ results: [] });
  try {
    const response = await worker.fetch(new Request("http://localhost/blog/missing-post", { headers: { accept: "text/html" } }), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 404);
    assert.match(await response.text(), /404|not found/i);
  } finally { globalThis.fetch = originalFetch; }
});

test("malformed route escapes do not crash the Worker", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ results: [] });
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/post/%"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 404);
  } finally { globalThis.fetch = originalFetch; }
});

test("article raw HTML preserves Notion upstream failure status", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ message: "upstream unavailable" }, { status: 503 });
  try {
    const response = await worker.fetch(new Request("http://localhost/blog/unavailable-post", { headers: { accept: "text/html" } }), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 502);
    assert.match(await response.text(), /文章暂时无法读取/);
  } finally { globalThis.fetch = originalFetch; }
});

test("content endpoint follows Notion pagination cursors", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const bodies = [];
  const page = (id, slug) => ({ id, created_time: "2026-01-01T00:00:00Z", properties: {
    title: { title: [{ plain_text: slug }] }, slug: { rich_text: [{ plain_text: slug }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] },
  } });
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("99999999-9999-4999-8999-999999999991")) return Response.json({ results: [], has_more: false });
    const body = JSON.parse(init.body);
    if (body.filter.and.some((item) => item.or?.some((entry) => entry.select?.equals === "Link"))) return Response.json({ results: [], has_more: false });
    bodies.push(body);
    return bodies.length === 1 ? Response.json({ results: [page("a", "a")], has_more: true, next_cursor: "cursor-2" }) : Response.json({ results: [page("b", "b")], has_more: false });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/posts"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    const payload = await response.json();
    assert.deepEqual(payload.posts.map((post) => post.slug), ["a", "b"]);
    assert.equal(bodies[0].start_cursor, undefined);
    assert.equal(bodies[1].start_cursor, "cursor-2");
  } finally { globalThis.fetch = originalFetch; }
});

test("config pagination stops when Notion repeats a cursor", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    if (requests > 2) throw new Error("Pagination did not stop");
    return Response.json({ results: [], has_more: true, next_cursor: "same-cursor" });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/config"), {
      ASSETS: assets,
      NOTION_TOKEN: "test-token",
      NOTION_CONFIG_DATA_SOURCE_ID: "repeated-cursor-config",
    }, context);
    assert.equal(response.ok, false);
    assert.equal(requests, 2);
  } finally { globalThis.fetch = originalFetch; }
});

test("word-cloud endpoint reads public titles and bodies without leaking properties or locked articles", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const blockReads = [];
  let throttled = false;
  const page = (id, titleText, password = "") => ({ id, properties: {
    title: { title: [{ plain_text: titleText }] },
    slug: { rich_text: [{ plain_text: id }] },
    summary: { rich_text: [{ plain_text: "摘要禁词 摘要禁词" }] },
    category: { select: { name: "分类禁词" } },
    tags: { multi_select: [{ name: "标签禁词" }] },
    date: { date: null },
    password: { rich_text: password ? [{ plain_text: password }] : [] },
  } });
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("/data_sources/source-id/query")) return Response.json({ results: [
      page("public-one", "山海 山海"),
      page("public-two", "公开标题"),
      page("locked-one", "私密标题 私密标题", "secret"),
    ], has_more: false });
    if (url.includes("/blocks/")) {
      blockReads.push(url);
      if (url.includes("public-one") && !throttled) {
        throttled = true;
        return Response.json({ message: "rate limited" }, { status: 429, headers: { "retry-after": "0" } });
      }
      const text = url.includes("public-one") ? "cloudflare cloudflare" : "山海 cloudflare";
      return Response.json({ results: [
        { id: `${blockReads.length}-paragraph`, type: "paragraph", has_children: false, paragraph: { rich_text: [{ plain_text: text, annotations: {} }] } },
        { id: `${blockReads.length}-code`, type: "code", has_children: false, code: { language: "javascript", rich_text: [{ plain_text: "forbidden_code forbidden_code", annotations: {} }], caption: [{ plain_text: "forbidden_caption forbidden_caption" }] } },
      ], has_more: false });
    }
    throw new Error(`Unexpected Notion request: ${url} ${init.method || "GET"}`);
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/word-cloud"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const payload = await response.json();
    assert.equal(payload.sourceCount, 2);
    assert.equal(payload.partial, false);
    assert.ok(payload.words.some((item) => item.word === "山海" && item.postIds.includes("public-one")));
    assert.ok(payload.words.some((item) => item.word === "cloudflare"));
    assert.doesNotMatch(JSON.stringify(payload), /摘要禁词|分类禁词|标签禁词|私密标题|locked-one|secret|forbidden_code|forbidden_caption/);
    assert.equal(blockReads.length, 3, "a rate-limited block request should be retried");
    assert.ok(blockReads.every((url) => !url.includes("locked-one")), "locked pages must be excluded before any body request");

    const bodySearch = await worker.fetch(new Request("http://localhost/api/content/search?q=cloudflare"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(bodySearch.status, 200);
    assert.equal(bodySearch.headers.get("cache-control"), "no-store");
    assert.deepEqual((await bodySearch.json()).matches.sort(), ["public-one", "public-two"]);

    const codeSearch = await worker.fetch(new Request("http://localhost/api/content/search?q=forbidden_code"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.deepEqual((await codeSearch.json()).matches.sort(), ["public-one", "public-two"], "code is searchable even though it stays out of the word cloud");

    const propertySearch = await worker.fetch(new Request("http://localhost/api/content/search?q=标签禁词"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.deepEqual((await propertySearch.json()).matches.sort(), ["public-one", "public-two"]);

    const lockedSearch = await worker.fetch(new Request("http://localhost/api/content/search?q=私密标题"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.deepEqual((await lockedSearch.json()).matches, [], "locked article content and properties must stay out of the public index");
    assert.equal(blockReads.length, 3, "word cloud and search should share one cached corpus");
  } finally { globalThis.fetch = originalFetch; }
});

test("news pages turn Notion-configured public feed URLs into safe RSS and Atom entries", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("/data_sources/source-id/query")) return Response.json({ results: [{ id: "news-page", properties: {
      title: { title: [{ plain_text: "资讯" }] }, slug: { rich_text: [{ plain_text: "links" }] }, summary: { rich_text: [] }, type: { select: { name: "Page" } }, status: { select: { name: "Published" } }, date: { date: null },
    } }], has_more: false });
    if (url.includes("/blocks/news-page/children")) return Response.json({ results: [
      { id: "feed-link", type: "bookmark", has_children: false, bookmark: { url: "https://feeds.example.test/feed.xml", caption: [] } },
      { id: "preview-link", type: "bookmark", has_children: false, bookmark: { url: "https://www.ifanr.com/story", caption: [] } },
      { id: "unsafe-link", type: "bookmark", has_children: false, bookmark: { url: "http://127.0.0.1/private.xml", caption: [] } },
    ], has_more: false });
    if (url === "https://feeds.example.test/feed.xml") return new Response(`<?xml version="1.0"?><rss><channel><title>示例订阅</title><item><title>第一篇动态</title><link>https://example.test/posts/1</link><pubDate>Sat, 25 Jul 2026 12:00:00 GMT</pubDate><description><![CDATA[<b>正文摘要</b>]]></description></item></channel></rss>`, { headers: { "content-type": "application/rss+xml" } });
    if (url === "https://www.ifanr.com/story") return new Response(`<!doctype html><html><head><title>普通标题</title><meta name="description" content="关注明日产品的数字潮牌"><meta property="og:title" content="爱范儿"></head></html>`, { headers: { "content-type": "text/html; charset=utf-8" } });
    throw new Error(`Unexpected request: ${url} ${init.method || "GET"}`);
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/rss-feeds?slug=links"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.feeds.length, 1);
    assert.equal(payload.feeds[0].title, "示例订阅");
    assert.deepEqual(payload.feeds[0].items[0], {
      id: "https://feeds.example.test/feed.xml#https://example.test/posts/1",
      title: "第一篇动态",
      url: "https://example.test/posts/1",
      published: "Sat, 25 Jul 2026 12:00:00 GMT",
      summary: "正文摘要",
    });
    const unauthorizedPreview = await worker.fetch(new Request("http://localhost/api/content/link-preview?url=https%3A%2F%2Fwww.ifanr.com%2Fstory"), { ASSETS: assets, NOTION_TOKEN: "test-token" }, context);
    assert.equal(unauthorizedPreview.status, 403);
    const pageResponse = await worker.fetch(new Request("http://localhost/api/content/page/links"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    const pagePayload = await pageResponse.json();
    const previewBlock = pagePayload.blocks.find((block) => block.id === "preview-link");
    assert.match(previewBlock.previewSignature, /^[A-Za-z0-9_-]{43}$/);
    const previewResponse = await worker.fetch(new Request(`http://localhost/api/content/link-preview?url=${encodeURIComponent(previewBlock.url)}&signature=${previewBlock.previewSignature}`), { ASSETS: assets, NOTION_TOKEN: "test-token" }, context);
    assert.equal(previewResponse.status, 200);
    assert.deepEqual(await previewResponse.json(), { title: "爱范儿", subtitle: "关注明日产品的数字潮牌", source: "ifanr.com" });
    for (const unsafe of ["http://[::1]/private", "http://user:pass@example.com/private", "http://192.168.1.2/private"]) {
      const blocked = await worker.fetch(new Request(`http://localhost/api/content/link-preview?url=${encodeURIComponent(unsafe)}`), { ASSETS: assets }, context);
      assert.equal(blocked.status, 400, `${unsafe} must not reach the external fetcher`);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("data source resolution recovers after a config failure and reuses cached rows", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const configured = "11111111-1111-4111-8111-111111111111";
  let configReads = 0;
  const sources = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/config-recovery/query")) {
      configReads += 1;
      if (configReads === 1) return Response.json({ message: "temporary failure" }, { status: 403 });
      return Response.json({ results: [{ properties: {
        "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "NOTION_DATA_SOURCE_ID" }] },
        "配置值": { rich_text: [{ plain_text: configured }] },
      } }] });
    }
    sources.push(url.match(/data_sources\/([^/]+)/)?.[1]);
    return Response.json({ results: [] });
  };
  try {
    for (let i = 0; i < 3; i += 1) {
      const response = await worker.fetch(new Request("http://localhost/api/content/post/example"), {
        NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "fallback-source", NOTION_CONFIG_DATA_SOURCE_ID: "config-recovery",
      }, context);
      assert.equal(response.status, 404);
      await response.text();
    }
    assert.deepEqual(sources, ["fallback-source", configured, configured]);
    assert.equal(configReads, 2, "successful rows are reused after the failed read is retried");
  } finally { globalThis.fetch = originalFetch; }
});

test("empty search and obsolete warm requests never traverse the corpus", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => { calls += 1; return Response.json({ results: [] }); };
  try {
    for (const query of ["", "?warm=1", "?q=%20%20&warm=1"]) {
      const response = await worker.fetch(new Request(`http://localhost/api/content/search${query}`), {
        NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "empty-search-source",
      }, context);
      assert.equal(response.status, 200);
      assert.deepEqual((await response.json()).matches, []);
    }
    assert.equal(calls, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("expensive search misses share the per-IP quota through D1", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const counters = new Map();
  globalThis.fetch = async () => Response.json({ results: [], has_more: false });
  const db = {
    prepare(sql) {
      let values = [];
      return {
        bind(...params) { values = params; return this; },
        async first() {
          if (sql.includes("INSERT INTO request_rate_limits")) {
            const old = counters.get(values[0]);
            const row = !old || old.window_start <= values[2]
              ? { request_count: 1, window_start: values[1] }
              : { ...old, request_count: old.request_count + 1 };
            counters.set(values[0], row);
            return row;
          }
          return null;
        },
        async all() { return { results: [] }; },
        async run() { return { success: true }; },
      };
    },
  };
  try {
    const env = { ASSETS: assets, DB: db, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "shared-limit-source", NOTION_CONFIG_DATA_SOURCE_ID: "shared-limit-config" };
    for (let index = 0; index < 20; index++) {
      const response = await worker.fetch(new Request(`https://blog.530555.xyz/api/content/search?q=quota-${index}`, { headers: { "cf-connecting-ip": "192.0.2.123" } }), env, context);
      assert.equal(response.status, 200);
    }
    const blocked = await worker.fetch(new Request("https://blog.530555.xyz/api/content/search?q=quota-last", { headers: { "cf-connecting-ip": "192.0.2.123" } }), env, context);
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    assert.match([...counters.keys()][0], /^expensive:[a-f0-9]{64}$/, "D1 stores only a hash, not the client IP");
  } finally { globalThis.fetch = originalFetch; }
});

test("search uses the durable public body index and waits with skeletons before an empty result", async () => {
  const [worker, blog, article, css] = await Promise.all([
    readFile(new URL("../worker/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../app/components/BlogExplorer.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/ArticleClient.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(blog, /\/api\/content\/search\?warm=1/);
  assert.doesNotMatch(blog, /warmSearchIndex/);
  assert.doesNotMatch(blog, /requestIdleCallback/, "body indexing should start from search intent, not every homepage visit");
  assert.match(blog, /!visible\.length && searching && <div className="search-skeleton"/);
  assert.match(blog, /!visible\.length && !searching && !searchError && \(/);
  assert.match(css, /\.search-skeleton/);
  assert.match(worker, /\/api\/content\/rss-feeds/);
  assert.match(article, /\/api\/content\/rss-feeds\?slug=/);
  assert.match(article, /RSS READER/);
});

test("sitemap is generated from current Published posts and safely degrades", async () => {
  const worker = await loadWorker();
  const safe = await worker.fetch(new Request("http://localhost/sitemap.xml"), { ASSETS: assets }, context);
  const safeXml = await safe.text();
  assert.match(safeXml, /http:\/\/localhost\/<\/loc>/);
  assert.doesNotMatch(safeXml, /\/blog\//);
  const head = await worker.fetch(new Request("http://localhost/sitemap.xml", { method: "HEAD" }), { ASSETS: assets }, context);
  assert.equal(head.status, 200);
  assert.match(head.headers.get("content-type"), /application\/xml/);
  assert.equal(await head.text(), "");
  const canonical = await worker.fetch(new Request("http://localhost/sitemap.xml"), { ASSETS: assets, SITE_URL: "https://canonical.example" }, context);
  assert.match(await canonical.text(), /https:\/\/canonical\.example\/<\/loc>/);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init = {}) => {
    const body = JSON.parse(init.body || "{}");
    const pageQuery = body.filter?.and?.some((item) => item.property === "type" && item.select?.equals === "Page");
    return pageQuery
      ? Response.json({ results: [{ id: "rss-config-page", properties: { type: { select: { name: "Page" } }, title: { title: [{ plain_text: "RSS_" }] }, slug: { rich_text: [{ plain_text: "rss" }] }, summary: { rich_text: [] } } }], has_more: false })
      : Response.json({ results: [{ id: "sitemap-page", properties: {
        title: { title: [{ plain_text: "站点文章" }] }, slug: { rich_text: [{ plain_text: "a & b" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: { start: "2026-03-04" } }, password: { rich_text: [] },
      } }], has_more: false });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/sitemap.xml"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    const xml = await response.text();
    assert.match(xml, /\/blog\/a%20%26%20b<\/loc>/);
    assert.match(xml, /<lastmod>2026-03-04<\/lastmod>/);
    assert.doesNotMatch(xml, /\/page\/rss<\/loc>/);
    assert.equal(response.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=86400");
  } finally { globalThis.fetch = originalFetch; }
});

test("RSS is generated from current Published posts and safely degrades", async () => {
  const worker = await loadWorker();
  const safe = await worker.fetch(new Request("http://localhost/rss.xml"), { ASSETS: assets }, context);
  assert.equal(safe.status, 200);
  assert.match(safe.headers.get("content-type"), /application\/rss\+xml/);
  assert.doesNotMatch(await safe.text(), /<item>/);
  const head = await worker.fetch(new Request("http://localhost/rss.xml", { method: "HEAD" }), { ASSETS: assets }, context);
  assert.equal(head.status, 200);
  assert.match(head.headers.get("content-type"), /application\/rss\+xml/);
  assert.equal(await head.text(), "");

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ results: [{ id: "rss-page", created_time: "2026-01-01T00:00:00Z", properties: {
    title: { title: [{ plain_text: "旅行 & 开发" }] }, slug: { rich_text: [{ plain_text: "rss post" }] }, summary: { rich_text: [{ plain_text: "摘要 <测试>" }] }, category: { select: { name: "旅行游记" } }, tags: { multi_select: [] }, date: { date: { start: "2026-03-04" } }, password: { rich_text: [] },
  } }], has_more: false });
  try {
    const response = await worker.fetch(new Request("http://localhost/rss.xml"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    const xml = await response.text();
    assert.match(xml, /<title>旅行 &amp; 开发<\/title>/);
    assert.match(xml, /\/blog\/rss%20post<\/link>/);
    assert.match(xml, /摘要 &lt;测试&gt;/);
    assert.equal(response.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=86400");
  } finally { globalThis.fetch = originalFetch; }
});

test("health endpoint reports missing Notion configuration without leaking secrets", async () => {
  const worker = await loadWorker();
  const response = await worker.fetch(new Request("http://localhost/api/health"), { ASSETS: assets }, context);
  assert.deepEqual(await response.json(), { ok: true, notionConfigured: false });
  assert.equal(response.headers.get("cache-control"), "no-store");
  const head = await worker.fetch(new Request("http://localhost/api/health", { method: "HEAD" }), { ASSETS: assets }, context);
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const rejected = await worker.fetch(new Request("http://localhost/api/health", { method: "POST" }), { ASSETS: assets }, context);
  assert.equal(rejected.status, 405);
  assert.equal(rejected.headers.get("allow"), "GET, HEAD");
});

test("JSON gateways reject oversized or malformed bodies before calling Notion", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let upstreamCalls = 0;
  globalThis.fetch = async () => { upstreamCalls += 1; return Response.json({ results: [] }); };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
    const oversized = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "index", pageId: "11111111-1111-4111-8111-111111111111", padding: "x".repeat(20_000) }) }), env, context);
    assert.equal(oversized.status, 413);
    const wrongType = await worker.fetch(new Request("http://localhost/api/content/page-child", { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" }), env, context);
    assert.equal(wrongType.status, 415);
    let pulls = 0;
    let cancelled = false;
    const stream = new ReadableStream({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(9_000));
      },
      cancel() { cancelled = true; },
    });
    const streamed = await worker.fetch(new Request("http://localhost/api/content/child", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    }), env, context);
    assert.equal(streamed.status, 413);
    assert.equal(cancelled, true, "the request stream must be cancelled as soon as it crosses the limit");
    assert.ok(pulls <= 3, `oversized request should stop reading promptly, observed ${pulls} pulls`);
    assert.equal(upstreamCalls, 0, "invalid request bodies must not consume Notion quota");
  } finally { globalThis.fetch = originalFetch; }
});

test("D1 failures do not masquerade as an empty index and trigger a Notion rebuild", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let notionCalls = 0;
  globalThis.fetch = async () => { notionCalls += 1; return Response.json({ results: [] }); };
  const brokenDb = { prepare() { throw new Error("D1 unavailable"); } };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/search?q=test"), { ASSETS: assets, DB: brokenDb, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 502);
    assert.equal(notionCalls, 0, "a D1 outage must not fan out into a full Notion corpus traversal");
  } finally { globalThis.fetch = originalFetch; }
});

test("rate-limit maintenance runs daily, not on every incremental refresh", async () => {
  const worker = await loadWorker();
  const queries = [];
  const pending = [];
  const env = { ASSETS: assets, DB: { prepare(sql) {
    queries.push(sql);
    return { bind() { return this; }, async run() { return { success: true }; } };
  } } };
  const ctx = { waitUntil(promise) { pending.push(promise); } };
  await worker.scheduled({ scheduledTime: Date.parse("2026-10-07T03:00:00Z") }, env, ctx);
  await Promise.all(pending);
  assert.equal(queries.length, 0);
  await worker.scheduled({ scheduledTime: Date.parse("2026-10-07T03:15:00Z") }, env, ctx);
  await Promise.all(pending);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /DELETE FROM request_rate_limits/);
});

test("scheduled RSS refresh isolates one broken Notion page and continues with the rest", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let goodPageReads = 0;
  const pending = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/data_sources/cron-resilience/query")) return Response.json({ results: [
      { id: "broken-news", properties: { type: { select: { name: "Page" } }, status: { select: { name: "Published" } }, title: { title: [{ plain_text: "资讯一" }] }, slug: { rich_text: [{ plain_text: "news-one" }] } } },
      { id: "healthy-news", properties: { type: { select: { name: "Page" } }, status: { select: { name: "Published" } }, title: { title: [{ plain_text: "资讯二" }] }, slug: { rich_text: [{ plain_text: "news-two" }] } } },
    ], has_more: false });
    if (url.includes("/blocks/broken-news/children")) return Response.json({ message: "broken page" }, { status: 403 });
    if (url.includes("/blocks/healthy-news/children")) { goodPageReads += 1; return Response.json({ results: [], has_more: false }); }
    throw new Error(`unexpected scheduled request: ${url}`);
  };
  try {
    const nextHourUtc = Math.ceil(Date.now() / 3_600_000) * 3_600_000;
    await worker.scheduled({ scheduledTime: nextHourUtc, cron: "0 * * * *" }, { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "cron-resilience", NOTION_CONFIG_DATA_SOURCE_ID: "cron-config-resilience" }, {
      waitUntil(promise) { pending.push(promise); },
      passThroughOnException() {},
    });
    await Promise.all(pending);
    assert.equal(goodPageReads, 1, "a later feed page must still refresh after an earlier page fails");
  } finally { globalThis.fetch = originalFetch; }
});

test("child databases expose only explicitly allowlisted safe properties", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const rootId = "11111111-1111-4111-8111-111111111119";
  const databaseId = "22222222-2222-4222-8222-222222222229";
  const databaseSourceId = "33333333-3333-4333-8333-333333333339";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/data_sources/config-db-fields/query")) return Response.json({ results: [{ properties: {
      "启用": { checkbox: true },
      "配置名": { title: [{ plain_text: "DATABASE_PUBLIC_FIELDS" }] },
      "配置值": { rich_text: [{ plain_text: "公开字段,密码字段,计算字段" }] },
    } }] });
    if (url.includes("/data_sources/content-db-fields/query")) return Response.json({ results: [{ id: rootId, properties: {
      title: { title: [{ plain_text: "数据库文章" }] }, slug: { rich_text: [{ plain_text: "database-test" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] },
      type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
    } }] });
    if (url.includes(`/blocks/${rootId}/children`)) return Response.json({ results: [{ id: databaseId, type: "child_database", has_children: false, child_database: { title: "测试数据库" } }], has_more: false });
    if (url.includes(`/databases/${databaseId}`)) return Response.json({ title: [{ plain_text: "测试数据库" }], data_sources: [{ id: databaseSourceId }] });
    if (url.includes(`/data_sources/${databaseSourceId}/query`)) return Response.json({ results: [{ id: "row-1", properties: {
      名称: { type: "title", title: [{ plain_text: "公开条目" }] },
      公开字段: { type: "rich_text", rich_text: [{ plain_text: "可以展示" }] },
      隐藏字段: { type: "email", email: "private@example.com" },
      密码字段: { type: "password", password: "secret" },
      计算字段: { type: "formula", formula: { string: "derived secret" } },
    } }] });
    throw new Error(`unexpected Notion request: ${url}`);
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/database", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "database-test", databaseId }),
    }), {
      ASSETS: assets,
      NOTION_TOKEN: "test-token",
      NOTION_DATA_SOURCE_ID: "content-db-fields",
      NOTION_CONFIG_DATA_SOURCE_ID: "config-db-fields",
    }, context);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.database.rows[0].title, "公开条目");
    assert.deepEqual(payload.database.rows[0].fields, [{ name: "公开字段", value: "可以展示" }]);
    assert.doesNotMatch(JSON.stringify(payload), /private@example|secret|derived/);
  } finally { globalThis.fetch = originalFetch; }
});

test("Notion HEIC files use the same-origin conversion endpoint", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const pageId = "11111111-1111-4111-8111-111111111111";
  const imageId = "22222222-2222-4222-8222-222222222222";
  const lastEdited = "2026-08-30T00:00:00.000Z";
  const source = "https://prod-files-secure.s3.us-west-2.amazonaws.com/workspace/photo.HEIC?signature=test";
  globalThis.fetch = async (input) => String(input).includes("/children")
    ? Response.json({ results: [
      { id: imageId, type: "image", has_children: false, image: { type: "file_upload", file: { url: source }, caption: [] } },
      { id: "33333333-3333-4333-8333-333333333333", type: "image", has_children: false, image: { type: "external", external: { url: "https://images.example.com/photo.heic" }, caption: [] } },
    ], has_more: false })
    : Response.json({ results: [{ id: pageId, last_edited_time: lastEdited, properties: {
      title: { title: [{ plain_text: "照片" }] }, slug: { rich_text: [{ plain_text: "photo" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] },
      type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
    } }] });
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/post/photo"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    const payload = await response.json();
    const gateway = new URL(payload.blocks[0].url, "http://localhost");
    assert.equal(gateway.pathname, "/_notion/media");
    assert.equal(gateway.searchParams.get("id"), imageId);
    assert.equal(gateway.searchParams.get("root"), pageId);
    assert.equal(gateway.searchParams.get("owner"), pageId);
    assert.equal(gateway.searchParams.get("rootVersion"), lastEdited);
    assert.ok(Number(gateway.searchParams.get("expires")) > Math.floor(Date.now() / 1000));
    assert.match(gateway.searchParams.get("signature"), /^[A-Za-z0-9_-]{43}$/);
    assert.equal(gateway.searchParams.has("url"), false, "expiring Notion URLs must not be exposed to the client");
    assert.equal(payload.blocks[1].url, "https://images.example.com/photo.heic", "non-allowlisted external images must not be proxied");
  } finally { globalThis.fetch = originalFetch; }
});

test("Notion image gateway proxies allowlisted HEIC and rejects SSRF hosts", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const pageId = "44444444-4444-4444-8444-444444444444";
  const imageId = "55555555-5555-4555-8555-555555555555";
  const source = "https://prod-files-secure.s3.us-west-2.amazonaws.com/workspace/photo.heic?signature=fresh";
  const lastEdited = "2026-08-30T00:00:00.000Z";
  let currentRootVersion = lastEdited;
  let upstreamImageFetches = 0;
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/data_sources/")) return Response.json({ results: [{ id: pageId, last_edited_time: lastEdited, properties: {
      title: { title: [{ plain_text: "照片" }] }, slug: { rich_text: [{ plain_text: "photo" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] },
      type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
    } }] });
    if (url.includes("/children")) return Response.json({ results: [{ id: imageId, type: "image", has_children: false, image: { type: "file_upload", file: { url: source }, caption: [] } }], has_more: false });
    if (url.includes(`/pages/${pageId}`)) return Response.json({ object: "page", id: pageId, last_edited_time: currentRootVersion, archived: false, in_trash: false, properties: { type: { select: { name: "Post" } }, status: { select: { name: "Published" } }, slug: { rich_text: [{ plain_text: "photo" }] }, password: { rich_text: [] } } });
    if (url.includes(`/blocks/${imageId}`)) return Response.json({ object: "block", id: imageId, parent: { type: "page_id", page_id: pageId }, type: "image", image: { type: "file", file: { url: source } } });
    upstreamImageFetches++;
    assert.equal(new URL(url).hostname, "prod-files-secure.s3.us-west-2.amazonaws.com");
    assert.equal(init.redirect, "manual");
    return new Response("heic-binary", { headers: { "content-type": "image/heic" } });
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
    const article = await worker.fetch(new Request("http://localhost/api/content/post/photo"), env, context);
    const gatewayUrl = (await article.json()).blocks[0].url;
    const response = await worker.fetch(new Request(new URL(gatewayUrl, "http://localhost")), env, context);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/heic");
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(await response.text(), "heic-binary");

    currentRootVersion = "2026-08-30T00:01:00.000Z";
    const revoked = await worker.fetch(new Request(new URL(gatewayUrl, "http://localhost")), env, context);
    assert.equal(revoked.status, 404, "editing or withdrawing the root page must revoke previously issued media URLs");

    const blockedUrl = new URL(gatewayUrl, "http://localhost");
    blockedUrl.searchParams.set("signature", "invalid");
    const blocked = await worker.fetch(new Request(blockedUrl), env, context);
    assert.equal(blocked.status, 403);
    assert.equal(upstreamImageFetches, 1, "unsigned image requests must never reach the upstream file host");
  } finally { globalThis.fetch = originalFetch; }
});

test("Notion image gateway rejects non-image upstream payloads", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const pageId = "66666666-6666-4666-8666-666666666666";
  const imageId = "77777777-7777-4777-8777-777777777777";
  const source = "https://prod-files-secure.s3.us-west-2.amazonaws.com/workspace/photo.heic?signature=fresh";
  const lastEdited = "2026-08-30T00:00:00.000Z";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/data_sources/")) return Response.json({ results: [{ id: pageId, last_edited_time: lastEdited, properties: {
      title: { title: [{ plain_text: "照片" }] }, slug: { rich_text: [{ plain_text: "photo" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] },
      type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
    } }] });
    if (url.includes("/children")) return Response.json({ results: [{ id: imageId, type: "image", has_children: false, image: { type: "file_upload", file: { url: source }, caption: [] } }], has_more: false });
    if (url.includes(`/pages/${pageId}`)) return Response.json({ object: "page", id: pageId, last_edited_time: lastEdited, archived: false, in_trash: false, properties: { type: { select: { name: "Post" } }, status: { select: { name: "Published" } }, slug: { rich_text: [{ plain_text: "photo" }] }, password: { rich_text: [] } } });
    if (url.includes(`/blocks/${imageId}`)) return Response.json({ object: "block", id: imageId, parent: { type: "page_id", page_id: pageId }, type: "image", image: { type: "file", file: { url: source } } });
    return new Response("not-an-image", { headers: { "content-type": "text/html" } });
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
    const article = await worker.fetch(new Request("http://localhost/api/content/post/photo"), env, context);
    const gatewayUrl = (await article.json()).blocks[0].url;
    const response = await worker.fetch(new Request(new URL(gatewayUrl, "http://localhost")), env, context);
    assert.equal(response.status, 415);
    assert.deepEqual(await response.json(), { error: "Unsupported media response" });
  } finally { globalThis.fetch = originalFetch; }
});

test("content endpoint maps only filtered metadata while keeping browser responses fresh", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let requestBody;
  globalThis.fetch = async (input, init) => {
    assert.equal(init.headers.authorization, "Bearer test-token");
    if (String(input).includes("99999999-9999-4999-8999-999999999991")) return Response.json({ results: [
      { id: "author", properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "AUTHOR" }] }, "配置值": { rich_text: [{ plain_text: "Notion 作者" }] }, "其他私密项": { rich_text: [{ plain_text: "不得输出" }] } } },
      { id: "since", properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "`SINCE`" }] }, "配置值": { rich_text: [{ plain_text: "始于 2019 年" }] } } },
      { id: "quotes", properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "FOOTER_QUOTES" }] }, "配置值": { rich_text: [{ plain_text: "第一句｜第二句\n第三句 | 第四句" }] } } },
      { id: "count-text", properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "POST_COUNT_TEXT" }] }, "配置值": { rich_text: [{ plain_text: "共 {count} 篇" }] } } },
      { id: "credit", properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "FOOTER_CREDIT" }] }, "配置值": { rich_text: [{ plain_text: "由 Notion 与 Cloudflare 驱动" }] } } },
      { id: "repository", properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "REPOSITORY_URL" }] }, "配置值": { rich_text: [{ plain_text: "https://github.com/example/blog" }] } } },
      { id: "disabled", properties: { "启用": { checkbox: false }, "配置名": { title: [{ plain_text: "AUTHOR" }] }, "配置值": { rich_text: [{ plain_text: "禁用作者" }] } } },
    ] });
    assert.match(String(input), /\/v1\/data_sources\/source-id\/query$/);
    const body = JSON.parse(init.body);
    if (body.filter.and.some((item) => item.or?.some((entry) => entry.select?.equals === "Link"))) return Response.json({ results: [
      { id: "rss", properties: { type: { select: { name: "Page" } }, title: { title: [{ plain_text: "RSS" }] }, slug: { rich_text: [{ plain_text: "rss/feed.xml" }] }, summary: { rich_text: [{ plain_text: "订阅" }] }, icon: { rich_text: [] } } },
      { id: "tool", icon: { type: "emoji", emoji: "👾" }, properties: { type: { select: { name: "Link" } }, title: { title: [{ plain_text: "超焦距" }] }, slug: { rich_text: [{ plain_text: "https://tool.example" }] }, summary: { rich_text: [{ plain_text: "跳转hd" }] }, icon: { rich_text: [] } } },
      { id: "annotated", properties: { type: { select: { name: "Link" } }, title: { title: [{ plain_text: "带跳转的工具" }] }, slug: { rich_text: [{ plain_text: "links" }] }, summary: { rich_text: [{ plain_text: "Notion 注释链接", href: "https://annotated.example" }] }, icon: { rich_text: [] } } },
      { id: "archive", properties: { type: { select: { name: "Link" } }, title: { title: [{ plain_text: "历史归档" }] }, slug: { rich_text: [{ plain_text: "/archive" }] }, summary: { rich_text: [] }, icon: { rich_text: [] } } },
      { id: "99999999-9999-4999-8999-999999999994", properties: { type: { select: { name: "Page" } }, title: { title: [{ plain_text: "关于我_" }] }, slug: { rich_text: [{ plain_text: "me" }] }, summary: { rich_text: [] }, icon: { rich_text: [] } } },
      { id: "99999999-9999-4999-8999-999999999992", properties: { type: { select: { name: "Page" } }, title: { title: [{ plain_text: "资讯_" }] }, slug: { rich_text: [{ plain_text: "links" }] }, summary: { rich_text: [] }, icon: { rich_text: [] } } },
      { id: "notice", created_time: "2026-08-13T00:00:00Z", icon: { type: "emoji", emoji: "📣" }, properties: { type: { select: { name: "Notice" } }, title: { title: [{ plain_text: "新的公告" }] }, summary: { rich_text: [{ plain_text: "新的副句" }] }, date: { date: { start: "2026-08-13" } } } },
      { id: "broken", properties: { title: { title: [{ plain_text: "资讯" }] }, slug: { rich_text: [{ plain_text: "links" }] }, summary: { rich_text: [] }, icon: { rich_text: [] } } },
    ] });
    requestBody = body;
    return Response.json({ results: [{ id: "page-1", created_time: "2026-01-01T00:00:00Z", icon: { type: "emoji", emoji: "✦" }, properties: {
      title: { title: [{ plain_text: "公开文章" }] }, slug: { rich_text: [{ plain_text: "public-post" }] }, summary: { rich_text: [{ plain_text: "摘要" }] },
      category: { select: { name: "旅行游记" } }, tags: { multi_select: [{ name: "旅行" }] }, date: { date: { start: "2026-01-02" } }, password: { rich_text: [] },
    } }] });
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id", NOTION_CONFIG_DATA_SOURCE_ID: "99999999-9999-4999-8999-999999999991" };
    const response = await worker.fetch(new Request("http://localhost/api/content/posts"), env, context);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=86400");
    const payload = await response.json();
    assert.equal(payload.posts[0].slug, "public-post");
    assert.deepEqual(payload.posts[0].tags, ["旅行"]);
    assert.deepEqual(payload.links.map((link) => [link.title, link.href, link.kind]), [["RSS", "/rss.xml", "rss"], ["超焦距", "https://tool.example", "tool"], ["带跳转的工具", "https://annotated.example", "tool"], ["关于我", "/about", "nav"], ["资讯", "/page/links", "nav"]]);
    assert.equal(payload.config.author, "Notion 作者");
    assert.equal(payload.config.since, "2019");
    assert.deepEqual(payload.notice, { id: "notice", title: "新的公告", summary: "新的副句", icon: "📣", date: "2026-08-13" });
    assert.equal("homeNotice" in payload.config, false);
    assert.equal(payload.config.postCountText, "共 {count} 篇");
    assert.equal(payload.config.footerCredit, "由 Notion 与 Cloudflare 驱动");
    assert.equal(payload.config.repositoryUrl, "https://github.com/example/blog");
    assert.deepEqual(payload.config.footerQuotes, [{ lead: "第一句", sub: "第二句" }, { lead: "第三句", sub: "第四句" }]);
    assert.doesNotMatch(JSON.stringify(payload), /不得输出|禁用作者/);
    assert.deepEqual(requestBody.filter.and.map((item) => item.property), ["type", "status"]);
    const head = await worker.fetch(new Request("http://localhost/api/content/posts", { method: "HEAD" }), env, context);
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
  } finally { globalThis.fetch = originalFetch; }
});

test("published link file icons use a stable, restricted same-origin image endpoint", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const pageId = "28fad771-48f4-4081-8180-cb057dcb27fe";
  const page = { id: pageId, last_edited_time: "2026-11-06T00:00:00.000Z", icon: { type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/icons/palette.svg?temporary=1" } }, properties: {
    type: { select: { name: "Link" } }, status: { select: { name: "Published" } }, title: { title: [{ plain_text: "色卡" }] }, slug: { rich_text: [{ plain_text: "https://example.com" }] }, summary: { rich_text: [] },
  } };
  let imageRequests = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/data_sources/icon-config/query")) return Response.json({ results: [] });
    if (url.includes("/data_sources/icon-content/query")) return Response.json({ results: [page] });
    if (url.startsWith("https://prod-files-secure.s3.us-west-2.amazonaws.com/")) { imageRequests++; return new Response("<svg xmlns='http://www.w3.org/2000/svg'/>", { headers: { "content-type": "image/svg+xml" } }); }
    throw new Error(`Unexpected upstream ${url}`);
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "icon-content", NOTION_CONFIG_DATA_SOURCE_ID: "icon-config" };
    const navigation = await worker.fetch(new Request("http://localhost/api/content/navigation"), env, context);
    const link = (await navigation.json()).links[0];
    assert.match(link.iconImage, new RegExp(`^/_notion/link-icon/${pageId}\\?v=`));
    assert.doesNotMatch(link.iconImage, /temporary/);
    const image = await worker.fetch(new Request(`http://localhost${link.iconImage}`), env, context);
    assert.equal(image.status, 200);
    assert.match(image.headers.get("content-type"), /image\/svg\+xml/);
    assert.match(image.headers.get("content-security-policy"), /sandbox/);
    page.properties.status.select.name = "Draft";
    assert.equal((await worker.fetch(new Request(`http://localhost${link.iconImage}`), env, context)).status, 404);
    page.properties.status.select.name = "Published";
    page.icon.file.url = "https://evil.example/palette.svg";
    assert.equal((await worker.fetch(new Request(`http://localhost${link.iconImage}`), env, context)).status, 404);
    assert.equal(imageRequests, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("navigation endpoint returns only live Notion-configured jump links", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ results: [
    { id: "tool", icon: { type: "emoji", emoji: "🧭" }, properties: { type: { select: { name: "Link" } }, title: { title: [{ plain_text: "导航工具" }] }, slug: { rich_text: [{ plain_text: "打开", href: "https://nav.example" }] }, summary: { rich_text: [] } } },
    { id: "uppercase-url", properties: { type: { select: { name: "Link" } }, title: { title: [{ plain_text: "URL 属性工具" }] }, slug: { rich_text: [{ plain_text: "tool" }] }, URL: { url: "https://uppercase.example/tool" }, summary: { rich_text: [] } } },
    { id: "99999999-9999-4999-8999-999999999994", properties: { type: { select: { name: "Page" } }, title: { title: [{ plain_text: "关于我_" }] }, slug: { rich_text: [{ plain_text: "me" }] }, summary: { rich_text: [] } } },
    { id: "99999999-9999-4999-8999-999999999992", properties: { type: { select: { name: "Page" } }, title: { title: [{ plain_text: "资讯_" }] }, slug: { rich_text: [{ plain_text: "links" }] }, summary: { rich_text: [] } } },
    { id: "99999999-9999-4999-8999-999999999993", properties: { type: { select: { name: "Page" } }, title: { title: [{ plain_text: "RSS_" }] }, slug: { rich_text: [{ plain_text: "rss-page" }] }, summary: { rich_text: [] } } },
    { id: "invalid", properties: { title: { title: [{ plain_text: "无效跳转" }] }, slug: { rich_text: [{ plain_text: "javascript:alert(1)" }] }, summary: { rich_text: [] } } },
  ] });
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/navigation"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=86400");
    assert.deepEqual(await response.json(), { links: [
      { id: "tool", title: "导航工具", href: "https://nav.example", summary: "", icon: "🧭", external: true, kind: "tool" },
      { id: "uppercase-url", title: "URL 属性工具", href: "https://uppercase.example/tool", summary: "", icon: "", external: true, kind: "tool" },
      { id: "99999999-9999-4999-8999-999999999994", title: "关于我", href: "/about", summary: "", icon: "", external: false, kind: "nav" },
      { id: "99999999-9999-4999-8999-999999999992", title: "资讯", href: "/page/links", summary: "", icon: "", external: false, kind: "nav" },
      { id: "99999999-9999-4999-8999-999999999993", title: "RSS", href: "/rss.xml", summary: "", icon: "", external: false, kind: "rss" },
    ], source: "notion" });
  } finally { globalThis.fetch = originalFetch; }
});

test("public JSON endpoints reuse the edge cache across Worker isolates", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const entries = new Map();
  let upstreamCalls = 0;
  globalThis.caches = {
    default: {
      async match(key) { return entries.get(key.url)?.clone(); },
      async put(key, response) { entries.set(key.url, response.clone()); },
    },
  };
  globalThis.fetch = async () => {
    upstreamCalls += 1;
    return Response.json({ results: [
      { id: "author", properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "AUTHOR" }] }, "配置值": { rich_text: [{ plain_text: "缓存作者" }] } } },
    ] });
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_CONFIG_DATA_SOURCE_ID: "edge-config" };
    const first = await worker.fetch(new Request("https://cache.example/api/content/config"), env, context);
    const second = await worker.fetch(new Request("https://cache.example/api/content/config?utm_source=test&random=123"), env, context);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(first.headers.get("x-blog-cache"), "miss");
    assert.equal(second.headers.get("x-blog-cache"), "hit");
    assert.equal(upstreamCalls, 1, "the second request should not traverse Notion");
    assert.deepEqual(await second.json(), await first.clone().json());
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});

test("public article chunks reuse edge cache across isolates while private articles never enter it", async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  const entries = new Map();
  const puts = [];
  let publicQueries = 0;
  let publicBlocks = 0;
  let privateQueries = 0;
  globalThis.caches = {
    default: {
      async match(key) { return entries.get(key.url)?.clone(); },
      async put(key, response) { puts.push(key.url); entries.set(key.url, response.clone()); },
    },
  };
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("/blocks/public-page/children")) { publicBlocks += 1; return Response.json({ results: [], has_more: false }); }
    if (url.includes("/data_sources/content-cache-test/query")) {
      const body = JSON.parse(String(init.body || "{}"));
      const serialized = JSON.stringify(body);
      const locked = serialized.includes("private-cache-test");
      if (locked) privateQueries += 1;
      else publicQueries += 1;
      return Response.json({ results: [{ id: locked ? "private-page" : "public-page", properties: {
        title: { title: [{ plain_text: locked ? "私密文章" : "公开文章" }] },
        slug: { rich_text: [{ plain_text: locked ? "private-cache-test" : "public-cache-test" }] },
        summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null },
        password: { rich_text: locked ? [{ plain_text: "do-not-cache" }] : [] },
        type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
      } }] });
    }
    throw new Error(`unexpected Notion request: ${url}`);
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "content-cache-test" };
    const firstWorker = await loadWorker();
    const first = await firstWorker.fetch(new Request("https://cache.example/api/content/post/public-cache-test"), env, context);
    const secondWorker = await loadWorker();
    const second = await secondWorker.fetch(new Request("https://cache.example/api/content/post/public-cache-test"), env, context);
    assert.equal(first.headers.get("x-blog-cache"), "miss");
    assert.equal(second.headers.get("x-blog-cache"), "hit");
    assert.equal(publicQueries, 2, "warm content must revalidate its publication/password metadata");
    assert.equal(publicBlocks, 1, "the cached second request must not traverse article blocks");
    const putsBeforePrivate = puts.length;
    const privateFirst = await firstWorker.fetch(new Request("https://cache.example/api/content/post/private-cache-test"), env, context);
    const privateSecond = await secondWorker.fetch(new Request("https://cache.example/api/content/post/private-cache-test"), env, context);
    assert.equal((await privateFirst.json()).locked, true);
    assert.equal((await privateSecond.json()).locked, true);
    assert.equal(privateQueries, 2, "private metadata is revalidated and never read from shared cache");
    assert.equal(puts.length, putsBeforePrivate, "private article responses must never be written to Cache API");
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});

test("navigation endpoint follows Notion pagination", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const cursors = [];
  globalThis.fetch = async (_input, init = {}) => {
    const body = JSON.parse(init.body || "{}");
    cursors.push(body.start_cursor);
    const page = (id, titleText, slug) => ({ id, properties: {
      type: { select: { name: "Link" } },
      title: { title: [{ plain_text: titleText }] },
      slug: { rich_text: [{ plain_text: slug }] },
      summary: { rich_text: [] },
    } });
    return body.start_cursor
      ? Response.json({ results: [page("second", "第二个工具", "https://second.example")], has_more: false })
      : Response.json({ results: [page("first", "第一个工具", "https://first.example")], has_more: true, next_cursor: "page-2" });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/navigation"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).links.map((link) => link.id), ["first", "second"]);
    assert.deepEqual(cursors, [undefined, "page-2"]);
  } finally { globalThis.fetch = originalFetch; }
});

test("legacy icon properties accept one emoji and reject icon classes or mixed text", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ results: [
    { id: "native", icon: { type: "emoji", emoji: "📷" }, properties: { type: { select: { name: "Link" } }, title: { title: [{ plain_text: "原生图标" }] }, slug: { rich_text: [{ plain_text: "https://native.example" }] }, icon: { rich_text: [{ plain_text: "fas fa-camera" }] } } },
    { id: "legacy", properties: { type: { select: { name: "Link" } }, title: { title: [{ plain_text: "旧字段 Emoji" }] }, slug: { rich_text: [{ plain_text: "https://legacy.example" }] }, icon: { rich_text: [{ plain_text: "👨‍💻" }] } } },
    { id: "class", properties: { type: { select: { name: "Link" } }, title: { title: [{ plain_text: "图标类" }] }, slug: { rich_text: [{ plain_text: "https://class.example" }] }, icon: { rich_text: [{ plain_text: "fas fa-info" }] } } },
    { id: "mixed", properties: { type: { select: { name: "Link" } }, title: { title: [{ plain_text: "混合文本" }] }, slug: { rich_text: [{ plain_text: "https://mixed.example" }] }, icon: { rich_text: [{ plain_text: "fas fa-info 😀" }] } } },
  ] });
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/navigation"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(payload.links.map((link) => [link.id, link.icon]), [
      ["native", "📷"],
      ["legacy", "👨‍💻"],
      ["class", ""],
      ["mixed", ""],
    ]);
  } finally { globalThis.fetch = originalFetch; }
});

test("public config endpoint exposes only the public footer, author, and year allowlist", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    assert.match(String(input), /\/v1\/data_sources\/config-source\/query$/);
    return Response.json({ results: [
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "AUTHOR" }] }, "配置值": { rich_text: [{ plain_text: "louis16s" }] } } },
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "SINCE" }] }, "配置值": { rich_text: [{ plain_text: "2020" }] } } },
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "THEME_MODE" }] }, "配置值": { rich_text: [{ plain_text: "dark" }] } } },
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "THEME_PRESET" }] }, "配置值": { rich_text: [{ plain_text: "forest" }] } } },
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "LIGHT_ACCENT" }] }, "配置值": { rich_text: [{ plain_text: "#4f745d" }] } } },
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "DARK_TEXT" }] }, "配置值": { rich_text: [{ plain_text: "red; background:url(x)" }] } } },
      { last_edited_time: "2026-08-13T01:02:03.000Z", properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "AVATAR_URL" }] }, "配置值": { rich_text: [{ plain_text: "https://legacy.example/avatar.jpg" }] }, "图片": { files: [{ type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/config/avatar.jpg?signature=temporary" } }] } } },
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "SECRET" }] }, "配置值": { rich_text: [{ plain_text: "never-leak" }] } } },
      { properties: { "配置名": { title: [{ plain_text: "AUTHOR" }] }, "配置值": { rich_text: [{ plain_text: "缺少启用字段" }] } } },
    ] });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/config"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_CONFIG_DATA_SOURCE_ID: "config-source" }, context);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=86400");
    const payload = await response.json();
    assert.equal(payload.source, "notion");
    assert.equal(payload.config.author, "louis16s");
    assert.equal(payload.config.since, "2020");
    assert.equal(payload.config.themeMode, "dark");
    assert.equal(payload.config.themePreset, "forest");
    assert.equal(payload.config.lightAccent, "#4f745d");
    assert.equal(payload.config.darkText, "");
    assert.equal(payload.config.avatarUrl, `/_notion/config-image/AVATAR_URL?v=${Date.parse("2026-08-13T01:02:03.000Z").toString(36)}`);
    assert.ok(payload.config.footerQuotes.length >= 6);
    assert.doesNotMatch(JSON.stringify(payload), /never-leak|缺少启用字段/);
  } finally { globalThis.fetch = originalFetch; }
});

test("Config file images use stable same-origin paths and refresh Notion signatures", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let fileFetches = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes("/data_sources/config-source/query")) return Response.json({ results: [
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "OG_IMAGE_URL" }] }, "图片": { files: [{ type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/config/og.jpg?signature=fresh" } }] } } },
    ] });
    fileFetches += 1;
    assert.equal(new URL(url).hostname, "prod-files-secure.s3.us-west-2.amazonaws.com");
    assert.equal(init.redirect, "manual");
    return new Response("jpeg-binary", { headers: { "content-type": "image/jpeg", "content-length": "11" } });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/_notion/config-image/OG_IMAGE_URL"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_CONFIG_DATA_SOURCE_ID: "config-source" }, context);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    assert.match(response.headers.get("cache-control"), /stale-while-revalidate/);
    assert.equal(await response.text(), "jpeg-binary");
    assert.equal(fileFetches, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("Config image gateway rejects malformed keys and oversized streaming bodies", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    if (String(input).includes("/data_sources/config-source/query")) return Response.json({ results: [
      { properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "OG_IMAGE_URL" }] }, "图片": { files: [{ file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/config/large.jpg?signature=fresh" } }] } } },
    ] });
    const chunks = [new Uint8Array(6 * 1024 * 1024), new Uint8Array(6 * 1024 * 1024), new Uint8Array(1)];
    return new Response(new ReadableStream({ pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    } }), { headers: { "content-type": "image/jpeg" } });
  };
  try {
    const malformed = await worker.fetch(new Request("http://localhost/_notion/config-image/%"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_CONFIG_DATA_SOURCE_ID: "config-source" }, context);
    assert.equal(malformed.status, 404);
    const oversized = await worker.fetch(new Request("http://localhost/_notion/config-image/OG_IMAGE_URL"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_CONFIG_DATA_SOURCE_ID: "config-source" }, context);
    assert.equal(oversized.status, 413);
    assert.deepEqual(await oversized.json(), { error: "Config image is too large" });
  } finally { globalThis.fetch = originalFetch; }
});

test("Config normalization is isolated, supports empty-field fallback, and coalesces reads", async () => {
  const [workerSource, configSource] = await Promise.all([
    readFile(new URL("../worker/index.ts", import.meta.url), "utf8"),
    readFile(new URL("../worker/site-config.ts", import.meta.url), "utf8"),
  ]);
  assert.doesNotMatch(workerSource, /function toPublicSiteConfig/);
  assert.match(configSource, /export function toPublicSiteConfig/);

  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = async () => {
    reads += 1;
    return Response.json({ results: [{ properties: {
      "启用": { checkbox: true },
      "配置名": { title: [] },
      title: { title: [{ plain_text: "AUTHOR" }] },
      "链接": { url: "" },
      "配置值": { rich_text: [{ plain_text: "  fallback author  " }] },
    } }], has_more: false });
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_CONFIG_DATA_SOURCE_ID: "config-source" };
    const [first, second] = await Promise.all([
      worker.fetch(new Request("http://localhost/api/content/config"), env, context),
      worker.fetch(new Request("http://localhost/api/content/config"), env, context),
    ]);
    assert.equal((await first.json()).config.author, "fallback author");
    assert.equal((await second.json()).config.author, "fallback author");
    assert.equal(reads, 1, "concurrent consumers should share one Config query");
  } finally { globalThis.fetch = originalFetch; }
});

test("public config endpoint follows pagination before resolving AUTHOR and SINCE", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (_input, init) => {
    calls += 1;
    const body = JSON.parse(init.body);
    if (calls === 1) {
      assert.equal(body.start_cursor, undefined);
      return Response.json({
        results: [{ properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "AUTHOR" }] }, "配置值": { rich_text: [{ plain_text: "分页作者" }] } } }],
        has_more: true,
        next_cursor: "config-page-2",
      });
    }
    assert.equal(body.start_cursor, "config-page-2");
    return Response.json({
      results: [{ properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "SINCE" }] }, "配置值": { rich_text: [{ plain_text: "始于 2018" }] } } }],
      has_more: false,
    });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/config"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_CONFIG_DATA_SOURCE_ID: "config-source" }, context);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.config.author, "分页作者");
    assert.equal(payload.config.since, "2018");
    assert.ok(payload.config.footerQuotes.length >= 6);
    assert.equal(calls, 2);
  } finally { globalThis.fetch = originalFetch; }
});

test("password-protected articles never return blocks before successful unlock", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return Response.json({ results: [{ id: "private-page", created_time: "2026-01-01T00:00:00Z", properties: {
      title: { title: [{ plain_text: "私密文章" }] }, slug: { rich_text: [{ plain_text: "private" }] }, summary: { rich_text: [] }, category: { select: { name: "心情随笔" } }, tags: { multi_select: [] }, date: { date: { start: "2026-01-01" } }, password: { rich_text: [{ plain_text: "correct" }] },
    } }] });
  };
  try {
    const env = { ASSETS: assets, DB: createRateLimitDb(), NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
    const locked = await worker.fetch(new Request("http://localhost/api/content/post/private"), env, context);
    assert.equal(locked.status, 200);
    assert.deepEqual(await locked.json(), { post: { id: "private-page", title: "私密文章", slug: "private", summary: "", category: "心情随笔", tags: [], date: "2026-01-01", icon: "", locked: true }, locked: true });
    assert.equal(calls, 1, "block children must not be requested while locked");

    const wrong = await worker.fetch(new Request("http://localhost/api/content/post/private", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "wrong" }) }), env, context);
    assert.equal(wrong.status, 401);
    assert.equal((await wrong.json()).error, "密码不正确");
  } finally { globalThis.fetch = originalFetch; }
});

test("correct password unlocks normalized content", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const pageId = "88888888-8888-4888-8888-888888888888";
  const imageId = "99999999-9999-4999-8999-999999999999";
  const imageSource = "https://prod-files-secure.s3.us-west-2.amazonaws.com/workspace/private.jpg?signature=fresh";
  const lastEdited = "2026-08-30T00:00:00.000Z";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/children")) return Response.json({ results: [
      { id: "block-1", type: "paragraph", has_children: false, paragraph: { rich_text: [
        { plain_text: "正文内容", href: "javascript:alert(1)", annotations: {} },
        { plain_text: "安全链接", href: "https://example.com/read", annotations: {} },
      ] } },
      { id: imageId, type: "image", has_children: false, image: { type: "file_upload", file: { url: imageSource }, caption: [] } },
      { id: "aaaaaaaa-1111-4111-8111-111111111111", type: "video", has_children: false, video: { type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/workspace/private.mp4?signature=fresh" }, caption: [] } },
      { id: "aaaaaaaa-2222-4222-8222-222222222222", type: "audio", has_children: false, audio: { type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/workspace/private.mp3?signature=fresh" }, caption: [] } },
      { id: "aaaaaaaa-3333-4333-8333-333333333333", type: "pdf", has_children: false, pdf: { type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/workspace/private.pdf?signature=fresh" }, caption: [] } },
      { id: "aaaaaaaa-4444-4444-8444-444444444444", type: "file", has_children: false, file: { type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/workspace/private.zip?signature=fresh" }, caption: [] } },
    ], has_more: false });
    if (url.includes(`/pages/${pageId}`)) return Response.json({ object: "page", id: pageId, last_edited_time: lastEdited, archived: false, in_trash: false, properties: { type: { select: { name: "Post" } }, status: { select: { name: "Published" } }, slug: { rich_text: [{ plain_text: "unlock" }] }, password: { rich_text: [{ plain_text: "correct" }] } } });
    if (url.includes(`/blocks/${imageId}`)) return Response.json({ object: "block", id: imageId, parent: { type: "page_id", page_id: pageId }, type: "image", image: { type: "file", file: { url: imageSource } } });
    if (url.startsWith("https://prod-files-secure")) return new Response("jpeg", { headers: { "content-type": "image/jpeg" } });
    return Response.json({ results: [{ id: pageId, last_edited_time: lastEdited, properties: {
      title: { title: [{ plain_text: "可解锁文章" }] }, slug: { rich_text: [{ plain_text: "unlock" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [{ plain_text: "correct" }] },
      type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
    } }] });
  };
  try {
    const env = { ASSETS: assets, DB: createRateLimitDb(), NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
    const response = await worker.fetch(new Request("http://localhost/api/content/post/unlock", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.1" }, body: JSON.stringify({ password: "correct" }) }), env, context);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.locked, false);
    assert.equal(payload.blocks[0].richText[0].text, "正文内容");
    assert.equal(payload.blocks[0].richText[0].href, undefined, "unsafe rich-text protocols must be discarded");
    assert.equal(payload.blocks[0].richText[1].href, "https://example.com/read");
    const imageUrl = new URL(payload.blocks[1].url, "http://localhost");
    assert.equal(imageUrl.searchParams.get("private"), "unlock");
    const denied = await worker.fetch(new Request(imageUrl), env, context);
    assert.equal(denied.status, 403, "private media must inherit the article unlock session");
    const allowed = await worker.fetch(new Request(imageUrl, { headers: { cookie: response.headers.get("set-cookie") } }), env, context);
    assert.equal(allowed.status, 200);
    assert.equal(await allowed.text(), "jpeg");
    for (const media of payload.blocks.slice(2)) {
      assert.match(media.url, /^\/_notion\/media\?/);
      assert.doesNotMatch(media.url, /prod-files-secure|signature=fresh/, `${media.type} must not expose the temporary Notion URL`);
      const withoutCookie = await worker.fetch(new Request(new URL(media.url, "http://localhost")), env, context);
      assert.equal(withoutCookie.status, 403, `${media.type} must inherit the parent unlock session`);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("locked article keeps child-page references without eagerly expanding their bodies", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const childRequests = [];
  const childPageId = "55555555-5555-4555-8555-555555555555";
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes("/blocks/locked-index/children")) return Response.json({ results: [
      { id: "toggle", type: "toggle", has_children: true, toggle: { rich_text: [{ plain_text: "章节", annotations: {} }], color: "blue_background" } },
      { id: "after", type: "paragraph", has_children: false, paragraph: { rich_text: [{ plain_text: "索引结尾", annotations: { underline: true } }] } },
    ], has_more: false });
    if (url.includes("/blocks/toggle/children")) return Response.json({ results: [
      { id: childPageId, type: "child_page", has_children: true, child_page: { title: "第一章" } },
      { id: "inside", type: "paragraph", has_children: false, paragraph: { rich_text: [{ plain_text: "更多章节", annotations: {} }] } },
    ], has_more: false });
    if (url.includes(`/blocks/${childPageId}/children`)) { childRequests.push(url); return Response.json({ results: [{ id: "secret-body", type: "paragraph", paragraph: { rich_text: [{ plain_text: "不应内联展开", annotations: {} }] } }] }); }
    return Response.json({ results: [{ id: "locked-index", properties: {
      title: { title: [{ plain_text: "目录文章" }] }, slug: { rich_text: [{ plain_text: "index" }] }, summary: { rich_text: [] }, category: { select: { name: "输入密码" } }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [{ plain_text: "correct" }] },
    } }] });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/post/index", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "correct" }) }), { ASSETS: assets, DB: createRateLimitDb(), NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(payload.blocks.map((block) => block.id), ["toggle", "after"]);
    assert.deepEqual(payload.blocks[0].children.map((block) => block.id), [childPageId, "inside"]);
    assert.equal(payload.blocks[0].children[0].caption, "第一章");
    assert.equal(payload.blocks[0].children[0].pageId, childPageId);
    assert.match(payload.blocks[0].children[0].accessSignature, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(payload.blocks[0].children[0].url, undefined);
    assert.equal(payload.blocks[0].color, "blue_background");
    assert.equal(payload.blocks[1].richText[0].underline, true);
    assert.deepEqual(childRequests, [], "child-page bodies must not consume the parent article block budget");
  } finally { globalThis.fetch = originalFetch; }
});

test("child pages stay on-site, inherit the parent password, and enforce ancestry", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const parentId = "22222222-2222-4222-8222-222222222222";
  const childId = "11111111-1111-4111-8111-111111111111";
  const nestedId = "66666666-6666-4666-8666-666666666666";
  const intermediateId = "99999999-9999-4999-8999-999999999999";
  const referencedId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const nestedReferenceId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const richReferenceId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const unpublishedReferenceId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const outsideId = "33333333-3333-4333-8333-333333333333";
  const blockParentChildId = "77777777-7777-4777-8777-777777777777";
  const toggleBlockId = "88888888-8888-4888-8888-888888888888";
  let childBlockRequests = 0;
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes(`/pages/${childId}`)) return Response.json({ id: childId, parent: { type: "page_id", page_id: parentId }, icon: { type: "emoji", emoji: "📖" }, properties: { title: { type: "title", title: [{ plain_text: "第一章" }] } } });
    if (url.includes(`/pages/${nestedId}`)) return Response.json({ id: nestedId, parent: { type: "page_id", page_id: intermediateId }, properties: { title: { type: "title", title: [{ plain_text: "嵌套章节" }] } } });
    if (url.includes(`/pages/${intermediateId}`)) return Response.json({ id: intermediateId, parent: { type: "page_id", page_id: parentId }, properties: { title: { type: "title", title: [{ plain_text: "中间章节" }] } } });
    if (url.includes(`/pages/${referencedId}`)) return Response.json({ id: referencedId, parent: { type: "workspace", workspace: true }, properties: { title: { type: "title", title: [{ plain_text: "同步块引用页" }] } } });
    if (url.includes(`/pages/${nestedReferenceId}`)) return Response.json({ id: nestedReferenceId, parent: { type: "page_id", page_id: referencedId }, properties: { title: { type: "title", title: [{ plain_text: "引用页的下一级" }] } } });
    if (url.includes(`/pages/${richReferenceId}`)) return Response.json({ id: richReferenceId, parent: { type: "workspace", workspace: true }, properties: { title: { type: "title", title: [{ plain_text: "富文本引用页" }] } } });
    if (url.includes(`/pages/${unpublishedReferenceId}`)) return Response.json({ id: unpublishedReferenceId, parent: { type: "workspace", workspace: true }, properties: { title: { type: "title", title: [{ plain_text: "未发布引用页" }] } } });
    if (url.includes(`/pages/${outsideId}`)) return Response.json({ id: outsideId, parent: { type: "page_id", page_id: "44444444-4444-4444-8444-444444444444" }, properties: { title: { type: "title", title: [{ plain_text: "不属于本文" }] } } });
    if (url.includes(`/pages/${blockParentChildId}`)) return Response.json({ id: blockParentChildId, parent: { type: "block_id", block_id: toggleBlockId }, icon: { type: "emoji", emoji: "📚" }, properties: { title: { type: "title", title: [{ plain_text: "折叠块里的章节" }] } } });
    if (url.includes(`/blocks/${toggleBlockId}`) && !url.includes("/children")) return Response.json({ id: toggleBlockId, type: "toggle", parent: { type: "page_id", page_id: parentId }, archived: false, in_trash: false });
    if (url.includes(`/pages/44444444-4444-4444-8444-444444444444`)) return Response.json({ id: "44444444-4444-4444-8444-444444444444", parent: { type: "workspace", workspace: true }, properties: {} });
    if (url.includes(`/blocks/${childId}/children`)) {
      childBlockRequests++;
      return Response.json({ results: [{ id: "child-paragraph", type: "paragraph", has_children: false, paragraph: { rich_text: [{ plain_text: "站内子页面正文", annotations: {} }] } }], has_more: false });
    }
    if (url.includes(`/blocks/${nestedId}/children`)) { childBlockRequests++; return Response.json({ results: [], has_more: false }); }
    if (url.includes(`/blocks/${blockParentChildId}/children`)) { childBlockRequests++; return Response.json({ results: [], has_more: false }); }
    if (url.includes(`/blocks/${parentId}/children`)) return Response.json({ results: [
      { id: referencedId, type: "child_page", has_children: true, child_page: { title: "同步块引用页" } },
      { id: unpublishedReferenceId, type: "child_page", has_children: true, child_page: { title: "未发布引用页" } },
      { id: "rich-link", type: "paragraph", has_children: false, paragraph: { rich_text: [{ plain_text: "富文本引用", href: `https://app.notion.com/p/${richReferenceId.replaceAll("-", "")}`, annotations: {} }] } },
    ], has_more: false });
    if (url.includes(`/blocks/${referencedId}/children`)) { childBlockRequests++; return Response.json({ results: [{ id: nestedReferenceId, type: "child_page", has_children: true, child_page: { title: "引用页的下一级" } }], has_more: false }); }
    if (url.includes(`/blocks/${nestedReferenceId}/children`)) { childBlockRequests++; return Response.json({ results: [], has_more: false }); }
    if (url.includes(`/blocks/${richReferenceId}/children`)) { childBlockRequests++; return Response.json({ results: [], has_more: false }); }
    if (url.includes("/data_sources/") && init.body) {
      const body = JSON.parse(init.body);
      const pageFilter = body.filter?.and?.some((item) => item.property === "type" && item.select?.equals === "Page");
      if (pageFilter) return Response.json({ results: [referencedId, richReferenceId].map((id) => ({
        id,
        properties: {
          title: { type: "title", title: [{ plain_text: id === referencedId ? "同步块引用页" : "富文本引用页" }] },
          type: { select: { name: "Page" } },
          password: { rich_text: [] },
        },
      })), has_more: false });
    }
    return Response.json({ results: [{ id: parentId, properties: {
      title: { title: [{ plain_text: "目录文章" }] }, slug: { rich_text: [{ plain_text: "index" }] }, summary: { rich_text: [] }, category: { select: { name: "输入密码" } }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [{ plain_text: "correct" }] },
    } }] });
  };
  const env = { ASSETS: assets, DB: createRateLimitDb(), NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
  try {
    const missing = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "index", pageId: childId }) }), env, context);
    assert.equal(missing.status, 403);
    assert.equal(childBlockRequests, 0, "a missing parent password must never fetch child content");

    const wrong = await worker.fetch(new Request("http://localhost/api/content/post/index", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "wrong" }) }), env, context);
    assert.equal(wrong.status, 401);
    assert.equal(childBlockRequests, 0, "a wrong parent password must never fetch child content");

    const unlock = await worker.fetch(new Request("https://blog.530555.xyz/api/content/post/index", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "correct" }) }), env, context);
    const cookie = unlock.headers.get("set-cookie").split(";", 1)[0];
    assert.match(unlock.headers.get("set-cookie"), /HttpOnly; SameSite=Lax/);
    assert.match(unlock.headers.get("set-cookie"), /; Secure(?:;|$)/, "production unlock cookies must always require HTTPS");
    const unlockPayload = await unlock.json();
    const referencedBlock = unlockPayload.blocks.find((block) => block.type === "child_page" && block.pageId === referencedId);
    assert.equal(referencedBlock?.icon, undefined, "a child page without a Notion emoji must not receive a fallback icon");
    const childHeaders = { "content-type": "application/json", cookie };
    const session = await worker.fetch(new Request("http://localhost/api/content/unlock-session?slug=index", { headers: { cookie } }), env, context);
    assert.equal(session.status, 200);
    assert.deepEqual(await session.json(), { unlocked: true });
    const correct = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "index", pageId: childId }) }), env, context);
    assert.equal(correct.status, 200);
    assert.equal(correct.headers.get("cache-control"), "no-store");
    const correctPayload = await correct.json();
    assert.deepEqual({ ...correctPayload.child, accessSignature: undefined }, { id: childId, title: "第一章", icon: "📖", blocks: [{ id: "child-paragraph", type: "paragraph", richText: [{ text: "站内子页面正文" }] }], headings: [], truncated: false, accessSignature: undefined });
    assert.match(correctPayload.child.accessSignature, /^[A-Za-z0-9_-]{40,}$/);
    assert.equal(childBlockRequests, 1, "the initial child response must not re-fetch its heading index");

    const nested = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "index", pageId: nestedId }) }), env, context);
    assert.equal(nested.status, 200);
    assert.equal((await nested.json()).child.id, nestedId, "nested ancestry must return the requested page rather than its intermediate parent");
    assert.equal(childBlockRequests, 2);

    const blockParentChild = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "index", pageId: blockParentChildId }) }), env, context);
    assert.equal(blockParentChild.status, 200, "child pages nested beneath a toggle block must inherit the root article authorization");
    assert.equal((await blockParentChild.json()).child.icon, "📚");

    const staleTrail = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "index", pageId: nestedId, trail: [childId] }) }), env, context);
    assert.equal(staleTrail.status, 200, "a stale visual trail must fall back to the target's real Notion ancestry");
    assert.equal((await staleTrail.json()).child.id, nestedId);

    const referenced = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "index", pageId: referencedId }) }), env, context);
    assert.equal(referenced.status, 200, "a page explicitly referenced by unlocked parent blocks must remain available on-site");
    assert.equal((await referenced.json()).child.title, "同步块引用页");

    const nestedReference = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "index", pageId: nestedReferenceId, trail: [referencedId] }) }), env, context);
    assert.equal(nestedReference.status, 200, "a nested referenced page must be authorized through the verified trail");
    assert.equal((await nestedReference.json()).child.title, "引用页的下一级");

    const richReference = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "index", pageId: richReferenceId }) }), env, context);
    assert.equal(richReference.status, 200, "a Notion page linked from rich text must remain available on-site");
    assert.equal((await richReference.json()).child.title, "富文本引用页");

    const unpublishedReference = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "index", pageId: unpublishedReferenceId }) }), env, context);
    assert.equal(unpublishedReference.status, 404, "a referenced page outside the Published collection must stay private");
    const unpublishedBlock = unlockPayload.blocks.find((block) => block.type === "child_page" && block.pageId === unpublishedReferenceId);
    assert.match(unpublishedBlock.accessSignature, /^[A-Za-z0-9_-]{43}$/);
    const signedUnpublishedReference = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "index", pageId: unpublishedReferenceId, accessSignature: unpublishedBlock.accessSignature }) }), env, context);
    assert.equal(signedUnpublishedReference.status, 404, "a UI-issued signature must never replace Published and ancestry authorization");

    const outside = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "index", pageId: outsideId }) }), env, context);
    assert.equal(outside.status, 404);
    assert.equal(childBlockRequests, 8, "only authorized pages may expose content; heading indexing must not duplicate reads");
  } finally { globalThis.fetch = originalFetch; }
});

test("large child pages resolve every Notion cursor in one authenticated response", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const parentId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  const childId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const blockRequests = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes(`/pages/${childId}`)) return Response.json({
      id: childId,
      parent: { type: "page_id", page_id: parentId },
      properties: { title: { type: "title", title: [{ plain_text: "长篇子页面" }] } },
    });
    if (url.includes(`/blocks/${childId}/children`)) {
      blockRequests.push(url);
      const second = url.includes("start_cursor=cursor_2");
      return Response.json({
        results: [{ id: second ? "chunk-2" : "chunk-1", type: "heading_2", has_children: false, heading_2: { rich_text: [{ plain_text: second ? "第二章" : "第一章", annotations: {} }] } }],
        has_more: !second,
        next_cursor: second ? null : "cursor_2",
      });
    }
    return Response.json({ results: [{ id: parentId, properties: {
      title: { title: [{ plain_text: "目录文章" }] }, slug: { rich_text: [{ plain_text: "long-index" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [{ plain_text: "correct" }] },
    } }] });
  };
  const env = { ASSETS: assets, DB: createRateLimitDb(), NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
  try {
    const unlock = await worker.fetch(new Request("http://localhost/api/content/post/long-index", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: "correct" }) }), env, context);
    const cookie = unlock.headers.get("set-cookie").split(";", 1)[0];
    const childHeaders = { "content-type": "application/json", cookie };
    const response = await worker.fetch(new Request("http://localhost/api/content/child", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "long-index", pageId: childId }) }), env, context);
    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.deepEqual(payload.child.blocks.map((block) => block.id), ["chunk-1", "chunk-2"]);
    assert.deepEqual(payload.child.headings.map(({ label }) => label), ["第一章", "第二章"]);
    assert.equal(blockRequests.length, 2, "a complete child body supplies its TOC without a separate traversal");
    assert.ok(!payload.child.headingsPending);
    const headingsResponse = await worker.fetch(new Request("http://localhost/api/content/child?headings=1", { method: "POST", headers: childHeaders, body: JSON.stringify({ slug: "long-index", pageId: childId }) }), env, context);
    assert.equal(headingsResponse.status, 200);
    const headingsPayload = await headingsResponse.json();
    assert.deepEqual(headingsPayload.child.headings.map(({ label }) => label), ["第一章", "第二章"]);
    assert.equal(blockRequests.length, 4, "the independent TOC request must follow every Notion cursor before replying");
  } finally { globalThis.fetch = originalFetch; }
});

test("long articles return bounded chunks and expose a continuation cursor", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const pageId = "abababab-abab-4bab-8bab-abababababab";
  const blockRequests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input);
    if (url.includes(`/blocks/${pageId}/children`)) {
      blockRequests.push(url);
      const cursor = new URL(url).searchParams.get("start_cursor") || "page_1";
      if (cursor === "repeat") return Response.json({ results: [], has_more: true, next_cursor: cursor });
      const pageNumber = Number(cursor.replace("page_", ""));
      const count = pageNumber === 4 ? 1 : 100;
      return Response.json({
        results: Array.from({ length: count }, (_, index) => ({
          id: `block-${pageNumber}-${index}`,
          type: index === 0 ? "heading_2" : "paragraph",
          has_children: false,
          [index === 0 ? "heading_2" : "paragraph"]: { rich_text: [{ plain_text: `第 ${pageNumber}-${index} 段`, annotations: {} }] },
        })),
        has_more: pageNumber < 4,
        next_cursor: pageNumber < 4 ? `page_${pageNumber + 1}` : null,
      });
    }
    if (url.includes("/data_sources/source-id/query")) return Response.json({ results: [{ id: pageId, last_edited_time: "2026-12-29T00:00:00Z", properties: {
      type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
      title: { title: [{ plain_text: "超长文章" }] }, slug: { rich_text: [{ plain_text: "long-post" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] },
    } }], has_more: false });
    throw new Error(`Unexpected request: ${url} ${init.method || "GET"}`);
  };
  try {
    const env = { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
    const first = await worker.fetch(new Request("http://localhost/api/content/post/long-post"), env, context);
    assert.equal(first.status, 200);
    const firstPayload = await first.json();
    assert.equal(firstPayload.blocks.length, 300);
    assert.equal(firstPayload.nextCursor, "page_4");
    assert.equal(blockRequests.length, 3, "first content does not wait for a second full directory traversal");
    assert.equal(firstPayload.headingsPending, true);

    const second = await worker.fetch(new Request("http://localhost/api/content/post/long-post?cursor=page_4"), env, context);
    assert.equal(second.status, 200);
    const secondPayload = await second.json();
    assert.equal(secondPayload.blocks.length, 1);
    assert.equal(secondPayload.nextCursor, undefined);
    assert.equal(blockRequests.length, 4, "continuation responses do not repeat the heading traversal");
    const directory = await worker.fetch(new Request("http://localhost/api/content/post/long-post?headings=1"), env, context);
    assert.equal(directory.status, 200);
    assert.deepEqual((await directory.json()).headings.map(item => item.label), ["第 1-0 段", "第 2-0 段", "第 3-0 段", "第 4-0 段"]);
    assert.equal(blockRequests.length, 5, "the heading index resumes after the already-read prefix");
    const repeated = await worker.fetch(new Request("http://localhost/api/content/post/long-post?cursor=repeat"), env, context);
    assert.ok(repeated.status >= 500);
    assert.equal(blockRequests.length, 6, "a repeated continuation cursor stops after one upstream request");
  } finally { globalThis.fetch = originalFetch; }

});

test("a child-page UUID cannot bypass the published article collection", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  let blockRequests = 0;
  globalThis.fetch = async (input) => {
    if (String(input).includes("/blocks/")) blockRequests++;
    return Response.json({ results: [] });
  };
  try {
    const childId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const response = await worker.fetch(new Request(`http://localhost/api/content/post/${childId}`), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 404);
    assert.equal(blockRequests, 0, "unpublished or child-page UUIDs must never be read as top-level posts");
  } finally { globalThis.fetch = originalFetch; }
});

test("deep Notion content reports truncation instead of silently pretending to be complete", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    const match = url.match(/\/blocks\/(deep-root|deep-(\d+))\/children/);
    if (match) {
      const depth = match[1] === "deep-root" ? 0 : Number(match[2]) + 1;
      const id = `deep-${depth}`;
      return Response.json({ results: [{ id, type: "paragraph", has_children: true, paragraph: { rich_text: [{ plain_text: `第${depth}层`, annotations: {} }] } }], has_more: false });
    }
    return Response.json({ results: [{ id: "deep-root", properties: { title: { title: [{ plain_text: "深层文章" }] }, slug: { rich_text: [{ plain_text: "deep" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] } } }] });
  };
  try {
    const response = await worker.fetch(new Request("http://localhost/api/content/post/deep"), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" }, context);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).truncated, true);
    const article = await readFile(new URL("../app/components/ArticleClient.tsx", import.meta.url), "utf8");
    assert.match(article, /当前页面可能未完整显示/);
  } finally { globalThis.fetch = originalFetch; }
});

test("published posts without a slug remain reachable through their Notion page ID", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  const pageId = "77777777-7777-4777-8777-777777777777";
  const sourceId = "88888888-8888-4888-8888-888888888888";
  let queries = 0;
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.includes(`/data_sources/${sourceId}/query`)) {
      queries++;
      if (queries === 1) return Response.json({ results: [] });
      return Response.json({ results: [{ id: pageId, properties: {
        title: { title: [{ plain_text: "没有 Slug 的文章" }] }, slug: { rich_text: [] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [] }, type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
      } }] });
    }
    if (url.includes(`/blocks/${pageId}/children`)) return Response.json({ results: [], has_more: false });
    return Response.json({ results: [] });
  };
  try {
    const response = await worker.fetch(new Request(`http://localhost/api/content/post/${pageId}`), { ASSETS: assets, NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: sourceId }, context);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).post.slug, pageId);
  } finally { globalThis.fetch = originalFetch; }
});

test("article renderer opens child pages internally instead of linking to Notion", async () => {
  const article = await readFile(new URL("../app/components/ArticleClient.tsx", import.meta.url), "utf8");
  const explorer = await readFile(new URL("../app/components/BlogExplorer.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(article, /contentKind === "page" \? "\/api\/content\/page-child" : "\/api\/content\/child"/);
  assert.match(article, /history\.pushState/);
  assert.match(article, /const restoreChildPath = useCallback/);
  assert.match(article, /for \(let index = shared; index < pageIds\.length; index\+\+\)/);
  assert.match(article, /searchParams\.getAll\("child"\)/, "deep links must restore every breadcrumb instead of only the final page");
  assert.match(article, /case "child_page":[\s\S]*onOpenChild\(block\.pageId!/);
  assert.match(article, /const isChildView = childOpening \|\| Boolean\(activeChild\)/);
  assert.match(article, /\{!isChildView \? <header className="article-head">/);
  assert.match(article, /返回上一级/);
  assert.doesNotMatch(article, /继续读取/);
  assert.match(article, /ContentPrefetchSentinel/);
  assert.match(article, /rootMargin: "2400px 0px"/);
  assert.match(article, /case "table_of_contents": return null/, "Notion TOC blocks must not be duplicated inside the article body");
  assert.doesNotMatch(article, /collectHeadings|\btoc=\{/, "removed inline TOC data must not keep flowing through the block renderer");
  assert.doesNotMatch(css, /\.notion-toc/, "the removed inline TOC must not leave dead styles behind");
  assert.match(article, /articleToc\?\.pendingHeadingId/, "the sidebar and reader should share a single target");
  assert.doesNotMatch(article, /block\.icon \?[^\n]+: <FileText/, "child pages without a Notion emoji must not receive a made-up icon");
  assert.doesNotMatch(explorer, /post\.icon \|\| "📝"/, "article cards must only show icons supplied by Notion");
  assert.doesNotMatch(css, /\.child-document::before/);
  assert.match(css, /\.child-document-head \{[^}]*border-bottom:/);
  assert.match(css, /\.child-document-body>\.notion-content \{ padding-top:/);
  assert.doesNotMatch(article, /case "child_page"[^\n]+notion\.so/);
});

test("article client verifies the unlock cookie and sends it with child-page requests", async () => {
  const source = await readFile(new URL("../app/components/ArticleClient.tsx", import.meta.url), "utf8");
  assert.match(source, /credentials:\s*"same-origin"/);
  assert.match(source, /安全会话未能建立/);
  assert.match(source, /response\.status === 404[\s\S]*trail: \[\]/);
});

test("TOC clicks survive in-flight prefetches and keep loading until the target mounts", async () => {
  const [article, context, sidebar, css] = await Promise.all([
    readFile(new URL("../app/components/ArticleClient.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/ArticleTocContext.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/components/SiteSidebar.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.match(sidebar, /articleToc\.setPendingHeadingId\(id\)/);
  assert.match(article, /document\.getElementById\(pendingHeadingId\)/);
  assert.match(article, /if \(activeChild\?\.nextCursor\) \{ loadMoreChild\(\); return; \}/);
  assert.match(article, /if \(!activeChild && nextCursor\) \{ loadMoreContent\(\); return; \}/);
  assert.match(context, /pendingHeadingId/);
  assert.match(sidebar, /aria-busy=\{pendingHeadingId === heading\.id \|\| undefined\}/);
  assert.match(sidebar, /resolvedHeadings\.length > 0/);
  assert.match(sidebar, /resolvedHeadings\.length > 0 &&/);
  assert.match(sidebar, /tocDefaultState === "auto" && resolvedHeadings\.length > 0/);
  assert.match(css, /\.sidebar-toc-list a\.is-loading/);
});

test("reading typography stays crisp after entrance animations finish", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /-webkit-font-smoothing: auto/);
  assert.match(css, /text-rendering: auto/);
  assert.match(css, /\.sidebar-toc-list a \{[^}]*font-size: 13px;[^}]*font-weight: 500;/);
  assert.match(css, /\.notion-content \{[^}]*color: var\(--ink\);[^}]*font-family: var\(--font-ui\);[^}]*font-size: 18px;[^}]*font-synthesis: none;[^}]*font-weight: 400;[^}]*line-height: 1\.82;/);
  assert.match(css, /\.article-shell article \{ max-width: 760px;/);
  assert.match(css, /\.notion-content h2,[^}]*font-family: var\(--font-reading\);[^}]*font-synthesis: none;/);
  assert.match(css, /\.notion-content blockquote \{[^}]*font-family: var\(--font-reading\);/);
  assert.match(css, /animation: sidebar-arrive [^;]* backwards/);
  assert.match(css, /animation: page-arrive [^;]* backwards/);
  assert.doesNotMatch(css, /animation: sidebar-arrive [^;]* both/);
  assert.doesNotMatch(css, /animation: page-arrive [^;]* both/);
});

test("password endpoint rate-limits repeated failures before calling Notion again", async () => {
  const workerA = await loadWorker();
  const workerB = await loadWorker();
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  let calls = 0;
  globalThis.fetch = async () => { calls++; return Response.json({ results: [{ id: "limited-page", properties: {
    title: { title: [{ plain_text: "限流文章" }] }, slug: { rich_text: [{ plain_text: "limited" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [{ plain_text: "correct" }] },
  } }] }); };
  try {
    let now = 1_000_000;
    Date.now = () => now;
    const env = { ASSETS: assets, DB: createRateLimitDb(), NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
    for (let index = 0; index < 5; index++) {
      const worker = index % 2 ? workerA : workerB;
      const response = await worker.fetch(new Request("http://localhost/api/content/post/limited", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.55" }, body: JSON.stringify({ password: "wrong" }) }), env, context);
      assert.equal(response.status, 401);
    }
    const blocked = await workerB.fetch(new Request("http://localhost/api/content/post/limited", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.55" }, body: JSON.stringify({ password: "wrong" }) }), env, context);
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    assert.equal(calls, 5);
    now += 10 * 60 * 1000 + 1;
    const reset = await workerA.fetch(new Request("http://localhost/api/content/post/limited", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.55" }, body: JSON.stringify({ password: "wrong" }) }), env, context);
    assert.equal(reset.status, 401, "the rolling window resets only after ten minutes from its first failure");
    assert.equal(calls, 6);
  } finally { globalThis.fetch = originalFetch; Date.now = originalNow; }
});

test("concurrent correct passwords are never counted as failures", async () => {
  const workerA = await loadWorker();
  const workerB = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => String(input).includes("/children")
    ? Response.json({ results: [], has_more: false })
    : Response.json({ results: [{ id: "concurrent-page", properties: {
      title: { title: [{ plain_text: "并发文章" }] }, slug: { rich_text: [{ plain_text: "concurrent" }] }, summary: { rich_text: [] }, category: { select: null }, tags: { multi_select: [] }, date: { date: null }, password: { rich_text: [{ plain_text: "correct" }] },
    } }] });
  try {
    const env = { ASSETS: assets, DB: createRateLimitDb(), NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
    const responses = await Promise.all(Array.from({ length: 6 }, (_, index) => (index % 2 ? workerA : workerB).fetch(new Request("http://localhost/api/content/post/concurrent", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.77" }, body: JSON.stringify({ password: "correct" }) }), env, context)));
    assert.deepEqual(responses.map((response) => response.status), [200, 200, 200, 200, 200, 200]);
  } finally { globalThis.fetch = originalFetch; }
});

test("Notion failures do not consume password failure quota", async () => {
  const worker = await loadWorker();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ message: "upstream unavailable" }, { status: 503 });
  try {
    const env = { ASSETS: assets, DB: createRateLimitDb(), NOTION_TOKEN: "test-token", NOTION_DATA_SOURCE_ID: "source-id" };
    for (let index = 0; index < 6; index++) {
      const response = await worker.fetch(new Request("http://localhost/api/content/post/upstream", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "192.0.2.88" }, body: JSON.stringify({ password: "wrong" }) }), env, context);
      assert.equal(response.status, 502);
    }
  } finally { globalThis.fetch = originalFetch; }
});

test("locked posts expose their file icon only for published pages in the active source", async () => {
  const worker = await loadWorker();
  const original = globalThis.fetch;
  const id = "12345678-0000-4000-8000-123456789abc";
  const source = "12345678-0000-4000-8000-123456789def";
  const env = { ASSETS: assets, NOTION_TOKEN: "mock", NOTION_DATA_SOURCE_ID: source };
  const page = { id, parent: { data_source_id: source }, icon: { type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/temporary.png" } },
    properties: { type: { select: { name: "Post" } }, status: { select: { name: "Published" } }, password: { rich_text: [{ plain_text: "private-test" }] } } };
  globalThis.fetch = async input => {
    const url = String(input);
    if (url.includes("/query")) return Response.json({ results: [page] });
    if (url.endsWith("/pages/" + id)) return Response.json(page);
    if (url === page.icon.file.url) return new Response("image", { headers: { "content-type": "image/png" } });
    throw new Error("unexpected upstream");
  };
  try {
    const read = path => worker.fetch(new Request("http://localhost" + path), env, context);
    const { posts } = await (await read("/api/content/posts")).json();
    assert.equal(posts[0].locked, true);
    assert.equal(posts[0].iconImage, "/_notion/article-icon/" + id + "?v=0");
    assert.doesNotMatch(JSON.stringify(posts), /private-test|temporary.png/);
    assert.equal((await read(posts[0].iconImage)).status, 200);
    page.parent.data_source_id = id;
    assert.equal((await read(posts[0].iconImage)).status, 404);
    page.parent.data_source_id = source;
    page.archived = true;
    assert.equal((await read(posts[0].iconImage)).status, 404);
  } finally { globalThis.fetch = original; }
});
