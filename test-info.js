// Only on the test page: shows what the browser reports, for a screenshot.
(() => {
  const lines = [];
  const box = document.createElement("pre");
  box.style.cssText = "margin:0;padding:8px 12px;background:#111;color:#fff;font:12px/1.4 monospace;white-space:pre-wrap;overflow-wrap:anywhere";
  const start = Date.now();
  const show = () => {
    // An open dialog covers the page, and the app empties it with every step.
    const host = document.querySelector("dialog[open]") ?? document.body;
    if (host && box.parentNode !== host) host.append(box);
    box.textContent = [`TEST BUILD bluefy-1 (ledbadge 1.7.0)`, `Bluetooth: ${"bluetooth" in navigator ? "yes" : "NO"} | app started: ${document.body && !document.getElementById("loading") ? "yes" : "no"}`, navigator.userAgent, ...lines.slice(-8)].join("\n");
  };
  const log = (text) => { lines.push(`${((Date.now() - start) / 1000).toFixed(1)}s ${text}`); show(); };
  const text = (e) => (e instanceof Error ? `${e.name}: ${e.message}` : `${typeof e} ${String(e)}`);
  addEventListener("error", (e) => log(`error ${e.message || `did not load ${(e.target?.src || e.target?.href || "").split("/").pop()}`}`), true);
  addEventListener("unhandledrejection", (e) => log(`rejected ${text(e.reason)}`));
  // Only listens in. The app gets the same result.
  let isWatched = false;
  const watch = () => {
    if (isWatched || !navigator.bluetooth?.requestDevice) return;
    isWatched = true;
    log("Bluetooth is there");
    try {
      const original = navigator.bluetooth.requestDevice;
      navigator.bluetooth.requestDevice = function (...args) {
        log("list of devices asked for");
        const result = original.apply(this, args);
        result.then((device) => log(`chosen: ${device?.name}`), (e) => log(`list failed: ${text(e)}`));
        return result;
      };
    } catch (e) { log(`cannot watch: ${text(e)}`); }
  };
  addEventListener("DOMContentLoaded", () => { show(); });
  watch();
  setInterval(() => { watch(); show(); }, 250);
})();
