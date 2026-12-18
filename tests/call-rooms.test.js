const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createCallRooms } = require("../call-rooms");

async function fixture(t, options = {}) {
  const handle = createCallRooms({
    ...options,
    sendJson(response, status, value) {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    },
    async readJson(request) {
      let body = "";
      for await (const chunk of request) body += chunk;
      return JSON.parse(body || "{}");
    }
  });
  const server = http.createServer(async (request, response) => {
    const user = request.headers["x-user"] ? { id: request.headers["x-user"], name: request.headers["x-user"] } : null;
    if (!await handle(request, response, new URL(request.url, "http://localhost"), user)) {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { handle.close(); server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const api = async (path, user, method = "GET", body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method,
      headers: { ...(user ? { "x-user": user } : {}), "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  api.handle = handle;
  return api;
}

test("room authentication, validation and unhandled paths", async t => {
  const api = await fixture(t);
  assert.equal((await api("/api/rooms", null, "POST", { type: "audio" })).status, 401);
  assert.equal((await api("/api/rooms/missing/poll", null)).status, 401);
  assert.equal((await api("/api/rooms", "a", "POST", { type: "other" })).status, 400);
  assert.equal((await api("/api/unrelated", "a")).status, 404);
  assert.equal((await api("/api/rooms/missing", "a")).status, 404);
});

test("joining is idempotent, capacity is four, and ownership controls removal", async t => {
  const api = await fixture(t);
  const created = await api("/api/rooms", "owner", "POST", { type: "video" });
  assert.equal(created.status, 201);
  const { id, link } = created.body.room;
  assert.match(id, /^[\w-]{32}$/);
  assert.equal(link, `/app?room=${id}`);
  const base = `/api/rooms/${id}`;
  const first = await api(`${base}/join`, "owner", "POST", {});
  assert.equal(first.status, 200);
  assert.equal((await api(`${base}/join`, "owner", "POST", {})).body.selfId, first.body.selfId);
  const second = await api(`${base}/join`, "b", "POST", {});
  await api(`${base}/join`, "c", "POST", {});
  await api(`${base}/join`, "d", "POST", {});
  assert.equal((await api(`${base}/join`, "e", "POST", {})).status, 409);
  assert.equal((await api(`${base}/participants/${second.body.selfId}`, "c", "DELETE")).status, 403);
  assert.equal((await api(base, "b", "DELETE")).status, 403);
  assert.equal((await api(`${base}/participants/${second.body.selfId}`, "owner", "DELETE")).status, 200);
  assert.equal((await api(`${base}/poll`, "b")).status, 403);
  assert.equal((await api(`${base}/join`, "b", "POST", {})).status, 403);
  assert.equal((await api(`${base}/join`, "e", "POST", {})).status, 200);
  assert.equal((await api(base, "owner", "DELETE")).status, 200);
  assert.equal((await api(base, "owner")).status, 404);
});

test("signaling is member-only, pairwise, bounded and isolated across membership lifetimes", async t => {
  const api = await fixture(t);
  const { room } = (await api("/api/rooms", "a", "POST", { type: "audio" })).body;
  const base = `/api/rooms/${room.id}`;
  const a = (await api(`${base}/join`, "a", "POST", {})).body.selfId;
  const b = (await api(`${base}/join`, "b", "POST", {})).body.selfId;
  const c = (await api(`${base}/join`, "c", "POST", {})).body.selfId;
  const signal = { to: b, kind: "offer", data: { type: "offer", sdp: "test" } };
  assert.equal((await api(`${base}/signals`, "outsider", "POST", signal)).status, 403);
  assert.equal((await api(`${base}/signals`, "a", "POST", { ...signal, to: a })).status, 400);
  assert.equal((await api(`${base}/signals`, "a", "POST", { ...signal, to: "unknown" })).status, 404);
  assert.equal((await api(`${base}/signals`, "a", "POST", { ...signal, kind: "bad" })).status, 400);
  assert.equal((await api(`${base}/signals`, "a", "POST", signal)).status, 201);
  assert.equal((await api(`${base}/poll`, "c")).body.signals.length, 0);
  const poll = (await api(`${base}/poll`, "b")).body;
  assert.equal(poll.signals[0].from, a);
  assert.equal(poll.signals[0].to, b);
  assert.equal((await api(`${base}/poll?after=${poll.cursor}`, "b")).body.signals.length, 0);
  assert.equal((await api(`${base}/poll?after=NaN`, "b")).status, 400);
  assert.equal((await api(`${base}/poll?after=999999`, "b")).status, 400);
  await api(`${base}/leave`, "b", "POST", {});
  const rejoined = (await api(`${base}/join`, "b", "POST", {})).body;
  assert.notEqual(rejoined.selfId, b);
  assert.equal((await api(`${base}/poll`, "b")).body.signals.length, 0);
  assert.equal((await api(`${base}/signals`, "a", "POST", signal)).status, 404);
  for (let i = 0; i < 120; i++) {
    const result = await api(`${base}/signals`, "c", "POST", { ...signal, to: rejoined.selfId });
    assert.equal(result.status, 201);
  }
  assert.equal((await api(`${base}/signals`, "c", "POST", { ...signal, to: rejoined.selfId })).status, 429);
  assert.ok(c);
});

test("expiry reclaims stale memberships and rooms", async t => {
  const api = await fixture(t);
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });
  const { room } = (await api("/api/rooms", "a", "POST", { type: "audio" })).body;
  const base = `/api/rooms/${room.id}`;
  await api(`${base}/join`, "a", "POST", {});
  now += 61_000;
  assert.equal((await api(`${base}/poll`, "a")).status, 403);
  assert.equal((await api(`${base}/join`, "a", "POST", {})).status, 200);
  now += 4 * 60 * 60 * 1000 + 1;
  assert.equal((await api(base, "a")).status, 404);
});

function browserFixture() {
  const document = { activeElement: null, addEventListener() {}, removeEventListener() {} };
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.attributes = {}; this.hidden = false; this.listeners = {}; }
    append(...children) { for (const child of children) { this.children.push(child); child.parent = this; } }
    replaceChildren() { this.children.forEach(child => { child.parent = null; }); this.children = []; }
    remove() {
      if (this.parent) this.parent.children = this.parent.children.filter(child => child !== this);
      this.parent = null;
    }
    focus() { document.activeElement = this; }
    setAttribute(key, value) { this.attributes[key] = value; }
    getAttribute(key) { return this.attributes[key] ?? null; }
    addEventListener(type, handler) { this.listeners[type] = handler; }
    click() { return this.listeners.click?.(); }
    play() { return Promise.resolve(); }
    pause() {}
    select() {}
    get isConnected() { return this === document.body || Boolean(this.parent?.isConnected); }
    set innerHTML(value) {
      this.selectors = {};
      const dialog = new Element("section");
      this.selectors[".br-dialog"] = dialog;
      this.append(dialog);
      for (const selector of [".br-header", "#br-status", ".br-error", ".br-grid", ".br-controls", ".br-link", "#br-link-input", ".br-lobby"]) {
        const element = new Element(selector === "#br-link-input" ? "input" : "div");
        this.selectors[selector] = element;
        dialog.append(element);
      }
      for (const selector of [".br-error", ".br-controls", ".br-link"]) this.selectors[selector].hidden = true;
      this.markup = value;
    }
    querySelector(selector) { return this.selectors[selector]; }
  }
  document.createElement = tag => new Element(tag);
  document.body = new Element("body");
  const listeners = new Map(), events = [], requests = [], timers = new Map();
  let timerId = 0, mediaRequests = 0, rejectPoll = false;
  let remoteParticipants = [], signals = [];
  const peerConnections = [];
  const tracks = ["audio", "video"].map(kind => ({ kind, enabled: true, stopped: false, stop() { this.stopped = true; } }));
  const stream = { getTracks: () => tracks, getAudioTracks: () => tracks.slice(0, 1), getVideoTracks: () => tracks.slice(1) };
  const roomId = "r".repeat(32), selfId = "s".repeat(32);
  const room = { id: roomId, type: "video", participantCount: 1 };
  class PeerConnection {
    constructor(config) { this.config = config; this.tracks = []; this.candidates = []; peerConnections.push(this); }
    addTrack(track) { this.tracks.push(track); }
    async createOffer() { return { type: "offer", sdp: "local-offer" }; }
    async createAnswer() { return { type: "answer", sdp: "local-answer" }; }
    async setLocalDescription(description) { this.localDescription = { ...description, toJSON: () => description }; }
    async setRemoteDescription(description) { this.remoteDescription = description; }
    async addIceCandidate(candidate) { this.candidates.push(candidate); }
    close() { this.closed = true; }
  }
  const window = {
    location: { origin: "https://bloom.example" }, RTCPeerConnection: PeerConnection,
    addEventListener(type, callback) { listeners.set(type, callback); },
    removeEventListener(type) { listeners.delete(type); },
    dispatchEvent(event) { events.push(event); listeners.get(event.type)?.(event); return !event.defaultPrevented; }
  };
  const context = {
    window, document, URL, AbortController, console,
    RTCPeerConnection: window.RTCPeerConnection,
    CustomEvent: class {
      constructor(type, options = {}) { this.type = type; Object.assign(this, options); }
      preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
    },
    navigator: { mediaDevices: { async getUserMedia() { mediaRequests++; return stream; } },
      clipboard: { async writeText() {} } },
    setTimeout(callback) { timers.set(++timerId, callback); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    async fetch(url, options = {}) {
      requests.push({ url, options });
      let data = { room }, status = 200;
      if (url.endsWith("/join") || url.includes("/poll")) {
        data = { room, selfId, participants: [{ id: selfId, name: "Me" }, ...remoteParticipants],
          signals: url.includes("/poll") ? signals.splice(0) : [], cursor: 0 };
      }
      if (url.includes("/poll") && rejectPoll) { status = 403; data = { error: "Removed from room" }; }
      return { ok: status < 400, status, async json() { return data; } };
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "public", "call-rooms.js"), "utf8"), context);
  const flush = async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); };
  return {
    window, document, events, requests, timers, tracks, flush, roomId, peerConnections,
    get mediaRequests() { return mediaRequests; },
    rejectPoll() { rejectPoll = true; },
    participants(value) { remoteParticipants = value; },
    signals(value) { signals = value; },
    button(text) {
      function find(element) {
        if (element.tag === "button" && element.textContent === text) return element;
        for (const child of element.children) { const result = find(child); if (result) return result; }
      }
      return find(document.body);
    }
  };
}

