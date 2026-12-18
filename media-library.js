function validGiphy(value) {
  return value && typeof value.id === "string" && /^[a-zA-Z0-9]{1,100}$/.test(value.id) &&
    ["gifs", "stickers"].includes(value.type);
}

function createMediaLibrary({ sendJson, webApiKey = process.env.GIPHY_WEB_API_KEY || "" }) {
  return async function handleMedia(request, response, url, user) {
    if (url.pathname !== "/api/media/config") return false;
    if (!user) sendJson(response, 401, { error: "Sign in to continue." });
    else if (request.method !== "GET") sendJson(response, 405, { error: "Use GET for media configuration." });
    else {
      response.setHeader("Cache-Control", "no-store");
      sendJson(response, 200, { giphy: Boolean(webApiKey), webApiKey });
    }
    return true;
  };
}
module.exports = { createMediaLibrary, validGiphy };
