const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("sign out requires confirmation and prevents duplicate submissions", async () => {
  const source = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
  const start = source.indexOf('document.querySelector("#sign-out").addEventListener');
  const end = source.indexOf("\n});", source.indexOf('document.querySelector("#confirm-sign-out")', start)) + 4;
  const handlers = {};
  const nodes = new Map();
  let submissions = 0;
  let finish;
  const dialog = { open: false, showModal() { this.open = true; } };
  const context = vm.createContext({
    document: { querySelector(selector) {
      if (selector === "#sign-out-dialog") return dialog;
      if (!nodes.has(selector)) nodes.set(selector, { disabled: false, addEventListener(event, handler) { handlers[selector] = handler; } });
      return nodes.get(selector);
    } },
    signOut: () => { submissions++; return new Promise(resolve => { finish = resolve; }); }
  });
  vm.runInContext(source.slice(start, end), context);
  handlers["#sign-out"]();
  assert.equal(dialog.open, true);
  assert.equal(submissions, 0);
  dialog.open = false;
  assert.equal(submissions, 0);
  handlers["#sign-out"]();
  const button = nodes.get("#confirm-sign-out");
  const pending = handlers["#confirm-sign-out"]({ currentTarget: button });
  assert.equal(submissions, 1);
  assert.equal(button.disabled, true);
  await handlers["#confirm-sign-out"]({ currentTarget: button });
  assert.equal(submissions, 1);
  finish();
  await pending;
  assert.equal(button.disabled, false);
});
