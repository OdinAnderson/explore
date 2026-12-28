/* Explore (beachmonkey.ai/explore) — Service Worker
 *
 * Strategy:
 *   Landing page + shell assets → Cache-first, refresh in background (stale-while-revalidate)
 *   Private + sign-in paths      → Network-only, never cached (<base>/private/*, /_sso/*, <base>/_sso/*,
 *                                  <base>/healthz, <base>/VERSION)
 *   Experiment pages (/apps/*)  → Network-first, fall back to cache
 *   Everything else              → Network-first, fall back to cache
 *   Offline                      → Serve cached landing page if available
 */

const CACHE   = 'explore-v3';
// The site's path prefix, '' at a domain root or e.g. '/explore'. The build sets it.
const BASE    = '';
const SHELL   = [
  BASE + '/',
  BASE + '/manifest.json',
  BASE + '/icons/icon-192.png',
  BASE + '/icons/icon-512.png',
  BASE + '/icons/icon-192-opaque.png',
  BASE + '/icons/icon-512-opaque.png',
  BASE + '/icons/favicon.svg',
  BASE + '/icons/favicon-32.png',
  BASE + '/icons/apple-touch-icon.png',
  BASE + '/icons/wodin.svg',
];

// Never served from or written to a cache: private tiles sit behind the sign-in
// hub, and sign-in state must always come from the network. The hub's /_sso/*
// endpoints sit at the domain root, whatever the base path.
function isNetworkOnly(pathname) {
  if (pathname === '/_sso' || pathname.startsWith('/_sso/')) return true;
  let p = pathname;
  if (BASE) {
    if (p !== BASE && !p.startsWith(BASE + '/')) return false;
    p = p.slice(BASE.length) || '/';
  }
  return p === '/private' || p.startsWith('/private/')
      || p === '/_sso' || p.startsWith('/_sso/')
      || p === '/healthz' || p === '/VERSION';
}

// ── Install: pre-cache the shell ──────────────────────────────────────────────
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(cache => cache.addAll(SHELL))
  );
  self.skipWaiting();
});

// ── Activate: clean up old caches and any cached private/sign-in entries ─────
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))
    ).then(() => caches.open(CACHE)).then(cache =>
      cache.keys().then(requests => Promise.all(requests
        .filter(r => isNetworkOnly(new URL(r.url).pathname))
        .map(r => cache.delete(r))))
    )
  );
  self.clients.claim();
});

// ── Fetch ─────────────────────────────────────────────────────────────────────
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);

  // Only handle same-origin GET requests
  if (request.method !== 'GET' || url.origin !== location.origin) return;

  // Private tiles, sign-in hub, health/version → straight to the network
  if (isNetworkOnly(url.pathname)) return;

  // Shell / landing page → stale-while-revalidate
  if (url.pathname === BASE + '/' || SHELL.includes(url.pathname)) {
    event.respondWith(staleWhileRevalidate(request));
    return;
  }

  // Experiment pages → network-first with cache fallback
  event.respondWith(networkFirst(request));
});

// ── Strategies ────────────────────────────────────────────────────────────────
async function staleWhileRevalidate(request) {
  const cache    = await caches.open(CACHE);
  const cached   = await cache.match(request);
  const fetchPromise = fetch(request).then(response => {
    if (response.ok) cache.put(request, response.clone());
    return response;
  }).catch(() => null);

  return cached ?? await fetchPromise ?? offlineFallback();
}

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) ?? offlineFallback();
  }
}

function offlineFallback() {
  return caches.match(BASE + '/').then(r => r ?? new Response(
    '<html><body style="background:#000;color:#e040a0;font-family:monospace;text-align:center;padding:4rem">'
    + '<h1 style="font-size:2rem">explore</h1>'
    + '<p style="margin-top:1rem;letter-spacing:.2em;text-transform:uppercase">You\'re offline</p>'
    + '</body></html>',
    { headers: { 'Content-Type': 'text/html' } }
  ));
}
