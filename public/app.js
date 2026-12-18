const appShell = document.querySelector("#app-shell");
const loginScreen = document.querySelector("#login-screen");
const chatList = document.querySelector("#chat-list");
const chatCount = document.querySelector("#chat-count");
const searchInput = document.querySelector("#search");
const emptyState = document.querySelector("#empty-state");
const activeChat = document.querySelector("#active-chat");
const headerPerson = document.querySelector("#header-person");
const messagesElement = document.querySelector("#messages");
const composer = document.querySelector("#composer");
const messageInput = document.querySelector("#message-input");
const toast = document.querySelector("#toast");
const phoneStartForm = document.querySelector("#phone-start-form");
const phoneVerifyForm = document.querySelector("#phone-verify-form");
const phoneNumberInput = document.querySelector("#phone-number");
const phoneCodeInput = document.querySelector("#phone-code");
const phoneNameInput = document.querySelector("#phone-name");
const loginNote = document.querySelector("#login-note");
const connectDialog = document.querySelector("#connect-dialog");
const requestsDialog = document.querySelector("#requests-dialog");
const accountDialog = document.querySelector("#account-dialog");
const confirmDialog = document.querySelector("#confirm-dialog");
const connectForm = document.querySelector("#connect-form");
const requestList = document.querySelector("#requests-list");
const connectFeedback = document.querySelector("#connect-feedback");
const messageSearch = document.querySelector("#message-search");
const messageSearchBar = document.querySelector("#conversation-search");
const conversationMenu = document.querySelector("#conversation-menu");
const emojiPicker = document.querySelector("#emoji-picker");
const blockedNotice = document.querySelector("#blocked-notice");
const callOverlay = document.querySelector("#call-overlay");
const callTitle = document.querySelector("#call-title");
const callStatus = document.querySelector("#call-status");
const callPeerPresence = document.querySelector("#call-peer-presence");
const callKind = document.querySelector("#call-kind");
const callAvatar = document.querySelector("#call-avatar");
const callTimer = document.querySelector("#call-timer");
const remoteVideo = document.querySelector("#remote-video");
const localVideo = document.querySelector("#local-video");
const remoteAudio = document.querySelector("#remote-audio");

let chats = [];
let currentUser = null;
let selectedChatId = null;
let pendingAction = null;
let callState = null;
let callIceServers = [{ urls: "stun:stun.l.google.com:19302" }];
let checkingIncomingCall = false;
let refreshTimer;
let chatSearchTimer;
let chatsRequestSequence = 0;
let toastTimer;
let pendingPhoneNumber = "";
let showingArchived = false;
let profilePhotoDraft = "";

function avatarContents(person) {
  return person.photo ? `<img src="${escapeHtml(person.photo)}" alt="">` : escapeHtml(person.avatar);
}

function applyAccessibility(settings = {}) {
  document.documentElement.dataset.textSize = settings.textSize || "standard";
  document.documentElement.classList.toggle("high-contrast", Boolean(settings.highContrast));
  document.documentElement.classList.toggle("reduce-motion", Boolean(settings.reduceMotion));
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers }
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Something went wrong.");
  return result;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function formatTime(timestamp) {
  if (!timestamp) return "";
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(timestamp);
}

function formatPreviewTime(timestamp) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (date.toDateString() === new Date().toDateString()) return formatTime(timestamp);
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(timestamp);
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 2800);
}

function openConnectDialog() {
  connectFeedback.textContent = "";
  connectFeedback.classList.remove("success");
  connectForm.reset();
  document.querySelector("#bloom-id-input").removeAttribute("aria-invalid");
  connectDialog.showModal();
  document.querySelector("#bloom-id-input").focus();
}

function selectedChat() {
  return chats.find((chat) => chat.id === selectedChatId);
}

function presenceLabel(presence) {
  if (presence === "busy") return "In another call";
  if (presence === "online") return "Online";
  return "Offline";
}

function renderChatHeader(chat) {
  const grouped = ["group", "announcement"].includes(chat.kind);
  headerPerson.innerHTML = `
    <span class="avatar ${escapeHtml(chat.color)}${chat.presence === "online" ? " online" : ""}">${avatarContents(chat)}</span>
    <span class="person-copy">
      <span class="person-name-line"><strong>${escapeHtml(chat.name)}</strong>${grouped ? "" : `<span class="presence-label presence-${escapeHtml(chat.presence || "offline")}">${presenceLabel(chat.presence)}</span>`}</span>
      <span>${grouped ? `${chat.memberCount} members · ${chat.kind === "announcement" ? "Announcements" : "Group conversation"}` : `${chat.businessName ? `Business · ${escapeHtml(chat.businessName)} · ` : ""}Bloom ID · ${escapeHtml(chat.bloomId)}`}${chat.about ? ` · ${escapeHtml(chat.about)}` : ""}</span>
    </span>
  `;
  document.querySelector("#menu-archive-chat").textContent = chat.archived ? "Unarchive chat" : "Archive chat";
  for (const id of ["menu-block-contact", "menu-disconnect", "menu-view-bloom-id", "menu-report-contact"]) document.querySelector(`#${id}`).classList.toggle("hidden", grouped);
  document.querySelector("#menu-business-profile").classList.toggle("hidden", grouped || !chat.businessName);
  spaces.applyAppearance(chat);
}

function renderCallPeerPresence(peer) {
  callPeerPresence.textContent = presenceLabel(peer.presence);
  callPeerPresence.className = `presence-label presence-${peer.presence || "offline"}`;
}

function updateComposerAccess() {
  const chat = selectedChat();
  const grouped = ["group", "announcement"].includes(chat?.kind);
  const unavailable = !chat || chat.blockedByMe || chat.blockedByOther || chat.canPost === false || sendingMessage || editingVideo;
  document.querySelectorAll(".call-header-button").forEach((button) => {
    button.disabled = unavailable || Boolean(callState) || Boolean(window.BloomRooms?.active);
    button.title = callState ? "Finish the current call first" : `Start ${button.id === "video-call" ? "video" : "audio"} call`;
  });
  const blockButton = document.querySelector("#menu-block-contact");
  blockButton.disabled = Boolean(chat?.blockedByOther);
  blockButton.textContent = chat?.blockedByOther ? "This person has blocked you" : "Block this person";
  messageInput.disabled = unavailable;
  document.querySelector("#emoji-picker-toggle").disabled = unavailable;
  document.querySelector("#attach-file").disabled = unavailable;
  document.querySelector("#record-voice").disabled = unavailable;
  document.querySelector("#quick-replies").disabled = unavailable;
  document.querySelector("#live-voice").disabled = unavailable || grouped || Boolean(callState) || Boolean(window.BloomRooms?.active);
  composer.querySelector('.send-button[type="submit"]').disabled = unavailable;
  composer.classList.toggle("composer-disabled", unavailable);
  if (chat?.canPost === false) {
    blockedNotice.textContent = "Only community administrators can post announcements here.";
    blockedNotice.classList.remove("hidden");
  } else if (chat?.blockedByOther) {
    blockedNotice.textContent = "This person has blocked this account. You can no longer send messages.";
    blockedNotice.classList.remove("hidden");
  } else if (chat?.blockedByMe) {
    blockedNotice.textContent = "You blocked this person. Unblock them from your Bloom account to continue.";
    blockedNotice.classList.remove("hidden");
  } else {
    blockedNotice.classList.add("hidden");
  }
}

function applyMessageSearch() {
  const query = messageSearch.value.trim().toLocaleLowerCase();
  const rows = [...messagesElement.querySelectorAll(".message-row")];
  let matches = 0;
  for (const row of rows) {
    const bubble = row.querySelector(".message-bubble");
    const found = !query || bubble.textContent.toLocaleLowerCase().includes(query);
    row.classList.toggle("search-hidden", !found);
    bubble.classList.toggle("search-match", Boolean(query && found));
    if (found && query) matches += 1;
  }
  const previous = messagesElement.querySelector(".no-messages-match");
  if (previous) previous.remove();
  if (query && matches === 0) messagesElement.insertAdjacentHTML("beforeend", '<div class="no-messages-match">No matching messages.</div>');
  document.querySelector("#search-results-count").textContent = query ? `${matches} found` : "";
}

function showEmptyState() {
  if (callState) {
    endCall(true).catch((error) => showToast(error.message));
  }
  selectedChatId = null;
  conversationMenu.classList.add("hidden");
  emojiPicker.classList.add("hidden");
  messageSearchBar.classList.add("hidden");
  blockedNotice.classList.add("hidden");
  emptyState.classList.remove("hidden");
  activeChat.classList.add("hidden");
  appShell.classList.remove("chat-open");
  renderChats();
}

async function loadChats(query = searchInput.value) {
  const requestSequence = ++chatsRequestSequence;
  const result = await api(`/api/chats?q=${encodeURIComponent(query)}`);
  if (requestSequence !== chatsRequestSequence) return;
  chats = result.chats;
  await spaces.refreshForView();
  if (requestSequence !== chatsRequestSequence) return;
  if (!query) detectChatNotifications(chats);
  chatCount.textContent = String(chats.length).padStart(2, "0");
  renderChats();
  const chat = selectedChat();
  if (chat) renderChatHeader(chat);
  const callPeer = chats.find((item) => item.id === callState?.peer.id);
  if (callPeer) {
    callState.peer.presence = callPeer.presence;
    renderCallPeerPresence(callState.peer);
  }
  if (selectedChatId && !chats.some((chat) => chat.id === selectedChatId) && !query) showEmptyState();
}

function renderChats() {
  if (!showingArchived && spaces.renderCommunityList(chatList, searchInput.value.trim())) {
    chatCount.textContent = "";
    return;
  }
  const visibleChats = spaces.filter(chats).filter((chat) => Boolean(chat.archived) === showingArchived);
  document.querySelector("#show-active-chats").setAttribute("aria-pressed", String(!showingArchived));
  document.querySelector("#show-archived-chats").setAttribute("aria-pressed", String(showingArchived));
  chatCount.textContent = String(visibleChats.length).padStart(2, "0");
  if (!visibleChats.length) {
    chatList.innerHTML = `<p class="empty-list">${showingArchived ? "No archived conversations." : "No matching conversations. Check Archived or connect with a Bloom ID."}</p>`;
    if (!showingArchived) spaces.appendDiscoverableGroups(chatList, chats);
    return;
  }
  chatList.innerHTML = visibleChats.map((chat) => `
    <button class="chat-item${chat.id === selectedChatId ? " selected" : ""}${chat.unreadCount ? " unread" : ""}" data-chat-id="${escapeHtml(chat.id)}">
      <span class="avatar ${escapeHtml(chat.color)}${chat.online ? " online" : ""}">${avatarContents(chat)}</span>
      <span class="chat-meta">
        <span class="chat-topline"><span class="chat-name">${escapeHtml(chat.name)}</span><span class="chat-time">${escapeHtml(formatPreviewTime(chat.lastMessageAt))}</span></span>
        <span class="chat-bottomline"><span class="chat-preview">${chat.sentByMe ? "You: " : ""}${escapeHtml(chat.lastMessage)}</span>${chat.unreadCount ? `<span class="unread-badge" aria-label="${chat.unreadCount} unread messages">${chat.unreadCount > 99 ? "99+" : chat.unreadCount}</span>` : ""}</span>
      </span>
    </button>
  `).join("");
  if (!showingArchived) spaces.appendDiscoverableGroups(chatList, chats);
}

