window.createBloomSpaces = function createBloomSpaces(hooks) {
  const { api, escapeHtml: esc, showToast: notify } = hooks;
  const dialog = document.querySelector("#workspace-dialog");
  const title = document.querySelector("#workspace-title");
  const subtitle = document.querySelector("#workspace-subtitle");
  const body = document.querySelector("#workspace-body");
  let view = "all";
  let communities = [];
  let activeCommunity = null;
  let pendingLinkHandled = false;
  let workspaceVersion = 0;
  let contacts = [];
  const isGroup = (chat) => ["group", "announcement"].includes(chat?.kind);

  function open(heading, description) {
    workspaceVersion++;
    title.textContent = heading;
    subtitle.textContent = description;
    body.innerHTML = '<div class="workspace-loading" role="status">Loading…</div>';
    window.BloomNavigation.showSection(dialog, "nav-messages");
    return workspaceVersion;
  }
  function fail(error) {
    console.error("Bloom workspace:", error);
    notify(error.message);
  }
  function button(label, action, className = "workspace-button") {
    const node = document.createElement("button");
    node.type = "button";
    node.className = className;
    node.textContent = label;
    node.addEventListener("click", async () => {
      node.disabled = true;
      try { await action(); } catch (error) { fail(error); }
      finally { node.disabled = false; }
    });
    return node;
  }
  function displayQr(target, value) {
    const qr = qrcode(0, "M");
    qr.addData(value);
    qr.make();
    target.innerHTML = qr.createSvgTag({ scalable: true, margin: 4 });
    target.querySelector("svg").setAttribute("role", "img");
    target.querySelector("svg").setAttribute("aria-label", "Scan this Bloom invitation");
  }
  async function copy(value) {
    await navigator.clipboard.writeText(value);
    notify("Link copied.");
  }
  function actionsMenu() {
    open("Start something new", "One person or your whole circle. Choose how you want to connect.");
    body.replaceChildren();
    const grid = document.createElement("div");
    grid.className = "workspace-action-grid";
    for (const [label, caption, action] of [
      ["New conversation", "Connect privately with a Bloom ID", () => { dialog.close(); hooks.openConnect(); }],
      ["New group", "A shared chat for up to 50 members", () => createSpace(false)],
      ["New community", "Bring groups together with an announcements space", () => createSpace(true)],
      ["Create call link", "A private audio or video room for up to 4 people", callLink],
      ["Share my profile", "Share your Bloom contact QR without sharing your phone", () => contactQr(hooks.user())],
      ["Backup & restore", "Encrypted downloads, recovery and scheduled server copies", transfer],
      ["Business Studio", "Your storefront and thoughtful customer messaging", () => { dialog.close(); hooks.openBusiness(); }]
    ]) {
      const card = button(label, action, "workspace-action-card");
      const small = document.createElement("small");
      small.textContent = caption;
      card.append(small);
      grid.append(card);
    }
    body.append(grid);
  }
  async function createSpace(community, communityId = "") {
    const version = open(community ? "Create a community" : "Create a group", community ? "Announcements keep everyone informed. Add focused groups as your community grows." : "Choose a name and invite people you’re connected with.");
    const result = await api("/api/contacts");
    if (version !== workspaceVersion) return;
    contacts = result.contacts;
    const allowed = communityId ? new Set((await api(`/api/groups/${encodeURIComponent(communities.find((item) => item.id === communityId).announcementId)}`)).group.members.map((member) => member.id)) : null;
    const choices = contacts.filter((contact) => !allowed || allowed.has(contact.id));
    body.innerHTML = `<form id="space-create-form" class="workspace-form">
      <label>Name<input name="name" maxlength="80" required placeholder="${community ? "e.g. Bloom neighbourhood" : "e.g. Weekend plans"}"></label>
      <label>Description<textarea name="description" rows="2" maxlength="500" placeholder="What brings this space together?"></textarea></label>
      <fieldset><legend>Invite connected contacts <span>Optional · up to 49</span></legend>
      <div class="workspace-member-picker">${choices.length ? choices.map((contact) => `<label class="workspace-check"><input type="checkbox" name="members" value="${esc(contact.bloomId)}"><span><strong>${esc(contact.name)}</strong><small>${esc(contact.bloomId)}</small></span></label>`).join("") : '<p class="workspace-empty">No eligible contacts yet. Create the space, then share an invite link.</p>'}</div></fieldset>
      <p role="status" id="space-create-error"></p>
      <div class="workspace-footer"><button class="workspace-primary" type="submit">Create ${community ? "community" : "group"}</button></div>
    </form>`;
    body.querySelector("form").addEventListener("submit", async (event) => {
      event.preventDefault();
      const submit = event.submitter;
      submit.disabled = true;
      try {
        const values = new FormData(event.target);
        const created = await api(community ? "/api/communities" : "/api/groups", { method: "POST", body: JSON.stringify({
          name: values.get("name"), description: values.get("description"), memberBloomIds: values.getAll("members"), ...(communityId ? { communityId } : {})
        }) });
        view = community ? "communities" : "groups";
        activeCommunity = created.community?.id || communityId || null;
        await refreshCommunities();
        await hooks.reload();
        dialog.close();
        await hooks.select(created.chatId);
        updateNavigation();
      } catch (error) { body.querySelector("#space-create-error").textContent = error.message; }
      finally { submit.disabled = false; }
    });
    body.querySelector('input[name="name"]').focus();
  }
  async function refreshCommunities() {
    const result = await api("/api/communities");
    communities = result.communities;
    if (activeCommunity && !communities.some((community) => community.id === activeCommunity)) activeCommunity = null;
  }
  function updateNavigation() {
    document.querySelectorAll("[data-space-view]").forEach((tab) => tab.setAttribute("aria-pressed", String(tab.dataset.spaceView === view)));
    document.querySelector("#community-context").classList.toggle("hidden", view !== "communities" || !activeCommunity);
    const community = communities.find((entry) => entry.id === activeCommunity);
    document.querySelector("#community-context-name").textContent = community?.name || "Communities";
    document.querySelector("#community-add-group").classList.toggle("hidden", !community?.adminIds.includes(hooks.user()?.id));
    document.querySelector("#search").placeholder = view === "communities" ? "Search communities and conversations" : "Search conversations";
  }
  function filter(chats) {
    if (view === "groups") return chats.filter((chat) => chat.kind === "group");
    if (view === "direct") return chats.filter((chat) => !isGroup(chat));
    if (view === "communities") return activeCommunity ? chats.filter((chat) => chat.communityId === activeCommunity) : [];
    return chats;
  }
  function renderCommunityList(container, query) {
    if (view !== "communities" || activeCommunity) return false;
    const list = communities.filter((community) => community.name.toLowerCase().includes(query.toLowerCase()));
    container.innerHTML = list.length ? list.map((community) => `<button class="community-card" data-community="${esc(community.id)}"><span class="community-icon" aria-hidden="true">C</span><span><strong>${esc(community.name)}</strong><small>${community.memberCount} members · ${community.groups.length} groups</small><span>${esc(community.description)}</span></span><span aria-hidden="true">›</span></button>`).join("") :
      '<div class="workspace-empty">Your communities will appear here.<br>Create one using the + button.</div>';
    container.querySelectorAll("[data-community]").forEach((card) => card.addEventListener("click", () => {
      activeCommunity = card.dataset.community;
      updateNavigation();
      hooks.render();
    }));
    return true;
  }
  function appendDiscoverableGroups(container, chats) {
    if (view !== "communities" || !activeCommunity) return;
    const community = communities.find((entry) => entry.id === activeCommunity);
    const joined = new Set(chats.map((chat) => chat.id));
    const query = document.querySelector("#search").value.trim().toLowerCase();
    const available = (community?.groups || []).filter((group) => !joined.has(group.id) && group.name.toLowerCase().includes(query));
    if (!available.length) return;
    const section = document.createElement("section");
    section.className = "community-discover";
    const heading = document.createElement("h3"); heading.textContent = "More groups to join"; section.append(heading);
    for (const group of available) {
      section.append(button(`${group.name} · ${group.memberCount} members · Join`, async () => {
        const result = await api(`/api/communities/${community.id}/groups/${group.id}/join`, { method: "POST", body: "{}" });
        await refreshCommunities(); await hooks.reload(); await hooks.select(result.chatId);
      }, "workspace-contact-option"));
    }
    container.append(section);
  }
  function applyAppearance(chat) {
    const target = document.querySelector("#active-chat");
    const appearance = chat?.appearance || { theme: "sage", wallpaper: "plain" };
    target.dataset.chatTheme = appearance.theme;
    target.dataset.wallpaper = appearance.wallpaper;
    target.style.setProperty("--chat-wallpaper", appearance.wallpaper === "image" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(appearance.image) ? `url("${appearance.image}")` : "none");
  }
  async function refreshForView() {
    if (view === "communities") {
      await refreshCommunities();
      updateNavigation();
    }
  }
  async function appearance() {
    const chat = hooks.selected();
    if (!chat) return;
    open("Conversation appearance", "Make this space yours. These settings are private to your account.");
    let image = chat.appearance?.image || "";
    body.innerHTML = `<form class="workspace-form" id="appearance-form">
      <label>Colour theme<select name="theme"><option value="sage">Sage · calm green</option><option value="ocean">Ocean · cool blue</option><option value="rose">Rose · warm blush</option><option value="slate">Slate · neutral grey</option></select></label>
      <label>Wallpaper<select name="wallpaper"><option value="plain">Plain</option><option value="dots">Soft dots</option><option value="grid">Fine grid</option><option value="image">My photo</option></select></label>
      <label>Wallpaper image<input type="file" id="wallpaper-upload" accept="image/jpeg,image/png,image/webp"></label>
      <div class="appearance-preview">A little more connected.<span>Your messages stay easy to read.</span></div>
      <p class="workspace-error" role="status"></p><div class="workspace-footer"><button class="workspace-primary" type="submit">Save appearance</button></div></form>`;
    const form = body.querySelector("form");
    form.elements.theme.value = chat.appearance?.theme || "sage";
    form.elements.wallpaper.value = chat.appearance?.wallpaper || "plain";
    const previewTheme = () => {
      const colours = { sage: ["#e9f1e4", "#315a40"], ocean: ["#e0eff8", "#245c79"], rose: ["#f6e5e8", "#8d4558"], slate: ["#e4e9ef", "#45596c"] };
      const [background, colour] = colours[form.elements.theme.value];
      const preview = form.querySelector(".appearance-preview");
      preview.style.backgroundColor = background;
      preview.style.color = colour;
    };
    form.elements.theme.addEventListener("change", previewTheme);
    previewTheme();
    form.querySelector("#wallpaper-upload").addEventListener("change", async (event) => {
      try {
        const file = event.target.files[0];
        if (!file) return;
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) throw Error("Choose a JPEG, PNG or WebP under 10 MB.");
        const bitmap = await createImageBitmap(file);
        try {
          const canvas = document.createElement("canvas");
          const ratio = Math.min(1, 960 / Math.max(bitmap.width, bitmap.height));
          canvas.width = Math.round(bitmap.width * ratio); canvas.height = Math.round(bitmap.height * ratio);
          canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
          const photo = canvas.toDataURL("image/jpeg", 0.45);
          if (photo.length > 90000) throw Error("Choose a simpler or smaller wallpaper image.");
          image = photo;
          form.elements.wallpaper.value = "image";
          form.querySelector(".workspace-error").textContent = "Wallpaper ready.";
        } finally { bitmap.close(); }
      } catch (error) { form.querySelector(".workspace-error").textContent = error.message; }
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault(); event.submitter.disabled = true;
      try {
        if (form.elements.wallpaper.value === "image" && !image) throw Error("Choose a wallpaper image first.");
        await api(`/api/chats/${encodeURIComponent(chat.id)}/appearance`, { method: "PUT", body: JSON.stringify({
          theme: form.elements.theme.value, wallpaper: form.elements.wallpaper.value, image
        }) });
        await hooks.reload(); applyAppearance(hooks.selected()); dialog.close(); notify("Appearance saved.");
      } catch (error) { form.querySelector(".workspace-error").textContent = error.message; }
      finally { event.submitter.disabled = false; }
    });
  }
  async function details() {
    const chat = hooks.selected();
    if (!chat) return;
    if (!isGroup(chat)) return contactQr({ name: chat.name, bloomId: chat.bloomId });
    const version = open("Group details", "People, permissions and invitations in one place.");
    const { group } = await api(`/api/groups/${encodeURIComponent(chat.id)}`);
    if (version !== workspaceVersion) return;
    const admin = group.adminIds.includes(hooks.user().id);
    body.innerHTML = `<div class="workspace-space-summary"><span class="community-icon">${group.kind === "announcement" ? "A" : "G"}</span><div><h3>${esc(group.name)}</h3><p>${esc(group.description || "No description yet.")}</p><small>${group.members.length} members · ${group.kind === "announcement" ? "Admins can post" : "Everyone can post"}</small></div></div>
      ${admin ? `<form class="workspace-form" id="edit-group"><label>Name<input name="name" maxlength="80" required value="${esc(group.name)}"></label><label>Description<textarea name="description" maxlength="500">${esc(group.description)}</textarea></label><label>Group photo<input type="file" name="photo" accept="image/jpeg,image/png,image/webp"></label><button class="workspace-button" type="submit">Save group details</button></form>` : ""}
      <h3 class="workspace-section-heading">Members</h3><div id="group-member-list"></div><div class="workspace-footer" id="group-actions"></div>`;
    const list = body.querySelector("#group-member-list");
    for (const member of group.members) {
      const row = document.createElement("div");
      row.className = "workspace-person-row";
      row.innerHTML = `<span><strong>${esc(member.name)}</strong><small>${esc(member.bloomId)}${group.adminIds.includes(member.id) ? " · Admin" : ""}</small></span>`;
      if (admin && member.id !== hooks.user().id) {
        row.append(button(group.adminIds.includes(member.id) ? "Make member" : "Make admin", () => memberAction(group, group.adminIds.includes(member.id) ? "demote" : "promote", member.id)));
        row.append(button("Remove", () => memberAction(group, "remove", member.id), "workspace-danger"));
      }
      list.append(row);
    }
    const actions = body.querySelector("#group-actions");
    if (admin) {
      actions.append(button("Add members", async () => {
        const available = (await api("/api/contacts")).contacts.filter((contact) => !group.members.some((member) => member.id === contact.id));
        open("Add group members", "Only connected contacts can be added directly. Others can join using an invitation.");
        body.innerHTML = `<form class="workspace-form"><div class="workspace-member-picker">${available.map((contact) => `<label class="workspace-check"><input name="members" type="checkbox" value="${esc(contact.bloomId)}"><span>${esc(contact.name)}</span></label>`).join("") || "<p>No new connected contacts.</p>"}</div><button class="workspace-primary" type="submit">Add selected members</button><p role="status"></p></form>`;
        body.querySelector("form").addEventListener("submit", async (event) => {
          event.preventDefault(); event.submitter.disabled = true;
          try {
            await api(`/api/groups/${group.id}/members`, { method: "PUT", body: JSON.stringify({ action: "add", memberBloomIds: new FormData(event.target).getAll("members") }) });
            await refreshCommunities(); await hooks.reload(); await details();
          } catch (error) { event.target.querySelector("p").textContent = error.message; }
          finally { event.submitter.disabled = false; }
        });
      }));
      actions.append(button("Invite link & QR", () => invite(group)));
      const form = body.querySelector("#edit-group");
      form.addEventListener("submit", async (event) => {
        event.preventDefault(); event.submitter.disabled = true;
        try {
          const data = { name: form.elements.name.value, description: form.elements.description.value };
          const file = form.elements.photo.files[0];
          if (file) data.photo = await smallPhoto(file);
          await api(`/api/groups/${group.id}`, { method: "PATCH", body: JSON.stringify(data) });
          await refreshCommunities(); await hooks.reload(); await details();
        } catch (error) { fail(error); }
        finally { event.submitter.disabled = false; }
      });
    }
    actions.append(button("Leave group", async () => {
      await memberAction(group, "leave");
      dialog.close(); hooks.clearSelected(); await refreshCommunities(); await hooks.reload();
    }, "workspace-danger"));
  }
  async function smallPhoto(file) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) throw Error("Choose a JPEG, PNG or WebP photo under 10 MB.");
    const bitmap = await createImageBitmap(file);
    try {
      const canvas = document.createElement("canvas"); canvas.width = canvas.height = 256;
      canvas.getContext("2d").drawImage(bitmap, 0, 0, 256, 256);
      const photo = canvas.toDataURL("image/jpeg", 0.75);
      if (photo.length > 90000) throw Error("This photo is too detailed; choose a smaller image.");
      return photo;
    } finally { bitmap.close(); }
  }
  async function memberAction(group, action, userId) {
    await api(`/api/groups/${group.id}/members`, { method: "PUT", body: JSON.stringify({ action, userId }) });
    await refreshCommunities(); await hooks.reload();
    if (action !== "leave") await details();
  }
  function invite(group) {
    open("Invite to this group", "Anyone with this link can join. Share it only with people you trust.");
    const link = `${location.origin}/app?group=${group.inviteToken}`;
    body.innerHTML = '<div class="workspace-qr"></div><p class="workspace-link"></p><div class="workspace-footer"></div>';
    body.querySelector(".workspace-link").textContent = link;
    displayQr(body.querySelector(".workspace-qr"), link);
    body.querySelector(".workspace-footer").append(button("Copy invite link", () => copy(link)), button("Reset invite link", async () => {
      await api(`/api/groups/${group.id}/members`, { method: "PUT", body: JSON.stringify({ action: "reset-invite" }) });
      await details();
      notify("Old invitation links no longer work.");
    }, "workspace-danger"));
  }
  function contactQr(contact) {
    open(contact.name || "Bloom contact", "Scan to connect on Bloom. Your phone number is not included.");
    const link = `${location.origin}/app?contact=${encodeURIComponent(contact.bloomId)}`;
    body.innerHTML = '<div class="workspace-qr"></div><p class="workspace-contact-id"></p><div class="workspace-footer"></div>';
    body.querySelector(".workspace-contact-id").textContent = contact.bloomId;
    displayQr(body.querySelector(".workspace-qr"), link);
    body.querySelector(".workspace-footer").append(button("Copy contact link", () => copy(link)));
  }
  async function shareContact() {
    const chat = hooks.selected();
    if (!chat) return;
    const version = open("Share a contact", "Send a Bloom contact card into this conversation.");
    const result = await api("/api/contacts");
    if (version !== workspaceVersion) return;
    body.replaceChildren();
    for (const contact of [hooks.user(), ...result.contacts]) {
      body.append(button(`${contact.name}${contact.id === hooks.user().id ? " (you)" : ""} · ${contact.bloomId}`, async () => {
        await api(`/api/chats/${chat.id}/messages`, { method: "POST", body: JSON.stringify({ contactBloomId: contact.bloomId }) });
        await hooks.reloadMessages(); dialog.close(); notify("Contact shared.");
      }, "workspace-contact-option"));
    }
  }
  async function callLink() {
    open("Create a call link", "Audio and video rooms for up to 4 people. Sign-in is required. Rooms last up to 4 hours; empty rooms expire after 10 minutes.");
    body.replaceChildren();
    for (const type of ["audio", "video"]) {
      body.append(button(`Create ${type} room`, async () => {
        if (hooks.busy()) throw Error("Finish the current call first.");
        const result = await api("/api/rooms", { method: "POST", body: JSON.stringify({ type }) });
        const id = result.room.id;
        const link = `${location.origin}/app?room=${encodeURIComponent(id)}`;
        open("Your call link is ready", "Share the link privately, then join when you’re ready.");
        body.innerHTML = '<p class="workspace-link"></p><div class="workspace-footer"></div>';
        body.querySelector(".workspace-link").textContent = link;
        const footer = body.querySelector(".workspace-footer");
        footer.append(button("Copy link", () => copy(link)));
        if (hooks.selected()?.canPost !== false && hooks.selected()) footer.append(button("Send to this chat", async () => {
          await api(`/api/chats/${hooks.selected().id}/messages`, { method: "POST", body: JSON.stringify({ text: `Join my Bloom ${type} call: ${link}` }) });
          await hooks.reloadMessages(); notify("Call link shared.");
        }));
        footer.append(button("Join room", async () => {
          dialog.close(); await window.BloomRooms.open({ type, inviteId: id, iceServers: hooks.iceServers() });
        }, "workspace-primary"));
      }));
    }
  }
  function transfer() {
    dialog.close();
    hooks.openBackup();
  }
  async function afterLogin() {
    await refreshCommunities();
    updateNavigation(); hooks.render();
    if (pendingLinkHandled) return;
    const params = new URLSearchParams(location.search);
    if (params.get("contact")) {
      pendingLinkHandled = true;
      hooks.openConnect(params.get("contact"));
    } else if (params.get("group")) {
      pendingLinkHandled = true;
      const token = params.get("group");
      open("Join a group", "You’ve received a Bloom group invitation. Join only if you trust the person who shared it.");
      body.replaceChildren(button("Join group", async () => {
        const result = await api(`/api/groups/join/${encodeURIComponent(token)}`, { method: "POST", body: "{}" });
        await refreshCommunities(); view = "all"; updateNavigation(); await hooks.reload(); await hooks.select(result.chatId); dialog.close();
      }, "workspace-primary"));
    } else if (params.get("room")) {
      pendingLinkHandled = true;
      const roomId = params.get("room");
      const cleanUrl = new URL(location.href);
      cleanUrl.searchParams.delete("room");
      history.replaceState(history.state, "", cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
      open("You’re invited to a call", "Join this private room when you’re ready. Microphone and camera access are requested only after you join.");
      body.replaceChildren(button("Join call room", async () => {
        if (hooks.busy()) throw Error("Finish the current call first.");
        dialog.close(); await window.BloomRooms.open({ inviteId: roomId, iceServers: hooks.iceServers() });
      }, "workspace-primary"));
    }
  }
  document.querySelector("#workspace-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => { workspaceVersion++; });
  document.querySelector("#open-workspace").addEventListener("click", actionsMenu);
  document.querySelector("#menu-chat-details").addEventListener("click", () => details().catch(fail));
  document.querySelector("#menu-chat-appearance").addEventListener("click", () => appearance().catch(fail));
  document.querySelector("#menu-share-contact").addEventListener("click", () => shareContact().catch(fail));
  document.querySelector("#menu-call-link").addEventListener("click", () => callLink().catch(fail));
  document.querySelector("#account-transfer").addEventListener("click", () => { document.querySelector("#account-dialog").close(); transfer(); });
  document.querySelector("#account-qr").addEventListener("click", () => { document.querySelector("#account-dialog").close(); contactQr(hooks.user()); });
  document.querySelector("#community-back").addEventListener("click", () => { activeCommunity = null; updateNavigation(); hooks.render(); });
  document.querySelector("#community-add-group").addEventListener("click", () => createSpace(false, activeCommunity).catch(fail));
  document.querySelectorAll("[data-space-view]").forEach((tab) => tab.addEventListener("click", async () => {
    view = tab.dataset.spaceView; activeCommunity = null;
    try { if (view === "communities") await refreshCommunities(); updateNavigation(); hooks.render(); }
    catch (error) { fail(error); }
  }));
  document.querySelector("#messages").addEventListener("click", (event) => {
    const contact = event.target.closest("[data-contact-bloom]");
    if (contact) hooks.openConnect(contact.dataset.contactBloom);
  });
  return { filter, renderCommunityList, appendDiscoverableGroups, applyAppearance, refreshForView, afterLogin, isGroup, callLink, details };
};
