const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = name => fs.readFileSync(path.join(__dirname, "..", "public", name), "utf8");

test("all public pages load the shared visual layer after their base styles", () => {
  for (const name of ["app.html", "index.html", "privacy.html", "terms.html"]) {
    const links = [...read(name).matchAll(/<link rel="stylesheet" href="([^"]+)">/g)].map(match => match[1]);
    assert.equal(links.at(-1), "/bloom-atmosphere.css", name);
  }
});

test("3D artwork is decorative, local and has bounded motion with accessibility overrides", () => {
  for (const name of ["app.html", "index.html"]) {
    assert.match(read(name), /class="(?:bloom-sculpture[^"]*|mockup)" aria-hidden="true"/);
  }
  const css = read("bloom-atmosphere.css");
  assert.doesNotMatch(css, /infinite|@import|url\(/);
  assert.match(css, /perspective: 700px/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /html\.reduce-motion \.bloom-sculpture/);
  assert.match(css, /html\.high-contrast \.bloom-sculpture \{ display: none; \}/);
  assert.match(css, /forced-colors: active/);
});
