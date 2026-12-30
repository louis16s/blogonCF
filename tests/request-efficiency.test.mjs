import test from "node:test";
import assert from "node:assert/strict";

const root = "aaaa1111-1111-4111-8111-111111111111";
const page = { id: root, last_edited_time: "2026-12-29T00:00:00Z", properties: {
  type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
  title: { title: [{ plain_text: "阅读测试" }] }, slug: { rich_text: [{ plain_text: "reader" }] },
} };
const env = { NOTION_TOKEN: "fixture", NOTION_CONFIG_DATA_SOURCE_ID: "config", NOTION_DATA_SOURCE_ID: "source" };

async function reader(t, handler) {
  const worker = (await import(`../dist/server/index.js?efficiency=${Math.random()}`)).default;
  const jobs = [];
  const upstream = t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    const response = await handler(url, options);
    if (response) return response;
    if (url.pathname.includes("/config/query")) return Response.json({ results: [] });
    if (url.pathname.endsWith("/query")) return Response.json({ results: options.body.includes('"Post"') ? [page] : [] });
    if (url.pathname.endsWith("/children")) return Response.json({ results: [] });
    throw new Error("Unexpected fixture request");
  });
  return async (path, settings = env) => {
    // Vinext restores the global fetch binding after a document render.
    globalThis.fetch = upstream;
    const request = new Request("http://localhost" + path, { headers: { "user-agent": "Mozilla/5.0" } });
    const response = await worker.fetch(request, settings, {
      waitUntil(job) { jobs.push(job); }, passThroughOnException() {},
    });
    await Promise.all(jobs.splice(0));
    return response;
  };
}

test("small versioned favicons reuse one public fetch without changing JSON or fetching on SSR", async t => {
  let downloads = 0;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>';
  const read = await reader(t, async url => {
    if (url.pathname.includes("/config/query")) return Response.json({ results: [{
      last_edited_time: page.last_edited_time,
      properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "FAVICON_URL" }] },
        "图片": { files: [{ file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/icon.svg?temporary=1" } }] } },
    }] });
    if (url.pathname === "/icon.svg") {
      downloads++;
      return new Response(svg, { headers: { "content-type": "image/svg+xml" } });
    }
  });
  const getConfig = async () => (await (await read("/api/content/config")).json()).config;
  const icon = (await getConfig()).favicon;
  assert.match(icon, /^\/favicon\.ico\?v=\w+$/);
  const cold = await (await read("/")).text();
  assert.equal(downloads, 0);
  assert.match(cold.split("</head>", 1)[0], /rel="icon"[^>]+favicon\.ico\?v=/);
  assert.doesNotMatch(cold, /rel="shortcut icon"/);
  const results = await Promise.all([read(icon), read(icon)]);
  assert.equal(downloads, 1);
  for (const response of results) {
    assert.equal(response.status, 200);
    assert.equal(await response.text(), svg);
    assert.match(response.headers.get("cache-control"), /immutable/);
  }
  for (const path of ["/", "/blog/reader"]) {
    const html = await (await read(path)).text();
    const tag = html.split("</head>", 1)[0].match(/<link[^>]*rel="icon"[^>]*>/)?.[0];
    assert.ok(tag?.includes("data:image/svg+xml;base64," + Buffer.from(svg).toString("base64")), tag);
    assert.doesNotMatch(html, /temporary=1/);
  }
  assert.equal((await getConfig()).favicon, icon);
  assert.equal(downloads, 1);
  const other = await (await read("/", { ...env, NOTION_DATA_SOURCE_ID: "other" })).text();
  assert.match(other, /rel="icon"[^>]+favicon\.ico\?v=/);
  const stale = await read("/favicon.ico?v=another");
  assert.equal(stale.headers.get("cache-control"), "no-store");
  assert.equal(await stale.text(), svg);
});

