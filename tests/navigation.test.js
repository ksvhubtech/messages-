const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function fixture(width = 1280) {
  const observers = [];
  const nodes = new Map();
  class Element {
    constructor(id) {
      this.id = id;
      this.dataset = {};
      this.attributes = {};
      this.listeners = {};
      this.hidden = false;
      this.open = false;
      this.classes = new Set();
      this.classList = {
        add: value => this.classes.add(value),
        contains: value => this.classes.has(value),
        remove: value => this.classes.delete(value)
      };
    }
    addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
    fire(name, event = {}) { for (const callback of this.listeners[name] || []) callback(event); }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    focus() { root.activeElement = this; }
    click() { this.fire("click"); }
    append(element) { element.parentNode = this; }
    show() { this.open = true; this.modal = false; }
    showModal() { this.open = true; this.modal = true; }
    querySelector(selector) { return selector === "h2" ? node("tools-title") : null; }
    close() { this.open = false; this.fire("close"); }
  }
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, new Element(id));
    return nodes.get(id);
  };
  const names = ["profile", "appearance", "privacy", "tools"];
  const tabs = names.map(name => { const tab = node(`account-tab-${name}`); tab.dataset.accountTab = name; return tab; });
  const panels = names.map(name => { const panel = node(`account-panel-${name}`); panel.dataset.accountPanel = name; return panel; });
  const navigation = ["nav-messages", "open-calls", "open-notifications", "open-requests", "profile-menu", "open-status"].map(node);
  const dialogs = ["account-dialog", "calls-dialog", "notifications-dialog", "requests-dialog", "chat-tools-dialog"].map(node);
  const root = {
    body: node("body"),
    querySelector: selector => selector === "#chat-tools-dialog h2" ? node("tools-title") : node(selector.slice(1)),
    querySelectorAll: selector => ({
      "[data-account-tab]": tabs,
      "[data-account-panel]": panels,
      ".rail-button": navigation,
      "dialog[open]": dialogs.filter(dialog => dialog.open)
    })[selector] || []
  };
  const context = vm.createContext({
    document: { addEventListener() {} }, window: { innerWidth: width },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target) { observers.push({ target, callback: this.callback }); }
    }
  });

  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "public", "navigation.js"), "utf8"), context);
  const controls = context.createBloomNavigation(root);
  return { root, node, tabs, panels, controls, mutate: id => observers.filter(item => item.target === node(id)).forEach(item => item.callback()) };
}

test("primary navigation opens embedded pages without a modal, keeping the rail usable", () => {
    const { node, controls } = fixture();
    controls.showSection(node("calls-dialog"), "open-calls");
    assert.equal(node("calls-dialog").open, true);
    assert.equal(node("calls-dialog").modal, false);
    assert.equal(node("calls-dialog").parentNode, node("navigation-workspace"));
    assert.equal(node("calls-dialog").attributes.role, "region");
    assert.equal(node("app-shell").classList.contains("section-open"), true);
    controls.showSection(node("account-dialog"), "profile-menu");
    assert.equal(node("calls-dialog").open, false);
    assert.equal(node("account-dialog").open, true);
    assert.equal(node("profile-menu").attributes["aria-current"], "page");
    node("nav-messages").fire("click");
    assert.equal(node("navigation-workspace").hidden, true);
    assert.equal(node("app-shell").classList.contains("section-open"), false);
  });

test("dynamic settings tools stay embedded, highlight Settings, and return using the page back button", () => {
  const { node, controls, mutate } = fixture();
  const report = node("business-dialog");
  controls.showSection(report, "profile-menu");
  mutate("business-dialog");
  assert.equal(report.modal, false);
  assert.equal(node("profile-menu").attributes["aria-current"], "page");
  assert.equal(node("workspace-back").textContent, "Back to Settings");
  controls.selectAccountTab("tools");
  node("workspace-back").click();
  assert.equal(node("account-tab-profile").attributes["aria-selected"], "true");
  report.close();
  assert.equal(node("navigation-workspace").hidden, true);
});

  test("Status can become a focused modal tool and then an embedded page again", () => {
    const { node, controls } = fixture();
    const tools = node("chat-tools-dialog");
    controls.showSection(tools, "open-status");
    controls.showDialog(tools);
    assert.equal(tools.modal, true);
    assert.equal(tools.parentNode, node("body"));
    assert.equal(tools.classList.contains("navigation-page"), false);
    tools.close();
    controls.showSection(tools, "open-status");
    assert.equal(tools.modal, false);
    assert.equal(tools.parentNode, node("navigation-workspace"));
  });
