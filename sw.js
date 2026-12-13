// Network-First(HTML) + Stale-While-Revalidate(静态图标/库) Service Worker（实时行情直连国内接口）
const CACHE_NAME = "quant-pwa-shell-v12";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./styles.css?v=12",
  "./live_engine.js?v=12",
  "./app.js?v=12",
  "./manifest.webmanifest",
  "./static/echarts.min.js?v=12",
  "./static/icon-180.png",
  "./static/icon-192.png",
  "./static/icon-512.png",
  "./static/favicon.png",
  "./data/market_model.json",
  "./data/vault.enc.json"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  if (url.origin !== self.location.origin) {
    return;
  }

  // 主页面导航采用 Network-First（3.5s 超时回退本地缓存），确保手机端立即获取最新 UI 与 JS
  const isNav = req.mode === "navigate" || url.pathname.endsWith("/") || url.pathname.endsWith("/index.html");
  if (isNav) {
    event.respondWith(
      caches.open(CACHE_NAME).then((cache) => {
        const timeoutP = new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 3500));
        return Promise.race([fetch(req), timeoutP])
          .then((res) => {
            if (res && res.status === 200) cache.put(req, res.clone());
            return res;
          })
          .catch(() => cache.match(req).then((c) => c || cache.match("./index.html")));
      })
    );
    return;
  }

  // 其余同源资源：优先秒返本地缓存并后台静默更新
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(req, { ignoreSearch: false }).then((cached) => {
        const netFetch = fetch(req)
          .then((res) => {
            if (res && res.status === 200) cache.put(req, res.clone());
            return res;
          })
          .catch(() => cached);
        return cached || netFetch;
      })
    )
  );
});
