window.createBloomChatTools = function (hooks) {
  const { api, esc, size, notify } = hooks;
  const dialog = document.querySelector("#chat-tools-dialog");
  const title = dialog.querySelector("h2");
  const description = dialog.querySelector(".tools-description");
  const body = dialog.querySelector(".tools-body");
  let version = 0;
  let messages = [];
  let reply = null;
  let preferences = { images: "auto", video: "manual", audio: "manual", giphy: "manual" };
  let defaultTimer = 0;
  const selected = new Set();
  const replyBar = document.querySelector("#reply-preview");
  const toolbar = document.querySelector("#message-selection");
  let selectionMode = false;
  const button = (label, action, className = "workspace-button") => {
    const element = document.createElement("button");
    element.type = "button"; element.textContent = label; element.className = className;
    element.addEventListener("click", async () => {
      element.disabled = true;
      try { await action(); }
      catch (error) { notify(error.message); console.error("Bloom tools:", error); }
      finally { element.disabled = false; }
    });
    return element;
  };
  function open(heading, text) {
    version++;
    title.textContent = heading;
    description.textContent = text;
    body.replaceChildren();
    if (heading === "Bloom Status") window.BloomNavigation.showSection(dialog, "open-status");
    else window.BloomNavigation.showSection(dialog, ["Storage & media", "Manage shared storage", "Confirm storage deletion", "Linked browsers", "Approve device link", "Confirm device approval"].includes(heading) ? "profile-menu" : "nav-messages");
    return version;
  }
  function clearReply() {
    reply = null; replyBar.hidden = true;
  }
  function reset() {
    clearReply(); selected.clear(); selectionMode = false; toolbar.hidden = true;
  }
  function quote(message) {
    reply = message.id;
    replyBar.querySelector("span").textContent = message.text || message.attachment?.name || "Media message";
    replyBar.hidden = false;
    hooks.input.focus();
  }
  async function action(kind, ids, targetId) {
    const chatId = hooks.chat()?.id;
    await api(`/api/chats/${chatId}/message-actions`, { method: "POST", body: JSON.stringify({ action: kind, ids, targetId }) });
    reset();
    await hooks.reload();
  }
  function confirmDelete(ids) {
    open("Delete messages", "Delete for me hides messages only from your account. Delete for everyone removes the content for all participants; downloaded copies cannot be recalled.");
    body.append(button("Delete for me", async () => { await action("delete-me", ids); dialog.close(); }));
    if (ids.every(id => messages.find(message => message.id === id)?.canDeleteEveryone)) {
      body.append(button("Delete for everyone", async () => { await action("delete-everyone", ids); dialog.close(); }, "workspace-button danger-action"));
    }
  }
  function forward(ids) {
    open("Forward messages", "Choose a conversation. Files are forwarded without conversion; disappearing timers in the destination apply.");
    for (const chat of hooks.chats().filter(chat => !chat.blockedByMe && !chat.blockedByOther && chat.canPost !== false)) {
      body.append(button(chat.name, async () => { await action("forward", ids, chat.id); dialog.close(); }));
    }
  }
  async function download(url, name, status) {
    const response = await fetch(url);
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.error || "Download failed.");
    }
    const total = Number(response.headers.get("content-length")) || 0;
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength; chunks.push(value);
      status.textContent = total ? `Downloading ${Math.round(received / total * 100)}%` : `Downloading ${size(received)}`;
    }
    const blob = URL.createObjectURL(new Blob(chunks));
    const link = document.createElement("a");
    link.href = blob; link.download = name; link.click();
    setTimeout(() => URL.revokeObjectURL(blob), 60000);
    status.textContent = "Download complete";
  }
  function attachmentUrl(chatId, id) { return `/api/chats/${encodeURIComponent(chatId)}/attachments/${encodeURIComponent(id)}`; }
  function enhance(list) {
    messages = list;
    const chatId = hooks.chat()?.id;
    const byId = new Map(list.map(message => [message.id, message]));
    for (const row of document.querySelectorAll(".message-row[data-message-id]")) {
      const message = byId.get(row.dataset.messageId);
      if (!message) continue;
      if (message.deletedAt) {
        row.querySelector(".message-bubble").textContent = "This message was deleted.";
        row.classList.add("message-deleted");
      }
      if (message.replyTo && !message.deletedAt) {
        const quoteButton = button(message.replyTo.text, () => {
          const target = document.querySelector(`[data-message-id="${CSS.escape(message.replyTo.id)}"]`);
          if (!target) { notify("Original message is no longer available."); return; }
          target.scrollIntoView({ block: "center", behavior: "smooth" });
          target.classList.add("message-highlight");
          setTimeout(() => target.classList.remove("message-highlight"), 2000);
        }, "message-quote");
        row.querySelector(".message-bubble").prepend(quoteButton);
      }
      if (message.forwarded && !message.deletedAt) {
        const label = document.createElement("small"); label.className = "forward-label"; label.textContent = "Forwarded";
        row.querySelector(".message-bubble").prepend(label);
      }
      if (message.expiresAt) {
        const timer = document.createElement("small");
        timer.textContent = ` · Disappears ${new Date(message.expiresAt).toLocaleString()}`;
        row.querySelector(".message-time").append(timer);
      }
      if (message.system) { row.classList.add("system-message"); continue; }
      const actions = document.createElement("details");
      actions.className = "message-actions";
      const summary = document.createElement("summary");
      summary.textContent = "..."; summary.setAttribute("aria-label", "Message actions");
      const menu = document.createElement("div"); menu.className = "message-action-menu";
      if (!message.deletedAt) {
        menu.append(button("Reply", () => { quote(message); actions.open = false; }));
        menu.append(button("Forward", () => forward([message.id])));
        menu.append(button("Select", () => {
          selectionMode = true; toolbar.hidden = false;
          selected.add(message.id); refreshSelection();
        }));
      }
      menu.append(button("Delete", () => confirmDelete([message.id])));
      if (message.attachment) {
        const downloadStatus = document.createElement("small"); downloadStatus.setAttribute("role", "status");
        menu.append(button("Download", () => download(attachmentUrl(chatId, message.id) + "?download=1", message.attachment.name, downloadStatus)), downloadStatus);
        if (message.attachment.isAudio) menu.append(button("Transcribe", () => transcribe(chatId, message)));
      }
      actions.append(summary, menu); row.querySelector(".message-content").append(actions);
      const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.className = "message-checkbox";
      checkbox.setAttribute("aria-label", "Select message"); checkbox.checked = selected.has(message.id);
      checkbox.hidden = !selectionMode;
      checkbox.addEventListener("change", () => {
        if (checkbox.checked && selected.size >= 50) { checkbox.checked = false; notify("Select at most 50 messages."); return; }
        if (checkbox.checked) selected.add(message.id); else selected.delete(message.id);
        refreshSelection();
      });
      row.prepend(checkbox);
      const audio = row.querySelector("audio");
      if (audio) {
        const speed = document.createElement("select");
        speed.setAttribute("aria-label", "Audio playback speed"); speed.className = "audio-speed";
        for (const rate of [0.75, 1, 1.25, 1.5, 2]) speed.add(new Option(`${rate}x`, String(rate), rate === 1, rate === 1));
        speed.addEventListener("change", () => { audio.playbackRate = Number(speed.value); });
        audio.after(speed);
      }
    }
    refreshSelection();
  }
  function refreshSelection() {
    toolbar.querySelector("span").textContent = `${selected.size} selected`;
    for (const checkbox of document.querySelectorAll(".message-checkbox")) {
      checkbox.hidden = !selectionMode;
      checkbox.checked = selected.has(checkbox.closest(".message-row").dataset.messageId);
    }
  }
  async function mediaBrowser() {
    const chatId = hooks.chat()?.id;
    if (!chatId) return;
    const current = open("Shared media & documents", "Original files are preserved. Downloads go to your browser's download location. Open Office files using a compatible application.");
    const result = await api(`/api/chats/${chatId}/messages`);
    if (current !== version) return;
    const filter = document.createElement("select");
    filter.setAttribute("aria-label", "Shared media type");
    for (const [value, label] of [["all", "All files"], ["documents", "Documents"], ["images", "Photos & stickers"], ["video", "Videos"], ["audio", "Audio"]]) filter.add(new Option(label, value));
    const search = document.createElement("input"); search.type = "search"; search.placeholder = "Find a file by name or caption"; search.setAttribute("aria-label", "Find shared file");
    const list = document.createElement("div"); list.className = "tools-file-list";
    function render() {
      list.replaceChildren();
      for (const message of result.messages.filter(message => {
        const file = message.attachment;
        if (!file) return false;
        const type = file.isImage ? "images" : file.isVideo ? "video" : file.isAudio ? "audio" : "documents";
        return (filter.value === "all" || filter.value === type) && `${file.name} ${message.text}`.toLowerCase().includes(search.value.toLowerCase());
      })) {
        const row = document.createElement("div"); row.className = "tools-file-row";
        const name = document.createElement("strong"); name.textContent = message.attachment.name;
        const meta = document.createElement("small"); meta.textContent = `${size(message.attachment.size)} · ${new Date(message.timestamp).toLocaleString()}`;
        const status = document.createElement("span"); status.setAttribute("role", "status");
        row.append(name, meta, button("Download", () => download(attachmentUrl(chatId, message.id) + "?download=1", message.attachment.name, status)),
          button("Forward", () => forward([message.id])), button("Reply", () => { quote(message); dialog.close(); }), status);
        list.append(row);
      }
      if (!list.children.length) list.textContent = "No matching files.";
    }
    search.addEventListener("input", render); filter.addEventListener("change", render);
    body.append(filter, search, list); render();
  }
  async function transcribe(chatId, message) {
    if (hooks.busy()) throw new Error("Finish your call before transcribing audio.");
    if (message.attachment.size > 10 * 1024 * 1024) throw new Error("Transcription supports audio files up to 10 MB and four minutes.");
    const current = open("Voice transcription", "Experimental on-device transcription using the local Whisper model. Model runtime assets may load on first use; speech audio is not sent to an external service. Accuracy varies by language, noise and device performance.");
    const status = document.createElement("p"); status.setAttribute("role", "status"); status.textContent = "Decoding audio...";
    body.append(status);
    const response = await fetch(attachmentUrl(chatId, message.id));
    if (!response.ok) throw new Error("Audio is no longer available.");
    const audioContext = new AudioContext();
    let decoded;
    try { decoded = await audioContext.decodeAudioData(await response.arrayBuffer()); }
    finally { await audioContext.close(); }
    if (decoded.duration > 240) throw new Error("Transcription is limited to four minutes.");
    const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
    const source = offline.createBufferSource(); source.buffer = decoded; source.connect(offline.destination); source.start();
    const audio = (await offline.startRendering()).getChannelData(0);
    if (current !== version) return;
    status.textContent = "Loading speech model and transcribing. This may take a few minutes...";
    const worker = new Worker("/whisper-worker.js");
    const stopped = () => finish();
    dialog.addEventListener("close", stopped, { once: true });
    const timeout = setTimeout(() => {
      finish(); if (current === version) status.textContent = "Transcription timed out. Try a shorter recording.";
    }, 180000);
    const finish = () => { clearTimeout(timeout); worker.terminate(); dialog.removeEventListener("close", stopped); };
    worker.onmessage = event => {
      if (current !== version) { finish(); return; }
      if (event.data.type === "result") {
        status.textContent = event.data.text || "No speech was detected."; finish();
      } else if (["error", "load-error"].includes(event.data.type)) {
        status.textContent = `Transcription failed: ${event.data.message}`; console.error("Voice transcription:", event.data.message); finish();
      }
    };
    worker.onerror = event => { status.textContent = "Speech runtime could not load. Check model files and network access."; console.error("Voice transcription:", event.message); finish(); };
    worker.postMessage({ type: "transcribe", id: message.id, audio }, [audio.buffer]);
  }
  async function statuses() {
    const current = open("Bloom Status", "Text, photo and video updates expire after 24 hours and are visible only to your accepted connections. Copies/screenshots may remain.");
    const result = await api("/api/status");
    if (current !== version) return;
    const form = document.createElement("form"); form.className = "tools-status-form";
    const caption = document.createElement("textarea"); caption.maxLength = 1000; caption.placeholder = "Share an update..."; caption.setAttribute("aria-label", "Status text or caption");
    const upload = document.createElement("input"); upload.type = "file"; upload.accept = "image/png,image/jpeg,image/webp,image/gif,video/mp4,video/webm,video/quicktime"; upload.setAttribute("aria-label", "Status photo or video");
    form.append(caption, upload, button("Publish status", async () => {
      const file = upload.files[0];
      if (file) {
        if (file.size > 50 * 1024 * 1024) throw new Error("Status media must be 50 MB or smaller.");
        const response = await fetch("/api/status", { method: "POST", headers: { "Content-Type": "application/octet-stream",
          "X-File-Name": encodeURIComponent(file.name), "X-Caption": encodeURIComponent(caption.value) }, body: file });
        const result = await response.json(); if (!response.ok) throw new Error(result.error || "Status upload failed.");
      } else await api("/api/status", { method: "POST", body: JSON.stringify({ text: caption.value }) });
      await statuses();
    }));
    form.addEventListener("submit", event => event.preventDefault()); body.append(form);
    for (const status of [...result.statuses].reverse()) {
      const row = document.createElement("article"); row.className = "tools-status";
      const name = document.createElement("strong"); name.textContent = `${status.owner.name} · ${new Date(status.createdAt).toLocaleTimeString()}`;
      const text = document.createElement("p"); text.textContent = status.text; row.append(name, text);
      if (status.file) row.append(button(`Load ${status.file.name} · ${size(status.file.size)}`, () => {
        const media = document.createElement(status.file.mime.startsWith("image/") ? "img" : "video");
        media.src = `/api/status/${status.id}/media`; media.alt = status.file.name; media.className = "status-media";
        if (media instanceof HTMLVideoElement) { media.controls = true; media.playsInline = true; }
        media.addEventListener("error", () => notify("Status media is no longer available."));
        row.append(media);
      }));
      if (status.mine) row.append(button("Delete my status", async () => { await api(`/api/status/${status.id}`, { method: "DELETE" }); await statuses(); }));
      body.append(row);
    }
    if (!result.statuses.length) body.append(document.createTextNode("No active updates yet."));
  }
  async function timerSettings() {
    const chat = hooks.chat();
    if (!chat) return;
    open("Disappearing messages", "Only new messages use the timer. Existing messages keep their original retention. Recipients can still save, forward or screenshot content.");
    const select = timerSelect(chat.disappearingSeconds || 0);
    body.append(select, button("Save timer", async () => {
      await api(`/api/chats/${chat.id}/disappearing`, { method: "PUT", body: JSON.stringify({ seconds: Number(select.value) }) });
      dialog.close(); await hooks.reload();
    }));
  }
  function timerSelect(value) {
    const select = document.createElement("select"); select.setAttribute("aria-label", "Disappearing message timer");
    for (const [seconds, label] of [[0, "Off"], [86400, "24 hours"], [604800, "7 days"], [7776000, "90 days"]]) select.add(new Option(label, String(seconds), seconds === value, seconds === value));
    return select;
  }
  async function settings() {
    const current = open("Storage & media", "Choose automatic or click-to-load media. Browser apps cannot reliably distinguish Wi-Fi, mobile data or roaming, and cannot manage your gallery or downloaded files.");
    const result = await api("/api/media-settings");
    if (current !== version) return;
    preferences = result.settings; defaultTimer = result.defaultDisappearingSeconds;
    const controls = {};
    for (const [key, label] of [["images", "Photos & stickers"], ["video", "Videos"], ["audio", "Audio"], ["giphy", "Online GIPHY media"]]) {
      const row = document.createElement("label"); row.textContent = label;
      const select = document.createElement("select"); select.add(new Option("Load automatically", "auto")); select.add(new Option("Load only when clicked", "manual"));
      select.value = preferences[key]; row.append(select); body.append(row); controls[key] = select;
    }
    const label = document.createElement("label"); label.textContent = "Default timer for new individual chats";
    const timer = timerSelect(defaultTimer); label.append(timer); body.append(label);
    body.append(button("Save preferences", async () => {
      const settings = Object.fromEntries(Object.entries(controls).map(([key, select]) => [key, select.value]));
      await api("/api/media-settings", { method: "PUT", body: JSON.stringify({ settings, defaultDisappearingSeconds: Number(timer.value) }) });
      preferences = settings; defaultTimer = Number(timer.value);
      dialog.close(); await hooks.reload(true); notify("Storage and media preferences saved.");
    }), button("Manage shared storage", storage));
  }
  async function storage() {
    const current = open("Manage shared storage", "This is server-hosted shared media, not your device's download folder. Delete for me hides a file but does not free shared server bytes. Delete for everyone removes the shared file where you have permission.");
    const result = await api("/api/storage");
    if (current !== version) return;
    const total = document.createElement("h3"); total.textContent = `${size(result.totalBytes)} across ${result.files.length} files`;
    body.append(total);
    const list = document.createElement("div"); list.className = "tools-file-list";
    for (const file of result.files) {
      const row = document.createElement("div"); row.className = "tools-file-row";
      const name = document.createElement("strong"); name.textContent = file.name;
      const meta = document.createElement("small"); meta.textContent = `${file.chatName} · ${size(file.size)}`;
      const checkbox = document.createElement("input"); checkbox.type = "checkbox";
      checkbox.dataset.chatId = file.chatId; checkbox.dataset.messageId = file.messageId; checkbox.dataset.everyone = String(file.canDeleteEveryone);
      checkbox.setAttribute("aria-label", `Select ${file.name}`);
      row.append(checkbox, name, meta); list.append(row);
    }
    const scope = document.createElement("select"); scope.add(new Option("Delete for me", "delete-me")); scope.add(new Option("Delete for everyone (permission required)", "delete-everyone"));
    body.append(list, scope, button("Review selected deletion", async () => {
      const items = [...list.querySelectorAll("input:checked")];
      if (!items.length || items.length > 50) throw new Error("Select between 1 and 50 files.");
      if (scope.value === "delete-everyone" && items.some(item => item.dataset.everyone !== "true")) throw new Error("You cannot delete some selected files for everyone.");
      const ids = items.map(item => ({ chatId: item.dataset.chatId, id: item.dataset.messageId }));
      const action = scope.value;
      open("Confirm storage deletion", action === "delete-me" ? "Hide the selected files from your account? Shared server files will remain." : "Permanently remove these files for all participants? Downloaded copies cannot be recalled.");
      body.append(button("Confirm deletion", async () => {
        for (const chatId of new Set(ids.map(item => item.chatId))) await api(`/api/chats/${chatId}/message-actions`, {
          method: "POST", body: JSON.stringify({ action, ids: ids.filter(item => item.chatId === chatId).map(item => item.id) })
        });
        await hooks.reload(); await storage();
      }, "workspace-button danger-action"));
    }));
  }
  async function devices() {
    const current = open("Linked browsers", "Only link browsers you trust. Signing out a browser stops future access; it does not erase previously downloaded copies.");
    const result = await api("/api/devices");
    if (current !== version) return;
    for (const device of result.devices) {
      const row = document.createElement("div"); row.className = "tools-file-row";
      const name = document.createElement("strong"); name.textContent = device.current ? "This browser" : device.name;
      const meta = document.createElement("small"); meta.textContent = device.lastActiveAt ? `Last active ${new Date(device.lastActiveAt).toLocaleString()}` : "Last activity unavailable";
      row.append(name, meta);
      if (!device.current) row.append(button("Sign out device", async () => {
        await api(`/api/devices/${device.id}`, { method: "DELETE" }); await devices();
      }));
      body.append(row);
    }
    body.append(button("Approve a device link", () => {
      open("Approve device link", "Paste the Bloom link shown on your other browser, or scan its QR using your phone camera. Only approve links you requested.");
      const input = document.createElement("input"); input.placeholder = "https://your-bloom-server/app?link=..."; input.setAttribute("aria-label", "Device approval link");
      body.append(input, button("Review link", async () => {
        const url = new URL(input.value);
        if (url.origin !== location.origin || !url.searchParams.get("link")) throw new Error("Use a device link from this Bloom server.");
        await approveLink(url.searchParams.get("link"));
      }));
    }));
  }
  async function approveLink(id) {
    const result = await api("/api/devices/link/info", { method: "POST", body: JSON.stringify({ id }) });
    open("Confirm device approval", "Compare this code with the browser you are linking. Approving grants full access to your Bloom account. Never approve an unfamiliar request.");
    const code = document.createElement("h3"); code.textContent = result.code; code.className = "device-code";
    const name = document.createElement("p"); name.textContent = result.deviceName;
    body.append(code, name, button("Codes match - approve this browser", async () => {
      await api("/api/devices/link/approve", { method: "POST", body: JSON.stringify({ id, code: result.code }) });
      dialog.close(); notify("Browser approved. You can revoke it in Linked browsers.");
    }));
  }
  async function afterLogin() {
    const result = await api("/api/media-settings");
    preferences = result.settings; defaultTimer = result.defaultDisappearingSeconds;
    const url = new URL(location.href);
    const link = url.searchParams.get("link");
    if (link) {
      url.searchParams.delete("link"); history.replaceState(history.state, "", url.pathname + url.search + url.hash);
      try { await approveLink(link); }
      catch (error) { notify(`Device link could not be opened: ${error.message}`); console.error("Device approval:", error); }
    }
  }
  document.querySelector("#tools-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { if (!dialog.open) version++; });
  document.querySelector("#reply-cancel").addEventListener("click", clearReply);
  document.querySelector("#selection-cancel").addEventListener("click", () => { reset(); refreshSelection(); });
  document.querySelector("#selection-forward").addEventListener("click", () => { if (selected.size) forward([...selected]); });
  document.querySelector("#selection-delete").addEventListener("click", () => { if (selected.size) confirmDelete([...selected]); });
  document.querySelector("#menu-shared-media").addEventListener("click", () => mediaBrowser().catch(error => notify(error.message)));
  document.querySelector("#menu-disappearing").addEventListener("click", () => timerSettings().catch(error => notify(error.message)));
  document.querySelector("#account-storage").addEventListener("click", () => { document.querySelector("#account-dialog").close(); settings().catch(error => notify(error.message)); });
  document.querySelector("#account-devices").addEventListener("click", () => { document.querySelector("#account-dialog").close(); devices().catch(error => notify(error.message)); });
  document.querySelector("#open-status").addEventListener("click", () => statuses().catch(error => notify(error.message)));
  return { enhance, reset, clearReply, afterLogin, replyId: () => reply, preferences: () => preferences };
};
