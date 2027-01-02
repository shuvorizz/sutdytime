// Study Time Counter — Complete App Summary & AI Guide Reference (v111)
const APP_AI_SUMMARY = {
  appName: 'Study Time Counter',
  creator: 'shuv (Instagram @fizz.shuv) — Created 15 December 2026',
  aiIdentity: 'Study AI — official built-in study tutor and app guide of Study Time Counter',
  design: 'iOS 26 Liquid Glass UI with automatic System / Light / Dark theme switching and custom Study Time Counter Light & Dark chat wallpapers',
  navigation: [
    'Home: Focus Timer (Start/Pause/Resume/Stop/Discard), Check-in (60/90/120m + 6h rule), Idle Detection, Daily Goal & Fire Streak, Living Focus Tree (6 stages, Watch your tree grow with todays goal, live Delhi Open-Meteo weather pill between IST clock & Music button, East-to-West Sun arc with daytime fog sun rays, East-to-West real-phase transparent-mask Moon moving behind real tree leaves, Milky Way + ~210 twinkling stars + constellations + shooting stars, misty night forest horizon, 6PM-6AM IST snowfall), Focus Music toggle (default OFF, permanently saved, random-repeat 1.mp3–10.mp3 from repo root), Today Sessions, max 4 manual adds/day, glowing AI corner shortcut',
    'Peoples: Liquid Glass Ghost Mode toggle beside Peoples heading (left of AI button) — hides ONLY Studying & Online live status in Peoples (6h/day IST limit, then 24h cooldown lock; user stays visible as Offline & stays on Leaderboard), live Studying/Offline status, Night Owl badge (12 AM–6 AM IST), Fullscreen PFP lightbox, DM button, Alerts, Refresh, glowing AI corner shortcut',
    'Leaderboard: Top 100 Today & This Week (Asia/Kolkata IST), Blue Rank #4 & Light Blue Rank #5 Liquid Glass row highlights, hides Ghost Mode users, Refresh, glowing AI corner shortcut',
    'Chats (1-on-1 DMs): Auto-pauses study timer & music while chatting and auto-resumes on exit, floating Liquid Glass header & bubbles, text/photo messages, tap photo to zoom & download, Copy/Delete for Everyone, 7-day auto-delete, Light/Dark doodle wallpapers, Search + All/Unread/Studying filters, Alerts, glowing AI corner shortcut',
    'Study AI: Built-in Gemini tutor & app guide (knows all features: rain splashes on all glass pills, East-West sun & moon behind leaves, Milky Way, Chats auto-pause, Ghost Mode linked to Start/Stop, unlimited Settings Privacy Hide from Leaderboard, Focus Music default OFF root 1-10.mp3, Made with 💓 by shuv -> @fizz.shuv)'
  ],
  settings: 'Top-right circular gear icon (icon-only): Appearance (System/Light/Dark), Daily Goal, Check-in interval, Auto-Pause, Keep Screen On, Offline Mode, Sound, Haptics, Google/Email Cloud Sync, JSON Backup, Clear All Data, Privacy card at bottom: Hide from Leaderboard toggle (unlimited time, hides from public Top 100 Leaderboard)'
};

const CACHE_NAME = 'study-time-counter-v192';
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
  if (event.request.url.includes('/song/') || /\.mp3(\?|$)/i.test(event.request.url)) return;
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
