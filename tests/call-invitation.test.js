const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "public", "spaces-ui.js"), "utf8");
const afterLogin = source.slice(source.indexOf("  async function afterLogin()"), source.indexOf('  document.querySelector("#workspace-close")'));

test("a call invitation is consumed once, survives URL cleanup for Join, and stays closed after reload", async () => {
  const location = new URL("http://localhost/app?room=invite-token&other=value#chat");
  let opened = 0;
  let join;
  let joinedRoom;
  const state = { existing: "state" };
  const context = vm.createContext({
    URL, URLSearchParams, location,
    history: {
      state,
      replaceState(nextState, unused, url) {
        assert.equal(nextState, state);
        location.href = new URL(url, location).href;
      }
    },
    refreshCommunities: async () => {},
    updateNavigation() {},
    hooks: { render() {}, busy: () => false, iceServers: () => [] },
    open() { opened++; },
    body: { replaceChildren(value) { join = value; } },
    button: (label, action) => action,
    dialog: { close() {} },
    window: { BloomRooms: { async open(options) { joinedRoom = options.inviteId; } } }
  });
  vm.runInContext(`let pendingLinkHandled = false; ${afterLogin}`, context);
  await vm.runInContext("afterLogin()", context);
  assert.equal(opened, 1);
  assert.equal(location.searchParams.has("room"), false);
  assert.equal(location.searchParams.get("other"), "value");
  assert.equal(location.hash, "#chat");
  await join();
  assert.equal(joinedRoom, "invite-token");
  await vm.runInContext("pendingLinkHandled = false; afterLogin()", context);
  assert.equal(opened, 1);
  location.searchParams.set("room", "invite-token");
  await vm.runInContext("pendingLinkHandled = false; afterLogin()", context);
  assert.equal(opened, 2);
});
