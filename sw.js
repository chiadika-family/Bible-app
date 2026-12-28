/* Family Bible Study service worker.
   Network-first for the shell and lesson file so a new pack is not stuck behind an old cache.
   Cache-first only for icons. Old caches are deleted when the version changes. */
const VERSION = "2026.11.21.97";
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

self.addEventListener("message", (event) => {
  if (event.data?.type === "PRECACHE_SERMONS") {
    event.waitUntil(
      caches
        .open(CACHE)
        .then((cache) =>
          cache
            .add(new Request(new URL("./grownups/data/sermons.json", self.location.href).href, { cache: "reload" }))
            .catch(() => null),
        )
        .catch(() => null),
    );
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then(async (keys) => {
        const older = keys.filter((key) => key.startsWith("family-bible-") && key !== CACHE && key !== DATA_CACHE);
        await Promise.all(older.map((key) => caches.delete(key)));
        const data = await caches.open(DATA_CACHE);
        const markReq = new Request(new URL("./__bible-notes-fresh-for", self.location.href).href);
        const prev = await data.match(markReq);
        const prevVer = prev ? await prev.text() : "";
        if (prevVer !== VERSION) {
          const staleMarks = (await data.keys()).filter((r) => /\/__bible-notes-seen\//.test(r.url));
          await Promise.all(staleMarks.map((r) => data.delete(r)));
          await data.put(markReq, new Response(VERSION, { headers: { "Content-Type": "text/plain" } }));
        }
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
    path.endsWith("/version.txt") ||
    path.endsWith("/sw.js")
  );
}

function isDataFile(url) {
  const path = url.pathname;
  return path.endsWith("/curriculum.json") || path.includes("/grownups/data/");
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
    // After an app update, wait for the network the first time a chapter is opened so updated
    // notes are not shown stale once. Later opens stay stale-while-revalidate (instant, then refresh).
    event.respondWith(
      caches.open(DATA_CACHE).then(async (cache) => {
        const seenReq = new Request(new URL("./__bible-notes-seen/" + encodeURIComponent(url.pathname), self.location.href).href);
        const hit = await cache.match(request);
        const seen = await cache.match(seenReq);
        const net = fetch(request)
          .then((response) => {
            if (response.ok) {
              cache.put(request, response.clone());
              cache.put(seenReq, new Response("1", { headers: { "Content-Type": "text/plain" } }));
            }
            return response;
          })
          .catch(() => hit || caches.match(request));
        if (hit && seen) {
          event.waitUntil(net.catch(() => {}));
          return hit;
        }
        return net.then((r) => r || hit || caches.match(request)).then((r) => r || Response.error());
      }),
    );
    return;
  }

  if (url.pathname.includes("/_next/static/")) {
    // Content-hashed Next.js JS/CSS/font assets: cache-first.
    event.respondWith(
      caches.open(CACHE).then((cache) =>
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

  if (url.pathname.endsWith("/grownups/data/sermons.json")) {
    // Sermons update on Sundays: always network-first so a new sermon is never behind stale-while-revalidate.
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => caches.match(request).then((hit) => hit || Response.error())),
    );
    return;
  }

  if (isDataFile(url)) {
    // Curriculum and grownups data: stale-while-revalidate so Saturday updates still arrive.
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(request);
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
        return net.then((r) => r || Response.error());
      }),
    );
    return;
  }

  if (isShell(request, url)) {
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

const ALLOWED_PUSH_HASH_RE = /^#(today|grownups\/(sermons|lessons|sermon\/\d{4}-\d\d-\d\d))$/;
const ALLOWED_PUSH_TAG_RE = /^bible-(sermon|weekly)-\d{4}-\d\d-\d\d$/;

function safeHash(raw) {
  if (typeof raw !== "string" || !raw) return "#today";
  if (raw.startsWith("#")) {
    return ALLOWED_PUSH_HASH_RE.test(raw) ? raw : "#today";
  }
  try {
    const parsed = new URL(raw, self.location.href);
    if (parsed.origin !== self.location.origin) return "#today";
    if (parsed.pathname !== SCOPE_PATH) return "#today";
    if (!ALLOWED_PUSH_HASH_RE.test(parsed.hash)) return "#today";
    return parsed.hash;
  } catch {
    return "#today";
  }
}

function safeTag(raw) {
  if (typeof raw === "string" && ALLOWED_PUSH_TAG_RE.test(raw)) return raw;
  return "bible-update";
}

async function refreshPushDataCaches() {
  const urls = [
    new URL("./grownups/data/sermons.json", self.location.href).href,
    new URL("./grownups/data/lessons.json", self.location.href).href,
    new URL("./curriculum.json", self.location.href).href,
  ];
  try {
    const cache = await caches.open(CACHE);
    await Promise.all(
      urls.map(async (href) => {
        try {
          const res = await fetch(href, { cache: "no-store" });
          if (res && res.ok) await cache.put(href, res.clone());
        } catch {
          /* ignore offline refresh errors */
        }
      }),
    );
  } catch {
    /* ignore cache errors */
  }
}

self.addEventListener("push", (event) => {
  let payload = null;
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = parsed && typeof parsed.data === "object" && parsed.data !== null ? parsed.data : parsed;
    }
  } catch {
    payload = null;
  }

  const title =
    payload && typeof payload.title === "string" && payload.title.trim()
      ? payload.title.trim().slice(0, 120)
      : "Family Bible Study";
  const body =
    payload && typeof payload.body === "string" && payload.body.trim()
      ? payload.body.trim().slice(0, 240)
      : "New study content is ready to read.";
  const tag = safeTag(payload && payload.tag);
  const hash = safeHash(payload && (payload.url || payload.hash));
  const icon = new URL("./icon-192.png", self.location.href).href;

  event.waitUntil(
    self.registration
      .showNotification(title, {
        body,
        tag,
        icon,
        badge: icon,
        data: { hash },
      })
      .then(() => refreshPushDataCaches()),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const rawTarget =
    (event.notification && event.notification.data && (event.notification.data.hash || event.notification.data.url)) ||
    "";
  const hash = safeHash(rawTarget);

  event.waitUntil(
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (list) => {
        const indexPath = SCOPE_PATH + "index.html";
        const appClient = list.find((client) => {
          try {
            const u = new URL(client.url);
            return u.origin === self.location.origin && (u.pathname === SCOPE_PATH || u.pathname === indexPath);
          } catch {
            return false;
          }
        });
        if (appClient) {
          if (typeof appClient.focus === "function") await appClient.focus();
          if (typeof appClient.postMessage === "function") {
            appClient.postMessage({ type: "bible-open", hash });
          }
          return;
        }
        if (typeof self.clients.openWindow === "function") {
          await self.clients.openWindow(SCOPE_PATH + hash);
        }
      }),
  );
});
