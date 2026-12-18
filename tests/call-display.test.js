const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const source = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");

function node() {
  const classes = new Set();
  return {
    classList: {
      add: value => classes.add(value),
      remove: value => classes.delete(value),
      contains: value => classes.has(value),
      toggle(value, on) { if (on) classes.add(value); else classes.delete(value); }
    },
    setAttribute() {},
    play: async () => {}
  };
}

test("incoming and outgoing video calls keep the caller visible before remote media arrives", () => {
  const nodes = new Map();
  const context = vm.createContext({
    document: { querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, node()); return nodes.get(selector); } },
    cancelRecording() {}, setCallMinimized() {}, renderCallPeerPresence() {},
    avatarContents: () => "A", updateCallStatus() {}, hasVideo: state => state.type === "video",
    callTitle: node(), callAvatar: node(), callKind: node(), callTimer: node(),
    remoteVideo: node(), localVideo: node(), callOverlay: node()
  });
  vm.runInContext(source.slice(source.indexOf("function showCallOverlay("), source.indexOf("\nconst SPEECH_LANGUAGES")), context);
  for (const incoming of [false, true]) {
    context.showCallOverlay({ type: "video", peer: { name: "Alex", color: "green" } }, { incoming });
    assert.equal(context.remoteVideo.classList.contains("hidden"), true);
    assert.equal(context.remoteVideo.classList.contains("visible"), false);
    assert.equal(context.callTitle.textContent, "Alex");
    assert.equal(nodes.get("#incoming-actions").classList.contains("hidden"), !incoming);
    assert.equal(nodes.get("#call-controls").classList.contains("hidden"), incoming);
  }
});

test("receiving audio first cannot cover the caller with an empty video element", async () => {
  let attached = 0;
  let connected = 0;
  const remoteVideo = node();
  remoteVideo.classList.add("hidden");
  const context = vm.createContext({
    RTCPeerConnection: class {}, callIceServers: [],
    attachRemoteTrack() { attached++; },
    hasVideo: state => state.type === "video",
    markCallConnected() { connected++; },
    remoteVideo, console
  });
  vm.runInContext(source.slice(source.indexOf("async function setupPeerConnection("), source.indexOf("\nasync function acceptRemoteCandidates(")), context);
  const connection = await context.setupPeerConnection({ type: "video" });
  connection.ontrack({ track: { kind: "audio" } });
  assert.equal(remoteVideo.classList.contains("hidden"), true);
  assert.equal(remoteVideo.classList.contains("visible"), false);
  connection.ontrack({ track: { kind: "video" } });
  assert.equal(remoteVideo.classList.contains("hidden"), false);
  assert.equal(remoteVideo.classList.contains("visible"), true);
  assert.equal(attached, 2);
  assert.equal(connected, 2);
});