async function selectChat(id) {
  if (id !== selectedChatId) {
    lastMessagesSignature = "";
    cancelRecording();
    chatTools.reset();
    clearPendingAttachment();
    messageInput.placeholder = "Write something nice...";
  }
  selectedChatId = id;
  notifications.forEach((item) => { if (item.chatId === id && item.kind === "message") item.read = true; });
  updateNotificationBadges();
  saveNotifications();
  const chat = chats.find((item) => item.id === id);
  if (!chat) return;
  emptyState.classList.add("hidden");
  activeChat.classList.remove("hidden");
  appShell.classList.add("chat-open");
  conversationMenu.classList.add("hidden");
  emojiPicker.classList.add("hidden");
  messageSearch.value = "";
  messageSearchBar.classList.add("hidden");
  renderChatHeader(chat);
  updateComposerAccess();
  renderChats();
  await loadMessages(id);
  if (!messageInput.disabled) messageInput.focus();
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function attachmentHtml(chatId, message, force = false) {
  const attachment = message.attachment;
  if (!attachment) return "";
  const url = `/api/chats/${encodeURIComponent(chatId)}/attachments/${encodeURIComponent(message.id)}`;
  const type = attachment.isVideo ? "video" : attachment.isAudio ? "audio" : attachment.isImage ? "images" : null;
  if (!force && type && chatTools.preferences()[type] === "manual") {
    return `<button type="button" class="manual-media" data-load-media="${escapeHtml(message.id)}">Load ${escapeHtml(attachment.name)} · ${escapeHtml(formatFileSize(attachment.size))}</button>`;
  }
  if (attachment.isVideo) return `<video class="message-video" controls preload="metadata" playsinline src="${url}"></video><small>${escapeHtml(attachment.name)} · Original quality</small>`;
  if (attachment.isAudio) {
    return `<audio class="message-audio" controls preload="metadata" src="${url}"></audio><div class="audio-name">${attachment.name.startsWith("Voice message") ? "🎤 Voice message" : `🎧 ${escapeHtml(attachment.name)}`} · ${escapeHtml(formatFileSize(attachment.size))}</div>`;
  }
  if (attachment.isImage) {
    return `<a href="${url}" target="_blank" rel="noopener"><img class="message-image${attachment.kind === "sticker" ? " message-sticker" : ""}" src="${url}" alt="${escapeHtml(attachment.name)}" loading="lazy"></a>${attachment.kind === "gif" ? '<small class="audio-name">GIF</small>' : ""}`;
  }
  return `<a class="message-file" href="${url}?download=1" download="${escapeHtml(attachment.name)}"><span>📄</span><span><strong>${escapeHtml(attachment.name)}</strong><small>${escapeHtml(formatFileSize(attachment.size))} · Download</small></span></a>`;
}

const MAX_ATTACHMENT_BYTES = 500 * 1024 * 1024;
const attachmentInput = document.querySelector("#attachment-input");
const attachmentPreview = document.querySelector("#attachment-preview");
let pendingAttachment = null;
let pendingAttachmentKind = null;
let pendingGiphy = null;
let queuedAttachments = [];
let sendingMessage = false;
let editingVideo = false;
let currentMessages = [];
let pendingPreviewUrl = null;

function clearPendingAttachment() {
  pendingAttachment = null;
  pendingAttachmentKind = null;
  pendingGiphy = null;
  queuedAttachments = [];
  if (pendingPreviewUrl) URL.revokeObjectURL(pendingPreviewUrl);
  pendingPreviewUrl = null;
  attachmentInput.value = "";
  attachmentPreview.classList.add("hidden");
  document.querySelector("#attachment-edit-tools").hidden = true;
  const previewAudio = document.querySelector("#audio-send-preview");
  previewAudio.pause(); previewAudio.removeAttribute("src"); previewAudio.hidden = true; previewAudio.load();
  const previewVideo = document.querySelector("#video-send-preview");
  previewVideo.pause(); previewVideo.removeAttribute("src"); previewVideo.load();
  document.querySelector("#video-edit-tools").hidden = true;
}

function setPendingAttachment(file, kind = null) {
  if (file.size > MAX_ATTACHMENT_BYTES) {
    showToast("Files must be 500 MB or smaller.");
    attachmentInput.value = "";
    return;
  }
  clearPendingAttachment();
  pendingAttachment = file;
  pendingAttachmentKind = kind;
  const icon = document.querySelector("#attachment-preview-icon");
  if (file.type.startsWith("audio/")) {
    icon.textContent = "🎧";
    pendingPreviewUrl = URL.createObjectURL(file);
    const previewAudio = document.querySelector("#audio-send-preview");
    previewAudio.src = pendingPreviewUrl; previewAudio.hidden = false;
  } else if (file.type.startsWith("video/")) {
    icon.textContent = "▶";
    pendingPreviewUrl = URL.createObjectURL(file);
    document.querySelector("#video-send-preview").src = pendingPreviewUrl;
    document.querySelector("#video-edit-tools").hidden = false;
    document.querySelector("#video-trim-start").value = "0";
    document.querySelector("#video-trim-end").value = "";
    document.querySelector("#video-trim-note").textContent = "Original file is preserved unless you trim. Trimming re-encodes up to 60 seconds in real time, where supported.";
  } else if (file.type.startsWith("image/")) {
    pendingPreviewUrl = URL.createObjectURL(file);
    icon.innerHTML = `<img src="${pendingPreviewUrl}" alt="">`;
  } else {
    icon.textContent = "📄";
  }
  document.querySelector("#attachment-preview-name").textContent = `${file.name} · ${formatFileSize(file.size)}`;
  attachmentPreview.classList.remove("hidden");
  document.querySelector("#attachment-edit-tools").hidden = !["image/png", "image/jpeg", "image/webp"].includes(file.type);
  messageInput.placeholder = "Add a caption (optional)";
  messageInput.focus();
}

function stageGiphy(media) {
  clearPendingAttachment();
  pendingGiphy = { id: media.id, type: media.type };
  const image = document.createElement("img");
  image.src = media.url;
  image.alt = media.title;
  image.referrerPolicy = "no-referrer";
  document.querySelector("#attachment-preview-icon").replaceChildren(image);
  document.querySelector("#attachment-preview-name").textContent = `${media.title} - Powered by GIPHY`;
  attachmentPreview.classList.remove("hidden");
  messageInput.placeholder = "Add a caption (optional)";
  messageInput.focus();
}

let lastMessagesSignature = "";
let lastMessagesIdSignature = "";
async function loadMessages(id) {
  const viewing = document.hasFocus() && !document.hidden;
  const result = await api(`/api/chats/${encodeURIComponent(id)}/messages${viewing ? "?markRead=1" : ""}`);
  if (id !== selectedChatId) return;
  currentMessages = result.messages;
  const openedChat = chats.find((chat) => chat.id === id);
  if (viewing && openedChat?.unreadCount) {
    openedChat.unreadCount = 0;
    renderChats();
  }
  const fullSignature = `${id}|${result.messages.map((m) => `${m.id}:${m.seen ? 1 : 0}:${m.deletedAt || ""}:${m.replyTo?.text || ""}`).join(",")}`;
  const idSignature = `${id}|${result.messages.map((m) => `${m.id}:${m.deletedAt || ""}:${m.replyTo?.text || ""}`).join(",")}`;
  const audioPlaying = [...messagesElement.querySelectorAll("audio")].some((audio) => !audio.paused && !audio.ended);
  if (fullSignature === lastMessagesSignature || (audioPlaying && idSignature === lastMessagesIdSignature)) {
    updateComposerAccess();
    return;
  }
  lastMessagesSignature = fullSignature;
  lastMessagesIdSignature = idSignature;
  const wasNearBottom = messagesElement.scrollHeight - messagesElement.scrollTop - messagesElement.clientHeight < 100;
  if (!result.messages.length) {
    messagesElement.innerHTML = '<div class="date-divider">A new beginning</div>';
  } else {
    messagesElement.innerHTML = `<div class="date-divider">Your conversation</div>` +
      result.messages.map((message) => `
        <div class="message-row${message.sentByMe ? " mine" : ""}" data-message-id="${escapeHtml(message.id)}">
          ${message.sentByMe ? "" : `<span class="message-avatar">${avatarContents(message.sender || chats.find((chat) => chat.id === id) || { avatar: "?" })}</span>`}
          <div class="message-content">
            <div class="message-bubble">${!message.sentByMe && ["group", "announcement"].includes(openedChat?.kind) ? `<div class="group-sender-name">${escapeHtml(message.sender?.name || "Member")}</div>` : ""}${attachmentHtml(id, message)}${message.giphy ? (chatTools.preferences().giphy === "manual" ? `<button type="button" class="manual-media" data-load-giphy="${escapeHtml(message.id)}">Load GIPHY media (contacts GIPHY)</button>` : `<div data-giphy-id="${escapeHtml(message.giphy.id)}" data-giphy-type="${escapeHtml(message.giphy.type)}">Loading GIPHY media...</div>`) : ""}${message.contact ? `<button type="button" class="contact-message-card" data-contact-bloom="${escapeHtml(message.contact.bloomId)}"><strong>${escapeHtml(message.contact.name)}</strong><small>Bloom ID · ${escapeHtml(message.contact.bloomId)}</small><span>Connect with this person</span></button>` : ""}${message.text ? messageTextHtml(message.text) : ""}</div>
            <div class="message-time">${message.automated ? '<span class="automatic-label">Automatic reply</span>' : ""}${escapeHtml(formatTime(message.timestamp))}${message.sentByMe ? ` · <span class="ticks${message.seen ? " seen" : ""}" title="${message.seen ? "Seen" : "Delivered"}">✓✓</span>` : ""}</div>
          </div>
        </div>
      `).join("");
  }

  chatTools.enhance(result.messages);
  BloomGiphy.hydrate(messagesElement);
  function messageTextHtml(text) {
    return text.split(/(https?:\/\/[^\s<>]+)/g).map((part) => /^https?:\/\//.test(part) ?
      `<a href="${escapeHtml(part)}" target="_blank" rel="noopener noreferrer">${escapeHtml(part)}</a>` : escapeHtml(part)).join("");
  }
  applyMessageSearch();
  updateComposerAccess();
  if (wasNearBottom) messagesElement.scrollTop = messagesElement.scrollHeight;
}

async function loadRequests() {
  const result = await api("/api/requests");
  detectRequestNotifications(result.requests);
  document.querySelector("#request-badge").classList.toggle("hidden", result.requests.length === 0);
  if (!result.requests.length) {
    requestList.innerHTML = '<p class="empty-list">No pending requests. Share your Bloom ID to connect.</p>';
    return;
  }
  requestList.innerHTML = result.requests.map((request) => `
    <div class="request-row">
      <span class="avatar ${escapeHtml(request.color)}">${avatarContents(request)}</span>
      <div class="request-person"><strong>${escapeHtml(request.name)}</strong><span>${escapeHtml(request.bloomId)}</span></div>
      <button class="request-action accept" data-request-id="${escapeHtml(request.id)}" data-action="accept">Accept</button>
      <button class="request-action reject" data-request-id="${escapeHtml(request.id)}" data-action="reject" aria-label="Decline request">×</button>
    </div>
  `).join("");
}

async function loadBlockedUsers() {
  const result = await api("/api/blocks");
  const blockedList = document.querySelector("#blocked-list");
  if (!result.users.length) {
    blockedList.innerHTML = '<p class="empty-list">No blocked people.</p>';
    return;
  }
  blockedList.innerHTML = result.users.map((person) => `
    <div class="request-row blocked-row">
      <span class="avatar ${escapeHtml(person.color)}">${avatarContents(person)}</span>
      <div class="request-person"><strong>${escapeHtml(person.name)}</strong><span>${escapeHtml(person.bloomId)}</span></div>
      <button class="unblock-action" data-unblock-id="${escapeHtml(person.id)}">Unblock</button>
    </div>
  `).join("");
}

function updateCallStatus(message) {
  if (callState?.connectedAt && ["Calling…", "Ringing…", "Answered · connecting…", "Connecting…", "Waiting for them to accept…"].includes(message)) return;
  callStatus.textContent = message;
  if (callState?.live) document.querySelector("#live-status").textContent = message;
}

function showCallOverlay(state, { incoming = false, hidden = false } = {}) {
  cancelRecording();
  setCallMinimized(false);
  document.querySelector("#call-minimize").classList.toggle("hidden", incoming);
  const peer = state.peer;
  callTitle.textContent = peer.name;
  renderCallPeerPresence(peer);
  callAvatar.innerHTML = avatarContents(peer);
  callAvatar.className = `call-avatar ${peer.color}`;
  callKind.textContent = state.live
    ? "LIVE VOICE"
    : incoming
      ? `INCOMING ${state.type.toUpperCase()} CALL`
      : `${state.type.toUpperCase()} CALL`;
  updateCallStatus(state.live ? "Waiting for them to accept…" : incoming ? "Someone is calling you" : "Calling…");
  const muteButton = document.querySelector("#toggle-microphone");
  muteButton.classList.remove("muted-control");
  muteButton.setAttribute("aria-label", "Mute microphone");
  muteButton.title = "Mute microphone";
  const cameraReset = document.querySelector("#toggle-camera");
  cameraReset.classList.remove("muted-control");
  cameraReset.setAttribute("aria-label", "Turn camera off");
  cameraReset.title = "Turn camera off";
  callTimer.classList.add("hidden");
  document.querySelector("#incoming-actions").classList.toggle("hidden", !incoming);
  document.querySelector("#call-controls").classList.toggle("hidden", incoming);
  document.querySelector("#toggle-camera").classList.toggle("hidden", !(hasVideo(state) || state.live));
  remoteVideo.classList.add("hidden");
  remoteVideo.classList.toggle("visible", false);
  localVideo.classList.add("hidden");
  localVideo.classList.remove("visible");
  callOverlay.classList.toggle("hidden", hidden);
}

const SPEECH_LANGUAGES = [
  ["en-US", "English"], ["hi-IN", "Hindi"], ["te-IN", "Telugu"], ["ta-IN", "Tamil"], ["kn-IN", "Kannada"], ["ml-IN", "Malayalam"],
  ["mr-IN", "Marathi"], ["bn-IN", "Bengali"], ["gu-IN", "Gujarati"], ["pa-IN", "Punjabi"], ["ur-PK", "Urdu"], ["es-ES", "Spanish"],
  ["fr-FR", "French"], ["de-DE", "German"], ["it-IT", "Italian"], ["pt-BR", "Portuguese"], ["ru-RU", "Russian"], ["ja-JP", "Japanese"],
  ["ko-KR", "Korean"], ["zh-CN", "Chinese"], ["ar-SA", "Arabic"], ["tr-TR", "Turkish"], ["id-ID", "Indonesian"], ["th-TH", "Thai"],
  ["vi-VN", "Vietnamese"], ["nl-NL", "Dutch"], ["pl-PL", "Polish"], ["uk-UA", "Ukrainian"], ["sv-SE", "Swedish"], ["el-GR", "Greek"], ["he-IL", "Hebrew"]
];
const SpeechRecognitionApi = window.SpeechRecognition || window.webkitSpeechRecognition;
const speakSelect = document.querySelector("#speak-language");
const hearSelect = document.querySelector("#hear-language");

function defaultLanguage() {
  const browser = (navigator.language || "en-US").toLowerCase();
  return (SPEECH_LANGUAGES.find(([code]) => code.toLowerCase() === browser) || SPEECH_LANGUAGES.find(([code]) => code.split("-")[0] === browser.split("-")[0]) || SPEECH_LANGUAGES[0])[0];
}

for (const select of [speakSelect, hearSelect]) {
  select.innerHTML = SPEECH_LANGUAGES.map(([code, name]) => `<option value="${code}">${name}</option>`).join("");
}
speakSelect.value = localStorage.getItem("bloom-speak-language") || defaultLanguage();
hearSelect.value = localStorage.getItem("bloom-hear-language") || defaultLanguage();

function micIsOn(state) {
  return Boolean(state.localStream?.getAudioTracks().some((track) => track.enabled));
}

function updateRecognizer(state) {
  const shouldRun = Boolean(state.live && state.peerWantsTranslation && state === callState);
  if (!shouldRun) {
    stopRecognizer(state);
    return;
  }
  if (!SpeechRecognitionApi || state.useWhisper) {
    startWhisper(state);
    return;
  }
  if (state.recognizer) return;
  const recognizer = new SpeechRecognitionApi();
  recognizer.continuous = true;
  recognizer.interimResults = false;
  recognizer.lang = speakSelect.value;
  recognizer.onstart = () => setTranslateNote(state, "Translating your speech for them…");
  recognizer.onresult = (event) => {
    if (state.speakingCount > 0 || Date.now() < (state.ignoreSpeechUntil || 0) || !micIsOn(state)) return;
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      if (!event.results[i].isFinal) continue;
      const text = event.results[i][0].transcript.trim();
      if (!text) continue;
      setTranslateNote(state, `You said: "${text.slice(0, 60)}"`);
      sendCallSignal(state, "control", { caption: text.slice(0, 500), lang: speakSelect.value }).catch((error) => showToast(error.message));
    }
  };
  recognizer.onerror = (event) => {
    if (event.error === "no-speech" || event.error === "aborted") return;
    if (event.error === "network" || event.error === "language-not-supported") {
      state.useWhisper = true;
      stopRecognizer(state);
      showToast("The browser speech service is unavailable, so Bloom is switching to built-in speech recognition.");
      updateRecognizer(state);
      return;
    }
    const reasons = {
      "not-allowed": "Speech recognition was blocked. Allow the microphone for this site.",
      "service-not-allowed": "Speech recognition is not allowed in this browser.",
      network: "Speech recognition could not reach its online service, so your words cannot be translated.",
      "language-not-supported": "Your selected speaking language is not supported by this browser.",
      "audio-capture": "No microphone was available for speech recognition."
    };
    if (state.lastRecognizerError !== event.error) showToast(reasons[event.error] || `Speech recognition error: ${event.error}`);
    state.lastRecognizerError = event.error;
    setTranslateNote(state, reasons[event.error] || `Speech recognition error: ${event.error}`);
    if (["not-allowed", "service-not-allowed", "language-not-supported"].includes(event.error)) state.recognizerBlocked = true;
  };
  recognizer.onend = () => {
    if (state.recognizer !== recognizer) return;
    state.recognizer = null;
    if (state === callState && state.peerWantsTranslation && !state.recognizerBlocked) setTimeout(() => updateRecognizer(state), 300);
  };
  state.recognizer = recognizer;
  try { recognizer.start(); } catch { state.recognizer = null; }
}

function setTranslateNote(state, text) {
  if (state === callState && state.live) document.querySelector("#live-status").textContent = text;
}

let whisperWorker = null;
let whisperReady = null;
let whisperJobs = new Map();
let whisperJobId = 0;

