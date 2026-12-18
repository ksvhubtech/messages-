const test = require("node:test");
const assert = require("node:assert/strict");
const { createMediaLibrary, validGiphy } = require("../media-library");

test("media configuration requires authentication and exposes only the dedicated public web key", async () => {
  let result;
  const response = { setHeader() {} };
  const handle = createMediaLibrary({ webApiKey: "public-browser-key", sendJson(res, status, value) { result = { status, value }; } });
  const url = new URL("http://localhost/api/media/config");
  await handle({ method: "GET" }, response, url, null);
  assert.equal(result.status, 401);
  await handle({ method: "GET" }, response, url, { id: "test" });
  assert.equal(result.value.giphy, true);
  assert.equal(result.value.webApiKey, "public-browser-key");
  const disabled = createMediaLibrary({ webApiKey: "", sendJson(res, status, value) { result = { status, value }; } });
  await disabled({ method: "GET" }, response, url, { id: "test" });
  assert.equal(result.value.giphy, false);
});

test("GIPHY messages accept IDs and known types, not arbitrary URLs", () => {
  assert.ok(validGiphy({ id: "abc123", type: "gifs" }));
  assert.ok(validGiphy({ id: "abc123", type: "stickers" }));
  for (const value of [null, {}, { id: "../file", type: "gifs" }, { id: "abc", type: "other" }, { id: "https://example.com/a", type: "gifs" }]) {
    assert.ok(!validGiphy(value));
  }
});
