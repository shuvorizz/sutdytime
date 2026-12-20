// Study Time Counter — App Summary & AI Persona Reference (v105)
const APP_AI_SUMMARY = {
  appName: 'Study Time Counter',
  creator: 'Shuvo (@shuv.rizzz)',
  aiIdentity: 'Study AI — official built-in study tutor and app guide of Study Time Counter',
  navigation: ['Home (Timer, Daily Goal, Streaks, Today Sessions, Calendar)', 'Peoples (Live Studying/Offline, Night Owl 12AM-6AM IST, Fullscreen PFP, DM button)', 'Leaderboard (Top 100 Today & This Week IST)', 'Chats (1-on-1 DMs, 15-day auto-delete, photo sharing, Light/Dark doodle wallpapers, Search + AI shortcut corner button, Push Alerts)', 'Study AI (Gemini tutor, voice/photo doubts, live leaderboard/peoples/weather/web context)'],
  settings: 'Top-right circular gear icon: Appearance (System/Light/Dark Liquid Glass), Daily Goal, Check-in (60/90/120m + 6h rule), Auto-Pause, Keep Screen On, Offline Mode, Sound, Haptics, Google/Email Cloud Sync, JSON Backup, Clear Data'
};

const CACHE_NAME = 'study-time-counter-v105';
const APP_ASSETS = [
  './',
  './index.html',
  './firebase-config.js',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function (cache) {
      // One missing asset must not break the whole install, so cache each file separately
      return Promise.all(APP_ASSETS.map(function (u) {
        return cache.add(u).catch(function () {});
      }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys.filter(function (k) { return k !== CACHE_NAME; })
            .map(function (k) { return caches.delete(k); })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

// Background Push Notification Handler (works even when app & browser are closed!)
self.addEventListener('push', function (event) {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch (e) {
    payload = { data: { title: 'Study Time Counter', body: event.data ? event.data.text() : 'New message' } };
  }
  const d = payload.data || payload.notification || payload || {};
  const title = d.title || d.name || 'New DM • Study Time Counter';
  const body = d.body || 'You received a new message';
  const uid = d.uid || '';
  const name = d.name || title;
  const senderIcon = (d.icon && typeof d.icon === 'string' && d.icon.startsWith('http')) ? d.icon : './icon-192.png';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      // If user already has app open and focused, let in-app banner handle it to avoid duplicates
      for (let i = 0; i < clientList.length; i++) {
        if (clientList[i].visibilityState === 'visible' && clientList[i].focused) {
          return;
        }
      }
      return self.registration.showNotification(title, {
        body: body,
        icon: senderIcon,
        badge: './icon-192.png',
        tag: (uid ? ('dm-' + uid + '-') : 'dm-') + Date.now(),
        renotify: true,
        vibrate: [120, 60, 120],
        data: { uid: uid, name: name }
      });
    })
  );
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = data.uid
    ? ('./index.html?openDm=' + encodeURIComponent(data.uid) + '&openDmName=' + encodeURIComponent(data.name || 'Friend'))
    : './index.html';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (let i = 0; i < clientList.length; i++) {
        const client = clientList[i];
        if ('focus' in client) {
          client.focus();
          if (data.uid) {
            client.postMessage({ type: 'OPEN_DM', uid: data.uid, name: data.name || 'Friend' });
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  if (event.request.mode === 'navigate' || url.pathname.endsWith('/index.html') || url.pathname === '/') {
    event.respondWith(
      fetch(event.request).then(function (response) {
        if (response && response.status === 200 && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(function (cache) {
            cache.put(event.request, clone);
          });
        }
        return response;
      }).catch(function () {
        return caches.match(event.request).then(function (cached) {
          return cached || caches.match('./index.html');
        });
      })
    );
    return;
  }

  event.respondWith(
    caches.match(event.request).then(function (cached) {
      const networkFetch = fetch(event.request).then(function (response) {
        if (response && response.status === 200 && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then(function (cache) {
            cache.put(event.request, clone);
          });
        }
        return response;
      }).catch(function () {
        return cached;
      });
      return cached || networkFetch;
    })
  );
});
