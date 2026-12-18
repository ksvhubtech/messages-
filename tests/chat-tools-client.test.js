const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

class Element {
  constructor() {
    this.children = [];
    this.events = {};
    this.nodes = new Map();
    this.dataset = {};
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.value = "";
    this.textContent = "";
  }
  querySelector(selector) {
    if (!this.nodes.has(selector)) this.nodes.set(selector, new Element());
    return this.nodes.get(selector);
  }
  querySelectorAll() { return []; }
  append(...nodes) { this.children.push(...nodes); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  addEventListener(name, callback) { this.events[name] = callback; }
  setAttribute() {}
  showModal() { this.open = true; }
  close() { this.open = false; this.events.close?.(); }
}
function fixture({ expiredLink = false } = {}) {
  const document = new Element();
  document.createElement = () => new Element();
  document.createTextNode = text => ({ textContent: text });
  const calls = [];
  const notifications = [];
  const window = { BloomNavigation: {
    showSection(dialog) { dialog.open = true; dialog.embedded = true; },
    showDialog(dialog) { dialog.showModal(); }
  } };
  const replaced = [];
  const context = vm.createContext({ window, document, console: { error() {} }, Map, Set, URL,
    location: { href: `http://localhost/app${expiredLink ? "?link=expired" : ""}` },
    history: { state: null, replaceState: (...args) => replaced.push(args) },
    Option: class {}, HTMLVideoElement: class {} });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "public", "chat-tools.js"), "utf8"), context);
  const tools = window.createBloomChatTools({
    api: async (route, options) => {
      calls.push({ route, options });
      if (route === "/api/devices/link/info" && expiredLink) throw new Error("Link request expired or already used.");
      return { statuses: [], settings: { images: "auto", video: "manual", audio: "manual", giphy: "manual" }, defaultDisappearingSeconds: 0 };
    },
    notify: text => notifications.push(text), size: bytes => String(bytes),
    chat: () => ({ id: "direct" }), busy: () => true, input: { focus() {} }
  });
  return { document, calls, notifications, tools, replaced };
}
test("Status is callable directly from the sidebar, independently of opening shared files", async () => {
  const { document, calls } = fixture();
  await document.querySelector("#open-status").events.click();
  assert.equal(calls[0].route, "/api/status");
  assert.equal(document.querySelector("#chat-tools-dialog").querySelector("h2").textContent, "Bloom Status");
  assert.equal(document.querySelector("#chat-tools-dialog").open, true);
  assert.equal(document.querySelector("#chat-tools-dialog").embedded, true);
  assert.ok(document.querySelector("#chat-tools-dialog").querySelector(".tools-body").children.some(node => node.className === "tools-status-form"));
});
test("audio message Transcribe action reaches the speech handler and blocks during calls", async () => {
  const { document, notifications, tools } = fixture();
  const row = new Element(); row.dataset.messageId = "audio";
  row.querySelector = Element.prototype.querySelector.bind(row);
  row.nodes.set("audio", null);
  document.querySelectorAll = selector => selector.startsWith(".message-row[") ? [row] : [];
  tools.enhance([{ id: "audio", attachment: { name: "voice.wav", isAudio: true, size: 44 } }]);
  const actions = row.querySelector(".message-content").children[0];
  const menu = actions.children[1];
  await menu.children.find(node => node.textContent === "Transcribe").events.click();
  assert.equal(notifications[0], "Finish your call before transcribing audio.");
});
test("expired approval URLs are consumed and reported without aborting authenticated startup", async () => {
  const { tools, notifications, replaced } = fixture({ expiredLink: true });
  await assert.doesNotReject(() => tools.afterLogin());
  assert.equal(replaced[0][2], "/app");
  assert.match(notifications[0], /Device link could not be opened:.*expired/);
  assert.equal(tools.preferences().video, "manual");
});
