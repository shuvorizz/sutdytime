/**
 * Cloudflare Worker for Study Time Counter (v91):
 * 1) POST /             -> Proxies Gemini Interactions API with env.GEMINI_API_KEY
 * 2) GET  /search?q=    -> 100% FREE, zero-API-key live web search
 * 3) GET  /push-config  -> Returns public FCM VAPID key (env.FCM_VAPID_KEY)
 * 4) POST /push-dm      -> Sends real background Push Notification via FCM HTTP v1 API
 *                          even when the user's app is completely closed (100% Free Spark plan!)
 *
 * Cloudflare Worker Secrets to add (Settings -> Variables and Secrets):
 * - GEMINI_API_KEY            : Your Google AI Studio API key (already set)
 * - FCM_VAPID_KEY             : Firebase Console -> Project Settings -> Cloud Messaging -> Web Push certificates -> Key pair
 * - FIREBASE_SERVICE_ACCOUNT  : Firebase Console -> Project Settings -> Service accounts -> Generate new private key (paste full JSON)
 */

const GEMINI_INTERACTIONS_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

let cachedGoogleToken = null;
let cachedGoogleTokenExp = 0;

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function decodeEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function base64UrlEncode(input) {
  let bytes;
  if (typeof input === 'string') {
    bytes = new TextEncoder().encode(input);
  } else {
    bytes = new Uint8Array(input);
  }
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function pemToArrayBuffer(pem) {
  const clean = String(pem || '')
    .replace(/\\n/g, '\n')
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getGoogleAccessToken(sa) {
  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedGoogleToken && cachedGoogleTokenExp > nowSec + 120) {
    return cachedGoogleToken;
  }
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600,
  }));
  const signingInput = header + '.' + claim;
  const key = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    key,
    new TextEncoder().encode(signingInput)
  );
  const jwt = signingInput + '.' + base64UrlEncode(sig);

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=' + encodeURIComponent(jwt),
  });
  const tokenData = await tokenRes.json().catch(() => null);
  if (!tokenRes.ok || !tokenData || !tokenData.access_token) {
    throw new Error('Failed to get Google OAuth2 token');
  }
  cachedGoogleToken = tokenData.access_token;
  cachedGoogleTokenExp = nowSec + (Number(tokenData.expires_in) || 3500);
  return cachedGoogleToken;
}


async function fetchUserAvatarBytes(projectId, accessToken, uid) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/profiles/${encodeURIComponent(uid)}`;
  const res = await fetch(url, {
    headers: { Authorization: 'Bearer ' + accessToken },
  });
  if (!res.ok) return null;
  const doc = await res.json().catch(() => null);
  const photoData = doc && doc.fields && doc.fields.photoData && doc.fields.photoData.stringValue;
  if (!photoData || typeof photoData !== 'string') return null;
  const m = photoData.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/);
  if (!m) return null;
  const mime = m[1];
  const bin = atob(m[2].replace(/\s+/g, ''));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return { mime, bytes };
}

async function handleAvatarRequest(uid, env) {
  if (!uid || !env.FIREBASE_SERVICE_ACCOUNT) {
    return new Response('Not found', { status: 404, headers: CORS_HEADERS });
  }
  let sa;
  try { sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT); } catch (e) { return new Response('Not found', { status: 404, headers: CORS_HEADERS }); }
  if (!sa || !sa.project_id) return new Response('Not found', { status: 404, headers: CORS_HEADERS });
  const accessToken = await getGoogleAccessToken(sa);
  const img = await fetchUserAvatarBytes(sa.project_id, accessToken, uid);
  if (!img) return new Response('Not found', { status: 404, headers: CORS_HEADERS });
  return new Response(img.bytes, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': img.mime,
      'Cache-Control': 'public, max-age=300',
    },
  });
}

async function fetchUserPushTokens(projectId, accessToken, toUid) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/pushTokens/${encodeURIComponent(toUid)}`;
  const res = await fetch(url, {
    headers: { Authorization: 'Bearer ' + accessToken },
  });
  if (!res.ok) return [];
  const doc = await res.json().catch(() => null);
  const fields = doc && doc.fields;
  if (!fields) return [];

  const tokenSet = new Set();
  if (fields.token && typeof fields.token.stringValue === 'string' && fields.token.stringValue.trim()) {
    tokenSet.add(fields.token.stringValue.trim());
  }
  if (fields.tokens && fields.tokens.arrayValue && Array.isArray(fields.tokens.arrayValue.values)) {
    for (const v of fields.tokens.arrayValue.values) {
      if (v && typeof v.stringValue === 'string' && v.stringValue.trim()) {
        tokenSet.add(v.stringValue.trim());
      }
    }
  }
  return Array.from(tokenSet).slice(0, 6);
}

