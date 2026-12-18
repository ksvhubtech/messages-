const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("call history summaries, search and direction filters preserve source records", () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const start = source.indexOf("function renderCallHistory() {");
  const end = source.indexOf('\ndocument.querySelector("#call-history-search")', start);
  assert.ok(start > 0 && end > start);
  const nodes = new Map();
  const node = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { value: "", innerHTML: "", textContent: "" });
    return nodes.get(selector);
  };
  const calls = [
    { peer: { name: "Alex", bloomId: "2", color: "green" }, direction: "incoming", outcome: "missed", type: "audio" },
    { peer: { name: "Sam", bloomId: "3", color: "blue" }, direction: "outgoing", outcome: "completed", type: "video" },
    { peer: { name: "Alex", bloomId: "2", color: "green" }, direction: "incoming", outcome: "completed", type: "live" }
  ];
  const before = JSON.stringify(calls);
  const context = vm.createContext({ document: { querySelector: node }, callHistory: calls,
    chats: [{ bloomId: "2" }, { bloomId: "3" }], escapeHtml: String, avatarContents: () => "A",
    callOutcomeLabel: call => call.outcome, relativeTime: () => "Now" });
  vm.runInContext(source.slice(start, end), context);
  node("#call-history-filter").value = "all";
  context.renderCallHistory();
  assert.equal(node("#calls-total").textContent, 3);
  assert.equal(node("#calls-connected").textContent, 2);
  assert.equal(node("#calls-missed").textContent, 1);
  assert.equal((node("#calls-list").innerHTML.match(/history-row/g) || []).length, 3);
  node("#call-history-search").value = " ALEX ";
  node("#call-history-filter").value = "missed";
  context.renderCallHistory();
  assert.equal((node("#calls-list").innerHTML.match(/history-row/g) || []).length, 1);
  assert.match(node("#calls-list").innerHTML, /data-callback-type="audio"/);
  node("#call-history-search").value = "";
  node("#call-history-filter").value = "outgoing";
  context.renderCallHistory();
  assert.match(node("#calls-list").innerHTML, /Sam/);
  assert.doesNotMatch(node("#calls-list").innerHTML, /Alex/);
  node("#call-history-search").value = "Nobody";
  context.renderCallHistory();
  assert.match(node("#calls-list").innerHTML, /No calls match/);
  assert.equal(JSON.stringify(calls), before);
});
