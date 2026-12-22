import { precacheAndRoute, cleanupOutdatedCaches } from 'workbox-precaching';
import { registerRoute, NavigationRoute } from 'workbox-routing';
import { NetworkOnly, CacheFirst, StaleWhileRevalidate } from 'workbox-strategies';
import { ExpirationPlugin } from 'workbox-expiration';
import { createHandlerBoundToURL } from 'workbox-precaching';

// injectManifest (not generateSW) so the Supabase-exclusion rule below is
// explicit, reviewable code rather than a declarative config array that
// could accidentally grow a catch-all rule later. Registered FIRST — Workbox
// matches routes in registration order — so nothing below can shadow it.
precacheAndRoute(self.__WB_MANIFEST);

// Drops the previous deploy's now-unreferenced precache entries once this
// worker activates — unrelated to the skip-waiting decision below (that's
// about WHEN a new worker takes over; this is just not leaving the old
// worker's cached JS/CSS sitting in storage forever afterward).
cleanupOutdatedCaches();

// NON-NEGOTIABLE: every Supabase request (REST/Auth/Storage/Functions/
// Realtime) bypasses the service worker entirely. All real offline data
// persistence happens in IndexedDB via application code (see
// src/lib/offlineDb.js) — this SW's only job is making the app shell itself
// loadable offline. Caching or intercepting a Supabase response here could
// silently serve a stale match result as if it were live.
registerRoute(({ url }) => url.hostname.endsWith('.supabase.co'), new NetworkOnly());

// Page loads (navigations) go to the network first and only fall back to
// the precached app shell when offline or the network is too slow. Serving
// the precached index.html first was the cause of "the landing page
// sometimes doesn't load": after a deploy, a returning visitor got the
// previous build's index.html from this cache, which then asked Vercel for
// that build's lazy chunks (LandingPage-*.js isn't precached, see
// vite.config.js) — files the new deploy no longer has, so a 404 and the
// "Something went wrong" screen, again on every reload until all tabs were
// closed. The network copy always matches the chunks that exist.
// Pages are not cached separately: the fallback is always this worker's own
// precached shell, whose chunks are guaranteed to match. It still boots
// deep routes like /events/:id/matchlist offline, with vercel.json's
// catch-all exceptions (sitemap, robots.txt, /api).
const shellFallback = createHandlerBoundToURL('/index.html');
const navigationFromNetwork = new NetworkOnly({ networkTimeoutSeconds: 4 });
registerRoute(
  new NavigationRoute(
    async (options) => {
      try {
        const response = await navigationFromNetwork.handle(options);
        if (response?.ok) return response;
      } catch {
        // Offline or timed out with nothing cached yet: use the app shell.
      }
      return shellFallback(options);
    },
    { denylist: [/^\/sitemap\.xml$/, /^\/robots\.txt$/, /^\/api\//] }
  )
);

registerRoute(
  ({ url }) => url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com',
  new StaleWhileRevalidate({ cacheName: 'google-fonts' })
);

registerRoute(
  ({ url }) => url.pathname.startsWith('/images/'),
  new CacheFirst({
    cacheName: 'app-images',
    // These were unbounded — a phone that visited a lot of different
    // events over time would keep every cover photo/sponsor logo it ever
    // saw. 60 entries / 30 days is plenty for "load instantly on repeat
    // visits" without growing forever on a low-end phone's limited storage.
    plugins: [new ExpirationPlugin({ maxEntries: 60, maxAgeSeconds: 30 * 24 * 60 * 60 })],
  })
);

// Update flow: a new worker takes over as soon as it has installed. While
// it used to wait for every tab to close, a visitor stuck on an old build
// (see the navigation route above) stayed stuck: reloading never activated
// the waiting worker, so the old one kept serving the broken page. Taking
// over does NOT reload open tabs (main.jsx's registerSW only reloads after
// its own prompt), so nobody loses a half-filled form. An open tab that
// later lazy-loads a route from its old build gets a 404 for that chunk,
// and App.jsx's AppErrorBoundary reloads it onto the new build.
// SKIP_WAITING is still honoured for the sidebar's "Update now" and the
// update toast (appVersion.js, main.jsx), in case a worker is ever waiting.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});
self.addEventListener('activate', () => self.clients.claim());

// ---- umpire phone alerts ----------------------------------------------------
// The server sends them (umpire_alerts + the umpire-push edge function, see
// supabase/add_umpire_alerts.sql): "NEW MATCH FOUND!", reminders until the
// umpire answers, "You're up next" and test alerts. Each payload is
// { kind, title, body, url, tag, alertId, ackCode?, matchId?, reminder }.
// What a phone actually does with vibration, sound and "stay on screen" is
// up to its operating system; iPhones ignore most of these options.
const UMPIRE_PUSH_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/umpire-push`;

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: 'DinkManager', body: event.data?.text() };
  }
  const match = data.kind === 'match';
  event.waitUntil(
    self.registration.showNotification(data.title || 'NEW MATCH FOUND!', {
      body: data.body || 'Tap to open your next match.',
      // Same tag for a match's reminders: the new one replaces the old one
      // and buzzes again (renotify) instead of piling up.
      tag: data.tag,
      renotify: Boolean(data.tag),
      requireInteraction: match,
      icon: '/icons/umpire-alert-192.png',
      badge: '/icons/badge-96.png',
      vibrate: match ? [300, 100, 300, 100, 300] : [200, 100, 200],
      timestamp: Date.now(),
      // Android and computers show these as buttons; iPhones don't.
      actions: match && data.ackCode
        ? [
            { action: 'ack', title: 'Acknowledge' },
            { action: 'open', title: 'Open scoring' },
          ]
        : [],
      data: { url: data.url || '/', kind: data.kind, alertId: data.alertId, ackCode: data.ackCode },
    })
  );
});

// Acknowledge straight from the notification: no app to open, no login (the
// alert's own one-off code proves it came from this notification).
async function acknowledgeFromNotification(data) {
  try {
    const res = await fetch(UMPIRE_PUSH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ack: { alertId: data.alertId, code: data.ackCode } }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function openUmpirePage(url) {
  const target = new URL(url || '/', self.location.origin).href;
  const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const open = list.find((c) => c.url === target) || list.find((c) => new URL(c.url).pathname.startsWith('/u/'));
  if (open) {
    const focused = await open.focus();
    return focused && focused.url !== target ? focused.navigate(target) : focused;
  }
  return self.clients.openWindow(target);
}

self.addEventListener('notificationclick', (event) => {
  const data = event.notification.data || {};
  event.notification.close();
  if (event.action === 'ack' && data.alertId && data.ackCode) {
    // Couldn't reach the server: open the page instead, which acknowledges it.
    event.waitUntil(acknowledgeFromNotification(data).then((ok) => (ok ? undefined : openUmpirePage(data.url))));
    return;
  }
  event.waitUntil(openUmpirePage(data.url));
});

// The browser renewed this phone's push subscription (or dropped it): sign
// the new one up in place of the old one, so alerts keep arriving without
// the umpire opening the page again.
self.addEventListener('pushsubscriptionchange', (event) => {
  const old = event.oldSubscription;
  event.waitUntil(
    (async () => {
      try {
        const key = old?.options?.applicationServerKey;
        const next = event.newSubscription || (key ? await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }) : null);
        if (!old?.endpoint || !next) return;
        await fetch(UMPIRE_PUSH_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rotate: { oldEndpoint: old.endpoint, subscription: next.toJSON() } }),
        });
      } catch {
        // The phone re-saves its subscription the next time the page opens.
      }
    })()
  );
});
