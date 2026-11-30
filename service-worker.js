const CACHE_PREFIX = "3d-finanzplaner-web-";
const CACHE_NAME = `${CACHE_PREFIX}v1.1.0`;
const APP_SHELL = [
  "./",
  "./index.html",
  "./app.webmanifest",
  "./app-meta.json",
  "./assets/3d-finanzplaner.svg",
  "./assets/3d-finanzplaner-32.png",
  "./assets/3d-finanzplaner-192.png",
  "./assets/3d-finanzplaner-512.png",
  "./src/styles.css",
  "./src/app.js",
  "./src/calculation-engine.js",
  "./src/cloud-package.js",
  "./src/data-store.js",
  "./src/folder-sync.js",
  "./src/onedrive-sync.js",
  "./src/household-book.js",
  "./src/household-categories.js",
  "./src/pwa.js",
  "./vendor/msal-browser.min.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(
        names
          .filter((name) => name.startsWith(CACHE_PREFIX) && name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      ))
      .then(() => self.clients.claim())
  );
});

async function navigationResponse(request) {
  const cache = await caches.open(CACHE_NAME);
  const indexUrl = new URL("./index.html", self.registration.scope).href;
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(indexUrl, response.clone());
    return response;
  } catch {
    return cache.match(indexUrl, { ignoreSearch: true });
  }
}

async function staticResponse(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(navigationResponse(request));
    return;
  }

  if (["script", "style", "image", "font", "manifest"].includes(request.destination)) {
    event.respondWith(staticResponse(request));
  }
});
