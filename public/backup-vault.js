window.createBloomBackupVault = function ({ api, notify, refresh }) {
  const dialog = document.createElement("dialog");
  dialog.className = "workspace-dialog bloom-backup-vault";
  dialog.setAttribute("aria-labelledby", "bloom-vault-heading");
  dialog.innerHTML = `
    <header class="workspace-header"><div><p class="eyebrow">YOUR CONVERSATIONS, SAFELY KEPT</p>
      <h2 id="bloom-vault-heading">Backup & restore</h2><p>Keep a private copy. Bring back what matters.</p></div>
      <button type="button" class="workspace-close" aria-label="Close backup vault" data-vault-close>×</button></header>
    <div class="workspace-body">
      <p class="workspace-info-card vault-status" role="status" aria-live="polite" data-vault-status>Loading backup status…</p>
      <section class="vault-section"><h3>1. Choose what to keep</h3>
        <label>Conversations<select data-vault-scope aria-label="Backup conversation"><option value="">All my conversations</option></select></label>
        <label class="vault-check"><input type="checkbox" data-vault-media checked> Include photos, videos, voice notes and files</label>
        <p class="settings-note">Maximum 30 MB of backup JSON and 18 MB of media. Without media, messages retain attachment details, but missing files cannot be recovered. Backups work only on this Bloom server and your original account.</p>
      </section>
      <section class="vault-section"><h3>2. Download a password-encrypted copy</h3>
        <div class="vault-columns"><label>Backup password<input type="password" data-vault-password minlength="10" maxlength="1024" autocomplete="new-password" placeholder="At least 10 characters"></label>
        <label>Confirm password<input type="password" data-vault-confirm autocomplete="new-password"></label></div>
        <p class="settings-note">AES-256-GCM with a password-derived key. Your password is used transiently on this server over your connection; it is never saved. Use HTTPS. This is not end-to-end encryption. Forgotten passwords cannot be recovered.</p>
        <button type="button" class="workspace-primary" data-vault-download>Download encrypted backup</button>
      </section>
      <section class="vault-section"><h3>3. Automatic server copies</h3>
        <p class="vault-warning" data-vault-warning></p>
        <label>Schedule<select data-vault-frequency><option value="off">Off</option><option value="daily">Every day</option><option value="weekly">Every week</option></select></label>
        <p class="settings-note">Runs on the server while it is alive, even when your browser is closed. Up to 7 server copies are retained. The next run is one full day/week after saving; overdue runs resume after server startup.</p>
        <div class="vault-actions"><button type="button" class="workspace-button" data-vault-save>Save schedule & selected scope</button>
        <button type="button" class="workspace-button" data-vault-run>Save server copy now</button></div>
        <p class="settings-note">“Save now” uses the saved schedule scope, not unsaved selections above.</p>
        <h4>Recent activity & retained copies</h4><ul class="vault-history" data-vault-history></ul>
      </section>
      <section class="vault-section"><h3>Restore a backup</h3>
        <label>Bloom backup file<input type="file" accept=".json,application/json" data-vault-file></label>
        <label>File password <span class="settings-note">(leave empty for legacy signed backups)</span><input type="password" data-vault-restore-password autocomplete="off"></label>
        <button type="button" class="workspace-button" data-vault-preview>Validate & preview</button>
        <div class="workspace-info-card vault-preview" data-vault-preview-result hidden></div>
        <label class="vault-check" data-vault-agree-wrap hidden><input type="checkbox" data-vault-agree> I understand: merge missing messages only; existing messages and preferences win.</label>
        <button type="button" class="workspace-primary" data-vault-restore disabled>Confirm merge & restore</button>
      </section>
    </div>`;
  document.body.append(dialog);
  const find = name => dialog.querySelector(`[data-vault-${name}]`);
  const date = value => value ? new Date(value).toLocaleString() : "Never";
  const size = value => `${(value / 1024 / 1024).toFixed(2)} MB`;
  let preview = null, backup = null, previewPassword = "", busy = false;
  const status = text => { find("status").textContent = text; };
  const post = (route, body, method = "POST") => api(`/api/backup-vault${route}`, { method, body: JSON.stringify(body) });
  const scope = () => ({ chatId: find("scope").value || null, includeMedia: find("media").checked });
  function invalidate() {
    preview = null; backup = null; previewPassword = "";
    find("preview-result").hidden = true; find("agree-wrap").hidden = true;
    find("agree").checked = false; find("restore").disabled = true;
  }
  async function load() {
    const data = await api("/api/backup-vault");
    const selected = find("scope").value;
    find("scope").replaceChildren(new Option("All my conversations", ""));
    for (const chat of data.chats) find("scope").append(new Option(`${chat.name} (${chat.messages} messages)`, chat.id));
    find("scope").value = selected;
    find("frequency").value = data.schedule.frequency;
    find("warning").textContent = data.warning;
    status(`Last success: ${date(data.lastSuccess)} · Latest status: ${data.status} · Next scheduled copy: ${date(data.schedule.nextRun)}`);
    const history = find("history"); history.replaceChildren();
    if (!data.history.length) {
      const empty = document.createElement("li"); empty.textContent = "No backups yet. Start with a password-encrypted download."; history.append(empty);
    }
    for (const entry of data.history) {
      const row = document.createElement("li"), text = document.createElement("span");
      text.textContent = `${date(entry.createdAt)} · ${entry.source} · ${entry.status}${entry.bytes ? ` · ${size(entry.bytes)}` : ""}${entry.error ? ` — ${entry.error}` : ""}`;
      row.append(text);
      if (entry.retained) {
        const button = document.createElement("button"); button.type = "button"; button.className = "workspace-button";
        button.textContent = "Download encrypted copy";
        button.addEventListener("click", () => action(() => download(entry.id)));
        row.append(button);
      }
      history.append(row);
    }
    return data;
  }
  async function action(fn) {
    if (busy) return;
    busy = true;
    const controls = [...dialog.querySelectorAll("button, input, select")].filter(element => element !== find("close"));
    controls.forEach(element => { element.dataset.vaultWasDisabled = String(element.disabled); element.disabled = true; });
    dialog.setAttribute("aria-busy", "true");
    try { await fn(); }
    catch (error) { status(error.message || "Backup operation failed."); notify(error.message || "Backup operation failed."); }
    finally {
      controls.forEach(element => { element.disabled = element.dataset.vaultWasDisabled === "true"; });
      find("restore").disabled = !preview || !find("agree").checked;
      busy = false; dialog.removeAttribute("aria-busy");
    }
  }
  async function download(copyId) {
    const password = find("password").value;
    if (password.length < 10 || password !== find("confirm").value) throw new Error("Enter a password of at least 10 characters and matching confirmation.");
    status("Encrypting your backup…");
    const data = await post("/download", { ...scope(), password, copyId });
    find("password").value = ""; find("confirm").value = "";
    const objectUrl = URL.createObjectURL(new Blob([JSON.stringify(data.backup)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = objectUrl; link.download = data.filename;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
    await load(); notify("Encrypted backup prepared. Keep it and its password somewhere safe.");
  }
  find("close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    invalidate();
    for (const input of dialog.querySelectorAll('input[type="password"], input[type="file"]')) input.value = "";
  });
  find("download").addEventListener("click", () => action(() => download()));
  find("save").addEventListener("click", () => action(async () => {
    await post("/schedule", { ...scope(), frequency: find("frequency").value }, "PUT");
    await load(); notify("Backup schedule saved on this server.");
  }));
  find("run").addEventListener("click", () => action(async () => {
    status("Saving encrypted server copy…"); await post("/run", {}); await load();
  }));
  find("file").addEventListener("change", invalidate);
  find("restore-password").addEventListener("input", invalidate);
  find("agree").addEventListener("change", () => { find("restore").disabled = !preview || !find("agree").checked; });
  find("preview").addEventListener("click", () => action(async () => {
    invalidate();
    const file = find("file").files[0];
    if (!file) throw new Error("Choose a Bloom backup file.");
    if (file.size > 44 * 1024 * 1024) throw new Error("Encrypted file exceeds the 44 MB transport limit (30 MB JSON before encryption).");
    let parsed;
    try { parsed = JSON.parse(await file.text()); } catch { throw new Error("This file is not valid backup JSON."); }
    const password = find("restore-password").value;
    const result = await post("/preview", { backup: parsed, password });
    backup = parsed; previewPassword = password; preview = result;
    const summary = find("preview-result");
    summary.textContent = `Compatible backup · Created ${date(result.createdAt)} · ${size(result.bytes)} JSON · ${result.chats} chats (${result.availableChats} still accessible) · ${result.messages} messages · ${result.media} media files.\n\n${result.includeMedia ? "Media files included where available." : "Messages only: this backup does not include media files."}\n\n${result.policy}\n\nCheck the agreement below, then choose “Confirm merge & restore”. Inaccessible conversations will be skipped. Preview expires in 10 minutes.`;
    summary.hidden = false; find("agree-wrap").hidden = false; status("Backup validated. Review the merge policy and confirm below.");
  }));
  find("restore").addEventListener("click", () => action(async () => {
    if (!preview || !find("agree").checked) return;
    const result = await post("/restore", { backup, password: previewPassword, token: preview.token, expiresAt: preview.expiresAt, confirm: true, policy: "merge" });
    invalidate(); find("restore-password").value = ""; find("file").value = "";
    await refresh?.(); await load(); notify(`Restore complete: ${result.restored} messages added, ${result.skipped} skipped.`);
  }));
  return {
    open() {
      window.BloomNavigation.showSection(dialog, "profile-menu");
      return action(async () => {
        const data = await load();
        find("scope").value = data.schedule.chatId || ""; find("media").checked = data.schedule.includeMedia;
      });
    }
  };
};
