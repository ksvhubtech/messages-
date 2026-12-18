const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "..", "public", "giphy.js"), "utf8");

test("GIPHY client searches directly, retains result order and media URLs, and revalidates references", async () => {
  const calls = [];
  const urls = ["https://media.giphy.com/a.gif?token=keep", "https://media.giphy.com/b.gif"];
  const items = urls.map((url, index) => ({ id: `id${index}`, title: `Title ${index}`, images: { fixed_height: { url } } }));
  const context = vm.createContext({
    window: {}, URL, URLSearchParams, AbortSignal,
    fetch: async url => {
      calls.push(String(url));
      if (url === "/api/media/config") return Response.json({ giphy: true, webApiKey: "public-key" });
      if (String(url).includes("/gifs/id0")) return Response.json({ data: items[0] });
      return Response.json({ data: items, pagination: { count: 2, total_count: 10 } });
    }
  });
  vm.runInContext(source, context);
  const client = context.window.BloomGiphy;
  const results = await client.search("gifs", "hello", 2);
  assert.equal(results.items[0].url, urls[0]);
  assert.equal(results.items[1].url, urls[1]);
  assert.equal(results.nextOffset, 4);
  assert.ok(results.hasMore);
  const search = new URL(calls[1]);
  assert.equal(search.origin, "https://api.giphy.com");
  assert.equal(search.searchParams.get("q"), "hello");
  assert.equal(search.searchParams.get("rating"), "g");
  await client.resolve({ id: "id0", type: "gifs" });
  await client.resolve({ id: "id0", type: "gifs" });
  assert.equal(calls.filter(url => url.includes("/gifs/id0")).length, 2);
});

test("unconfigured online search fails explicitly without contacting GIPHY", async () => {
  const calls = [];
  const context = vm.createContext({
    window: {}, URL, URLSearchParams, AbortSignal,
    fetch: async url => { calls.push(url); return Response.json({ giphy: false }); }
  });
  vm.runInContext(source, context);
  await assert.rejects(() => context.window.BloomGiphy.search("stickers", "", 0), /GIPHY_WEB_API_KEY/);
  assert.deepEqual(calls, ["/api/media/config"]);
});