let cachedJwks = null;
let cachedJwksExp = 0;

async function getFirebaseJwks() {
  const now = Date.now();
  if (cachedJwks && cachedJwksExp > now) return cachedJwks;
  const res = await fetch('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com');
  if (!res.ok) throw new Error('Could not load Firebase public keys');
  const data = await res.json();
  cachedJwks = (data && data.keys) || [];
  cachedJwksExp = now + 3600 * 1000;
  return cachedJwks;
}

function base64UrlToBytes(b64url) {
  const b64 = String(b64url).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// Verifies a Firebase Auth ID token (RS256) and returns its payload, or null if invalid.
async function verifyFirebaseIdToken(idToken, projectId) {
  try {
    const parts = String(idToken || '').split('.');
    if (parts.length !== 3) return null;
    const header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1])));
    if (header.alg !== 'RS256' || !header.kid) return null;
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload.aud !== projectId || payload.iss !== 'https://securetoken.google.com/' + projectId) return null;
    if (!payload.sub || typeof payload.exp !== 'number' || payload.exp < nowSec - 30) return null;
    const jwk = (await getFirebaseJwks()).find((k) => k.kid === header.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, base64UrlToBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
    return ok ? payload : null;
  } catch (e) {
    return null;
  }
}

async function dmThreadExists(projectId, accessToken, uidA, uidB) {
  const threadId = [uidA, uidB].sort().join('_');
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/dmThreads/${encodeURIComponent(threadId)}`;
  const res = await fetch(url, { headers: { Authorization: 'Bearer ' + accessToken } });
  return res.ok;
}

async function handlePushDm(request, env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT) {
    return jsonResponse({ ok: false, skipped: true, reason: 'FIREBASE_SERVICE_ACCOUNT secret not configured in Cloudflare Worker' }, 200);
  }
  const body = await request.json().catch(() => null);
  const toUid = body && typeof body.toUid === 'string' ? body.toUid.trim() : '';
  const senderUid = body && typeof body.senderUid === 'string' ? body.senderUid.trim() : '';
  const isTest = Boolean(body && body.isTest === true);
  const senderName = body && typeof body.senderName === 'string' ? body.senderName.trim().slice(0, 80) : 'Friend';
  const text = body && typeof body.text === 'string' ? body.text.trim().slice(0, 180) : 'New message';
  if (!toUid || !senderUid || (!isTest && toUid === senderUid)) {
    return jsonResponse({ ok: false, reason: 'Invalid payload' }, 400);
  }

  let sa;
  try {
    sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  } catch (e) {
    return jsonResponse({ ok: false, reason: 'Invalid FIREBASE_SERVICE_ACCOUNT JSON in Worker secret' }, 500);
  }
  if (!sa || !sa.project_id || !sa.client_email || !sa.private_key) {
    return jsonResponse({ ok: false, reason: 'Incomplete FIREBASE_SERVICE_ACCOUNT JSON' }, 500);
  }

  // SECURITY: only a signed-in user may trigger a push, and only as themselves
  const authHeader = request.headers.get('Authorization') || '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const claims = await verifyFirebaseIdToken(idToken, sa.project_id);
  if (!claims || claims.sub !== senderUid) {
    return jsonResponse({ ok: false, reason: 'Unauthorized' }, 401);
  }

  const accessToken = await getGoogleAccessToken(sa);
  // ...and only to someone they actually have a DM thread with (prevents spamming strangers)
  if (!isTest && !(await dmThreadExists(sa.project_id, accessToken, senderUid, toUid))) {
    return jsonResponse({ ok: false, reason: 'No DM thread between users' }, 403);
  }
  if (isTest && toUid !== senderUid) {
    return jsonResponse({ ok: false, reason: 'Invalid payload' }, 400);
  }
  const tokens = await fetchUserPushTokens(sa.project_id, accessToken, toUid);
  if (!tokens.length) {
    return jsonResponse({ ok: false, sent: 0, reason: 'Recipient has no push token saved yet (tap Alerts in app)' });
  }

  const workerOrigin = new URL(request.url).origin;
  let senderIconUrl = '';
  try {
    const avatarCheck = await fetchUserAvatarBytes(sa.project_id, accessToken, senderUid);
    if (avatarCheck) {
      senderIconUrl = `${workerOrigin}/avatar?uid=${encodeURIComponent(senderUid)}`;
    }
  } catch (e) {}

  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  let sentCount = 0;
  const errors = [];

  await Promise.allSettled(tokens.map(async (fcmToken) => {
    const notifObj = { title: senderName, body: text };
    const androidNotif = {
      sound: 'default',
      default_sound: true,
      default_vibrate_timings: true,
      notification_priority: 'PRIORITY_HIGH',
    };
    if (senderIconUrl) {
      notifObj.image = senderIconUrl;
      androidNotif.image = senderIconUrl;
    }
    const res = await fetch(fcmUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token: fcmToken,
          notification: notifObj,
          data: {
            type: 'dm',
            uid: senderUid,
            name: senderName,
            title: senderName,
            body: text,
            icon: senderIconUrl,
          },
          android: {
            priority: 'HIGH',
            notification: androidNotif,
          },
          webpush: {
            headers: {
              Urgency: 'high',
              TTL: '86400',
            },
          },
        },
      }),
    });
    if (res.ok) {
      sentCount += 1;
    } else {
      const errTxt = await res.text().catch(() => '');
      errors.push({ status: res.status, detail: errTxt.slice(0, 220) });
    }
  }));

  return jsonResponse({ ok: sentCount > 0, sent: sentCount, totalTokens: tokens.length, errors });
}

async function searchDuckDuckGo(query) {
  const url = 'https://html.duckduckgo.com/html/?q=' + encodeURIComponent(query);
  const res = await fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      'Accept-Language': 'en-IN,en;q=0.9',
    },
  });
  if (!res.ok) return [];
  const html = await res.text();
  const items = [];
  const linkRe = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snipRe = /<(?:a|div)[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/gi;

  const links = [];
  let m;
  while ((m = linkRe.exec(html)) !== null && links.length < 6) {
    let href = m[1] || '';
    const uddg = href.match(/[?&]uddg=([^&]+)/);
    if (uddg) {
      try { href = decodeURIComponent(uddg[1]); } catch (e) {}
    }
    links.push({ url: href, title: decodeEntities(m[2]) });
  }
  const snips = [];
  while ((m = snipRe.exec(html)) !== null && snips.length < 6) {
    snips.push(decodeEntities(m[1]));
  }
  for (let i = 0; i < links.length; i++) {
    if (!links[i].title) continue;
    let host = '';
    try { host = new URL(links[i].url).hostname.replace(/^www\./, ''); } catch (e) {}
    items.push({
      title: links[i].title,
      snippet: snips[i] || '',
      url: links[i].url,
      source: host || 'Web',
      date: '',
    });
  }
  return items;
}

async function searchGoogleNewsIN(query) {
  const url = 'https://news.google.com/rss/search?q=' + encodeURIComponent(query) + '&hl=en-IN&gl=IN&ceid=IN:en';
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; StudyTimeCounter/1.0)' },
  });
  if (!res.ok) return [];
  const xml = await res.text();
  const items = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(xml)) !== null && items.length < 5) {
    const block = m[1];
    const title = decodeEntities((block.match(/<title>([\s\S]*?)<\/title>/i) || [])[1] || '');
    const link = decodeEntities((block.match(/<link>([\s\S]*?)<\/link>/i) || [])[1] || '');
    const pubDate = decodeEntities((block.match(/<pubDate>([\s\S]*?)<\/pubDate>/i) || [])[1] || '');
    const source = decodeEntities((block.match(/<source[^>]*>([\s\S]*?)<\/source>/i) || [])[1] || 'Google News');
    if (title) {
      items.push({
        title,
        snippet: '',
        url: link,
        source,
        date: pubDate ? pubDate.replace(/\s+GMT$/i, '') : '',
      });
    }
  }
  return items;
}

async function searchWikipedia(query) {
  const url = 'https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=' + encodeURIComponent(query) + '&format=json&utf8=1&srlimit=4';
  const res = await fetch(url, {
    headers: { 'User-Agent': 'StudyTimeCounter/1.0' },
  });
  if (!res.ok) return [];
  const data = await res.json().catch(() => null);
  const arr = (data && data.query && Array.isArray(data.query.search)) ? data.query.search : [];
  return arr.map((r) => ({
    title: decodeEntities(r.title),
    snippet: decodeEntities(r.snippet),
    url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(String(r.title || '').replace(/ /g, '_')),
    source: 'Wikipedia',
    date: '',
  }));
}

async function handleFreeWebSearch(query) {
  const q = String(query || '').trim().slice(0, 220);
  if (!q) return jsonResponse({ query: '', results: [] });

  const [ddgRes, newsRes] = await Promise.allSettled([
    searchDuckDuckGo(q),
    searchGoogleNewsIN(q),
  ]);

  let results = [];
  if (ddgRes.status === 'fulfilled' && ddgRes.value.length) {
    results = results.concat(ddgRes.value.slice(0, 5));
  }
  if (newsRes.status === 'fulfilled' && newsRes.value.length) {
    results = results.concat(newsRes.value.slice(0, 4));
  }
  if (!results.length) {
    try {
      results = await searchWikipedia(q);
    } catch (e) {}
  }

  return jsonResponse({ query: q, results: results.slice(0, 8) });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const reqUrl = new URL(request.url);

    // Serve sender's profile photo over HTTPS for WhatsApp-style notification icon
    if (reqUrl.pathname === '/avatar' && request.method === 'GET') {
      try {
        const uid = (reqUrl.searchParams.get('uid') || '').trim();
        return await handleAvatarRequest(uid, env);
      } catch (err) {
        return new Response('Not found', { status: 404, headers: CORS_HEADERS });
      }
    }

    // Public FCM VAPID key config for background push registration
    if (reqUrl.pathname === '/push-config') {
      const vapidKey = (env.FCM_VAPID_KEY || '').trim();
      return jsonResponse({
        enabled: Boolean(vapidKey && env.FIREBASE_SERVICE_ACCOUNT),
        vapidKey,
      });
    }

    // Trigger background push notification for a DM
    if (reqUrl.pathname === '/push-dm' && request.method === 'POST') {
      try {
        return await handlePushDm(request, env);
      } catch (err) {
        return jsonResponse({ ok: false, error: (err && err.message) || 'Push failed' }, 502);
      }
    }

    // Free, zero-API-key live web search endpoint
    if (reqUrl.pathname === '/search') {
      try {
        let q = reqUrl.searchParams.get('q') || '';
        if (!q && request.method === 'POST') {
          const body = await request.json().catch(() => null);
          q = (body && body.q) ? String(body.q) : '';
        }
        return await handleFreeWebSearch(q);
      } catch (err) {
        return jsonResponse({ query: '', results: [], error: (err && err.message) || 'Search error' }, 502);
      }
    }

    if (request.method !== 'POST') {
      return jsonResponse({ error: { message: 'Method not allowed. Use POST.' } }, 405);
    }

    if (!env.GEMINI_API_KEY) {
      return jsonResponse({ error: { message: 'GEMINI_API_KEY secret is not configured on this Worker.' } }, 500);
    }

    try {
      const payload = await request.text();
      const upstream = await fetch(GEMINI_INTERACTIONS_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': env.GEMINI_API_KEY,
        },
        body: payload,
      });

      const body = await upstream.text();
      return new Response(body, {
        status: upstream.status,
        headers: {
          ...CORS_HEADERS,
          'Content-Type': upstream.headers.get('Content-Type') || 'application/json',
        },
      });
    } catch (err) {
      return jsonResponse({ error: { message: (err && err.message) || 'Upstream request failed.' } }, 502);
    }
  },
};
