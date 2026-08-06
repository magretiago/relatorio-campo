const CACHE = "relatorio-campo-v2";
const ASSETS = ["./", "./index.html", "./style.css", "./app.js", "./manifest.json", "./assets/S-21-T-modelo.pdf"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(ASSETS)));
  self.skipWaiting(); // ativa a nova versão imediatamente, sem esperar todas as abas fecharem
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim(); // assume o controle das abas já abertas, sem precisar recarregar duas vezes
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  // Nunca cachear chamadas ao Apps Script — precisam ser sempre "ao vivo"
  if (url.hostname.includes("script.google.com")) return;

  // HTML/CSS/JS: tenta buscar a versão mais nova na rede primeiro; só usa o
  // cache se estiver sem internet. Assim, atualizações no GitHub aparecem
  // no próximo carregamento, sem depender de trocar o nome do CACHE aqui.
  const ehArquivoDoApp = /\.(html|js|css)$/.test(url.pathname) || url.pathname.endsWith("/");
  if (ehArquivoDoApp) {
    event.respondWith(
      fetch(event.request)
        .then((resp) => {
          const copia = resp.clone();
          caches.open(CACHE).then((cache) => cache.put(event.request, copia));
          return resp;
        })
        .catch(() => caches.match(event.request))
    );
    return;
  }

  // Demais arquivos (ícone, PDF modelo): cache primeiro, é raro mudar.
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
