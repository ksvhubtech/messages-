const { randomBytes, randomUUID, createHash, timingSafeEqual } = require("node:crypto");

function createDeviceSessions({ loadStore, updateStore, readJson, sendJson, cookieValue, setSessionCookie, ownProfile, lastActive, removePresence }) {
  const pending = new Map();
  const rates = new Map();
  const idFor = token => createHash("sha256").update(token).digest("hex").slice(0, 32);
  const deviceName = request => String(request.headers["user-agent"] || "Unknown browser").slice(0, 180);
  function prune() {
    for (const [id, entry] of pending) if (entry.expiresAt <= Date.now()) pending.delete(id);
    for (const [id, entry] of rates) if (entry.expiresAt <= Date.now()) rates.delete(id);
  }
  async function publicRoutes(request, response, url) {
    if (!["/api/devices/link", "/api/devices/link/poll"].includes(url.pathname)) return false;
    if (request.method !== "POST") { sendJson(response, 405, { error: "Use POST for device linking." }); return true; }
    prune();
    if (url.pathname === "/api/devices/link") {
      const address = request.socket.remoteAddress;
      const entry = rates.get(address) || { count: 0, expiresAt: Date.now() + 600000 };
      entry.count++;
      rates.set(address, entry);
      if (entry.count > 20 || pending.size >= 1000) { sendJson(response, 429, { error: "Too many linking requests. Try again later." }); return true; }
      const id = randomBytes(24).toString("hex");
      const secret = randomBytes(32).toString("hex");
      const code = String(require("node:crypto").randomInt(100000, 1000000));
      const expiresAt = Date.now() + 300000;
      pending.set(id, { secret, code, expiresAt, deviceName: deviceName(request) });
      sendJson(response, 201, { id, secret, code, expiresAt }); return true;
    }
    const body = await readJson(request);
    const entry = pending.get(body.id);
    if (!entry || typeof body.secret !== "string" || !/^[a-f0-9]{64}$/.test(body.secret) ||
      !timingSafeEqual(Buffer.from(body.secret), Buffer.from(entry.secret))) {
      sendJson(response, 404, { error: "Link request expired or is invalid." }); return true;
    }
    if (!entry.userId) { sendJson(response, 200, { status: "pending" }); return true; }
    // Consume before awaiting so parallel polls cannot create multiple sessions.
    pending.delete(body.id);
    const token = randomUUID();
    const result = await updateStore(store => {
      const approver = store.sessions[entry.approverToken];
      const account = store.users.find(user => user.id === entry.userId && !user.suspended);
      if (!account || !approver || approver.userId !== account.id || approver.expiresAt <= Date.now()) return null;
      store.sessions[token] = { userId: account.id, createdAt: Date.now(), expiresAt: Date.now() + 30 * 86400000, deviceName: entry.deviceName };
      return ownProfile(account);
    });
    if (!result) { sendJson(response, 403, { error: "The approving session is no longer valid. Start again." }); return true; }
    setSessionCookie(response, token);
    sendJson(response, 200, { status: "approved", user: result }); return true;
  }
  async function authenticated(request, response, url, user) {
    prune();
    if (url.pathname === "/api/devices" && request.method === "GET") {
      const store = await loadStore();
      const currentToken = cookieValue(request, "bloom_session");
      sendJson(response, 200, { devices: Object.entries(store.sessions).filter(([, session]) => session.userId === user.id && session.expiresAt > Date.now())
        .map(([token, session]) => ({ id: idFor(token), current: token === currentToken, name: session.deviceName || "Previously signed-in browser",
          createdAt: session.createdAt || null, expiresAt: session.expiresAt, lastActiveAt: lastActive(user.id, token) || session.createdAt || null })) });
      return true;
    }
    if (/^\/api\/devices\/[a-f0-9]{32}$/.test(url.pathname) && request.method === "DELETE") {
      const id = url.pathname.split("/").at(-1);
      const current = cookieValue(request, "bloom_session");
      const found = await updateStore(store => {
        const entry = Object.entries(store.sessions).find(([token, session]) => idFor(token) === id && session.userId === user.id);
        if (!entry) return false;
        if (entry[0] === current) throw Object.assign(new Error("Use Sign out to end this session."), { status: 400 });
        delete store.sessions[entry[0]];
        return entry[0];
      });
      if (found) removePresence(user.id, found);
      sendJson(response, found ? 200 : 404, found ? { ok: true } : { error: "Device session not found." }); return true;
    }
    if (url.pathname === "/api/devices/link/info" && request.method === "POST") {
      const body = await readJson(request);
      const entry = pending.get(body.id);
      if (!entry || entry.userId) sendJson(response, 404, { error: "Link request expired or already used." });
      else sendJson(response, 200, { code: entry.code, deviceName: entry.deviceName, expiresAt: entry.expiresAt });
      return true;
    }
    if (url.pathname === "/api/devices/link/approve" && request.method === "POST") {
      const body = await readJson(request);
      const entry = pending.get(body.id);
      if (!entry || entry.userId) sendJson(response, 404, { error: "Link request expired or already used." });
      else if (body.code !== entry.code) sendJson(response, 400, { error: "The confirmation code does not match." });
      else {
        entry.userId = user.id;
        entry.approverToken = cookieValue(request, "bloom_session");
        sendJson(response, 200, { ok: true });
      }
      return true;
    }
    return false;
  }
  return { publicRoutes, authenticated };
}
module.exports = { createDeviceSessions };
