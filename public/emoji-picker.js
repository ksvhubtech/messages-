window.createBloomEmojiPicker = function ({ picker, toggle, input, notify, beforeOpen }) {
  const search = picker.querySelector(".emoji-search input");
  const tabs = picker.querySelector(".emoji-categories");
  const grid = picker.querySelector(".emoji-grid");
  const status = picker.querySelector(".emoji-status");
  let data;
  let loading = false;
  let category = 0;
  const labels = ["Smileys", "People", "Animals", "Food", "Travel", "Activities", "Objects", "Symbols", "Flags"];

  function close() {
    picker.classList.add("hidden");
  }

  function render() {
    if (!data) return;
    const query = search.value.trim().toLowerCase();
    const groups = query ? data.categories : [data.categories[category]];
    const emojis = groups.flatMap(group => group.emojis).filter(item =>
      !query || `${item.name} ${item.keywords} ${item.emoji}`.toLowerCase().includes(query));
    const fragment = document.createDocumentFragment();
    for (const item of emojis) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = item.emoji;
      button.dataset.emoji = item.emoji;
      button.title = item.name;
      button.setAttribute("aria-label", item.name);
      fragment.append(button);
    }
    grid.replaceChildren(fragment);
    grid.scrollTop = 0;
    status.textContent = query ? `${emojis.length} results` : data.categories[category].name;
    [...tabs.children].forEach((tab, index) => tab.setAttribute("aria-pressed", String(!query && index === category)));
  }

  async function load() {
    if (data || loading) return;
    loading = true;
    status.textContent = "Loading emojis...";
    try {
      const response = await fetch("/vendor/emoji-data.json");
      if (!response.ok) throw new Error(`Could not load emojis (${response.status}). Close and reopen to retry.`);
      data = await response.json();
      tabs.replaceChildren(...data.categories.map((group, index) => {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.textContent = labels[index] || group.name;
        tab.title = group.name;
        tab.addEventListener("click", () => { category = index; search.value = ""; render(); });
        return tab;
      }));
      render();
    } catch (error) {
      data = null;
      status.textContent = error.message;
      console.error("Could not load emoji picker:", error);
    } finally {
      loading = false;
    }
  }

  toggle.addEventListener("click", () => {
    if (input.disabled) return;
    beforeOpen();
    picker.classList.toggle("hidden");
    if (!picker.classList.contains("hidden")) {
      load();
      if (!picker.querySelector(".emoji-panel").hidden) search.focus();
    }
  });
  search.addEventListener("input", render);
  grid.addEventListener("click", event => {
    const button = event.target.closest("[data-emoji]");
    if (!button || input.disabled) return;
    const start = input.selectionStart;
    const end = input.selectionEnd;
    if (input.value.length - (end - start) + button.dataset.emoji.length > input.maxLength) {
      notify("Your message is too long to add another emoji.");
      return;
    }
    input.setRangeText(button.dataset.emoji, start, end, "end");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus();
  });
  document.addEventListener("click", event => {
    if (!picker.contains(event.target) && !toggle.contains(event.target)) close();
  });
  picker.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); toggle.focus(); }
  });
  new MutationObserver(() => toggle.setAttribute("aria-expanded", String(!picker.classList.contains("hidden"))))
    .observe(picker, { attributes: true, attributeFilter: ["class"] });
};
