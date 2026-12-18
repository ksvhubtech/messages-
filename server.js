// Behind a corporate proxy, outbound requests (translation) only work when Node honours the proxy and system certificates.
// Node reads these switches at startup, so relaunch once with them set.
if ((process.env.HTTPS_PROXY || process.env.https_proxy) && !process.env.NODE_USE_ENV_PROXY && !process.env.BLOOM_RELAUNCHED) {
  const child = require("node:child_process").spawn(process.execPath, process.argv.slice(1), {
    stdio: "inherit",
    env: { ...process.env, NODE_USE_ENV_PROXY: "1", NODE_USE_SYSTEM_CA: "1", NODE_NO_WARNINGS: "1", BLOOM_RELAUNCHED: "1" }
  });
  child.on("exit", (code) => process.exit(code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
  return;
}

const http = require("node:http");
const fsSync = require("node:fs");
const fs = require("node:fs/promises");
const path = require("node:path");
const zlib = require("node:zlib");
const { Transform } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const { createHash, randomInt, randomUUID, randomBytes, scryptSync, timingSafeEqual } = require("node:crypto");
const { createSpaces, isSpace, canPost } = require("./spaces");
const { createChatTransfer } = require("./chat-transfer");
const { createCallRooms } = require("./call-rooms");
const { createMediaLibrary, validGiphy } = require("./media-library");
const { createMessageTools, visibleMessage, replySummary, applyMessagePolicy } = require("./message-tools");
const { createDeviceSessions } = require("./device-sessions");
const { createStatusUpdates } = require("./status-updates");
const { createBusinessTools, applyBusinessAutomation } = require("./business-tools");

try {
  const environment = fsSync.readFileSync(path.join(__dirname, ".env"), "utf8");
  for (const line of environment.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || process.env[match[1]] !== undefined) continue;
    const value = match[2].replace(/^(['"])(.*)\1$/, "$2");
    process.env[match[1]] = value;
  }
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const BASE_URL = process.env.BASE_URL || `http://${HOST}:${PORT}`;
const PUBLIC_DIR = path.join(__dirname, "public");
const DATA_DIR = process.env.BLOOM_DATA_DIR || path.join(__dirname, "data");
const STORE_FILE = path.join(DATA_DIR, "store.json");
const MAX_BODY_BYTES = 128 * 1024;
const SESSION_DAYS = 30;
const RATE_WINDOW = 10 * 60 * 1000;
const MAX_PASSCODE_FAILURES = 5;
const PASSCODE_LOCK_MS = 15 * 60 * 1000;
const colors = ["coral", "green", "blue", "lavender"];
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8"
};
const COMPRESSIBLE_EXTENSIONS = new Set([".css", ".html", ".js", ".json", ".svg", ".txt", ".xml"]);
const authLimits = new Map();
const passcodeFailures = new Map();
const passcodeFailuresForSettings = new Map();
let writeQueue = Promise.resolve();
const activeCalls = new Map();
const userPresence = new Map();
const PRESENCE_TIMEOUT = 30 * 1000;
const CALL_RING_TIMEOUT = 90 * 1000;
const CALL_MAX_DURATION = 4 * 60 * 60 * 1000;
const translateHits = new Map();

async function loadStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    const stored = JSON.parse(await fs.readFile(STORE_FILE, "utf8"));
    return {
      users: Array.isArray(stored.users) ? stored.users : [],
      statuses: Array.isArray(stored.statuses) ? stored.statuses : [],
      communities: Array.isArray(stored.communities) ? stored.communities : [],
      connections: Array.isArray(stored.connections) ? stored.connections : [],
      conversations: (Array.isArray(stored.conversations) ? stored.conversations : []).map((conversation) => {
        if (!conversation.readUpTo) {
          const now = Date.now();
          conversation.readUpTo = Object.fromEntries((conversation.participantIds || []).map((id) => [id, now]));
        }
        return conversation;
      }),
      blocks: Array.isArray(stored.blocks) ? stored.blocks : [],
      reports: Array.isArray(stored.reports) ? stored.reports : [],
      businessConsents: Array.isArray(stored.businessConsents) ? stored.businessConsents : [],
      broadcastLists: Array.isArray(stored.broadcastLists) ? stored.broadcastLists : [],
      broadcasts: Array.isArray(stored.broadcasts) ? stored.broadcasts : [],
      callLogs: Array.isArray(stored.callLogs) ? stored.callLogs : [],
      sessions: stored.sessions && typeof stored.sessions === "object" ? stored.sessions : {}
    };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { users: [], statuses: [], communities: [], connections: [], conversations: [], blocks: [], reports: [], businessConsents: [], broadcastLists: [], broadcasts: [], callLogs: [], sessions: {} };
  }
}

async function saveStore(store) {
  const temporary = `${STORE_FILE}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(store, null, 2), "utf8");
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(temporary, STORE_FILE);
      return;
    } catch (error) {
      if (!["EPERM", "EBUSY", "EACCES"].includes(error.code) || attempt >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
    }
  }
}

function updateStore(operation) {
  const current = writeQueue.then(async () => {
    const store = await loadStore();
    const result = await operation(store);
    await saveStore(store);
    return result;
  });
  writeQueue = current.catch(() => {});
  return current;
}

function sendJson(response, status, value) {
  response.writeHead(status, { "Content-Type": MIME_TYPES[".json"], "Cache-Control": "no-store" });
  response.end(JSON.stringify(value));
}

function redirect(response, location, headers = {}) {
  response.writeHead(302, { Location: location, "Cache-Control": "no-store", ...headers });
  response.end();
}

function cookieValue(request, name) {
  const prefix = `${name}=`;
  const cookie = (request.headers.cookie || "").split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return cookie ? decodeURIComponent(cookie.slice(prefix.length)) : "";
}

function sessionCookie(token, maxAge = SESSION_DAYS * 24 * 60 * 60) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  return `bloom_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

async function authenticatedUser(request) {
  const token = cookieValue(request, "bloom_session");
  if (!token) return null;
  const store = await loadStore();
  const session = store.sessions[token];
  if (!session || session.expiresAt < Date.now()) return null;
  const user = store.users.find((entry) => entry.id === session.userId) || null;
  if (!user || user.suspended || !(user.providerId === `phone:${user.phoneNumber}` || user.providerId === `username:${user.username}`)) return null;
  const sessions = userPresence.get(user.id) || new Map();
  sessions.set(token, Date.now());
  userPresence.set(user.id, sessions);
  return user;
}

const MAX_ATTACHMENT_BYTES = 500 * 1024 * 1024;
const UPLOAD_DIR = path.join(DATA_DIR, "uploads");
const ATTACHMENT_TYPES = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".pdf": "application/pdf", ".txt": "text/plain", ".csv": "text/csv", ".rtf": "application/rtf",
  ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint", ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".zip": "application/zip", ".mp4": "video/mp4", ".mov": "video/quicktime", ".mkv": "video/x-matroska",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".aac": "audio/aac", ".opus": "audio/ogg", ".webm": "audio/webm"
};
const INLINE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const INLINE_AUDIO_TYPES = new Set(["audio/mpeg", "audio/mp4", "audio/wav", "audio/ogg", "audio/aac", "audio/webm"]);
const INLINE_VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/x-matroska", "video/webm"]);

function looksLikeImage(mime, bytes) {
  const startsWith = (...values) => values.every((value, index) => bytes[index] === value);
  if (mime === "image/png") return startsWith(0x89, 0x50, 0x4e, 0x47);
  if (mime === "image/jpeg") return startsWith(0xff, 0xd8, 0xff);
  if (mime === "image/gif") return startsWith(0x47, 0x49, 0x46, 0x38);
  if (mime === "image/webp") return bytes.subarray(0, 4).toString() === "RIFF" && bytes.subarray(8, 12).toString() === "WEBP";
  return true;
}

async function readRawBody(request, limit) {
  const declared = Number(request.headers["content-length"]);
  if (declared > limit) {
    const error = new Error(`Request exceeds the ${Math.round(limit / 1024 / 1024)} MB limit.`);
    error.status = 413;
    throw error;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      const error = new Error(`Request exceeds the ${Math.round(limit / 1024 / 1024)} MB limit.`);
      error.status = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function writeRawBodyToFile(request, filePath, limit) {
  const declared = Number(request.headers["content-length"]);
  if (declared > limit) {
    const error = new Error(`Request exceeds the ${Math.round(limit / 1024 / 1024)} MB limit.`);
    error.status = 413;
    throw error;
  }
  let size = 0;
  let tooLarge = false;
  const signatureChunks = [];
  let signatureSize = 0;
  const limiter = new Transform({
    transform(chunk, encoding, callback) {
      if (tooLarge) return callback();
      if (size + chunk.length > limit) {
        tooLarge = true;
        return callback();
      }
      size += chunk.length;
      if (signatureSize < 12) {
        const signature = chunk.subarray(0, 12 - signatureSize);
        signatureChunks.push(signature);
        signatureSize += signature.length;
      }
      callback(null, chunk);
    }
  });
  try {
    await pipeline(
      request,
      limiter,
      fsSync.createWriteStream(filePath, { flags: "wx" })
    );
  } catch (error) {
    await fs.rm(filePath, { force: true });
    throw error;
  }
  if (tooLarge) {
    await fs.rm(filePath, { force: true });
    const error = new Error(`Request exceeds the ${Math.round(limit / 1024 / 1024)} MB limit.`);
    error.status = 413;
    throw error;
  }
  return { size, signature: Buffer.concat(signatureChunks, signatureSize) };
}

function attachmentSummary(message) {
  const attachment = message.attachment;
  if (!attachment) return undefined;
  return { name: attachment.name, size: attachment.size, isImage: INLINE_IMAGE_TYPES.has(attachment.mime), isAudio: INLINE_AUDIO_TYPES.has(attachment.mime), isVideo: INLINE_VIDEO_TYPES.has(attachment.mime), ...(attachment.kind ? { kind: attachment.kind } : {}) };
}

async function removeAttachmentFiles(conversation) {
  for (const message of conversation?.messages || []) {
    if (message.attachment) await fs.rm(path.join(UPLOAD_DIR, message.id), { force: true }).catch(() => {});
  }
}

async function readJson(request) {
  let body = "";
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY_BYTES) {
      const error = new Error("Request body is too large.");
      error.status = 413;
      throw error;
    }
  }
  try {
    return JSON.parse(body || "{}");
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.status = 400;
    throw error;
  }
}

function userProfile(user) {
  return { id: user.id, name: user.name, bloomId: user.bloomId, avatar: user.avatar, color: user.color, photo: user.photo || "", about: user.about || "", businessName: user.business?.enabled ? user.business.name : "" };
}

function isAppAdmin(user) {
  return (process.env.BLOOM_ADMIN_IDS || "").split(",").map((id) => id.trim()).filter(Boolean).includes(user.bloomId);
}

function ownProfile(user) {
  return { ...userProfile(user), username: user.username || user.bloomId, phoneNumber: user.phoneNumber || "", settings: user.settings || {}, isAdmin: isAppAdmin(user), phoneVerified: false };
}

function validProfilePhoto(value) {
  if (value === "") return true;
  if (typeof value !== "string" || value.length > 90000) return false;
  const match = value.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) return false;
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.toString("base64") !== match[2]) return false;
  if (match[1] === "jpeg") return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (match[1] === "png") return bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
}

