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
    box.textContent = [`TEST BUILD bluefy-3 (ledbadge 1.7.0)`, `Bluetooth: ${"bluetooth" in navigator ? "yes" : "NO"} | app started: ${document.body && !document.getElementById("loading") ? "yes" : "no"}`, navigator.userAgent, ...lines.slice(-22)].join("\n");
  };
  const log = (text) => { lines.push(`${((Date.now() - start) / 1000).toFixed(1)}s ${text}`); show(); };
  const text = (e) => (e instanceof Error ? `${e.name}: ${e.message}` : `${typeof e} ${String(e)}`);
  addEventListener("error", (e) => log(`error ${e.message || `did not load ${(e.target?.src || e.target?.href || "").split("/").pop()}`}`), true);
  addEventListener("unhandledrejection", (e) => log(`rejected ${text(e.reason)}`));
  const wrap = (object, name, label, then = () => {}) => {
    try {
      const original = object[name];
      if (typeof original !== "function") return;
      object[name] = function (...args) {
        const since = Date.now();
        const result = original.apply(this, args);
        const took = () => `${((Date.now() - since) / 1000).toFixed(1)} s`;
        result?.then?.((value) => { log(`${label}: ok, ${took()}`); then(value); }, (e) => log(`${label}: ${text(e)}, ${took()}`));
        return result;
      };
    } catch (e) { log(`cannot watch ${label}: ${text(e)}`); }
  };
  const seen = new WeakSet();
  const watchDevice = (device) => {
    if (!device?.gatt || seen.has(device)) return;
    seen.add(device);
    let answers = 0, writes = 0;
    device.addEventListener("gattserverdisconnected", () => log("link lost"));
    wrap(device.gatt, "connect", "connect", (server) => {
      log(`connected: ${server?.connected}`);
      if (seen.has(server)) return;
      seen.add(server);
      wrap(server, "getPrimaryService", "service", (service) => {
        wrap(service, "getCharacteristic", "characteristic", (c) => {
          wrap(c, "startNotifications", "subscribe"); wrap(c, "stopNotifications", "unsubscribe");
          c.addEventListener("characteristicvaluechanged", () => { if (answers++ < 2) log("answer from the badge"); });
          for (const name of ["writeValue", "writeValueWithResponse", "writeValueWithoutResponse"]) try {
            const write = c[name];
            if (typeof write !== "function") continue;
            c[name] = function (...args) {
              const result = write.apply(this, args), n = writes++;
              result?.then?.(() => n < 3 && log(`${name}: ok`), (e) => log(`${name}: ${text(e)}`));
              return result;
            };
          } catch (e) { log(`cannot watch write: ${text(e)}`); }
        });
      });
    });
    try {
      const original = device.gatt.disconnect;
      device.gatt.disconnect = function () { log("app disconnects"); return original.apply(this); };
    } catch {}
  };
  let lastProblem = "";
  setInterval(() => {
    const problem = document.querySelector("dialog .problem")?.textContent ?? "";
    if (problem && problem !== lastProblem) log(`app says: ${problem.slice(0, 60)}`);
    lastProblem = problem;
  }, 250);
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
        result.then((device) => { log(`chosen: ${device?.name}`); watchDevice(device); }, (e) => log(`list failed: ${text(e)}`));
        return result;
      };
    } catch (e) { log(`cannot watch: ${text(e)}`); }
  };
  addEventListener("DOMContentLoaded", () => { show(); });
  watch();
  setInterval(() => { watch(); show(); }, 250);
})();
