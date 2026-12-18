const { randomUUID, randomBytes } = require("node:crypto");

function isSpace(chat) {
  return chat?.kind === "group" || chat?.kind === "announcement";
}

function canPost(chat, userId) {
  return chat.participantIds.includes(userId) && (chat.kind !== "announcement" || chat.adminIds.includes(userId));
}

function createSpaces({ loadStore, updateStore, readJson, sendJson, userProfile, getConversation, blockBetween, validProfilePhoto }) {
  function summary(store, community) {
    return {
      id: community.id, name: community.name, description: community.description,
      memberCount: community.memberIds.length, adminIds: community.adminIds,
      announcementId: community.announcementId,
      groups: store.conversations.filter((chat) => chat.communityId === community.id && chat.kind === "group").map((chat) => ({
        id: chat.id, name: chat.name, memberCount: chat.participantIds.length
      }))
    };
  }
  function addMembers(store, userId, bloomIds) {
    if (!Array.isArray(bloomIds) || bloomIds.length > 49 || bloomIds.some((id) => typeof id !== "string")) {
      throw Object.assign(new Error("Choose up to 49 members by Bloom ID."), { status: 400 });
    }
    return [...new Set([userId, ...bloomIds.map((id) => {
      const member = store.users.find((account) => account.bloomId === id && !account.suspended);
      if (!member || blockBetween(store, userId, member.id)) throw Object.assign(new Error(`Member ${id} is unavailable.`), { status: 400 });
      if (member.id !== userId && !store.connections.some((connection) => connection.status === "accepted" &&
        [connection.fromUserId, connection.toUserId].includes(userId) && [connection.fromUserId, connection.toUserId].includes(member.id))) {
        throw Object.assign(new Error(`Connect with ${id} before adding them.`), { status: 403 });
      }
      return member.id;
    })])];
  }
  function validateName(body) {
    if (!body || typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 80 ||
      ("description" in body && (typeof body.description !== "string" || body.description.length > 500))) {
      throw Object.assign(new Error("Use a name of 1–80 characters and a description under 500 characters."), { status: 400 });
    }
  }
  return async function handle(request, response, url, user) {
    const route = url.pathname;
    if (request.method === "GET" && route === "/api/contacts") {
      const store = await loadStore();
      const ids = new Set(store.connections.filter((connection) => connection.status === "accepted" &&
        [connection.fromUserId, connection.toUserId].includes(user.id)).map((connection) =>
        connection.fromUserId === user.id ? connection.toUserId : connection.fromUserId));
      sendJson(response, 200, { contacts: store.users.filter((account) => ids.has(account.id) && !account.suspended && !blockBetween(store, user.id, account.id)).map(userProfile) });
      return true;
    }
    if (request.method === "GET" && route === "/api/communities") {
      const store = await loadStore();
      sendJson(response, 200, { communities: store.communities.filter((community) => community.memberIds.includes(user.id)).map((community) => summary(store, community)) });
      return true;
    }
    const joinCommunityGroup = route.match(/^\/api\/communities\/([^/]+)\/groups\/([^/]+)\/join$/);
    if (joinCommunityGroup && request.method === "POST") {
      const result = await updateStore((store) => {
        const community = store.communities.find((entry) => entry.id === joinCommunityGroup[1] && entry.memberIds.includes(user.id));
        const group = store.conversations.find((entry) => entry.id === joinCommunityGroup[2] && entry.kind === "group" && entry.communityId === community?.id);
        if (!community || !group) throw Object.assign(new Error("Community group not found."), { status: 404 });
        if (group.adminIds.some((id) => blockBetween(store, user.id, id))) throw Object.assign(new Error("This group is unavailable."), { status: 403 });
        if (!group.participantIds.includes(user.id)) {
          if (group.participantIds.length >= 50) throw Object.assign(new Error("This group has reached its 50-member limit."), { status: 409 });
          group.participantIds.push(user.id);
        }
        return { chatId: group.id };
      });
      sendJson(response, 200, result);
      return true;
    }
    if (request.method === "POST" && ["/api/groups", "/api/communities"].includes(route)) {
      const body = await readJson(request);
      validateName(body);
      const result = await updateStore((store) => {
        const members = addMembers(store, user.id, body.memberBloomIds || []);
        const now = Date.now();
        const chat = { id: randomUUID(), kind: "group", name: body.name.trim(), description: (body.description || "").trim(),
          participantIds: members, adminIds: [user.id], messages: [], readUpTo: {}, createdAt: now, inviteToken: randomBytes(24).toString("hex") };
        if (route === "/api/communities") {
          const community = { id: randomUUID(), name: chat.name, description: chat.description, memberIds: members,
            adminIds: [user.id], announcementId: chat.id, createdAt: now };
          chat.kind = "announcement";
          chat.communityId = community.id;
          chat.name = `${community.name} announcements`;
          store.communities.push(community);
          store.conversations.push(chat);
          return { community: summary(store, community), chatId: chat.id };
        }
        if (body.communityId) {
          const community = store.communities.find((entry) => entry.id === body.communityId && entry.adminIds.includes(user.id));
          if (!community) throw Object.assign(new Error("Only community admins can add groups."), { status: 403 });
          if (members.some((id) => !community.memberIds.includes(id))) throw Object.assign(new Error("Choose members already in this community."), { status: 400 });
          chat.communityId = community.id;
        }
        store.conversations.push(chat);
        return { chatId: chat.id };
      });
      sendJson(response, 201, result);
      return true;
    }
    const join = route.match(/^\/api\/groups\/join\/([a-f0-9]{48})$/);
    if (join && request.method === "POST") {
      const result = await updateStore((store) => {
        const chat = store.conversations.find((entry) => isSpace(entry) && entry.inviteToken === join[1]);
        if (!chat) throw Object.assign(new Error("This invitation is no longer available."), { status: 404 });
        if (!chat.participantIds.includes(user.id)) {
          if (chat.participantIds.length >= 50) throw Object.assign(new Error("This group has reached its 50-member limit."), { status: 409 });
          if (chat.adminIds.some((id) => blockBetween(store, user.id, id))) throw Object.assign(new Error("This invitation is unavailable."), { status: 403 });
          chat.participantIds.push(user.id);
          const community = store.communities.find((entry) => entry.id === chat.communityId);
          if (community && !community.memberIds.includes(user.id)) {
            community.memberIds.push(user.id);
            const announcements = store.conversations.find((entry) => entry.id === community.announcementId);
            announcements.participantIds = [...new Set([...announcements.participantIds, user.id])];
          }
        }
        return { chatId: chat.id };
      });
      sendJson(response, 200, result);
      return true;
    }
    const details = route.match(/^\/api\/groups\/([^/]+)$/);
    if (details && ["GET", "PATCH"].includes(request.method)) {
      const body = request.method === "PATCH" ? await readJson(request) : null;
      const operation = (store) => {
        const chat = getConversation(store, details[1], user.id);
        if (!isSpace(chat)) throw Object.assign(new Error("Group not found."), { status: 404 });
        if (body) {
          if (!chat.adminIds.includes(user.id)) throw Object.assign(new Error("Only group admins can change this group."), { status: 403 });
          validateName(body);
          if ("photo" in body && !validProfilePhoto(body.photo)) throw Object.assign(new Error("Choose a smaller JPEG, PNG or WebP photo."), { status: 400 });
          chat.name = body.name.trim();
          chat.description = (body.description || "").trim();
          if ("photo" in body) chat.photo = body.photo;
        }
        return { group: { id: chat.id, kind: chat.kind, name: chat.name, description: chat.description || "", photo: chat.photo || "",
          adminIds: chat.adminIds, members: chat.participantIds.map((id) => store.users.find((account) => account.id === id)).filter(Boolean).map(userProfile),
          inviteToken: chat.adminIds.includes(user.id) ? chat.inviteToken : null } };
      };
      sendJson(response, 200, body ? await updateStore(operation) : operation(await loadStore()));
      return true;
    }
    const membership = route.match(/^\/api\/groups\/([^/]+)\/members$/);
    if (membership && request.method === "PUT") {
      const body = await readJson(request);
      const result = await updateStore((store) => {
        const chat = getConversation(store, membership[1], user.id);
        if (!isSpace(chat)) throw Object.assign(new Error("Group not found."), { status: 404 });
        if (!body || !["add", "remove", "promote", "demote", "leave", "reset-invite"].includes(body.action)) throw Object.assign(new Error("Choose a valid member action."), { status: 400 });
        if (body.action !== "leave" && !chat.adminIds.includes(user.id)) throw Object.assign(new Error("Only group admins can manage members."), { status: 403 });
        if (body.action === "add") {
          const members = addMembers(store, user.id, body.memberBloomIds);
          if (new Set([...chat.participantIds, ...members]).size > 50) throw Object.assign(new Error("Groups support up to 50 members."), { status: 400 });
          const community = store.communities.find((entry) => entry.id === chat.communityId);
          if (community && chat.kind !== "announcement" && members.some((id) => !community.memberIds.includes(id))) throw Object.assign(new Error("Add members to the community announcements group first."), { status: 400 });
          chat.participantIds = [...new Set([...chat.participantIds, ...members])];
          if (community && chat.kind === "announcement") community.memberIds = [...chat.participantIds];
        } else if (body.action === "reset-invite") {
          chat.inviteToken = randomBytes(24).toString("hex");
        } else {
          const targetId = body.action === "leave" ? user.id : body.userId;
          if (!chat.participantIds.includes(targetId)) throw Object.assign(new Error("Member not found."), { status: 404 });
          const removingAdmin = chat.adminIds.includes(targetId) && ["remove", "leave", "demote"].includes(body.action);
          if (removingAdmin && chat.adminIds.length === 1) throw Object.assign(new Error("Promote another administrator before removing the last admin."), { status: 409 });
          if (body.action === "promote") chat.adminIds = [...new Set([...chat.adminIds, targetId])];
          else {
            chat.adminIds = chat.adminIds.filter((id) => id !== targetId);
            if (body.action !== "demote") chat.participantIds = chat.participantIds.filter((id) => id !== targetId);
          }
          if (chat.kind === "announcement") {
            const community = store.communities.find((entry) => entry.id === chat.communityId);
            community.memberIds = [...chat.participantIds];
            community.adminIds = [...chat.adminIds];
            if (["remove", "leave"].includes(body.action)) {
              for (const group of store.conversations.filter((entry) => entry.communityId === community.id && entry.kind === "group")) {
                if (group.adminIds.includes(targetId) && group.adminIds.length === 1) group.adminIds.push(chat.adminIds[0]);
                group.adminIds = group.adminIds.filter((id) => id !== targetId);
                group.participantIds = group.participantIds.filter((id) => id !== targetId);
                if (!group.participantIds.includes(chat.adminIds[0])) group.participantIds.push(chat.adminIds[0]);
              }
            }
          }
        }
        return { ok: true };
      });
      sendJson(response, 200, result);
      return true;
    }
    const appearance = route.match(/^\/api\/chats\/([^/]+)\/appearance$/);
    if (appearance && request.method === "PUT") {
      const body = await readJson(request);
      if (!body || !["sage", "ocean", "rose", "slate"].includes(body.theme) || !["plain", "dots", "grid", "image"].includes(body.wallpaper) ||
        (body.wallpaper === "image" && !validProfilePhoto(body.image)) || (body.image && !validProfilePhoto(body.image))) {
        throw Object.assign(new Error("Choose a valid theme and wallpaper."), { status: 400 });
      }
      await updateStore((store) => {
        const chat = getConversation(store, appearance[1], user.id);
        if (!chat) throw Object.assign(new Error("Chat not found."), { status: 404 });
        chat.appearanceBy ||= {};
        chat.appearanceBy[user.id] = { theme: body.theme, wallpaper: body.wallpaper, image: body.wallpaper === "image" ? body.image : "" };
      });
      sendJson(response, 200, { ok: true });
      return true;
    }
    return false;
  };
}

module.exports = { createSpaces, isSpace, canPost };
