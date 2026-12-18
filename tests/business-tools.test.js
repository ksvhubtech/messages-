const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { scryptSync, randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { isOpen, applyBusinessAutomation } = require("../business-tools");

const profile = {
  enabled: true, name: "River Studio", description: "Independent design", category: "Design",
  email: "hello@example.com", phone: "", website: "https://example.com", address: "Bengaluru", photo: "",
  timeZone: "Asia/Kolkata", opens: "09:00", closes: "18:00", days: [1, 2, 3, 4, 5, 6]
};
test("business hours use the business time zone and exclude closed days and closing boundary", () => {
  assert.equal(isOpen(profile, Date.parse("2026-10-26T04:00:00Z")), true);
  assert.equal(isOpen(profile, Date.parse("2026-10-26T12:30:00Z")), false);
  assert.equal(isOpen(profile, Date.parse("2026-10-25T06:00:00Z")), false);
  assert.throws(() => isOpen({ ...profile, timeZone: "bad-zone" }), /time zone/);
});
test("away replies take priority, are labeled, preserve timers, and stop automated loops", () => {
  const timestamp = Date.parse("2026-10-25T06:00:00Z");
  const incoming = { id: "in", senderId: "customer", text: "Hi", timestamp };
  const owner = { id: "owner", business: profile, businessAutomation: { awayEnabled: true, greetingEnabled: true, away: "We are closed, {name}.", greeting: "Welcome!" } };
  const store = { users: [owner, { id: "customer", name: "Jamie" }], blocks: [] };
  const chat = { participantIds: ["customer", "owner"], messages: [incoming], disappearingSeconds: 86400 };
  applyBusinessAutomation(store, chat, incoming);
  assert.equal(chat.messages.length, 2);
  assert.equal(chat.messages[1].text, "We are closed, Jamie.");
  assert.equal(chat.messages[1].automated, true);
  assert.equal(chat.messages[1].expiresAt, chat.messages[1].timestamp + 86400000);
  const again = { ...incoming, id: "again", timestamp: timestamp + 1000 };
  chat.messages.push(again); applyBusinessAutomation(store, chat, again);
  assert.equal(chat.messages.length, 3);
  const bot = { ...incoming, automated: true }; applyBusinessAutomation(store, chat, bot);
  assert.equal(chat.messages.length, 3);
  store.blocks.push({ blockerId: "customer", blockedId: "owner" });
  chat.messages = [incoming]; applyBusinessAutomation(store, chat, incoming); assert.equal(chat.messages.length, 1);
});

test("business, consent-based broadcast and report APIs persist and enforce access", { timeout: 60000 }, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "bloom-business-test-"));
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  const passcode = { salt: "test-salt", hash: scryptSync("1234", "test-salt", 32).toString("hex") };
  const users = [1, 2, 3, 4].map(id => ({
    id: `u${id}`, name: `Member ${id}`, avatar: "M", color: "green", bloomId: `1000000000${id}`,
    phoneNumber: `+91900000000${id}`, providerId: `phone:+91900000000${id}`, passcode
  }));
  await fs.writeFile(path.join(directory, "store.json"), JSON.stringify({
    users, conversations: [2, 3].map(id => ({ id: `chat${id}`, participantIds: ["u1", `u${id}`], messages: [], readUpTo: {}, createdAt: Date.now() })),
    connections: [2, 3].map(id => ({ id: `c${id}`, fromUserId: "u1", toUserId: `u${id}`, status: "accepted" })), sessions: {}, blocks: []
  }));
  const child = spawn(process.execPath, ["server.js"], { cwd: path.join(__dirname, ".."),
    env: { ...process.env, BLOOM_RELAUNCHED: "1", PORT: String(port), HOST: "127.0.0.1", BLOOM_DATA_DIR: directory, NODE_ENV: "development", BLOOM_ADMIN_IDS: users[3].bloomId },
    stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", bytes => { logs += bytes; }); child.stderr.on("data", bytes => { logs += bytes; });
  const origin = `http://127.0.0.1:${port}`;
  const request = async (route, method = "GET", cookie, data, extra = {}) => {
    const response = await fetch(origin + route, { method, headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}), ...extra },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
    return { status: response.status, data: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] };
  };
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      try { await request("/api/me"); ready = true; break; } catch { await new Promise(resolve => setTimeout(resolve, 50)); }
    }
    assert.ok(ready, logs);
    const sessions = [];
    for (const user of users) sessions.push((await request("/api/auth/phone/login", "POST", undefined, { phoneNumber: user.phoneNumber, passcode: "1234" })).cookie);
    const [owner, customer, second, admin] = sessions;
    let product;
    let quickReply;
    let original;
    await t.test("profile eligibility, validation, authorization and durable schema", async () => {
      assert.equal((await request("/api/business")).status, 401);
      assert.equal((await request("/api/business", "PUT", owner, profile, { Origin: "https://bad.invalid" })).status, 403);
      assert.equal((await request("/api/backup-vault/schedule", "PUT", owner, { frequency: "daily" }, { Origin: "https://bad.invalid" })).status, 403);
      assert.equal((await request("/api/business", "PUT", owner, { ...profile, website: "javascript:alert(1)" })).status, 400);
      assert.equal((await request("/api/business", "PUT", owner, { ...profile, timeZone: "wrong" })).status, 400);
      assert.equal((await request("/api/business", "PUT", owner, profile)).status, 200);
      assert.equal((await request("/api/business/people/u1", "GET", customer)).data.profile.name, profile.name);
      assert.equal((await request("/api/business/people/u1", "GET", admin)).status, 403);
      assert.equal((await request("/api/chats", "GET", customer)).data.chats[0].businessName, profile.name);
    });
    await t.test("catalog and saved replies are owner-only, editable and validated", async () => {
      const listing = { name: "Identity design", description: "A thoughtful start", category: "Services", code: "DES01", price: 2500, currency: "INR", available: true, photo: "", website: "" };
      assert.equal((await request("/api/business/products", "POST", customer, listing)).status, 409);
      assert.equal((await request("/api/business/products", "POST", owner, { ...listing, price: -1 })).status, 400);
      product = (await request("/api/business/products", "POST", owner, listing)).data.item;
      assert.ok(product.id);
      assert.equal((await request(`/api/business/products/${product.id}`, "PATCH", owner, { ...listing, price: 3000 }, { Origin: "https://bad.invalid" })).status, 403);
      assert.equal((await request(`/api/business/products/${product.id}`, "PATCH", owner, { ...listing, price: 3000 })).data.item.price, 3000);
      assert.equal((await request("/api/business/people/u1", "GET", customer)).data.products.length, 1);
      quickReply = (await request("/api/business/quick-replies", "POST", owner, { shortcut: "hours", text: "Open 9–6." })).data.item;
      assert.equal((await request("/api/business/quick-replies", "POST", owner, { shortcut: "HOURS", text: "Duplicate" })).status, 409);
      assert.equal((await request("/api/business", "GET", owner)).data.replies[0].shortcut, "hours");
    });
    await t.test("incoming text and attachments trigger only one greeting", async () => {
      assert.equal((await request("/api/business/automation", "PUT", owner, { greetingEnabled: true, awayEnabled: false, greeting: "Hello {name}!", away: "" })).status, 200);
      original = (await request("/api/chats/chat2/messages", "POST", customer, { text: "Tell me more" })).data.message.id;
      const messages = (await request("/api/chats/chat2/messages", "GET", customer)).data.messages;
      assert.equal(messages.filter(message => message.automated).length, 1);
      assert.equal(messages.find(message => message.automated).text, "Hello Member 2!");
      await request("/api/chats/chat2/messages", "POST", customer, { text: "Another question" });
      assert.equal((await request("/api/chats/chat2/messages", "GET", customer)).data.messages.filter(message => message.automated).length, 1);
      const upload = await fetch(`${origin}/api/chats/chat3/attachments`, { method: "POST", headers: { Cookie: second, "X-File-Name": "request.txt" }, body: "A design request" });
      assert.equal(upload.status, 201);
      assert.equal((await request("/api/chats/chat3/messages", "GET", second)).data.messages.filter(message => message.automated).length, 1);
    });
    await t.test("only recipients can opt in, opt-out is immediate, broadcasts are private and idempotent", async () => {
      const broadcast = { requestId: randomUUID(), text: "Studio update", recipientIds: ["u2", "u3"] };
      assert.equal((await request("/api/business/broadcasts", "POST", owner, broadcast)).status, 403);
      assert.equal((await request("/api/business/people/u1/consent", "PUT", customer, { enabled: true })).status, 200);
      assert.equal((await request("/api/business/people/u1/consent", "PUT", second, { enabled: true })).status, 200);
      const sent = await request("/api/business/broadcasts", "POST", owner, broadcast);
      assert.equal(sent.status, 201);
      assert.equal(sent.data.broadcast.receipts.length, 2);
      assert.equal((await request("/api/business/broadcasts", "POST", owner, broadcast)).data.replay, true);
      assert.equal((await request("/api/chats/chat2/messages", "GET", customer)).data.messages.filter(message => message.text === "Studio update").length, 1);
      assert.equal((await request("/api/business/broadcasts", "GET", customer)).data.broadcasts.length, 0);
      assert.equal((await request("/api/business/lists", "POST", owner, { name: "Design circle", recipientIds: ["u2", "u3"] })).status, 201);
      await request("/api/business/people/u1/consent", "PUT", second, { enabled: false });
      assert.equal((await request("/api/business/broadcasts", "POST", owner, { ...broadcast, requestId: randomUUID() })).status, 403);
      const history = (await request("/api/business/broadcasts", "GET", owner)).data.broadcasts[0];
      assert.equal(history.receipts[0].seen, false);
      await request("/api/chats/chat2/messages?markRead=1", "GET", customer);
      assert.equal((await request("/api/business/broadcasts", "GET", owner)).data.broadcasts[0].receipts.find(item => item.userId === "u2").seen, true);
    });
    await t.test("broadcast media is copied, limits are persistent and lists can be removed", async () => {
      const upload = await fetch(`${origin}/api/chats/chat2/attachments`, { method: "POST", headers: { Cookie: owner, "X-File-Name": "offer.txt" }, body: "Our seasonal offer" });
      const source = (await upload.json()).message;
      const sent = await request("/api/business/broadcasts", "POST", owner, { requestId: randomUUID(), text: "Offer attached", recipientIds: ["u2"], sourceChatId: "chat2", attachmentId: source.id });
      assert.equal(sent.status, 201);
      const copy = sent.data.broadcast.receipts[0].messageId;
      assert.equal(await (await fetch(`${origin}/api/chats/chat2/attachments/${copy}`, { headers: { Cookie: customer } })).text(), "Our seasonal offer");
      assert.equal((await request("/api/business/broadcasts", "POST", owner, { requestId: randomUUID(), text: "Third update", recipientIds: ["u2"] })).status, 201);
      assert.equal((await request("/api/business/broadcasts", "POST", owner, { requestId: randomUUID(), text: "Over limit", recipientIds: ["u2"] })).status, 429);
      const state = (await request("/api/business", "GET", owner)).data;
      assert.equal(state.lists.length, 1);
      assert.equal((await request(`/api/business/lists/${state.lists[0].id}`, "PATCH", owner, { name: "Updated circle", recipientIds: ["u2"] })).data.list.name, "Updated circle");
      assert.equal((await request(`/api/business/lists/${state.lists[0].id}`, "DELETE", owner)).status, 200);
    });
    await t.test("reports enforce selected evidence, private history and administrator review", async () => {
      const report = { targetId: "u2", chatId: "chat2", reason: "spam", details: "Unwanted contact", messageIds: [original], block: true };
      assert.equal((await request("/api/reports", "POST", owner, { ...report, messageIds: ["not-real"] })).status, 400);
      const submitted = await request("/api/reports", "POST", owner, report);
      assert.equal(submitted.status, 201);
      assert.equal(submitted.data.report.status, "pending");
      assert.equal((await request("/api/reports", "GET", customer)).data.reports.length, 0);
      assert.equal((await request("/api/admin/reports", "GET", owner)).status, 403);
      const queue = (await request("/api/admin/reports", "GET", admin)).data.reports;
      assert.equal(queue[0].evidence[0].text, "Tell me more");
      assert.equal((await request(`/api/admin/reports/${queue[0].id}`, "PATCH", admin, { status: "reviewed" })).status, 200);
      const own = (await request("/api/reports", "GET", owner)).data.reports[0];
      assert.equal(own.status, "reviewed"); assert.equal(own.evidence, undefined);
      assert.equal((await request("/api/chats/chat2/messages", "POST", customer, { text: "Blocked" })).status, 403);
      assert.equal((await request("/api/business/people/u1", "GET", customer)).status, 403);
      assert.equal((await request("/api/chats/chat2/messages", "GET", owner)).data.messages.some(message => message.id === original), true);
    });
    await t.test("disabling a business stops tools without losing saved listings", async () => {
      assert.equal((await request("/api/business", "PUT", owner, { ...profile, enabled: false })).status, 200);
      assert.equal((await request("/api/business/people/u1", "GET", second)).status, 409);
      assert.equal((await request("/api/business/quick-replies", "POST", owner, { shortcut: "off", text: "Off" })).status, 409);
      assert.equal((await request("/api/business", "GET", owner)).data.products.length, 1);
      await request("/api/business", "PUT", owner, profile);
      assert.equal((await request(`/api/business/products/${product.id}`, "DELETE", owner)).status, 200);
      assert.equal((await request(`/api/business/quick-replies/${quickReply.id}`, "DELETE", owner)).status, 200);
    });
    await t.test("the exact 50-recipient limit is accepted and 51 is rejected before delivery", async () => {
      await request("/api/business", "PUT", second, profile);
      const file = path.join(directory, "store.json");
      const state = JSON.parse(await fs.readFile(file, "utf8"));
      const recipients = [];
      for (let i = 0; i < 51; i++) {
        const id = `recipient-${i}`; recipients.push(id);
        state.users.push({ id, name: `Recipient ${i}`, bloomId: `2000000${String(i).padStart(4, "0")}` });
        state.connections.push({ id: `conn-${i}`, fromUserId: "u3", toUserId: id, status: "accepted" });
        state.businessConsents.push({ businessId: "u3", customerId: id, enabled: true });
        state.conversations.push({ id: `broadcast-chat-${i}`, participantIds: ["u3", id], messages: [], readUpTo: {}, createdAt: Date.now() });
      }
      await fs.writeFile(file, JSON.stringify(state));
      const oversized = await request("/api/business/broadcasts", "POST", second, { requestId: randomUUID(), text: "Not sent", recipientIds: recipients });
      assert.equal(oversized.status, 400);
      const sent = await request("/api/business/broadcasts", "POST", second, { requestId: randomUUID(), text: "For our circle", recipientIds: recipients.slice(0, 50) });
      assert.equal(sent.status, 201);
      assert.equal(sent.data.broadcast.receipts.length, 50);
      const persisted = JSON.parse(await fs.readFile(file, "utf8"));
      assert.equal(persisted.conversations.find(chat => chat.id === "broadcast-chat-50").messages.length, 0);
      assert.equal(persisted.conversations.filter(chat => chat.id.startsWith("broadcast-chat-") && chat.messages.length === 1).length, 50);
    });
  } finally {
    const stopped = once(child, "exit"); child.kill(); await stopped;
    await fs.rm(directory, { recursive: true, force: true });
  }
});