function normalizePhoneNumber(value) {
  if (typeof value !== "string") return "";
  const compactNumber = value.replace(/[\s().-]/g, "");
  const phoneNumber = /^\d{10}$/.test(compactNumber) ? `+91${compactNumber}` : compactNumber;
  return /^\+[1-9]\d{7,14}$/.test(phoneNumber) ? phoneNumber : "";
}

function consumeRateLimit(limits, key, maxCount) {
  const now = Date.now();
  for (const [limitKey, limit] of limits) {
    if (now - limit.startedAt >= RATE_WINDOW) limits.delete(limitKey);
  }
  let limit = limits.get(key);
  if (!limit || now - limit.startedAt >= RATE_WINDOW) {
    if (!limit && limits.size >= 10_000) return false;
    limit = { startedAt: now, count: 0 };
    limits.set(key, limit);
  }
  if (limit.count >= maxCount) return false;
  limit.count += 1;
  return true;
}

function getClientAddress(request) {
  if (process.env.TRUST_PROXY === "true") {
    const forwarded = String(request.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (forwarded) return forwarded;
  }
  return request.socket.remoteAddress || "unknown";
}

function hashPasscode(passcode) {
  const salt = randomBytes(16).toString("hex");
  return { salt, hash: scryptSync(passcode, salt, 32).toString("hex") };
}

function passcodeMatches(passcode, stored) {
  if (!stored?.salt || !stored?.hash) return false;
  const expected = Buffer.from(stored.hash, "hex");
  const actual = scryptSync(passcode, stored.salt, expected.length);
  return timingSafeEqual(actual, expected);
}

async function accountForPhone(phoneNumber) {
  const store = await loadStore();
  return store.users.find((entry) => entry.providerId === `phone:${phoneNumber}`) || null;
}

function getUserPresence(userId) {
  if (isInCall(userId)) return "busy";
  const sessions = userPresence.get(userId);
  if (!sessions) return "offline";
  for (const [token, lastActiveAt] of sessions) {
    if (Date.now() - lastActiveAt > PRESENCE_TIMEOUT) sessions.delete(token);
  }
  if (!sessions.size) {
    userPresence.delete(userId);
    return "offline";
  }
  return "online";
}

function isInCall(userId) {
  expireCalls();
  return [...activeCalls.values()].some((call) => call.status === "accepted" &&
    (call.callerId === userId || call.recipientId === userId));
}

function assignBloomId(store) {
  const used = new Set(store.users.map((user) => user.bloomId));
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const bloomId = String(randomInt(10_000_000_000, 100_000_000_000));
    if (!used.has(bloomId)) return bloomId;
  }
  throw new Error("Could not allocate a Bloom ID; please retry.");
}

function ensureUser(store, { providerId, name, email }) {
  let user = store.users.find((entry) => entry.providerId === providerId);
  if (user) {
    user.name = name;
    user.email = email || user.email;
    return user;
  }
  const safeName = name.trim().slice(0, 60) || "Bloom user";
  user = {
    id: randomUUID(),
    providerId,
    email: email || null,
    name: safeName,
    bloomId: assignBloomId(store),
    avatar: safeName.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase(),
    color: colors[store.users.length % colors.length],
    createdAt: Date.now()
  };
  store.users.push(user);
  return user;
}

function connectionFor(store, firstId, secondId) {
  return store.connections.find((entry) =>
    (entry.fromUserId === firstId && entry.toUserId === secondId) ||
    (entry.fromUserId === secondId && entry.toUserId === firstId)
  );
}

function blockBetween(store, firstId, secondId) {
  return store.blocks.find((block) =>
    (block.blockerId === firstId && block.blockedId === secondId) ||
    (block.blockerId === secondId && block.blockedId === firstId)
  );
}

function chatSummary(store, conversation, currentUserId) {
  const space = isSpace(conversation);
  const otherId = conversation.participantIds.find((id) => id !== currentUserId);
  const other = space ? { name: conversation.name, avatar: conversation.kind === "announcement" ? "A" : "G",
    color: "green", photo: conversation.photo || "", about: conversation.description || "", bloomId: "" } : store.users.find((user) => user.id === otherId);
  if (!other) return null;
  const messages = conversation.messages.filter(message => visibleMessage(message, currentUserId));
  const last = messages.at(-1);
  const presence = space ? "offline" : getUserPresence(otherId);
  const readUpTo = conversation.readUpTo?.[currentUserId] || 0;
  const unreadCount = messages.filter((message) => message.senderId !== currentUserId && message.timestamp > readUpTo).length;
  return {
    id: conversation.id,
    kind: conversation.kind || "direct",
    userId: space ? null : otherId,
    businessName: !space && other.business?.enabled ? other.business.name : "",
    disappearingSeconds: conversation.disappearingSeconds || 0,
    communityId: conversation.communityId || null,
    memberCount: conversation.participantIds.length,
    isAdmin: Boolean(conversation.adminIds?.includes(currentUserId)),
    canPost: space ? canPost(conversation, currentUserId) : true,
    appearance: conversation.appearanceBy?.[currentUserId] || { theme: "sage", wallpaper: "plain", image: "" },
    unreadCount,
    name: other.name,
    bloomId: other.bloomId,
    avatar: other.avatar,
    photo: other.photo || "",
    about: other.about || "",
    archived: Boolean(conversation.archivedBy?.[currentUserId]),
    color: other.color,
    presence,
    online: presence === "online",
    lastMessage: last?.deletedAt ? "Message deleted" : last?.text || (last?.giphy ? (last.giphy.type === "stickers" ? "Sticker · GIPHY" : "GIF · GIPHY") : last?.attachment?.kind === "sticker" ? "Sticker" : last?.attachment?.kind === "gif" ? "GIF" : last?.contact ? `Contact · ${last.contact.name}` : last?.attachment ? (INLINE_IMAGE_TYPES.has(last.attachment.mime) ? "📷 Photo" : INLINE_VIDEO_TYPES.has(last.attachment.mime) ? "Video" : INLINE_AUDIO_TYPES.has(last.attachment.mime) ? (last.attachment.name.startsWith("Voice message") ? "🎤 Voice message" : "🎵 Audio") : `📎 ${last.attachment.name}`) : "Start a conversation"),
    lastMessageAt: last?.timestamp || conversation.createdAt,
    sentByMe: last?.senderId === currentUserId,
    blockedByMe: !space && store.blocks.some((block) => block.blockerId === currentUserId && block.blockedId === otherId),
    blockedByOther: !space && store.blocks.some((block) => block.blockerId === otherId && block.blockedId === currentUserId)
  };
}