function loadWhisper() {
  if (whisperReady) return whisperReady;
  whisperReady = new Promise((resolve, reject) => {
    const worker = new Worker("/whisper-worker.js", { type: "module" });
    whisperWorker = worker;
    worker.onmessage = (event) => {
      const message = event.data;
      if (message.type === "progress") setTranslateNote(callState, `Downloading speech model (first time only) ${Math.round(message.progress)}%`);
      else if (message.type === "ready") resolve();
      else if (message.type === "load-error") { whisperReady = null; whisperWorker = null; worker.terminate(); reject(new Error(message.message)); }
      else if (message.type === "result" || message.type === "error") {
        const job = whisperJobs.get(message.id);
        whisperJobs.delete(message.id);
        if (!job) return;
        if (message.type === "result") job.resolve(message.text);
        else job.reject(new Error(message.message));
      }
    };
    worker.onerror = () => { whisperReady = null; whisperWorker = null; reject(new Error("Speech worker failed")); };
    worker.postMessage({ type: "load" });
  });
  return whisperReady;
}

function transcribeInWorker(audio, language) {
  return new Promise((resolve, reject) => {
    whisperJobId += 1;
    whisperJobs.set(whisperJobId, { resolve, reject });
    whisperWorker.postMessage({ type: "transcribe", id: whisperJobId, audio, language }, [audio.buffer]);
  });
}

function resampleTo16k(samples, rate) {
  if (rate === 16000) return samples;
  const ratio = rate / 16000;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i += 1) {
    const position = i * ratio;
    const index = Math.floor(position);
    const next = samples[index + 1] ?? samples[index];
    out[i] = samples[index] + (next - samples[index]) * (position - index);
  }
  return out;
}

async function startWhisper(state) {
  if (state.whisper || state.whisperStarting || !state.localStream) return;
  state.whisperStarting = true;
  setTranslateNote(state, "Loading speech recognition…");
  try {
    await loadWhisper();
  } catch {
    state.whisperStarting = false;
    state.recognizerBlocked = true;
    showToast("Could not load the built-in speech recognition. Check the internet connection and try again.");
    setTranslateNote(state, "Speech recognition could not be loaded.");
    return;
  }
  state.whisperStarting = false;
  if (state !== callState || !state.peerWantsTranslation || state.whisper) return;
  const context = new (window.AudioContext || window.webkitAudioContext)();
  const source = context.createMediaStreamSource(state.localStream);
  const processor = context.createScriptProcessor(4096, 1, 1);
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(processor);
  processor.connect(mute);
  mute.connect(context.destination);
  const session = { context, source, processor, mute, chunks: [], length: 0, lastVoice: 0, busy: false, preroll: [] };
  state.whisper = session;
  setTranslateNote(state, "Translating your speech for them…");

  const flush = async () => {
    const samples = new Float32Array(session.length);
    let offset = 0;
    for (const chunk of session.chunks) { samples.set(chunk, offset); offset += chunk.length; }
    session.chunks = [];
    session.length = 0;
    const audio = resampleTo16k(samples, context.sampleRate);
    if (audio.length < 16000 * 0.5 || session.busy || state.whisper !== session) return;
    session.busy = true;
    try {
      const language = speakSelect.value.split("-")[0];
      const text = await transcribeInWorker(audio, language);
      const noise = text.length < 2 || /^[\s.,!?-]*(you|thank you|thanks for watching|bye)[\s.,!?-]*$/i.test(text) || /^\[.*\]$|^\(.*\)$/.test(text);
      if (text && !noise && state.whisper === session) {
        setTranslateNote(state, `You said: "${text.slice(0, 60)}"`);
        sendCallSignal(state, "control", { caption: text.slice(0, 500), lang: speakSelect.value }).catch((error) => showToast(error.message));
      }
    } catch {
      setTranslateNote(state, "Could not recognise that speech.");
    } finally {
      session.busy = false;
    }
  };

  processor.onaudioprocess = (event) => {
    if (state.whisper !== session) return;
    const data = event.inputBuffer.getChannelData(0);
    if (state.speakingCount > 0 || Date.now() < (state.ignoreSpeechUntil || 0) || !micIsOn(state)) {
      session.chunks = [];
      session.length = 0;
      return;
    }
    let sum = 0;
    for (let i = 0; i < data.length; i += 1) sum += data[i] * data[i];
    const loud = Math.sqrt(sum / data.length) > 0.012;
    const now = Date.now();
    if (loud) session.lastVoice = now;
    const collecting = session.length > 0;
    const copy = new Float32Array(data);
    if (!collecting && !loud) {
      session.preroll.push(copy);
      if (session.preroll.length > 4) session.preroll.shift();
      return;
    }
    if (!collecting) {
      for (const chunk of session.preroll) { session.chunks.push(chunk); session.length += chunk.length; }
      session.preroll = [];
    }
    session.chunks.push(copy);
    session.length += copy.length;
    const seconds = session.length / context.sampleRate;
    if ((now - session.lastVoice >= 650 && !loud) || seconds > 12) flush();
  };
}

function stopWhisper(state) {
  const session = state.whisper;
  state.whisper = null;
  if (!session) return;
  session.processor.onaudioprocess = null;
  try { session.source.disconnect(); session.processor.disconnect(); session.mute.disconnect(); session.context.close(); } catch { /* already closed */ }
}

function stopRecognizer(state) {
  stopWhisper(state);
  const recognizer = state.recognizer;
  state.recognizer = null;
  try { recognizer?.abort(); } catch { /* already stopped */ }
}

function sendTranslationPreference(state) {
  if (!state?.live) return;
  sendCallSignal(state, "control", { translate: Boolean(state.translateEnabled) }).catch(() => {});
  if (!state.translateResend) {
    state.translateResend = setInterval(() => {
      if (callState !== state) return clearInterval(state.translateResend);
      if (state.translateEnabled) sendCallSignal(state, "control", { translate: true }).catch(() => {});
    }, 4000);
  }
}

function applyTranslationSettings() {
  localStorage.setItem("bloom-speak-language", speakSelect.value);
  localStorage.setItem("bloom-hear-language", hearSelect.value);
  const state = callState;
  if (!state?.live) return;
  state.translateEnabled = document.querySelector("#translate-enabled").checked;
  remoteAudio.volume = 1;
  document.querySelector("#live-translate").classList.toggle("active", state.translateEnabled);
  if (!state.translateEnabled) {
    window.speechSynthesis?.cancel();
    document.querySelector("#live-captions").classList.add("hidden");
  } else if (!window.speechSynthesis) {
    showToast("This browser cannot speak translations aloud, so you will only see captions.");
  }
  if (state.recognizer && state.recognizer.lang !== speakSelect.value) stopRecognizer(state);
  updateRecognizer(state);
  sendTranslationPreference(state);
}

async function handleCaption(state, text, fromLanguage) {
  if (!state.translateEnabled) return;
  const target = hearSelect.value;
  let translated = text;
  try {
    const result = await api("/api/translate", { method: "POST", body: JSON.stringify({ text, from: fromLanguage, to: target }) });
    translated = result.text;
  } catch (error) {
    document.querySelector("#caption-original").textContent = text;
    document.querySelector("#caption-translated").textContent = error.message || "Translation unavailable";
    document.querySelector("#live-captions").classList.remove("hidden");
    return;
  }
  if (state !== callState || !state.translateEnabled) return;
  document.querySelector("#caption-original").textContent = text;
  document.querySelector("#caption-translated").textContent = translated;
  const captions = document.querySelector("#live-captions");
  captions.classList.remove("hidden");
  clearTimeout(state.captionTimer);
  state.captionTimer = setTimeout(() => captions.classList.add("hidden"), 9000);
  if (window.speechSynthesis) {
    const utterance = new SpeechSynthesisUtterance(translated);
    utterance.lang = target;
    state.speakingCount = (state.speakingCount || 0) + 1;
    remoteAudio.volume = 0.2;
    const done = () => {
      state.speakingCount = Math.max(0, (state.speakingCount || 1) - 1);
      state.ignoreSpeechUntil = Date.now() + 1200;
      if (state.speakingCount === 0) remoteAudio.volume = 1;
    };
    utterance.onend = done;
    utterance.onerror = done;
    window.speechSynthesis.speak(utterance);
  }
}

function hasVideo(state) {
  return state.type === "video";
}

function syncLiveButtons() {
  const state = callState;
  if (!state?.live) return;
  const micOn = Boolean(state.localStream?.getAudioTracks().some((track) => track.enabled));
  const liveMic = document.querySelector("#live-mic");
  liveMic.textContent = micOn ? "Mute" : "Unmute";
  liveMic.classList.toggle("off", !micOn);
  liveMic.disabled = !state.localStream;
  document.querySelector("#live-cam").textContent = state.localVideoOn ? "Camera off" : "Camera on";
}

function showLivePill(state) {
  document.querySelector("#live-name").textContent = state.peer.name;
  document.querySelector("#live-timer").classList.add("hidden");
  document.querySelector("#live-pill").classList.remove("hidden");
  syncLiveButtons();
}

function updateLiveVideoUi() {
  const state = callState;
  if (!state?.live) return;
  remoteVideo.classList.toggle("hidden", !state.remoteVideoOn);
  remoteVideo.classList.toggle("visible", Boolean(state.remoteVideoOn));
  localVideo.classList.toggle("hidden", !state.localVideoOn);
  localVideo.classList.toggle("visible", Boolean(state.localVideoOn));
  const videoOn = Boolean(state.localVideoOn || state.remoteVideoOn);
  if (videoOn && !state.videoShown) {
    setCallMinimized(false);
    callOverlay.classList.remove("hidden");
  }
  if (!videoOn) callOverlay.classList.add("hidden");
  state.videoShown = videoOn;
  if (state.remoteVideoOn) remoteVideo.play().catch(() => {});
  syncLiveButtons();
}

async function toggleLiveCamera() {
  const state = callState;
  if (!state?.live || !state.peerConnection) return;
  const sender = state.peerConnection.getTransceivers().find((item) => item.receiver.track.kind === "video")?.sender;
  if (!sender) {
    showToast("Video is not ready yet. Try again in a moment.");
    return;
  }
  if (state.localVideoOn) {
    state.videoTrack?.stop();
    state.videoTrack = null;
    await sender.replaceTrack(null);
    localVideo.srcObject = null;
    state.localVideoOn = false;
    sendCallSignal(state, "control", { video: false }).catch(() => {});
  } else {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: VIDEO_CONSTRAINTS });
    } catch (error) {
      showToast(error.name === "NotAllowedError" ? "Camera permission was denied." : "No camera was found.");
      return;
    }
    if (callState !== state) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    state.videoTrack = stream.getVideoTracks()[0];
    await sender.replaceTrack(state.videoTrack);
    tuneSenders(state.peerConnection);
    localVideo.srcObject = new MediaStream([state.videoTrack]);
    localVideo.play().catch(() => {});
    state.localVideoOn = true;
    sendCallSignal(state, "control", { video: true }).catch(() => {});
  }
  updateLiveVideoUi();
}

function setCallMinimized(minimized) {
  const active = Boolean(callState) && minimized;
  callOverlay.classList.toggle("minimized", active);
  callOverlay.setAttribute("aria-modal", active ? "false" : "true");
}

function updateCallTimer() {
  if (!callState?.connectedAt) return;
  const elapsed = Math.floor((Date.now() - callState.connectedAt) / 1000);
  callTimer.textContent = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
  callTimer.classList.remove("hidden");
  if (callState.live) {
    const liveTimer = document.querySelector("#live-timer");
    liveTimer.textContent = callTimer.textContent;
    liveTimer.classList.remove("hidden");
  }
}

function markCallConnected() {
  if (!callState || callState.connectedAt) return;
  stopRinging();
  callState.phase = "connected";
  callState.connectedAt = Date.now();
  updateCallStatus(callState.live ? "Live · you can talk" : "Connected");
  if (callState.live) sendTranslationPreference(callState);
  updateCallTimer();
  callState.timerInterval = setInterval(updateCallTimer, 1000);
}

async function sendCallSignal(state, type, payload) {
  if (!callState || callState.id !== state.id || state.ending) return;
  await api(`/api/calls/${encodeURIComponent(state.id)}/signals`, {
    method: "POST",
    body: JSON.stringify({ type, payload })
  });
}

const AUDIO_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
  sampleRate: 48000
};
const VIDEO_CONSTRAINTS = {
  facingMode: "user",
  width: { ideal: 1280 },
  height: { ideal: 720 },
  frameRate: { ideal: 30, max: 30 }
};

// Opus tuned for clear speech: forward error correction, 48 kHz mono, higher bitrate, no discontinuous transmission.
function improveSdp(description) {
  const sdp = description.sdp.replace(/a=fmtp:(\d+) ([^\r\n]*minptime[^\r\n]*)/g, (line, type, parameters) => {
    const settings = new Map(parameters.split(";").map((item) => item.trim().split("=")));
    Object.entries({ useinbandfec: "1", usedtx: "0", stereo: "0", maxaveragebitrate: "64000", maxplaybackrate: "48000", minptime: "10" }).forEach(([key, value]) => settings.set(key, value));
    return `a=fmtp:${type} ${[...settings].map(([key, value]) => `${key}=${value}`).join(";")}`;
  });
  return { type: description.type, sdp };
}

async function tuneSenders(peerConnection) {
  for (const sender of peerConnection.getSenders()) {
    const kind = sender.track?.kind;
    if (!kind) continue;
    try {
      if (kind === "audio") sender.track.contentHint = "speech";
      if (kind === "video") sender.track.contentHint = "motion";
      const parameters = sender.getParameters();
      if (!parameters.encodings?.length) parameters.encodings = [{}];
      if (kind === "audio") {
        parameters.encodings[0].maxBitrate = 64000;
        parameters.encodings[0].networkPriority = "high";
        parameters.encodings[0].priority = "high";
      } else {
        parameters.encodings[0].maxBitrate = 2500000;
        parameters.encodings[0].maxFramerate = 30;
        parameters.degradationPreference = "balanced";
      }
      await sender.setParameters(parameters);
    } catch (error) {
      console.warn(`Could not apply ${kind} call quality settings:`, error);
    }
  }
}

