const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createChatTransfer } = require("../chat-transfer");
const { createBackupVault, encryptBackup, decryptBackup } = require("../backup-vault");

const password = "a strong backup password";
async function fixture(t) {
  const directory = path.join(__dirname, `.backup-vault-${randomUUID()}`);
  const uploadDir = path.join(directory, "uploads");
  await fs.mkdir(uploadDir, { recursive: true });
  let time = Date.now();
  const user = { id: "owner" };
  const store = { users: [user], conversations: [
    { id: "chat-one", name: "One", participantIds: ["owner", "friend"], archivedBy: { owner: false }, messages: [
      { id: "aaaa", timestamp: 100, senderId: "owner", text: "private original" },
      { id: "bbbb", timestamp: 200, senderId: "friend", attachment: { name: "voice.webm", mime: "audio/webm", size: 5 } },
      { id: "cccc", timestamp: 300, hiddenFor: ["owner"], text: "hidden" }
    ] },
    { id: "chat-two", name: "Two", participantIds: ["owner"], messages: [{ id: "dddd", timestamp: 400, text: "second" }] },
    { id: "outsider", participantIds: ["other"], messages: [{ id: "eeee", timestamp: 500, text: "not yours" }] }
  ] };
  await fs.writeFile(path.join(uploadDir, "bbbb"), "media");
  const handle = createChatTransfer({
    dataDir: directory, uploadDir, loadStore: async () => store,
    updateStore: async fn => fn(store), getConversation: (data, id, owner) => data.conversations.find(chat => chat.id === id && chat.participantIds.includes(owner)),
    readRawBody: async (req, limit) => {
      const body = Buffer.from(JSON.stringify(req.body));
      if (body.length > limit) throw Object.assign(new Error("Body exceeds limit"), { status: 413 });
      return body;
    },
    sendJson: (res, status, value) => { res.status = status; res.value = value; },
    now: () => time, autoStart: false
  });
  t.after(async () => { await handle.stop(); await fs.rm(directory, { recursive: true, force: true }); });
  async function request(route = "", method = "GET", body, account = user) {
    const response = { setHeader() {}, writeHead(status) { this.status = status; }, end(text) { this.value = JSON.parse(text); } };
    const matched = await handle({ method, body }, response, new URL(`http://localhost/api/backup-vault${route}`), account);
    assert.equal(matched, true);
    return response;
  }
  return { directory, uploadDir, handle, store, user, request, advance: ms => { time += ms; } };
}

test("password encryption is authenticated, randomized and rejects wrong passwords/tampering", async () => {
  const value = { secret: "private original" };
  const first = await encryptBackup(value, password), second = await encryptBackup(value, password);
  assert.notEqual(first.data, second.data);
  assert.ok(!JSON.stringify(first).includes(value.secret));
  assert.deepEqual(await decryptBackup(first, password), value);
  await assert.rejects(decryptBackup(first, "a different password"), /Wrong backup password or corrupt/);
  await assert.rejects(decryptBackup({ ...first, tag: Buffer.alloc(16).toString("base64") }, password), /Wrong backup password or corrupt/);
  await assert.rejects(decryptBackup({ ...first, kdf: "scrypt-999999" }, password), /Unsupported/);
  await assert.rejects(encryptBackup(value, "short"), /10 and 1024/);
});

test("downloads select individual/all visible chats, optional media, and record success without plaintext", async t => {
  const f = await fixture(t);
  const result = await f.request("/download", "POST", { password, chatId: "chat-one", includeMedia: false });
  assert.equal(result.status, 200);
  const envelope = await decryptBackup(result.value.backup, password);
  const payload = await f.handle.validate(envelope, f.user);
  assert.equal(payload.conversations.length, 1);
  assert.equal(payload.conversations[0].messages.length, 2);
  assert.deepEqual(payload.files, {});
  const full = await f.handle.exportBackup(f.user);
  const fullData = JSON.parse(full.payload);
  assert.equal(fullData.conversations.length, 2);
  assert.equal(fullData.files.bbbb, Buffer.from("media").toString("base64"));
  const status = (await f.request()).value;
  assert.equal(status.history[0].source, "download");
  assert.ok(status.lastSuccess);
  const state = await fs.readFile(path.join(f.directory, "backup-vault", "state.json"), "utf8");
  assert.ok(!state.includes(password)); assert.ok(!state.includes("private original"));
  await assert.rejects(f.handle.exportBackup(f.user, { chatId: "outsider" }), /Conversation not found/);
  assert.equal((await f.request("", "GET", null, null)).status, 401);
});

