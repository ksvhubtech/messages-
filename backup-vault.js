const fs = require("node:fs/promises");
const path = require("node:path");
const { randomBytes, randomUUID, scrypt, createCipheriv, createDecipheriv, createHash, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");
const derive = promisify(scrypt);
const MAX_JSON = 30 * 1024 * 1024;
const MAX_WIRE = 44 * 1024 * 1024;
const RETENTION = 7;
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const warning = "Server copies are not off-site backups. They use a server-managed key, not your password or end-to-end encryption. Server loss or access can compromise these copies. Download a password-encrypted copy and keep it elsewhere.";
function chatLabel(chat, store, userId) {
  if (chat.kind === "group" || chat.kind === "announcement" || chat.participantIds.length > 2) return chat.name || "Group conversation";
  const peerId = chat.participantIds.find(id => id !== userId);
  return store.users?.find(account => account.id === peerId)?.name || chat.name || (peerId ? "Conversation" : "Saved messages");
}
function passwordCheck(password) {
  if (typeof password !== "string" || password.length < 10 || password.length > 1024) throw fail("Use a backup password between 10 and 1024 characters.");
}
async function encryptBackup(value, password, serverKey) {
  if (!serverKey) passwordCheck(password);
  const plaintext = Buffer.from(JSON.stringify(value));
  if (plaintext.length > MAX_JSON) throw fail("Backup exceeds the 30 MB JSON limit.", 413);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = serverKey || await derive(password, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  try {
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from("bloom-vault-v1"));
    const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return { format: "bloom-vault-v1", encryption: "AES-256-GCM", kdf: serverKey ? "server-key" : "scrypt-16384-8-1",
      salt: salt.toString("base64"), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
  } finally { plaintext.fill(0); if (!serverKey) key.fill(0); }
}
async function decryptBackup(envelope, password, serverKey) {
  if (!envelope || envelope.format !== "bloom-vault-v1" || envelope.encryption !== "AES-256-GCM" ||
      envelope.kdf !== (serverKey ? "server-key" : "scrypt-16384-8-1")) throw fail("Unsupported backup encryption.");
  const decode = (value, length) => {
    if (typeof value !== "string" || value.length > MAX_WIRE || !/^[A-Za-z0-9+/]*={0,2}$/.test(value)) throw fail("Encrypted backup is corrupt.");
    const bytes = Buffer.from(value, "base64");
    if (bytes.toString("base64") !== value || (length && bytes.length !== length)) throw fail("Encrypted backup is corrupt.");
    return bytes;
  };
  const salt = decode(envelope.salt, 16), iv = decode(envelope.iv, 12), tag = decode(envelope.tag, 16), data = decode(envelope.data);
  if (data.length > MAX_JSON) throw fail("Backup exceeds the 30 MB JSON limit.", 413);
  if (!serverKey && (typeof password !== "string" || password.length < 10 || password.length > 1024)) throw fail("Wrong backup password or corrupt encrypted backup. Nothing was restored.");
  const key = serverKey || await derive(password, salt, 32, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  let plaintext;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(Buffer.from("bloom-vault-v1")); decipher.setAuthTag(tag);
    plaintext = Buffer.concat([decipher.update(data), decipher.final()]);
    return JSON.parse(plaintext.toString("utf8"));
  } catch { throw fail("Wrong backup password or corrupt encrypted backup. Nothing was restored."); }
  finally { if (plaintext) plaintext.fill(0); if (!serverKey) key.fill(0); }
}

function createBackupVault({ dataDir, loadStore, readRawBody, sendJson, transfer, now = Date.now, autoStart = true }) {
  const directory = path.join(dataDir, "backup-vault");
  const stateFile = path.join(directory, "state.json");
  let timer, running = false, queue = Promise.resolve(), keyPromise;
  const serial = action => {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  };
  async function key() {
    if (!keyPromise) keyPromise = (async () => {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const file = path.join(directory, "server-key");
      try { await fs.writeFile(file, randomBytes(32), { mode: 0o600, flag: "wx" }); }
      catch (error) { if (error.code !== "EEXIST") throw error; }
      const bytes = await fs.readFile(file);
      if (bytes.length !== 32) throw fail("Server backup key is unavailable.", 503);
      return bytes;
    })().catch(error => { keyPromise = null; throw error; });
    return keyPromise;
  }
  async function readState() {
    try { return JSON.parse(await fs.readFile(stateFile, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return { accounts: {} }; throw error; }
  }
  async function writeState(state) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const staging = `${stateFile}.new`;
    await fs.writeFile(staging, JSON.stringify(state), { mode: 0o600 });
    await fs.rename(staging, stateFile);
  }
  const accountFor = (state, id) => {
    if (!Object.hasOwn(state.accounts, id)) Object.defineProperty(state.accounts, id, { value: { schedule: { frequency: "off", includeMedia: true, chatId: null }, history: [] }, enumerable: true, writable: true });
    return state.accounts[id];
  };
  const interval = frequency => frequency === "daily" ? 86400000 : 604800000;
  async function capture(state, user, options, source) {
    const account = accountFor(state, user.id);
    const entry = { id: randomUUID(), createdAt: now(), source, status: "running" };
    try {
      const backup = await transfer.exportBackup(user, options);
      const encrypted = JSON.stringify(await encryptBackup(backup, null, await key()));
      await fs.writeFile(path.join(directory, `${entry.id}.json`), encrypted, { mode: 0o600, flag: "wx" });
      Object.assign(entry, { status: "success", bytes: Buffer.byteLength(encrypted), chats: JSON.parse(backup.payload).conversations.length, retained: true });
      account.lastSuccess = entry.createdAt;
    } catch (error) {
      entry.status = "failed";
      entry.error = error.status ? error.message : "Server backup could not be saved. Check server storage and key availability.";
    }
    account.history.unshift(entry);
    const copies = account.history.filter(item => item.retained);
    for (const old of copies.slice(RETENTION)) {
      await fs.rm(path.join(directory, `${old.id}.json`), { force: true });
      old.retained = false;
    }
    account.history = account.history.filter((item, index) => index < 20 || item.retained);
    await writeState(state);
    return entry;
  }
  async function runDue() {
    if (running) return;
    running = true;
    try {
      await serial(async () => {
        const state = await readState();
        for (const [id, account] of Object.entries(state.accounts)) {
          if (account.schedule.frequency === "off" || account.schedule.nextRun > now()) continue;
          account.schedule.nextRun = now() + interval(account.schedule.frequency);
          await capture(state, { id }, account.schedule, "scheduled");
        }
      });
    } finally { running = false; }
  }
  function start() {
    if (timer) return;
    timer = setInterval(() => { runDue().catch(() => {}); }, 60000);
    timer.unref?.();
    runDue().catch(() => {});
  }
  function stop() { clearInterval(timer); timer = null; return queue; }
  async function body(request) {
    try {
      const value = JSON.parse((await readRawBody(request, MAX_WIRE)).toString("utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw fail("Choose a valid Bloom backup JSON object.");
      return value;
    }
    catch (error) { if (error.status) throw error; throw fail("Choose a valid Bloom backup JSON file."); }
  }
  const handle = async (request, response, url, user) => {
    if (url.pathname !== "/api/backup-vault" && !url.pathname.startsWith("/api/backup-vault/")) return false;
    response.setHeader?.("Cache-Control", "no-store");
    if (!user) { sendJson(response, 401, { error: "Sign in first." }); return true; }
    const route = url.pathname.slice("/api/backup-vault".length);
    if (!route && request.method === "GET") {
      const state = await serial(readState);
      const account = accountFor(state, user.id);
      const store = await loadStore();
      sendJson(response, 200, { ...account, status: account.history[0]?.status || "never", warning, retention: RETENTION,
        limits: { jsonBytes: MAX_JSON, mediaBytes: 18 * 1024 * 1024 },
        chats: store.conversations.filter(chat => chat.participantIds.includes(user.id)).map(chat => ({ id: chat.id, name: chatLabel(chat, store, user.id), messages: chat.messages.filter(message => require("./message-tools").visibleMessage(message, user.id)).length })) });
      return true;
    }
    if (route === "/schedule" && request.method === "PUT") {
      const options = await body(request);
      if (!options || !["off", "daily", "weekly"].includes(options.frequency) || typeof options.includeMedia !== "boolean" ||
          (options.chatId !== null && typeof options.chatId !== "string")) throw fail("Choose Off, Daily or Weekly and a valid chat selection.");
      if (options.chatId && !(await loadStore()).conversations.some(chat => chat.id === options.chatId && chat.participantIds.includes(user.id))) throw fail("Conversation not found.", 404);
      const schedule = { frequency: options.frequency, includeMedia: options.includeMedia, chatId: options.chatId,
        nextRun: options.frequency === "off" ? null : now() + interval(options.frequency) };
      await serial(async () => { const state = await readState(); accountFor(state, user.id).schedule = schedule; await writeState(state); });
      sendJson(response, 200, { schedule }); return true;
    }
    if (route === "/run" && request.method === "POST") {
      const entry = await serial(async () => { const state = await readState(); return capture(state, user, accountFor(state, user.id).schedule, "manual"); });
      sendJson(response, entry.status === "success" ? 200 : 500, entry); return true;
    }
    if (route === "/download" && request.method === "POST") {
      const options = await body(request);
      passwordCheck(options.password);
      let backup;
      if (options.copyId) {
        const state = await serial(readState);
        const entry = accountFor(state, user.id).history.find(item => item.id === options.copyId && item.retained);
        if (!entry) throw fail("Server copy not found or no longer retained.", 404);
        backup = await decryptBackup(JSON.parse(await fs.readFile(path.join(directory, `${entry.id}.json`), "utf8")), null, await key());
        await transfer.validate(backup, user);
      } else {
        if (typeof options.includeMedia !== "boolean" || (options.chatId != null && typeof options.chatId !== "string")) throw fail("Choose a valid backup scope.");
        backup = await transfer.exportBackup(user, options);
      }
      const encrypted = await encryptBackup(backup, options.password);
      await serial(async () => {
        const state = await readState(), account = accountFor(state, user.id);
        account.lastSuccess = now();
        account.history.unshift({ id: randomUUID(), createdAt: now(), source: options.copyId ? "copy-download" : "download",
          status: "success", bytes: Buffer.byteLength(JSON.stringify(encrypted)), retained: false });
        account.history = account.history.filter((item, index) => index < 20 || item.retained);
        await writeState(state);
      });
      sendJson(response, 200, { backup: encrypted, filename: `bloom-encrypted-${new Date(now()).toISOString().slice(0, 10)}.json` });
      return true;
    }
    if (["/preview", "/restore"].includes(route) && request.method === "POST") {
      const options = await body(request);
      const envelope = options.backup?.format === "bloom-vault-v1" ? await decryptBackup(options.backup, options.password) : options.backup;
      const backup = await transfer.validate(envelope, user);
      const digest = createHash("sha256").update(JSON.stringify(envelope)).digest("hex");
      if (route === "/preview") {
        const expiresAt = now() + 10 * 60000;
        const token = (await transfer.sign(`${user.id}:${digest}:${expiresAt}:merge`)).toString("hex");
        const store = await loadStore();
        const available = backup.conversations.filter(entry => store.conversations.some(chat => chat.id === entry.id && chat.participantIds.includes(user.id)));
        sendJson(response, 200, { createdAt: backup.createdAt, bytes: Buffer.byteLength(JSON.stringify(envelope)),
          chats: backup.conversations.length, messages: backup.conversations.reduce((sum, chat) => sum + chat.messages.length, 0),
          media: Object.keys(backup.files).length, availableChats: available.length, compatible: true, includeMedia: backup.includeMedia !== false,
          policy: "Merge missing messages into existing accessible chats only. Existing messages, newer edits, deleted messages and preferences win. Duplicate IDs are skipped. Missing media can be repaired; existing files are never overwritten.",
          token, expiresAt });
      } else {
        if (options.confirm !== true || options.policy !== "merge" || !Number.isFinite(options.expiresAt) ||
            options.expiresAt <= now() || options.expiresAt > now() + 10 * 60000 || !/^[a-f0-9]{64}$/.test(options.token || "")) throw fail("Preview this backup and confirm the merge before restoring.");
        const expected = await transfer.sign(`${user.id}:${digest}:${options.expiresAt}:merge`);
        if (!timingSafeEqual(expected, Buffer.from(options.token, "hex"))) throw fail("Backup changed since preview. Preview it again.");
        sendJson(response, 200, await transfer.restore(envelope, user));
      }
      return true;
    }
    sendJson(response, 405, { error: "Unsupported backup-vault route or method." }); return true;
  };
  Object.assign(handle, { start, stop, runDue });
  if (autoStart) start();
  return handle;
}
module.exports = { createBackupVault, encryptBackup, decryptBackup };
