function createBloomNavigation(root = document) {
  const account = root.querySelector("#account-dialog");
  const tabs = [...root.querySelectorAll("[data-account-tab]")];
  const panels = [...root.querySelectorAll("[data-account-panel]")];
  const form = root.querySelector("#profile-settings-form");
  function selectAccountTab(name, focus = false) {
    const active = tabs.find(tab => tab.dataset.accountTab === name);
    if (!active) return;
    tabs.forEach(tab => {
      const selected = tab === active;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    });
    panels.forEach(panel => { panel.hidden = panel.dataset.accountPanel !== name; });
    form.hidden = !["profile", "appearance"].includes(name);
    if (focus) active.focus();
  }
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => selectAccountTab(tab.dataset.accountTab));
    tab.addEventListener("keydown", event => {
      let next;
      if (event.key === "ArrowRight") next = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") next = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      else return;
      event.preventDefault();
      selectAccountTab(tabs[next].dataset.accountTab, true);
    });
  });
  form.addEventListener("invalid", event => {
    const panel = event.target.closest("[data-account-panel]");
    if (panel) selectAccountTab(panel.dataset.accountPanel);
  }, true);
  const destinations = {
    "open-calls": "#calls-dialog",
    "open-notifications": "#notifications-dialog",
    "open-requests": "#requests-dialog",
    "profile-menu": "#account-dialog",
    "open-status": "#chat-tools-dialog"
  };
  const navigation = [...root.querySelectorAll(".rail-button")];
  const shell = root.querySelector("#app-shell");
  const workspace = root.querySelector("#navigation-workspace");
  let activeSection = null;
  let activeDestination = "nav-messages";
  const observed = new WeakSet();
  function observeSection(dialog) {
    if (observed.has(dialog)) return;
    observed.add(dialog);
    new MutationObserver(syncNavigation).observe(dialog, { attributes: true, attributeFilter: ["open"] });
    dialog.addEventListener("close", () => {
      if (dialog.open) return;
      releaseSection(dialog);
      syncNavigation();
    });
  }
  function showSection(dialog, id) {
    observeSection(dialog);
    if (activeSection && activeSection !== dialog) activeSection.close();
    activeSection = dialog;
    activeDestination = id;
    workspace.append(dialog);
    dialog.classList.add("navigation-page");
    dialog.setAttribute("role", "region");
    dialog.setAttribute("aria-modal", "false");
    dialog.setAttribute("aria-label", { "open-calls": "Calls", "open-status": "Status", "open-notifications": "Activity", "open-requests": "Requests", "profile-menu": "Settings" }[id]);
    workspace.hidden = false;
    shell.classList.add("section-open");
    if (!dialog.open) dialog.show();
    highlight(id);
    root.querySelector("#workspace-back").textContent = id === "profile-menu" && dialog !== account ? "Back to Settings" : "Back to Messages";
    const heading = dialog.querySelector("h2");
    if (heading) { heading.tabIndex = -1; heading.focus(); }
  }
  function releaseSection(dialog) {
    if (activeSection !== dialog) return;
    activeSection = null;
    workspace.hidden = true;
    shell.classList.remove("section-open");
    highlight("nav-messages");
  }
  function showDialog(dialog) {
    if (dialog.classList.contains("navigation-page")) {
      if (dialog.open) dialog.close();
      releaseSection(dialog);
      dialog.classList.remove("navigation-page");
      dialog.removeAttribute("role");
      dialog.removeAttribute("aria-modal");
      dialog.removeAttribute("aria-label");
      root.body.append(dialog);
    }
    if (!dialog.open) dialog.showModal();
  }
  function highlight(id) {
    navigation.forEach(button => {
      if (button.id === id) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
  }
  function syncNavigation() {
    if (activeSection && !activeSection.open) releaseSection(activeSection);
    if (activeSection?.open) { highlight(activeDestination); return; }
    const active = Object.entries(destinations).find(([, selector]) => {
      const dialog = root.querySelector(selector);
      return dialog.open && (selector !== "#chat-tools-dialog" || dialog.querySelector("h2").textContent === "Bloom Status");
    });
    highlight(active ? active[0] : "nav-messages");
  }
  Object.entries(destinations).forEach(([id, selector]) => {
    const dialog = root.querySelector(selector);
    observeSection(dialog);
    root.querySelector(`#${id}`).addEventListener("click", () => {
      if (id === "profile-menu") selectAccountTab("profile");
    });
  });
  new MutationObserver(syncNavigation).observe(root.querySelector("#chat-tools-dialog h2"), { childList: true, characterData: true, subtree: true });
  root.querySelector("#nav-messages").addEventListener("click", () => {
    for (const dialog of root.querySelectorAll("dialog[open]")) dialog.close();
    if (activeSection) releaseSection(activeSection);
    highlight("nav-messages");
    const input = root.querySelector("#message-input");
    if (window.innerWidth <= 760) {
      root.querySelector("#app-shell").classList.remove("chat-open");
      root.querySelector("#nav-messages").focus();
    } else if (!root.querySelector("#active-chat").classList.contains("hidden") && !input.disabled) input.focus();
    else root.querySelector("#search").focus();
  });
  account.addEventListener("close", () => { account.scrollTop = 0; });
  root.querySelector("#workspace-back").addEventListener("click", () => {
    const destination = activeDestination === "profile-menu" && activeSection !== account ? "#profile-menu" : "#nav-messages";
    root.querySelector(destination).click();
  });
  window.BloomNavigation = { showSection, showDialog };
  return { selectAccountTab, showSection, showDialog };
}
document.addEventListener("DOMContentLoaded", () => createBloomNavigation());
