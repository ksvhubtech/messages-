document.querySelector("#login-link-device").addEventListener("click", async () => {
  const dialog = document.querySelector("#device-link-dialog");
  const status = dialog.querySelector("[role=status]");
  const qrArea = dialog.querySelector(".device-link-qr");
  const code = dialog.querySelector(".device-code");
  const link = dialog.querySelector("input");
  qrArea.replaceChildren(); code.textContent = ""; link.value = ""; status.textContent = "Creating a secure link...";
  dialog.showModal();
  let timer;
  let polling = false;
  const stop = () => clearInterval(timer);
  dialog.addEventListener("close", stop, { once: true });
  try {
    const response = await fetch("/api/devices/link", { method: "POST" });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Cannot create device link.");
    if (!dialog.open) return;
    const url = new URL("/app", location.origin); url.searchParams.set("link", result.id);
    link.value = url.href; code.textContent = result.code;
    const qr = qrcode(0, "M"); qr.addData(url.href); qr.make();
    qrArea.innerHTML = qr.createSvgTag({ scalable: true, margin: 4 });
    status.textContent = "Scan with your phone camera or open this link on a signed-in device, then compare the codes and approve. Expires in five minutes.";
    timer = setInterval(async () => {
      if (polling || !dialog.open) return;
      if (Date.now() >= result.expiresAt) { stop(); status.textContent = "Link expired. Close and start again."; return; }
      polling = true;
      try {
        const response = await fetch("/api/devices/link/poll", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: result.id, secret: result.secret }) });
        const state = await response.json();
        if (!response.ok) throw new Error(state.error || "Device approval failed.");
        if (state.status === "approved") { stop(); location.reload(); }
      } catch (error) {
        stop(); status.textContent = error.message; console.error("Device linking:", error.message);
      } finally { polling = false; }
    }, 2000);
  } catch (error) { status.textContent = error.message; console.error("Device linking:", error.message); }
});
document.querySelector("#device-link-close").addEventListener("click", () => document.querySelector("#device-link-dialog").close());