test("restore preview validates owner/server, requires bound confirmation, merges without duplication or newer overwrite", async t => {
  const f = await fixture(t);
  const envelope = await f.handle.exportBackup(f.user);
  const encrypted = await encryptBackup(envelope, password);
  const preview = (await f.request("/preview", "POST", { backup: encrypted, password })).value;
  assert.equal(preview.chats, 2); assert.equal(preview.messages, 3); assert.equal(preview.media, 1); assert.equal(preview.compatible, true);
  await assert.rejects(f.request("/restore", "POST", { backup: encrypted, password, confirm: false }), /Preview/);
  await assert.rejects(f.request("/preview", "POST", { backup: encrypted, password: "wrong password here" }), /Wrong backup password/);
  await assert.rejects(f.handle.validate(envelope, { id: "other" }), /account that created/);
  await assert.rejects(f.handle.validate({ ...envelope, payload: `${envelope.payload} ` }, f.user), /different Bloom server/);
  const chat = f.store.conversations[0];
  chat.messages = chat.messages.filter(message => message.id !== "bbbb");
  chat.messages[0].text = "newer edit";
  await fs.rm(path.join(f.uploadDir, "bbbb"));
  const request = { backup: encrypted, password, confirm: true, policy: "merge", token: preview.token, expiresAt: preview.expiresAt };
  const restored = (await f.request("/restore", "POST", request)).value;
  assert.equal(restored.restored, 1); assert.equal(chat.messages[0].text, "newer edit");
  assert.equal(chat.archivedBy.owner, false);
  assert.equal(await fs.readFile(path.join(f.uploadDir, "bbbb"), "utf8"), "media");
  assert.equal((await f.request("/restore", "POST", request)).value.restored, 0);
  const changed = await f.handle.exportBackup(f.user);
  await assert.rejects(f.request("/restore", "POST", { ...request, backup: changed }), /changed since preview/);
  f.advance(11 * 60000);
  await assert.rejects(f.request("/restore", "POST", request), /Preview/);
});

test("legacy signed backups still restore; malformed signed data and traversal media are rejected", async t => {
  const f = await fixture(t);
  const envelope = await f.handle.exportBackup(f.user);
  const original = JSON.parse(envelope.payload); delete original.includeMedia;
  const payload = JSON.stringify(original);
  const legacy = { format: "bloom-transfer-v1", payload, signature: (await f.handle.sign(payload)).toString("hex") };
  assert.equal((await f.request("/preview", "POST", { backup: legacy })).status, 200);
  const response = { setHeader() {} };
  await f.handle({ method: "POST", body: legacy }, response, new URL("http://localhost/api/chat-transfer"), f.user);
  assert.equal(response.status, 200); assert.equal(response.value.restored, 0);
  original.files["../../unsafe"] = "YQ==";
  const malformed = JSON.stringify(original);
  await assert.rejects(f.handle.validate({ ...legacy, payload: malformed, signature: (await f.handle.sign(malformed)).toString("hex") }, f.user), /media is corrupt/);
  const differentServer = await fixture(t);
  await assert.rejects(differentServer.handle.validate(legacy, f.user), /different Bloom server/);
});

test("server schedule persists, runs without browser, encrypts retained copies, re-encrypts downloads and retains seven", async t => {
  const f = await fixture(t);
  await f.request("/schedule", "PUT", { frequency: "daily", chatId: "chat-one", includeMedia: true, password: "must not save" });
  assert.equal((await f.request()).value.history.length, 0);
  await f.handle.vault.runDue();
  assert.equal((await f.request()).value.history.length, 0);
  f.advance(86400001);
  await f.handle.vault.runDue();
  let state = (await f.request()).value;
  assert.equal(state.history[0].source, "scheduled");
  assert.equal(state.schedule.frequency, "daily");
  const entry = state.history[0];
  const stored = JSON.parse(await fs.readFile(path.join(f.directory, "backup-vault", `${entry.id}.json`), "utf8"));
  assert.equal(stored.kdf, "server-key");
  assert.ok(!JSON.stringify(stored).includes("private original"));
  const copy = (await f.request("/download", "POST", { copyId: entry.id, password })).value.backup;
  assert.equal(copy.kdf, "scrypt-16384-8-1");
  assert.equal((await f.handle.validate(await decryptBackup(copy, password), f.user)).conversations.length, 1);
  await assert.rejects(f.request("/download", "POST", { copyId: entry.id, password }, { id: "other" }), /not found/);
  for (let i = 0; i < 8; i++) { f.advance(86400001); await f.handle.vault.runDue(); }
  state = (await f.request()).value;
  assert.equal(state.history.filter(item => item.retained).length, 7);
  await assert.rejects(fs.access(path.join(f.directory, "backup-vault", `${entry.id}.json`)), { code: "ENOENT" });
  const persisted = await fs.readFile(path.join(f.directory, "backup-vault", "state.json"), "utf8");
  assert.ok(!persisted.includes(password)); assert.ok(!persisted.includes("must not save"));
  assert.ok(state.warning.includes("not off-site"));
  await f.request("/schedule", "PUT", { frequency: "off", chatId: null, includeMedia: false });
  const count = state.history.length;
  f.advance(864000000); await f.handle.vault.runDue();
  assert.equal((await f.request()).value.history.length, count);
});

