const CACHE_NAME = 'tasktracker-shell-v8';
const SHELL_ASSETS = [
    '/',
    '/static/app.js',
    '/static/style.css',
    '/static/offline-store.js',
    '/static/manifest.json',
    '/static/favicon.svg',
    '/static/icon-192.png',
    '/static/icon-512.png',
];

// Install: precache app shell
self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(SHELL_ASSETS))
            .then(() => self.skipWaiting())
    );
});

// Activate: clean old caches
self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

// Fetch: network-first for shell (always fresh when online), cache only as an
// offline fallback. This avoids stale app.js/style.css after an update.
self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);

    // API requests: pass through (offline-store.js handles offline data)
    if (url.pathname.startsWith('/api/')) {
        return;
    }

    // Static assets and app shell: network-first, fall back to cache when offline
    event.respondWith(
        fetch(event.request).then(response => {
            if (response.ok) {
                const clone = response.clone();
                caches.open(CACHE_NAME).then(cache => cache.put(event.request, clone));
            }
            return response;
        }).catch(() => caches.match(event.request, { ignoreSearch: true }))   // index.html asks for app.js?v=N
    );
});

// Background sync: push queued mutations when online
self.addEventListener('sync', event => {
    if (event.tag === 'tasktracker-sync') {
        event.waitUntil(
            self.clients.matchAll().then(clients => {
                clients.forEach(client => client.postMessage({ type: 'sync-now' }));
            })
        );
    }
});
