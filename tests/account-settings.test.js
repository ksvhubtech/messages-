const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { scryptSync } = require("node:crypto");

test("account settings, archives and administrator authorization", { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bloom-account-test-"));
  const listener = net.createServer();
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const passcode = { salt: "test-salt", hash: scryptSync("1234", "test-salt", 32).toString("hex") };
  const users = [1, 2, 3].map((id) => ({
    id: `user-${id}`, name: `Test ${id}`, avatar: "T", color: "green",
    bloomId: `1000000000${id}`, phoneNumber: `+91900000000${id}`,
    providerId: `phone:+91900000000${id}`, passcode
  }));
  await fs.writeFile(path.join(directory, "store.json"), JSON.stringify({
    users, conversations: [{ id: "chat-1", participantIds: ["user-1", "user-2"], messages: [], createdAt: Date.now(), readUpTo: {} }],
    connections: [{ id: "connection-1", fromUserId: "user-1", toUserId: "user-2", status: "accepted" }], blocks: [], callLogs: [], sessions: {}
  }));
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(__dirname, ".."),
    env: { ...process.env, BLOOM_RELAUNCHED: "1", PORT: String(port), HOST: "127.0.0.1", NODE_ENV: "development", BASE_URL: `http://127.0.0.1:${port}`, BLOOM_DATA_DIR: directory, BLOOM_ADMIN_IDS: users[0].bloomId },
    stdio: ["ignore", "pipe", "pipe"]
  });
  let logs = "";
  child.stdout.on("data", (data) => { logs += data; });
  child.stderr.on("data", (data) => { logs += data; });
  const request = async (route, method = "GET", body, cookie) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    return { status: response.status, body: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] };
  };
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { await request("/api/me"); ready = true; break; }
      catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
    }
    assert.ok(ready, logs);
    const login = async (index, code = "1234") => request("/api/auth/phone/login", "POST", { phoneNumber: users[index].phoneNumber, passcode: code });
    const admin = await login(0);
    const member = await login(1);
    assert.equal(admin.status, 200);
    assert.equal(member.status, 200);
    const outsider = await login(2);
    assert.equal((await request("/api/chats/chat-1/archive", "PUT", { archived: true }, outsider.cookie)).status, 404);
    assert.equal((await request("/api/chats/chat-1/archive", "PUT", { archived: true })).status, 401);
    assert.equal((await request("/api/me", "GET", undefined, admin.cookie)).body.user.isAdmin, true);
    assert.equal((await request("/api/config", "GET", undefined, admin.cookie)).body.user.isAdmin, true);
    assert.equal((await request("/api/me", "GET", undefined, member.cookie)).body.user.phoneVerified, false);
    assert.equal((await request("/api/admin/users", "GET", undefined, member.cookie)).status, 403);
    assert.equal((await request("/api/admin/users/user-3", "PATCH", { suspended: true }, member.cookie)).status, 403);
    assert.equal((await request("/api/me", "PATCH", { name: "" }, member.cookie)).status, 400);
    assert.equal((await request("/api/me", "PATCH", { photo: "data:image/svg+xml;base64,abc" }, member.cookie)).status, 400);
    assert.equal((await request("/api/me", "PATCH", { settings: { textSize: "giant" } }, member.cookie)).status, 400);
    const settings = { textSize: "large", highContrast: true, reduceMotion: true };
    const saved = await request("/api/me", "PATCH", { name: "Updated Member", about: "Hello Bloom", settings }, member.cookie);
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.user.settings, settings);
    assert.equal(saved.body.user.avatar, "UM");
    const profile = (await request("/api/me", "GET", undefined, member.cookie)).body.user;
    assert.equal(profile.about, "Hello Bloom");
    assert.deepEqual(profile.settings, settings);
    assert.deepEqual((await request("/api/config", "GET", undefined, member.cookie)).body.user.settings, settings);
    const photo = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0AAAAABJRU5ErkJggg==";
    assert.equal((await request("/api/me", "PATCH", { photo }, member.cookie)).status, 200);
    const contact = (await request("/api/chats", "GET", undefined, admin.cookie)).body.chats[0];
    assert.equal(contact.photo, photo);
    assert.equal(contact.about, "Hello Bloom");
    assert.equal(contact.name, "Updated Member");
    assert.equal((await request("/api/me", "PATCH", { photo: "" }, member.cookie)).status, 200);
    assert.equal((await request("/api/me", "GET", undefined, member.cookie)).body.user.photo, "");
    assert.equal((await request("/api/chats/chat-1/archive", "PUT", { archived: true }, member.cookie)).status, 200);
    assert.equal((await request("/api/chats", "GET", undefined, member.cookie)).body.chats[0].archived, true);
    assert.equal((await request("/api/chats", "GET", undefined, admin.cookie)).body.chats[0].archived, false);
    assert.equal((await request("/api/chats/unknown/archive", "PUT", { archived: true }, member.cookie)).status, 404);
    await request("/api/chats/chat-1/archive", "PUT", { archived: false }, member.cookie);
    assert.equal((await request("/api/chats", "GET", undefined, member.cookie)).body.chats[0].archived, false);
    const otherSession = await login(1);
    assert.equal((await request("/api/me", "PATCH", { currentPasscode: "0000", newPasscode: "5678" }, member.cookie)).status, 403);
    assert.equal((await request("/api/me", "PATCH", { currentPasscode: "1234", newPasscode: "5678" }, member.cookie)).status, 200);
    assert.equal((await request("/api/me", "GET", undefined, otherSession.cookie)).status, 401);
    assert.equal((await login(1, "5678")).status, 200);
    assert.equal((await request("/api/admin/users/user-1", "PATCH", { suspended: true }, admin.cookie)).status, 403);
    const call = await request("/api/calls", "POST", { conversationId: "chat-1", type: "audio" }, admin.cookie);
    assert.equal(call.status, 201);
    assert.equal((await request("/api/admin/users/user-2", "PATCH", { suspended: true }, admin.cookie)).status, 200);
    assert.equal((await request(`/api/calls/${call.body.call.id}/status`, "GET", undefined, admin.cookie)).body.status, "ended");
    assert.equal((await request("/api/calls", "POST", { conversationId: "chat-1", type: "audio" }, admin.cookie)).status, 403);
    assert.equal((await request("/api/me", "GET", undefined, member.cookie)).status, 401);
    assert.equal((await login(1, "5678")).status, 403);
    await request("/api/admin/users/user-2", "PATCH", { suspended: false }, admin.cookie);
    assert.equal((await login(1, "5678")).status, 200);
    const stored = JSON.parse(await fs.readFile(path.join(directory, "store.json"), "utf8"));
    assert.deepEqual(stored.users[1].settings, settings);
    assert.equal(stored.users[1].about, "Hello Bloom");
    assert.equal(stored.conversations[0].archivedBy["user-2"], false);
    const created = await request("/api/auth/phone/login", "POST", { phoneNumber: "+919000000004", passcode: "4321", name: "New Account" });
    assert.equal(created.status, 200);
    assert.equal(created.body.user.name, "New Account");
    assert.equal(created.body.user.phoneVerified, false);
  } finally {
    const exit = new Promise((resolve) => child.once("exit", resolve));
    child.kill();
    await exit;
    await fs.rm(directory, { recursive: true, force: true });
  }
});