test("weekly schedules and failed media captures report history without storing plaintext", async t => {
  const f = await fixture(t);
  await f.request("/schedule", "PUT", { frequency: "weekly", chatId: "chat-one", includeMedia: true });
  f.advance(86400001); await f.handle.vault.runDue();
  assert.equal((await f.request()).value.history.length, 0);
  await fs.rm(path.join(f.uploadDir, "bbbb"));
  f.advance(604800000); await f.handle.vault.runDue();
  const state = (await f.request()).value;
  assert.equal(state.status, "failed");
  assert.equal(state.history[0].retained, undefined);
  assert.ok(state.schedule.nextRun > Date.now());
  f.handle.start(); f.handle.start(); await f.handle.stop();
});

test("persisted overdue schedule survives a new vault instance and no-media restore tolerates absent files", async t => {
  const f = await fixture(t);
  const backup = await f.handle.exportBackup(f.user, { chatId: "chat-one", includeMedia: false });
  f.store.conversations[0].messages = [];
  await fs.rm(path.join(f.uploadDir, "bbbb"));
  const result = await f.handle.restore(backup, f.user);
  assert.equal(result.restored, 2);
  await f.request("/schedule", "PUT", { frequency: "daily", chatId: "chat-one", includeMedia: false });
  const restarted = createBackupVault({
    dataDir: f.directory, loadStore: async () => f.store,
    transfer: f.handle, autoStart: false, now: () => Date.now() + 2 * 86400000
  });
  t.after(() => restarted.stop());
  await restarted.runDue();
  const state = (await f.request()).value;
  assert.equal(state.history[0].status, "success");
  assert.equal(state.history[0].source, "scheduled");
});

test("18 MB media and 30 MB JSON limits fail explicitly without partial restoration", async t => {
  const f = await fixture(t);
  const media = await fs.open(path.join(f.uploadDir, "bbbb"), "w");
  await media.truncate(18 * 1024 * 1024 + 1); await media.close();
  await assert.rejects(f.handle.exportBackup(f.user), error => error.status === 413 && /18 MB/.test(error.message));
  f.store.conversations[0].messages[0].text = "x".repeat(30 * 1024 * 1024);
  await assert.rejects(f.handle.exportBackup(f.user, { includeMedia: false }), error => error.status === 413 && /30 MB/.test(error.message));
  assert.equal(f.store.conversations[0].messages.length, 3);
});

test("chat choices name direct peers and groups without exposing inaccessible chats or account details", async t => {
  const f = await fixture(t);
  f.store.users.push({ id: "friend", name: "Alex", phone: "private-phone", passcode: "private-secret" }, { id: "other", name: "Private stranger" });
  f.store.conversations.push({ id: "group", kind: "group", name: "Garden friends", participantIds: ["owner", "friend"], messages: [] });
  const choices = (await f.request()).value.chats;
  assert.equal(choices.find(chat => chat.id === "chat-one").name, "Alex");
  assert.equal(choices.find(chat => chat.id === "group").name, "Garden friends");
  assert.equal(choices.some(chat => chat.id === "outsider"), false);
  assert.ok(!JSON.stringify(choices).includes("private-phone"));
  assert.ok(!JSON.stringify(choices).includes("private-secret"));
  assert.ok(!JSON.stringify(choices).includes("Private stranger"));
  assert.deepEqual(Object.keys(choices[0]).sort(), ["id", "messages", "name"]);
});