function monitorQuality(state) {
  if (state.qualityTimer) return;
  const previous = new Map();
  let level = 1;
  let checking = false;
  state.qualityTimer = setInterval(async () => {
    const peerConnection = state.peerConnection;
    if (callState !== state || !peerConnection) return clearInterval(state.qualityTimer);
    if (checking) return;
    checking = true;
    try {
      const reports = await peerConnection.getStats();
      if (callState !== state || state.ending) return;
      let lost = 0;
      let sent = 0;
      reports.forEach((report) => {
        if (report.type !== "remote-inbound-rtp") return;
        const outbound = reports.get(report.localId);
        if (!Number.isFinite(report.packetsLost) || !Number.isFinite(outbound?.packetsSent)) return;
        const last = previous.get(report.id);
        previous.set(report.id, { lost: report.packetsLost, sent: outbound.packetsSent, timestamp: report.timestamp });
        if (!last || report.timestamp <= last.timestamp || outbound.packetsSent < last.sent) return;
        lost += Math.max(0, report.packetsLost - last.lost);
        sent += outbound.packetsSent - last.sent;
      });
      if (sent <= 0) return;
      const lossRate = lost / sent;
      const nextLevel = lossRate > 0.08 ? 0.35 : lossRate > 0.03 ? 0.6 : lossRate < 0.01 ? Math.min(1, level + 0.15) : level;
      if (Math.abs(nextLevel - level) < 0.01) return;
      level = nextLevel;
      for (const sender of peerConnection.getSenders()) {
        if (sender.track?.kind !== "video") continue;
        const parameters = sender.getParameters();
        if (!parameters.encodings?.length) continue;
        parameters.encodings[0].maxBitrate = Math.round(2500000 * level);
        parameters.encodings[0].scaleResolutionDownBy = level < 0.5 ? 2 : level < 0.8 ? 1.5 : 1;
        await sender.setParameters(parameters);
      }
    } catch (error) {
      console.warn("Could not update call network quality:", error);
    } finally {
      checking = false;
    }
  }, 3000);
}

function attachRemoteTrack(state, track) {
  state.remoteStream ||= new MediaStream();
  if (!state.remoteStream.getTracks().includes(track)) state.remoteStream.addTrack(track);
  if (track.kind === "audio") {
    state.remoteAudioStream ||= new MediaStream();
    for (const oldTrack of state.remoteAudioStream.getAudioTracks()) {
      if (oldTrack !== track) state.remoteAudioStream.removeTrack(oldTrack);
    }
    if (!state.remoteAudioStream.getTracks().includes(track)) state.remoteAudioStream.addTrack(track);
    if (remoteAudio.srcObject !== state.remoteAudioStream) remoteAudio.srcObject = state.remoteAudioStream;
    remoteAudio.play().catch(() => updateCallStatus("Connected · tap to enable audio"));
  }
  if (remoteVideo.srcObject !== state.remoteStream) remoteVideo.srcObject = state.remoteStream;
  remoteVideo.muted = true;
}

async function setupPeerConnection(state) {
  const peerConnection = new RTCPeerConnection({ iceServers: callIceServers });
  state.peerConnection = peerConnection;
  state.remoteCandidates = state.remoteCandidates || [];
  peerConnection.onicecandidate = (event) => {
    if (event.candidate) {
      sendCallSignal(state, "candidate", event.candidate.toJSON()).catch((error) => {
        console.error("Could not send call candidate:", error);
      });
    }
  };
  peerConnection.ontrack = (event) => {
    attachRemoteTrack(state, event.track);
    if (state.live) {
      updateLiveVideoUi();
      markCallConnected();
      return;
    }
    if (hasVideo(state) && event.track.kind === "video") {
      remoteVideo.classList.remove("hidden");
      remoteVideo.classList.add("visible");
      remoteVideo.play().catch((error) => console.warn("Could not play call video:", error));
    }
    markCallConnected();
  };
  peerConnection.onconnectionstatechange = () => {
    if (!callState || callState.id !== state.id) return;
    if (peerConnection.connectionState === "connected") { markCallConnected(); tuneSenders(peerConnection); monitorQuality(state); }
    if (peerConnection.connectionState === "failed") {
      updateCallStatus("Connection failed. A TURN server may be required on this network.");
    }
    if (peerConnection.connectionState === "disconnected") updateCallStatus("Connection interrupted…");
  };
  if (state.live && state.direction === "outgoing") peerConnection.addTransceiver("video", { direction: "sendrecv" });
  for (const track of state.localStream?.getTracks() || []) peerConnection.addTrack(track, state.localStream);
  return peerConnection;
}

async function acceptRemoteCandidates(state) {
  if (!state.peerConnection?.remoteDescription) return;
  const candidates = state.remoteCandidates.splice(0);
  for (const candidate of candidates) {
    await state.peerConnection.addIceCandidate(new RTCIceCandidate(candidate));
  }
}

async function handleCallSignal(state, signal) {
  if (signal.type === "control") {
    if (state.live && state === callState) {
      const payload = signal.payload || {};
      if ("video" in payload) {
        state.remoteVideoOn = Boolean(payload.video);
        updateLiveVideoUi();
      }
      if ("translate" in payload) {
        state.peerWantsTranslation = Boolean(payload.translate);
        updateRecognizer(state);
      }
      if (typeof payload.caption === "string" && typeof payload.lang === "string") handleCaption(state, payload.caption, payload.lang);
    }
    return;
  }
  if (state === callState && state.direction === "incoming" && state.phase === "ringing") {
    state.pendingSignals.push(signal);
    return;
  }
  if (!state.peerConnection) {
    state.pendingSignals.push(signal);
    return;
  }
  if (signal.type === "offer") {
    await state.peerConnection.setRemoteDescription(new RTCSessionDescription(signal.payload));
    if (state.live) {
      for (const item of state.peerConnection.getTransceivers()) {
        if (item.receiver.track.kind === "video") item.direction = "sendrecv";
      }
    }
    await acceptRemoteCandidates(state);
    const answer = improveSdp(await state.peerConnection.createAnswer());
    await state.peerConnection.setLocalDescription(answer);
    await tuneSenders(state.peerConnection);
    await sendCallSignal(state, "answer", { type: answer.type, sdp: answer.sdp });
    updateCallStatus("Connecting…");
  } else if (signal.type === "answer") {
    await state.peerConnection.setRemoteDescription(new RTCSessionDescription(signal.payload));
    await acceptRemoteCandidates(state);
    updateCallStatus("Connecting…");
  } else if (signal.type === "candidate") {
    if (!state.peerConnection.remoteDescription) state.remoteCandidates.push(signal.payload);
    else await state.peerConnection.addIceCandidate(new RTCIceCandidate(signal.payload));
  }
}

function startSignalPolling(state) {
  state.polling = true;
  state.signalInterval = setInterval(async () => {
    if (state !== callState || state.pollInProgress) return;
    state.pollInProgress = true;
    try {
      const result = await api(`/api/calls/${encodeURIComponent(state.id)}/signals?after=${state.lastSignalId}`);
      if (state !== callState) return;
      if (["declined", "missed", "ended"].includes(result.status)) {
        const messages = {
          declined: "The call was declined.",
          missed: "No answer. The call ended.",
          ended: "The call ended."
        };
        await endCall(false, messages[result.status]);
        return;
      }
      if (result.status === "accepted" && state.phase === "ringing") {
        stopRinging();
        if (state.direction === "incoming") {
          await endCall(false, "Call answered in another tab or device.");
          return;
        }
        state.phase = "connecting";
        updateCallStatus(state.live ? "Connecting…" : "Answered · connecting…");
      }
      for (const signal of result.signals) {
        state.lastSignalId = Math.max(state.lastSignalId, signal.id);
        await handleCallSignal(state, signal);
      }
      if (state.phase !== "ringing" && state.pendingSignals.length && state.peerConnection) {
        const queued = state.pendingSignals.splice(0);
        for (const signal of queued) await handleCallSignal(state, signal);
      }
    } catch (error) {
      if (error.message.includes("Call not found")) {
        await endCall(false, "The call is no longer available.");
      } else {
        console.error("Could not refresh call signals:", error);
      }
    } finally {
      state.pollInProgress = false;
    }
  }, 500);
}

async function beginLocalCall(state) {
  if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") {
    throw new Error("Calling needs a browser with microphone/camera support. Open Bloom on localhost or HTTPS.");
  }
  try {
    state.localStream = await navigator.mediaDevices.getUserMedia({
      audio: AUDIO_CONSTRAINTS,
      video: hasVideo(state) ? VIDEO_CONSTRAINTS : false
    });
  } catch (error) {
    if (!(state.live && state.direction === "incoming")) throw error;
    state.localStream = null;
    showToast("Microphone is unavailable, so you can only listen.");
  }
  if (callState !== state) {
    for (const track of state.localStream?.getTracks() || []) track.stop();
    throw new Error("The call ended before the microphone or camera became available.");
  }
  if (hasVideo(state)) {
    localVideo.srcObject = state.localStream;
    localVideo.classList.remove("hidden");
    localVideo.classList.add("visible");
    localVideo.play().catch(() => {});
  }
  const peerConnection = await setupPeerConnection(state);
  syncLiveButtons();
  if (state.direction === "outgoing") {
    const offer = improveSdp(await peerConnection.createOffer());
    await peerConnection.setLocalDescription(offer);
    await tuneSenders(peerConnection);
    await sendCallSignal(state, "offer", { type: offer.type, sdp: offer.sdp });
    updateCallStatus(state.live ? "Waiting for them to accept…" : "Ringing…");
  } else {
    const queued = state.pendingSignals.splice(0);
    for (const signal of queued) await handleCallSignal(state, signal);
    updateCallStatus("Connecting…");
  }
}

async function startCall(type) {
  const chat = selectedChat();
  if (!chat) return;
  if (chat.blockedByMe || chat.blockedByOther) {
    showToast("Calls are unavailable while this person is blocked.");
    return;
  }
  if (callState || window.BloomRooms?.active) {
    showToast("Finish your current call before starting another.");
    return;
  }
  if (["group", "announcement"].includes(chat.kind)) {
    if (type === "live") return showToast("Use a group audio or video room for this conversation.");
    try {
      const { room } = await api("/api/rooms", { method: "POST", body: JSON.stringify({ type }) });
      if (chat.canPost !== false) {
        await api(`/api/chats/${chat.id}/messages`, { method: "POST", body: JSON.stringify({ text: `Join our Bloom ${type} call: ${location.origin}/app?room=${encodeURIComponent(room.id)}` }) });
        await loadMessages(chat.id);
      }
      await window.BloomRooms.open({ type, inviteId: room.id, iceServers: callIceServers, canJoin: () => !callState });
    } catch (error) { showToast(error.message); }
    return;
  }
  const state = {
    id: null,
    type,
    peer: { id: chat.id, name: chat.name, avatar: chat.avatar, photo: chat.photo, color: chat.color, presence: chat.presence },
    direction: "outgoing",
    live: type === "live",
    phase: "ringing",
    pendingSignals: [],
    remoteCandidates: [],
    lastSignalId: 0,
    pollInProgress: false,
    ending: false
  };
  callState = state;
  updateComposerAccess();
  showCallOverlay(state, { hidden: state.live });
  if (state.live) showLivePill(state);
  try {
    const result = await api("/api/calls", {
      method: "POST",
      body: JSON.stringify({ conversationId: chat.id, type })
    });
    if (callState !== state) return;
    state.id = result.call.id;
    state.peer = result.call.recipient;
    callTitle.textContent = state.peer.name;
    renderCallPeerPresence(state.peer);
    callAvatar.innerHTML = avatarContents(state.peer);
    callAvatar.className = `call-avatar ${state.peer.color}`;
    startSignalPolling(state);
    await beginLocalCall(state);
  } catch (error) {
    if (state.id) {
      try { await api(`/api/calls/${encodeURIComponent(state.id)}/status`, { method: "PUT", body: JSON.stringify({ action: "end" }) }); }
      catch (endError) { console.error("Could not cancel failed call:", endError); }
    }
    await endCall(false);
    showToast(error.name === "NotAllowedError" ? "Microphone or camera permission was denied." : error.message);
  }
}

async function receiveIncomingCalls() {
  if (window.BloomRooms?.active) return;
  if (callState || checkingIncomingCall || !currentUser) return;
  checkingIncomingCall = true;
  try {
    const result = await api("/api/calls/incoming");
    if (callState || !result.calls.length) return;
    const incoming = result.calls[0];
    const state = {
      id: incoming.id,
      type: incoming.type,
      live: Boolean(incoming.live),
      peer: incoming.caller,
      direction: "incoming",
      phase: "ringing",
      pendingSignals: [],
      remoteCandidates: [],
      lastSignalId: 0,
      pollInProgress: false,
      ending: false
    };
    callState = state;
    updateComposerAccess();
    if (state.live) {
      showCallOverlay(state, { hidden: true });
      document.querySelector("#live-request-name").textContent = state.peer.name;
      document.querySelector("#live-request").classList.remove("hidden");
      startSignalPolling(state);
      startRinging();
      pushNotification({ kind: "call", title: "Live session request", body: `${state.peer.name} wants to start a live session with you.`, sticky: true });
      return;
    }
    showCallOverlay(state, { incoming: true });
    startSignalPolling(state);
    const remaining = Math.max(0, 90 - Math.floor((Date.now() - incoming.createdAt) / 1000));
    updateCallStatus(`Incoming ${state.type} call · ${remaining}s to answer`);
    pushNotification({ kind: "call", title: "Incoming call", body: `${state.peer.name} is ${hasVideo(state) ? "video" : "audio"} calling you.`, sticky: true });
    startRinging();
  } catch (error) {
    console.error("Could not check for incoming calls:", error);
  } finally {
    checkingIncomingCall = false;
  }
}

async function answerCall() {
  const state = callState;
  if (!state || state.direction !== "incoming" || state.phase !== "ringing") return;
  stopRinging();
  state.phase = "connecting";
  try {
    await api(`/api/calls/${encodeURIComponent(state.id)}/status`, {
      method: "PUT",
      body: JSON.stringify({ action: "accept" })
    });
    if (state.live) {
      document.querySelector("#live-request").classList.add("hidden");
      showLivePill(state);
    } else {
      document.querySelector("#incoming-actions").classList.add("hidden");
      document.querySelector("#call-controls").classList.remove("hidden");
      document.querySelector("#call-minimize").classList.remove("hidden");
    }
    updateCallStatus("Connecting…");
    await beginLocalCall(state);
  } catch (error) {
    await endCall(true);
    showToast(error.name === "NotAllowedError" ? "Microphone or camera permission was denied." : error.message);
  }
}

async function endCall(notifyPeer, message = "") {
  const state = callState;
  if (!state || state.ending) return;
  state.ending = true;
  callState = null;
  clearInterval(state.qualityTimer);
  stopRinging();
  if (notifyPeer && state.id) {
    try {
      await api(`/api/calls/${encodeURIComponent(state.id)}/status`, {
        method: "PUT",
        body: JSON.stringify({ action: state.phase === "ringing" && state.direction === "incoming" ? "decline" : "end" })
      });
    } catch (error) {
      if (!error.message.includes("already ended") && !error.message.includes("Call not found")) console.error("Could not end Bloom call:", error);
    }
  }
  clearInterval(state.signalInterval);
  clearInterval(state.timerInterval);
  for (const track of state.localStream?.getTracks() || []) track.stop();
  state.videoTrack?.stop();
  stopRecognizer(state);
  clearTimeout(state.captionTimer);
  window.speechSynthesis?.cancel();
  remoteAudio.volume = 1;
  document.querySelector("#translate-panel").classList.add("hidden");
  document.querySelector("#live-captions").classList.add("hidden");
  document.querySelector("#live-translate").classList.remove("active");
  document.querySelector("#translate-enabled").checked = false;
  state.peerConnection?.close();
  localVideo.srcObject = null;
  remoteVideo.srcObject = null;
  remoteAudio.srcObject = null;
  localVideo.classList.add("hidden");
  localVideo.classList.remove("visible");
  remoteVideo.classList.add("hidden");
  remoteVideo.classList.remove("visible");
  callOverlay.classList.add("hidden");
  callOverlay.classList.remove("minimized");
  document.querySelector("#live-pill").classList.add("hidden");
  document.querySelector("#live-request").classList.add("hidden");
  document.querySelector("#incoming-actions").classList.add("hidden");
  document.querySelector("#call-controls").classList.add("hidden");
  updateComposerAccess();
  if (message) showToast(message);
}

