const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { visibleMessage, applyMessagePolicy } = require("./message-tools");

const reasons = ["spam", "harassment", "scam", "impersonation", "abuse", "other"];
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
function text(value, max, label, required = false) {
  if (typeof value !== "string" || value.trim().length > max || (required && !value.trim())) fail(`${label} ${required ? "is required and " : ""}must be ${max} characters or fewer.`);
  return value.trim();
}
function website(value) {
  const result = text(value, 500, "Website");
  if (!result) return "";
  let url;
  try { url = new URL(result); } catch { fail("Enter a complete https:// website address."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) fail("Use a public http:// or https:// website address.");
  return url.href;
}
function localTime(timeZone, timestamp = Date.now()) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(timestamp);
  } catch { fail("Choose a valid IANA time zone, such as Asia/Kolkata."); }
  const value = name => parts.find(part => part.type === name).value;
  return { day: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(value("weekday")), time: `${value("hour")}:${value("minute")}` };
}
function isOpen(business, now = Date.now()) {
  const { day, time } = localTime(business.timeZone, now);
  return business.days.includes(day) && time >= business.opens && time < business.closes;
}
function applyBusinessAutomation(store, chat, incoming) {
  if ((chat.kind && chat.kind !== "direct") || chat.participantIds.length !== 2 || incoming.automated || incoming.broadcast) return;
  const ownerId = chat.participantIds.find(id => id !== incoming.senderId);
  const owner = store.users.find(user => user.id === ownerId && !user.suspended);
  if (!owner?.business?.enabled || store.blocks.some(block =>
    [incoming.senderId, ownerId].includes(block.blockerId) && [incoming.senderId, ownerId].includes(block.blockedId))) return;
  const config = owner.businessAutomation;
  if (!config) return;
  const now = incoming.timestamp;
  const priorIncoming = chat.messages.filter(message => message.id !== incoming.id && message.senderId === incoming.senderId && !message.automated && !message.broadcast);
  const recentAuto = chat.messages.some(message => message.senderId === ownerId && message.automated && message.timestamp > now - 86400000);
  let reply = "";
  if (config.awayEnabled && !isOpen(owner.business, now) && !recentAuto) reply = config.away;
  else if (config.greetingEnabled && (!priorIncoming.length || priorIncoming.reduce((latest, message) => Math.max(latest, message.timestamp), 0) < now - 14 * 86400000) && !recentAuto) reply = config.greeting;
  if (!reply) return;
  const message = { id: randomUUID(), senderId: ownerId, text: reply.replace(/\{name\}/g, () => store.users.find(user => user.id === incoming.senderId)?.name || "there"),
    timestamp: now + 1, automated: true };
  applyMessagePolicy(message, chat);
  chat.messages.push(message);
}