test("account sections use one selected tab and preserve form values between sections", () => {
  const { node, tabs, panels, controls } = fixture();
  node("settings-name").value = "A new name";
  for (const name of ["profile", "appearance", "privacy", "tools", "profile"]) {
    controls.selectAccountTab(name);
    assert.equal(tabs.filter(tab => tab.attributes["aria-selected"] === "true").length, 1);
    assert.equal(tabs.find(tab => tab.tabIndex === 0).dataset.accountTab, name);
    assert.deepEqual(panels.filter(panel => !panel.hidden).map(panel => panel.dataset.accountPanel), [name]);
    assert.equal(node("profile-settings-form").hidden, !["profile", "appearance"].includes(name));
    assert.equal(node("settings-name").value, "A new name");
  }
  controls.selectAccountTab("unknown");
  assert.equal(tabs[0].attributes["aria-selected"], "true");
});

test("a delayed close event cannot hide a section that has already reopened", () => {
  const { node, controls } = fixture();
  const calls = node("calls-dialog");
  controls.showSection(calls, "open-calls");
  controls.showSection(node("account-dialog"), "profile-menu");
  controls.showSection(calls, "open-calls");
  calls.fire("close");
  assert.equal(node("navigation-workspace").hidden, false);
  assert.equal(node("app-shell").classList.contains("section-open"), true);
  assert.equal(node("open-calls").attributes["aria-current"], "page");
});

test("open-attribute changes restore chats even before a queued close event arrives", () => {
  const { node, controls, mutate } = fixture();
  const account = node("account-dialog");
  controls.showSection(account, "profile-menu");
  account.open = false;
  mutate("account-dialog");
  assert.equal(node("navigation-workspace").hidden, true);
  assert.equal(node("app-shell").classList.contains("section-open"), false);
  assert.equal(node("nav-messages").attributes["aria-current"], "page");
});

test("keyboard tab navigation wraps and supports Home/End; validation reveals hidden fields", () => {
  const { tabs, root, node, controls } = fixture();
  let prevented = false;
  tabs[0].fire("keydown", { key: "ArrowLeft", preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(root.activeElement, tabs[3]);
  tabs[3].fire("keydown", { key: "Home", preventDefault() {} });
  assert.equal(root.activeElement, tabs[0]);
  tabs[0].fire("keydown", { key: "End", preventDefault() {} });
  assert.equal(root.activeElement, tabs[3]);
  controls.selectAccountTab("appearance");
  node("profile-settings-form").fire("invalid", { target: { closest: () => node("account-panel-profile") } });
  assert.equal(node("account-panel-profile").hidden, false);
  assert.equal(node("profile-settings-form").hidden, false);
});

test("navigation reflects open dialogs, not failed requests or unrelated chat tools", () => {
  const { node, mutate, controls } = fixture();
  node("calls-dialog").open = true; mutate("calls-dialog");
  assert.equal(node("open-calls").attributes["aria-current"], "page");
  node("calls-dialog").close();
  assert.equal(node("nav-messages").attributes["aria-current"], "page");
  node("chat-tools-dialog").open = true; node("tools-title").textContent = "Bloom Status"; mutate("chat-tools-dialog");
  assert.equal(node("open-status").attributes["aria-current"], "page");
  node("tools-title").textContent = "Shared media & documents"; mutate("tools-title");
  assert.equal(node("nav-messages").attributes["aria-current"], "page");
  controls.selectAccountTab("privacy");
  node("profile-menu").fire("click");
  assert.equal(node("account-tab-profile").attributes["aria-selected"], "true");
});

test("Messages returns mobile users to the inbox without ending their selected conversation", () => {
  const { node, root } = fixture(390);
  node("app-shell").classes.add("chat-open");
  node("account-dialog").open = true;
  node("nav-messages").fire("click");
  assert.equal(node("app-shell").classList.contains("chat-open"), false);
  assert.equal(node("account-dialog").open, false);
  assert.equal(root.activeElement, node("nav-messages"));
  assert.equal(node("nav-messages").attributes["aria-current"], "page");
});
