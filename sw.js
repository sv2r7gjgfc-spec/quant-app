// Stale-While-Revalidate 离线壳秒开 Service Worker（实时行情直连国内接口，绝不缓存）
const CACHE_NAME = "quant-pwa-shell-v10";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./styles.css?v=10",
  "./live_engine.js?v=10",
  "./app.js?v=10",
  "./manifest.webmanifest",
  "./static/echarts.min.js?v=10",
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

  // 跨域实时行情（腾讯、东方财富、新浪）一律直连网络
  if (url.origin !== self.location.origin) {
    return;
  }

  // 同源静态壳与模型数据：优先秒返本地缓存，同时后台静默拉最新覆盖
  event.respondWith(
    caches.open(CACHE_NAME).then((cache) =>
      cache.match(req, { ignoreSearch: false }).then((cached) => {
        const netFetch = fetch(req)
          .then((res) => {
            if (res && res.status === 200) {
              cache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => cached);
        return cached || netFetch;
      })
    )
  );
});
