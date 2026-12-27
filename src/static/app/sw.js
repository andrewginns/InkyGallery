const CACHE = "inkygallery-shell-0e0158c885615e6c";
const SHELL = ["/","/manifest.webmanifest","/icons/apple-touch-icon.png","/icons/favicon.ico","/icons/icon-192.png","/icons/icon-32.png","/icons/icon-512.png","/assets/index-ByBppQEH.js","/assets/index-D5QIOxKB.css"];
// Vite adds CACHE and SHELL for the exact build being installed.
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    await cache.addAll(SHELL.map((path) => new Request(path, { cache: "reload" })));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter((key) => key.startsWith("inkygallery-") && key !== CACHE);
    await Promise.all(old.map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  // Keep the cached HTML paired with its own JS and CSS until a new
  // worker finishes installing. Never intercept media, APIs or certificates.
  if (request.mode === "navigate" && ["/", "/index.html"].includes(url.pathname)) {
    event.respondWith(fetch(request).catch(async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match("/")) || Response.error();
    }));
  } else if (url.pathname !== "/" && SHELL.includes(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE);
      return (await cache.match(url.pathname)) || fetch(request);
    })());
  }
});
