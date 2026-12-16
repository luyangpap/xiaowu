/* 小屋 app shell Service Worker v3
 * 只缓存本应用外壳（index.html、清单、图标），采用 network-first：
 * - 有网时优先获取最新版页面并更新本地缓存（避免手机 PWA 卡在旧版本）；
 * - 弱网时最多等 3 秒，超时先用本地缓存打开，新版在后台继续下载、写入缓存；
 * - 离线或弱网时无缝回退本地缓存；
 * - 跨域请求（包括 LLM API）绝不拦截、绝不写入缓存。
 */
const CACHE_NAME = "xiaowu-shell-v21";
const NET_TIMEOUT_MS = 3000;

const SHELL = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-512-maskable.png",
  "./icons/apple-touch-icon.png"
];

function shellHrefSet() {
  const set = new Set();
  for (const p of SHELL) {
    const abs = new URL(p, self.registration.scope);
    set.add(abs.href);
    if (abs.pathname.endsWith("/index.html")) {
      set.add(new URL(".", abs).href);
    }
  }
  return set;
}

function canonicalGetHref(request) {
  const url = new URL(request.url);
  url.hash = "";
  url.search = "";
  return url.href;
}

function isSameOriginShell(request) {
  if (request.method !== "GET") return false;
  let url;
  try { url = new URL(request.url); } catch (e) { return false; }
  if (url.origin !== self.location.origin) return false;
  const known = shellHrefSet();
  const href = canonicalGetHref(request);
  if (known.has(href) || known.has(request.url)) return true;
  const indexHref = new URL("./index.html", self.registration.scope).href;
  const rootHref = new URL("./", self.registration.scope).href;
  const pathOnly = url.origin + url.pathname;
  if (pathOnly === rootHref || pathOnly + "/" === rootHref || pathOnly === indexHref) return true;
  if (href === indexHref || href === rootHref) return true;
  return false;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  let url;
  try { url = new URL(request.url); } catch (e) { return; }
  if (url.origin !== self.location.origin) return;
  if (!isSameOriginShell(request)) return;
  event.respondWith(networkFirst(event));
});

async function networkFirst(event) {
  const request = event.request;
  const netReq = request.mode === "navigate"
    ? new Request(request.url, { cache: "no-cache", credentials: "same-origin" })
    : new Request(request, { cache: "no-cache" });
  let cacheWrite = Promise.resolve();
  const fromNet = fetch(netReq).then((response) => {
    if (response && response.ok && response.type === "basic") {
      const copy = response.clone();
      cacheWrite = caches.open(CACHE_NAME).then((cache) => cache.put(canonicalGetHref(request), copy)).catch(() => {});
      return response;
    }
    return null;
  }, () => null);
  // 超时后网络请求仍在后台跑完并写入缓存，下次打开就是新版
  event.waitUntil(fromNet.then(() => cacheWrite));
  let timer = null;
  const timedOut = new Promise((resolve) => { timer = setTimeout(() => resolve("timeout"), NET_TIMEOUT_MS); });
  const first = await Promise.race([fromNet, timedOut]);
  clearTimeout(timer);
  if (first && first !== "timeout") return first;
  const cached = await matchShell(request);
  if (cached) return cached;
  if (first === "timeout") {
    const late = await fromNet;
    if (late) return late;
  }
  return fetch(netReq);
}

async function matchShell(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request, { ignoreSearch: true });
  if (cached) return cached;
  const indexReq = new Request(new URL("./index.html", self.registration.scope).href);
  const rootReq = new Request(new URL("./", self.registration.scope).href);
  return (await cache.match(indexReq, { ignoreSearch: true }))
    || (await cache.match(rootReq, { ignoreSearch: true }))
    || null;
}
