// Service worker: caches the app shell so the app opens offline and installs
// cleanly on iOS. Only same-origin app files are cached. Calls to the GitHub
// and Claude APIs are never intercepted.
const VERSION = "v12"; // keep in step with js/version.js and version.json
const CACHE = `recipe-shell-${VERSION}`;
const SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "css/app.css",
  "js/app.js",
  "js/ai.js",
  "js/barcode.js",
  "js/print.js",
  "js/calendar.js",
  "js/books.js",
  "js/github.js",
  "js/images.js",
  "js/model.js",
  "js/parse.js",
  "js/settings.js",
  "js/shopping.js",
  "js/units.js",
  "js/theme.js",
  "js/ui.js",
  "js/version.js",
  "js/webimport.js",
  "vendor/anthropic-sdk.js",
  "vendor/zxing.js",
  "vendor/jspdf.js",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/favicon.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "no-cache" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("recipe-shell-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin) return;
  // Recipe data in the repo is read through the GitHub API, not from Pages.
  if (url.pathname.includes("/data/")) return;
  // Always ask the network for the latest version number.
  if (url.pathname.endsWith("/version.json")) return;

  // Network first, falling back to the cache, so updates show up as soon as
  // they are deployed while the app still opens without a connection.
  // cache: "no-cache" asks GitHub Pages whether the file changed instead of
  // trusting the browser's 10-minute HTTP cache.
  event.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match("index.html")))
  );
});