function getConversation(store, conversationId, userId) {
  return store.conversations.find((conversation) =>
    conversation.id === conversationId && conversation.participantIds.includes(userId)
  );
}

const MAX_CALL_LOGS = 2000;

function settleCall(call) {
  if (call.logged || !["declined", "missed", "ended"].includes(call.status)) return;
  call.logged = true;
  const endedAt = call.updatedAt || Date.now();
  const entry = {
    id: call.id,
    callerId: call.callerId,
    recipientId: call.recipientId,
    type: call.type,
    outcome: call.answeredAt ? "completed" : call.status === "declined" ? "declined" : "missed",
    startedAt: call.createdAt,
    durationSeconds: call.answeredAt ? Math.max(0, Math.round((endedAt - call.answeredAt) / 1000)) : 0
  };
  updateStore((store) => {
    store.callLogs ||= [];
    store.callLogs.push(entry);
    if (store.callLogs.length > MAX_CALL_LOGS) store.callLogs.splice(0, store.callLogs.length - MAX_CALL_LOGS);
  }).catch((error) => console.error("Could not save call history:", error));
}

function expireCalls() {
  const now = Date.now();
  for (const [id, call] of activeCalls) {
    if (call.status === "ringing" && now - call.createdAt > CALL_RING_TIMEOUT) { call.status = "missed"; call.updatedAt = now; }
    if (call.status === "accepted" && now - call.createdAt > CALL_MAX_DURATION) { call.status = "ended"; call.updatedAt = now; }
    settleCall(call);
    if (["declined", "missed", "ended"].includes(call.status) && now - call.updatedAt > 5 * 60 * 1000) activeCalls.delete(id);
  }
}

function callParticipant(call, userId) {
  if (call.callerId === userId) return call.recipientId;
  if (call.recipientId === userId) return call.callerId;
  return null;
}

function activeCallFor(userId) {
  expireCalls();
  return [...activeCalls.values()].find((call) =>
    (call.callerId === userId || call.recipientId === userId) &&
    ["ringing", "accepted"].includes(call.status)
  );
}

function endCallsBetween(firstUserId, secondUserId) {
  for (const call of activeCalls.values()) {
    const samePair = (call.callerId === firstUserId && call.recipientId === secondUserId) ||
      (call.callerId === secondUserId && call.recipientId === firstUserId);
    if (samePair && ["ringing", "accepted"].includes(call.status)) {
      call.status = "ended";
      call.updatedAt = Date.now();
      settleCall(call);
    }
  }
}

function setSessionCookie(response, token) {
  response.setHeader("Set-Cookie", sessionCookie(token));
}