test("browser lobby never acquires media; explicit join and leave manage tracks and controls", async () => {
  const browser = browserFixture();
  await browser.window.BloomRooms.open({ type: "video", inviteId: browser.roomId });
  assert.equal(browser.mediaRequests, 0);
  assert.equal(browser.window.BloomRooms.active, true);
  browser.button("Join room").click();
  await browser.flush();
  assert.equal(browser.mediaRequests, 1);
  browser.button("Mute microphone").click();
  assert.equal(browser.tracks[0].enabled, false);
  browser.button("Turn camera off").click();
  assert.equal(browser.tracks[1].enabled, false);
  browser.window.BloomRooms.leave();
  await browser.flush();
  assert.equal(browser.window.BloomRooms.active, false);
  assert.ok(browser.tracks.every(track => track.stopped));
  assert.ok(browser.requests.some(request => request.url.endsWith("/leave") && request.options.keepalive));
  assert.equal(browser.document.body.children.length, 0);
  assert.equal(browser.timers.size, 0);
  assert.equal(browser.events.at(-1).detail.active, false);
});

test("browser parent vetoes calls and can close while an asynchronous conflict check is pending", async () => {
  const browser = browserFixture();
  browser.window.BloomRooms.beforeOpen = () => false;
  await assert.rejects(browser.window.BloomRooms.open(), /current call/);
  assert.equal(browser.window.BloomRooms.active, false);
  assert.equal(browser.mediaRequests, 0);
  let release;
  browser.window.BloomRooms.beforeOpen = () => new Promise(resolve => { release = resolve; });
  const opening = browser.window.BloomRooms.open();
  await browser.window.BloomRooms.open();
  browser.window.BloomRooms.leave();
  release(true);
  await opening;
  assert.equal(browser.window.BloomRooms.active, false);
  assert.equal(browser.document.body.children.length, 0);
});