function createBusinessTools({ loadStore, updateStore, readJson, sendJson, userProfile, getConversation, blockBetween, validProfilePhoto, isAppAdmin, endCallsBetween, uploadDir }) {
  function connected(store, first, second) {
    return store.connections.some(item => item.status === "accepted" &&
      ((item.fromUserId === first && item.toUserId === second) || (item.toUserId === first && item.fromUserId === second)));
  }
  function requireBusiness(account) {
    if (!account?.business?.enabled) fail("Enable your business profile first.", 409);
  }
  function allowedPeer(store, owner, id) {
    const peer = store.users.find(item => item.id === id && !item.suspended);
    if (!peer || !connected(store, owner, id) || blockBetween(store, owner, id)) fail("This contact is no longer available.", 403);
    return peer;
  }
  const summary = report => ({ id: report.id, reason: report.reason, createdAt: report.createdAt, status: report.status, updatedAt: report.updatedAt, targetName: report.targetName });
  return async function handle(request, response, url, user) {
    const route = url.pathname;
    if (!route.startsWith("/api/business") && route !== "/api/reports" && !route.startsWith("/api/admin/reports")) return false;
    let result;
    let status = 200;
    const body = ["POST", "PUT", "PATCH"].includes(request.method) ? await readJson(request) : null;
    if (route === "/api/business" && request.method === "GET") {
      const store = await loadStore();
      const owner = store.users.find(item => item.id === user.id);
      const recipients = store.users.filter(peer => peer.id !== user.id && !peer.suspended && connected(store, user.id, peer.id) && !blockBetween(store, user.id, peer.id)).map(peer => ({
        ...userProfile(peer), optedIn: store.businessConsents.some(item => item.businessId === user.id && item.customerId === peer.id && item.enabled)
      }));
      result = { profile: owner.business || null, products: owner.products || [], automation: owner.businessAutomation || { greetingEnabled: false, awayEnabled: false, greeting: "", away: "" },
        replies: owner.quickReplies || [], recipients, lists: store.broadcastLists.filter(item => item.ownerId === user.id),
        broadcasts: store.broadcasts.filter(item => item.ownerId === user.id).slice(-30).reverse() };
    } else if (route === "/api/business" && request.method === "PUT") {
      if (typeof body.enabled !== "boolean") fail("Choose whether the business profile is enabled.");
      const profile = {
        enabled: body.enabled === true, name: text(body.name, 80, "Business name", body.enabled === true),
        description: text(body.description, 1000, "Description"), category: text(body.category, 60, "Category"),
        address: text(body.address, 300, "Location"), email: text(body.email, 150, "Email"),
        phone: text(body.phone, 40, "Business phone"), website: website(body.website),
        photo: body.photo, timeZone: text(body.timeZone, 80, "Time zone", true), opens: body.opens, closes: body.closes, days: body.days
      };
      if (!validProfilePhoto(profile.photo)) fail("Choose a valid business photo under 90 KB.");
      if (profile.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email)) fail("Enter a valid contact email.");
      localTime(profile.timeZone);
      if (![profile.opens, profile.closes].every(value => typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)) || profile.opens >= profile.closes) fail("Closing time must be after opening time. Overnight hours are not supported.");
      if (!Array.isArray(profile.days) || !profile.days.length || profile.days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) fail("Select at least one valid working day.");
      await updateStore(store => { store.users.find(item => item.id === user.id).business = profile; });
      result = { profile };
    } else if (/^\/api\/business\/people\/[^/]+$/.test(route) && request.method === "GET") {
      const store = await loadStore();
      const id = route.split("/").at(-1);
      const peer = id === user.id ? store.users.find(item => item.id === id) : allowedPeer(store, user.id, id);
      requireBusiness(peer);
      result = { user: userProfile(peer), profile: peer.business, products: peer.products || [], openNow: isOpen(peer.business),
        consent: store.businessConsents.some(item => item.businessId === id && item.customerId === user.id && item.enabled) };
    } else if (/^\/api\/business\/people\/[^/]+\/consent$/.test(route) && request.method === "PUT") {
      if (typeof body.enabled !== "boolean") fail("Choose whether to receive broadcasts.");
      const id = route.split("/")[4];
      await updateStore(store => {
        const peer = allowedPeer(store, user.id, id); requireBusiness(peer);
        const existing = store.businessConsents.find(item => item.businessId === id && item.customerId === user.id);
        if (existing) { existing.enabled = body.enabled; existing.updatedAt = Date.now(); }
        else store.businessConsents.push({ businessId: id, customerId: user.id, enabled: body.enabled, updatedAt: Date.now() });
      });
      result = { enabled: body.enabled };
    } else if (/^\/api\/business\/(products|quick-replies)(\/[^/]+)?$/.test(route) && ["POST", "PATCH", "DELETE"].includes(request.method)) {
      const [, , , type, id] = route.split("/");
      const collection = type === "products" ? "products" : "quickReplies";
      result = await updateStore(store => {
        const owner = store.users.find(item => item.id === user.id); requireBusiness(owner);
        owner[collection] ||= [];
        const entries = owner[collection];
        const existing = id && entries.find(item => item.id === id);
        if (request.method !== "POST" && !existing) fail("Item not found.", 404);
        if (request.method === "DELETE") { owner[collection] = entries.filter(item => item.id !== id); return { ok: true }; }
        if (request.method === "POST" && id) fail("Use the collection URL to create an item.");
        if (request.method === "POST" && entries.length >= (collection === "products" ? 50 : 30)) fail("Limit reached. Remove an existing item first.", 409);
        let entry;
        if (collection === "products") {
          entry = { id: existing?.id || randomUUID(), name: text(body.name, 100, "Product name", true), description: text(body.description, 1000, "Description"),
            category: text(body.category, 60, "Category"), code: text(body.code, 40, "Product code"), price: body.price, currency: body.currency,
            available: body.available === true, website: website(body.website), photo: body.photo };
          if (!Number.isFinite(entry.price) || entry.price < 0 || entry.price > 1e9 || Math.round(entry.price * 100) / 100 !== entry.price) fail("Enter a price with at most two decimal places, between 0 and 1 billion.");
          if (!["INR", "USD", "EUR", "GBP", "AUD", "CAD", "JPY"].includes(entry.currency)) fail("Choose a supported currency.");
          if (entry.currency === "JPY" && !Number.isInteger(entry.price)) fail("JPY prices must use whole yen.");
          if (typeof body.available !== "boolean") fail("Choose the product availability.");
          if (!validProfilePhoto(entry.photo)) fail("Choose a valid product image under 90 KB.");
        } else {
          entry = { id: existing?.id || randomUUID(), shortcut: text(body.shortcut, 30, "Shortcut", true).replace(/^\//, ""), text: text(body.text, 4000, "Reply", true) };
          if (!/^[a-z0-9_-]+$/i.test(entry.shortcut)) fail("Shortcuts use letters, numbers, underscores or hyphens.");
          if (entries.some(item => item.id !== entry.id && item.shortcut.toLowerCase() === entry.shortcut.toLowerCase())) fail("That shortcut is already in use.", 409);
        }
        if (existing) entries[entries.indexOf(existing)] = entry; else entries.push(entry);
        return { item: entry };
      });
      if (request.method === "POST") status = 201;
    } else if (route === "/api/business/automation" && request.method === "PUT") {
      if (typeof body.greetingEnabled !== "boolean" || typeof body.awayEnabled !== "boolean") fail("Choose whether greetings and away messages are enabled.");
      const automation = { greetingEnabled: body.greetingEnabled === true, awayEnabled: body.awayEnabled === true,
        greeting: text(body.greeting, 2000, "Greeting", body.greetingEnabled === true), away: text(body.away, 2000, "Away message", body.awayEnabled === true) };
      await updateStore(store => { const owner = store.users.find(item => item.id === user.id); requireBusiness(owner); owner.businessAutomation = automation; });
      result = { automation };
    } else if ((route === "/api/business/lists" && request.method === "POST") || (/^\/api\/business\/lists\/[^/]+$/.test(route) && request.method === "PATCH")) {
      result = await updateStore(store => {
        requireBusiness(store.users.find(item => item.id === user.id));
        const existing = request.method === "PATCH" && store.broadcastLists.find(item => item.id === route.split("/").at(-1) && item.ownerId === user.id);
        if (request.method === "PATCH" && !existing) fail("Recipient list not found.", 404);
        if (!existing && store.broadcastLists.filter(item => item.ownerId === user.id).length >= 20) fail("You can save up to 20 recipient lists.");
        if (!Array.isArray(body.recipientIds) || !body.recipientIds.length || body.recipientIds.length > 50 || new Set(body.recipientIds).size !== body.recipientIds.length) fail("Choose 1 to 50 distinct recipients.");
        body.recipientIds.forEach(id => allowedPeer(store, user.id, id));
        const list = { id: existing?.id || randomUUID(), ownerId: user.id, name: text(body.name, 80, "List name", true), recipientIds: body.recipientIds };
        if (existing) store.broadcastLists[store.broadcastLists.indexOf(existing)] = list;
        else store.broadcastLists.push(list);
        return { list };
      });
      if (request.method === "POST") status = 201;
    } else if (/^\/api\/business\/lists\/[^/]+$/.test(route) && request.method === "DELETE") {
      await updateStore(store => {
        const index = store.broadcastLists.findIndex(item => item.id === route.split("/").at(-1) && item.ownerId === user.id);
        if (index < 0) fail("Recipient list not found.", 404);
        store.broadcastLists.splice(index, 1);
      });
      result = { ok: true };
    } else if (route === "/api/business/broadcasts" && request.method === "POST") {
      const copied = [];
      try {
        result = await updateStore(async store => {
          requireBusiness(store.users.find(item => item.id === user.id));
          if (typeof body.requestId !== "string" || !/^[a-f0-9-]{36}$/.test(body.requestId)) fail("A valid broadcast request ID is required.");
          const previous = store.broadcasts.find(item => item.ownerId === user.id && item.requestId === body.requestId);
          if (previous) return { broadcast: previous, replay: true };
          const content = text(body.text, 4000, "Broadcast message");
          if (!content && !body.attachmentId) fail("Write a message or choose shared media.");
          if (!Array.isArray(body.recipientIds) || !body.recipientIds.length || body.recipientIds.length > 50 || new Set(body.recipientIds).size !== body.recipientIds.length) fail("Choose 1 to 50 distinct recipients.");
          if (store.broadcasts.filter(item => item.ownerId === user.id && item.createdAt > Date.now() - 3600000).length >= 3) fail("You can send up to 3 broadcasts per hour. Please try later.", 429);
          const targets = body.recipientIds.map(id => {
            allowedPeer(store, user.id, id);
            if (!store.businessConsents.some(item => item.businessId === user.id && item.customerId === id && item.enabled)) fail("Every recipient must explicitly opt in to your broadcasts.", 403);
            const chat = store.conversations.find(item => (!item.kind || item.kind === "direct") && item.participantIds.length === 2 && item.participantIds.includes(user.id) && item.participantIds.includes(id));
            if (!chat) fail("A recipient no longer has a direct conversation.", 409);
            return { id, chat };
          });
          let source;
          if (body.attachmentId) {
            const sourceChat = getConversation(store, body.sourceChatId, user.id);
            source = sourceChat?.messages.find(message => message.id === body.attachmentId && message.senderId === user.id && message.attachment && !message.deletedAt && visibleMessage(message, user.id));
            if (!source || !/^[a-f0-9-]{36}$/.test(source.id)) fail("Choose an available attachment you sent.", 404);
            if (source.attachment.size > 10 * 1024 * 1024) fail("Broadcast media must be 10 MB or smaller.", 413);
          }
          const receipts = [];
          for (const { id, chat } of targets) {
            const message = { id: randomUUID(), text: content, senderId: user.id, timestamp: Date.now(), broadcast: true };
            if (source) {
              const targetPath = path.join(uploadDir, message.id);
              await fs.copyFile(path.join(uploadDir, source.id), targetPath);
              copied.push(targetPath);
              message.attachment = { ...source.attachment };
            }
            applyMessagePolicy(message, chat); chat.messages.push(message);
            receipts.push({ userId: id, chatId: chat.id, messageId: message.id, timestamp: message.timestamp });
          }
          const broadcast = { id: randomUUID(), requestId: body.requestId, ownerId: user.id, text: content, createdAt: Date.now(), receipts };
          store.broadcasts.push(broadcast); return { broadcast };
        });
      } catch (error) {
        for (const file of copied) {
          try { await fs.unlink(file); } catch (cleanupError) { if (cleanupError.code !== "ENOENT") console.error("Broadcast cleanup failed:", cleanupError); }
        }
        throw error;
      }
      status = 201;
    } else if (route === "/api/business/broadcasts" && request.method === "GET") {
      const store = await loadStore();
      result = { broadcasts: store.broadcasts.filter(item => item.ownerId === user.id).slice(-30).reverse().map(item => ({ ...item,
        receipts: item.receipts.map(receipt => {
          const chat = getConversation(store, receipt.chatId, user.id);
          return { ...receipt, seen: Boolean(chat && chat.readUpTo?.[receipt.userId] >= receipt.timestamp) };
        })
      })) };
    } else if (route === "/api/reports" && request.method === "POST") {
      if (typeof body.block !== "boolean") fail("Choose whether to block the reported account.");
      result = await updateStore(store => {
        if (!reasons.includes(body.reason)) fail("Select a reporting reason.");
        const target = store.users.find(item => item.id === body.targetId && item.id !== user.id);
        if (!target) fail("Account not found.", 404);
        const chat = body.chatId ? getConversation(store, body.chatId, user.id) : null;
        if (body.chatId && (!chat || !chat.participantIds.includes(target.id))) fail("Choose a conversation shared with that account.", 403);
        if (!chat && !connected(store, user.id, target.id)) fail("Report a connected account or someone in a shared conversation.", 403);
        if (!Array.isArray(body.messageIds) || body.messageIds.length > 5 || new Set(body.messageIds).size !== body.messageIds.length) fail("Choose up to 5 distinct messages.");
        const evidence = body.messageIds.map(id => {
          const message = chat?.messages.find(item => item.id === id && item.senderId === target.id && !item.deletedAt && visibleMessage(item, user.id));
          if (!message) fail("One of the selected messages is unavailable.", 400);
          return { id: message.id, text: message.text || "", timestamp: message.timestamp, attachmentName: message.attachment?.name || "" };
        });
        if (store.reports.filter(item => item.reporterId === user.id && item.createdAt > Date.now() - 86400000).length >= 10) fail("You can submit up to 10 reports per day.", 429);
        const report = { id: randomUUID(), reporterId: user.id, targetId: target.id, targetName: target.name,
          reason: body.reason, details: text(body.details, 2000, "Details"), evidence, createdAt: Date.now(), status: "pending" };
        store.reports.push(report);
        if (body.block === true && !store.blocks.some(item => item.blockerId === user.id && item.blockedId === target.id)) {
          store.blocks.push({ id: randomUUID(), blockerId: user.id, blockedId: target.id, createdAt: Date.now() });
          endCallsBetween(user.id, target.id);
        }
        return { report: summary(report) };
      });
      status = 201;
    } else if (route === "/api/reports" && request.method === "GET") {
      result = { reports: (await loadStore()).reports.filter(item => item.reporterId === user.id).slice(-100).reverse().map(summary) };
    } else if (route === "/api/admin/reports" && request.method === "GET") {
      if (!isAppAdmin(user)) fail("Administrator access is required.", 403);
      result = { reports: (await loadStore()).reports.slice(-200).reverse() };
    } else if (/^\/api\/admin\/reports\/[^/]+$/.test(route) && request.method === "PATCH") {
      if (!isAppAdmin(user)) fail("Administrator access is required.", 403);
      if (!["pending", "reviewed", "actioned", "dismissed"].includes(body.status)) fail("Select a valid report status.");
      await updateStore(store => {
        const report = store.reports.find(item => item.id === route.split("/").at(-1));
        if (!report) fail("Report not found.", 404);
        report.status = body.status; report.updatedAt = Date.now(); report.reviewedBy = user.id;
      });
      result = { ok: true };
    } else fail("Business or reporting route not found.", 404);
    sendJson(response, status, result);
    return true;
  };
}
module.exports = { createBusinessTools, applyBusinessAutomation, isOpen };
