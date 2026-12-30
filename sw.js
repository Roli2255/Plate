// Offline shell. Every file is served from one complete cache, so a launch never mixes old and new files.
// After each launch the page asks for a refresh: all files are re-fetched, and if any changed (or VERSION did)
// a new cache is built and takes over at the next launch. Deploying new files is enough; bumping VERSION is optional.
const VERSION = "1";
const FILES = [
  "./", "css/app.css", "css/fonts/familjen-grotesk.woff2", "manifest.webmanifest",
  "js/ui.js", "js/food.js", "js/parse.js", "js/store.js", "js/goals.js", "js/lookup.js", "js/scan.js",
  "vendor/zxing/reader/index.js", "vendor/zxing/share.js", "vendor/zxing/zxing_reader.wasm", "data/foods.json",
  "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
];
// github.io shares one origin between projects, so cache names carry this app's path.
const PREFIX = `plate:${new URL(self.registration.scope).pathname}:`;
const META = PREFIX + "meta";
const abs = (f) => new URL(f, self.registration.scope).href;

async function currentName() {
  const r = await (await caches.open(META)).match(abs("__current"));
  return r ? r.text() : null;
}
async function sameBytes(cached, body) {
  if (!cached) return false;
  const x = new Uint8Array(await cached.arrayBuffer()), y = new Uint8Array(body);
  return x.length === y.length && x.every((v, i) => v === y[i]);
}
// Resolves true when a new set of files was stored. All or nothing: any failed fetch leaves the old set in place.
// Files are read fully one at a time: unread bodies hold connections open and can block the remaining downloads.
async function refresh() {
  const got = [];
  for (const f of FILES) {
    const r = await fetch(abs(f), { cache: "no-cache" });
    if (!r.ok) throw new Error(`${f}: ${r.status}`);
    got.push([abs(f), await r.arrayBuffer(), r.headers.get("content-type") || "application/octet-stream"]);
  }
  const make = ([, body, type]) => new Response(body.slice(0), { headers: { "content-type": type } });
  const old = await currentName();
  if (old && old.startsWith(`${PREFIX}v${VERSION}-`)) {
    const cache = await caches.open(old);
    let same = true;
    for (const g of got) if (!await sameBytes(await cache.match(g[0]), g[1])) { same = false; break; }
    if (same) return false;
  }
  const name = `${PREFIX}v${VERSION}-${Date.now()}`;
  const next = await caches.open(name);
  for (const g of got) await next.put(g[0], make(g));
  await (await caches.open(META)).put(abs("__current"), new Response(name));
  for (const k of await caches.keys()) if (k.startsWith(PREFIX) && k !== name && k !== META) await caches.delete(k);
  return Boolean(old);
}
let running = null;
const refreshOnce = () => (running ||= refresh().finally(() => { running = null; }));

self.addEventListener("install", (e) => e.waitUntil(refreshOnce().then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("message", (e) => {
  if (e.data !== "refresh") return;
  e.waitUntil(refreshOnce().then((changed) => { if (changed && e.source) e.source.postMessage("updated"); }, () => {}));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || !url.href.startsWith(self.registration.scope)) return;
  const nav = e.request.mode === "navigate";
  const path = url.origin + url.pathname;
  if (nav && path !== abs("./") && path !== abs("index.html")) return;
  e.respondWith((async () => {
    const name = await currentName();
    const hit = name && await (await caches.open(name)).match(nav ? abs("./") : path);
    return hit || fetch(e.request);
  })());
});