function askToConfirm(action) {
  const chat = selectedChat();
  if (!chat) return;
  pendingAction = action;
  const isBlock = action === "block";
  document.querySelector("#confirm-title").textContent = isBlock ? `Block ${chat.name}?` : `Disconnect from ${chat.name}?`;
  document.querySelector("#confirm-description").textContent = isBlock
    ? "They will not be able to message you. This chat will be removed from your list. You can unblock them later from your account."
    : "This removes the connection and permanently deletes this conversation for both people.";
  document.querySelector("#confirm-action").textContent = isBlock ? "Block person" : "Disconnect and delete";
  document.querySelector("#confirm-action").classList.toggle("danger-button", true);
  conversationMenu.classList.add("hidden");
  confirmDialog.showModal();
}

async function confirmContactAction() {
  const chat = selectedChat();
  if (!chat || !pendingAction) return;
  const action = pendingAction;
  try {
    if (action === "block") {
      await api(`/api/chats/${encodeURIComponent(chat.id)}/block`, { method: "POST", body: "{}" });
    } else {
      await api(`/api/chats/${encodeURIComponent(chat.id)}/connection`, { method: "DELETE" });
    }
    confirmDialog.close();
    pendingAction = null;
    selectedChatId = null;
    await loadChats("");
    showEmptyState();
    showToast(action === "block" ? `${chat.name} is blocked.` : `You disconnected from ${chat.name}.`);
  } catch (error) {
    showToast(error.message);
  }
}

function setCurrentUser(user) {
  currentUser = user;
  showingArchived = false;
  document.querySelector("#profile-name").textContent = user.name;
  document.querySelector("#profile-id").textContent = user.bloomId;
  document.querySelector("#profile-avatar").innerHTML = avatarContents(user);
  document.querySelector("#profile-avatar").className = `profile-avatar ${user.color}`;
  applyAccessibility(user.settings);
  loginScreen.classList.add("hidden");
  appShell.classList.remove("hidden");
}

function clearMessagingSession() {
  clearTimeout(chatSearchTimer);
  chatsRequestSequence++;
  cancelRecording(); clearPendingAttachment(); chatTools.reset();
  currentUser = null; chats = []; selectedChatId = null; currentMessages = [];
  lastMessagesSignature = ""; lastMessagesIdSignature = "";
  messagesElement.replaceChildren();
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  applyAccessibility(); showEmptyState();
}

async function signOut() {
  try {
    if (callState) await endCall(true);
    await window.BloomRooms?.leave();
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    clearInterval(refreshTimer);
    refreshTimer = null;
    clearMessagingSession();
    appShell.classList.add("hidden");
    loginScreen.classList.remove("hidden");
    pendingPhoneNumber = "";
    phoneStartForm.reset();
    phoneVerifyForm.reset();
    phoneVerifyForm.classList.add("hidden");
    phoneStartForm.classList.remove("hidden");
    await configureLogin();
  } catch (error) {
    showToast(error.message);
  }
}

const notificationsDialog = document.querySelector("#notifications-dialog");
const callsDialog = document.querySelector("#calls-dialog");
const NOTIFICATION_LIMIT = 50;
const baseTitle = document.title;
let notifications = [];
let chatBaseline = null;
let requestBaseline = null;
let missedBaseline = null;
let callHistory = [];
let ringTimer = null;
let audioContext = null;
const notificationTones = new Set();

function notificationKey() { return `bloom-notifications-${currentUser.id}`; }
function callsSeenKey() { return `bloom-calls-seen-${currentUser.id}`; }

function loadNotifications() {
  try { notifications = JSON.parse(localStorage.getItem(notificationKey())) || []; } catch { notifications = []; }
  chatBaseline = null;
  requestBaseline = null;
  missedBaseline = null;
  updateNotificationBadges();
}

function saveNotifications() {
  try { localStorage.setItem(notificationKey(), JSON.stringify(notifications.slice(0, NOTIFICATION_LIMIT))); } catch { /* storage unavailable */ }
}

function playTone(frequencies, length = 0.14) {
  try {
    audioContext ||= new (window.AudioContext || window.webkitAudioContext)();
    if (audioContext.state === "suspended") audioContext.resume();
    frequencies.forEach((frequency, index) => {
      const start = audioContext.currentTime + index * length;
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const tone = { oscillator, gain };
      notificationTones.add(tone);
      oscillator.onended = () => {
        notificationTones.delete(tone);
        oscillator.disconnect();
        gain.disconnect();
      };
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
      oscillator.connect(gain).connect(audioContext.destination);
      oscillator.start(start);
      oscillator.stop(start + length + 0.02);
    });
  } catch { /* audio blocked until the user interacts with the page */ }
}

function startRinging() {
  stopRinging();
  if (!callState || callState.direction !== "incoming" || callState.phase !== "ringing") return;
  playTone([660, 880, 660], 0.18);
  ringTimer = setInterval(() => {
    if (!callState || callState.direction !== "incoming" || callState.phase !== "ringing") {
      stopRinging();
      return;
    }
    playTone([660, 880, 660], 0.18);
  }, 2000);
}

function stopRinging() {
  clearInterval(ringTimer);
  ringTimer = null;
  for (const { oscillator, gain } of notificationTones) {
    gain.disconnect();
    oscillator.stop();
  }
  notificationTones.clear();
  closeCallAlert();
}

let callAlert = null;

function closeCallAlert() {
  try { callAlert?.close(); } catch { /* already closed */ }
  callAlert = null;
}

function unreadNotificationCount() { return notifications.filter((item) => !item.read).length; }

function missedCallCount() {
  const seen = Number(localStorage.getItem(callsSeenKey())) || 0;
  return callHistory.filter((call) => call.direction === "incoming" && call.outcome === "missed" && call.startedAt > seen).length;
}

function updateNotificationBadges() {
  const unread = unreadNotificationCount();
  document.querySelector("#notifications-badge").classList.toggle("hidden", unread === 0);
  document.querySelector("#calls-badge").classList.toggle("hidden", missedCallCount() === 0);
  document.title = unread ? `(${unread}) ${baseTitle}` : baseTitle;
}

function pushNotification({ kind, title, body, chatId = null, sticky = false }) {
  const existing = kind === "message" && chatId
    ? notifications.find((item) => item.kind === "message" && item.chatId === chatId && !item.read)
    : null;
  if (existing) {
    existing.count = (existing.count || 1) + 1;
    existing.body = body;
    existing.at = Date.now();
    notifications = [existing, ...notifications.filter((item) => item !== existing)];
  } else {
    notifications.unshift({ id: `${Date.now()}-${Math.random().toString(16).slice(2)}`, kind, title, body, chatId, at: Date.now(), read: false, count: 1 });
  }
  notifications = notifications.slice(0, NOTIFICATION_LIMIT);
  saveNotifications();
  updateNotificationBadges();
  if (!document.hasFocus() || document.hidden) {
    if ("Notification" in window && Notification.permission === "granted") {
      try {
        const alert = new Notification(title, { body, tag: `bloom-${kind}-${chatId || "general"}`, requireInteraction: sticky, silent: Boolean(callState || window.BloomRooms?.active) });
        if (kind === "call") callAlert = alert;
        alert.onclick = () => {
          window.focus();
          if (chatId && chats.some((chat) => chat.id === chatId)) selectChat(chatId).catch(() => {});
          alert.close();
        };
      } catch { /* desktop alerts unavailable */ }
    }
  } else if (kind !== "call") {
    showToast(`${title}: ${body}`);
  }
  if (kind !== "call" && !callState && !window.BloomRooms?.active) playTone([880, 1175], 0.12);
}

function relativeTime(timestamp) {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return "Just now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return new Date(timestamp).toLocaleDateString([], { month: "short", day: "numeric" });
}

function formatDuration(totalSeconds) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function detectChatNotifications(list) {
  const current = new Map(list.map((chat) => [chat.id, chat.lastMessageAt || 0]));
  if (chatBaseline) {
    for (const chat of list) {
      const previous = chatBaseline.get(chat.id);
      if (previous === undefined) {
        pushNotification({ kind: "connection", title: "New connection", body: `You are now connected with ${chat.name}.`, chatId: chat.id });
      } else if ((chat.lastMessageAt || 0) > previous && !chat.sentByMe && !(chat.id === selectedChatId && document.hasFocus())) {
        pushNotification({ kind: "message", title: chat.name, body: chat.lastMessage || "New message", chatId: chat.id });
      }
    }
  }
  chatBaseline = current;
}

function detectRequestNotifications(requests) {
  const ids = new Set(requests.map((request) => request.id));
  if (requestBaseline) {
    for (const request of requests) {
      if (!requestBaseline.has(request.id)) {
        pushNotification({ kind: "request", title: "Connection request", body: `${request.name} wants to connect with you.` });
      }
    }
  }
  requestBaseline = ids;
}

async function pollCallHistory() {
  const result = await api("/api/calls/history");
  callHistory = result.calls;
  const missed = new Set(callHistory.filter((call) => call.direction === "incoming" && call.outcome === "missed").map((call) => call.id));
  if (missedBaseline) {
    for (const call of callHistory) {
      if (missed.has(call.id) && !missedBaseline.has(call.id)) {
        pushNotification({ kind: "missed", title: "Missed call", body: `Missed ${call.type} call from ${call.peer.name}.` });
      }
    }
  }
  missedBaseline = missed;
  updateNotificationBadges();
}

function callOutcomeLabel(call) {
  if (call.outcome === "completed") return `${call.direction === "outgoing" ? "Outgoing" : "Incoming"} · ${formatDuration(call.durationSeconds)}`;
  if (call.outcome === "declined") return call.direction === "outgoing" ? "Declined by them" : "You declined";
  return call.direction === "outgoing" ? "No answer" : "Missed";
}

function renderCallHistory() {
  const list = document.querySelector("#calls-list");
  document.querySelector("#calls-total").textContent = callHistory.length;
  document.querySelector("#calls-connected").textContent = callHistory.filter(call => call.outcome === "completed").length;
  document.querySelector("#calls-missed").textContent = callHistory.filter(call => call.direction === "incoming" && call.outcome === "missed").length;
  if (!callHistory.length) {
    list.innerHTML = '<p class="empty-list">No calls yet. Start an audio or video call from any chat.</p>';
    return;
  }
  const query = document.querySelector("#call-history-search").value.trim().toLowerCase();
  const filter = document.querySelector("#call-history-filter").value;
  const filtered = callHistory.filter(call => call.peer.name.toLowerCase().includes(query) &&
    (filter === "all" || (filter === "missed" ? call.direction === "incoming" && call.outcome === "missed" : call.direction === filter)));
  if (!filtered.length) { list.innerHTML = '<p class="empty-list">No calls match your search. Try another name or filter.</p>'; return; }
  list.innerHTML = filtered.map((call) => {
    const missed = call.direction === "incoming" && call.outcome === "missed";
    const arrow = call.direction === "outgoing" ? "↗" : "↙";
    const canCall = chats.some((chat) => chat.bloomId === call.peer.bloomId);
    return `
      <div class="request-row history-row">
        <span class="avatar ${escapeHtml(call.peer.color)}">${avatarContents(call.peer)}</span>
        <div class="request-person">
          <strong class="${missed ? "call-missed" : ""}">${escapeHtml(call.peer.name)}</strong>
          <span class="${missed ? "call-missed" : ""}">${arrow} ${call.type === "video" ? "Video" : call.type === "live" ? "Live voice" : "Audio"} · ${escapeHtml(callOutcomeLabel(call))} · ${escapeHtml(relativeTime(call.startedAt))}</span>
        </div>
        ${canCall ? `<button class="request-action accept call-callback" data-callback-bloom-id="${escapeHtml(call.peer.bloomId)}" data-callback-type="${escapeHtml(call.type)}" aria-label="Call back ${escapeHtml(call.peer.name)}" title="Call back">Call back <span aria-hidden="true">↗</span></button>` : ""}
      </div>`;
  }).join("");
}
document.querySelector("#call-history-search").addEventListener("input", renderCallHistory);
document.querySelector("#call-history-filter").addEventListener("change", renderCallHistory);

function renderNotifications() {
  const list = document.querySelector("#notifications-list");
  if (!notifications.length) {
    list.innerHTML = '<p class="empty-list">You are all caught up.</p>';
    return;
  }
  const icons = { message: "💬", request: "👋", connection: "🤝", missed: "📵", call: "📞" };
  list.innerHTML = notifications.map((item) => `
    <div class="request-row notification-row${item.read ? "" : " unread"}"${item.chatId ? ` data-notification-chat="${escapeHtml(item.chatId)}" style="cursor:pointer"` : ""}>
      <span class="avatar green">${icons[item.kind] || "🔔"}</span>
      <div class="request-person">
        <strong>${escapeHtml(item.title)}${item.count > 1 ? ` (${item.count})` : ""}</strong>
        <span>${escapeHtml(item.body)} · ${escapeHtml(relativeTime(item.at))}</span>
      </div>
    </div>`).join("");
}

function updateDesktopAlertButton() {
  const button = document.querySelector("#enable-desktop-alerts");
  const supported = "Notification" in window;
  button.classList.toggle("hidden", !supported || Notification.permission === "granted");
  button.disabled = supported && Notification.permission === "denied";
  if (button.disabled) button.textContent = "Desktop alerts blocked in browser";
}

document.querySelector("#open-notifications").addEventListener("click", () => {
  renderNotifications();
  updateDesktopAlertButton();
  window.BloomNavigation.showSection(notificationsDialog, "open-notifications");
  notifications.forEach((item) => { item.read = true; });
  saveNotifications();
  updateNotificationBadges();
});

document.querySelector("#clear-notifications").addEventListener("click", () => {
  notifications = [];
  saveNotifications();
  renderNotifications();
  updateNotificationBadges();
});

document.querySelector("#enable-desktop-alerts").addEventListener("click", async () => {
  if (!("Notification" in window)) return;
  await Notification.requestPermission();
  updateDesktopAlertButton();
});

document.querySelector("#notifications-list").addEventListener("click", (event) => {
  const row = event.target.closest("[data-notification-chat]");
  if (!row) return;
  const chatId = row.dataset.notificationChat;
  if (!chats.some((chat) => chat.id === chatId)) return;
  notificationsDialog.close();
  selectChat(chatId).catch((error) => showToast(error.message));
});

