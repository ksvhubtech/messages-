const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const http = require("node:http");
const { scryptSync } = require("node:crypto");

test("authenticated messaging workspace APIs", { timeout: 180000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bloom-workspace-test-"));
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const passcode = { salt: "test-salt", hash: scryptSync("1234", "test-salt", 32).toString("hex") };
  const users = [1, 2, 3].map(id => ({
    id: `u${id}`, name: `Member ${id}`, avatar: "M", color: "green", bloomId: `1000000000${id}`,
    phoneNumber: `+91900000000${id}`, providerId: `phone:+91900000000${id}`, passcode
  }));
  const storeFile = path.join(directory, "store.json");
  await fs.writeFile(storeFile, JSON.stringify({
    users, conversations: [{ id: "direct", participantIds: ["u1", "u2"], messages: [], createdAt: Date.now(), readUpTo: {} }],
    connections: [{ id: "c1", fromUserId: "u1", toUserId: "u2", status: "accepted" }], blocks: [], sessions: {}
  }));
  const child = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."),
    env: { ...process.env, BLOOM_RELAUNCHED: "1", PORT: String(port), HOST: "127.0.0.1", BLOOM_DATA_DIR: directory, NODE_ENV: "development", BLOOM_ADMIN_IDS: "" },
    stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", data => { logs += data; });
  child.stderr.on("data", data => { logs += data; });
  const origin = `http://127.0.0.1:${port}`;
  const raw = (route, method, cookie, body, headers = {}) => fetch(origin + route, {
    method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers }, ...(body === undefined ? {} : { body })
  });
  const rawSized = (route, cookie, size, headers = {}) => new Promise((resolve, reject) => {
    const request = http.request(origin + route, { method: "POST", headers: {
      ...(cookie ? { Cookie: cookie } : {}), "Content-Type": "application/octet-stream", "X-File-Name": "large.txt", ...headers
    } }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, json: async () => JSON.parse(body) }));
    });
    request.on("error", reject);
    const chunk = Buffer.alloc(1024 * 1024, 97);
    let sent = 0;
    const write = () => {
      while (sent < size) {
        const part = chunk.subarray(0, Math.min(chunk.length, size - sent));
        sent += part.length;
        if (!request.write(part)) {
          request.once("drain", write);
          return;
        }
      }
      request.end();
    };
    write();
  });
  const request = async (route, method = "GET", cookie, data, headers) => {
    const response = await raw(route, method, cookie, data === undefined ? undefined : JSON.stringify(data), { "Content-Type": "application/json", ...headers });
    return { status: response.status, data: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] };
  };
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { await request("/api/me"); ready = true; break; }
      catch { await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    assert.ok(ready, logs);
    const sessions = [];
    for (const user of users) sessions.push((await request("/api/auth/phone/login", "POST", undefined, { phoneNumber: user.phoneNumber, passcode: "1234" })).cookie);
    const [owner, member, outsider] = sessions;
    let original;
    let video;
    let backup;
    await t.test("authentication, origin checks and saved media preferences", async () => {
      for (const route of ["/api/media-settings", "/api/storage", "/api/devices", "/api/status"]) assert.equal((await request(route)).status, 401);
      assert.equal((await request("/api/media-settings", "PUT", owner, {}, { Origin: "https://untrusted.invalid" })).status, 403);
      assert.equal((await request("/api/devices/link", "POST", undefined, {}, { Origin: "https://untrusted.invalid" })).status, 403);
      const settings = { images: "manual", video: "auto", audio: "manual", giphy: "manual" };
      assert.equal((await request("/api/media-settings", "PUT", owner, { settings, defaultDisappearingSeconds: 86400 })).status, 200);
      assert.deepEqual((await request("/api/media-settings", "GET", owner)).data.settings, settings);
      assert.equal((await request("/api/chats", "GET", owner)).data.chats.find(chat => chat.id === "direct").disappearingSeconds, 0);
      assert.equal((await raw("/api/chats/direct/attachments", "POST", owner, "text", { "X-File-Name": "note.txt", "X-Caption": "a".repeat(1001) })).status, 400);
    });
    await t.test("replies, original video bytes, ranges and per-user hiding", async () => {
      original = (await request("/api/chats/direct/messages", "POST", owner, { text: "Confidential note" })).data.message.id;
      const bytes = Buffer.from("original video bytes");
      const uploaded = await raw("/api/chats/direct/attachments", "POST", owner, bytes,
        { "Content-Type": "application/octet-stream", "X-File-Name": "demo.webm", "X-File-Kind": "video", "X-Reply-To": original });
      assert.equal(uploaded.status, 201);
      video = (await uploaded.json()).message;
      assert.equal(video.attachment.isVideo, true);
      const ranged = await raw(`/api/chats/direct/attachments/${video.id}`, "GET", member, undefined, { Range: "bytes=2-6" });
      assert.equal(ranged.status, 206);
      assert.equal(await ranged.text(), bytes.subarray(2, 7).toString());
      assert.equal(ranged.headers.get("cache-control"), "no-store");
      assert.equal((await request("/api/chats/direct/messages", "GET", member)).data.messages.find(message => message.id === video.id).replyTo.text, "Confidential note");
      assert.equal((await request("/api/chats/direct/message-actions", "POST", member, { action: "delete-me", ids: [video.id] })).status, 200);
      assert.equal((await raw(`/api/chats/direct/attachments/${video.id}`, "GET", member)).status, 404);
      assert.equal((await raw(`/api/chats/direct/attachments/${video.id}`, "GET", owner)).status, 200);
      assert.equal((await request("/api/storage", "GET", member)).data.totalBytes, 0);
      backup = (await request("/api/chat-transfer", "GET", owner)).data;
    });
    await t.test("everyone deletion sanitizes quotes and old backups cannot restore deleted files", async () => {
      assert.equal((await request("/api/chats/direct/message-actions", "POST", member, { action: "delete-everyone", ids: [original] })).status, 403);
      assert.equal((await request("/api/chats/direct/message-actions", "POST", owner, { action: "delete-everyone", ids: [original] })).status, 200);
      const messages = (await request("/api/chats/direct/messages", "GET", owner)).data.messages;
      assert.ok(messages.find(message => message.id === original).deletedAt);
      assert.equal(messages.find(message => message.id === video.id).replyTo.text, "Message deleted");
      assert.equal((await request("/api/chats/direct/message-actions", "POST", owner, { action: "delete-everyone", ids: [video.id] })).status, 200);
      assert.equal((await request("/api/chat-transfer", "POST", owner, backup)).status, 200);
      assert.equal((await raw(`/api/chats/direct/attachments/${video.id}`, "GET", owner)).status, 404);
      assert.equal((await request("/api/storage", "GET", owner)).data.totalBytes, 0);
    });
    await t.test("exact 500 MB boundary and the smaller browser-backup limit", async () => {
      const maxBytes = 500 * 1024 * 1024;
      const accepted = await rawSized("/api/chats/direct/attachments", owner, maxBytes);
      assert.equal(accepted.status, 201);
      const message = (await accepted.json()).message;
      assert.equal(message.attachment.size, maxBytes);
      assert.equal((await request("/api/chat-transfer", "GET", owner)).status, 413);
      const rejected = await rawSized("/api/chats/direct/attachments", owner, maxBytes + 1, { "X-File-Name": "too-large.txt" });
      assert.equal(rejected.status, 413);
      await request("/api/chats/direct/message-actions", "POST", owner, { action: "delete-everyone", ids: [message.id] });
    });
    await t.test("timers apply only to new messages and expiry is enforced before cleanup", async () => {
      assert.equal((await request("/api/chats/direct/disappearing", "PUT", owner, { seconds: 86400 })).status, 200);
      const next = (await request("/api/chats/direct/messages", "POST", owner, { text: "Expires tomorrow" })).data.message;
      assert.equal(next.expiresAt - next.timestamp, 86400000);
      const earlier = (await request("/api/chats/direct/messages", "GET", owner)).data.messages.find(message => message.id === original);
      assert.equal(earlier.expiresAt, null);
      assert.equal((await request("/api/chats/direct/messages", "POST", owner, { text: "No", replyTo: original })).status, 400);
      const store = JSON.parse(await fs.readFile(storeFile, "utf8"));
      store.conversations[0].messages.find(message => message.id === next.id).expiresAt = Date.now() - 1;
      await fs.writeFile(storeFile, JSON.stringify(store));
      assert.ok(!(await request("/api/chats/direct/messages", "GET", owner)).data.messages.some(message => message.id === next.id));
    });
    await t.test("24-hour Status audience, media authorization and owner deletion", async () => {
      const published = await request("/api/status", "POST", owner, { text: "Bloom team update" });
      assert.equal(published.status, 201);
      const id = published.data.status.id;
      assert.equal(published.data.status.expiresAt - published.data.status.createdAt, 86400000);
      assert.equal((await request("/api/status", "GET", member)).data.statuses.length, 1);
      assert.equal((await request("/api/status", "GET", outsider)).data.statuses.length, 0);
      assert.equal((await request(`/api/status/${id}`, "DELETE", member)).status, 403);
      const image = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
      const mediaResponse = await raw("/api/status", "POST", owner, image, { "Content-Type": "application/octet-stream", "X-File-Name": "photo.png" });
      assert.equal(mediaResponse.status, 201);
      const mediaId = (await mediaResponse.json()).status.id;
      assert.equal((await raw(`/api/status/${mediaId}/media`, "GET", outsider)).status, 404);
      assert.deepEqual(Buffer.from(await (await raw(`/api/status/${mediaId}/media`, "GET", member)).arrayBuffer()), image);
      assert.equal((await request(`/api/status/${mediaId}`, "DELETE", owner)).status, 200);
      assert.equal((await raw(`/api/status/${mediaId}/media`, "GET", member)).status, 404);
      const store = JSON.parse(await fs.readFile(storeFile, "utf8"));
      store.statuses.find(status => status.id === id).expiresAt = Date.now() - 1;
      await fs.writeFile(storeFile, JSON.stringify(store));
      assert.equal((await request("/api/status", "GET", owner)).data.statuses.length, 0);
      assert.equal((await request(`/api/status/${id}`, "DELETE", owner)).status, 404);
    });
    await t.test("one-use QR linking, remote revocation and normal logout", async () => {
      const link = (await request("/api/devices/link", "POST", undefined, {})).data;
      assert.equal((await request("/api/devices/link/approve", "POST", owner, { id: link.id, code: link.code })).status, 200);
      const linked = await request("/api/devices/link/poll", "POST", undefined, { id: link.id, secret: link.secret });
      assert.equal(linked.data.status, "approved");
      assert.ok(linked.cookie);
      assert.equal((await request("/api/devices/link/poll", "POST", undefined, { id: link.id, secret: link.secret })).status, 404);
      const devices = (await request("/api/devices", "GET", owner)).data.devices;
      assert.equal(devices.length, 2);
      assert.equal((await request(`/api/devices/${devices.find(device => !device.current).id}`, "DELETE", owner)).status, 200);
      assert.equal((await request("/api/me", "GET", linked.cookie)).status, 401);
      assert.equal((await request("/api/auth/logout", "POST", owner, {})).status, 200);
      assert.equal((await request("/api/me", "GET", owner)).status, 401);
    });
  } finally {
    child.kill();
    await new Promise(resolve => child.once("exit", resolve));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
