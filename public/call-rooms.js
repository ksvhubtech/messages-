/* Integration: load deferred, then BloomRooms.open({ type: "video", inviteId, iceServers, canJoin }).
 * Check existing one-to-one call state in canJoin (or BloomRooms.beforeOpen) before opening/joining.
 * A cancelable bloom-room-before-open event provides an additional synchronous veto.
 * bloom-room-active.detail.active stays true from lobby open until all resources are released.
 */
(() => {
  "use strict";
  if (window.BloomRooms) return;
  let current = null;
  let endedSession = null;
  let beforeOpen = null;
  const validId = /^[A-Za-z0-9_-]{32}$/;
  const styles = `
    .br-overlay{position:fixed;inset:0;z-index:10000;background:rgba(13,20,37,.78);display:grid;place-items:center;padding:16px;box-sizing:border-box;font:15px/1.5 system-ui,sans-serif;color:#f5f7ff}
    .br-overlay *{box-sizing:border-box}.br-dialog{width:min(980px,100%);max-height:calc(100dvh - 32px);overflow:auto;background:#172238;border:1px solid #43526b;border-radius:22px;box-shadow:0 24px 80px #0008;padding:24px}
    .br-header{display:flex;align-items:center;justify-content:space-between;gap:16px}.br-header h2{margin:0;font-size:24px;color:inherit}.br-overlay p{margin:12px 0;color:inherit}
    .br-overlay button{font:inherit;border:1px solid #7d8ca7;border-radius:12px;padding:10px 16px;min-height:44px;background:#293b58;color:#fff;cursor:pointer}
    .br-overlay button:focus-visible,.br-overlay input:focus-visible,.br-dialog:focus-visible{outline:3px solid #8ccaff;outline-offset:3px}.br-overlay button:disabled{opacity:.55;cursor:not-allowed}
    .br-overlay .br-primary{background:#176e56;border-color:#79d3b3}.br-overlay .br-danger{background:#a92b43;border-color:#ff9daf}.br-overlay button[aria-pressed=true]{background:#70424b}
    .br-controls,.br-link{display:flex;flex-wrap:wrap;gap:10px;margin-top:18px;align-items:center}.br-link input{flex:1;min-width:120px;color:#fff;background:#101b2c;border:1px solid #6f809b;border-radius:10px;padding:10px;font:inherit}
    .br-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin-top:18px}.br-tile{position:relative;min-height:170px;aspect-ratio:16/10;background:#0d1626;border:1px solid #43526b;border-radius:14px;overflow:hidden;display:grid;place-items:center}
    .br-tile video{width:100%;height:100%;object-fit:cover;position:absolute;inset:0}.br-tile.br-self video{transform:scaleX(-1)}.br-tile.br-audio video{width:1px;height:1px;opacity:0}
    .br-avatar{font-size:42px;font-weight:650;color:#d4e4ff}.br-name{position:absolute;bottom:8px;left:8px;right:8px;background:#101a2ce6;padding:5px 9px;border-radius:8px;font-size:13px;overflow-wrap:anywhere}
    .br-error{color:#ffd2da!important;background:#632939;border-radius:10px;padding:10px}.br-overlay [hidden]{display:none!important}.br-overlay .br-hint{font-size:13px;color:#c0cde1}
    @media(max-width:600px){.br-overlay{padding:8px}.br-dialog{padding:16px;max-height:calc(100dvh - 16px)}.br-grid{gap:8px}.br-tile{aspect-ratio:3/4;min-height:130px}.br-controls button{flex:1}.br-header h2{font-size:20px}}
  `;

  function activeEvent() {
    window.dispatchEvent(new CustomEvent("bloom-room-active", { detail: { active: Boolean(current), roomId: current?.roomId || null } }));
  }
  function message(session, text, isError = false) {
    if (session.closed) return;
    session.error.hidden = !isError;
    session.error.textContent = isError ? text : "";
    if (!isError) session.status.textContent = text;
  }
  async function api(session, path, options = {}) {
    const response = await fetch(`/api/rooms${path}`, {
      credentials: "same-origin", signal: session.abort.signal, ...options,
      headers: { "Content-Type": "application/json", ...options.headers }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `Call room request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return data;
  }
  async function permitted(session) {
    const checks = [beforeOpen, session.canJoin].filter(check => typeof check === "function");
    for (const check of checks) if (await check() === false) throw new Error("End your current call before joining a room.");
  }
  function makeButton(text, handler, className = "") {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.className = className;
    button.addEventListener("click", handler);
    return button;
  }
  function makeTile(session, id, name, stream, self = false) {
    let tile = session.tiles.get(id);
    if (!tile) {
      const element = document.createElement("div");
      element.className = `br-tile${self ? " br-self" : ""}${session.type === "audio" ? " br-audio" : ""}`;
      const avatar = document.createElement("span");
      avatar.className = "br-avatar";
      avatar.setAttribute("aria-hidden", "true");
      avatar.textContent = name.slice(0, 1).toUpperCase();
      const video = document.createElement("video");
      video.autoplay = true;
      video.playsInline = true;
      video.muted = self;
      video.setAttribute("aria-label", self ? "Your local preview" : `${name}'s media`);
      const label = document.createElement("span");
      label.className = "br-name";
      label.textContent = `${name}${self ? " (you)" : ""}`;
      element.append(avatar, video, label);
      session.grid.append(element);
      tile = { element, video };
      session.tiles.set(id, tile);
    }
    if (stream && tile.video.srcObject !== stream) {
      tile.video.srcObject = stream;
      tile.video.play().catch(() => {
        message(session, "Your browser blocked remote playback. Select Enable sound to hear participants.", true);
        session.playback.hidden = false;
      });
    }
    return tile;
  }
  function removePeer(session, id) {
    const peer = session.peers.get(id);
    if (peer) {
      clearTimeout(peer.disconnectTimer);
      peer.pc.onicecandidate = peer.pc.ontrack = peer.pc.onconnectionstatechange = null;
      peer.pc.close();
      session.peers.delete(id);
    }
    const tile = session.tiles.get(id);
    if (tile) {
      tile.video.pause();
      tile.video.srcObject = null;
      tile.element.remove();
      session.tiles.delete(id);
    }
  }
  function notifyLeave(session) {
    if (!session.roomId || !session.joinAttempted) return Promise.resolve();
    return fetch(`/api/rooms/${session.roomId}/leave`, {
      method: "POST", credentials: "same-origin", keepalive: true,
      headers: { "Content-Type": "application/json" }, body: "{}"
    }).then(response => {
      if (!response.ok) throw new Error("The server could not confirm leaving. Membership will expire within 60 seconds.");
    });
  }
  function teardown(session, reason, dismiss = false) {
    if (session.closed) {
      if (dismiss) {
        document.removeEventListener("keydown", session.keydown);
        session.overlay?.remove();
        session.previousFocus?.focus();
        if (endedSession === session) endedSession = null;
      }
      return;
    }
    session.closed = true;
    clearTimeout(session.pollTimer);
    session.abort.abort();
    for (const id of [...session.peers.keys()]) removePeer(session, id);
    for (const track of session.stream?.getTracks() || []) {
      track.onended = null;
      track.stop();
    }
    for (const tile of session.tiles.values()) {
      tile.video.pause();
      tile.video.srcObject = null;
    }
    window.removeEventListener("offline", session.offline);
    window.removeEventListener("pagehide", session.pagehide);
    if (dismiss) document.removeEventListener("keydown", session.keydown);
    if (current === session) { current = null; activeEvent(); }
    if (!session.overlay) return;
    session.grid.replaceChildren();
    session.controls.hidden = true;
    session.join.hidden = true;
    session.status.textContent = reason || "You left the room.";
    notifyLeave(session).catch(error => {
      if (!dismiss && session.overlay.isConnected) {
        session.error.hidden = false;
        session.error.textContent = error.message;
      } else {
        window.dispatchEvent(new CustomEvent("bloom-room-error", { detail: { message: error.message } }));
      }
    });
    if (dismiss) {
      session.overlay.remove();
      session.previousFocus?.focus();
    } else {
      endedSession = session;
      session.close.focus();
    }
  }
  function sendSignal(session, to, kind, data) {
    session.signalChain = session.signalChain.then(() => {
      if (session.closed) return;
      return api(session, `/${session.roomId}/signals`, {
        method: "POST", body: JSON.stringify({ to, kind, data })
      });
    });
    session.signalChain.catch(error => {
      if (!session.closed) teardown(session, `Call signaling failed: ${error.message}`);
    });
    return session.signalChain;
  }
  function addPeer(session, participant) {
    const pc = new RTCPeerConnection({ iceServers: session.iceServers });
    const peer = { pc, pending: [], disconnectTimer: null, name: participant.name };
    peer.disconnectTimer = setTimeout(() => {
      if (!session.closed) teardown(session, `Could not establish a connection to ${participant.name}. Check your network or relay configuration.`);
    }, 30_000);
    session.peers.set(participant.id, peer);
    makeTile(session, participant.id, participant.name);
    for (const track of session.stream.getTracks()) pc.addTrack(track, session.stream);
    pc.onicecandidate = event => {
      if (event.candidate && !session.closed && session.peers.get(participant.id) === peer) {
        sendSignal(session, participant.id, "candidate", event.candidate.toJSON());
      }
    };
    pc.ontrack = event => {
      if (session.closed) return;
      const tile = session.tiles.get(participant.id);
      const stream = event.streams[0] || tile?.video.srcObject || new MediaStream();
      if (!stream.getTracks().includes(event.track)) stream.addTrack(event.track);
      makeTile(session, participant.id, participant.name, stream);
    };
    pc.onconnectionstatechange = () => {
      if (session.closed) return;
      if (pc.connectionState === "connected") {
        clearTimeout(peer.disconnectTimer);
        peer.disconnectTimer = null;
      } else if (pc.connectionState === "failed") {
        teardown(session, `Connection to ${participant.name} failed. Reopen the room to try again.`);
      } else if (pc.connectionState === "disconnected" && !peer.disconnectTimer) {
        peer.disconnectTimer = setTimeout(() => {
          if (!session.closed) teardown(session, `Connection to ${participant.name} was lost. Reopen the room to reconnect.`);
        }, 12_000);
      }
    };
    // Exactly one offerer per pair; new membership IDs avoid stale offers after rejoin.
    if (session.selfId < participant.id) {
      Promise.resolve().then(async () => {
        if (session.closed || session.peers.get(participant.id) !== peer) return;
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await sendSignal(session, participant.id, "offer", pc.localDescription.toJSON());
      }).catch(error => {
        if (!session.closed) teardown(session, `Unable to connect: ${error.message}`);
      });
    }
    return peer;
  }
  function reconcile(session, participants) {
    const ids = new Set(participants.map(participant => participant.id));
    if (!ids.has(session.selfId)) throw new Error("Your room membership has ended.");
    for (const id of [...session.peers.keys()]) if (!ids.has(id)) removePeer(session, id);
    for (const participant of participants) {
      if (participant.id !== session.selfId && !session.peers.has(participant.id)) addPeer(session, participant);
    }
    message(session, `${participants.length} of 4 participants · ${session.type === "video" ? "Video" : "Audio"} room`);
  }
  async function receiveSignal(session, signal) {
    const peer = session.peers.get(signal.from);
    if (!peer || session.closed) return;
    const { pc } = peer;
    if (signal.kind === "candidate") {
      if (pc.remoteDescription) await pc.addIceCandidate(signal.data);
      else peer.pending.push(signal.data);
      return;
    }
    if (signal.kind === "offer" && signal.from >= session.selfId) throw new Error("Unexpected room offer.");
    if (signal.kind === "answer" && signal.from <= session.selfId) throw new Error("Unexpected room answer.");
    await pc.setRemoteDescription(signal.data);
    for (const candidate of peer.pending.splice(0)) await pc.addIceCandidate(candidate);
    if (signal.kind === "offer") {
      await pc.setLocalDescription(await pc.createAnswer());
      await sendSignal(session, signal.from, "answer", pc.localDescription.toJSON());
    }
  }
  async function poll(session) {
    if (session.closed) return;
    try {
      const data = await api(session, `/${session.roomId}/poll?after=${session.cursor}`);
      if (session.closed) return;
      reconcile(session, data.participants);
      for (const signal of data.signals) {
        if (session.closed) return;
        await receiveSignal(session, signal);
      }
      session.cursor = data.cursor;
      session.failures = 0;
    } catch (error) {
      if (session.closed) return;
      session.failures++;
      if ([401, 403, 404].includes(error.status) || session.failures >= 3) {
        teardown(session, `Call ended: ${error.message}`);
        return;
      }
      message(session, `Connection interrupted. Retrying… ${error.message}`, true);
    }
    if (!session.closed) session.pollTimer = setTimeout(() => poll(session), 1200);
  }
  function showLink(session) {
    session.link.value = new URL(`/app?room=${session.roomId}`, window.location.origin).href;
    session.linkRow.hidden = false;
  }
  async function join(session) {
    if (session.busy || session.closed) return;
    session.busy = true;
    session.join.disabled = true;
    try {
      await permitted(session);
      if (session.closed) return;
      if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
        throw new Error("Calls require a supported browser and HTTPS (or localhost).");
      }
      // This is invoked only by the explicit Join button, never from open() or a link.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: session.type === "video" });
      if (session.closed) { stream.getTracks().forEach(track => track.stop()); return; }
      session.stream = stream;
      if (!session.roomId) {
        const data = await api(session, "", { method: "POST", body: JSON.stringify({ type: session.type }) });
        if (session.closed) return;
        session.roomId = data.room.id;
        showLink(session);
      }
      session.joinAttempted = true;
      // Let an in-flight join settle after close so a second leave cannot race ahead of it.
      const data = await api(session, `/${session.roomId}/join`, { method: "POST", body: "{}", signal: undefined });
      if (session.closed) { notifyLeave(session).catch(() => {}); return; }
      session.selfId = data.selfId;
      session.cursor = data.cursor;
      session.joined = true;
      session.join.hidden = true;
      session.controls.hidden = false;
      makeTile(session, session.selfId, "Local preview", stream, true);
      for (const track of stream.getTracks()) {
        track.onended = () => teardown(session, "Your microphone or camera became unavailable. Reopen the room to reconnect.");
      }
      reconcile(session, data.participants);
      activeEvent();
      session.mute.focus();
      poll(session);
    } catch (error) {
      if (session.closed) return;
      for (const track of session.stream?.getTracks() || []) { track.onended = null; track.stop(); }
      session.stream = null;
      if (session.joinAttempted) {
        teardown(session, `Unable to join: ${error.message}`);
      } else {
        message(session, `Unable to join: ${error.message}`, true);
      }
    } finally {
      session.busy = false;
      session.join.disabled = false;
    }
  }
  async function open(options = {}) {
    if (current) { current.dialog?.focus(); return; }
    if (options.inviteId && !validId.test(options.inviteId)) throw new Error("Invalid Bloom call room link.");
    if (options.type && !["audio", "video"].includes(options.type)) throw new Error("Choose audio or video.");
    if (!window.dispatchEvent(new CustomEvent("bloom-room-before-open", { cancelable: true }))) return;
    const session = {
      type: options.type || "audio", roomId: options.inviteId || null, canJoin: options.canJoin,
      iceServers: Array.isArray(options.iceServers) ? options.iceServers : [{ urls: "stun:stun.l.google.com:19302" }],
      abort: new AbortController(), peers: new Map(), tiles: new Map(), signalChain: Promise.resolve(),
      failures: 0, closed: false, previousFocus: document.activeElement
    };
    // Reserve synchronously so simultaneous open calls cannot create multiple lobbies.
    current = session;
    try {
      await permitted(session);
      if (session.closed) return;
      if (endedSession) teardown(endedSession, "", true);
      const overlay = document.createElement("div");
      overlay.className = "br-overlay";
      overlay.innerHTML = `<style>${styles}</style><section class="br-dialog" role="dialog" aria-modal="true" aria-labelledby="br-title" aria-describedby="br-status" tabindex="-1">
        <header class="br-header"><h2 id="br-title">Bloom call room</h2></header>
        <p id="br-status" role="status" aria-live="polite">A private link, up to 4 people. Join when you are ready.</p>
        <p class="br-error" role="alert" hidden></p>
        <p class="br-hint">Only share this link with people you trust. Your microphone and camera stay off until you select Join. Rooms are temporary and end after 4 hours.</p>
        <div class="br-link" hidden><label for="br-link-input">Invite link</label><input id="br-link-input" readonly aria-label="Room invitation link"></div>
        <div class="br-grid" aria-label="Room participants"></div><div class="br-lobby"></div><div class="br-controls" hidden></div>
      </section>`;
      session.overlay = overlay;
      session.dialog = overlay.querySelector(".br-dialog");
      session.status = overlay.querySelector("#br-status");
      session.error = overlay.querySelector(".br-error");
      session.grid = overlay.querySelector(".br-grid");
      session.controls = overlay.querySelector(".br-controls");
      session.linkRow = overlay.querySelector(".br-link");
      session.link = overlay.querySelector("#br-link-input");
      session.close = makeButton("Close", () => teardown(session, "", true));
      overlay.querySelector(".br-header").append(session.close);
      session.join = makeButton("Join room", () => join(session), "br-primary");
      overlay.querySelector(".br-lobby").append(session.join);
      const copy = makeButton("Copy link", async () => {
        try {
          await navigator.clipboard.writeText(session.link.value);
          message(session, "Invitation link copied. Share it with up to 3 other people.");
        } catch {
          session.link.select();
          message(session, "Clipboard unavailable. Select and copy the invitation link above.", true);
        }
      });
      session.linkRow.append(copy);
      session.mute = makeButton("Mute microphone", () => {
        const muted = session.mute.getAttribute("aria-pressed") !== "true";
        session.stream?.getAudioTracks().forEach(track => { track.enabled = !muted; });
        session.mute.setAttribute("aria-pressed", String(muted));
        session.mute.textContent = muted ? "Unmute microphone" : "Mute microphone";
      });
      session.mute.setAttribute("aria-pressed", "false");
      session.camera = makeButton("Turn camera off", () => {
        const off = session.camera.getAttribute("aria-pressed") !== "true";
        session.stream?.getVideoTracks().forEach(track => { track.enabled = !off; });
        session.camera.setAttribute("aria-pressed", String(off));
        session.camera.textContent = off ? "Turn camera on" : "Turn camera off";
      });
      session.camera.setAttribute("aria-pressed", "false");
      session.playback = makeButton("Enable sound", async () => {
        try {
          await Promise.all([...session.tiles.values()].map(tile => tile.video.play()));
          session.playback.hidden = true;
          message(session, "Playback enabled.");
        } catch (error) { message(session, `Playback is still blocked: ${error.message}`, true); }
      });
      session.playback.hidden = true;
      session.controls.append(session.mute, session.camera, session.playback,
        makeButton("Leave room", () => teardown(session, "", true), "br-danger"));
      session.offline = () => teardown(session, "You are offline. Reopen the room once your connection returns.");
      session.pagehide = () => teardown(session, "", true);
      session.keydown = event => {
        if (event.key === "Escape") { event.preventDefault(); teardown(session, "", true); return; }
        if (event.key !== "Tab") return;
        const focusable = [...session.dialog.querySelectorAll("button:not(:disabled), input, [tabindex='0']")]
          .filter(element => !element.closest("[hidden]"));
        const first = focusable[0], last = focusable[focusable.length - 1];
        if (event.shiftKey && (document.activeElement === first || document.activeElement === session.dialog)) {
          event.preventDefault(); last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault(); first?.focus();
        }
      };
      document.body.append(overlay);
      window.addEventListener("offline", session.offline);
      window.addEventListener("pagehide", session.pagehide);
      document.addEventListener("keydown", session.keydown);
      activeEvent();
      session.dialog.focus();
      if (session.roomId) {
        session.join.disabled = true;
        const data = await api(session, `/${session.roomId}`);
        if (session.closed) return;
        session.type = data.room.type;
        showLink(session);
        session.join.disabled = false;
        message(session, `${data.room.participantCount} of 4 participants · ${session.type === "video" ? "Video" : "Audio"} room. Join when ready.`);
      }
      session.camera.hidden = session.type !== "video";
    } catch (error) {
      if (session.closed) return;
      if (session.overlay) teardown(session, error.message);
      else {
        current = null;
        activeEvent();
        throw error;
      }
    }
  }
  window.BloomRooms = {
    open,
    leave() { if (current) teardown(current, "", true); },
    get active() { return Boolean(current); },
    get beforeOpen() { return beforeOpen; },
    set beforeOpen(check) { beforeOpen = check; }
  };
})();