test("browser ends and releases media when membership is removed", async () => {
  const browser = browserFixture();
  await browser.window.BloomRooms.open({ type: "video", inviteId: browser.roomId });
  browser.button("Join room").click();
  await browser.flush();
  browser.rejectPoll();
  const timer = [...browser.timers.entries()][0];
  browser.timers.delete(timer[0]);
  timer[1]();
  await browser.flush();
  assert.equal(browser.window.BloomRooms.active, false);
  assert.ok(browser.tracks.every(track => track.stopped));
  const overlay = browser.document.body.children[0];
  assert.match(overlay.querySelector("#br-status").textContent, /Removed from room/);
  browser.button("Close").click();
});

test("browser builds pairwise peers, stable offer ordering and queued ICE, and closes all peers", async () => {
  const browser = browserFixture();
  const low = "a".repeat(32), high = "z".repeat(32);
  browser.participants([{ id: low, name: "Alice" }, { id: high, name: "Zoe" }]);
  const iceServers = [{ urls: "turn:relay.example", username: "test", credential: "test" }];
  await browser.window.BloomRooms.open({ type: "video", inviteId: browser.roomId, iceServers });
  browser.button("Join room").click();
  await browser.flush();
  assert.equal(browser.peerConnections.length, 2);
  assert.ok(browser.peerConnections.every(peer => peer.tracks.length === 2));
  assert.equal(browser.peerConnections[0].config.iceServers, iceServers);
  const outbound = () => browser.requests.filter(request => request.url.endsWith("/signals"))
    .map(request => JSON.parse(request.options.body));
  assert.equal(outbound().filter(signal => signal.kind === "offer").length, 1);
  assert.equal(outbound().find(signal => signal.kind === "offer").to, high);
  browser.signals([
    { from: low, kind: "candidate", data: { candidate: "candidate:test" } },
    { from: low, kind: "offer", data: { type: "offer", sdp: "remote-offer" } },
    { from: high, kind: "answer", data: { type: "answer", sdp: "remote-answer" } }
  ]);
  // The poll timer is registered after the two initial connection timeout timers.
  const timer = [...browser.timers.entries()].at(-1);
  browser.timers.delete(timer[0]);
  timer[1]();
  await browser.flush();
  assert.equal(browser.peerConnections[0].candidates[0].candidate, "candidate:test");
  assert.equal(browser.peerConnections[1].remoteDescription.type, "answer");
  assert.equal(outbound().find(signal => signal.kind === "answer").to, low);
  browser.window.BloomRooms.leave();
  await browser.flush();
  assert.ok(browser.peerConnections.every(peer => peer.closed));
  assert.equal(browser.timers.size, 0);
});