document.querySelector("#open-calls").addEventListener("click", async () => {
  window.BloomNavigation.showSection(callsDialog, "open-calls");
  try {
    await pollCallHistory();
    renderCallHistory();
    localStorage.setItem(callsSeenKey(), String(Date.now()));
    updateNotificationBadges();
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelector("#calls-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-callback-bloom-id]");
  if (!button) return;
  const chat = chats.find((item) => item.bloomId === button.dataset.callbackBloomId);
  if (!chat) return;
  callsDialog.close();
  await selectChat(chat.id);
  startCall(["video", "live"].includes(button.dataset.callbackType) ? button.dataset.callbackType : "audio");
});

async function configureLogin() {
  const config = await api("/api/config");
  callIceServers = Array.isArray(config.iceServers) && config.iceServers.length
    ? config.iceServers
    : [{ urls: "stun:stun.l.google.com:19302" }];
  if (config.user) {
    setCurrentUser(config.user);
    loadNotifications();
    await Promise.all([loadChats(""), loadRequests(), pollCallHistory().catch(() => {})]);
    await spaces.afterLogin();
    await chatTools.afterLogin();
    let refreshInProgress = false;
    let lastBackgroundRefresh = Date.now();
    refreshTimer = setInterval(async () => {
      if (document.hidden || refreshInProgress) return;
      refreshInProgress = true;
      const tasks = [receiveIncomingCalls()];
      if (selectedChatId) tasks.push(loadMessages(selectedChatId));
      if (Date.now() - lastBackgroundRefresh >= 10000) {
        lastBackgroundRefresh = Date.now();
        tasks.push(loadChats(), loadRequests(), pollCallHistory());
      }
      try {
        const results = await Promise.allSettled(tasks);
        const failures = results.filter((result) => result.status === "rejected");
        const failure = failures.find((result) => result.reason?.message === "Sign in to continue.") || failures[0];
        if (failure) throw failure.reason;
      } catch (error) {
        console.error("Could not refresh Bloom:", error);
        if (error.message === "Sign in to continue.") {
          clearInterval(refreshTimer);
          refreshTimer = null;
          if (callState) await endCall(false);
          await window.BloomRooms?.leave();
          clearMessagingSession();
          appShell.classList.add("hidden"); loginScreen.classList.remove("hidden");
          showToast("Your session ended. Sign in again.");
        }
      } finally {
        refreshInProgress = false;
      }
    }, 2500);
    await receiveIncomingCalls();
    return;
  }
  loginScreen.classList.remove("hidden");
  appShell.classList.add("hidden");
  phoneStartForm.classList.remove("hidden");
  phoneVerifyForm.classList.add("hidden");
  document.querySelector("#send-phone-code").disabled = false;
  loginNote.classList.remove("login-note-error");
  loginNote.textContent = "Enter your number. Ten-digit Indian mobile numbers use +91.";
}

chatList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-chat-id]");
  if (button) selectChat(button.dataset.chatId).catch((error) => showToast(error.message));
});

searchInput.addEventListener("input", () => {
  clearTimeout(chatSearchTimer);
  chatSearchTimer = setTimeout(() => loadChats().catch((error) => showToast(error.message)), 200);
});

document.querySelector("#new-chat").addEventListener("click", () => {
  document.querySelector("#open-workspace").click();
});
document.querySelector("#empty-new-chat").addEventListener("click", openConnectDialog);

document.querySelector("#open-requests").addEventListener("click", async () => {
  window.BloomNavigation.showSection(requestsDialog, "open-requests");
  try {
    await loadRequests();
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelector("#profile-menu").addEventListener("click", async () => {
  document.querySelector("#account-name").textContent = currentUser.name;
  document.querySelector("#account-bloom-id").textContent = currentUser.bloomId;
  document.querySelector("#account-phone").textContent = `Phone: ${currentUser.phoneNumber || ""}`;
  document.querySelector("#settings-name").value = currentUser.name;
  document.querySelector("#settings-about").value = currentUser.about || "";
  document.querySelector("#settings-photo").value = "";
  profilePhotoDraft = currentUser.photo || "";
  updateProfilePhotoPreview();
  document.querySelector("#settings-text-size").value = currentUser.settings?.textSize || "standard";
  document.querySelector("#settings-high-contrast").checked = Boolean(currentUser.settings?.highContrast);
  document.querySelector("#settings-reduce-motion").checked = Boolean(currentUser.settings?.reduceMotion);
  document.querySelector("#admin-settings").classList.toggle("hidden", !currentUser.isAdmin);
  document.querySelector("#admin-users").replaceChildren();
  document.querySelector("#settings-feedback").textContent = "";
  document.querySelector("#passcode-settings-form").reset();
  window.BloomNavigation.showSection(accountDialog, "profile-menu");
  try {
    await loadBlockedUsers();
  } catch (error) {
    showToast(error.message);
  }
});

function updateProfilePhotoPreview() {
  const preview = document.querySelector("#settings-photo-preview");
  if (profilePhotoDraft) preview.src = profilePhotoDraft;
  else preview.removeAttribute("src");
  preview.classList.toggle("hidden", !profilePhotoDraft);
}

document.querySelector("#settings-photo").addEventListener("change", async (event) => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size > 10 * 1024 * 1024) throw new Error("Choose a JPEG, PNG or WebP image under 10 MB.");
    const image = await createImageBitmap(file);
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 256;
      const edge = Math.min(image.width, image.height);
      canvas.getContext("2d").drawImage(image, (image.width - edge) / 2, (image.height - edge) / 2, edge, edge, 0, 0, 256, 256);
      const photo = canvas.toDataURL("image/jpeg", 0.8);
      if (photo.length > 90000) throw new Error("This photo is too detailed; please choose a smaller image.");
      profilePhotoDraft = photo;
      updateProfilePhotoPreview();
    } finally { image.close(); }
  } catch (error) {
    event.target.value = "";
    showToast(error.message);
  }
});

document.querySelector("#remove-profile-photo").addEventListener("click", () => {
  profilePhotoDraft = "";
  document.querySelector("#settings-photo").value = "";
  updateProfilePhotoPreview();
});

document.querySelector("#profile-settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  const feedback = document.querySelector("#settings-feedback");
  try {
    const result = await api("/api/me", { method: "PATCH", body: JSON.stringify({
      name: document.querySelector("#settings-name").value,
      about: document.querySelector("#settings-about").value,
      photo: profilePhotoDraft,
      settings: {
        textSize: document.querySelector("#settings-text-size").value,
        highContrast: document.querySelector("#settings-high-contrast").checked,
        reduceMotion: document.querySelector("#settings-reduce-motion").checked
      }
    }) });
    currentUser = result.user;
    document.querySelector("#profile-name").textContent = currentUser.name;
    document.querySelector("#account-name").textContent = currentUser.name;
    document.querySelector("#profile-avatar").innerHTML = avatarContents(currentUser);
    applyAccessibility(currentUser.settings);
    feedback.textContent = "Settings saved.";
  } catch (error) { feedback.textContent = error.message; }
  finally { button.disabled = false; }
});

document.querySelector("#passcode-settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter;
  button.disabled = true;
  try {
    const form = event.target;
    await api("/api/me", { method: "PATCH", body: JSON.stringify(Object.fromEntries(new FormData(form))) });
    form.reset();
    showToast("Passcode changed. Other devices have been signed out.");
  } catch (error) { showToast(error.message); }
  finally { button.disabled = false; }
});

for (const [id, archived] of [["show-active-chats", false], ["show-archived-chats", true]]) {
  document.querySelector(`#${id}`).addEventListener("click", () => { showingArchived = archived; renderChats(); });
}

document.querySelector("#menu-archive-chat").addEventListener("click", async () => {
  const chat = selectedChat();
  if (!chat) return;
  try {
    await api(`/api/chats/${encodeURIComponent(chat.id)}/archive`, { method: "PUT", body: JSON.stringify({ archived: !chat.archived }) });
    conversationMenu.classList.add("hidden");
    await loadChats();
    showToast(chat.archived ? "Chat restored to Chats." : "Chat archived. Find it under Archived.");
  } catch (error) { showToast(error.message); }
});

async function loadAdminUsers() {
  const result = await api("/api/admin/users");
  document.querySelector("#admin-users").innerHTML = result.users.map((user) => `
    <div class="admin-user-row"><span><strong>${escapeHtml(user.name)}</strong><br>${escapeHtml(user.bloomId)} · ${user.suspended ? "Suspended" : "Active"}</span>
    ${user.isAdmin ? "<span>Administrator</span>" : `<button type="button" data-admin-user="${escapeHtml(user.id)}" data-suspend="${!user.suspended}">${user.suspended ? "Reactivate" : "Suspend"}</button>`}</div>`).join("");
}
document.querySelector("#refresh-admin-users").addEventListener("click", () => loadAdminUsers().catch((error) => showToast(error.message)));
document.querySelector("#admin-users").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-admin-user]");
  if (!button) return;
  button.disabled = true;
  try {
    await api(`/api/admin/users/${encodeURIComponent(button.dataset.adminUser)}`, { method: "PATCH", body: JSON.stringify({ suspended: button.dataset.suspend === "true" }) });
    await loadAdminUsers();
  } catch (error) { showToast(error.message); button.disabled = false; }
});

document.querySelector("#copy-bloom-id").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(currentUser.bloomId);
    showToast("Your Bloom ID was copied.");
  } catch {
    showToast(`Your Bloom ID is ${currentUser.bloomId}`);
  }
});

document.querySelector("#blocked-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-unblock-id]");
  if (!button) return;
  try {
    await api(`/api/blocks/${encodeURIComponent(button.dataset.unblockId)}`, { method: "DELETE" });
    await Promise.all([loadBlockedUsers(), loadChats("")]);
    showToast("Person unblocked. You can connect again.");
  } catch (error) {
    showToast(error.message);
  }
});

document.querySelectorAll("[data-close-dialog]").forEach((button) => {
  button.addEventListener("click", () => button.closest("dialog").close());
});

document.querySelector("#search-in-chat").addEventListener("click", () => {
  conversationMenu.classList.add("hidden");
  messageSearchBar.classList.toggle("hidden");
  if (!messageSearchBar.classList.contains("hidden")) messageSearch.focus();
  else {
    messageSearch.value = "";
    applyMessageSearch();
  }
});

messageSearch.addEventListener("input", applyMessageSearch);
document.querySelector("#close-message-search").addEventListener("click", () => {
  messageSearch.value = "";
  applyMessageSearch();
  messageSearchBar.classList.add("hidden");
});

document.querySelector("#conversation-more").addEventListener("click", () => {
  conversationMenu.classList.toggle("hidden");
  document.querySelector("#conversation-more").setAttribute("aria-expanded", String(!conversationMenu.classList.contains("hidden")));
  emojiPicker.classList.add("hidden");
});

document.querySelector("#menu-view-bloom-id").addEventListener("click", () => {
  const chat = selectedChat();
  if (chat) showToast(`${chat.name} · Bloom ID ${chat.bloomId}`);
  conversationMenu.classList.add("hidden");
});
document.querySelector("#menu-block-contact").addEventListener("click", () => askToConfirm("block"));
document.querySelector("#menu-disconnect").addEventListener("click", () => askToConfirm("disconnect"));
document.querySelector("#confirm-action").addEventListener("click", confirmContactAction);

createBloomEmojiPicker({
  picker: emojiPicker,
  toggle: document.querySelector("#emoji-picker-toggle"),
  input: messageInput,
  notify: showToast,
  beforeOpen() {
    closeAttachMenu();
    conversationMenu.classList.add("hidden");
  }
});
createBloomMediaPicker({
  picker: emojiPicker,
  userId: () => currentUser?.id,
  chatId: () => selectedChatId,
  canUse: () => !messageInput.disabled && Boolean(selectedChatId),
  stage: setPendingAttachment,
  stageGiphy,
  notify: showToast
});

document.addEventListener("click", (event) => {
  if (!conversationMenu.contains(event.target) && !event.target.closest("#conversation-more")) conversationMenu.classList.add("hidden");
  if (!emojiPicker.contains(event.target) && !event.target.closest("#emoji-picker-toggle")) emojiPicker.classList.add("hidden");
});

document.querySelector("#bloom-id-input").addEventListener("input", (event) => {
  event.target.removeAttribute("aria-invalid");
  connectFeedback.textContent = "";
  connectFeedback.classList.remove("success");
});
connectForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.querySelector("#bloom-id-input");
  const value = input.value.trim();
  const bloomId = value.replace(/ /g, "");
  connectFeedback.classList.remove("success");
  if (!/^[0-9 ]+$/.test(value) || !/^[0-9]{11}$/.test(bloomId)) {
    connectFeedback.textContent = value ? "Enter a valid 11-digit Bloom ID. Spaces are allowed." : "Enter the person's 11-digit Bloom ID to send a request.";
    input.setAttribute("aria-invalid", "true");
    input.focus();
    return;
  }
  input.removeAttribute("aria-invalid");
  try {
    const result = await api("/api/connections", {
      method: "POST",
      body: JSON.stringify({ bloomId })
    });
    connectFeedback.textContent = result.alreadyConnected
      ? "You are already connected with that Bloom user."
      : `Request sent to ${result.recipient.name}. They can accept it in their requests.`;
    connectFeedback.classList.add("success");
    await loadChats("");
  } catch (error) {
    connectFeedback.textContent = error.message;
    connectFeedback.classList.remove("success");
  }
});

requestList.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-request-id]");
  if (!button) return;
  try {
    await api(`/api/requests/${encodeURIComponent(button.dataset.requestId)}`, {
      method: "PUT",
      body: JSON.stringify({ action: button.dataset.action })
    });
    await Promise.all([loadRequests(), loadChats("")]);
    showToast(button.dataset.action === "accept" ? "You are connected on Bloom." : "Request declined.");
  } catch (error) {
    showToast(error.message);
  }
});

function uploadAttachment(chatId, file, { kind, replyTo, caption, progress }) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", `/api/chats/${encodeURIComponent(chatId)}/attachments`);
    request.timeout = 1800000;
    request.setRequestHeader("Content-Type", "application/octet-stream");
    request.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    request.setRequestHeader("X-Caption", encodeURIComponent(caption));
    if (kind) request.setRequestHeader("X-Media-Kind", kind);
    if (replyTo) request.setRequestHeader("X-Reply-To", replyTo);
    if (file.type.startsWith("video/")) request.setRequestHeader("X-File-Kind", "video");
    request.upload.onprogress = event => { if (event.lengthComputable) progress(Math.round(event.loaded / event.total * 100)); };
    request.onload = () => {
      try {
        const result = JSON.parse(request.responseText);
        if (request.status < 200 || request.status >= 300) throw new Error(result.error || "File upload failed.");
        resolve(result);
      } catch (error) { reject(error); }
    };
    request.onerror = () => reject(new Error("Network error while uploading."));
    request.ontimeout = () => reject(new Error("Upload timed out. Check your connection."));
    request.send(file);
  });
}

