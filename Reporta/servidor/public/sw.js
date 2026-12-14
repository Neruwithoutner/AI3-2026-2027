// Reporta · service worker.
//
//   interface (HTML, CSS, JS, manifesto, ícones, Leaflet)  cache-first, cache interface-v1
//   /v1/…                                                  nunca passa pela Cache API (só rede)
//   mosaicos do mapa (tile.openstreetmap.org)              network-only
//   sync 'sincronizar-reporta' e mensagem { tipo: 'sincronizar' } → executarSincronizacao()

importScripts('/bd.js', '/sincronizacao.js');

const CACHE_INTERFACE = 'interface-v1';
const ETIQUETA_SYNC = 'sincronizar-reporta';
const INTERFACE = [
  '/',
  '/index.html',
  '/estilos.css',
  '/app.js',
  '/formulario.js',
  '/bd.js',
  '/sincronizacao.js',
  '/manifest.webmanifest',
  '/icones/icone-192.png',
  '/icones/icone-512.png',
  '/vendor/leaflet/leaflet.js',
  '/vendor/leaflet/leaflet.css',
  '/vendor/leaflet/images/marker-icon.png',
  '/vendor/leaflet/images/marker-icon-2x.png',
  '/vendor/leaflet/images/marker-shadow.png'
];

// ---------- Ciclo de vida ----------

self.addEventListener('install', (evento) => {
  evento.waitUntil(caches.open(CACHE_INTERFACE).then((c) => c.addAll(INTERFACE)).then(() => self.skipWaiting()));
});

// Apaga as caches de versões anteriores e passa a controlar as páginas abertas.
self.addEventListener('activate', (evento) => {
  evento.waitUntil((async () => {
    for (const nome of await caches.keys()) {
      if (nome !== CACHE_INTERFACE) await caches.delete(nome);
    }
    await self.clients.claim();
  })());
});

// ---------- Pedidos ----------

self.addEventListener('fetch', (evento) => {
  const url = new URL(evento.request.url);

  // API e mosaicos do mapa: sem respondWith, o pedido vai à rede como se não houvesse service worker.
  if (url.origin === self.location.origin && url.pathname.startsWith('/v1/')) return;
  if (url.hostname.endsWith('tile.openstreetmap.org')) return;
  if (evento.request.method !== 'GET' || url.origin !== self.location.origin) return;

  // Interface: cache-first. A navegação para qualquer página da app usa o index.html da cache.
  evento.respondWith((async () => {
    const cache = await caches.open(CACHE_INTERFACE);
    const pedido = evento.request.mode === 'navigate' ? '/index.html' : evento.request;
    return (await cache.match(pedido, { ignoreSearch: true })) ?? fetch(evento.request);
  })());
});

// ---------- Sincronização ----------

let emCurso = null;   // impede duas sincronizações em simultâneo

function sincronizar() {
  emCurso ??= executarSincronizacao().finally(() => { emCurso = null; });
  return emCurso;
}

async function avisarPaginas(mensagem) {
  for (const cliente of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
    cliente.postMessage(mensagem);
  }
}

const comoMensagem = (erro) => ({ tipo: erro.tipo ?? 'sem-rede', mensagem: erro.message });

// Evento sync: rejeitar a promessa (rede ou 5xx) faz o browser voltar a tentar mais tarde.
self.addEventListener('sync', (evento) => {
  if (evento.tag !== ETIQUETA_SYNC) return;
  evento.waitUntil(sincronizar().then(
    (resultado) => avisarPaginas(resultado),
    async (erro) => { await avisarPaginas({ ...comoMensagem(erro), ultimaTentativa: evento.lastChance }); throw erro; }
  ));
});

// Plano B: a página pede a sincronização por mensagem.
self.addEventListener('message', (evento) => {
  if (evento.data?.tipo !== 'sincronizar') return;
  evento.waitUntil(sincronizar().then(avisarPaginas, (erro) => avisarPaginas(comoMensagem(erro))));
});
