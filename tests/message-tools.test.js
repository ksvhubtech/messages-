const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createMessageTools, visibleMessage, applyMessagePolicy } = require("../message-tools");

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bloom-message-tools-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = {
    users: [{ id: "a" }, { id: "b" }, { id: "c" }], blocks: [],
    conversations: [
      { id: "direct", participantIds: ["a", "b"], messages: [{ id: "one", text: "Hello", senderId: "a", timestamp: Date.now() }] },
      { id: "group", kind: "group", name: "Team", participantIds: ["a", "b"], adminIds: ["b"], messages: [] },
      { id: "ann", kind: "announcement", participantIds: ["a", "b"], adminIds: ["b"], messages: [] }
    ]
  };
  let result;
  const handle = createMessageTools({
    loadStore: async () => structuredClone(store),
    updateStore: async operation => operation(store),
    sendJson: (res, status, value) => { result = { status, value }; },
    readJson: async request => request.body,
    getConversation: (data, id, userId) => data.conversations.find(chat => chat.id === id && chat.participantIds.includes(userId)),
    canPost: (chat, id) => chat.participantIds.includes(id) && (chat.kind !== "announcement" || chat.adminIds.includes(id)),
    uploadDir: directory
  });
  const api = async (route, userId, method = "POST", body) => {
    result = null;
    try { await handle({ method, body }, {}, new URL(route, "http://localhost"), { id: userId, name: userId }); }
    catch (error) { result = { status: error.status || 500, value: { error: error.message } }; }
    return result;
  };
  return { store, handle, api, directory };
}

test("per-user deletion, everyone permissions, group moderation and tombstones", async t => {
  const { store, api } = await fixture(t);
  assert.equal((await api("/api/chats/direct/message-actions", "c", "POST", { action: "delete-me", ids: ["one"] })).status, 404);
  assert.equal((await api("/api/chats/direct/message-actions", "b", "POST", { action: "delete-everyone", ids: ["one"] })).status, 403);
  assert.equal((await api("/api/chats/direct/message-actions", "b", "POST", { action: "delete-me", ids: ["one"] })).status, 200);
  const message = store.conversations[0].messages[0];
  assert.equal(visibleMessage(message, "b"), false);
  assert.equal(visibleMessage(message, "a"), true);
  assert.equal((await api("/api/chats/direct/message-actions", "a", "POST", { action: "delete-everyone", ids: ["one"] })).status, 200);
  assert.ok(message.deletedAt);
  assert.equal(message.text, "");
  store.conversations[1].messages.push({ id: "group-message", text: "Moderate", senderId: "a" });
  assert.equal((await api("/api/chats/group/message-actions", "b", "POST", { action: "delete-everyone", ids: ["group-message"] })).status, 200);
});

test("forwarding copies original files, destination permissions and retention apply", async t => {
  const { store, api, directory } = await fixture(t);
  const bytes = Buffer.from("original spreadsheet bytes");
  await fs.writeFile(path.join(directory, "file"), bytes);
  store.conversations[0].messages.push({ id: "file", text: "Quarterly report", senderId: "a", attachment: { name: "report.xlsx", mime: "application/test", size: bytes.length } });
  store.conversations[1].disappearingSeconds = 86400;
  assert.equal((await api("/api/chats/direct/message-actions", "a", "POST", { action: "forward", ids: ["file"], targetId: "ann" })).status, 403);
  assert.equal((await api("/api/chats/direct/message-actions", "a", "POST", { action: "forward", ids: ["file"], targetId: "group" })).status, 200);
  const forwarded = store.conversations[1].messages[0];
  assert.ok(forwarded.forwarded);
  assert.equal(forwarded.expiresAt - forwarded.timestamp, 86400000);
  assert.deepEqual(await fs.readFile(path.join(directory, forwarded.id)), bytes);
  await api("/api/chats/direct/message-actions", "a", "POST", { action: "delete-everyone", ids: ["file"] });
  await assert.rejects(fs.access(path.join(directory, "file")));
  assert.deepEqual(await fs.readFile(path.join(directory, forwarded.id)), bytes);
});

test("disappearing timers affect new messages only, enforce group admins and prune media", async t => {
  const { store, api, handle, directory } = await fixture(t);
  assert.equal((await api("/api/chats/group/disappearing", "a", "PUT", { seconds: 86400 })).status, 403);
  assert.equal((await api("/api/chats/group/disappearing", "b", "PUT", { seconds: 60 })).status, 400);
  assert.equal((await api("/api/chats/direct/disappearing", "a", "PUT", { seconds: 604800 })).status, 200);
  assert.equal(store.conversations[0].messages[0].expiresAt, undefined);
  const message = applyMessagePolicy({ id: "new", timestamp: Date.now() }, store.conversations[0]);
  assert.equal(message.expiresAt - message.timestamp, 604800000);
  const expired = { id: "expired", expiresAt: Date.now() - 1, attachment: { name: "expired.txt", size: 3 } };
  store.conversations[0].messages.push(expired);
  await fs.writeFile(path.join(directory, "expired"), "old");
  assert.equal(visibleMessage(expired, "a"), false);
  await handle.cleanup();
  assert.equal(store.conversations[0].messages.some(item => item.id === "expired"), false);
  await assert.rejects(fs.access(path.join(directory, "expired")));
});

test("storage and media loading preferences are scoped and validated", async t => {
  const { store, api } = await fixture(t);
  store.conversations[0].messages[0].attachment = { name: "photo.png", size: 999, mime: "image/png" };
  assert.equal((await api("/api/storage", "c", "GET")).value.totalBytes, 0);
  assert.equal((await api("/api/storage", "a", "GET")).value.totalBytes, 999);
  const settings = { images: "manual", video: "auto", audio: "manual", giphy: "manual" };
  assert.equal((await api("/api/media-settings", "a", "PUT", { settings, defaultDisappearingSeconds: 86400 })).status, 200);
  assert.deepEqual((await api("/api/media-settings", "a", "GET")).value.settings, settings);
  assert.notDeepEqual((await api("/api/media-settings", "b", "GET")).value.settings, settings);
  assert.equal((await api("/api/media-settings", "a", "PUT", { settings: { ...settings, video: "wifi" }, defaultDisappearingSeconds: 0 })).status, 400);
});
