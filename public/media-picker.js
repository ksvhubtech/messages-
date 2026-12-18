window.createBloomMediaPicker = function ({ picker, userId, chatId, canUse, stage, stageGiphy, notify }) {
  const emojiPanel = picker.querySelector(".emoji-panel");
  const panel = picker.querySelector(".media-panel");
  const search = panel.querySelector("input[type=search]");
  const upload = panel.querySelector("input[type=file]");
  const source = panel.querySelector("select");
  const grid = panel.querySelector(".media-grid");
  const status = panel.querySelector(".media-status");
  const more = panel.querySelector(".media-more");
  const attribution = panel.querySelector(".media-attribution");
  const categories = panel.querySelector(".gif-categories");
  function updateVisualViewport() {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const keyboardInset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
    picker.style.setProperty("--mobile-keyboard-inset", `${keyboardInset}px`);
    picker.style.setProperty("--mobile-visual-height", `${viewport.height}px`);
  }
  updateVisualViewport();
  window.addEventListener("resize", updateVisualViewport);
  if (window.visualViewport) {
    window.visualViewport.addEventListener("resize", updateVisualViewport);
    window.visualViewport.addEventListener("scroll", updateVisualViewport);
  }
  const gifCategories = [
    ["Trending", ""], ["Happy", "happy"], ["Laugh", "laughing"], ["Love", "love"],
    ["Reactions", "reaction"], ["Celebrations", "celebration"], ["Hello", "hello"],
    ["Thank you", "thank you"], ["Sad", "sad"], ["Surprised", "surprised"],
    ["Dance", "dance"], ["Animals", "cute animals"], ["Good morning", "good morning"],
    ["Good night", "good night"]
  ];
  categories.replaceChildren(...gifCategories.map(([label, query]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.dataset.query = query;
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => { search.value = query; render(); });
    return button;
  }));
  let mode = "emojis";
  let version = 0;
  let offset = 0;
  let nextOffset = 0;
  let database;
  const packs = {
    Faces: ["Hello", "Happy", "Laugh", "Wow", "Oops", "Cool"],
    Love: ["Love", "Hug", "Miss you", "Thank you", "Besties", "Care"],
    Celebrations: ["Hooray", "Well done", "Party", "Congrats", "Cheers", "You rock"],
    Everyday: ["Good morning", "Good night", "Coffee time", "Busy", "On my way", "Okay"]
  };

  function fail(error) {
    console.error("Media picker:", error);
    status.textContent = error.message;
    notify(error.message);
  }
  async function db() {
    if (database) return database;
    database = await new Promise((resolve, reject) => {
      const request = indexedDB.open("bloom-media-favorites", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("items", { keyPath: "id" });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("Cannot open favorites storage. Check browser storage permissions."));
      request.onblocked = () => reject(new Error("Favorites storage is blocked by another tab. Close it and retry."));
    });
    return database;
  }
  async function stored(action, item) {
    const owner = userId();
    if (!owner) throw new Error("Sign in to use favorites.");
    const connection = await db();
    return new Promise((resolve, reject) => {
      const transaction = connection.transaction("items", action === "list" ? "readonly" : "readwrite");
      const store = transaction.objectStore("items");
      let result;
      const request = store.getAll();
      request.onsuccess = () => {
        const items = request.result.filter(entry => entry.owner === owner);
        if (action === "list") result = items;
        if (action === "save") {
          if (items.length >= 24 || items.reduce((sum, entry) => sum + (entry.file?.size || 0), 0) + (item.file?.size || 0) > 30 * 1024 * 1024) {
            transaction.abort();
            return;
          }
          store.put({ ...item, id: crypto.randomUUID(), owner });
        }
        if (action === "delete" && items.some(entry => entry.id === item.id)) store.delete(item.id);
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = transaction.onerror = () => reject(new Error("Could not save favorites. Limit: 24 items / 30 MB. Remove an item or check available browser storage."));
    });
  }
  function sticker(name, pack, index) {
    return drawBloomSticker(name, pack, index);
  }
  function canvasFile(canvas, name) {
    return new Promise((resolve, reject) => canvas.toBlob(blob => {
      if (!blob) reject(new Error("Could not create sticker."));
      else resolve(new File([blob], `${name}.png`, { type: "image/png" }));
    }, "image/png"));
  }
  function validFile(file) {
    if (!file || !["image/png", "image/jpeg", "image/webp", "image/gif"].includes(file.type) ||
      !/\.(png|jpe?g|webp|gif)$/i.test(file.name)) throw new Error("Choose a PNG, JPEG, WebP sticker or GIF.");
    if (!file.size || file.size > 10 * 1024 * 1024) throw new Error("Stickers and GIFs must be non-empty and 10 MB or smaller.");
  }
  function tile({ name, preview, file, kind, saved, giphy }) {
    const card = document.createElement("div");
    card.className = "media-card";
    const select = document.createElement("button");
    select.type = "button";
    select.className = "media-select";
    select.setAttribute("aria-label", `Use ${name}`);
    select.title = name;
    select.append(preview);
    const caption = document.createElement("span");
    caption.textContent = name;
    select.append(caption);
    select.addEventListener("click", async () => {
      if (!canUse()) return;
      const owner = userId();
      const recipient = chatId();
      select.disabled = true;
      try {
        const value = giphy ? await BloomGiphy.resolve(giphy) : await file();
        if (!giphy) validFile(value);
        if (owner !== userId() || recipient !== chatId() || !canUse()) return;
        if (giphy) stageGiphy(value);
        else stage(value, kind);
        picker.classList.add("hidden");
      } catch (error) { fail(error); }
      finally { select.disabled = false; }
    });
    const favorite = document.createElement("button");
    favorite.type = "button";
    favorite.className = "media-favorite";
    favorite.textContent = saved ? "Remove favorite" : "Save favorite";
    favorite.addEventListener("click", async () => {
      const owner = userId();
      favorite.disabled = true;
      try {
        if (saved) {
          await stored("delete", saved);
          await render();
        } else {
          const value = giphy ? null : await file();
          if (!giphy) validFile(value);
          if (owner !== userId()) return;
          await stored("save", { name, kind, ...(giphy ? { giphy: { id: giphy.id, type: giphy.type } } : { file: value }) });
          favorite.textContent = "Saved";
          notify("Saved to this browser's favorites.");
        }
      } catch (error) { favorite.disabled = false; fail(error); }
    });
    card.append(select, favorite);
    grid.append(card);
  }
  function image(url, name) {
    const img = document.createElement("img");
    img.src = url;
    img.alt = name;
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.addEventListener("error", () => { status.textContent = "Some previews could not load. Search again or check your connection."; });
    return img;
  }
  const previewUrls = [];
  function clear() {
    grid.replaceChildren();
    for (const url of previewUrls) URL.revokeObjectURL(url);
    previewUrls.length = 0;
  }
  async function render(append = false) {
    const current = ++version;
    const owner = userId();
    const kind = mode === "gifs" ? "gif" : "sticker";
    const query = search.value.trim();
    categories.hidden = mode !== "gifs" || source.value !== "online";
    for (const button of categories.children) {
      button.setAttribute("aria-pressed", String(button.dataset.query === query.toLowerCase()));
    }
    more.hidden = true;
    attribution.hidden = !["online", "giphy-favorites"].includes(source.value);
    if (!append) { clear(); offset = 0; }
    status.textContent = "Loading...";
    try {
      if (source.value === "online") {
        const result = await BloomGiphy.search(mode, query, offset);
        if (current !== version || owner !== userId()) return;
        for (const item of result.items) {
          tile({ name: item.title, kind, preview: image(item.url, item.title), giphy: { id: item.id, type: item.type } });
        }
        nextOffset = result.nextOffset;
        more.hidden = !result.hasMore;
        status.textContent = result.items.length ? "Select to preview in your message. Press Send when ready." : "No results. Try another search.";
      } else if (["favorites", "giphy-favorites"].includes(source.value)) {
        const items = await stored("list");
        if (current !== version || owner !== userId()) return;
        for (const item of items.filter(entry => entry.kind === kind &&
          Boolean(entry.giphy) === (source.value === "giphy-favorites") && entry.name.toLowerCase().includes(query.toLowerCase()))) {
          if (item.giphy) {
            const reference = document.createElement("span");
            reference.textContent = "GIPHY";
            tile({ name: item.name, kind, preview: reference, giphy: item.giphy, saved: item });
            continue;
          }
          const url = URL.createObjectURL(item.file);
          previewUrls.push(url);
          tile({ name: item.name, kind, preview: image(url, item.name), file: async () => item.file, saved: item });
        }
        status.textContent = grid.children.length ? "Favorites are private to this account in this browser." : "No favorites yet. Save a sticker or upload your own.";
      } else {
        for (const [pack, names] of Object.entries(packs)) {
          if (source.value !== "builtin" && source.value !== pack) continue;
          names.forEach((name, index) => {
            if (!`${pack} ${name}`.toLowerCase().includes(query.toLowerCase())) return;
            tile({ name, kind, preview: sticker(name, pack, index), file: () => canvasFile(sticker(name, pack, index), `Bloom ${name}`) });
          });
        }
        status.textContent = `${grid.children.length} original Bloom stickers. Select one, then press Send.`;
      }
    } catch (error) {
      if (current === version && owner === userId()) fail(error);
    }
  }
  function changeMode(value) {
    mode = value;
    picker.classList.toggle("gif-picker-expanded", mode === "gifs");
    version++;
    emojiPanel.hidden = mode !== "emojis";
    panel.hidden = mode === "emojis";
    categories.hidden = true;
    picker.querySelectorAll("[data-media-mode]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.mediaMode === mode)));
    clear();
    if (mode === "emojis") return;
    search.value = "";
    source.replaceChildren(...[
      ...(mode === "stickers" ? [["builtin", "All Bloom stickers"], ...Object.keys(packs).map(pack => [pack, pack])] : []),
      ["favorites", "My uploads & favorites"], ["online", "Search GIPHY"], ["giphy-favorites", "Saved GIPHY"]
    ].map(([value, name]) => new Option(name, value)));
    source.value = mode === "stickers" ? "builtin" : "online";
    render();
  }
  picker.querySelectorAll("[data-media-mode]").forEach(button => button.addEventListener("click", () => changeMode(button.dataset.mediaMode)));
  panel.querySelector(".media-search-form").addEventListener("submit", event => { event.preventDefault(); render(); });
  source.addEventListener("change", () => render());
  more.addEventListener("click", () => { offset = nextOffset; render(true); });
  upload.addEventListener("change", async () => {
    const file = upload.files[0];
    if (!file) return;
    const owner = userId();
    const recipient = chatId();
    try {
      validFile(file);
      const kind = mode === "gifs" ? "gif" : "sticker";
      if (mode === "gifs" && file.type !== "image/gif") throw new Error("Choose an animated GIF for the GIF tab.");
      const save = panel.querySelector(".media-save-upload").checked;
      if (save) await stored("save", { name: file.name, kind, file });
      if (owner === userId() && recipient === chatId() && canUse()) { stage(file, kind); picker.classList.add("hidden"); }
      if (save) notify("Upload saved to this browser's favorites.");
    } catch (error) { fail(error); }
    finally { upload.value = ""; }
  });
  new MutationObserver(() => {
    if (!picker.classList.contains("hidden")) {
      if (mode !== "emojis") render();
    } else { version++; clear(); }
  }).observe(picker, { attributes: true, attributeFilter: ["class"] });
};
