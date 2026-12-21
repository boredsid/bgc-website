// Minimal app-shell cache. /api/admin/* GETs use network-first so updates show immediately;
// cached responses are only served as an offline fallback.
const VERSION = 'bgc-admin-v3';
const API_CACHE = 'bgc-admin-api-v2';
const SHELL = ['/', '/index.html'];

function isValidAssetResponse(req, url, res) {
  if (!res || !res.ok || res.type !== 'basic') return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  // Cloudflare Pages SPA fallback serves index.html (200 text/html) for missing or
  // not-yet-propagated asset URLs — never cache HTML under a static asset key.
  if (ct.includes('text/html')) return false;
  const p = url.pathname.toLowerCase();
  if ((req.destination === 'style' || p.endsWith('.css')) && !ct.includes('text/css')) return false;
  if ((req.destination === 'script' || p.endsWith('.js') || p.endsWith('.mjs')) && !ct.includes('javascript')) return false;
  return true;
}

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)));
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== VERSION && k !== API_CACHE).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  if (url.pathname.startsWith('/api/admin/') && e.request.method === 'GET') {
    e.respondWith((async () => {
      const cache = await caches.open(API_CACHE);
      try {
        const res = await fetch(e.request);
        if (res.ok) {
          const body = await res.clone().text();
          const headers = new Headers(res.headers);
          headers.set('x-cache-stamp', String(Date.now()));
          if (!headers.get('Content-Type')) {
            headers.set('Content-Type', 'application/json');
          }
          const stamped = new Response(body, {
            status: res.status,
            statusText: res.statusText,
            headers,
          });
          cache.put(e.request, stamped.clone());
          return stamped;
        }
        return res;
      } catch {
        const cached = await cache.match(e.request);
        if (cached) return cached;
        throw new Error('Offline and no cached response');
      }
    })());
    return;
  }

  // Never cache other API calls — always go to network.
  if (url.pathname.startsWith('/api/') || url.hostname.includes('workers.dev')) {
    return;
  }

  // Same-origin GET only; never intercept the service worker script itself.
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname === '/sw.js') return;

  // SPA navigation: try network (refreshing the offline shell), fall back to cached shell.
  if (e.request.mode === 'navigate') {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          const ct = (res.headers.get('content-type') || '').toLowerCase();
          if (res.ok && res.type === 'basic' && ct.includes('text/html')) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put('/index.html', copy));
          }
          return res;
        })
        .catch(() => caches.match('/index.html').then((r) => r || Response.error()))
    );
    return;
  }

  // Static assets: cache-first, rejecting mismatched MIME types (e.g. SPA HTML fallback).
  e.respondWith(
    caches.match(e.request).then((cached) => {
      if (cached && isValidAssetResponse(e.request, url, cached)) return cached;
      return fetch(e.request).then((res) => {
        if (isValidAssetResponse(e.request, url, res)) {
          const copy = res.clone();
          caches.open(VERSION).then((c) => c.put(e.request, copy));
        }
        return res;
      });
    })
  );
});