test("only tiny public tool icons are embedded and matching navigation reads share a query", async t => {
  let listReads = 0;
  const links = ["tiny", "large"].map((label, i) => ({
    ...page,
    id: "cccc1111-1111-4111-8111-11111111111" + i,
    icon: { type: "file", file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/" + label + ".svg" } },
    properties: { ...page.properties, type: { select: { name: "Link" } },
      title: { title: [{ plain_text: label }] }, slug: { rich_text: [{ plain_text: "https://example.com/" + label }] } },
  }));
  const read = await reader(t, async (url, options) => {
    if (url.pathname.endsWith("/source/query") && options.body.includes('"Link"')) {
      listReads++;
      await new Promise(resolve => setTimeout(resolve, 10));
      return Response.json({ results: links });
    }
    if (url.pathname.endsWith(".svg")) {
      const size = url.pathname === "/tiny.svg" ? 10 : 560;
      return new Response("<svg>" + " ".repeat(size) + "</svg>", { headers: { "content-type": "image/svg+xml" } });
    }
  });
  const paths = (await (await read("/api/content/navigation")).json()).links.map(link => link.iconImage);
  assert.equal(paths.length, 2);
  const prior = listReads;
  const responses = await Promise.all(paths.map(path => read(path)));
  assert.ok(responses.every(response => response.status === 200));
  assert.equal(listReads - prior, 1);
  const html = await (await read("/")).text();
  assert.match(html, /class="tool-link-icon"[^>]*src="data:image\/svg\+xml;base64,/);
  assert.ok(html.includes("/_notion/link-icon/" + links[1].id));
  assert.ok(!html.includes("s3.us-west-2.amazonaws.com"));
});

function textBatch(index, total, text = "阅读测试") {
  return Response.json({ results: Array.from({ length: 100 }, (_, i) => ({
    id: "p" + ((index - 1) * 100 + i), type: "paragraph", paragraph: { rich_text: [{ plain_text: text }] },
  })), has_more: index < total, next_cursor: index < total ? "page_" + (index + 1) : null });
}

test("fast long text reduces round trips without changing first paint or dropping a block", async t => {
  let pageReads = 0, blockReads = 0;
  const read = await reader(t, async url => {
    if (url.pathname.endsWith("/source/query")) pageReads++;
    if (!url.pathname.endsWith("/children")) return;
    blockReads++;
    const index = Number(url.searchParams.get("start_cursor")?.slice(5) || 1);
    return textBatch(index, 15);
  });
  const ids = [], sizes = [];
  let cursor;
  do {
    const response = await read("/api/content/post/reader" + (cursor ? "?cursor=" + cursor : ""));
    const data = await response.json();
    sizes.push(data.blocks.length);
    ids.push(...data.blocks.map(b => b.id));
    cursor = data.nextCursor;
  } while (cursor && sizes.length < 10);
  assert.deepEqual(sizes, [300, 600, 600]);
  assert.deepEqual(ids, Array.from({ length: 1500 }, (_, i) => "p" + i));
  assert.equal(pageReads, 3);
  assert.equal(blockReads, 15);
});

test("heavy continuations keep the original bounded chunk size", async t => {
  const read = await reader(t, async url => {
    if (url.pathname.endsWith("/children")) return textBatch(Number(url.searchParams.get("start_cursor").slice(5)), 15, "文".repeat(500));
  });
  const data = await (await read("/api/content/post/reader?cursor=page_4")).json();
  assert.equal(data.blocks.length, 300);
  assert.equal(data.nextCursor, "page_7");
});

test("a slow Notion response disables larger batches even for plain text", async t => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const read = await reader(t, async url => {
    if (!url.pathname.endsWith("/children")) return;
    now += 700;
    return textBatch(Number(url.searchParams.get("start_cursor").slice(5)), 15);
  });
  const data = await (await read("/api/content/post/reader?cursor=page_4")).json();
  assert.equal(data.blocks.length, 300);
  assert.equal(data.nextCursor, "page_7");
});

test("a temporary favicon failure never replaces a configured image in the cache", async t => {
  let downloads = 0;
  const read = await reader(t, async url => {
    if (url.pathname.includes("/config/query")) return Response.json({ results: [{
      last_edited_time: page.last_edited_time,
      properties: { "启用": { checkbox: true }, "配置名": { title: [{ plain_text: "FAVICON_URL" }] },
        "图片": { files: [{ file: { url: "https://prod-files-secure.s3.us-west-2.amazonaws.com/icon.svg" } }] } },
    }] });
    if (url.pathname === "/icon.svg") {
      downloads++;
      return downloads === 1 ? new Response(null, { status: 503 }) :
        new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } });
    }
  });
  const settings = { ...env, ASSETS: { fetch: () => new Response("fallback", {
    headers: { "content-type": "image/svg+xml", "content-length": "8" },
  }) } };
  const url = (await (await read("/api/content/config", settings)).json()).config.favicon;
  const response = await read(url, settings);
  assert.equal(await response.text(), "fallback");
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(await (await read("/", settings)).text(), /rel="icon"[^>]+favicon\.ico\?v=/);
  assert.equal(await (await read(url, settings)).text(), "<svg/>");
  assert.equal(downloads, 2);
});

test("metadata throttling leaves child links usable and avoids per-page retries", async t => {
  let searches = 0, lookups = 0;
  const children = Array.from({ length: 37 }, (_, i) => ({
    id: "bbbb1111-1111-4111-8111-" + String(i).padStart(12, "0"),
    type: "child_page", child_page: { title: "Chapter " + i },
  }));
  const read = await reader(t, async url => {
    if (url.pathname.endsWith("/children")) return Response.json({ results: children });
    if (url.pathname.endsWith("/search")) {
      searches++;
      return Response.json({}, { status: 429, headers: { "Retry-After": "30" } });
    }
    if (url.pathname.includes("/pages/")) { lookups++; return Response.json({}); }
  });
  const response = await read("/api/content/post/reader");
  assert.equal(response.status, 200);
  const { blocks } = await response.json();
  assert.equal(blocks.length, children.length);
  assert.ok(blocks.every((b, i) => b.caption === children[i].child_page.title && b.accessSignature));
  assert.equal(searches, 1);
  assert.equal(lookups, 0);
});

test("a simultaneous outline and body fetch share only identical in-flight Notion block reads", async t => {
  let count = 0;
  const read = await reader(t, async url => {
    if (!url.pathname.endsWith("/children")) return;
    count++;
    await new Promise(resolve => setTimeout(resolve, 40));
    return textBatch(1, 1);
  });
  const [body, outline] = await Promise.all([read("/api/content/post/reader"), read("/api/content/post/reader?headings=1")]);
  assert.equal((await body.json()).blocks.length, 100);
  assert.deepEqual((await outline.json()).headings, []);
  assert.equal(count, 1);
  await read("/api/content/post/reader");
  assert.equal(count, 2, "no body remains shared after a read finishes");
});
