const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("connection form shows inline validation and submits only an 11-digit ID", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "app.html"), "utf8");
  assert.match(html, /id="connect-form" novalidate/);
  assert.match(html, /aria-describedby="connect-feedback"/);
  const handlers = {};
  const attributes = {};
  let focused = false;
  const input = {
    value: "", addEventListener(event, handler) { handlers[event] = handler; },
    setAttribute(name, value) { attributes[name] = value; },
    removeAttribute(name) { delete attributes[name]; },
    focus() { focused = true; }
  };
  const feedback = { textContent: "", classList: { add() {}, remove() {} } };
  const requests = [];
  const context = vm.createContext({
    document: { querySelector: () => input },
    connectForm: { addEventListener(event, handler) { handlers[event] = handler; } },
    connectFeedback: feedback,
    api: async (url, options) => { requests.push(JSON.parse(options.body)); return { recipient: { name: "Alex" } }; },
    loadChats: async () => {}
  });
  const start = source.indexOf('document.querySelector("#bloom-id-input").addEventListener("input"');
  vm.runInContext(source.slice(start, source.indexOf('\nrequestList.addEventListener', start)), context);
  for (const value of ["", "   ", "1234567890", "123456789012", "12345x678901"]) {
    input.value = value;
    await handlers.submit({ preventDefault() {} });
    assert.equal(requests.length, 0);
    assert.equal(attributes["aria-invalid"], "true");
    assert.ok(feedback.textContent.includes("11-digit"));
    assert.equal(focused, true);
  }
  handlers.input({ target: input });
  assert.equal(attributes["aria-invalid"], undefined);
  assert.equal(feedback.textContent, "");
  for (const value of ["12345678901", "12345 678901"]) {
    input.value = value;
    await handlers.submit({ preventDefault() {} });
    assert.equal(requests.at(-1).bloomId, "12345678901");
    assert.match(feedback.textContent, /Request sent to Alex/);
  }
  assert.equal(requests.length, 2);
});
