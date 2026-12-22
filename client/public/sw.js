const CACHE_NAME = 'pulse-farm-v2.0.0';
// v2.1.0: drops the page shell older workers kept serving after a deploy
const STATIC_CACHE = 'pulse-static-v2.1.0';
const DATA_CACHE = 'pulse-data-v2.0.0';
// The app's built files (/assets/<name>-<hash>.js and .css), kept as they load so Pulse opens
// with no signal: the emergency plan has to (build guide S2). A build's files never change under
// the same name, so a kept copy is never out of date; the oldest are let go past ASSET_LIMIT.
const ASSET_CACHE = 'pulse-assets-v1';
const ASSET_LIMIT = 300;
// Farm map photos kept on the phone so the map opens with no signal (build guide R1). Only LINZ
// aerial tiles: LINZ Basemaps are CC BY 4.0, so keeping copies is allowed as long as the credit
// shows. Google's terms forbid storing its tiles and Esri's weren't checked, so neither is kept.
// The page fills this cache from the map's "Keep for offline" button; tiles seen online go in too.
const MAP_TILE_CACHE = 'pulse-map-tiles-v1';
const MAP_TILE_HOST = 'basemaps.linz.govt.nz';

// Files to cache for offline functionality
const STATIC_FILES = [
  '/',
  '/index.html',
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/offline.html',
];

// API endpoints that can be cached for offline reading
const CACHEABLE_PATTERNS = [
  /^\/api\/animals/,
  /^\/api\/pastures/,
  /^\/api\/treatments/,
  /^\/api\/milk\/records/,
  /^\/api\/financial/,
  /^\/api\/weather/,
  /^\/api\/integrations\/weather/,
  /^\/api\/integrations\/nait/,
  /^\/api\/integrations\/lic/,
  /^\/api\/integrations\/fonterra/,
  /^\/api\/benchmarking/,
  /^\/api\/groups/,
  // The farm map: paddocks, hazards, assets, layers (R1: the map opens offline after one visit)
  /^\/api\/farm-map(\/|$|\?)/,
  /^\/api\/farms(\/|$|\?)/,
];

// API endpoints that support offline queuing for writes
const QUEUEABLE_ENDPOINTS = [
  '/api/animals',
  '/api/treatments',
  '/api/pastures/movements',
  '/api/reproduction',
  '/api/milk/records',
];

// Install event - cache static files
self.addEventListener('install', (event) => {
  console.log('Service Worker: Installing...');
  
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => {
        console.log('Service Worker: Caching static files');
        return cache.addAll(STATIC_FILES);
      })
      .then(() => self.skipWaiting())
  );
});

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
  console.log('Service Worker: Activating...');
  
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames.map((cacheName) => {
          if (cacheName !== STATIC_CACHE && cacheName !== DATA_CACHE && cacheName !== ASSET_CACHE && cacheName !== MAP_TILE_CACHE) {
            console.log('Service Worker: Deleting old cache', cacheName);
            return caches.delete(cacheName);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch event - serve from cache when offline
self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  
  // Skip non-GET requests
  if (request.method !== 'GET') {
    return;
  }
  
  // LINZ aerial map tiles: the kept copy first, so the map works with no signal
  if (url.hostname === MAP_TILE_HOST && url.pathname.startsWith('/v1/tiles/')) {
    event.respondWith(handleMapTile(request));
    return;
  }

  // Uploaded files are private and never cached here. With a storage bucket, /uploads/<file> answers
  // with a redirect to a short-lived signed link on the bucket's own address; fetching that from this
  // worker is blocked by the site's security policy, so pictures and voice notes would not load.
  // Leave these requests to the browser.
  if (url.origin === self.location.origin && url.pathname.startsWith('/uploads/')) {
    return;
  }

  // Pages: always ask the server first, so a deploy shows up on the next load rather than the one
  // after. The copy kept here is only for when there's no connection.
  if (url.origin === self.location.origin && request.mode === 'navigate') {
    event.respondWith(handlePageRequest(request));
    return;
  }

  // The app's built files: the kept copy first, else fetched and kept
  if (url.origin === self.location.origin && url.pathname.startsWith('/assets/')) {
    event.respondWith(handleAssetRequest(request));
    return;
  }

  // Records: the server first, the kept copy with no signal. This has to come before the static
  // files below, which would otherwise catch every same-site request and never keep any records.
  if (url.origin === self.location.origin && url.pathname.startsWith('/api/')) {
    event.respondWith(handleApiRequest(request));
    return;
  }

  // Handle static files
  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request)
        .then((response) => {
          return response || fetch(request);
        })
    );
    return;
  }
  
});

// Pages: network first. Every page of the app is the same shell (index.html), so the latest one is
// kept under '/' and shown for any page when offline; failing that, the offline page.
async function handlePageRequest(request) {
  try {
    const response = await fetch(request);
    if (response.ok && response.type === 'basic') {
      const cache = await caches.open(STATIC_CACHE);
      await cache.put('/', response.clone());
    }
    return response;
  } catch (error) {
    const cache = await caches.open(STATIC_CACHE);
    return (await cache.match('/')) || (await cache.match('/offline.html')) || Response.error();
  }
}