messagesElement.addEventListener("click", event => {
  const load = event.target.closest("[data-load-media], [data-load-giphy]");
  if (!load) return;
  const message = currentMessages.find(item => item.id === (load.dataset.loadMedia || load.dataset.loadGiphy));
  if (!message) return;
  if (load.dataset.loadMedia) {
    const wrapper = document.createElement("div");
    wrapper.innerHTML = attachmentHtml(selectedChatId, message, true);
    load.replaceWith(wrapper);
    const audio = wrapper.querySelector("audio");
    if (audio) {
      const speed = document.createElement("select"); speed.className = "audio-speed"; speed.setAttribute("aria-label", "Audio playback speed");
      for (const rate of [0.75, 1, 1.25, 1.5, 2]) speed.add(new Option(`${rate}x`, String(rate), rate === 1, rate === 1));
      speed.addEventListener("change", () => { audio.playbackRate = Number(speed.value); }); audio.after(speed);
    }
  } else {
    const wrapper = document.createElement("div");
    wrapper.innerHTML = `<div data-giphy-id="${escapeHtml(message.giphy.id)}" data-giphy-type="${escapeHtml(message.giphy.type)}">Loading GIPHY media...</div>`;
    load.replaceWith(wrapper); BloomGiphy.hydrate(wrapper);
  }
});

async function editPhoto(rotate) {
  const file = pendingAttachment;
  if (!file || sendingMessage || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) return;
  const bitmap = await createImageBitmap(file);
  if (bitmap.width * bitmap.height > 24000000) { bitmap.close(); throw new Error("Photo is too large to edit in this browser (24 megapixel limit). Send the original instead."); }
  const canvas = document.createElement("canvas");
  canvas.width = rotate ? bitmap.height : bitmap.width; canvas.height = rotate ? bitmap.width : bitmap.height;
  const context = canvas.getContext("2d");
  if (rotate) { context.translate(canvas.width, 0); context.rotate(Math.PI / 2); }
  context.drawImage(bitmap, 0, 0); bitmap.close();
  if (!rotate) {
    const text = document.querySelector("#photo-annotation").value.trim();
    if (!text) throw new Error("Enter annotation text first.");
    context.font = `bold ${Math.max(20, canvas.width / 22)}px sans-serif`;
    context.textAlign = "center"; context.lineJoin = "round"; context.lineWidth = Math.max(3, canvas.width / 180);
    context.strokeStyle = "#000"; context.strokeText(text, canvas.width / 2, canvas.height * .9, canvas.width * .9);
    context.fillStyle = "#fff"; context.fillText(text, canvas.width / 2, canvas.height * .9, canvas.width * .9);
  }
  const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("Could not save edited photo.");
  if (pendingAttachment !== file) return;
  const remaining = queuedAttachments;
  setPendingAttachment(new File([blob], file.name.replace(/\.[^.]+$/, "") + "-edited.png", { type: "image/png" }));
  queuedAttachments = remaining;
  document.querySelector("#photo-annotation").value = "";
}
document.querySelector("#rotate-photo").addEventListener("click", () => editPhoto(true).catch(error => showToast(error.message)));
document.querySelector("#annotate-photo").addEventListener("click", () => editPhoto(false).catch(error => showToast(error.message)));

async function trimVideo() {
  const file = pendingAttachment;
  if (!file || sendingMessage || editingVideo) return;
  if (document.visibilityState !== "visible") throw new Error("Keep Bloom visible and active while trimming a video.");
  const preview = document.querySelector("#video-send-preview");
  const start = Number(document.querySelector("#video-trim-start").value);
  const end = Number(document.querySelector("#video-trim-end").value);
  if (preview.readyState < 1 || start < 0 || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || (Number.isFinite(preview.duration) && end > preview.duration) || end - start > 60) {
    throw new Error("Wait for video metadata, then choose a start/end within the video and a clip up to 60 seconds.");
  }
  const mimeType = ["video/mp4", "video/webm;codecs=vp8,opus", "video/webm"].find(type => window.MediaRecorder?.isTypeSupported(type));
  if (!preview.captureStream || !mimeType) throw new Error("Video trimming is unavailable in this browser. Use your device editor or send the original file.");
  const remaining = [...queuedAttachments];
  const video = document.createElement("video"); video.playsInline = true; video.muted = true;
  const url = URL.createObjectURL(file); video.src = url;
  let stream;
  let recorder;
  let timeout;
  let progress;
  editingVideo = true; updateComposerAccess(); preview.pause();
  document.querySelector("#trim-video").disabled = true;
  const note = document.querySelector("#video-trim-note");
  try {
    const blob = await new Promise((resolve, reject) => {
      const chunks = [];
      let settling = false;
      const fail = error => { if (!settling) { settling = true; reject(error); } };
      const stop = () => { if (recorder?.state === "recording") recorder.stop(); };
      video.onerror = () => fail(new Error("This browser cannot decode the selected video."));
      video.onloadedmetadata = async () => {
        try {
          if (settling) return;
          if (start > 0) await new Promise((done, failed) => {
            video.onseeked = done; video.onerror = () => failed(new Error("Video seek failed.")); video.currentTime = start;
          });
          if (pendingAttachment !== file) throw new Error("Video edit cancelled because the attachment changed.");
          await video.play();
          if (settling) return;
          stream = video.captureStream();
          if (!stream.getVideoTracks().length) throw new Error("This browser could not capture the video for editing.");
          recorder = new MediaRecorder(stream, { mimeType });
          recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
          recorder.onerror = () => fail(new Error("Video encoding failed. Your original file is retained."));
          recorder.onstop = () => {
            if (settling) return;
            settling = true;
            if (!chunks.length) reject(new Error("The video encoder returned an empty clip."));
            else resolve(new Blob(chunks, { type: recorder.mimeType }));
          };
          recorder.start(100);
          video.onended = stop;
          progress = setInterval(() => {
            if (pendingAttachment !== file) { fail(new Error("Video edit cancelled because the attachment changed.")); return; }
            if (document.visibilityState !== "visible") { fail(new Error("Video editing stopped because Bloom is no longer visible. Your original file is retained.")); return; }
            note.textContent = `Encoding clip · ${Math.min(100, Math.round((video.currentTime - start) / (end - start) * 100))}%`;
            if (video.currentTime >= end) stop();
          }, 50);
        } catch (error) { fail(error); }
      };
      timeout = setTimeout(() => fail(new Error("Video editing timed out. Keep the tab active or use your device editor.")), 75000);
      video.load();
    });
    if (pendingAttachment !== file) throw new Error("Video edit cancelled because the attachment changed.");
    if (blob.size > MAX_ATTACHMENT_BYTES) throw new Error("The edited video exceeds 500 MB. Your original file is retained.");
    const probe = document.createElement("video");
    const probeUrl = URL.createObjectURL(blob);
    let probeTimeout;
    try {
      await new Promise((resolve, reject) => {
        probe.preload = "auto";
        probe.onloadeddata = resolve;
        probe.onerror = () => reject(new Error("This browser could not play the encoded clip. Your original file is retained; try your device video editor."));
        probeTimeout = setTimeout(() => reject(new Error("Encoded video validation timed out. Your original file is retained.")), 10000);
        probe.src = probeUrl; probe.load();
      });
      if (!Number.isFinite(probe.duration) || Math.abs(probe.duration - (end - start)) > 0.25) {
        throw new Error("This browser could not trim the clip accurately. Your original file is retained; try your device editor.");
      }
    } finally {
      clearTimeout(probeTimeout); probe.onloadeddata = null; probe.onerror = null;
      probe.removeAttribute("src"); probe.load(); URL.revokeObjectURL(probeUrl);
    }
    if (pendingAttachment !== file) throw new Error("Video edit cancelled because the attachment changed.");
    const type = mimeType.startsWith("video/mp4") ? "video/mp4" : "video/webm";
    setPendingAttachment(new File([blob], `${file.name.replace(/\.[^.]+$/, "")}-trimmed.${type === "video/mp4" ? "mp4" : "webm"}`, { type }));
    queuedAttachments = remaining;
    note.textContent = "Trimmed video ready to preview. This edited copy has been re-encoded.";
  } finally {
    clearTimeout(timeout); clearInterval(progress);
    if (recorder?.state === "recording") recorder.stop();
    stream?.getTracks().forEach(track => track.stop());
    video.onloadedmetadata = null; video.onseeked = null; video.onerror = null;
    video.pause(); video.removeAttribute("src"); video.load(); URL.revokeObjectURL(url);
    editingVideo = false; updateComposerAccess(); document.querySelector("#trim-video").disabled = false;
  }
}
document.querySelector("#trim-video").addEventListener("click", () => trimVideo().catch(error => {
  document.querySelector("#video-trim-note").textContent = error.message; showToast(error.message);
}));

composer.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (sendingMessage || editingVideo || messageInput.disabled) return;
  const text = messageInput.value.trim();
  if ((!text && !pendingAttachment && !pendingGiphy) || !selectedChatId) return;
  if (pendingAttachment && text.length > 1000) { showToast("File captions must be 1,000 characters or fewer."); return; }
  const chatId = selectedChatId;
  if (pendingGiphy) {
    const reference = pendingGiphy;
    sendingMessage = true; updateComposerAccess();
    try {
      await api(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
        method: "POST", body: JSON.stringify({ text, giphy: reference, replyTo: chatTools.replyId() })
      });
      if (pendingGiphy === reference) {
        clearPendingAttachment();
        chatTools.clearReply();
        messageInput.value = "";
        messageInput.placeholder = "Write something nice...";
      }
      await Promise.all([loadMessages(chatId), loadChats("")]);
    } catch (error) { showToast(error.message); }
    finally { sendingMessage = false; updateComposerAccess(); }
    return;
  }
  if (pendingAttachment) {
    const files = [pendingAttachment, ...queuedAttachments];
    const kind = pendingAttachmentKind;
    const replyTo = chatTools.replyId();
    let sent = 0;
    sendingMessage = true;
    updateComposerAccess();
    const progress = document.querySelector("#upload-progress");
    progress.hidden = false;
    try {
      for (const file of files) {
        await uploadAttachment(chatId, file, { kind: sent === 0 ? kind : null, replyTo, caption: sent === 0 ? text : "",
          progress: percent => { progress.textContent = `Sending ${sent + 1} of ${files.length} · ${file.name} · ${percent}%`; } });
        sent++;
      }
      if (chatId === selectedChatId) {
        messageInput.value = ""; messageInput.placeholder = "Write something nice...";
        clearPendingAttachment(); chatTools.clearReply();
      }
    } catch (error) {
      if (chatId === selectedChatId && sent < files.length) {
        setPendingAttachment(files[sent], sent === 0 ? kind : null);
        queuedAttachments = files.slice(sent + 1);
        if (sent) messageInput.value = "";
      }
      showToast(`${sent} of ${files.length} files sent. ${error.message} Remaining files are kept for retry.`);
    } finally {
      sendingMessage = false; progress.hidden = true;
      try {
        if (sent) await Promise.all([loadMessages(chatId), loadChats("")]);
      } catch (error) {
        showToast(`Uploads completed, but refreshing the conversation failed: ${error.message}`);
        console.error("Refresh after file upload:", error);
      } finally { updateComposerAccess(); }
    }
    return;
  }
  messageInput.value = "";
  sendingMessage = true; updateComposerAccess();
  try {
    await api(`/api/chats/${encodeURIComponent(chatId)}/messages`, {
      method: "POST",
      body: JSON.stringify({ text, replyTo: chatTools.replyId() })
    });
    if (chatId === selectedChatId) chatTools.clearReply();
    await Promise.all([loadMessages(chatId), loadChats("")]);
    if (chatId === selectedChatId) messageInput.focus();
  } catch (error) {
    if (chatId === selectedChatId) messageInput.value = text;
    showToast(error.message);
  } finally {
    sendingMessage = false; updateComposerAccess();
  }
});

const attachMenu = document.querySelector("#attach-menu");
const recordButton = document.querySelector("#record-voice");
const recordingBar = document.querySelector("#recording-bar");
const recordingTime = document.querySelector("#recording-time");
const MAX_RECORDING_SECONDS = 240;
const MIN_RECORDING_MS = 800;
let recording = null;

function recordingMimeType() {
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return candidates.find((type) => window.MediaRecorder?.isTypeSupported?.(type)) || "";
}

function resetRecordingUi() {
  clearInterval(recording?.timer);
  composer.classList.remove("is-recording");
  recordingBar.classList.add("hidden");
  recordingTime.textContent = "0:00";
  document.querySelector("#recording-pause").textContent = "Pause";
}

function cancelRecording() {
  if (!recording) return;
  const active = recording;
  active.cancelled = true;
  clearInterval(active.timer);
  recording = null;
  resetRecordingUi();
  if (active.recorder.state !== "inactive") active.recorder.stop();
  active.stream.getTracks().forEach((track) => track.stop());
}

async function startRecording() {
  if (recording || messageInput.disabled || !selectedChatId) return;
  if (callState || window.BloomRooms?.active) {
    showToast("Finish your current call before recording a voice message.");
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    showToast("Voice messages are not supported in this browser, or the page is not secure (HTTPS).");
    return;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (error) {
    showToast(error.name === "NotAllowedError" ? "Allow microphone access to record voice messages." : "No microphone was found.");
    return;
  }
  const mimeType = recordingMimeType();
  const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
  const active = { recorder, stream, chunks: [], chatId: selectedChatId, startedAt: Date.now(), pausedAt: null, pausedMs: 0, cancelled: false, timer: null };
  recorder.ondataavailable = (event) => { if (event.data.size) active.chunks.push(event.data); };
  recorder.onstop = () => {
    stream.getTracks().forEach((track) => track.stop());
    if (active.cancelled) return;
    finishRecording(active);
  };
  recording = active;
  recorder.start(250);
  composer.classList.add("is-recording");
  recordingBar.classList.remove("hidden");
  active.timer = setInterval(() => {
    const seconds = Math.floor(((active.pausedAt || Date.now()) - active.startedAt - active.pausedMs) / 1000);
    recordingTime.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    if (seconds >= MAX_RECORDING_SECONDS) sendRecording();
  }, 250);
}

function sendRecording() {
  if (!recording) return;
  const active = recording;
  clearInterval(active.timer);
  recording = null;
  resetRecordingUi();
  if (active.recorder.state !== "inactive") active.recorder.stop();
  else finishRecording(active);
}

async function toWav(blob) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const context = new AudioCtx();
  try {
    const decoded = await context.decodeAudioData(await blob.arrayBuffer());
    const rate = 16000;
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(decoded.duration * rate)), rate);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    const samples = (await offline.startRendering()).getChannelData(0);
    const buffer = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(buffer);
    const write = (offset, text) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
    write(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); write(8, "WAVE");
    write(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    write(36, "data"); view.setUint32(40, samples.length * 2, true);
    samples.forEach((value, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, value)) * 0x7fff, true));
    return new Blob([buffer], { type: "audio/wav" });
  } finally {
    context.close();
  }
}