test("regular call conflicts block joins and room membership is exposed to the parent", async t => {
  const inCall = new Set(["busy"]);
  const checked = [];
  const api = await fixture(t, { isInCall: async id => { checked.push(id); return inCall.has(id); } });
  const { room } = (await api("/api/rooms", "busy", "POST", { type: "audio" })).body;
  const base = `/api/rooms/${room.id}`;
  const blocked = await api(`${base}/join`, "busy", "POST", {});
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error, /current call/);
  assert.equal(api.handle.isUserInRoom("busy"), false);
  assert.equal((await api(base, "busy")).body.room.participantCount, 0);
  inCall.delete("busy");
  assert.equal((await api(`${base}/join`, "busy", "POST", {})).status, 200);
  assert.equal(api.handle.isUserInRoom("busy"), true);
  assert.equal(api.handle.isUserInRoom("other"), false);
  assert.deepEqual(checked, ["busy", "busy", "busy"]);
  await api(`${base}/leave`, "busy", "POST", {});
  assert.equal(api.handle.isUserInRoom("busy"), false);
});

test("isUserInRoom expires stale memberships before answering", async t => {
  const api = await fixture(t);
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  t.after(() => { Date.now = realNow; });
  const { room } = (await api("/api/rooms", "a", "POST", { type: "video" })).body;
  await api(`/api/rooms/${room.id}/join`, "a", "POST", {});
  assert.equal(api.handle.isUserInRoom("a"), true);
  now += 61_000;
  assert.equal(api.handle.isUserInRoom("a"), false);
});

test("a room ended while the call check is pending is not joined", async t => {
  let release;
  const api = await fixture(t, { isInCall: () => new Promise(resolve => { release = resolve; }) });
  const { room } = (await api("/api/rooms", "owner", "POST", { type: "audio" })).body;
  const joining = api(`/api/rooms/${room.id}/join`, "owner", "POST", {});
  while (!release) await new Promise(resolve => setImmediate(resolve));
  assert.equal((await api(`/api/rooms/${room.id}`, "owner", "DELETE")).status, 200);
  release(false);
  assert.equal((await joining).status, 404);
  assert.equal(api.handle.isUserInRoom("owner"), false);
});

test("a regular call started during the async call-check gap blocks room insertion", async t => {
  let inCall = false;
  let first = true;
  const api = await fixture(t, {
    isInCall: () => {
      if (!first) return inCall;
      first = false;
      return new Promise(resolve => setImmediate(() => { inCall = true; resolve(false); }));
    }
  });
  const { room } = (await api("/api/rooms", "a", "POST", { type: "audio" })).body;
  const result = await api(`/api/rooms/${room.id}/join`, "a", "POST", {});
  assert.equal(result.status, 409);
  assert.equal(api.handle.isUserInRoom("a"), false);
});

test("synchronous call checks join without yielding and overlapping joins stay consistent", async t => {
  const inCall = new Set();
  const calls = [];
  const api = await fixture(t, { isInCall: id => { calls.push(id); return inCall.has(id); } });
  const { room } = (await api("/api/rooms", "a", "POST", { type: "audio" })).body;
  const base = `/api/rooms/${room.id}`;
  const [a, b] = await Promise.all([api(`${base}/join`, "a", "POST", {}), api(`${base}/join`, "b", "POST", {})]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.deepEqual(calls.sort(), ["a", "a", "b", "b"]);
  inCall.add("c");
  assert.equal((await api(`${base}/join`, "c", "POST", {})).status, 409);
  assert.equal(api.handle.isUserInRoom("c"), false);
});