function isSameOriginMutation(request, response) {
  if (!["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) return true;
  const origin = request.headers.origin;
  if (!origin) return true;
  try {
    const parsedOrigin = new URL(origin);
    const configuredOrigin = new URL(BASE_URL);
    if (parsedOrigin.origin === configuredOrigin.origin) return true;
    const requestHost = String(request.headers["x-forwarded-host"] || request.headers.host || "").split(",")[0].trim();
    const forwardedProtocol = String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    const allowedProtocols = process.env.TRUST_PROXY === "true" && forwardedProtocol
      ? new Set([forwardedProtocol, "https"])
      : new Set([configuredOrigin.protocol.replace(":", ""), "https"]);
    if (requestHost && parsedOrigin.host.toLowerCase() === requestHost.toLowerCase() &&
        allowedProtocols.has(parsedOrigin.protocol.replace(":", ""))) return true;
  } catch {
    // Reject malformed Origin headers.
  }
  sendJson(response, 403, { error: "Request origin was not accepted." });
  return false;
}

const handleSpaces = createSpaces({ loadStore, updateStore, readJson, sendJson, userProfile, getConversation, blockBetween, validProfilePhoto });
const handleChatTransfer = createChatTransfer({ dataDir: DATA_DIR, uploadDir: UPLOAD_DIR, loadStore, updateStore, readRawBody, sendJson, getConversation });
const handleRooms = createCallRooms({ sendJson, readJson, isInCall: (id) => Boolean(activeCallFor(id)) });
const handleMedia = createMediaLibrary({ sendJson });
const handleMessageTools = createMessageTools({ loadStore, updateStore, sendJson, readJson, getConversation, canPost, uploadDir: UPLOAD_DIR, onIncoming: applyBusinessAutomation });
const handleStatus = createStatusUpdates({ loadStore, updateStore, readJson, readRawBody, sendJson, uploadDir: UPLOAD_DIR, userProfile, types: ATTACHMENT_TYPES, looksLikeImage });
const handleBusiness = createBusinessTools({ loadStore, updateStore, readJson, sendJson, userProfile, getConversation, blockBetween, validProfilePhoto, isAppAdmin, endCallsBetween, uploadDir: UPLOAD_DIR });
const deviceSessions = createDeviceSessions({ loadStore, updateStore, readJson, sendJson, cookieValue, setSessionCookie, ownProfile,
  lastActive: (id, token) => userPresence.get(id)?.get(token),
  removePresence: (id, token) => { const sessions = userPresence.get(id); sessions?.delete(token); if (!sessions?.size) userPresence.delete(id); } });

async function handleApi(request, response, url) {
  const segments = url.pathname.split("/").filter(Boolean);
  if (url.pathname.startsWith("/api/devices/link") && ["/api/devices/link", "/api/devices/link/poll"].includes(url.pathname)) {
    if (!isSameOriginMutation(request, response)) return;
    if (await deviceSessions.publicRoutes(request, response, url)) return;
  }

  if (request.method === "GET" && url.pathname === "/api/config") {
    const user = await authenticatedUser(request);
    const iceServers = [{ urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }];
    const turnUrls = (process.env.TURN_SERVER_URL || "").split(",").map((value) => value.trim()).filter(Boolean);
    if (user && turnUrls.length && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
      iceServers.push({
        urls: turnUrls,
        username: process.env.TURN_USERNAME,
        credential: process.env.TURN_CREDENTIAL
      });
    }
    return sendJson(response, 200, {
      authMode: "phone",
      iceServers,
      user: user ? ownProfile(user) : null
    });
  }

  if (request.method === "POST" && url.pathname === "/api/auth/register") {
    if (!isSameOriginMutation(request, response)) return;
    const body = await readJson(request);
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!/^[a-z0-9][a-z0-9._-]{2,23}$/.test(username)) {
      return sendJson(response, 400, { error: "Choose a username with 3–24 letters, numbers, dots, underscores or hyphens." });
    }
    if (!name) return sendJson(response, 400, { error: "Enter your display name." });
    if (password.length < 10 || password.length > 128) {
      return sendJson(response, 400, { error: "Your password must be between 10 and 128 characters." });
    }
    if (!consumeRateLimit(authLimits, `register:${getClientAddress(request)}`, 10)) {
      return sendJson(response, 429, { error: "Too many account creation attempts. Please try again later." });
    }
    const token = randomUUID();
    const result = await updateStore((store) => {
      if (store.users.some((entry) => entry.username === username || entry.providerId === `username:${username}`)) {
        return { duplicate: true };
      }
      const account = ensureUser(store, { providerId: `username:${username}`, name, email: null });
      account.username = username;
      account.password = hashPasscode(password);
      store.sessions[token] = { userId: account.id, createdAt: Date.now(), deviceName: String(request.headers["user-agent"] || "Browser").slice(0, 180), expiresAt: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000 };
      return { user: ownProfile(account) };
    });
    if (result.duplicate) return sendJson(response, 409, { error: "That username is already taken. Choose another one." });
    setSessionCookie(response, token);
    return sendJson(response, 201, { user: result.user, mode: "username" });
  }

  if (request.method === "POST" && url.pathname === "/api/auth/login") {
    if (!isSameOriginMutation(request, response)) return;
    const body = await readJson(request);
    const username = typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
    const password = typeof body.password === "string" ? body.password : "";
    if (!username || !password || password.length > 128) {
      return sendJson(response, 400, { error: "Enter your username and password." });
    }
    if (!consumeRateLimit(authLimits, `login:${getClientAddress(request)}`, 40)) {
      return sendJson(response, 429, { error: "Too many sign-in attempts. Please try again later." });
    }
    const failure = passcodeFailures.get(username);
    if (failure && failure.lockedUntil > Date.now()) {
      return sendJson(response, 429, { error: "Too many incorrect passwords. Try again in a few minutes." });
    }
    const token = randomUUID();
    const result = await updateStore((store) => {
      const account = store.users.find((entry) =>
        entry.username === username ||
        entry.providerId === `username:${username}` ||
        (!entry.username && entry.bloomId === username)
      );
      if (!account || account.suspended) return { invalid: true, suspended: Boolean(account?.suspended) };
      const legacyPasscode = !account.password && /^\d{4}$/.test(password) && account.passcode && passcodeMatches(password, account.passcode);
      if (!legacyPasscode && !passcodeMatches(password, account.password)) return { invalid: true };
      if (legacyPasscode) {
        account.username = account.bloomId;
        account.password = hashPasscode(password);
      }
      store.sessions[token] = { userId: account.id, createdAt: Date.now(), deviceName: String(request.headers["user-agent"] || "Browser").slice(0, 180), expiresAt: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000 };
      return { user: ownProfile(account) };
    });
    if (result.suspended) return sendJson(response, 403, { error: "This account has been suspended by an administrator." });
    if (result.invalid) {
      const entry = failure || { count: 0, lockedUntil: 0 };
      if (entry.lockedUntil && entry.lockedUntil <= Date.now()) {
        entry.count = 0;
        entry.lockedUntil = 0;
      }
      entry.count += 1;
      if (entry.count >= MAX_PASSCODE_FAILURES) {
        entry.count = 0;
        entry.lockedUntil = Date.now() + PASSCODE_LOCK_MS;
      }
      passcodeFailures.set(username, entry);
      return sendJson(response, 401, { error: "Incorrect username or password." });
    }
    passcodeFailures.delete(username);
    setSessionCookie(response, token);
    return sendJson(response, 200, { user: result.user, mode: "username" });
  }

  if (request.method === "POST" && url.pathname === "/api/auth/phone/check") {
    if (!isSameOriginMutation(request, response)) return;
    const body = await readJson(request);
    const phoneNumber = normalizePhoneNumber(body.phoneNumber);
    if (!phoneNumber) return sendJson(response, 400, { error: "Enter a valid phone number. Indian mobile numbers can use 10 digits." });
    if (!consumeRateLimit(authLimits, `check:${getClientAddress(request)}`, 60)) {
      return sendJson(response, 429, { error: "Too many attempts. Please try again later." });
    }
    const account = await accountForPhone(phoneNumber);
    return sendJson(response, 200, {
      phoneNumber,
      exists: Boolean(account),
      hasPasscode: Boolean(account?.passcode),
      name: account?.name || null
    });
  }

  if (request.method === "POST" && url.pathname === "/api/auth/phone/login") {
    if (!isSameOriginMutation(request, response)) return;
    const body = await readJson(request);
    const phoneNumber = normalizePhoneNumber(body.phoneNumber);
    const passcode = typeof body.passcode === "string" ? body.passcode.trim() : "";
    const name = typeof body.name === "string" ? body.name.trim().slice(0, 60) : "";
    if (!phoneNumber) return sendJson(response, 400, { error: "Enter a valid phone number. Indian mobile numbers can use 10 digits." });
    if (!/^\d{4}$/.test(passcode)) return sendJson(response, 400, { error: "Your passcode must be exactly 4 digits." });
    if (!consumeRateLimit(authLimits, `login:${getClientAddress(request)}`, 40)) {
      return sendJson(response, 429, { error: "Too many attempts. Please try again later." });
    }
    const failure = passcodeFailures.get(phoneNumber);
    if (failure && failure.lockedUntil > Date.now()) {
      return sendJson(response, 429, { error: "Too many wrong passcodes. Try again in a few minutes." });
    }
    const token = randomUUID();
    const existing = await accountForPhone(phoneNumber);
    const result = existing?.passcode && !passcodeMatches(passcode, existing.passcode)
      ? { wrongPasscode: true }
      : await updateStore((store) => {
      const providerId = `phone:${phoneNumber}`;
      let account = store.users.find((entry) => entry.providerId === providerId);
      if (account?.suspended) return { suspended: true };
      if (account?.passcode) {
        if (!passcodeMatches(passcode, account.passcode)) return { wrongPasscode: true };
      } else {
        if (!account && !name) return { needsName: true };
        if (!account) {
          account = ensureUser(store, { providerId, name, email: null });
          account.phoneNumber = phoneNumber;
        }
        account.passcode = hashPasscode(passcode);
      }
      store.sessions[token] = { userId: account.id, createdAt: Date.now(), deviceName: String(request.headers["user-agent"] || "Browser").slice(0, 180), expiresAt: Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000 };
      return { user: ownProfile(account) };
    });
    if (result.needsName) return sendJson(response, 400, { error: "Enter your name to create your account." });
    if (result.suspended) return sendJson(response, 403, { error: "This account has been suspended by an administrator." });
    if (result.wrongPasscode) {
      const entry = failure || { count: 0, lockedUntil: 0 };
      if (entry.lockedUntil && entry.lockedUntil <= Date.now()) {
        entry.count = 0;
        entry.lockedUntil = 0;
      }
      entry.count += 1;
      if (entry.count >= MAX_PASSCODE_FAILURES) {
        entry.count = 0;
        entry.lockedUntil = Date.now() + PASSCODE_LOCK_MS;
      }
      passcodeFailures.set(phoneNumber, entry);
      return sendJson(response, 401, { error: "Incorrect passcode. Please try again." });
    }
    passcodeFailures.delete(phoneNumber);
    setSessionCookie(response, token);
    return sendJson(response, 200, { user: result.user, mode: "phone" });
  }

  if (request.method === "POST" && url.pathname === "/api/auth/demo") {
    return sendJson(response, 403, { error: "Sign in with your phone number and a verified SMS code." });
  }

  if (request.method === "POST" && url.pathname === "/api/auth/logout") {
    if (!isSameOriginMutation(request, response)) return;
    const token = cookieValue(request, "bloom_session");
    if (token) await updateStore((store) => {
      const session = store.sessions[token];
      if (session) {
        const sessions = userPresence.get(session.userId);
        sessions?.delete(token);
        if (!sessions?.size) userPresence.delete(session.userId);
      }
      delete store.sessions[token];
    });
    response.setHeader("Set-Cookie", sessionCookie("", 0));
    return sendJson(response, 200, { ok: true });
  }

  const user = await authenticatedUser(request);
  if (!user) return sendJson(response, 401, { error: "Sign in to continue." });
  if (!isSameOriginMutation(request, response)) return;
  if (await handleSpaces(request, response, url, user)) return;
  if (await handleChatTransfer(request, response, url, user)) return;
  if (await handleRooms(request, response, url, user)) return;
  if (await handleMedia(request, response, url, user)) return;
  if (await deviceSessions.authenticated(request, response, url, user)) return;
  if (await handleMessageTools(request, response, url, user)) return;
  if (await handleStatus(request, response, url, user)) return;
  if (await handleBusiness(request, response, url, user)) return;

  if (request.method === "GET" && url.pathname === "/api/calls/incoming") {
    expireCalls();
    if (isInCall(user.id)) return sendJson(response, 200, { calls: [] });
    const store = await loadStore();
    const calls = [...activeCalls.values()]
      .filter((call) => call.recipientId === user.id && call.status === "ringing")
      .map((call) => {
        const caller = store.users.find((entry) => entry.id === call.callerId);
        return caller ? {
          id: call.id,
          type: call.type,
          live: Boolean(call.live),
          createdAt: call.createdAt,
          caller: { ...userProfile(caller), presence: getUserPresence(caller.id) }
        } : null;
      })
      .filter(Boolean);
    return sendJson(response, 200, { calls });
  }

  if (request.method === "GET" && url.pathname === "/api/calls/history") {
    expireCalls();
    const store = await loadStore();
    const calls = (store.callLogs || [])
      .filter((entry) => entry.callerId === user.id || entry.recipientId === user.id)
      .slice(-100)
      .reverse()
      .map((entry) => {
        const outgoing = entry.callerId === user.id;
        const peer = store.users.find((item) => item.id === (outgoing ? entry.recipientId : entry.callerId));
        return {
          id: entry.id,
          type: entry.type,
          direction: outgoing ? "outgoing" : "incoming",
          outcome: entry.outcome,
          startedAt: entry.startedAt,
          durationSeconds: entry.durationSeconds,
          peer: peer ? userProfile(peer) : { id: null, name: "Deleted account", avatar: "?", color: "green", bloomId: "" }
        };
      });
    return sendJson(response, 200, { calls });
  }

  if (request.method === "POST" && url.pathname === "/api/calls") {
    if (handleRooms.isUserInRoom(user.id)) return sendJson(response, 409, { error: "Leave the group call before starting another call." });
    const body = await readJson(request);
    if (!["audio", "video", "live"].includes(body.type)) return sendJson(response, 400, { error: "Choose an audio, video or live voice call." });
    const otherActiveCall = activeCallFor(user.id);
    if (otherActiveCall) return sendJson(response, 409, { error: "Finish your current call before starting another." });
    const store = await loadStore();
    const conversation = getConversation(store, body.conversationId, user.id);
    if (!conversation) return sendJson(response, 404, { error: "Conversation not found." });
    if (isSpace(conversation)) return sendJson(response, 400, { error: "Use a group call room for this conversation." });
    const recipientId = conversation.participantIds.find((id) => id !== user.id);
    if (handleRooms.isUserInRoom(recipientId)) return sendJson(response, 409, { error: "This person is in a group call." });
    if (blockBetween(store, user.id, recipientId)) return sendJson(response, 403, { error: "Calling is unavailable because this connection is blocked." });
    const connection = connectionFor(store, user.id, recipientId);
    if (!connection || connection.status !== "accepted") return sendJson(response, 409, { error: "This Bloom connection is no longer active." });
    const recipient = store.users.find((entry) => entry.id === recipientId);
    if (!recipient) return sendJson(response, 404, { error: "Bloom user not found." });
    if (recipient.suspended) return sendJson(response, 403, { error: "This account is currently unavailable for calls." });
    const call = {
      id: randomUUID(),
      conversationId: conversation.id,
      callerId: user.id,
      recipientId,
      type: body.type,
      live: body.type === "live",
      status: "ringing",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      signals: [],
      nextSignalId: 1
    };
    if (handleRooms.isUserInRoom(user.id) || handleRooms.isUserInRoom(recipientId) ||
      activeCallFor(user.id) || activeCallFor(recipientId)) return sendJson(response, 409, { error: "One of the participants is already in a call." });
    activeCalls.set(call.id, call);
    return sendJson(response, 201, {
      call: {
        id: call.id,
        type: call.type,
        status: call.status,
        recipient: { ...userProfile(recipient), presence: getUserPresence(recipient.id) }
      }
    });
  }

  if (segments.length === 4 && segments[1] === "calls" && segments[3] === "signals") {
    expireCalls();
    const call = activeCalls.get(segments[2]);
    if (!call || !callParticipant(call, user.id)) return sendJson(response, 404, { error: "Call not found." });
    if (request.method === "GET") {
      const after = Number(url.searchParams.get("after")) || 0;
      const signals = call.signals.filter((signal) => signal.toUserId === user.id && signal.id > after);
      return sendJson(response, 200, { status: call.status, signals });
    }
    if (request.method === "POST") {
      if (!["ringing", "accepted"].includes(call.status)) return sendJson(response, 409, { error: "This call has already ended." });
      const body = await readJson(request);
      if (!["offer", "answer", "candidate", "control"].includes(body.type)) return sendJson(response, 400, { error: "Call signal type was not accepted." });
      const recipientId = callParticipant(call, user.id);
      if (body.type === "offer" && user.id !== call.callerId) return sendJson(response, 403, { error: "Only the caller can send the call offer." });
      if (body.type === "answer" && (user.id !== call.recipientId || call.status !== "accepted")) return sendJson(response, 403, { error: "Only the accepted recipient can answer this call." });
      if (body.type === "candidate" && call.status !== "accepted" && user.id !== call.callerId) return sendJson(response, 409, { error: "Accept this call before exchanging media candidates." });
      if (body.type === "control" && (!call.live || call.status !== "accepted")) return sendJson(response, 409, { error: "Controls are only available during a live session." });
      const payload = JSON.stringify(body.payload);
      if (!body.payload || payload.length > 100_000) return sendJson(response, 400, { error: "Call signal payload is empty or too large." });
      const signal = { id: call.nextSignalId++, toUserId: recipientId, type: body.type, payload: body.payload };
      call.signals.push(signal);
      return sendJson(response, 201, { ok: true, signalId: signal.id });
    }
  }

  if (segments.length === 4 && segments[1] === "calls" && segments[3] === "status") {
    expireCalls();
    const call = activeCalls.get(segments[2]);
    if (!call || !callParticipant(call, user.id)) return sendJson(response, 404, { error: "Call not found." });
    if (request.method === "GET") return sendJson(response, 200, { status: call.status, type: call.type });
    if (request.method === "PUT") {
      const body = await readJson(request);
      if (body.action === "accept") {
        if (handleRooms.isUserInRoom(user.id)) return sendJson(response, 409, { error: "Leave the group call before accepting another call." });
        if (user.id !== call.recipientId || call.status !== "ringing") return sendJson(response, 409, { error: "This call cannot be accepted." });
        call.status = "accepted";
        call.answeredAt = Date.now();
      } else if (body.action === "decline") {
        if (user.id !== call.recipientId || call.status !== "ringing") return sendJson(response, 409, { error: "This call cannot be declined." });
        call.status = "declined";
      } else if (body.action === "end") {
        if (!["ringing", "accepted"].includes(call.status)) return sendJson(response, 409, { error: "This call has already ended." });
        call.status = "ended";
      } else {
        return sendJson(response, 400, { error: "Choose accept, decline, or end." });
      }
      call.updatedAt = Date.now();
      settleCall(call);
      return sendJson(response, 200, { status: call.status });
    }
  }

  if (request.method === "POST" && url.pathname === "/api/translate") {
    const body = await readJson(request);
    const text = String(body.text || "").trim().slice(0, 500);
    const code = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
    if (!text || !code.test(body.from || "") || !code.test(body.to || "")) return sendJson(response, 400, { error: "Text and two valid language codes are required." });
    const now = Date.now();
    const hits = (translateHits.get(user.id) || []).filter((time) => now - time < 60_000);
    if (hits.length >= 60) return sendJson(response, 429, { error: "Too many translations. Wait a moment." });
    hits.push(now);
    translateHits.set(user.id, hits);
    if (body.from.split("-")[0] === body.to.split("-")[0]) return sendJson(response, 200, { text });
    try {
      const upstream = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(`${body.from}|${body.to}`)}`, { signal: AbortSignal.timeout(7000) });
      const data = await upstream.json();
      const translated = data?.responseData?.translatedText;
      if (Number(data?.responseStatus) !== 200 || !translated) return sendJson(response, 502, { error: "Translation is unavailable right now." });
      const decoded = translated.replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      return sendJson(response, 200, { text: decoded });
    } catch (error) {
      console.error("Translation request failed:", error.cause?.code || error.message);
      return sendJson(response, 502, { error: "The translation service could not be reached from the server." });
    }
  }

  if (request.method === "GET" && url.pathname === "/api/me") {
    return sendJson(response, 200, { user: ownProfile(user), authMode: "phone" });
  }

  if (request.method === "PATCH" && url.pathname === "/api/me") {
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) return sendJson(response, 400, { error: "Invalid profile settings." });
    if ("name" in body && (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 60)) return sendJson(response, 400, { error: "Use a profile name of 1–60 characters." });
    if ("about" in body && (typeof body.about !== "string" || body.about.length > 140)) return sendJson(response, 400, { error: "About information must be at most 140 characters." });
    if ("photo" in body && !validProfilePhoto(body.photo)) return sendJson(response, 400, { error: "Choose a JPEG, PNG or WebP profile photo under 65 KB." });
    if ("settings" in body) {
      const settings = body.settings;
      if (!settings || typeof settings !== "object" || Array.isArray(settings) ||
        !["standard", "large", "extra-large"].includes(settings.textSize) ||
        typeof settings.highContrast !== "boolean" || typeof settings.reduceMotion !== "boolean") {
        return sendJson(response, 400, { error: "Invalid accessibility settings." });
      }
    }
    if ("newPasscode" in body && (typeof body.newPasscode !== "string" || !/^\d{4}$/.test(body.newPasscode) || typeof body.currentPasscode !== "string")) {
      return sendJson(response, 400, { error: "Enter the current passcode and a new 4-digit passcode." });
    }
    if ("newPasscode" in body && !consumeRateLimit(passcodeFailuresForSettings, user.id, 5)) return sendJson(response, 429, { error: "Too many passcode change attempts. Try again later." });
    const result = await updateStore((store) => {
      const account = store.users.find((entry) => entry.id === user.id);
      if ("newPasscode" in body && !passcodeMatches(body.currentPasscode, account.passcode)) return { error: "Incorrect current passcode." };
      if ("name" in body) {
        account.name = body.name.trim();
        account.avatar = account.name.split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
      }
      if ("about" in body) account.about = body.about.trim();
      if ("photo" in body) account.photo = body.photo;
      if ("settings" in body) account.settings = { textSize: body.settings.textSize, highContrast: body.settings.highContrast, reduceMotion: body.settings.reduceMotion };
      if ("newPasscode" in body) {
        account.passcode = hashPasscode(body.newPasscode);
        const currentToken = cookieValue(request, "bloom_session");
        for (const [token, session] of Object.entries(store.sessions)) if (session.userId === user.id && token !== currentToken) delete store.sessions[token];
      }
      return { user: ownProfile(account) };
    });
    return sendJson(response, result.error ? 403 : 200, result);
  }

  if (request.method === "GET" && url.pathname === "/api/admin/users") {
    if (!isAppAdmin(user)) return sendJson(response, 403, { error: "Administrator access is required." });
    const store = await loadStore();
    return sendJson(response, 200, { users: store.users.map((account) => ({ ...userProfile(account), suspended: Boolean(account.suspended), isAdmin: isAppAdmin(account) })) });
  }

  const adminUserMatch = url.pathname.match(/^\/api\/admin\/users\/([^/]+)$/);
  if (request.method === "PATCH" && adminUserMatch) {
    if (!isAppAdmin(user)) return sendJson(response, 403, { error: "Administrator access is required." });
    const body = await readJson(request);
    if (typeof body?.suspended !== "boolean") return sendJson(response, 400, { error: "Specify whether the account should be suspended." });
    const result = await updateStore((store) => {
      const target = store.users.find((account) => account.id === adminUserMatch[1]);
      if (!target) return { status: 404, error: "Account not found." };
      if (isAppAdmin(target)) return { status: 403, error: "Administrator accounts cannot be suspended here." };
      target.suspended = body.suspended;
      if (target.suspended) {
        for (const [token, session] of Object.entries(store.sessions)) if (session.userId === target.id) delete store.sessions[token];
        userPresence.delete(target.id);
        for (const call of activeCalls.values()) {
          if (call.callerId === target.id || call.recipientId === target.id) {
            call.status = "ended";
            call.updatedAt = Date.now();
            settleCall(call);
          }
        }
      }
      return { ok: true };
    });
    return sendJson(response, result.status || 200, result);
  }

  const archiveMatch = url.pathname.match(/^\/api\/chats\/([^/]+)\/archive$/);
  if (request.method === "PUT" && archiveMatch) {
    const body = await readJson(request);
    if (typeof body?.archived !== "boolean") return sendJson(response, 400, { error: "Specify whether to archive this chat." });
    const result = await updateStore((store) => {
      const conversation = getConversation(store, archiveMatch[1], user.id);
      if (!conversation) return { status: 404, error: "Chat not found." };
      conversation.archivedBy ||= {};
      conversation.archivedBy[user.id] = body.archived;
      return { ok: true };
    });
    return sendJson(response, result.status || 200, result);
  }

  if (request.method === "GET" && url.pathname === "/api/chats") {
    const query = (url.searchParams.get("q") || "").trim().toLowerCase();
    const store = await loadStore();
    const chats = store.conversations
      .filter((conversation) => conversation.participantIds.includes(user.id))
      .map((conversation) => chatSummary(store, conversation, user.id))
      .filter((chat) => chat && !chat.blockedByMe && (!query || chat.name.toLowerCase().includes(query) || chat.bloomId.includes(query)))
      .sort((a, b) => b.lastMessageAt - a.lastMessageAt);
    return sendJson(response, 200, { chats });
  }

  if (request.method === "GET" && url.pathname === "/api/requests") {
    const store = await loadStore();
    const requests = store.connections
      .filter((connection) => connection.toUserId === user.id && connection.status === "pending")
      .filter((connection) => !blockBetween(store, connection.fromUserId, connection.toUserId))
      .map((connection) => {
        const requester = store.users.find((entry) => entry.id === connection.fromUserId);
        return requester ? {
          id: connection.id,
          name: requester.name,
          bloomId: requester.bloomId,
          avatar: requester.avatar,
          photo: requester.photo || "",
          color: requester.color
        } : null;
      })
      .filter(Boolean);
    return sendJson(response, 200, { requests });
  }

  if (request.method === "POST" && url.pathname === "/api/connections") {
    const body = await readJson(request);
    const bloomId = typeof body.bloomId === "string" ? body.bloomId.replace(/[ -]/g, "") : "";
    if (!/^\d{11}$/.test(bloomId)) return sendJson(response, 400, { error: "Enter an 11-digit Bloom ID." });
    const result = await updateStore((store) => {
      const recipient = store.users.find((entry) => entry.bloomId === bloomId);
      if (!recipient) return { status: 404, error: "No Bloom account uses that ID." };
      if (recipient.id === user.id) return { status: 400, error: "That is your own Bloom ID." };
      if (blockBetween(store, user.id, recipient.id)) return { status: 403, error: "This account cannot be connected. Review your blocked users first." };
      const existing = connectionFor(store, user.id, recipient.id);
      if (existing?.status === "accepted") return { status: 200, connection: existing, alreadyConnected: true };
      if (existing?.status === "pending") {
        if (existing.toUserId === user.id) {
          existing.status = "accepted";
          const conversation = {
            id: randomUUID(),
            participantIds: [existing.fromUserId, existing.toUserId], readUpTo: {},
            messages: [], disappearingSeconds: store.users.find(account => account.id === connection.fromUserId)?.defaultDisappearingSeconds || 0,
            createdAt: Date.now()
          };
          store.conversations.push(conversation);
          existing.conversationId = conversation.id;
          return { status: 200, connection: existing, alreadyConnected: true };
        }
        return { status: 409, error: "A connection request is already waiting for this person." };
      }
      const connection = { id: randomUUID(), fromUserId: user.id, toUserId: recipient.id, status: "pending", createdAt: Date.now() };
      store.connections.push(connection);
      return { status: 201, connection };
    });
    if (result.error) return sendJson(response, result.status, { error: result.error });
    return sendJson(response, result.status, {
      status: result.connection.status,
      alreadyConnected: Boolean(result.alreadyConnected),
      recipient: userProfile((await loadStore()).users.find((entry) => entry.id === result.connection.toUserId))
    });
  }

  if (request.method === "PUT" && segments.length === 3 && segments[1] === "requests") {
    const body = await readJson(request);
    if (!["accept", "reject"].includes(body.action)) return sendJson(response, 400, { error: "Choose accept or reject." });
    const result = await updateStore((store) => {
      const connection = store.connections.find((entry) =>
        entry.id === segments[2] && entry.toUserId === user.id && entry.status === "pending"
      );
      if (!connection) return { status: 404, error: "Connection request not found." };
      if (blockBetween(store, connection.fromUserId, connection.toUserId)) return { status: 403, error: "This connection is blocked." };
      if (body.action === "reject") {
        connection.status = "rejected";
        return { status: 200 };
      }
      connection.status = "accepted";
      const conversation = {
        id: randomUUID(),
        participantIds: [connection.fromUserId, connection.toUserId], readUpTo: {},
        messages: [],
        createdAt: Date.now()
      };
      store.conversations.push(conversation);
      connection.conversationId = conversation.id;
      return { status: 200, conversationId: conversation.id };
    });
    if (result.error) return sendJson(response, result.status, { error: result.error });
    return sendJson(response, result.status, { ok: true });
  }

  if (segments.length === 4 && segments[1] === "chats" && ["block", "connection"].includes(segments[3])) {
    if (segments[3] === "block" && request.method === "POST") {
      const result = await updateStore((store) => {
        const conversation = getConversation(store, segments[2], user.id);
        if (!conversation) return { status: 404, error: "Conversation not found." };
        if (isSpace(conversation)) return { status: 400, error: "Use group member controls instead of blocking a group." };
        const otherId = conversation.participantIds.find((id) => id !== user.id);
        const connection = connectionFor(store, user.id, otherId);
        if (!connection || connection.status !== "accepted") return { status: 409, error: "This connection is no longer active." };
        const ownBlock = store.blocks.find((block) => block.blockerId === user.id && block.blockedId === otherId);
        if (ownBlock) return { status: 200, alreadyBlocked: true };
        if (blockBetween(store, user.id, otherId)) return { status: 403, error: "This person has already blocked you." };
        store.blocks.push({ id: randomUUID(), blockerId: user.id, blockedId: otherId, createdAt: Date.now() });
        endCallsBetween(user.id, otherId);
        return { status: 200 };
      });
      if (result.error) return sendJson(response, result.status, { error: result.error });
      return sendJson(response, result.status, { ok: true, alreadyBlocked: Boolean(result.alreadyBlocked) });
    }

    if (segments[3] === "connection" && request.method === "DELETE") {
      const result = await updateStore((store) => {
        const conversation = getConversation(store, segments[2], user.id);
        if (!conversation) return { status: 404, error: "Conversation not found." };
        if (isSpace(conversation)) return { status: 400, error: "Leave this group from group details instead." };
        const participantIds = conversation.participantIds;
        endCallsBetween(participantIds[0], participantIds[1]);
        removeAttachmentFiles(conversation);
        store.conversations = store.conversations.filter((item) => item.id !== conversation.id);
        store.connections = store.connections.filter((connection) =>
          !(connection.status === "accepted" &&
            ((connection.fromUserId === participantIds[0] && connection.toUserId === participantIds[1]) ||
             (connection.fromUserId === participantIds[1] && connection.toUserId === participantIds[0])))
        );
        store.blocks = store.blocks.filter((block) =>
          !((block.blockerId === participantIds[0] && block.blockedId === participantIds[1]) ||
            (block.blockerId === participantIds[1] && block.blockedId === participantIds[0]))
        );
        return { status: 200 };
      });
      if (result.error) return sendJson(response, result.status, { error: result.error });
      return sendJson(response, result.status, { ok: true });
    }
  }

  if (request.method === "GET" && url.pathname === "/api/blocks") {
    const store = await loadStore();
    const blockedUsers = store.blocks
      .filter((block) => block.blockerId === user.id)
      .map((block) => {
        const blocked = store.users.find((entry) => entry.id === block.blockedId);
        return blocked ? userProfile(blocked) : null;
      })
      .filter(Boolean);
    return sendJson(response, 200, { users: blockedUsers });
  }

  if (request.method === "DELETE" && segments.length === 3 && segments[1] === "blocks") {
    const result = await updateStore((store) => {
      const index = store.blocks.findIndex((block) => block.blockerId === user.id && block.blockedId === segments[2]);
      if (index < 0) return { status: 404, error: "Blocked user not found." };
      store.blocks.splice(index, 1);
      return { status: 200 };
    });
    if (result.error) return sendJson(response, result.status, { error: result.error });
    return sendJson(response, result.status, { ok: true });
  }

  if (segments.length === 4 && segments[1] === "chats" && segments[3] === "attachments" && request.method === "POST") {
    const store = await loadStore();
    const conversation = getConversation(store, segments[2], user.id);
    if (!conversation) return sendJson(response, 404, { error: "Conversation not found." });
    const otherId = conversation.participantIds.find((id) => id !== user.id);
    if (isSpace(conversation) ? !canPost(conversation, user.id) : blockBetween(store, user.id, otherId)) return sendJson(response, 403, { error: "You cannot post in this conversation." });
    let name = "";
    let caption = "";
    try {
      name = decodeURIComponent(String(request.headers["x-file-name"] || "")).replace(/[\\/\0]/g, "_").trim().slice(0, 120);
      caption = decodeURIComponent(String(request.headers["x-caption"] || "")).trim();
    } catch {
      return sendJson(response, 400, { error: "File name was not valid." });
    }
    if (caption.length > 1000) return sendJson(response, 400, { error: "File captions must be 1,000 characters or fewer." });
    const mime = path.extname(name).toLowerCase() === ".webm" && request.headers["x-file-kind"] === "video" ? "video/webm" : ATTACHMENT_TYPES[path.extname(name).toLowerCase()];
    const mediaKind = request.headers["x-media-kind"];
    if (mediaKind && (!["sticker", "gif"].includes(mediaKind) || !INLINE_IMAGE_TYPES.has(mime) || (mediaKind === "gif" && mime !== "image/gif"))) {
      return sendJson(response, 400, { error: "Stickers must be images and GIFs must be GIF files." });
    }
    if (!name || !mime) return sendJson(response, 415, { error: "This file type is not supported. Send images, audio, PDFs, Office documents, text or zip files." });
    const messageId = randomUUID();
    await fs.mkdir(UPLOAD_DIR, { recursive: true });
    const filePath = path.join(UPLOAD_DIR, messageId);
    const upload = await writeRawBodyToFile(request, filePath, MAX_ATTACHMENT_BYTES);
    if (!upload.size) {
      await fs.rm(filePath, { force: true });
      return sendJson(response, 400, { error: "That file is empty." });
    }
    if (!looksLikeImage(mime, upload.signature)) {
      await fs.rm(filePath, { force: true });
      return sendJson(response, 415, { error: "That image file looks damaged or is the wrong type." });
    }
    const message = { id: messageId, text: caption, senderId: user.id, timestamp: Date.now(), attachment: { name, size: upload.size, mime, ...(mediaKind ? { kind: mediaKind } : {}) } };
    try {
      await updateStore((current) => {
        const target = getConversation(current, segments[2], user.id);
        if (!target) {
          const error = new Error("Conversation not found.");
          error.status = 404;
          throw error;
        }
        if (isSpace(target) && !canPost(target, user.id)) throw Object.assign(new Error("Only announcement admins can post."), { status: 403 });
        if (!isSpace(target) && blockBetween(current, user.id, otherId)) throw Object.assign(new Error("This person is blocked."), { status: 403 });
        const replyId = request.headers["x-reply-to"];
        if (replyId) {
          const quoted = target.messages.find(item => item.id === replyId && visibleMessage(item, user.id) && !item.deletedAt);
          if (!quoted) throw Object.assign(new Error("The replied-to message is unavailable."), { status: 400 });
          message.replyTo = { id: quoted.id };
        }
        applyMessagePolicy(message, target);
        target.messages.push(message);
        applyBusinessAutomation(current, target, message);
      });
    } catch (error) {
      await fs.rm(path.join(UPLOAD_DIR, message.id), { force: true }).catch(() => {});
      throw error;
    }
    return sendJson(response, 201, { message: { ...message, attachment: attachmentSummary(message), sentByMe: true } });
  }

  if (segments.length === 5 && segments[1] === "chats" && segments[3] === "attachments" && request.method === "GET") {
    const store = await loadStore();
    const conversation = getConversation(store, segments[2], user.id);
    const message = conversation?.messages.find((entry) => entry.id === segments[4] && entry.attachment && visibleMessage(entry, user.id));
    if (!message) return sendJson(response, 404, { error: "Attachment not found." });
    let bytes;
    try {
      bytes = await fs.readFile(path.join(UPLOAD_DIR, message.id));
    } catch {
      return sendJson(response, 404, { error: "Attachment is no longer available." });
    }
    const inline = (INLINE_IMAGE_TYPES.has(message.attachment.mime) || INLINE_AUDIO_TYPES.has(message.attachment.mime) || INLINE_VIDEO_TYPES.has(message.attachment.mime)) && url.searchParams.get("download") !== "1";
    const headers = {
      "Content-Type": inline ? message.attachment.mime : "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(message.attachment.name)}`,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store"
    };
    const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range || "");
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : Math.max(bytes.length - Number(range[2]), 0);
      let end = range[1] && range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
      if (start > end || start >= bytes.length) {
        response.writeHead(416, { "Content-Range": `bytes */${bytes.length}` });
        return response.end();
      }
      response.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${bytes.length}`, "Content-Length": end - start + 1 });
      return response.end(bytes.subarray(start, end + 1));
    }
    response.writeHead(200, { ...headers, "Content-Length": bytes.length });
    return response.end(bytes);
  }

  if (segments.length === 4 && segments[1] === "chats" && segments[3] === "messages") {
    const store = await loadStore();
    const conversation = getConversation(store, segments[2], user.id);
    if (!conversation) return sendJson(response, 404, { error: "Conversation not found." });
    if (request.method === "GET") {
      const otherId = conversation.participantIds.find((id) => id !== user.id);
      const otherReadUpTo = Math.min(...conversation.participantIds.filter((id) => id !== user.id).map((id) => conversation.readUpTo?.[id] || 0));
      if (url.searchParams.get("markRead") === "1") {
        const latestIncoming = conversation.messages.filter((message) => message.senderId !== user.id).at(-1)?.timestamp || 0;
        if (latestIncoming > (conversation.readUpTo?.[user.id] || 0)) {
          await updateStore((current) => {
            const target = getConversation(current, segments[2], user.id);
            if (!target) return;
            target.readUpTo = { ...target.readUpTo, [user.id]: Date.now() };
          });
        }
      }
      const messages = conversation.messages.filter(message => visibleMessage(message, user.id)).map((message) => ({
        id: message.id,
        text: message.text,
        senderId: message.senderId,
        sender: userProfile(store.users.find((account) => account.id === message.senderId) || { id: message.senderId, name: "Former member", avatar: "?", color: "green" }),
        contact: message.contact || null,
        giphy: message.giphy || null,
        deletedAt: message.deletedAt || null,
        expiresAt: message.expiresAt || null,
        system: Boolean(message.system),
        forwarded: Boolean(message.forwarded),
        canDeleteEveryone: message.senderId === user.id || Boolean(conversation.adminIds?.includes(user.id)),
        replyTo: message.replyTo ? (() => {
          const original = conversation.messages.find(item => item.id === message.replyTo.id && visibleMessage(item, user.id));
          return original ? replySummary(original) : { id: message.replyTo.id, text: "Original message unavailable" };
        })() : null,
        sentByMe: message.senderId === user.id,
        automated: Boolean(message.automated),
        seen: message.senderId === user.id && message.timestamp <= otherReadUpTo,
        attachment: attachmentSummary(message),
        timestamp: message.timestamp
      }));
      return sendJson(response, 200, { messages });
    }
    if (request.method === "POST") {
      const body = await readJson(request);
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (body.giphy && !validGiphy(body.giphy)) return sendJson(response, 400, { error: "Invalid GIPHY reference." });
      const giphy = body.giphy ? { id: body.giphy.id, type: body.giphy.type } : null;
      let contact = null;
      if (body.contactBloomId) {
        const account = store.users.find((entry) => entry.bloomId === body.contactBloomId && !entry.suspended);
        const connected = account?.id === user.id || (account && connectionFor(store, user.id, account.id)?.status === "accepted");
        if (!account || !connected || blockBetween(store, user.id, account.id)) return sendJson(response, 403, { error: "Only share your own profile or a connected contact." });
        contact = { name: account.name, bloomId: account.bloomId };
      }
      if (!text && !contact && !giphy) return sendJson(response, 400, { error: "Message cannot be empty." });
      if (text.length > 4000) return sendJson(response, 400, { error: "Messages must be 4,000 characters or fewer." });
      const otherId = conversation.participantIds.find((id) => id !== user.id);
      if (isSpace(conversation) ? !canPost(conversation, user.id) : blockBetween(store, user.id, otherId)) return sendJson(response, 403, { error: "You cannot post in this conversation." });
      const message = { id: randomUUID(), text, senderId: user.id, timestamp: Date.now(), ...(contact ? { contact } : {}), ...(giphy ? { giphy } : {}) };
      await updateStore((current) => {
        const target = getConversation(current, segments[2], user.id);
        if (!target) {
          const error = new Error("Conversation not found.");
          error.status = 404;
          throw error;
        }
        if (isSpace(target) && !canPost(target, user.id)) throw Object.assign(new Error("Only announcement admins can post."), { status: 403 });
        if (!isSpace(target) && blockBetween(current, user.id, otherId)) throw Object.assign(new Error("This person is blocked."), { status: 403 });
        if (body.replyTo) {
          const original = target.messages.find(item => item.id === body.replyTo && visibleMessage(item, user.id) && !item.deletedAt);
          if (!original) throw Object.assign(new Error("Original message is unavailable."), { status: 400 });
          message.replyTo = { id: original.id };
        }
        applyMessagePolicy(message, target);
        target.messages.push(message);
        applyBusinessAutomation(current, target, message);
      });
      return sendJson(response, 201, { message: { ...message, sentByMe: true } });
    }
  }

  return sendJson(response, 404, { error: "API route not found." });
}

function handleGoogleAuth(response) {
  return redirect(response, "/app?authError=phone");
}

const ROUTES = { "/": "index.html", "/app": "app.html", "/privacy": "privacy.html", "/terms": "terms.html" };

async function serveStatic(request, response, pathname) {
  let requestedPath;
  try {
    requestedPath = ROUTES[pathname] || decodeURIComponent(pathname).replace(/^\/+/, "");
  } catch {
    response.writeHead(400);
    return response.end("Bad request");
  }
  const filePath = path.resolve(PUBLIC_DIR, requestedPath);
  if (!filePath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    response.writeHead(403);
    return response.end("Forbidden");
  }
  try {
    const content = await fs.readFile(filePath);
    const extension = path.extname(filePath);
    const compressible = content.length >= 1024 && COMPRESSIBLE_EXTENSIONS.has(extension);
    const acceptsGzip = (request.headers["accept-encoding"] || "").split(",").some((entry) => {
      const [encoding, ...parameters] = entry.trim().toLowerCase().split(";");
      if (encoding !== "gzip") return false;
      const quality = parameters.find((parameter) => parameter.trim().startsWith("q="));
      return !quality || Number(quality.trim().slice(2)) > 0;
    });
    const gzip = compressible && acceptsGzip;
    const etag = content.length <= 1024 * 1024
      ? `"${createHash("sha256").update(content).digest("hex")}${gzip ? "-gzip" : ""}"`
      : null;
    const cacheControl = pathname.startsWith("/models/") ? "public, max-age=604800" : "no-cache";
    const headers = {
      "Content-Type": MIME_TYPES[extension] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Cache-Control": cacheControl,
      Vary: "Accept-Encoding",
      ...(etag ? { ETag: etag } : {}),
      ...(gzip ? { "Content-Encoding": "gzip" } : {}),
      ...(pathname === "/app" ? { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "credentialless" } : {}),
      ...(pathname === "/whisper-worker.js" ? { "Cross-Origin-Embedder-Policy": "credentialless", "Cross-Origin-Resource-Policy": "same-origin" } : {})
    };
    const ifNoneMatch = request.headers["if-none-match"];
    if (etag && ifNoneMatch && ifNoneMatch.split(",").some((value) => value.trim() === "*" || value.trim() === etag)) {
      response.writeHead(304, headers);
      return response.end();
    }
    response.writeHead(200, headers);
    response.end(request.method === "HEAD" ? undefined : gzip ? zlib.gzipSync(content, { level: zlib.constants.Z_BEST_SPEED }) : content);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "EISDIR") throw error;
    response.writeHead(404);
    response.end("Not found");
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, BASE_URL);
    if (url.pathname === "/healthz" && (request.method === "GET" || request.method === "HEAD")) {
      response.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(request.method === "HEAD" ? undefined : JSON.stringify({ status: "ok" }));
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
      return;
    }
    if (url.pathname.startsWith("/auth/")) {
      handleGoogleAuth(response);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" });
      response.end("Method not allowed");
      return;
    }
    await serveStatic(request, response, url.pathname);
  } catch (error) {
    console.error("Request failed:", error);
    if (!response.headersSent) sendJson(response, error.status || 500, { error: error.status ? error.message : "The server could not complete the request." });
    else response.end();
  }
});

server.requestTimeout = 30 * 60 * 1000;
server.listen(PORT, HOST, async () => {
  console.log(`Bloom is running at ${BASE_URL}`);
});
let pruningMessages = false;
setInterval(async () => {
  if (pruningMessages) return;
  pruningMessages = true;
  try { await handleMessageTools.cleanup(); }
  catch (error) { console.error("Could not remove expired message media:", error); }
  finally { pruningMessages = false; }
}, 60000).unref();
