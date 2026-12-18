"use strict";

const { randomBytes } = require("node:crypto");

const MAX_PARTICIPANTS = 4;
const ROOM_TTL = 4 * 60 * 60 * 1000;
const EMPTY_TTL = 10 * 60 * 1000;
const MEMBER_TTL = 60 * 1000;
const SIGNAL_TTL = 60 * 1000;

/**
 * Single-process, ephemeral rooms; mount before the server's fallback /api handler:
 * const handleRooms = createCallRooms({ sendJson, readJson });
 * if (await handleRooms(request, response, url, authenticatedUser)) return;
 *
 * All routes require the authenticated user object ({ id, name? }):
 * POST /api/rooms { type: "audio" | "video" } -> { room: { id, type, link, ... } }
 * GET /api/rooms/:id -> { room } (invitation preview; no membership required)
 * POST /api/rooms/:id/join -> { room, selfId, participants, cursor }
 * POST /api/rooms/:id/leave -> { left: true } (idempotent)
 * GET /api/rooms/:id/poll?after=cursor -> { room, selfId, participants, signals, cursor }
 * POST /api/rooms/:id/signals { to: participantId, kind, data } -> { sent: true }
 * DELETE /api/rooms/:id/participants/:participantId -> { removed: true } (owner only)
 * DELETE /api/rooms/:id -> { ended: true } (owner only)
 *
 * IDs in participants/signals are opaque membership IDs, not account IDs.
 * Poll at least every 60s; acknowledge signals with the returned cursor.
 * Rooms expire after 4h or 10m empty; leases/signals expire after 60s.
 * Optional isInCall(userId) (sync or async) rejects joins with 409 during a regular call.
 * handle.isUserInRoom(userId) lets the parent block regular calls for room members.
 * handle.close() releases the cleanup timer and all rooms on server shutdown.
 */
