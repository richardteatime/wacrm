/* wacrm service worker — Web Push only.
 *
 * Deliberately has NO fetch handler and never touches the Cache API:
 * every page is authenticated and per-user, so nothing may be served
 * from a service-worker cache. Served with no-cache headers
 * (next.config.ts) so updates roll out on the next visit.
 *
 * Push payloads are generic ({ title, body, url, tag }) — no customer
 * data. Notification taps only open same-origin relative URLs.
 */

var DEFAULT_URL = '/notifications';
var DEFAULT_TITLE = 'wacrm';
var ICON = '/icon-192.png';

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  if (self.clients && self.clients.claim) event.waitUntil(self.clients.claim());
});

/** Accept only "/path" style URLs and resolve them against our origin. */
function safeUrl(raw) {
  if (typeof raw !== 'string' || raw.charAt(0) !== '/') return null;
  // "//host" and "/\host" are protocol-relative to another origin.
  if (raw.charAt(1) === '/' || raw.charAt(1) === '\\') return null;
  try {
    var url = new URL(raw, self.location.origin);
    return url.origin === self.location.origin ? url.href : null;
  } catch {
    return null;
  }
}

function readPayload(event) {
  if (!event.data) return {};
  try {
    var data = event.data.json();
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

self.addEventListener('push', function (event) {
  var data = readPayload(event);
  var title = typeof data.title === 'string' && data.title ? data.title : DEFAULT_TITLE;
  var url = safeUrl(data.url) ? data.url : DEFAULT_URL;
  var options = {
    body: typeof data.body === 'string' ? data.body : '',
    icon: ICON,
    badge: ICON,
    tag: typeof data.tag === 'string' && data.tag ? data.tag : undefined,
    renotify: Boolean(data.tag),
    data: { url: url },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var data = event.notification.data || {};
  var target = safeUrl(data.url) || safeUrl(DEFAULT_URL);
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (windows) {
      // Window clients are always our own origin; reuse the first one.
      var client = windows.length > 0 ? windows[0] : null;
      if (client && typeof client.focus === 'function') {
        var navigated = typeof client.navigate === 'function' ? client.navigate(target) : null;
        return Promise.resolve(navigated)
          .then(function () {
            return client.focus();
          })
          .catch(function () {
            return self.clients.openWindow(target);
          });
      }
      return self.clients.openWindow(target);
    }),
  );
});

// The push service rotated our subscription: re-subscribe with the same
// application server key and re-register it (session cookie is sent
// because the request is same-origin).
self.addEventListener('pushsubscriptionchange', function (event) {
  var old = event.oldSubscription;
  var key = old && old.options ? old.options.applicationServerKey : null;
  if (!key) return;
  event.waitUntil(
    self.registration.pushManager
      .subscribe({ userVisibleOnly: true, applicationServerKey: key })
      .then(function (sub) {
        return fetch('/api/push/subscribe', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sub),
        });
      })
      .catch(function () {}),
  );
});
