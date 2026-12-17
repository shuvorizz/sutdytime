/**
 * Study Time Counter — Free Hourly Web Push Cron (Cloudflare Worker)
 * -----------------------------------------------------------------
 * Sends random Hinglish study notifications every 1 hour via FCM HTTP v1
 * EVEN WHEN CHROME / THE APP IS COMPLETELY CLOSED.
 *
 * Schedule (wrangler.toml or Cloudflare Dashboard → Triggers → Cron):
 *   0 * * * *
 *
 * Required Cloudflare Secrets (Settings → Variables & Secrets):
 *   FIREBASE_PROJECT_ID   = "study-counter-4d8d9"
 *   FIREBASE_CLIENT_EMAIL = "<service-account-email>"
 *   FIREBASE_PRIVATE_KEY  = "<service-account-private-key>"
 */

const DAY_STUDY_NOTIFS = [
  // Normal
  "Padh le bhai, paper hai 🥀",
  "Thoda padh le, future thank you bolega.",
  "Phone kam, kitab zyada.",
  "10 minute aur scroll? Ya 10 minute study?",
  "Attendance nahi, consistency matter karti hai.",
  "Aaj ka target complete kar.",
  "Break khatam, comeback shuru.",
  // Savage / Funny
  "Tera syllabus tujhe miss kar raha hai.",
  "Instagram se marks nahi milenge bhai.",
  "Calculator bhi thak gaya, ab tu padh.",
  "Board wale sympathy marks nahi dete 😭",
  "Maa ko result dikhana hai ya excuses?",
  "Dost padh rahe hain, tu kya kar raha hai?",
  "90% chahiye ya sirf sapne dekhne hain?",
  // Emotional / Reality Check
  "Ek din ki mehnat, ek din ka result nahi hota.",
  "Future wala tu, present wale tujh par depend hai.",
  "Bas aaj haar mat maan.",
  "Marks sab kuch nahi, par effort zaroor matter karta hai.",
  "Kal regret karne se achha aaj padh le."
];

const NIGHT_STUDY_NOTIFS = [
  "12 baj gaye, ab toh padh le bhai 🥀",
  "So mat, syllabus abhi zinda hai.",
  "Raat jawaan hai, chapters adhure hain.",
  "2 AM ho gaye, topper banne ka time hai.",
  "Neend baad mein, boards pehle.",
  "Sab so rahe hain, tu padh le legend.",
  "5 AM hone wala hai, kuch toh padh le 😭"
];

function getISTHour(nowMs) {
  const istMs = (nowMs || Date.now()) + (330 * 60 * 1000);
  return new Date(istMs).getUTCHours();
}

function pickRandomMessage(nowMs) {
  const hour = getISTHour(nowMs);
  const pool = (hour >= 0 && hour < 6) ? NIGHT_STUDY_NOTIFS : DAY_STUDY_NOTIFS;
  return pool[Math.floor(Math.random() * pool.length)];
}

function base64UrlEncode(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : new Uint8Array(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function getGoogleAccessToken(env) {
  const now = Math.floor(Date.now() / 1000);
  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64UrlEncode(JSON.stringify({
    iss: env.FIREBASE_CLIENT_EMAIL,
    scope: 'https://www.googleapis.com/auth/firebase.messaging https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token',
    exp: now + 3600,
    iat: now
  }));
  const pem = env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
    .replace('-----BEGIN PRIVATE KEY-----', '')
    .replace('-----END PRIVATE KEY-----', '')
    .replace(/\s+/g, '');
  const binaryDer = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    'pkcs8', binaryDer.buffer,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false, ['sign']
  );
  const unsigned = `${header}.${claim}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  const jwt = `${unsigned}.${base64UrlEncode(sig)}`;
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`
  });
  const data = await res.json();
  if (!data.access_token) throw new Error('OAuth token failed: ' + JSON.stringify(data));
  return data.access_token;
}

async function runHourlyPush(env) {
  const accessToken = await getGoogleAccessToken(env);
  const projectId = env.FIREBASE_PROJECT_ID;
  const fsUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/pushTokens?pageSize=500`;
  const fsRes = await fetch(fsUrl, {
    headers: { Authorization: `Bearer ${accessToken}` }
  });
  const fsData = await fsRes.json();
  const docs = fsData.documents || [];
  const fcmUrl = `https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`;

  let sent = 0;
  for (const doc of docs) {
    const f = doc.fields || {};
    const enabled = f.enabled ? f.enabled.booleanValue !== false : true;
    const token = f.token && f.token.stringValue ? f.token.stringValue.trim() : '';
    if (!enabled || !token) continue;

    const body = pickRandomMessage(Date.now());
    const resp = await fetch(fcmUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        message: {
          token,
          notification: {
            title: 'Study Time Counter',
            body
          },
          webpush: {
            notification: {
              title: 'Study Time Counter',
              body,
              icon: './icon-192.png',
              badge: './icon-192.png',
              tag: 'study-hourly-reminder',
              renotify: true
            }
          }
        }
      })
    });
    if (resp.ok) sent++;
  }
  return { totalDocs: docs.length, sent };
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runHourlyPush(env));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/test') {
      const result = await runHourlyPush(env);
      return Response.json(result);
    }
    return new Response('Study Time Counter Push Worker Ready');
  }
};
