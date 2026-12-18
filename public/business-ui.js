window.createBloomBusiness = function createBloomBusiness(hooks) {
  const { api, esc, notify } = hooks;
  const dialog = document.createElement("dialog");
  dialog.className = "studio-dialog";
  dialog.id = "business-dialog";
  dialog.setAttribute("aria-labelledby", "studio-title");
  document.body.append(dialog);
  let data;
  let section = "overview";
  let version = 0;
  let photo = "";
  const money = product => new Intl.NumberFormat(undefined, { style: "currency", currency: product.currency }).format(product.price);
  const date = value => new Date(value).toLocaleString();
  const errorHtml = '<p class="studio-error" role="alert"></p>';
  const checked = value => value ? " checked" : "";
  const field = (label, name, value = "", extra = "") => `<label>${label}<input name="${name}" value="${esc(value)}" ${extra}></label>`;
  const tabs = [["overview", "Overview"], ["profile", "Business profile"], ["catalog", "Product catalog"], ["automation", "Greetings & away"], ["replies", "Quick replies"], ["broadcasts", "Broadcasts"]];
  function button(label, action, className = "workspace-button") {
    const element = document.createElement("button");
    element.type = "button"; element.textContent = label; element.className = className;
    element.addEventListener("click", async () => {
      element.disabled = true;
      try { await action(); } catch (error) { showError(error); }
      finally { element.disabled = false; }
    });
    return element;
  }
  function showError(error) {
    console.error("Bloom business:", error);
    const region = dialog.querySelector(".studio-error");
    if (region) region.textContent = error.message;
    notify(error.message);
  }
  function shell(title, subtitle, business = false) {
    version++;
    dialog.innerHTML = `<header class="studio-hero"><div><p class="studio-eyebrow">BLOOM ${business ? "BUSINESS" : "CARE"}</p><h2 id="studio-title">${esc(title)}</h2><p>${esc(subtitle)}</p></div><button type="button" class="studio-close" aria-label="Close workspace">×</button></header>${business ? `<nav class="studio-navigation" aria-label="Business workspace">${tabs.map(([id, label]) => `<button type="button" data-studio-tab="${id}" aria-pressed="${section === id}">${label}</button>`).join("")}</nav>` : ""}<div class="studio-body"></div>`;
    dialog.querySelector(".studio-close").addEventListener("click", () => dialog.close());
    dialog.querySelectorAll("[data-studio-tab]").forEach(tab => tab.addEventListener("click", () => {
      if (dialog.querySelector("form[data-dirty='true']")) {
        notify("Save your changes or use Cancel before switching sections."); return;
      }
      section = tab.dataset.studioTab; render();
    }));
    window.BloomNavigation.showSection(dialog, "profile-menu");
    return dialog.querySelector(".studio-body");
  }
  async function reload() { data = await api("/api/business"); }
  function bindForm(form, action, cancel = () => render()) {
    form.addEventListener("input", () => { form.dataset.dirty = "true"; });
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const submit = event.submitter || form.querySelector('[type="submit"]');
      submit.disabled = true;
      try { await action(new FormData(form)); } catch (error) { showError(error); }
      finally { submit.disabled = false; }
    });
    form.append(button("Cancel changes", cancel, "studio-link"));
  }
  async function open() {
    section = "overview";
    const body = shell("Your business, beautifully connected.", "A considered workspace for your identity, customer conversations and thoughtful updates.");
    body.innerHTML = '<p role="status">Opening your studio...</p>';
    const current = version;
    try { await reload(); if (current === version && dialog.open) render(); } catch (error) { body.innerHTML = errorHtml; showError(error); }
  }
  function render() {
    const body = shell("Your business, beautifully connected.", "Build trust. Showcase what you do. Keep every conversation personal.", true);
    if (section !== "profile" && section !== "overview" && !data.profile?.enabled) {
      body.innerHTML = '<div class="studio-empty"><span class="studio-monogram">b</span><h3>Give your business a home.</h3><p>Enable your business profile to unlock your catalog, saved replies and consent-based broadcasts.</p></div>';
      body.querySelector(".studio-empty").append(button("Create business profile", () => { section = "profile"; render(); }, "workspace-primary"));
      return;
    }
    if (section === "overview") overview(body);
    else if (section === "profile") profile(body);
    else if (section === "catalog") catalog(body);
    else if (section === "automation") automation(body);
    else if (section === "replies") replies(body);
    else broadcasts(body);
  }
  function overview(body) {
    body.innerHTML = `<div class="studio-intro"><span class="studio-chip">${data.profile?.enabled ? "BUSINESS PROFILE ACTIVE" : "YOUR NEXT CHAPTER"}</span><h3>${esc(data.profile?.name || "Small details. Lasting impressions.")}</h3><p>Your storefront and customer tools, without the clutter. Business identity is self-declared, not verified by Bloom.</p></div>
      <div class="studio-stats"><div><strong>${data.products.length}</strong><span>Catalog listings</span></div><div><strong>${data.replies.length}</strong><span>Saved replies</span></div><div><strong>${data.recipients.filter(person => person.optedIn).length}</strong><span>Opted-in contacts</span></div></div><div class="studio-cards"></div>`;
    for (const [id, label, description] of [
      ["profile", "01 / Your identity", "A profile with hours, contact details and a distinct business presence."],
      ["catalog", "02 / Your collection", "An inviting, organized showcase for products and services."],
      ["automation", "03 / A warm welcome", "Honest greetings and helpful out-of-hours responses."],
      ["broadcasts", "04 / Meaningful updates", "Private announcements to people who chose to hear from you."]
    ]) {
      const card = button(label, () => { section = id; render(); }, "studio-feature");
      const copy = document.createElement("span"); copy.textContent = description; card.append(copy);
      body.querySelector(".studio-cards").append(card);
    }
  }
  function profile(body) {
    const current = data.profile || { enabled: false, name: "", description: "", category: "", address: "", email: "", phone: "", website: "", photo: "",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata", opens: "09:00", closes: "18:00", days: [1, 2, 3, 4, 5, 6] };
    photo = current.photo;
    body.innerHTML = `<div class="studio-section-title"><div><span class="studio-eyebrow">IDENTITY & TRUST</span><h3>Meet your business.</h3></div><span class="studio-chip">Self-declared business</span></div>
      <form class="studio-form"><label class="studio-check"><input name="enabled" type="checkbox"${checked(current.enabled)}>Enable business profile</label>
      <div class="studio-photo-row"><img class="studio-photo" ${photo ? `src="${esc(photo)}"` : 'hidden'} alt="Business profile preview"><label>Business photo<input type="file" name="image" accept="image/png,image/jpeg,image/webp"></label><button type="button" class="studio-link" data-remove-photo>Remove photo</button></div>
      <div class="studio-form-grid">${field("Business name", "name", current.name, 'maxlength="80" required')}${field("Category", "category", current.category, 'maxlength="60" placeholder="e.g. Design studio"')}
      ${field("Public email", "email", current.email, 'type="email" maxlength="150"')}${field("Public phone", "phone", current.phone, 'type="tel" maxlength="40"')}
      ${field("Website", "website", current.website, 'type="url" maxlength="500" placeholder="https://"')}${field("Address or service area", "address", current.address, 'maxlength="300"')}</div>
      <label>Description<textarea name="description" rows="3" maxlength="1000">${esc(current.description)}</textarea></label>
      <fieldset><legend>Opening hours</legend><div class="studio-form-grid">${field("Time zone (IANA)", "timeZone", current.timeZone, 'required maxlength="80"')}${field("Opens", "opens", current.opens, 'type="time" required')}${field("Closes", "closes", current.closes, 'type="time" required')}</div>
      <div class="studio-days">${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((day, i) => `<label><input type="checkbox" name="days" value="${i}"${checked(current.days.includes(i))}>${day}</label>`).join("")}</div><small>Same-day hours only. Closed on unchecked days. The selected time zone also controls away messages.</small></fieldset>
      <p class="studio-note">These details are visible to connected contacts. Disabling hides your storefront and stops automatic replies and broadcasts; saved content is retained.</p>${errorHtml}<button class="workspace-primary" type="submit">Save business profile</button></form>`;
    const form = body.querySelector("form");
    form.querySelector('[name="image"]').addEventListener("change", async event => {
      try {
        if (!event.target.files[0]) return;
        photo = await readPhoto(event.target.files[0]);
        const image = form.querySelector("img"); image.src = photo; image.hidden = false;
      } catch (error) { showError(error); }
    });
    form.querySelector("[data-remove-photo]").addEventListener("click", () => { photo = ""; form.querySelector("img").hidden = true; form.dataset.dirty = "true"; });
    bindForm(form, async values => {
      const payload = Object.fromEntries([...values].filter(([key]) => !["image", "days"].includes(key)));
      payload.enabled = values.has("enabled"); payload.photo = photo; payload.days = values.getAll("days").map(Number);
      await api("/api/business", { method: "PUT", body: JSON.stringify(payload) });
      await reload(); render(); notify("Business profile saved.");
    });
  }
  async function readPhoto(file) {
    if (file.size > 10 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("Choose a PNG, JPEG or WebP image up to 10 MB.");
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 320;
      const size = Math.min(bitmap.width, bitmap.height);
      canvas.getContext("2d").drawImage(bitmap, (bitmap.width - size) / 2, (bitmap.height - size) / 2, size, size, 0, 0, 320, 320);
      const value = canvas.toDataURL("image/jpeg", 0.65);
      if (value.length > 90000) throw new Error("This image is too detailed. Please choose a simpler photo.");
      return value;
    } finally { bitmap.close(); }
  }
  function catalog(body) {
    body.innerHTML = '<div class="studio-section-title"><div><span class="studio-eyebrow">CURATED BY YOU</span><h3>Your collection.</h3></div><div data-add></div></div><p class="studio-note">Up to 50 listings. Sharing starts a conversation; Bloom does not provide checkout, payments or inventory management.</p><div class="studio-catalog"></div>' + errorHtml;
    body.querySelector("[data-add]").append(button("Add listing", () => productForm(body), "workspace-primary"));
    renderProducts(body.querySelector(".studio-catalog"), data.products, true);
    if (!data.products.length) body.querySelector(".studio-catalog").innerHTML = '<p class="studio-empty">Your collection starts with one great listing. Add a product or service to begin.</p>';
  }
  function renderProducts(container, products, editable, peer) {
    for (const product of products) {
      const card = document.createElement("article"); card.className = "studio-product";
      card.innerHTML = `${product.photo ? `<img src="${esc(product.photo)}" alt="${esc(product.name)}" loading="lazy">` : '<div class="studio-product-placeholder" aria-hidden="true">b</div>'}<div class="studio-product-copy"><span class="studio-eyebrow">${esc(product.category || "COLLECTION")}</span><h4>${esc(product.name)}</h4><strong>${esc(money(product))}</strong><span class="studio-stock">${product.available ? "Available" : "Currently unavailable"}</span><p>${esc(product.description)}</p><small>${esc(product.code)}</small><div class="studio-product-actions"></div></div>`;
      const actions = card.querySelector(".studio-product-actions");
      actions.append(button("View details", () => productDetail(product, editable, peer)));
      if (editable) {
        actions.append(button("Edit", () => productForm(dialog.querySelector(".studio-body"), product)));
        actions.append(button("Remove", () => confirmAction("Remove this listing?", "Existing shared text stays in conversations.", async () => {
          await api(`/api/business/products/${product.id}`, { method: "DELETE" }); await reload(); render();
        }), "studio-link studio-danger"));
      }
      container.append(card);
    }
  }
  function productForm(body, product = { name: "", description: "", category: "", code: "", price: 0, currency: "INR", available: true, website: "", photo: "" }) {
    let image = product.photo;
    body.innerHTML = `<h3>${product.id ? "Refine your listing" : "Add to your collection"}</h3><form class="studio-form"><div class="studio-form-grid">${field("Product or service name", "name", product.name, 'required maxlength="100"')}${field("Category", "category", product.category, 'maxlength="60"')}${field("Price", "price", product.price, 'type="number" min="0" max="1000000000" step="0.01" required')}<label>Currency<select name="currency">${["INR", "USD", "EUR", "GBP", "AUD", "CAD", "JPY"].map(code => `<option${code === product.currency ? " selected" : ""}>${code}</option>`).join("")}</select></label>${field("Product code", "code", product.code, 'maxlength="40"')}${field("Purchase or website link", "website", product.website, 'type="url" maxlength="500"')}</div><label>Description<textarea name="description" maxlength="1000" rows="3">${esc(product.description)}</textarea></label><div class="studio-photo-row"><img class="studio-photo" ${image ? `src="${esc(image)}"` : 'hidden'} alt="Product preview"><label>Product image<input name="image" type="file" accept="image/png,image/jpeg,image/webp"></label><button type="button" class="studio-link" data-remove>Remove image</button></div><label class="studio-check"><input name="available" type="checkbox"${checked(product.available)}>Available for enquiries</label>${errorHtml}<button class="workspace-primary" type="submit">Save listing</button></form>`;
    const form = body.querySelector("form");
    form.querySelector('[name="image"]').addEventListener("change", async event => {
      try { if (event.target.files[0]) { image = await readPhoto(event.target.files[0]); form.querySelector("img").src = image; form.querySelector("img").hidden = false; } }
      catch (error) { showError(error); }
    });
    form.querySelector("[data-remove]").addEventListener("click", () => { image = ""; form.querySelector("img").hidden = true; form.dataset.dirty = "true"; });
    bindForm(form, async values => {
      const payload = Object.fromEntries([...values].filter(([key]) => key !== "image"));
      payload.price = Number(values.get("price")); payload.available = values.has("available"); payload.photo = image;
      await api(`/api/business/products${product.id ? `/${product.id}` : ""}`, { method: product.id ? "PATCH" : "POST", body: JSON.stringify(payload) });
      await reload(); render(); notify("Listing saved.");
    });
  }
  function productDetail(product, editable, peer) {
    const body = shell(product.name, `${money(product)} · ${product.available ? "Available for enquiries" : "Currently unavailable"}`);
    body.innerHTML = `${product.photo ? `<img class="studio-detail-photo" src="${esc(product.photo)}" alt="${esc(product.name)}">` : ""}<p class="studio-description">${esc(product.description)}</p><p class="studio-note">${esc(product.category)}${product.code ? ` · ${esc(product.code)}` : ""}</p><div class="studio-actions"></div>${errorHtml}`;
    if (product.website) {
      const link = document.createElement("a"); link.href = product.website; link.target = "_blank"; link.rel = "noopener noreferrer";
      link.textContent = "Visit website"; link.className = "workspace-button"; body.querySelector(".studio-actions").append(link);
    }
    if (editable) body.querySelector(".studio-actions").append(button("Share in a conversation", () => shareProduct(product)));
    else body.querySelector(".studio-actions").append(button("Ask about this listing", () => {
      hooks.input.value = `Hi! I'd like to know more about ${product.name} (${money(product)}).`;
      hooks.input.dispatchEvent(new Event("input", { bubbles: true })); dialog.close(); hooks.input.focus();
    }, "workspace-primary"));
    body.append(button("Back to collection", async () => { if (editable) render(); else await customer(peer); }, "studio-link"));
  }
  function shareProduct(product) {
    const body = shell("Share your listing.", "Choose one connected contact. A text snapshot is sent; later catalog changes do not edit the message.");
    body.innerHTML = `<form class="studio-form"><label>Send to<select name="recipient" required>${data.recipients.map(person => `<option value="${esc(person.id)}">${esc(person.name)}</option>`).join("")}</select></label><p class="studio-note">${esc(product.name)} · ${esc(money(product))}</p>${errorHtml}<button type="submit" class="workspace-primary">Share listing</button></form>`;
    bindForm(body.querySelector("form"), async values => {
      const chats = (await api("/api/chats")).chats;
      const target = chats.find(chat => chat.userId === values.get("recipient") && !["group", "announcement"].includes(chat.kind));
      if (!target) throw new Error("Open a direct conversation with this contact first.");
      const content = `${data.profile.name} · ${product.name}\n${money(product)} · ${product.available ? "Available" : "Currently unavailable"}\n${product.description}${product.code ? `\nCode: ${product.code}` : ""}${product.website ? `\n${product.website}` : ""}`;
      await api(`/api/chats/${target.id}/messages`, { method: "POST", body: JSON.stringify({ text: content }) });
      await hooks.reload(); notify("Listing shared."); render();
    });
  }
  function automation(body) {
    const config = data.automation;
    body.innerHTML = `<div class="studio-section-title"><div><span class="studio-eyebrow">THOUGHTFUL AUTOMATION</span><h3>Be present, even when away.</h3></div></div><form class="studio-form"><div class="studio-cards"><section class="studio-setting-card"><label class="studio-check"><input type="checkbox" name="greetingEnabled"${checked(config.greetingEnabled)}>Welcome new conversations</label><p>Sent on the first incoming message, or after 14 days without customer messages.</p><label>Greeting<textarea name="greeting" maxlength="2000" rows="5" placeholder="Hello {name}, welcome to our studio...">${esc(config.greeting)}</textarea></label></section><section class="studio-setting-card"><label class="studio-check"><input type="checkbox" name="awayEnabled"${checked(config.awayEnabled)}>Respond outside opening hours</label><p>Uses your profile's working days and ${esc(data.profile.timeZone)} time zone. Away takes priority over a greeting.</p><label>Away response<textarea name="away" maxlength="2000" rows="5" placeholder="Thanks for your message. We'll reply during our next working hours.">${esc(config.away)}</textarea></label></section></div><p class="studio-note">Use {name} for the customer's profile name. At most one automated reply per conversation per 24 hours. Replies are visibly labeled Automatic reply. Applies to direct text and attachment messages, not groups or broadcasts. The Bloom server must be running.</p>${errorHtml}<button type="submit" class="workspace-primary">Save messaging rules</button></form>`;
    bindForm(body.querySelector("form"), async values => {
      await api("/api/business/automation", { method: "PUT", body: JSON.stringify({ greetingEnabled: values.has("greetingEnabled"), awayEnabled: values.has("awayEnabled"), greeting: values.get("greeting"), away: values.get("away") }) });
      await reload(); render(); notify("Messaging rules saved.");
    });
  }
  function replies(body) {
    body.innerHTML = '<div class="studio-section-title"><div><span class="studio-eyebrow">LESS TYPING, MORE CARE</span><h3>The right words, ready.</h3></div></div><p class="studio-note">Save up to 30 replies. Type /shortcut in a chat and press Tab, or use the Replies button. Insertion never sends automatically.</p><div class="studio-replies"></div><div data-editor></div>' + errorHtml;
    for (const item of data.replies) {
      const row = document.createElement("article"); row.className = "studio-reply";
      row.innerHTML = `<strong>/${esc(item.shortcut)}</strong><p>${esc(item.text)}</p><div></div>`;
      row.querySelector("div").append(button("Edit", () => editor(item)), button("Remove", () => confirmAction("Remove this quick reply?", "This does not change messages already sent.", async () => {
        await api(`/api/business/quick-replies/${item.id}`, { method: "DELETE" }); await reload(); render();
      }), "studio-link studio-danger"));
      body.querySelector(".studio-replies").append(row);
    }
    function editor(item = { shortcut: "", text: "" }) {
      const container = body.querySelector("[data-editor]");
      container.innerHTML = `<form class="studio-form studio-setting-card"><h4>${item.id ? "Edit saved reply" : "Create a saved reply"}</h4>${field("Shortcut (without /)", "shortcut", item.shortcut, 'required maxlength="30" pattern="(?:[a-zA-Z0-9_]|-)+"')}<label>Message<textarea name="text" maxlength="4000" rows="3" required>${esc(item.text)}</textarea></label>${errorHtml}<button type="submit" class="workspace-primary">Save reply</button></form>`;
      bindForm(container.querySelector("form"), async values => {
        await api(`/api/business/quick-replies${item.id ? `/${item.id}` : ""}`, { method: item.id ? "PATCH" : "POST", body: JSON.stringify(Object.fromEntries(values)) });
        await reload(); render(); notify("Quick reply saved.");
      });
    }
    editor();
  }
  async function broadcasts(body) {
    body.innerHTML = `<div class="studio-section-title"><div><span class="studio-eyebrow">INVITED, NEVER INTERRUPTED</span><h3>One update. Personal delivery.</h3></div><span class="studio-chip">${data.recipients.filter(person => person.optedIn).length} opted in</span></div><p class="studio-note">Up to 50 connected, opted-in recipients per send. Maximum 3 broadcasts per hour. Each person receives a separate direct message and can opt out in your business profile. No one sees your recipient list.</p><form class="studio-form"><label>Saved recipient list<select name="list"><option value="">Choose contacts below</option>${data.lists.map(list => `<option value="${list.id}">${esc(list.name)}</option>`).join("")}</select></label><fieldset><legend>Recipients</legend><div class="studio-recipients">${data.recipients.map(person => `<label class="studio-check"><input type="checkbox" name="recipientIds" value="${esc(person.id)}"${person.optedIn ? "" : " disabled"}><span>${esc(person.name)}<small>${person.optedIn ? "Opted in" : "Waiting for their opt-in"}</small></span></label>`).join("") || '<p>No connected contacts yet.</p>'}</div></fieldset>${field("Save selected contacts as a list (optional)", "listName", "", 'maxlength="80"')}<button type="button" class="workspace-button" data-save-list>Save recipient list</button><button type="button" class="studio-link studio-danger" data-delete-list>Remove selected saved list</button><label>Your update<textarea name="text" rows="4" maxlength="4000" placeholder="Something worth sharing..."></textarea></label><label>Optional media you previously sent (up to 10 MB)<select name="media"><option value="">Text only</option></select></label><p class="studio-note">Media choices come from your currently selected conversation. Send a file there first, then reopen Broadcasts.</p>${errorHtml}<button type="submit" class="workspace-primary">Review broadcast</button></form><section class="studio-history"><h4>Recent broadcasts</h4><div data-history>Loading delivery status...</div></section>`;
    const form = body.querySelector("form");
    const media = hooks.messages().filter(message => message.sentByMe && message.attachment && !message.deletedAt && message.attachment.size <= 10 * 1024 * 1024);
    media.forEach(message => { form.elements.media.add(new Option(message.attachment.name, message.id)); });
    form.elements.list.addEventListener("change", () => {
      const list = data.lists.find(item => item.id === form.elements.list.value);
      form.elements.listName.value = list?.name || "";
      form.querySelectorAll('[name="recipientIds"]').forEach(input => { input.checked = !input.disabled && Boolean(list?.recipientIds.includes(input.value)); });
    });
    form.querySelector("[data-save-list]").addEventListener("click", async () => {
      try {
        const values = new FormData(form);
        const id = values.get("list");
        await api(`/api/business/lists${id ? `/${id}` : ""}`, { method: id ? "PATCH" : "POST", body: JSON.stringify({ name: values.get("listName"), recipientIds: values.getAll("recipientIds") }) });
        await reload(); render(); notify("Recipient list saved.");
      } catch (error) { showError(error); }
    });
    form.querySelector("[data-delete-list]").addEventListener("click", () => {
      const id = form.elements.list.value;
      if (!id) { notify("Choose a saved recipient list first."); return; }
      confirmAction("Remove this recipient list?", "This does not unsubscribe contacts or remove past messages.", async () => {
        await api(`/api/business/lists/${id}`, { method: "DELETE" }); await reload(); render();
      });
    });
    bindForm(form, values => {
      const ids = values.getAll("recipientIds");
      const message = values.get("text").trim();
      if (!ids.length || ids.length > 50 || (!message && !values.get("media"))) throw new Error("Choose 1–50 opted-in contacts and write a message or choose media.");
      const payload = { requestId: crypto.randomUUID(), recipientIds: ids, text: message, sourceChatId: hooks.chat()?.id, attachmentId: values.get("media") || null };
      confirmAction(`Send to ${ids.length} ${ids.length === 1 ? "person" : "people"}?`, `${ids.map(id => data.recipients.find(person => person.id === id).name).join(", ")}\n\n${message}${payload.attachmentId ? "\n[Shared attachment included]" : ""}\n\nThis sends separate messages immediately.`, async () => {
        await api("/api/business/broadcasts", { method: "POST", body: JSON.stringify(payload) }); await hooks.reload(); await reload(); render(); notify("Broadcast sent.");
      }, "Send broadcast");
    });
    const current = version;
    try {
      const history = await api("/api/business/broadcasts");
      if (version !== current) return;
      body.querySelector("[data-history]").innerHTML = history.broadcasts.map(item => `<article class="studio-reply"><strong>${esc(date(item.createdAt))}</strong><p>${esc(item.text || "Media announcement")}</p><small>${item.receipts.length} accepted by Bloom · ${item.receipts.filter(receipt => receipt.seen).length} read</small></article>`).join("") || '<p class="studio-note">Your first thoughtful update starts here. Server acceptance does not confirm a recipient device downloaded the message.</p>';
    } catch (error) { if (version === current) showError(error); }
  }
  function confirmAction(title, description, action, label = "Confirm") {
    const confirmation = document.createElement("dialog"); confirmation.className = "studio-confirm";
    confirmation.setAttribute("aria-label", title);
    confirmation.innerHTML = `<h3>${esc(title)}</h3><p>${esc(description)}</p><p role="alert"></p><div></div>`;
    const accept = button(label, async () => {
      try { await action(); confirmation.close(); }
      catch (error) { confirmation.querySelector('[role="alert"]').textContent = error.message; throw error; }
    }, "workspace-primary");
    confirmation.querySelector("div").append(button("Cancel", () => confirmation.close()), accept);
    confirmation.addEventListener("close", () => confirmation.remove());
    document.body.append(confirmation); confirmation.showModal();
  }
  async function customer(peer) {
    const body = shell("Business profile", "A closer look at the people behind the conversation.");
    body.innerHTML = '<p role="status">Opening business profile...</p>';
    const current = version;
    try {
      const result = await api(`/api/business/people/${encodeURIComponent(peer)}`);
      if (current !== version || !dialog.open) return;
      const profile = result.profile;
      body.innerHTML = `<div class="studio-business-identity">${profile.photo ? `<img class="studio-photo" src="${esc(profile.photo)}" alt="">` : '<span class="studio-monogram">b</span>'}<div><span class="studio-chip">Business · not verified</span><h3>${esc(profile.name)}</h3><p>${esc(profile.category)}</p></div></div><p class="studio-description">${esc(profile.description)}</p><div class="studio-contact-info"><p>${esc(profile.address)}</p><p>${esc(profile.email)}${profile.phone ? ` · ${esc(profile.phone)}` : ""}</p><p><strong>${result.openNow ? "Open now" : "Currently closed"}</strong> · ${esc(profile.opens)}–${esc(profile.closes)} (${esc(profile.timeZone)})</p><p>${profile.days.map(day => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][day]).join(" · ")}</p>${profile.website ? `<a href="${esc(profile.website)}" target="_blank" rel="noopener noreferrer">Visit website ↗</a>` : ""}</div><section class="studio-setting-card"><h4>Your updates, your choice.</h4><p>Opt in to announcements from this business. You can turn them off here at any time. Personal replies remain available.</p><label class="studio-check"><input type="checkbox" data-consent${checked(result.consent)}>Receive broadcasts from ${esc(profile.name)}</label></section><div class="studio-section-title"><h3>The collection</h3></div><label class="studio-filter">Find in catalog<input type="search" placeholder="Search products or categories" maxlength="100"></label><div class="studio-catalog"></div>${errorHtml}`;
      const grid = body.querySelector(".studio-catalog");
      const renderCollection = query => {
        grid.replaceChildren();
        const filtered = result.products.filter(product => `${product.name} ${product.category}`.toLowerCase().includes(query.toLowerCase()));
        renderProducts(grid, filtered, false, peer);
        if (!filtered.length) grid.innerHTML = '<p class="studio-note">No matching listings.</p>';
      };
      renderCollection("");
      body.querySelector('[type="search"]').addEventListener("input", event => renderCollection(event.target.value));
      body.querySelector("[data-consent]").addEventListener("change", async event => {
        const input = event.target; const enabled = input.checked; input.disabled = true;
        try { await api(`/api/business/people/${peer}/consent`, { method: "PUT", body: JSON.stringify({ enabled }) }); notify(enabled ? "You opted in to business updates." : "You opted out of business updates."); }
        catch (error) { input.checked = !enabled; showError(error); }
        finally { input.disabled = false; }
      });
    } catch (error) { body.innerHTML = errorHtml; showError(error); }
  }
  async function reportContact() {
    const chat = hooks.chat();
    if (!chat || ["group", "announcement"].includes(chat.kind)) { notify("Choose an individual conversation to report that account."); return; }
    const body = shell("A safer space starts here.", `Report ${chat.name}. Reports are private and reviewed by Bloom administrators, not automatically treated as proof.`);
    const evidence = hooks.messages().filter(message => !message.sentByMe && !message.deletedAt).slice(-20);
    body.innerHTML = `<form class="studio-form"><label>What happened?<select name="reason" required><option value="">Select a reason</option>${["spam", "harassment", "scam", "impersonation", "abuse", "other"].map(reason => `<option value="${reason}">${reason[0].toUpperCase() + reason.slice(1)}</option>`).join("")}</select></label><label>Additional details<textarea name="details" maxlength="2000" rows="3" placeholder="Tell the review team what they should know."></textarea></label><fieldset><legend>Optional evidence · select up to 5 messages</legend><p class="studio-note">Only selected text, timestamps and attachment names are copied into the report. Media files are not included. Your account identity, the reported account and details above go to administrators.</p><div class="studio-recipients">${evidence.map(message => `<label class="studio-check"><input type="checkbox" name="messageIds" value="${esc(message.id)}"><span>${esc(message.text || message.attachment?.name || "[Non-text message]")}<small>${esc(date(message.timestamp))}</small></span></label>`).join("") || '<p>No recent messages available.</p>'}</div></fieldset><label class="studio-check"><input type="checkbox" name="block">Also block this account</label><p class="studio-note">Blocking stops direct messages and calls, not shared-group participation. Existing history is retained. Reports do not automatically suspend an account.</p>${errorHtml}<button type="submit" class="workspace-primary">Submit private report</button></form>`;
    bindForm(body.querySelector("form"), async values => {
      const result = await api("/api/reports", { method: "POST", body: JSON.stringify({ targetId: chat.userId, chatId: chat.id, reason: values.get("reason"),
        details: values.get("details"), messageIds: values.getAll("messageIds"), block: values.has("block") }) });
      await hooks.reload();
      body.innerHTML = `<div class="studio-empty"><span class="studio-chip">REPORT RECEIVED</span><h3>Thank you for speaking up.</h3><p>Your report is pending review. You can check its status in Settings → Privacy & security → Reports & safety.</p><small>Reference ${esc(result.report.id)}</small></div>`;
      notify("Report submitted privately.");
    }, () => dialog.close());
  }
  async function reports() {
    const body = shell("Reports & safety", "Your reports stay private. Status changes reflect the review team’s progress, not an automatic finding.");
    body.innerHTML = '<p role="status">Loading reports...</p>';
    const current = version;
    try {
      const result = await api(hooks.user()?.isAdmin ? "/api/admin/reports" : "/api/reports");
      if (version !== current) return;
      body.innerHTML = result.reports.map(report => `<article class="studio-reply"><span class="studio-chip">${esc(report.status)}</span><h4>${esc(report.targetName)} · ${esc(report.reason)}</h4><small>${esc(date(report.createdAt))}</small>${hooks.user()?.isAdmin ? `<p>${esc(report.details)}</p>${report.evidence.map(item => `<blockquote>${esc(item.text || item.attachmentName)}<small>${esc(date(item.timestamp))}</small></blockquote>`).join("")}<label>Review status<select data-review="${report.id}">${["pending", "reviewed", "actioned", "dismissed"].map(status => `<option${report.status === status ? " selected" : ""}>${status}</option>`).join("")}</select></label>` : ""}</article>`).join("") || '<div class="studio-empty"><h3>No reports here.</h3><p>Report an account from its conversation menu if you need help.</p></div>';
      body.insertAdjacentHTML("beforeend", errorHtml + (hooks.user()?.isAdmin ? '<p class="studio-note">Administrators: changing report status does not suspend an account. Use existing account administration controls for an independently reviewed restriction.</p>' : ""));
      body.querySelectorAll("[data-review]").forEach(select => select.addEventListener("change", async () => {
        select.disabled = true;
        try {
          await api(`/api/admin/reports/${select.dataset.review}`, { method: "PATCH", body: JSON.stringify({ status: select.value }) });
          select.closest("article").querySelector(".studio-chip").textContent = select.value;
          notify("Review status saved.");
        }
        catch (error) { showError(error); await reports(); }
        finally { select.disabled = false; }
      }));
    } catch (error) { body.innerHTML = errorHtml; showError(error); }
  }
  async function insertReply(shortcut) {
    const result = await api("/api/business");
    if (!result.profile?.enabled) throw new Error("Enable your business profile to use quick replies.");
    const reply = result.replies.find(item => item.shortcut.toLowerCase() === shortcut.toLowerCase());
    if (!reply) throw new Error(`No saved reply matches /${shortcut}.`);
    hooks.input.value = reply.text; hooks.input.dispatchEvent(new Event("input", { bubbles: true })); hooks.input.focus();
    notify("Reply inserted. Review it before sending.");
  }
  async function chooseReply() {
    const body = shell("A considered reply, in a click.", "Choose a saved response, then review it in your composer before sending.");
    body.innerHTML = '<p role="status">Loading replies...</p>';
    const current = version;
    try {
      const result = await api("/api/business");
      if (version !== current) return;
      body.innerHTML = '<div class="studio-replies"></div>' + errorHtml;
      if (!result.profile?.enabled || !result.replies.length) body.querySelector(".studio-replies").innerHTML = '<p class="studio-note">Create saved replies in Business Studio → Quick replies first.</p>';
      result.replies.forEach(reply => body.querySelector(".studio-replies").append(button(`/${reply.shortcut} — ${reply.text}`, () => {
        hooks.input.value = reply.text; hooks.input.dispatchEvent(new Event("input", { bubbles: true })); dialog.close(); hooks.input.focus();
      }, "studio-reply-button")));
    } catch (error) { body.innerHTML = errorHtml; showError(error); }
  }
  hooks.input.addEventListener("keydown", event => {
    const match = hooks.input.value.match(/^\/([a-z0-9_-]+)$/i);
    if (event.key === "Tab" && match && !event.shiftKey && !hooks.input.disabled) {
      event.preventDefault(); insertReply(match[1]).catch(showError);
    }
  });
  dialog.addEventListener("close", () => { if (dialog.open) return; version++; dialog.replaceChildren(); data = null; photo = ""; });
  return { open, customer, reportContact, reports, chooseReply };
};
