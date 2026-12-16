'use strict';
const admin = require('firebase-admin');
const { onDocumentWritten } = require('firebase-functions/v2/firestore');
const { onCall, HttpsError } = require('firebase-functions/v2/https');
const logger = require('firebase-functions/logger');
const { LIMITS, evaluateSessions, utcMsToDateKey } = require('./anti-cheat-backend');

admin.initializeApp();
const db = admin.firestore();

// IMPORTANT: use the same region as your Firestore database location
// (Firebase Console -> Firestore Database -> Data tab). FUNCTIONS_REGION in index.html must match too.
const REGION = 'us-central1';
const CALL_COOLDOWN_MS = 3 * 1000;

async function resolveName(uid) {
  try {
    const u = await admin.auth().getUser(uid);
    const raw = (u.displayName || '').trim() || (u.email ? u.email.split('@')[0] : '');
    return (raw || 'Scholar').slice(0, 60);
  } catch (e) {
    return 'Scholar';
  }
}

async function logServerFlags(uid, result, nowMs) {
  const day = utcMsToDateKey(nowMs);
  const flags = [];
  if (result.rejected > 0) flags.push({ code: 'SERVER_REJECTED_SESSIONS', reason: result.rejected + ' session(s) failed server validation and were not counted.' });
  if (result.overlapped > 0) flags.push({ code: 'SERVER_OVERLAP_REMOVED', reason: 'Overlapping session time was removed (' + result.overlapped + ' session(s)).' });
  if (result.capHitDays.length > 0) flags.push({ code: 'SERVER_DAILY_CAP_APPLIED', reason: '10h/day cap applied on: ' + result.capHitDays.join(', ') });
  if (!flags.length) return;
  const batch = db.batch();
  flags.forEach(function (f) {
    const ref = db.doc('users/' + uid + '/integrityLogs/srv_' + day + '_' + f.code);
    batch.set(ref, {
      id: ref.id, timestamp: nowMs, status: 'SUSPICIOUS', code: f.code,
      reason: f.reason.slice(0, 240), deviceId: 'server', tabId: 'server'
    }, { merge: true });
  });
  await batch.commit();
}

async function recompute(uid, opts) {
  const startedAt = Date.now();
  const snap = await db.collection('users/' + uid + '/sessions')
    .where('endMs', '>=', startedAt - LIMITS.LOOKBACK_MS)
    .orderBy('endMs')
    .limit(LIMITS.MAX_DOCS)
    .get();
  const result = evaluateSessions(snap.docs.map(function (d) { return d.data(); }), startedAt);

  const ref = db.doc('leaderboard/' + uid);
  const existing = await ref.get();
  const existingName = existing.exists ? (existing.data().name || '') : '';
  let name = existingName;
  if ((opts && opts.refreshName) || !name || name === 'Scholar') {
    name = await resolveName(uid);
  }

  await db.runTransaction(async function (t) {
    const cur = await t.get(ref);
    const curData = cur.exists ? cur.data() : {};
    // Do not let an older (late-finishing) run overwrite a newer result
    if (Number(curData.computedAtMs) > startedAt) return;
    t.set(ref, {
      uid: uid,
      name: name || curData.name || 'Scholar',
      todayKey: result.todayKey,
      todayMs: result.todayMs,
      weekKey: result.weekKey,
      weekMs: result.weekMs,
      rejected: result.rejected,
      computedAtMs: startedAt,
      lastCallAt: (opts && opts.fromCall) ? startedAt : (curData.lastCallAt || 0),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
  });

  try { await logServerFlags(uid, result, startedAt); } catch (e) { logger.warn('flag log failed', e); }
  return result;
}

// On every session write/delete, the server recalculates the leaderboard by itself.
exports.onSessionWritten = onDocumentWritten(
  { document: 'users/{uid}/sessions/{sessionId}', region: REGION },
  async function (event) {
    await recompute(event.params.uid, { refreshName: false, fromCall: false });
  }
);

// The client can only ask for a refresh (e.g. after sign-up or a name change). Scores never come from the client.
exports.refreshLeaderboard = onCall({ region: REGION }, async function (request) {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Login required.');
  const uid = request.auth.uid;
  const ref = db.doc('leaderboard/' + uid);
  const cur = await ref.get();
  const last = cur.exists ? Number(cur.data().lastCallAt) || 0 : 0;
  if (Date.now() - last < CALL_COOLDOWN_MS) {
    return { ok: true, throttled: true };
  }
  const result = await recompute(uid, { refreshName: true, fromCall: true });
  return {
    ok: true,
    todayKey: result.todayKey,
    todayMs: result.todayMs,
    weekKey: result.weekKey,
    weekMs: result.weekMs
  };
});
