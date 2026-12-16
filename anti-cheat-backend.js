'use strict';
/**
 * Study Time Counter — SERVER-SIDE anti-cheat logic (pure functions, no Firebase imports).
 * This logic runs inside a Cloud Function, so users cannot bypass it with DevTools.
 */
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const IST_OFFSET_MS = 330 * 60 * 1000; // Asia/Kolkata (UTC+05:30)

const LIMITS = Object.freeze({
  DAILY_CAP_MS: 10 * HOUR,        // at most 10 hours count per day (dateKey)
  MAX_SESSION_MS: 6 * HOUR,       // a single session record can be at most 6 hours
  MAX_FUTURE_MS: 2 * 60 * 1000,   // reject an endMs more than 2 minutes ahead of the server clock
  LOOKBACK_MS: 15 * DAY,          // only sessions from the last 15 days are considered
  MAX_DOCS: 1000
});

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

function dateKeyToUtcMs(key) { return Date.parse(key + 'T00:00:00Z'); }
function utcMsToDateKey(ms) { return new Date(ms).toISOString().slice(0, 10); }
function istMsToDateKey(ms) { return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10); }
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
 * Returns authoritative IST daily/weekly totals. The client's `integrityStatus` is ignored.
 */
function evaluateSessions(sessions, nowMs) {
  const valid = [];
  let rejected = 0;
  (sessions || []).forEach(function (s) {
    if (s && s.deleted === true) return;
    if (isValidSession(s, nowMs)) valid.push(s); else rejected++;
  });

  // Overlap = double counting. Sort by absolute time, remove overlap, and bucket strictly by IST day boundaries.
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

    let istCursor = effStart + IST_OFFSET_MS;
    const istEnd = s.endMs + IST_OFFSET_MS;
    while (istCursor < istEnd) {
      const nextIstMid = (Math.floor(istCursor / DAY) + 1) * DAY;
      const segEnd = Math.min(istEnd, nextIstMid);
      const dk = utcMsToDateKey(istCursor);
      perDay[dk] = (perDay[dk] || 0) + (segEnd - istCursor);
      istCursor = segEnd;
    }
  });

  // Daily 10-hour cap
  const days = Object.create(null);
  const capHitDays = [];
  Object.keys(perDay).forEach(function (k) {
    days[k] = Math.min(perDay[k], LIMITS.DAILY_CAP_MS);
    if (perDay[k] > LIMITS.DAILY_CAP_MS) capHitDays.push(k);
  });

  // Always anchor todayKey & weekKey to actual current IST date
  const todayKey = istMsToDateKey(nowMs);
  const weekKey = mondayKey(todayKey);
  let weekMs = 0;
  Object.keys(days).forEach(function (k) {
    if (mondayKey(k) === weekKey) weekMs += days[k];
  });

  return {
    todayKey: todayKey,
    todayMs: days[todayKey] || 0,
    weekKey: weekKey,
    weekMs: weekMs,
    rejected: rejected,
    overlapped: overlapped,
    capHitDays: capHitDays
  };
}

module.exports = { LIMITS, evaluateSessions, isValidSession, mondayKey, utcMsToDateKey, istMsToDateKey };
