'use strict';
/**
 * Study Time Counter — SERVER-SIDE anti-cheat logic (pure functions, no Firebase imports).
 * This logic runs inside a Cloud Function, so users cannot bypass it with DevTools.
 */
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// Canonical leaderboard timezone: Asia/Kolkata (IST, UTC+5:30) so all devices agree on day/week rollovers.
const CANONICAL_TZ_OFFSET_MS = 5.5 * HOUR;

const LIMITS = Object.freeze({
  DAILY_CAP_MS: 10 * HOUR,        // at most 10 hours count per day
  MAX_SESSION_MS: 6 * HOUR,       // a single session record can be at most 6 hours
  MAX_FUTURE_MS: 2 * 60 * 1000,   // reject an endMs more than 2 minutes ahead of the server clock
  LOOKBACK_MS: 15 * DAY,          // only sessions from the last 15 days are considered
  MAX_DOCS: 1000
});

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function dateKeyToUtcMs(key) { return Date.parse(key + 'T00:00:00Z'); }
function utcMsToDateKey(ms) { return new Date(ms).toISOString().slice(0, 10); }
function msToCanonicalDateKey(ms) {
  return new Date(ms + CANONICAL_TZ_OFFSET_MS).toISOString().slice(0, 10);
}
function nextCanonicalMidnightMs(ms) {
  const shifted = ms + CANONICAL_TZ_OFFSET_MS;
  const nextShiftedDay = (Math.floor(shifted / DAY) + 1) * DAY;
  return nextShiftedDay - CANONICAL_TZ_OFFSET_MS;
}
function mondayKey(key) {
  const ms = dateKeyToUtcMs(key);
  const back = (new Date(ms).getUTCDay() + 6) % 7; // Monday = 0
  return utcMsToDateKey(ms - back * DAY);
}

function isValidSession(s, nowMs) {
  if (!s || typeof s !== 'object') return false;
  const startMs = s.startMs, endMs = s.endMs, durationMs = s.durationMs;
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !Number.isFinite(durationMs)) return false;
  if (typeof s.dateKey !== 'string' || !DATE_KEY_RE.test(s.dateKey)) return false;
  if (!Number.isFinite(dateKeyToUtcMs(s.dateKey))) return false;
  if (startMs <= 0 || endMs <= startMs) return false;
  if (durationMs !== endMs - startMs) return false;
  if (durationMs < 1000 || durationMs > LIMITS.MAX_SESSION_MS) return false;
  if (endMs > nowMs + LIMITS.MAX_FUTURE_MS) return false;
  // dateKey is a local date (time zones UTC-12..UTC+14), so it can differ from the UTC date by at most 1 day
  const startDayUtc = Math.floor(startMs / DAY) * DAY;
  if (Math.abs(dateKeyToUtcMs(s.dateKey) - startDayUtc) > DAY) return false;
  return true;
}

/**
 * sessions: array of Firestore session document data.
 * Returns authoritative totals using canonical IST (UTC+5:30) day/week boundaries.
 * The client's `integrityStatus` and local `dateKey` rollover skew are never trusted for leaderboard buckets.
 */
function evaluateSessions(sessions, nowMs) {
  const valid = [];
  let rejected = 0;
  (sessions || []).forEach(function (s) {
    if (s && s.deleted === true) return;
    if (isValidSession(s, nowMs)) valid.push(s); else rejected++;
  });

  // Overlap = double counting. Sort by absolute time and remove the overlapping portion,
  // then split each non-overlapping interval across canonical IST midnight boundaries.
  valid.sort(function (a, b) { return a.startMs - b.startMs || a.endMs - b.endMs; });
  const perDay = Object.create(null);
  let cursor = -Infinity;
  let overlapped = 0;
  valid.forEach(function (s) {
    const effStart = Math.max(s.startMs, cursor);
    cursor = Math.max(cursor, s.endMs);
    const eff = s.endMs - effStart;
    if (eff < s.durationMs) overlapped++;
    if (eff <= 0) return;

    let segCursor = effStart;
    let guard = 0;
    while (segCursor < s.endMs && guard < 16) {
      guard++;
      const nextMid = nextCanonicalMidnightMs(segCursor);
      const segEnd = Math.min(s.endMs, nextMid);
      const segDur = segEnd - segCursor;
      if (segDur > 0) {
        const key = msToCanonicalDateKey(segCursor);
        perDay[key] = (perDay[key] || 0) + segDur;
      }
      if (segEnd <= segCursor) break;
      segCursor = segEnd;
    }
  });

  // Daily 10-hour cap
  const days = Object.create(null);
  const capHitDays = [];
  Object.keys(perDay).forEach(function (k) {
    days[k] = Math.min(perDay[k], LIMITS.DAILY_CAP_MS);
    if (perDay[k] > LIMITS.DAILY_CAP_MS) capHitDays.push(k);
  });

  // Always anchor todayKey and weekKey to current server time (never last active session date)
  const todayKey = msToCanonicalDateKey(nowMs);
  const weekKey = mondayKey(todayKey);
  let weekMs = 0;
  Object.keys(days).forEach(function (k) {
    if (mondayKey(k) === weekKey) weekMs += days[k];
  });

  return {
    todayKey: todayKey,
    todayMs: Math.round(days[todayKey] || 0),
    weekKey: weekKey,
    weekMs: Math.round(weekMs),
    rejected: rejected,
    overlapped: overlapped,
    capHitDays: capHitDays
  };
}

module.exports = {
  CANONICAL_TZ_OFFSET_MS,
  LIMITS,
  evaluateSessions,
  isValidSession,
  mondayKey,
  msToCanonicalDateKey,
  utcMsToDateKey
};