async function finishRecording(active) {
  if ((active.pausedAt || Date.now()) - active.startedAt - active.pausedMs < MIN_RECORDING_MS || !active.chunks.length) {
    showToast("Recording was too short.");
    return;
  }
  const type = active.recorder.mimeType || active.chunks[0].type || "audio/webm";
  let extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
  let blob = new Blob(active.chunks, { type });
  try {
    // WAV carries its duration, so every browser can play and seek it; raw MediaRecorder output often cannot.
    blob = await toWav(blob);
    extension = "wav";
  } catch (error) {
    console.warn("Voice message conversion failed; retaining recorded format.", error);
    showToast("Audio conversion unavailable. Your original recording will be sent.");
  }
  if (blob.size > 10 * 1024 * 1024) {
    showToast("That voice message is too long to send. Keep it under about 4 minutes.");
    return;
  }
  const stamp = new Date().toLocaleString("sv").replace(/[: ]/g, "-");
  if (active.chatId !== selectedChatId) { showToast("Recording cancelled because the conversation changed."); return; }
  setPendingAttachment(new File([blob], `Voice message ${stamp}.${extension}`, { type: blob.type }));
  showToast("Preview your voice message, then press Send.");
}

recordButton.addEventListener("click", () => {
  closeAttachMenu();
  startRecording();
});
document.querySelector("#recording-cancel").addEventListener("click", cancelRecording);
document.querySelector("#recording-send").addEventListener("click", sendRecording);
document.querySelector("#recording-pause").addEventListener("click", event => {
  if (!recording) return;
  if (recording.recorder.state === "recording") { recording.recorder.pause(); recording.pausedAt = Date.now(); event.target.textContent = "Resume"; }
  else if (recording.recorder.state === "paused") { recording.recorder.resume(); recording.pausedMs += Date.now() - recording.pausedAt; recording.pausedAt = null; event.target.textContent = "Pause"; }
});
window.addEventListener("beforeunload", cancelRecording);
const ATTACH_ACCEPT = {
  document: ".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv,.rtf,.zip",
  image: "image/png,image/jpeg,image/gif,image/webp",
  camera: "image/jpeg,image/png",
  video: ".mp4,.mov,.webm,.mkv",
  "capture-video": "video/mp4,video/webm,video/quicktime",
  audio: "audio/mpeg,audio/mp4,audio/wav,audio/ogg,audio/aac,.mp3,.m4a,.wav,.ogg,.oga,.aac,.opus"
};

function closeAttachMenu() {
  attachMenu.classList.add("hidden");
}

document.querySelector("#attach-file").addEventListener("click", (event) => {
  event.stopPropagation();
  if (messageInput.disabled) return;
  emojiPicker.classList.add("hidden");
  attachMenu.classList.toggle("hidden");
  if (!attachMenu.classList.contains("hidden")) attachMenu.querySelector("button").focus();
});

attachMenu.addEventListener("click", (event) => {
  const option = event.target.closest("[data-attach-kind]");
  if (!option) return;
  attachmentInput.accept = ATTACH_ACCEPT[option.dataset.attachKind];
  if (["camera", "capture-video"].includes(option.dataset.attachKind)) attachmentInput.setAttribute("capture", "environment");
  else attachmentInput.removeAttribute("capture");
  attachmentInput.multiple = !["camera", "capture-video"].includes(option.dataset.attachKind);
  closeAttachMenu();
  attachmentInput.click();
});

document.addEventListener("click", (event) => {
  if (!event.target.closest("#attach-menu")) closeAttachMenu();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") closeAttachMenu();
});
attachmentInput.addEventListener("change", () => {
  const files = [...attachmentInput.files];
  if (files.length > 10 || files.some(file => !file.size || file.size > MAX_ATTACHMENT_BYTES)) {
    showToast("Choose up to 10 non-empty files, each 500 MB or smaller."); attachmentInput.value = ""; return;
  }
  if (files[0]) {
    setPendingAttachment(files[0]);
    queuedAttachments = files.slice(1);
    if (files.length > 1) document.querySelector("#attachment-preview-name").textContent = `${files.length} files · ${files.map(file => file.name).join(", ")}`;
  }
});
document.querySelector("#attachment-remove").addEventListener("click", () => {
  clearPendingAttachment();
  messageInput.placeholder = "Write something nice...";
});

document.querySelector("#sign-out").addEventListener("click", () => {
  const dialog = document.querySelector("#sign-out-dialog");
  if (!dialog.open) dialog.showModal();
});
document.querySelector("#confirm-sign-out").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  if (button.disabled) return;
  button.disabled = true;
  try {
    await signOut();
  } finally {
    button.disabled = false;
  }
});
document.querySelector("#audio-call").addEventListener("click", () => startCall("audio"));
document.querySelector("#video-call").addEventListener("click", () => startCall("video"));
document.querySelector("#live-voice").addEventListener("click", () => startCall("live"));
document.querySelector("#live-accept").addEventListener("click", answerCall);
document.querySelector("#live-decline").addEventListener("click", () => endCall(true));
document.querySelector("#live-end").addEventListener("click", () => endCall(true));
document.querySelector("#live-translate").addEventListener("click", () => document.querySelector("#translate-panel").classList.toggle("hidden"));
for (const control of [speakSelect, hearSelect, document.querySelector("#translate-enabled")]) control.addEventListener("change", applyTranslationSettings);
document.querySelector("#live-mic").addEventListener("click", () => document.querySelector("#toggle-microphone").click());
document.querySelector("#live-cam").addEventListener("click", toggleLiveCamera);
document.querySelector("#accept-call").addEventListener("click", answerCall);
document.querySelector("#call-minimize").addEventListener("click", () => setCallMinimized(true));
document.querySelector("#call-expand").addEventListener("click", () => setCallMinimized(false));
document.querySelector("#call-stage").addEventListener("click", () => {
  if (callOverlay.classList.contains("minimized")) setCallMinimized(false);
});
document.querySelector("#decline-call").addEventListener("click", () => endCall(true));
document.querySelector("#end-call").addEventListener("click", () => endCall(true));

document.querySelector("#toggle-microphone").addEventListener("click", () => {
  const tracks = callState?.localStream?.getAudioTracks() || [];
  if (!tracks.length) return;
  const enabled = !tracks[0].enabled;
  tracks.forEach((track) => { track.enabled = enabled; });
  const button = document.querySelector("#toggle-microphone");
  button.classList.toggle("muted-control", !enabled);
  button.setAttribute("aria-label", enabled ? "Mute microphone" : "Unmute microphone");
  button.title = enabled ? "Mute microphone" : "Unmute microphone";
  syncLiveButtons();
});

document.querySelector("#toggle-camera").addEventListener("click", () => {
  if (callState?.live) {
    toggleLiveCamera();
    return;
  }
  const tracks = callState?.localStream?.getVideoTracks() || [];
  if (!tracks.length) return;
  const enabled = !tracks[0].enabled;
  tracks.forEach((track) => { track.enabled = enabled; });
  const button = document.querySelector("#toggle-camera");
  button.classList.toggle("muted-control", !enabled);
  button.setAttribute("aria-label", enabled ? "Turn camera off" : "Turn camera on");
  button.title = enabled ? "Turn camera off" : "Turn camera on";
});

document.querySelector(".conversation-header").addEventListener("click", (event) => {
  if (window.innerWidth <= 760 && event.clientX < 55) showEmptyState();
});

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    document.querySelector("#nav-messages").click();
    searchInput.focus();
  }
  if (event.key === "Escape") {
    const modal = document.querySelector("dialog:modal") || document.activeElement?.closest("dialog[open]") || [...document.querySelectorAll("dialog[open]")].at(-1);
    if (modal) {
      event.preventDefault();
      modal.close();
      return;
    }
    conversationMenu.classList.add("hidden");
    emojiPicker.classList.add("hidden");
  }
  if (event.key === "Escape" && window.innerWidth <= 760 && selectedChatId && !document.querySelector("dialog[open]")) showEmptyState();
});

let passcodeMode = "login";
const phoneNameGroup = document.querySelector("#phone-name-group");
const passcodeConfirmGroup = document.querySelector("#passcode-confirm-group");
const phoneCodeConfirmInput = document.querySelector("#phone-code-confirm");

function setLoginError(message) {
  loginNote.textContent = message;
  loginNote.classList.toggle("login-note-error", Boolean(message));
}

function showLoginFieldError(input, message) {
  input.setAttribute("aria-invalid", "true");
  setLoginError(message);
  input.focus();
}

[phoneNumberInput, phoneNameInput, phoneCodeInput, phoneCodeConfirmInput].forEach(input => {
  input.setAttribute("aria-describedby", "login-note");
  input.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
    setLoginError("");
  });
});

function showPasscodeStep(check) {
  pendingPhoneNumber = check.phoneNumber;
  const isNew = !check.exists;
  const needsSetup = isNew || !check.hasPasscode;
  passcodeMode = needsSetup ? "setup" : "login";
  phoneNameGroup.classList.toggle("hidden", !isNew);
  passcodeConfirmGroup.classList.toggle("hidden", !needsSetup);
  phoneNameInput.required = isNew;
  phoneCodeConfirmInput.required = needsSetup;
  phoneCodeInput.autocomplete = needsSetup ? "new-password" : "current-password";
  document.querySelector("#passcode-label").textContent = needsSetup ? "Set a 4-digit passcode" : "Passcode";
  document.querySelector("#verify-phone-code").textContent = needsSetup ? "Create account" : "Sign in";
  document.querySelector("#otp-destination").textContent = isNew
    ? `New number ${check.phoneNumber}. Add your name and choose a passcode.`
    : needsSetup
      ? `Welcome back, ${check.name}. Set a 4-digit passcode for ${check.phoneNumber}.`
      : `Welcome back, ${check.name}. Enter your passcode.`;
  phoneStartForm.classList.add("hidden");
  phoneVerifyForm.classList.remove("hidden");
  phoneCodeInput.value = "";
  phoneCodeConfirmInput.value = "";
  [phoneNumberInput, phoneNameInput, phoneCodeInput, phoneCodeConfirmInput].forEach(input => input.removeAttribute("aria-invalid"));
  setLoginError("");
  (isNew ? phoneNameInput : phoneCodeInput).focus();
}

phoneStartForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = document.querySelector("#send-phone-code");
  const entered = phoneNumberInput.value.trim().replace(/[\s().-]/g, "");
  const phoneNumber = /^\d{10}$/.test(entered) ? `+91${entered}` : entered;
  if (!phoneNumber) return showLoginFieldError(phoneNumberInput, "Enter your mobile number to continue.");
  if (!/^\+[1-9]\d{7,14}$/.test(phoneNumber)) {
    return showLoginFieldError(phoneNumberInput, "Enter a valid mobile number with country code, or a 10-digit Indian number.");
  }
  phoneNumberInput.removeAttribute("aria-invalid");
  button.disabled = true;
  setLoginError("");
  try {
    const check = await api("/api/auth/phone/check", { method: "POST", body: JSON.stringify({ phoneNumber }) });
    phoneNumberInput.value = check.phoneNumber;
    showPasscodeStep(check);
  } catch (error) {
    setLoginError(error.message);
  } finally {
    button.disabled = false;
  }
});

phoneVerifyForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = document.querySelector("#verify-phone-code");
  const passcode = phoneCodeInput.value.trim();
  if (phoneNameInput.required && !phoneNameInput.value.trim()) {
    return showLoginFieldError(phoneNameInput, "Enter your name to create your account.");
  }
  if (!/^\d{4}$/.test(passcode)) return showLoginFieldError(phoneCodeInput, "Your passcode must be exactly 4 digits.");
  if (passcodeMode === "setup" && !phoneCodeConfirmInput.value.trim()) {
    return showLoginFieldError(phoneCodeConfirmInput, "Re-enter your 4-digit passcode to confirm it.");
  }
  if (passcodeMode === "setup" && passcode !== phoneCodeConfirmInput.value.trim()) {
    return showLoginFieldError(phoneCodeConfirmInput, "The two passcodes don't match.");
  }
  button.disabled = true;
  setLoginError("");
  try {
    await api("/api/auth/phone/login", {
      method: "POST",
      body: JSON.stringify({ phoneNumber: pendingPhoneNumber, passcode, name: phoneNameInput.value.trim() })
    });
    pendingPhoneNumber = "";
    await configureLogin();
  } catch (error) {
    setLoginError(error.message);
    phoneCodeInput.value = "";
    phoneCodeInput.focus();
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#change-phone-number").addEventListener("click", () => {
  pendingPhoneNumber = "";
  phoneVerifyForm.reset();
  phoneVerifyForm.classList.add("hidden");
  phoneStartForm.classList.remove("hidden");
  setLoginError("");
  phoneNumberInput.focus();
});

async function initialize() {
  try {
    const authError = new URLSearchParams(location.search).get("authError");
    if (authError) history.replaceState(null, "", "/app");
    await configureLogin();
    if (authError && !currentUser) {
      loginNote.textContent = "Please sign in with your phone number and passcode.";
      loginNote.classList.add("login-note-error");
    }
  } catch (error) {
    loginScreen.classList.remove("hidden");
    showToast(error.message);
  }
}

window.addEventListener("beforeunload", () => {
  clearInterval(refreshTimer);
  clearTimeout(chatSearchTimer);
});
const spaces = window.createBloomSpaces({
  api, escapeHtml, showToast,
  user: () => currentUser, selected: selectedChat,
  reload: () => loadChats(), reloadMessages: () => { lastMessagesSignature = ""; return selectedChatId ? loadMessages(selectedChatId) : Promise.resolve(); },
  select: selectChat, render: renderChats, clearSelected: showEmptyState,
  iceServers: () => callIceServers, busy: () => Boolean(callState || window.BloomRooms?.active),
  openBusiness: () => business.open(),
  openBackup: () => vault.open(),
  openConnect: (bloomId) => { openConnectDialog(); if (bloomId) document.querySelector("#bloom-id-input").value = bloomId; }
});
const chatTools = window.createBloomChatTools({
  api, esc: escapeHtml, size: formatFileSize, notify: showToast,
  input: messageInput, chat: selectedChat, chats: () => chats,
  busy: () => Boolean(callState || window.BloomRooms?.active),
  reload: async () => { lastMessagesSignature = ""; await loadChats(); if (selectedChatId) await loadMessages(selectedChatId); }
});
const business = window.createBloomBusiness({
  api, esc: escapeHtml, notify: showToast, input: messageInput, chat: selectedChat,
  user: () => currentUser, messages: () => currentMessages,
  reload: async () => { lastMessagesSignature = ""; await loadChats(); if (selectedChatId) await loadMessages(selectedChatId); }
});
document.querySelector("#account-business").addEventListener("click", () => { document.querySelector("#account-dialog").close(); business.open(); });
document.querySelector("#account-reports").addEventListener("click", () => { document.querySelector("#account-dialog").close(); business.reports(); });
document.querySelector("#menu-report-contact").addEventListener("click", () => { conversationMenu.classList.add("hidden"); business.reportContact(); });
document.querySelector("#menu-business-profile").addEventListener("click", () => {
  conversationMenu.classList.add("hidden"); const chat = selectedChat(); if (chat?.userId) business.customer(chat.userId);
});
document.querySelector("#quick-replies").addEventListener("click", () => business.chooseReply());
const vault = window.createBloomBackupVault({
  api, notify: showToast,
  refresh: async () => { lastMessagesSignature = ""; await loadChats(); if (selectedChatId) await loadMessages(selectedChatId); }
});
window.BloomRooms.beforeOpen = () => !callState;
window.addEventListener("bloom-room-active", () => {
  if (window.BloomRooms?.active) stopRinging();
  updateComposerAccess();
});
initialize();
