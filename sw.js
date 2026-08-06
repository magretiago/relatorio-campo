const CACHE = "relatorio-campo-v1";
const ASSETS = ["./", "./index.html", "./style.css", "./app.js", "./manifest.json", "./assets/S-21-T-modelo.pdf"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Nunca cachear chamadas ao Apps Script — precisam ser sempre "ao vivo"
  if (url.hostname.includes("script.google.com")) return;
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
