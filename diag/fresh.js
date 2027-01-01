// Some browsers, such as Bluefy, go on showing an old copy of the page. Its scripts are gone since the
// next release, and then no button works. So this file looks past the cache for the current page. It
// keeps its name in every release, and is not part of the app, which may be what is missing.
(() => {
  const nameOf = (html) => /index-\w+\.js/.exec(html)?.[0];
  const param = "fresh";

  async function moveOn() {
    const response = await fetch(location.pathname, { cache: "no-store" });
    const live = response.ok && nameOf(await response.text());
    const shown = nameOf(document.documentElement.outerHTML);
    const url = new URL(location.href);
    // An address that is still old was asked for already, so asking again does not help.
    if (!live || live === shown || url.searchParams.get(param) === live) return;
    url.searchParams.set(param, live);
    location.replace(url);
  }

  // Without a connection, the copy is better than nothing.
  addEventListener("DOMContentLoaded", () => moveOn().catch(() => {}));
})();