function createCallRooms({ sendJson, readJson, isInCall }) {
  const rooms = new Map();
  const token = () => randomBytes(24).toString("base64url");
  function removeMember(room, member) {
    room.members.delete(member.userId);
    room.signals = room.signals.filter(signal => signal.from !== member.id && signal.to !== member.id);
    if (!room.members.size) room.emptySince = Date.now();
  }
  function cleanup() {
    const now = Date.now();
    for (const [id, room] of rooms) {
      for (const member of room.members.values()) {
        if (now - member.seenAt > MEMBER_TTL) removeMember(room, member);
      }
      room.signals = room.signals.filter(signal => now - signal.createdAt <= SIGNAL_TTL);
      if (now - room.createdAt > ROOM_TTL || (!room.members.size && now - room.emptySince > EMPTY_TTL)) rooms.delete(id);
    }
  }
  const timer = setInterval(cleanup, 30_000);
  timer.unref();
  const summary = room => ({
    id: room.id, type: room.type, link: `/app?room=${room.id}`,
    participantCount: room.members.size, maxParticipants: MAX_PARTICIPANTS
  });
  const participants = room => [...room.members.values()].map(member => ({
    id: member.id, name: member.name, owner: member.userId === room.ownerId
  }));
  async function handle(request, response, url, user) {
    if (url.pathname !== "/api/rooms" && !url.pathname.startsWith("/api/rooms/")) return false;
    const reply = (status, data) => { sendJson(response, status, data); return true; };
    const error = (status, message) => reply(status, { error: message });
    if (!user || typeof user.id !== "string" || !user.id) return error(401, "Sign in to use call rooms.");
    cleanup();
    const parts = url.pathname.split("/").filter(Boolean);
    const method = request.method;
    try {
      if (parts.length === 2) {
        if (method !== "POST") return error(405, "Use POST to create a call room.");
        const body = await readJson(request);
        if (!body || !["audio", "video"].includes(body.type)) return error(400, "Choose an audio or video room.");
        if ([...rooms.values()].filter(room => room.ownerId === user.id).length >= 5 || rooms.size >= 1000) {
          return error(429, "Too many call rooms. Try again after an existing room expires.");
        }
        const now = Date.now();
        const room = { id: token(), type: body.type, ownerId: user.id, createdAt: now, emptySince: now,
          members: new Map(), removed: new Set(), signals: [], sequence: 0 };
        rooms.set(room.id, room);
        return reply(201, { room: summary(room) });
      }
      const room = rooms.get(parts[2]);
      if (!room) return error(404, "This call room has ended or the link has expired.");
      const action = parts[3];
      if (parts.length === 3) {
        if (method === "GET") return reply(200, { room: summary(room) });
        if (method === "DELETE") {
          if (room.ownerId !== user.id) return error(403, "Only the room owner can end this room.");
          rooms.delete(room.id);
          return reply(200, { ended: true });
        }
        return error(405, "Method not allowed.");
      }
      if (action === "join" && parts.length === 4 && method === "POST") {
        if (typeof isInCall === "function") {
          let busy = isInCall(user.id);
          // Only async callbacks yield; synchronous results are checked without an await.
          if (busy && typeof busy.then === "function") {
            busy = await busy;
            if (rooms.get(room.id) !== room) return error(404, "This call room has ended or the link has expired.");
          }
          if (busy) return error(409, "End your current call before joining this room.");
        }
        if (room.removed.has(user.id)) return error(403, "The owner removed you from this room.");
        if ([...rooms.values()].some(other => other.id !== room.id && other.members.has(user.id))) {
          return error(409, "Leave your other call room before joining.");
        }
        let member = room.members.get(user.id);
        if (!member) {
          if (room.members.size >= MAX_PARTICIPANTS) return error(409, "This room is full (maximum 4 participants).");
          // Final check with no yield before insertion; a promise result cannot be checked synchronously.
          if (typeof isInCall === "function") {
            const busy = isInCall(user.id);
            if (busy && typeof busy.then === "function") busy.catch(() => {});
            else if (busy) return error(409, "End your current call before joining this room.");
          }
          member = { id: token(), userId: user.id, name: String(user.name || user.displayName || user.bloomId || "Bloom member").slice(0, 80),
            seenAt: Date.now(), rateStart: Date.now(), rateCount: 0 };
          room.members.set(user.id, member);
        }
        member.seenAt = Date.now();
        return reply(200, { room: summary(room), selfId: member.id, participants: participants(room), cursor: room.sequence });
      }
      if (action === "participants" && parts.length === 5 && method === "DELETE") {
        if (room.ownerId !== user.id) return error(403, "Only the room owner can remove participants.");
        const target = [...room.members.values()].find(member => member.id === parts[4]);
        if (!target) return error(404, "Participant not found.");
        room.removed.add(target.userId);
        removeMember(room, target);
        return reply(200, { removed: true });
      }
      if (action === "leave" && parts.length === 4 && method === "POST") {
        const member = room.members.get(user.id);
        if (member) removeMember(room, member);
        return reply(200, { left: true });
      }
      const member = room.members.get(user.id);
      if (!member) return error(403, "You are no longer a participant in this room.");
      if (action === "poll" && parts.length === 4 && method === "GET") {
        const raw = url.searchParams.get("after") || "0";
        const after = Number(raw);
        if (!/^\d+$/.test(raw) || !Number.isSafeInteger(after) || after > room.sequence) return error(400, "Invalid signal cursor.");
        member.seenAt = Date.now();
        room.signals = room.signals.filter(signal => signal.to !== member.id || signal.id > after);
        return reply(200, {
          room: summary(room), selfId: member.id, participants: participants(room), cursor: room.sequence,
          signals: room.signals.filter(signal => signal.to === member.id && signal.id > after)
            .map(({ createdAt, ...signal }) => signal)
        });
      }
      if (action === "signals" && parts.length === 4 && method === "POST") {
        const body = await readJson(request);
        // JSON parsing yields between awaits; re-check membership before accepting a signal.
        if (rooms.get(room.id) !== room || room.members.get(user.id) !== member) return error(403, "Room membership has ended.");
        if (!body || !["offer", "answer", "candidate"].includes(body.kind) || typeof body.to !== "string" ||
            !body.data || typeof body.data !== "object" || JSON.stringify(body.data).length > 32_768) {
          return error(400, "Invalid call signal.");
        }
        if (body.to === member.id) return error(400, "Signals must target another participant.");
        if (![...room.members.values()].some(target => target.id === body.to)) return error(404, "The recipient has left the room.");
        if (body.kind === "candidate") {
          if (typeof body.data.candidate !== "string" || body.data.candidate.length > 4096) return error(400, "Invalid ICE candidate.");
        } else if (body.data.type !== body.kind || typeof body.data.sdp !== "string") {
          return error(400, "Invalid session description.");
        }
        if (Date.now() - member.rateStart >= 60_000) { member.rateStart = Date.now(); member.rateCount = 0; }
        if (member.rateCount >= 120 || room.signals.length >= 512 ||
            room.signals.filter(signal => signal.to === body.to).length >= 128) {
          return error(429, "Call signaling is busy. Please rejoin the room.");
        }
        member.rateCount++;
        room.signals.push({ id: ++room.sequence, from: member.id, to: body.to, kind: body.kind,
          data: body.data, createdAt: Date.now() });
        return reply(201, { sent: true });
      }
      return error(404, "Unknown call room route.");
    } catch (cause) {
      if (cause instanceof SyntaxError || cause.status === 400 || cause.statusCode === 400) return error(400, "Invalid JSON request.");
      if (cause.status === 413 || cause.statusCode === 413) return error(413, "Request body is too large.");
      return error(500, "The call room request failed. Please try again.");
    }
  }
  handle.close = () => { clearInterval(timer); rooms.clear(); };
  handle.isUserInRoom = userId => {
    cleanup();
    return [...rooms.values()].some(room => room.members.has(userId));
  };
  return handle;
}

module.exports = { createCallRooms };
