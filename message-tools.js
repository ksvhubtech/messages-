const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const TIMERS = [0, 86400, 604800, 7776000];
function visibleMessage(message, userId, now = Date.now()) {
  return !message.hiddenFor?.includes(userId) && (!message.expiresAt || message.expiresAt > now);
}
function replySummary(message) {
  return { id: message.id, senderId: message.senderId, text: message.deletedAt ? "Message deleted" :
    (message.text || message.attachment?.name || (message.giphy ? "GIPHY media" : message.contact?.name) || "Message").slice(0, 180) };
}
function applyMessagePolicy(message, conversation) {
  if (conversation.disappearingSeconds) message.expiresAt = message.timestamp + conversation.disappearingSeconds * 1000;
  return message;
}

function createMessageTools({ loadStore, updateStore, sendJson, readJson, getConversation, canPost, uploadDir, onIncoming }) {
  const allowed = (store, chat, userId) => {
    if (chat.kind === "group" || chat.kind === "announcement") return canPost(chat, userId);
    return !store.blocks.some(block => chat.participantIds.includes(block.blockerId) && chat.participantIds.includes(block.blockedId));
  };
  async function cleanup() {
    const files = await updateStore(store => {
      const expired = [];
      store.statuses = (store.statuses || []).filter(status => {
        if (status.expiresAt > Date.now()) return true;
        if (status.file) expired.push(status.id);
        return false;
      });
      for (const chat of store.conversations) {
        const expiredIds = new Set(chat.messages.filter(message => message.expiresAt && message.expiresAt <= Date.now()).map(message => message.id));
        for (const message of chat.messages) if (expiredIds.has(message.replyTo?.id)) message.replyTo = { id: message.replyTo.id };
        chat.messages = chat.messages.filter(message => {
          if (!message.expiresAt || message.expiresAt > Date.now()) return true;
          if (message.attachment) expired.push(message.id);
          return false;
        });
      }
      return expired;
    });
    for (const id of files) await fs.rm(path.join(uploadDir, id), { force: true });
  }
  const handle = async (request, response, url, user) => {
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/api/media-settings") {
      if (request.method === "GET") {
        const account = (await loadStore()).users.find(item => item.id === user.id);
        sendJson(response, 200, { settings: account.mediaSettings || { images: "auto", video: "manual", audio: "manual", giphy: "manual" },
          defaultDisappearingSeconds: account.defaultDisappearingSeconds || 0 });
      } else if (request.method === "PUT") {
        const body = await readJson(request);
        if (!body.settings || !["images", "video", "audio", "giphy"].every(key => ["auto", "manual"].includes(body.settings[key])) ||
          !TIMERS.includes(body.defaultDisappearingSeconds)) {
          sendJson(response, 400, { error: "Choose automatic/manual media loading and a supported timer." }); return true;
        }
        await updateStore(store => {
          const account = store.users.find(item => item.id === user.id);
          account.mediaSettings = Object.fromEntries(["images", "video", "audio", "giphy"].map(key => [key, body.settings[key]]));
          account.defaultDisappearingSeconds = body.defaultDisappearingSeconds;
        });
        sendJson(response, 200, { ok: true });
      } else sendJson(response, 405, { error: "Method not supported." });
      return true;
    }
    if (url.pathname === "/api/storage" && request.method === "GET") {
      const store = await loadStore();
      const chats = store.conversations.filter(chat => chat.participantIds.includes(user.id));
      const files = chats.flatMap(chat => chat.messages.filter(message => visibleMessage(message, user.id) && message.attachment).map(message => ({
        chatId: chat.id, messageId: message.id, chatName: chat.name || store.users.find(item => item.id === chat.participantIds.find(id => id !== user.id))?.name || "Chat",
        name: message.attachment.name, size: message.attachment.size, mime: message.attachment.mime,
        timestamp: message.timestamp, canDeleteEveryone: message.senderId === user.id || Boolean(chat.adminIds?.includes(user.id))
      }))).sort((a, b) => b.size - a.size);
      sendJson(response, 200, { totalBytes: files.reduce((total, file) => total + file.size, 0), files,
        chats: chats.map(chat => ({ id: chat.id, bytes: files.filter(file => file.chatId === chat.id).reduce((sum, file) => sum + file.size, 0) })) });
      return true;
    }
    if (parts[0] !== "api" || parts[1] !== "chats") return false;
    if (parts.length === 4 && parts[3] === "disappearing") {
      if (request.method !== "PUT") { sendJson(response, 405, { error: "Use PUT to change the timer." }); return true; }
      const body = await readJson(request);
      if (!TIMERS.includes(body.seconds)) { sendJson(response, 400, { error: "Choose Off, 24 hours, 7 days or 90 days." }); return true; }
      await updateStore(store => {
        const chat = getConversation(store, parts[2], user.id);
        if (!chat) throw Object.assign(new Error("Conversation not found."), { status: 404 });
        if (!allowed(store, chat, user.id) || ((chat.kind === "group" || chat.kind === "announcement") && !chat.adminIds.includes(user.id))) {
          throw Object.assign(new Error("Only group administrators can change this timer."), { status: 403 });
        }
        chat.disappearingSeconds = body.seconds;
        chat.messages.push({ id: randomUUID(), text: `${user.name} turned disappearing messages ${body.seconds ? `on (${body.seconds / 86400} days)` : "off"}. This applies only to new messages.`,
          senderId: user.id, timestamp: Date.now(), system: true });
      });
      sendJson(response, 200, { ok: true }); return true;
    }
    if (parts.length === 4 && parts[3] === "message-actions" && request.method === "POST") {
      const body = await readJson(request);
      if (!["delete-me", "delete-everyone", "forward"].includes(body.action) || !Array.isArray(body.ids) || !body.ids.length ||
        body.ids.length > 50 || body.ids.some(id => typeof id !== "string") || new Set(body.ids).size !== body.ids.length) {
        sendJson(response, 400, { error: "Select 1 to 50 distinct messages and an available action." }); return true;
      }
      const createdFiles = [];
      const removedFiles = [];
      try {
        await updateStore(async store => {
          const chat = getConversation(store, parts[2], user.id);
          if (!chat) throw Object.assign(new Error("Conversation not found."), { status: 404 });
          const messages = body.ids.map(id => chat.messages.find(message => message.id === id && visibleMessage(message, user.id)));
          if (messages.some(message => !message || message.system)) throw Object.assign(new Error("One or more messages are no longer available."), { status: 404 });
          if (body.action === "delete-everyone") {
            if (messages.some(message => message.senderId !== user.id && !chat.adminIds?.includes(user.id))) {
              throw Object.assign(new Error("Only the sender or a group administrator can delete for everyone."), { status: 403 });
            }
            for (const message of messages) {
              if (message.attachment) removedFiles.push(message.id);
              message.deletedAt = Date.now();
              message.text = "";
              for (const key of ["attachment", "giphy", "contact", "replyTo"]) delete message[key];
            }
            for (const message of chat.messages) if (body.ids.includes(message.replyTo?.id)) message.replyTo = { id: message.replyTo.id };
          } else if (body.action === "delete-me") {
            for (const message of messages) message.hiddenFor = [...new Set([...(message.hiddenFor || []), user.id])];
          } else {
            const target = getConversation(store, body.targetId, user.id);
            if (!target || !allowed(store, target, user.id)) throw Object.assign(new Error("You cannot forward to this conversation."), { status: 403 });
            if (messages.some(message => message.deletedAt)) throw Object.assign(new Error("Deleted messages cannot be forwarded."), { status: 400 });
            for (const message of messages) {
              const copy = applyMessagePolicy({ id: randomUUID(), text: message.text, senderId: user.id, timestamp: Date.now(), forwarded: true,
                ...(message.contact ? { contact: message.contact } : {}), ...(message.giphy ? { giphy: message.giphy } : {}),
                ...(message.attachment ? { attachment: { ...message.attachment } } : {}) }, target);
              if (copy.attachment) {
                await fs.copyFile(path.join(uploadDir, message.id), path.join(uploadDir, copy.id));
                createdFiles.push(copy.id);
              }
              target.messages.push(copy);
              if (onIncoming) onIncoming(store, target, copy);
            }
          }
        });
      } catch (error) {
        for (const id of createdFiles) await fs.rm(path.join(uploadDir, id), { force: true });
        throw error;
      }
      for (const id of removedFiles) await fs.rm(path.join(uploadDir, id), { force: true });
      sendJson(response, 200, { ok: true }); return true;
    }
    return false;
  };
  handle.cleanup = cleanup;
  return handle;
}
module.exports = { createMessageTools, visibleMessage, replySummary, applyMessagePolicy };
