const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { scryptSync } = require("node:crypto");

test("groups, community permissions, contacts, appearance and signed chat transfer", { timeout: 30000 }, async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bloom-spaces-test-"));
  const listener = net.createServer();
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  const passcode = { salt: "test-salt", hash: scryptSync("1234", "test-salt", 32).toString("hex") };
  const users = [1, 2, 3].map((id) => ({
    id: `u${id}`, name: `Member ${id}`, avatar: "M", color: "green", bloomId: `1000000000${id}`,
    phoneNumber: `+91900000000${id}`, providerId: `phone:+91900000000${id}`, passcode
  }));
  const storeFile = path.join(directory, "store.json");
  await fs.writeFile(storeFile, JSON.stringify({
    users, conversations: [{ id: "direct", participantIds: ["u1", "u2"], messages: [], createdAt: Date.now(), readUpTo: {} }],
    connections: [{ id: "c1", fromUserId: "u1", toUserId: "u2", status: "accepted" }], blocks: [], sessions: {}
  }));
  const child = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."),
    env: { ...process.env, BLOOM_RELAUNCHED: "1", PORT: String(port), HOST: "127.0.0.1", NODE_ENV: "development", BLOOM_DATA_DIR: directory, BLOOM_ADMIN_IDS: "" },
    stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", (data) => { logs += data; });
  child.stderr.on("data", (data) => { logs += data; });
  const origin = `http://127.0.0.1:${port}`;
  const request = async (route, method = "GET", data, cookie) => {
    const response = await fetch(origin + route, { method, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, data: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] };
  };
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { await request("/api/me"); ready = true; break; }
      catch { await new Promise((resolve) => setTimeout(resolve, 50)); }
    }
    assert.ok(ready, logs);
    const sessions = [];
    for (const user of users) sessions.push((await request("/api/auth/phone/login", "POST", { phoneNumber: user.phoneNumber, passcode: "1234" })).cookie);
    const [admin, member, outsider] = sessions;
    assert.equal((await request("/api/groups", "POST", { name: "Group" })).status, 401);
    assert.equal((await request("/api/groups", "POST", { name: "", memberBloomIds: [] }, admin)).status, 400);
    assert.equal((await request("/api/groups", "POST", { name: "No connection", memberBloomIds: [users[2].bloomId] }, admin)).status, 403);
    const created = await request("/api/groups", "POST", { name: "Weekend", description: "Plans", memberBloomIds: [users[1].bloomId] }, admin);
    assert.equal(created.status, 201);
    const groupId = created.data.chatId;
    assert.equal((await request("/api/groups/" + groupId, "GET", undefined, outsider)).status, 404);
    assert.equal((await request("/api/groups/" + groupId, "PATCH", { name: "Changed" }, member)).status, 403);
    const group = (await request("/api/groups/" + groupId, "GET", undefined, admin)).data.group;
    assert.equal(group.members.length, 2);
    assert.ok(group.inviteToken);
    assert.equal((await request("/api/groups/" + groupId, "GET", undefined, member)).data.group.inviteToken, null);
    assert.equal((await request(`/api/groups/${groupId}/members`, "PUT", { action: "leave" }, admin)).status, 409);
    assert.equal((await request(`/api/groups/join/${group.inviteToken}`, "POST", {}, outsider)).status, 200);
    assert.equal((await request("/api/groups/" + groupId, "GET", undefined, outsider)).data.group.members.length, 3);
    await request(`/api/groups/${groupId}/members`, "PUT", { action: "reset-invite" }, admin);
    assert.equal((await request(`/api/groups/join/${group.inviteToken}`, "POST", {}, outsider)).status, 404);
    const sent = await request(`/api/chats/${groupId}/messages`, "POST", { text: "Hello group" }, member);
    assert.equal(sent.status, 201);
    const messages = await request(`/api/chats/${groupId}/messages?markRead=1`, "GET", undefined, admin);
    assert.equal(messages.data.messages[0].sender.name, users[1].name);
    assert.equal((await request(`/api/chats/${groupId}/messages`, "GET", undefined, member)).data.messages[0].seen, false);
    await request(`/api/chats/${groupId}/messages?markRead=1`, "GET", undefined, outsider);
    assert.equal((await request(`/api/chats/${groupId}/messages`, "GET", undefined, member)).data.messages[0].seen, true);
    assert.equal((await request(`/api/chats/${groupId}/connection`, "DELETE", undefined, member)).status, 400);
    assert.equal((await request(`/api/chats/${groupId}/block`, "POST", {}, member)).status, 400);
    assert.equal((await request("/api/calls", "POST", { conversationId: groupId, type: "audio" }, member)).status, 400);
    const community = await request("/api/communities", "POST", { name: "Neighbourhood", memberBloomIds: [users[1].bloomId] }, admin);
    assert.equal(community.status, 201);
    const announcementId = community.data.chatId;
    const communityId = community.data.community.id;
    assert.equal((await request(`/api/chats/${announcementId}/messages`, "POST", { text: "Not admin" }, member)).status, 403);
    assert.equal((await request(`/api/chats/${announcementId}/messages`, "POST", { text: "News for everyone" }, admin)).status, 201);
    const attachment = await fetch(`${origin}/api/chats/${announcementId}/attachments`, { method: "POST",
      headers: { Cookie: member, "x-file-name": "note.txt" }, body: "Forbidden" });
    assert.equal(attachment.status, 403);
    assert.equal((await request("/api/communities", "GET", undefined, outsider)).data.communities.length, 0);
    const childGroup = await request("/api/groups", "POST", { name: "Gardening", communityId, memberBloomIds: [users[1].bloomId] }, admin);
    assert.equal(childGroup.status, 201);
    assert.equal((await request(`/api/communities/${communityId}/groups/${childGroup.data.chatId}/join`, "POST", {}, outsider)).status, 404);
    const announceGroup = (await request(`/api/groups/${announcementId}`, "GET", undefined, admin)).data.group;
    await request(`/api/groups/join/${announceGroup.inviteToken}`, "POST", {}, outsider);
    const afterJoin = (await request(`/api/groups/${announcementId}`, "GET", undefined, admin)).data.group.members;
    assert.equal(afterJoin.length, 3);
    assert.equal(new Set(afterJoin.map((entry) => entry.id)).size, 3);
    assert.equal((await request("/api/communities", "GET", undefined, outsider)).data.communities[0].memberCount, 3);
    assert.equal((await request(`/api/communities/${communityId}/groups/${childGroup.data.chatId}/join`, "POST", {}, outsider)).status, 200);
    await request(`/api/groups/${announcementId}/members`, "PUT", { action: "remove", userId: "u2" }, admin);
    assert.equal((await request(`/api/groups/${childGroup.data.chatId}`, "GET", undefined, member)).status, 404);
    assert.equal((await request("/api/contacts", "GET", undefined, admin)).data.contacts[0].bloomId, users[1].bloomId);
    const contact = await request(`/api/chats/${groupId}/messages`, "POST", { contactBloomId: users[1].bloomId }, admin);
    assert.equal(contact.data.message.contact.name, users[1].name);
    assert.equal((await request(`/api/chats/${groupId}/messages`, "POST", { contactBloomId: users[2].bloomId }, member)).status, 403);
    const appearance = { theme: "ocean", wallpaper: "grid" };
    assert.equal((await request(`/api/chats/${groupId}/appearance`, "PUT", appearance, member)).status, 200);
    assert.equal((await request(`/api/chats/${groupId}/appearance`, "PUT", { theme: "bad", wallpaper: "grid" }, member)).status, 400);
    assert.equal((await request("/api/chats", "GET", undefined, member)).data.chats.find((chat) => chat.id === groupId).appearance.theme, "ocean");
    assert.equal((await request("/api/chats", "GET", undefined, admin)).data.chats.find((chat) => chat.id === groupId).appearance.theme, "sage");
    const upload = await fetch(`${origin}/api/chats/${groupId}/attachments`, { method: "POST", headers: { Cookie: member, "x-file-name": "note.txt" }, body: "Backup media" });
    assert.equal(upload.status, 201);
    const uploaded = (await upload.json()).message;
    for (const kind of ["sticker", "gif"]) {
      const media = await fetch(`${origin}/api/chats/${groupId}/attachments`, {
        method: "POST", headers: { Cookie: member, "x-file-name": `${kind}.gif`, "x-media-kind": kind },
        body: Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64")
      });
      assert.equal(media.status, 201);
      const sentMedia = (await media.json()).message;
      assert.equal(sentMedia.attachment.kind, kind);
      const received = await fetch(`${origin}/api/chats/${groupId}/attachments/${sentMedia.id}`, { headers: { Cookie: admin } });
      assert.equal(received.headers.get("content-type"), "image/gif");
      assert.deepEqual(Buffer.from(await received.arrayBuffer()), Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64"));
    }
    const invalidMedia = await fetch(`${origin}/api/chats/${groupId}/attachments`, {
      method: "POST", headers: { Cookie: member, "x-file-name": "note.txt", "x-media-kind": "gif" }, body: "bad"
    });
    assert.equal(invalidMedia.status, 400);
    const reference = { id: "abc123", type: "gifs" };
    assert.equal((await request(`/api/chats/${groupId}/messages`, "POST", { giphy: { id: "../bad", type: "gifs" } }, member)).status, 400);
    assert.equal((await request(`/api/chats/${announcementId}/messages`, "POST", { giphy: reference }, outsider)).status, 403);
    assert.equal((await request(`/api/chats/${groupId}/messages`, "POST", { giphy: reference }, member)).status, 201);
    const retrievedMedia = (await request(`/api/chats/${groupId}/messages`, "GET", undefined, admin)).data.messages;
    assert.deepEqual(retrievedMedia.at(-1).giphy, reference);
    assert.equal(retrievedMedia.filter(message => message.attachment?.kind).length, 2);
    const backup = await request("/api/chat-transfer", "GET", undefined, member);
    assert.equal(backup.status, 200);
    assert.ok(JSON.parse(backup.data.payload).files[uploaded.id]);
    assert.ok(JSON.parse(backup.data.payload).conversations.find(chat => chat.id === groupId).messages.some(message => message.giphy?.id === reference.id));
    assert.equal((await request("/api/chat-transfer", "POST", backup.data, outsider)).status, 403);
    assert.equal((await request("/api/chat-transfer", "POST", { ...backup.data, payload: backup.data.payload + " " }, member)).status, 403);
    const before = (await request(`/api/chats/${groupId}/messages`, "GET", undefined, member)).data.messages.length;
    assert.equal((await request("/api/chat-transfer", "POST", backup.data, member)).data.restored, 0);
    assert.equal((await request(`/api/chats/${groupId}/messages`, "GET", undefined, member)).data.messages.length, before);
    await fs.rm(path.join(directory, "uploads", uploaded.id));
    assert.equal((await request("/api/chat-transfer", "POST", backup.data, member)).status, 200);
    assert.equal(await fs.readFile(path.join(directory, "uploads", uploaded.id), "utf8"), "Backup media");
    const disk = JSON.parse(await fs.readFile(storeFile, "utf8"));
    assert.equal(disk.communities.length, 1);
    assert.ok(disk.conversations.find((chat) => chat.id === groupId).appearanceBy.u2);
    await request(`/api/groups/${groupId}/members`, "PUT", { action: "remove", userId: "u2" }, admin);
    const skippedRestore = await request("/api/chat-transfer", "POST", backup.data, member);
    assert.equal(skippedRestore.status, 200);
    assert.ok(skippedRestore.data.skipped >= 1);
    assert.equal((await request(`/api/groups/${groupId}`, "GET", undefined, member)).status, 404);
  } finally {
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill(); await exited;
    await fs.rm(directory, { recursive: true, force: true });
  }
});
