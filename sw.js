/* Family Bible Study service worker.
   Network-first for the shell and lesson file so a new pack is not stuck behind an old cache.
   Cache-first only for icons. Old caches are deleted when the version changes. */
const VERSION = "2026.11.21.92";
const CACHE = `family-bible-${VERSION}`;
// Bible chapters and the search text live in their own cache that survives app updates.
// Bump DATA_VERSION only if the Bible search text (grownups/data/bible-search/*.txt) changes.
const DATA_VERSION = "1";
const DATA_CACHE = `family-bible-data-${DATA_VERSION}`;
const PRECACHE = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./version.txt",
  "./curriculum.json",
  "./icon-192.png",
  "./icon-512.png",
  "./icon-maskable-192.png",
  "./icon-maskable-512.png",
  "./apple-touch-icon.png",
  "./setup-qr.html",
  "./grownups/data/lessons.json",
  "./grownups/data/sermons.json",
  "./grownups/data/tracks.json",
  "./grownups/data/books.json",
  "./grownups/data/flashcards.json",
  "./grownups/data/roadmap.json",
  "./grownups/data/version.txt",
  "./grownups/bible/index.html",
  "./grownups/data/bible/index.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE).then(() => cache))
      .then((cache) =>
        // Also keep the app's own script/style files from index.html, so a first visit works offline right away.
        cache
          .match("./index.html")
          .then((r) => (r ? r.text() : ""))
          .then((html) => {
            const files = [...new Set((html.match(/\/_next\/static\/[^"'\\\s<>]+\.(?:js|css)/g) || []))];
            return Promise.all(files.map((f) => cache.add(new URL("." + f, self.location.href).href).catch(() => null)));
          })
          .catch(() => null),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then(async (keys) => {
        const older = keys.filter((key) => key.startsWith("family-bible-") && key !== CACHE && key !== DATA_CACHE);
        await Promise.all(older.map((key) => caches.delete(key)));
        await self.clients.claim();
        const windows = await self.clients.matchAll({ type: "window" });
        await Promise.all(windows.map((client) => client.postMessage({ type: "bible-app-updated", version: VERSION })));
        if (older.length > 0) await Promise.all(windows.map((client) => client.navigate(client.url)));
      }),
  );
});

function isShell(request, url) {
  if (request.mode === "navigate") return true;
  const path = url.pathname;
  return (
    path.endsWith("/") ||
    path.endsWith("/index.html") ||
    path.endsWith("/curriculum.json") ||
    path.endsWith("/version.txt") ||
    path.endsWith("/sw.js") ||
    path.includes("/_next/")
  );
}

const SCOPE_PATH = new URL("./", self.location.href).pathname;

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.startsWith(SCOPE_PATH)) return;

  if (url.pathname.includes("/grownups/data/bible-search/")) {
    // ~1.3 MB per translation: cache-first, kept across app updates (DATA_VERSION).
    event.respondWith(
      caches.open(DATA_CACHE).then((cache) =>
        cache.match(request).then(
          (hit) =>
            hit ||
            fetch(request).then((response) => {
              if (response.ok) cache.put(request, response.clone());
              return response;
            }),
        ),
      ),
    );
    return;
  }

  if (url.pathname.includes("/grownups/data/bible/")) {
    // Chapters: answer from the phone at once, refresh in the background (stale-while-revalidate).
    event.respondWith(
      caches.open(DATA_CACHE).then((cache) =>
        cache.match(request).then((hit) => {
          const net = fetch(request)
            .then((response) => {
              if (response.ok) cache.put(request, response.clone());
              return response;
            })
            .catch(() => hit || caches.match(request));
          if (hit) {
            event.waitUntil(net.catch(() => {}));
            return hit;
          }
          return net.then((r) => r || caches.match(request)).then((r) => r || Response.error());
        }),
      ),
    );
    return;
  }

  if (isShell(request, url) || url.pathname.includes("/grownups/data/")) {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (!response.ok) throw new Error("bad response");
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
          return response;
        })
        .catch(() =>
          caches.match(request).then((hit) => hit || caches.match(new URL("./index.html", self.location.href).href)),
        ),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((hit) => {
      if (hit) return hit;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      });
    }),
  );
});
