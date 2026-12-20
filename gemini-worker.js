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
  'Access-Control-Allow-Headers': 'Content-Type',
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

async function handlePushDm(request, env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT) {
    return jsonResponse({ ok: false, skipped: true, reason: 'FIREBASE_SERVICE_ACCOUNT secret not configured' }, 200);
  }
  const body = await request.json().catch(() => null);
  const toUid = body && typeof body.toUid === 'string' ? body.toUid.trim() : '';
  const senderUid = body && typeof body.senderUid === 'string' ? body.senderUid.trim() : '';
  const senderName = body && typeof body.senderName === 'string' ? body.senderName.trim().slice(0, 80) : 'Friend';
  const text = body && typeof body.text === 'string' ? body.text.trim().slice(0, 180) : 'New message';
  if (!toUid || !senderUid || toUid === senderUid) {
    return jsonResponse({ ok: false, reason: 'Invalid payload' }, 400);
  }

  let sa;
  try {
    sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  } catch (e) {
    return jsonResponse({ ok: false, reason: 'Invalid FIREBASE_SERVICE_ACCOUNT JSON' }, 500);
  }
  if (!sa || !sa.project_id || !sa.client_email || !sa.private_key) {
    return jsonResponse({ ok: false, reason: 'Incomplete service account JSON' }, 500);
  }

  const accessToken = await getGoogleAccessToken(sa);
  const tokens = await fetchUserPushTokens(sa.project_id, accessToken, toUid);
  if (!tokens.length) {
    return jsonResponse({ ok: true, sent: 0, reason: 'No registered push token for recipient' });
  }

  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  let sentCount = 0;

  await Promise.allSettled(tokens.map(async (fcmToken) => {
    const res = await fetch(fcmUrl, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + accessToken,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        message: {
          token: fcmToken,
          data: {
            type: 'dm',
            uid: senderUid,
            name: senderName,
            title: senderName,
            body: text,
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
    if (res.ok) sentCount += 1;
  }));

  return jsonResponse({ ok: true, sent: sentCount });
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
