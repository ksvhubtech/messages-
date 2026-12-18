window.BloomGiphy = (() => {
  function safeUrl(value) {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && !url.username && !url.password && !url.port &&
        (url.hostname === "giphy.com" || url.hostname.endsWith(".giphy.com"));
    } catch { return false; }
  }
  async function request(path, params = {}) {
    const configResponse = await fetch("/api/media/config");
    const config = await configResponse.json();
    if (!configResponse.ok) throw new Error(config.error || "Cannot load GIF settings.");
    if (!config.giphy) throw new Error("Online GIPHY is not configured. Set GIPHY_WEB_API_KEY on the server. Uploads and Bloom stickers still work.");
    const url = new URL(`https://api.giphy.com/v1/${path}`);
    url.search = new URLSearchParams({ api_key: config.webApiKey, ...params });
    const response = await fetch(url, { signal: AbortSignal.timeout(10000), credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store" });
    if (!response.ok) throw new Error(`GIPHY is unavailable (${response.status}). Check the web API key, quota and connection.`);
    return response.json();
  }
  function item(value, type) {
    const url = value.images?.fixed_height?.url;
    if (!/^[a-zA-Z0-9]{1,100}$/.test(value.id) || !safeUrl(url)) throw new Error("GIPHY returned unsupported media.");
    return { id: value.id, type, title: String(value.title || "GIPHY media").slice(0, 150), url };
  }
  async function resolve(reference) {
    const result = await request(`gifs/${encodeURIComponent(reference.id)}`);
    return item(result.data, reference.type);
  }
  async function search(type, query, offset) {
    if (!["gifs", "stickers"].includes(type)) throw new Error("Unknown media category.");
    const result = await request(`${type}/${query ? "search" : "trending"}`, {
      ...(query ? { q: query } : {}), limit: "12", offset: String(offset), rating: "g"
    });
    if (!Array.isArray(result.data)) throw new Error("GIPHY returned invalid results.");
    return {
      items: result.data.map(value => item(value, type)),
      nextOffset: offset + result.pagination.count,
      hasMore: result.pagination.count > 0 && offset + result.pagination.count < Math.min(result.pagination.total_count, 5000)
    };
  }
  async function hydrate(container) {
    await Promise.all([...container.querySelectorAll("[data-giphy-id]")].map(async element => {
      try {
        const media = await resolve({ id: element.dataset.giphyId, type: element.dataset.giphyType });
        if (!element.isConnected) return;
        const img = document.createElement("img");
        img.src = media.url;
        img.alt = media.title;
        img.className = `message-image${media.type === "stickers" ? " message-sticker" : ""}`;
        img.loading = "lazy";
        img.referrerPolicy = "no-referrer";
        img.addEventListener("error", () => { element.textContent = "GIPHY media could not load. Reopen this chat to retry."; });
        const link = document.createElement("a");
        link.href = `https://giphy.com/gifs/${media.id}`;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        const mark = document.createElement("img");
        mark.src = "/vendor/powered-by-giphy.png";
        mark.alt = "Powered by GIPHY";
        link.append(mark);
        link.className = "media-attribution";
        element.replaceChildren(img, link);
      } catch (error) {
        console.error("Could not load GIPHY message:", error.message);
        element.textContent = error.message;
      }
    }));
  }
  return { search, resolve, hydrate };
})();
