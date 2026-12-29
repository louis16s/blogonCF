import assert from "node:assert/strict";
import test from "node:test";

const root = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ids = ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "cccccccc-cccc-4ccc-8ccc-cccccccccccc"];
const version = "2026-12-01T00:00:00.000Z";
const storage = "https://prod-files-secure.s3.us-west-2.amazonaws.com/gallery/";
const rich = text => ({ rich_text: [{ plain_text: text }] });
const page = {
  object: "page", id: root, last_edited_time: version,
  properties: {
    title: { title: [{ plain_text: "相册" }] }, slug: rich("gallery"),
    type: { select: { name: "Post" } }, status: { select: { name: "Published" } },
  },
};
const images = ids.map(id => ({
  object: "block", id, type: "image", parent: { page_id: root },
  image: { type: "file", file: { url: storage + id + ".jpg" } },
}));

async function fixture(t, { parent, source }) {
  const worker = (await import(`../dist/server/index.js?media=${Math.random()}`)).default;
  const env = { NOTION_TOKEN: "fixture", NOTION_DATA_SOURCE_ID: "fixtures" };
  const read = path => worker.fetch(new Request(new URL(path, "https://blog.example")), env, { waitUntil() {} });
  t.mock.method(globalThis, "fetch", async input => {
    const url = String(input);
    if (url.includes("/query")) return Response.json({ results: [page], has_more: false });
    if (url.includes("/children")) return Response.json({ results: [...images, {
      id: "file", type: "file", file: { name: "报告.pdf", type: "external", external: { url: "https://docs.example/report.pdf" } },
    }], has_more: false });
    if (url.endsWith("/pages/" + root)) return parent();
    const image = images.find(image => url.endsWith("/blocks/" + image.id));
    if (image) return Response.json(image);
    if (url.startsWith(storage)) return source(url);
    throw new Error("Unexpected fixture request");
  });
  const response = await read("/api/content/post/gallery");
  assert.equal(response.status, 200);
  const { blocks } = await response.json();
  assert.equal(blocks[2].caption, "报告.pdf");
  return i => read(blocks[i].url);
}

const imageResponse = () => new Response("photo", { headers: { "content-type": "image/jpeg" } });

test("gallery requests share only the active parent lookup and recheck changes before subsequent reads", async t => {
  let parentReads = 0, downloads = 0, locked = false;
  const readImage = await fixture(t, {
    parent: async () => {
      parentReads++;
      await new Promise(resolve => setTimeout(resolve, 60));
      return Response.json(locked ? { ...page, properties: { ...page.properties, password: rich("test") } } : page);
    },
    source: () => { downloads++; return imageResponse(); },
  });
  const responses = await Promise.all([readImage(0), readImage(1)]);
  assert.equal(parentReads, 1);
  for (const response of responses) {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(await response.text(), "photo");
  }
  locked = true;
  assert.equal((await readImage(1)).status, 403);
  assert.equal(parentReads, 2);
  assert.equal(downloads, 2);
});

test("a storage gateway failure retries the file without repeating the Notion lookups", async t => {
  let parentReads = 0, downloads = 0;
  const readImage = await fixture(t, {
    parent: () => { parentReads++; return Response.json(page); },
    source: () => ++downloads === 1 ? new Response(null, { status: 502, headers: { "retry-after": "0" } }) : imageResponse(),
  });
  assert.equal((await readImage(0)).status, 200);
  assert.equal(downloads, 2);
  assert.equal(parentReads, 1);
});

test("after Notion throttles a gallery, the media retry checks the current page version again", async t => {
  let parentReads = 0, downloads = 0;
  const readImage = await fixture(t, {
    parent: () => ++parentReads < 3
      ? Response.json({}, { status: 429, headers: { "Retry-After": "0" } })
      : Response.json({ ...page, last_edited_time: "2026-12-30T00:00:00.000Z" }),
    source: () => { downloads++; return imageResponse(); },
  });
  assert.equal((await readImage(0)).status, 404);
  assert.equal(parentReads, 3);
  assert.equal(downloads, 0);
});

test("a long cooldown returns a non-cacheable response without premature retries or stale failures", async t => {
  let parentReads = 0;
  const readImage = await fixture(t, {
    parent: () => ++parentReads === 1
      ? Response.json({}, { status: 529, headers: { "Retry-After": "90" } })
      : Response.json(page),
    source: imageResponse,
  });
  const response = await readImage(0);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("retry-after"), "90");
  assert.equal(parentReads, 1);
  assert.equal((await readImage(0)).status, 200);
  assert.equal(parentReads, 2);
});
