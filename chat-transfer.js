const fs = require("node:fs/promises");
const path = require("node:path");
const { randomBytes, createHmac, timingSafeEqual } = require("node:crypto");
const { visibleMessage, replySummary } = require("./message-tools");

const MAX_TRANSFER_BYTES = 30 * 1024 * 1024;
const MAX_MEDIA_BYTES = 18 * 1024 * 1024;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const safeId = value => typeof value === "string" && /^[a-f0-9-]+$/.test(value);

function createChatTransfer(deps) {
  const { dataDir, uploadDir, loadStore, updateStore, readRawBody, sendJson, getConversation } = deps;
  let keyPromise;
  async function key() {
    if (!keyPromise) keyPromise = (async () => {
      await fs.mkdir(dataDir, { recursive: true });
      const file = path.join(dataDir, "transfer-key");
      try { await fs.writeFile(file, randomBytes(32), { flag: "wx", mode: 0o600 }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
      const bytes = await fs.readFile(file);
      if (bytes.length !== 32) throw fail("Backup signing key is unavailable.", 503);
      return bytes;
    })().catch(error => { keyPromise = null; throw error; });
    return keyPromise;
  }
  const sign = async payload => createHmac("sha256", await key()).update(payload).digest();
  async function exportBackup(user, { chatId, includeMedia = true } = {}) {
    const store = await loadStore();
    const chats = store.conversations.filter(chat => chat.participantIds.includes(user.id) && (!chatId || chat.id === chatId));
    if (chatId && !chats.length) throw fail("Conversation not found.", 404);
    const files = Object.create(null);
    let total = 0;
    const conversations = [];
    for (const chat of chats) {
      const messages = [];
      for (const originalMessage of chat.messages.filter(message => visibleMessage(message, user.id))) {
        let message = originalMessage;
        if (message.replyTo) {
          const original = chat.messages.find(item => item.id === message.replyTo.id && visibleMessage(item, user.id));
          message = { ...message, replyTo: original ? replySummary(original) : { id: message.replyTo.id, text: "Original message unavailable" } };
        }
        messages.push(message);
        if (!includeMedia || !message.attachment || message.deletedAt || files[message.id]) continue;
        if (!safeId(message.id)) throw fail("Invalid media identifier.");
        const file = path.join(uploadDir, message.id);
        if ((await fs.stat(file)).size + total > MAX_MEDIA_BYTES) throw fail("Backup exceeds the 18 MB media limit.", 413);
        const bytes = await fs.readFile(file);
        total += bytes.length;
        if (total > MAX_MEDIA_BYTES) throw fail("Backup exceeds the 18 MB media limit.", 413);
        files[message.id] = bytes.toString("base64");
      }
      conversations.push({ id: chat.id, messages, archived: Boolean(chat.archivedBy?.[user.id]), appearance: chat.appearanceBy?.[user.id] || null });
    }
    const payload = JSON.stringify({ version: 1, ownerId: user.id, createdAt: Date.now(), includeMedia, conversations, files });
    const envelope = { format: "bloom-transfer-v1", payload, signature: (await sign(payload)).toString("hex") };
    if (Buffer.byteLength(JSON.stringify(envelope)) > MAX_TRANSFER_BYTES) throw fail("Backup exceeds the 30 MB JSON limit.", 413);
    return envelope;
  }
  async function validate(envelope, user) {
    if (!envelope || envelope.format !== "bloom-transfer-v1" || typeof envelope.payload !== "string" ||
        typeof envelope.signature !== "string" || !/^[a-f0-9]{64}$/.test(envelope.signature)) throw fail("This is not a supported Bloom backup.");
    if (Buffer.byteLength(JSON.stringify(envelope)) > MAX_TRANSFER_BYTES) throw fail("Backup exceeds the 30 MB JSON limit.", 413);
    if (!timingSafeEqual(await sign(envelope.payload), Buffer.from(envelope.signature, "hex"))) throw fail("Backup is corrupt, changed, or belongs to a different Bloom server.", 403);
    let backup;
    try { backup = JSON.parse(envelope.payload); } catch { throw fail("Backup data is corrupt."); }
    if (backup.ownerId !== user.id) throw fail("Sign in to the account that created this backup.", 403);
    if (backup.version !== 1 || !Number.isFinite(backup.createdAt) || !Array.isArray(backup.conversations) ||
        !backup.files || typeof backup.files !== "object" || Array.isArray(backup.files)) throw fail("Backup data is incompatible or corrupt.");
    let mediaBytes = 0;
    for (const [id, value] of Object.entries(backup.files)) {
      if (!safeId(id) || typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw fail("Backup media is corrupt.");
      mediaBytes += Buffer.byteLength(value, "base64");
      if (mediaBytes > MAX_MEDIA_BYTES) throw fail("Backup exceeds the 18 MB media limit.", 413);
    }
    const ids = new Set();
    const chats = new Set();
    for (const entry of backup.conversations) {
      if (!entry || typeof entry.id !== "string" || chats.has(entry.id) || !Array.isArray(entry.messages)) throw fail("Backup conversations are corrupt.");
      chats.add(entry.id);
      for (const message of entry.messages) {
        if (!message || typeof message.id !== "string" || ids.has(message.id) || !Number.isFinite(message.timestamp) ||
            (message.hiddenFor && !Array.isArray(message.hiddenFor))) throw fail("Backup messages are corrupt.");
        ids.add(message.id);
        if (message.attachment && (!safeId(message.id) || (!message.deletedAt && backup.includeMedia !== false && !Object.hasOwn(backup.files, message.id)))) throw fail("Backup media is incomplete.");
      }
    }
    return backup;
  }
  async function restore(envelope, user) {
    const backup = await validate(envelope, user);
    let restored = 0;
    let skipped = 0;
    await updateStore(async store => {
      const allIds = new Set(store.conversations.flatMap(chat => chat.messages.map(message => message.id)));
      for (const entry of backup.conversations) {
        const chat = getConversation(store, entry.id, user.id);
        if (!chat) { skipped += entry.messages.length; continue; }
        for (const message of entry.messages) {
          if (!visibleMessage(message, user.id)) { skipped++; continue; }
          const existing = chat.messages.find(current => current.id === message.id);
          if (!allIds.has(message.id)) {
            if (message.attachment && !message.deletedAt && Object.hasOwn(backup.files, message.id)) {
              await fs.mkdir(uploadDir, { recursive: true });
              try { await fs.writeFile(path.join(uploadDir, message.id), Buffer.from(backup.files[message.id], "base64"), { flag: "wx", mode: 0o600 }); }
              catch (error) { if (error.code !== "EEXIST") throw error; }
            }
            chat.messages.push(message); allIds.add(message.id); restored++;
          } else {
            skipped++;
            if (existing?.attachment && !existing.deletedAt && visibleMessage(existing, user.id) && Object.hasOwn(backup.files, message.id)) {
              await fs.mkdir(uploadDir, { recursive: true });
              try { await fs.writeFile(path.join(uploadDir, message.id), Buffer.from(backup.files[message.id], "base64"), { flag: "wx", mode: 0o600 }); }
              catch (error) { if (error.code !== "EEXIST") throw error; }
            }
          }
        }
        chat.messages.sort((a, b) => a.timestamp - b.timestamp);
        // Existing preferences win, just as existing messages do.
        chat.archivedBy ||= {};
        if (!Object.hasOwn(chat.archivedBy, user.id)) chat.archivedBy[user.id] = Boolean(entry.archived);
        if (entry.appearance && !Object.hasOwn(chat.appearanceBy || {}, user.id)) {
          chat.appearanceBy ||= {}; chat.appearanceBy[user.id] = entry.appearance;
        }
      }
    });
    return { restored, skipped };
  }
  const transfer = { exportBackup, validate, restore, sign };
  const vault = require("./backup-vault").createBackupVault({ ...deps, transfer });
  const handle = async (request, response, url, user) => {
    if (await vault(request, response, url, user)) return true;
    if (url.pathname !== "/api/chat-transfer") return false;
    if (!user) { sendJson(response, 401, { error: "Sign in first." }); return true; }
    if (request.method === "GET") {
      const backup = await exportBackup(user, { chatId: url.searchParams.get("chatId"), includeMedia: url.searchParams.get("media") !== "false" });
      response.writeHead(200, { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="bloom-backup.json"', "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      response.end(JSON.stringify(backup)); return true;
    }
    if (request.method === "POST") {
      let envelope;
      try { envelope = JSON.parse((await readRawBody(request, MAX_TRANSFER_BYTES * 2)).toString("utf8")); }
      catch (error) { if (error.status) throw error; throw fail("Choose a valid Bloom backup file."); }
      sendJson(response, 200, await restore(envelope, user)); return true;
    }
    sendJson(response, 405, { error: "Use GET to export or POST to restore a backup." }); return true;
  };
  Object.assign(handle, transfer, { start: vault.start, stop: vault.stop, vault });
  return handle;
}

module.exports = { createChatTransfer, MAX_TRANSFER_BYTES, MAX_MEDIA_BYTES };
