const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

function createStatusUpdates({ loadStore, updateStore, readJson, readRawBody, sendJson, uploadDir, userProfile, types, looksLikeImage }) {
  function visible(store, status, id) {
    return status.expiresAt > Date.now() && (status.userId === id || (store.connections.some(connection =>
      connection.status === "accepted" && [connection.fromUserId, connection.toUserId].includes(id) && [connection.fromUserId, connection.toUserId].includes(status.userId)) &&
      !store.blocks.some(block => [id, status.userId].includes(block.blockerId) && [id, status.userId].includes(block.blockedId))));
  }
  return async (request, response, url, user) => {
    if (!url.pathname.startsWith("/api/status")) return false;
    const parts = url.pathname.split("/").filter(Boolean);
    if (url.pathname === "/api/status" && request.method === "GET") {
      const store = await loadStore();
      sendJson(response, 200, { statuses: store.statuses.filter(status => visible(store, status, user.id)).map(status => ({
        ...status, owner: userProfile(store.users.find(account => account.id === status.userId) || { name: "Former member", avatar: "?" }), mine: status.userId === user.id
      })) }); return true;
    }
    if (url.pathname === "/api/status" && request.method === "POST") {
      const mediaUpload = request.headers["content-type"] === "application/octet-stream";
      let text = "";
      let file;
      let bytes;
      if (mediaUpload) {
        let name;
        try { name = decodeURIComponent(request.headers["x-file-name"] || "").replace(/[\\/\0]/g, "_").slice(0, 120); text = decodeURIComponent(request.headers["x-caption"] || ""); }
        catch { throw Object.assign(new Error("Invalid status file name."), { status: 400 }); }
        if (text.length > 1000) throw Object.assign(new Error("Status captions must be 1,000 characters or fewer."), { status: 400 });
        const mime = path.extname(name).toLowerCase() === ".webm" ? "video/webm" : types[path.extname(name).toLowerCase()];
        if (!mime || !/^(image|video)\//.test(mime)) throw Object.assign(new Error("Choose a supported photo or video."), { status: 415 });
        bytes = await readRawBody(request, 50 * 1024 * 1024);
        if (!bytes.length || !looksLikeImage(mime, bytes)) throw Object.assign(new Error("Invalid status media."), { status: 400 });
        file = { name, mime, size: bytes.length };
      } else {
        const body = await readJson(request);
        if (typeof body.text !== "string" || !body.text.trim() || body.text.length > 1000) throw Object.assign(new Error("Enter a status up to 1,000 characters."), { status: 400 });
        text = body.text.trim();
      }
      const status = { id: randomUUID(), userId: user.id, text, createdAt: Date.now(), expiresAt: Date.now() + 86400000, ...(file ? { file } : {}) };
      if (bytes) { await fs.mkdir(uploadDir, { recursive: true }); await fs.writeFile(path.join(uploadDir, status.id), bytes); }
      try { await updateStore(store => { store.statuses.push(status); }); }
      catch (error) { if (bytes) await fs.rm(path.join(uploadDir, status.id), { force: true }); throw error; }
      sendJson(response, 201, { status }); return true;
    }
    if (parts.length >= 3 && parts[1] === "status") {
      const store = await loadStore();
      const status = store.statuses.find(item => item.id === parts[2] && visible(store, item, user.id));
      if (!status) { sendJson(response, 404, { error: "Status expired or unavailable." }); return true; }
      if (parts.length === 4 && parts[3] === "media" && request.method === "GET" && status.file) {
        const bytes = await fs.readFile(path.join(uploadDir, status.id));
        response.writeHead(200, { "Content-Type": status.file.mime, "Content-Length": bytes.length, "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox" }); response.end(bytes); return true;
      }
      if (parts.length === 3 && request.method === "DELETE") {
        if (status.userId !== user.id) { sendJson(response, 403, { error: "Only the owner can delete a status." }); return true; }
        await updateStore(store => { store.statuses = store.statuses.filter(item => item.id !== status.id); });
        if (status.file) await fs.rm(path.join(uploadDir, status.id), { force: true });
        sendJson(response, 200, { ok: true }); return true;
      }
    }
    sendJson(response, 405, { error: "Status action not supported." }); return true;
  };
}
module.exports = { createStatusUpdates };
