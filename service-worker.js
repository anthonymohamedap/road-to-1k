const CACHE_PREFIX = "road-to-1000-shell-";
const CACHE_NAME = CACHE_PREFIX + "v2";
const SHELL = new URL("/", self.location.origin).href;
const APP_ASSETS = new Set([
  "/",
  "/index.html",
  "/firebase-config.js",
  "/manifest.webmanifest",
  "/pwa.js",
  "/tracker-outbox.js",
  "/tracker-progress.js",
  "/tracker-progress.css",
  "/icons/app-192.png",
  "/icons/app-512.png",
  "/icons/app-maskable-512.png",
  "/icons/apple-touch-icon.png",
  "/icons/google-sign-in.png"
]);
const SDK_ASSETS = new Set([
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js",
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth-compat.js",
  "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore-compat.js"
]);

self.addEventListener("install", function(event){
  event.waitUntil((async function(){
    const cache = await caches.open(CACHE_NAME);
    // Pinned SDK scripts are public and must also be available on a first offline reload.
    const assets = [...APP_ASSETS, ...SDK_ASSETS].map(function(url){
      return new Request(new URL(url, SHELL), { cache: "reload", credentials: "omit" });
    });
    await cache.addAll(assets);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", function(event){
  event.waitUntil((async function(){
    const names = await caches.keys();
    await Promise.all(names.filter(function(name){
      return name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME;
    }).map(function(name){
      return caches.delete(name);
    }));
    await self.clients.claim();
  })());
});

async function networkFirst(request, key){
  let response;
  try {
    response = await fetch(request, { cache: "no-cache" });
  } catch (error) {
    return (await caches.match(key, { cacheName: CACHE_NAME })) || Response.error();
  }
  if (response.ok && !response.redirected){
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(key, response.clone());
    } catch (error) {
      // A full or unavailable cache should leave the online app usable.
    }
  }
  return response;
}

self.addEventListener("fetch", function(event){
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (SDK_ASSETS.has(url.href)){
    event.respondWith((async function(){
      return (await caches.match(url.href, { cacheName: CACHE_NAME })) || fetch(request);
    })());
    return;
  }

  // Email links and SDK/API traffic go straight to the network.
  if (url.origin !== self.location.origin || url.search || !APP_ASSETS.has(url.pathname)) return;
  if (request.mode === "navigate" && url.pathname !== "/" && url.pathname !== "/index.html") return;
  const key = request.mode === "navigate" ? SHELL : url.href;
  event.respondWith(networkFirst(request, key));
});
