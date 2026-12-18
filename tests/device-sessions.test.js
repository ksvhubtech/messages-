const test = require("node:test");
const assert = require("node:assert/strict");
const { createDeviceSessions } = require("../device-sessions");

function fixture() {
  const store = { users: [{ id: "owner", name: "Owner" }, { id: "other" }],
    sessions: { signedIn: { userId: "owner", expiresAt: Date.now() + 600000 }, unrelated: { userId: "other", expiresAt: Date.now() + 600000 } } };
  let cookie;
  const removed = [];
  const handle = createDeviceSessions({
    loadStore: async () => structuredClone(store), updateStore: async operation => operation(store),
    readJson: async request => request.body, sendJson: (res, status, value) => { res.result = { status, value }; },
    cookieValue: request => request.token, setSessionCookie: (res, token) => { cookie = token; },
    ownProfile: account => ({ id: account.id, name: account.name }), lastActive: () => Date.now(),
    removePresence: (id, token) => removed.push({ id, token })
  });
  const request = async (route, body, method = "POST", token = "signedIn") => {
    const response = {};
    const req = { method, body, token, headers: { "user-agent": "Test browser" }, socket: { remoteAddress: "127.0.0.1" } };
    const url = new URL(route, "http://localhost");
    try {
      if (!await handle.publicRoutes(req, response, url)) await handle.authenticated(req, response, url, { id: token === "unrelated" ? "other" : "owner" });
    } catch (error) { response.result = { status: error.status || 500, value: { error: error.message } }; }
    return response.result;
  };
  return { store, request, cookie: () => cookie, removed };
}

test("QR linking requires separate poll secret and explicit matching approval; token is single use", async () => {
  const { request, store, cookie, removed } = fixture();
  const created = await request("/api/devices/link");
  assert.equal(created.status, 201);
  const { id, secret, code } = created.value;
  assert.equal((await request("/api/devices/link/poll", { id, secret: "wrong" })).status, 404);
  assert.equal((await request("/api/devices/link/poll", { id, secret: "\u00e9".repeat(64) })).status, 404);
  assert.equal((await request("/api/devices/link/poll", { id, secret })).value.status, "pending");
  const info = await request("/api/devices/link/info", { id });
  assert.equal(info.value.secret, undefined);
  assert.equal(info.value.code, code);
  assert.equal((await request("/api/devices/link/approve", { id, code: "wrong" })).status, 400);
  assert.equal((await request("/api/devices/link/approve", { id, code })).status, 200);
  const polls = await Promise.all([
    request("/api/devices/link/poll", { id, secret }),
    request("/api/devices/link/poll", { id, secret })
  ]);
  assert.ok(polls.some(result => result?.value.status === "approved"));
  assert.equal(polls.filter(result => result.status === 404).length, 1);
  assert.equal(Object.keys(store.sessions).length, 3);
  assert.equal(store.sessions[cookie()].userId, "owner");
  assert.equal((await request("/api/devices/link/poll", { id, secret })).status, 404);
  const device = (await request("/api/devices", undefined, "GET")).value.devices.find(item => !item.current);
  const linkedToken = cookie();
  assert.equal((await request(`/api/devices/${device.id}`, undefined, "DELETE")).status, 200);
  assert.equal(store.sessions[linkedToken], undefined);
  assert.deepEqual(removed, [{ id: "owner", token: linkedToken }]);
});

test("linked devices conceal session cookies, enforce ownership and reject revoked approvers", async () => {
  const { request, store } = fixture();
  const list = await request("/api/devices", undefined, "GET");
  assert.equal(list.value.devices.length, 1);
  assert.ok(!JSON.stringify(list.value).includes("signedIn"));
  assert.equal((await request(`/api/devices/${list.value.devices[0].id}`, undefined, "DELETE")).status, 400);
  assert.equal((await request(`/api/devices/${list.value.devices[0].id}`, undefined, "DELETE", "unrelated")).status, 404);
  const { id, secret, code } = (await request("/api/devices/link")).value;
  await request("/api/devices/link/approve", { id, code });
  delete store.sessions.signedIn;
  assert.equal((await request("/api/devices/link/poll", { id, secret })).status, 403);
});
