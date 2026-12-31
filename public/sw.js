// qRougee service worker. It deliberately caches nothing.
//
// Earlier versions saved the home page once and served that copy forever, so
// after a deploy returning visitors got a page pointing at files that no longer
// existed: a blank screen. This version removes those copies and reloads any
// tab that was opened from one.
self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter((k) => k.startsWith('qrougee-'));
    await Promise.all(old.map((k) => caches.delete(k)));
    await self.clients.claim();
    if (!old.length) return;
    const tabs = await self.clients.matchAll({ type: 'window' });
    // Don't wait for these: the reload needs this worker active first, and
    // waiting here crashed Chrome.
    tabs.forEach((t) => { t.navigate(t.url).catch(() => {}); });
  })());
});