async function handleAssetRequest(request) {
  const cache = await caches.open(ASSET_CACHE);
  const kept = await cache.match(request);
  if (kept) return kept;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') {
    await cache.put(request, response.clone());
    const keys = await cache.keys();
    // Oldest first: let go of earlier builds' files
    for (const key of keys.slice(0, Math.max(0, keys.length - ASSET_LIMIT))) await cache.delete(key);
  }
  return response;
}

// A tile is the same picture for as long as LINZ serves that survey, so a kept copy is used as is.
// It's fetched with CORS (LINZ allows it) so the cache holds a readable copy, not an opaque one,
// which browsers count as far larger against the phone's storage.
async function handleMapTile(request) {
  const cache = await caches.open(MAP_TILE_CACHE);
  const kept = await cache.match(request.url);
  if (kept) return kept;
  const response = await fetch(request.url, { mode: 'cors', credentials: 'omit' });
  if (response.ok) await cache.put(request.url, response.clone());
  return response;
}

// Handle API requests with offline support
async function handleApiRequest(request) {
  const url = new URL(request.url);
  
  try {
    // Try network first
    const networkResponse = await fetch(request);
    
    // Cache successful GET requests
    if (networkResponse.ok && isCacheableRequest(url.pathname)) {
      const cache = await caches.open(DATA_CACHE);
      cache.put(request, networkResponse.clone());
    }
    
    return networkResponse;
  } catch (error) {
    console.log('Service Worker: Network failed, trying cache', request.url);
    
    // Try cache for GET requests
    if (request.method === 'GET' && isCacheableRequest(url.pathname)) {
      const cachedResponse = await caches.match(request);
      if (cachedResponse) {
        return cachedResponse;
      }
    }
    
    // Return offline response for specific endpoints
    return getOfflineResponse(request);
  }
}

// Check if request should be cached
function isCacheableRequest(pathname) {
  return CACHEABLE_PATTERNS.some(pattern => pattern.test(pathname));
}

// Generate offline responses for different endpoints
async function getOfflineResponse(request) {
  const url = new URL(request.url);
  
  // Milk records offline response
  if (url.pathname === '/api/milk/records') {
    const cachedData = await getOfflineData('milkRecords');
    return new Response(JSON.stringify(cachedData), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  // Financial expenses offline response
  if (url.pathname === '/api/financial/expenses') {
    const cachedData = await getOfflineData('financialExpenses');
    return new Response(JSON.stringify(cachedData), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }
  
  // Weather offline response
  if (url.pathname.startsWith('/api/weather/current/')) {
    const location = url.pathname.split('/').pop();
    const cachedWeather = await getOfflineData(`weather_${location}`);
    if (cachedWeather) {
      return new Response(JSON.stringify(cachedWeather), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
  }
  
  // Default offline response
  return new Response(JSON.stringify({
    error: 'Offline - No cached data available',
    offline: true,
    message: 'This content is not available offline'
  }), {
    status: 503,
    headers: { 'Content-Type': 'application/json' }
  });
}

// Get offline data from IndexedDB
async function getOfflineData(key) {
  try {
    // This would integrate with IndexedDB for offline storage
    // For now, return empty data
    return [];
  } catch (error) {
    console.error('Error getting offline data:', error);
    return null;
  }
}

// Listen for messages from the main thread
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
  
  // Signing out: drop the farm's kept records from this phone (map photos are public, so they stay)
  if (event.data && event.data.type === 'CLEAR_DATA') {
    event.waitUntil(caches.delete(DATA_CACHE));
  }

  if (event.data && event.data.type === 'CACHE_DATA') {
    cacheDataForOffline(event.data.key, event.data.data);
  }
});

// Cache data for offline use
async function cacheDataForOffline(key, data) {
  try {
    // This would store data in IndexedDB for offline use
    console.log('Service Worker: Caching data for offline use', key);
  } catch (error) {
    console.error('Error caching offline data:', error);
  }
}

// Phone notifications: show what the server pushed, even with Pulse closed
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (error) {
    data = { title: 'Pulse', body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(self.registration.showNotification(data.title || 'Pulse', {
    body: data.body || '',
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: data.tag,
    renotify: Boolean(data.tag),
    requireInteraction: Boolean(data.urgent),
    data: { link: data.link || '/app' },
  }));
});

// Tapping the notification opens Pulse at the job (reusing an open Pulse window if there is one)
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const link = (event.notification.data && event.notification.data.link) || '/app';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
    for (const win of windows) {
      if (new URL(win.url).origin === self.location.origin && 'focus' in win) {
        return win.navigate(link).then((w) => (w || win).focus());
      }
    }
    return self.clients.openWindow(link);
  }));
});
