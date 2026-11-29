// ═══════════════════════════════════════════════════════════
//  Going Ball — service worker
// ═══════════════════════════════════════════════════════════

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// ── Push received ──────────────────────────────────────────
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    // Some push services send plain text; fall back to it as the body
    try { data = { body: event.data ? event.data.text() : '' }; } catch {}
  }

  const title = data.title || 'New message';
  const options = {
    body: data.body || '',
    data: { url: data.url || '/' },
    tag: data.tag || 'goingball-msg',
    renotify: true,
    requireInteraction: false,
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

// ── Notification clicked ───────────────────────────────────
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({
      type: 'window',
      includeUncontrolled: true,
    });

    // Focus an existing tab on the same origin if there is one
    for (const client of allClients) {
      if (client.url.startsWith(self.location.origin)) {
        try { await client.focus(); } catch {}
        // If the tab has a postMessage listener, tell it we want the chat
        try { client.postMessage({ type: 'open-chat' }); } catch {}
        return;
      }
    }

    // Otherwise open a new tab
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })());
});

// ── Old subscription expired ───────────────────────────────
// The push service tells us when a subscription is dead.
// Nothing to clean up here in the browser, but this handler
// stops the browser from throwing an unhandled error.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const reg = await self.registration.pushManager.getSubscription();
        if (reg) {
          // Notify the app so it can re-save the new subscription
          const clients = await self.clients.matchAll({ type: 'window' });
          for (const c of clients) {
            try { c.postMessage({ type: 'push-subscription-changed' }); } catch {}
          }
        }
      } catch (e) {
        console.warn('[sw] pushsubscriptionchange failed', e);
      }
    })()
  );
});