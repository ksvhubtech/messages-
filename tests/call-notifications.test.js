const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "public", "app.js"), "utf8");
function section(start, end) {
  return source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
}

function fixture() {
  const oscillators = [];
  const intervals = new Map();
  let nextTimer = 0;
  const context = vm.createContext({
    console, oscillators, intervals,
    setInterval(callback) { intervals.set(++nextTimer, callback); return nextTimer; },
    clearInterval(id) { intervals.delete(id); },
    window: {
      AudioContext: class {
        state = "running";
        currentTime = 0;
        destination = {};
        createOscillator() {
          const oscillator = {
            frequency: {}, starts: [], stops: [], disconnected: false,
            connect(destination) { return destination; }, disconnect() { this.disconnected = true; },
            start(time) { this.starts.push(time); }, stop(time) { this.stops.push(time); }
          };
          oscillators.push(oscillator);
          return oscillator;
        }
        createGain() {
          return {
            gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
            connect() {}, disconnect() {}
          };
        }
      }
    }
  });
  vm.runInContext(`
    let callState = { id: "call", direction: "incoming", phase: "ringing" };
    let ringTimer = null;
    let audioContext = null;
    const notificationTones = new Set();
    ${section("function playTone(", "function unreadNotificationCount(")}
  `, context);
  return context;
}

test("answering cancels playing and scheduled tones and stale ring callbacks", () => {
  const context = fixture();
  vm.runInContext("startRinging()", context);
  assert.equal(context.oscillators.length, 3);
  const staleTick = [...context.intervals.values()][0];
  vm.runInContext('callState.phase = "connecting"; stopRinging(); stopRinging();', context);
  assert.equal(context.intervals.size, 0);
  for (const oscillator of context.oscillators) assert.equal(oscillator.stops.at(-1), undefined);
  staleTick();
  vm.runInContext("startRinging()", context);
  assert.equal(context.oscillators.length, 3);
  for (const oscillator of context.oscillators) oscillator.onended();
  assert.ok(context.oscillators.every(oscillator => oscillator.disconnected));
});

for (const live of [false, true]) {
  test(`answer silences ${live ? "live" : "regular"} ringing before the accept request completes`, async () => {
    const context = fixture();
    let resolveAccept;
    context.api = () => new Promise(resolve => { resolveAccept = resolve; });
    context.beginLocalCall = async () => {};
    context.document = { querySelector: () => ({ classList: { add() {}, remove() {} } }) };
    context.showLivePill = () => {};
    context.updateCallStatus = () => {};
    vm.runInContext(section("async function answerCall()", "async function endCall("), context);
    vm.runInContext(`callState.live = ${live}; startRinging();`, context);
    const answer = vm.runInContext("answerCall()", context);
    assert.equal(context.intervals.size, 0);
    assert.ok(context.oscillators.every(oscillator => oscillator.stops.length === 2));
    resolveAccept({});
    await answer;
    assert.equal(vm.runInContext("callState.phase", context), "connecting");
  });
}

test("an incoming call answered elsewhere stops ringing without ending the peer call", async () => {
  const context = fixture();
  const endings = [];
  context.api = async () => ({ status: "accepted", signals: [] });
  context.endCall = async (notifyPeer, message) => endings.push({ notifyPeer, message });
  vm.runInContext(section("function startSignalPolling(", "async function beginLocalCall("), context);
  vm.runInContext("startRinging(); startSignalPolling(callState);", context);
  const poll = [...context.intervals.values()].at(-1);
  await poll();
  assert.equal(endings.length, 1);
  assert.equal(endings[0].notifyPeer, false);
  assert.match(endings[0].message, /another tab or device/);
  assert.ok(context.oscillators.every(oscillator => oscillator.stops.length === 2));
});

test("message alerts are silent during a group call and audible afterwards", () => {
  const context = fixture();
  const alerts = [];
  context.Notification = class {
    static permission = "granted";
    constructor(title, options) { alerts.push(options); }
  };
  context.window.Notification = context.Notification;
  context.window.BloomRooms = { active: true };
  context.document = { hasFocus: () => false, hidden: true };
  context.saveNotifications = () => {};
  context.updateNotificationBadges = () => {};
  vm.runInContext(`
    let notifications = [];
    const NOTIFICATION_LIMIT = 50;
    ${section("function pushNotification(", "function relativeTime(")}
    callState = null;
    pushNotification({ kind: "message", title: "Test", body: "Hello" });
  `, context);
  assert.equal(alerts[0].silent, true);
  assert.equal(context.oscillators.length, 0);
  context.window.BloomRooms.active = false;
  vm.runInContext('pushNotification({ kind: "message", title: "Test", body: "Hello" });', context);
  assert.equal(alerts[1].silent, false);
  assert.equal(context.oscillators.length, 2);
});
