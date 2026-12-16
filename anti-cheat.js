/**
 * Study Time Counter — Standalone Anti-Cheat & Study Integrity System (Client Module)
 * ===================================================================================
 * Independent, zero-dependency module exposed at `window.StudyAntiCheat`.
 *
 * IMPORTANT SECURITY BOUNDARY:
 * Client-side checks improve detection, UX integrity, and multi-tab/device coordination,
 * but browser-side JavaScript can NEVER be impossible to bypass completely.
 * Authoritative security MUST be enforced on the backend (`firestore.rules` +
 * `functions/index.js` + `functions/anti-cheat-backend.js` (Cloud Functions: 10h/day cap, overlap removal, server-computed leaderboard)).
 */
(function (global) {
  'use strict';

  const INTEGRITY = Object.freeze({
    VERIFIED: 'VERIFIED',
    SUSPICIOUS: 'SUSPICIOUS',
    INVALID: 'INVALID'
  });

  const CONSTANTS = Object.freeze({
    MAX_SESSION_DURATION_MS: 6 * 60 * 60 * 1000,      // 6 hours hard cap
    FUTURE_CLOCK_TOLERANCE_MS: 120 * 1000,            // 2 min clock skew tolerance
    BACKWARD_CLOCK_TOLERANCE_MS: 15 * 1000,           // 15 sec NTP jitter tolerance
    VISIBLE_CLOCK_DRIFT_SUSPICIOUS_MS: 120 * 1000,    // >2m wall jump while visibly awake
    VISIBLE_CLOCK_DRIFT_INVALID_MS: 600 * 1000,       // >10m wall jump while visibly awake
    MAX_CHECKPOINTS_PER_MINUTE: 5,                    // Burst rate limit
    MAX_INVALID_ATTEMPTS_WINDOW: 5,                   // Repeated invalid sync threshold
    TAB_LEASE_TTL_MS: 12 * 1000,                      // Multi-tab lease TTL
    TAB_HEARTBEAT_MS: 4 * 1000,                       // Multi-tab heartbeat interval
    DEVICE_CONFLICT_WINDOW_MS: 90 * 1000,             // Simultaneous conflicting device window
    IDEMPOTENCY_MAX_ENTRIES: 400,
    AUDIT_MAX_ENTRIES: 200,
    CHANNEL_NAME: 'stc_anticheat_sync_v1',
    LOCK_PREFIX: 'stc_active_session_lock_'
  });

  const runtime = {
    initialized: false,
    tabId: 'tab_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10),
    deviceId: null,
    uid: null,
    isLeaderTab: true,
    channel: null,
    heartbeatTimer: null,
    webLockRelease: null,
    wallAnchorMs: Date.now(),
    monoAnchorMs: getMonotonicNow(),
    wasHidden: false,
    checkpointTimestamps: [],
    invalidAttemptTimestamps: [],
    currentSessionStatus: INTEGRITY.VERIFIED,
    currentSessionReasons: [],
    hooks: {
      getUid: function () { return runtime.uid; },
      getExpiredMap: function () { return {}; },
      getSessions: function () { return []; },
      getTimer: function () { return null; },
      getDb: function () { return null; },
      onRemoteSessionSync: null,
      onSessionRevoked: null,
      onIntegrityFlag: null
    }
  };

  /* -------------------------------------------------------------------------
     1. UTILITIES, STORAGE & DETERMINISTIC INTEGRITY SIGNING
     ------------------------------------------------------------------------- */
  function getMonotonicNow() {
    try {
      if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
        return performance.now();
      }
    } catch (e) {}
    return Date.now();
  }

  function generateSecureId(prefix) {
    try {
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return (prefix || 'ac') + '_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      }
      if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(12);
        crypto.getRandomValues(bytes);
        return (prefix || 'ac') + '_' + Array.from(bytes, function (b) {
          return b.toString(16).padStart(2, '0');
        }).join('');
      }
    } catch (e) {}
    return (prefix || 'ac') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  }

  function fnv1aHash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  function computeSessionFingerprint(payload) {
    const canonical = [
      String(payload.uid || 'guest'),
      String(payload.deviceId || runtime.deviceId || 'unknown'),
      String(payload.sessionId || ''),
      String(Math.round(Number(payload.originalStartMs) || 0)),
      String(Math.round(Number(payload.absoluteExpirationMs) || 0))
    ].join('|');
    return 'sig_' + fnv1aHash(canonical) + '_' + fnv1aHash(canonical.split('').reverse().join(''));
  }

  function getNsPrefix(uid) {
    const activeUid = uid !== undefined ? uid : runtime.hooks.getUid();
    return activeUid ? ('stc_u_' + activeUid + '_') : 'stc_guest_';
  }

  function readJSON(key, fallback) {
    try {
      const raw = global.localStorage && global.localStorage.getItem(key);
      if (!raw) return fallback;
      const parsed = JSON.parse(raw);
      return parsed !== null && typeof parsed === 'object' ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      if (global.localStorage) {
        global.localStorage.setItem(key, JSON.stringify(value));
        return true;
      }
    } catch (e) {}
    return false;
  }

  function getOrCreateDeviceId() {
    if (runtime.deviceId) return runtime.deviceId;
    try {
      const existing = global.localStorage && global.localStorage.getItem('stc_device_id_v1');
      if (existing && existing.length >= 10) {
        runtime.deviceId = existing;
        return existing;
      }
      const fresh = generateSecureId('dev');
      if (global.localStorage) global.localStorage.setItem('stc_device_id_v1', fresh);
      runtime.deviceId = fresh;
      return fresh;
    } catch (e) {
      runtime.deviceId = generateSecureId('dev');
      return runtime.deviceId;
    }
  }

  function getDeviceLabel() {
    try {
      const ua = (global.navigator && global.navigator.userAgent) || '';
      const isAndroid = /Android/i.test(ua);
      const isIOS = /iPhone|iPad|iPod/i.test(ua);
      const isWin = /Windows/i.test(ua);
      const isMac = /Macintosh/i.test(ua);
      const os = isAndroid ? 'Android' : isIOS ? 'iOS' : isWin ? 'Windows' : isMac ? 'macOS' : 'Web';
      const browser = /Edg\//i.test(ua) ? 'Edge' : /Chrome\//i.test(ua) ? 'Chrome' : /Firefox\//i.test(ua) ? 'Firefox' : /Safari\//i.test(ua) ? 'Safari' : 'Browser';
      return os + ' • ' + browser;
    } catch (e) {
      return 'Web Browser';
    }
  }

  /* -------------------------------------------------------------------------
     2. INTEGRITY STATUS & AUDIT LOG (VERIFIED / SUSPICIOUS / INVALID)
     ------------------------------------------------------------------------- */
  function getAuditKey(uid) {
    return getNsPrefix(uid) + 'ac_audit_v1';
  }

  function getAuditLog(uid) {
    const list = readJSON(getAuditKey(uid), []);
    return Array.isArray(list) ? list : [];
  }

  function recordIntegrityEvent(status, code, reason, meta) {
    const uid = runtime.hooks.getUid() || null;
    const event = {
      id: generateSecureId('evt'),
      timestamp: Date.now(),
      status: status,
      code: code,
      reason: reason,
      uid: uid,
      deviceId: getOrCreateDeviceId(),
      tabId: runtime.tabId,
      meta: meta || {}
    };

    const log = getAuditLog(uid);
    log.unshift(event);
    if (log.length > CONSTANTS.AUDIT_MAX_ENTRIES) {
      log.length = CONSTANTS.AUDIT_MAX_ENTRIES;
    }
    writeJSON(getAuditKey(uid), log);

    // Escalate current session integrity state monotonically: VERIFIED -> SUSPICIOUS -> INVALID
    if (status === INTEGRITY.INVALID) {
      runtime.currentSessionStatus = INTEGRITY.INVALID;
      runtime.currentSessionReasons.push(code + ': ' + reason);
    } else if (status === INTEGRITY.SUSPICIOUS && runtime.currentSessionStatus !== INTEGRITY.INVALID) {
      runtime.currentSessionStatus = INTEGRITY.SUSPICIOUS;
      runtime.currentSessionReasons.push(code + ': ' + reason);
    }

    // Best-effort append-only cloud audit log when signed in and online
    syncIntegrityEventToCloud(event);

    if (typeof runtime.hooks.onIntegrityFlag === 'function' && status !== INTEGRITY.VERIFIED) {
      try { runtime.hooks.onIntegrityFlag(event); } catch (e) {}
    }
    return event;
  }

  function syncIntegrityEventToCloud(event) {
    try {
      const db = runtime.hooks.getDb && runtime.hooks.getDb();
      const uid = runtime.hooks.getUid && runtime.hooks.getUid();
      const isOnline = typeof global.navigator === 'undefined' || global.navigator.onLine !== false;
      if (!db || !uid || !isOnline) return;
      db.collection('users').doc(uid).collection('integrityLogs').doc(event.id).set({
        id: event.id,
        timestamp: event.timestamp,
        status: event.status,
        code: event.code,
        reason: String(event.reason || '').slice(0, 240),
        deviceId: event.deviceId,
        tabId: event.tabId
      }).catch(function () {});
    } catch (e) {}
  }

  /* -------------------------------------------------------------------------
     3. SESSION INTEGRITY (OWNERSHIP, FINGERPRINT & TAMPER DETECTION)
     ------------------------------------------------------------------------- */
  function createSessionSeal(timerObj, uidOverride) {
    const uid = uidOverride !== undefined ? uidOverride : (runtime.hooks.getUid() || 'guest');
    const deviceId = getOrCreateDeviceId();
    const sessionId = (timerObj && timerObj.sessionId) ? timerObj.sessionId : generateSecureId('sess');
    const originalStartMs = Math.round(Number(timerObj && timerObj.originalStartMs) || Date.now());
    const absoluteExpirationMs = Math.round(
      Number(timerObj && timerObj.absoluteExpirationMs) || (originalStartMs + CONSTANTS.MAX_SESSION_DURATION_MS)
    );
    const seal = {
      sessionId: sessionId,
      ownerUid: uid,
      deviceId: deviceId,
      originalStartMs: originalStartMs,
      absoluteExpirationMs: absoluteExpirationMs,
      signature: computeSessionFingerprint({
        uid: uid,
        deviceId: deviceId,
        sessionId: sessionId,
        originalStartMs: originalStartMs,
        absoluteExpirationMs: absoluteExpirationMs
      }),
      sealedAtMs: Date.now()
    };
    writeJSON(getNsPrefix(uid === 'guest' ? null : uid) + 'ac_seal_v1', seal);
    runtime.currentSessionStatus = INTEGRITY.VERIFIED;
    runtime.currentSessionReasons = [];
    return seal;
  }

  function verifySessionIntegrity(timerObj, uidOverride) {
    if (!timerObj || timerObj.status === 'idle') {
      return { status: INTEGRITY.VERIFIED, valid: true, reasons: [] };
    }
    const uid = uidOverride !== undefined ? uidOverride : (runtime.hooks.getUid() || 'guest');
    const expiredMap = (runtime.hooks.getExpiredMap && runtime.hooks.getExpiredMap()) || {};
    const reasons = [];

    // Check expired session tampering
    if (timerObj.sessionId && expiredMap[timerObj.sessionId]) {
      const ev = recordIntegrityEvent(
        INTEGRITY.INVALID,
        'EXPIRED_SESSION_MODIFICATION',
        'Attempted to use or modify an already EXPIRED session ID.',
        { sessionId: timerObj.sessionId }
      );
      return { status: INTEGRITY.INVALID, valid: false, reasons: [ev.reason] };
    }

    // Check deadline tampering (deadline MUST equal originalStartMs + 6h)
    if (timerObj.originalStartMs && timerObj.absoluteExpirationMs) {
      const expectedExp = Math.round(timerObj.originalStartMs) + CONSTANTS.MAX_SESSION_DURATION_MS;
      if (Math.abs(timerObj.absoluteExpirationMs - expectedExp) > 1000) {
        const ev = recordIntegrityEvent(
          INTEGRITY.INVALID,
          'DEADLINE_TAMPERED',
          'Session expiration deadline was modified beyond the immutable 6-hour limit.',
          { expectedExp: expectedExp, actualExp: timerObj.absoluteExpirationMs }
        );
        return { status: INTEGRITY.INVALID, valid: false, reasons: [ev.reason] };
      }
    }

    // Check stored seal ownership & signature
    const seal = readJSON(getNsPrefix(uid === 'guest' ? null : uid) + 'ac_seal_v1', null);
    if (seal && seal.sessionId === timerObj.sessionId) {
      if (seal.ownerUid !== uid) {
        const ev = recordIntegrityEvent(
          INTEGRITY.INVALID,
          'SESSION_OWNERSHIP_MISMATCH',
          'Session owner UID does not match the active authenticated account.',
          { expectedUid: seal.ownerUid, actualUid: uid }
        );
        return { status: INTEGRITY.INVALID, valid: false, reasons: [ev.reason] };
      }
      const expectedSig = computeSessionFingerprint({
        uid: seal.ownerUid,
        deviceId: seal.deviceId,
        sessionId: timerObj.sessionId,
        originalStartMs: timerObj.originalStartMs,
        absoluteExpirationMs: timerObj.absoluteExpirationMs
      });
      if (expectedSig !== seal.signature) {
        const ev = recordIntegrityEvent(
          INTEGRITY.INVALID,
          'SESSION_SIGNATURE_MISMATCH',
          'Unauthorized local modification of session start or expiration timestamps detected.',
          { sessionId: timerObj.sessionId }
        );
        return { status: INTEGRITY.INVALID, valid: false, reasons: [ev.reason] };
      }
    }

    return {
      status: runtime.currentSessionStatus,
      valid: runtime.currentSessionStatus !== INTEGRITY.INVALID,
      reasons: reasons.concat(runtime.currentSessionReasons)
    };
  }

  /* -------------------------------------------------------------------------
     4. MULTI-TAB PROTECTION (BroadcastChannel + Web Locks API + storage lease)
     ------------------------------------------------------------------------- */
  function getTabLeaseKey(uid) {
    return getNsPrefix(uid) + 'ac_tab_lease_v1';
  }

  function acquireTabLease(sessionId) {
    const uid = runtime.hooks.getUid() || null;
    const now = Date.now();
    const leaseKey = getTabLeaseKey(uid);
    const existing = readJSON(leaseKey, null);

    // If another live tab owns an active session for the same account, prevent duplicate active session
    if (
      existing &&
      existing.tabId &&
      existing.tabId !== runtime.tabId &&
      existing.active &&
      (now - (existing.heartbeatMs || 0)) < CONSTANTS.TAB_LEASE_TTL_MS
    ) {
      runtime.isLeaderTab = false;
      recordIntegrityEvent(
        INTEGRITY.SUSPICIOUS,
        'DUPLICATE_TAB_SESSION_BLOCKED',
        'Another active browser tab is already running a study session for this account.',
        { leaderTabId: existing.tabId, sessionId: existing.sessionId }
      );
      return { acquired: false, leaderTabId: existing.tabId, existingSessionId: existing.sessionId };
    }

    const lease = {
      tabId: runtime.tabId,
      deviceId: getOrCreateDeviceId(),
      uid: uid,
      sessionId: sessionId || null,
      active: Boolean(sessionId),
      heartbeatMs: now
    };
    writeJSON(leaseKey, lease);
    runtime.isLeaderTab = true;

    // Best-effort Web Locks API exclusive lock (does not block fallback when unsupported)
    acquireWebLockIfSupported(uid);

    broadcastMessage('SESSION_CLAIM', lease);
    return { acquired: true, leaderTabId: runtime.tabId };
  }

  function releaseTabLease() {
    const uid = runtime.hooks.getUid() || null;
    const leaseKey = getTabLeaseKey(uid);
    const existing = readJSON(leaseKey, null);
    if (existing && existing.tabId === runtime.tabId) {
      writeJSON(leaseKey, Object.assign({}, existing, { active: false, sessionId: null, heartbeatMs: Date.now() }));
    }
    if (typeof runtime.webLockRelease === 'function') {
      try { runtime.webLockRelease(); } catch (e) {}
      runtime.webLockRelease = null;
    }
    broadcastMessage('SESSION_RELEASE', { tabId: runtime.tabId, uid: uid });
  }

  function acquireWebLockIfSupported(uid) {
    try {
      if (
        typeof global.navigator !== 'undefined' &&
        global.navigator.locks &&
        typeof global.navigator.locks.request === 'function' &&
        !runtime.webLockRelease
      ) {
        const lockName = CONSTANTS.LOCK_PREFIX + (uid || 'guest');
        global.navigator.locks.request(lockName, { ifAvailable: true }, function (lock) {
          if (!lock) {
            runtime.isLeaderTab = false;
            return;
          }
          runtime.isLeaderTab = true;
          return new Promise(function (resolve) {
            runtime.webLockRelease = resolve;
          });
        }).catch(function () {});
      }
    } catch (e) {}
  }

  function broadcastMessage(type, payload) {
    const msg = {
      type: type,
      senderTabId: runtime.tabId,
      timestamp: Date.now(),
      payload: payload || {}
    };
    try {
      if (runtime.channel && typeof runtime.channel.postMessage === 'function') {
        runtime.channel.postMessage(msg);
      }
    } catch (e) {}
  }

  function setupMultiTabChannel() {
    try {
      if (typeof global.BroadcastChannel === 'function' && !runtime.channel) {
        runtime.channel = new global.BroadcastChannel(CONSTANTS.CHANNEL_NAME);
        runtime.channel.onmessage = function (ev) {
          const msg = ev && ev.data;
          if (!msg || msg.senderTabId === runtime.tabId) return;
          const myUid = runtime.hooks.getUid() || null;
          if (msg.payload && msg.payload.uid !== undefined && msg.payload.uid !== myUid) return;

          if (msg.type === 'SESSION_CLAIM' && msg.payload && msg.payload.active) {
            runtime.isLeaderTab = false;
            if (typeof runtime.hooks.onRemoteSessionSync === 'function') {
              runtime.hooks.onRemoteSessionSync(msg);
            }
          } else if (msg.type === 'SESSION_STATE_SYNC' || msg.type === 'CHECKPOINT_SUBMITTED') {
            if (typeof runtime.hooks.onRemoteSessionSync === 'function') {
              runtime.hooks.onRemoteSessionSync(msg);
            }
          } else if (msg.type === 'SESSION_REVOKED') {
            if (typeof runtime.hooks.onSessionRevoked === 'function') {
              runtime.hooks.onSessionRevoked(msg.payload);
            }
          }
        };
      }
    } catch (e) {}

    // Fallback cross-tab sync via storage event
    try {
      if (typeof global.addEventListener === 'function') {
        global.addEventListener('storage', function (ev) {
          if (!ev || !ev.key) return;
          if (ev.key.endsWith('ac_tab_lease_v1') || ev.key.endsWith('timer_v2')) {
            if (typeof runtime.hooks.onRemoteSessionSync === 'function') {
              runtime.hooks.onRemoteSessionSync({ type: 'STORAGE_SYNC', key: ev.key });
            }
          }
        });
      }
    } catch (e) {}

    // Maintain heartbeat for active leader tab
    if (runtime.heartbeatTimer) clearInterval(runtime.heartbeatTimer);
    runtime.heartbeatTimer = setInterval(function () {
      const timer = runtime.hooks.getTimer && runtime.hooks.getTimer();
      if (timer && timer.status !== 'idle' && runtime.isLeaderTab) {
        const uid = runtime.hooks.getUid() || null;
        writeJSON(getTabLeaseKey(uid), {
          tabId: runtime.tabId,
          deviceId: getOrCreateDeviceId(),
          uid: uid,
          sessionId: timer.sessionId || null,
          active: true,
          heartbeatMs: Date.now()
        });
      }
    }, CONSTANTS.TAB_HEARTBEAT_MS);
  }

  /* -------------------------------------------------------------------------
     5. CLOCK MANIPULATION DETECTION (FALSE-POSITIVE SAFE FOR PHONE LOCK/SLEEP)
     ------------------------------------------------------------------------- */
  function resetClockAnchors(nowMs) {
    runtime.wallAnchorMs = typeof nowMs === 'number' ? nowMs : Date.now();
    runtime.monoAnchorMs = getMonotonicNow();
  }

  function checkClockIntegrity(nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const monoNow = getMonotonicNow();
    const isVisible = typeof global.document === 'undefined' || global.document.visibilityState === 'visible';

    // Never flag clock drift across phone lock / OS sleep / background tab transitions
    if (!isVisible) {
      runtime.wasHidden = true;
      return { status: INTEGRITY.VERIFIED, driftMs: 0 };
    }
    if (runtime.wasHidden) {
      runtime.wasHidden = false;
      // Backward clock jump across sleep is still suspicious if large
      const wallDeltaHidden = now - runtime.wallAnchorMs;
      resetClockAnchors(now);
      if (wallDeltaHidden < -CONSTANTS.BACKWARD_CLOCK_TOLERANCE_MS) {
        recordIntegrityEvent(
          INTEGRITY.SUSPICIOUS,
          'CLOCK_JUMP_BACKWARD',
          'System wall clock moved backward by ' + Math.round(Math.abs(wallDeltaHidden) / 1000) + 's.',
          { wallDeltaMs: wallDeltaHidden }
        );
        return { status: INTEGRITY.SUSPICIOUS, driftMs: wallDeltaHidden };
      }
      return { status: INTEGRITY.VERIFIED, driftMs: 0 };
    }

    const wallDelta = now - runtime.wallAnchorMs;
    const monoDelta = monoNow - runtime.monoAnchorMs;
    const driftMs = wallDelta - monoDelta;

    // Re-anchor for next interval
    runtime.wallAnchorMs = now;
    runtime.monoAnchorMs = monoNow;

    // 1. Backward system clock manipulation
    if (wallDelta < -CONSTANTS.BACKWARD_CLOCK_TOLERANCE_MS) {
      recordIntegrityEvent(
        INTEGRITY.INVALID,
        'CLOCK_MANIPULATION_BACKWARD',
        'System clock jumped backward while session was active (' + Math.round(wallDelta / 1000) + 's).',
        { wallDeltaMs: wallDelta, monoDeltaMs: monoDelta }
      );
      return { status: INTEGRITY.INVALID, driftMs: driftMs };
    }

    // 2. Forward system clock jump while continuously visible (monoDelta small, wallDelta huge)
    if (monoDelta >= 0 && monoDelta < 30000 && driftMs > CONSTANTS.VISIBLE_CLOCK_DRIFT_INVALID_MS) {
      recordIntegrityEvent(
        INTEGRITY.INVALID,
        'CLOCK_MANIPULATION_FORWARD',
        'System clock jumped forward by ' + Math.round(driftMs / 1000) + 's while page was continuously active.',
        { wallDeltaMs: wallDelta, monoDeltaMs: monoDelta, driftMs: driftMs }
      );
      return { status: INTEGRITY.INVALID, driftMs: driftMs };
    }

    if (monoDelta >= 0 && monoDelta < 30000 && driftMs > CONSTANTS.VISIBLE_CLOCK_DRIFT_SUSPICIOUS_MS) {
      recordIntegrityEvent(
        INTEGRITY.SUSPICIOUS,
        'CLOCK_DRIFT_SUSPICIOUS',
        'Unusual forward wall-clock drift (' + Math.round(driftMs / 1000) + 's) detected while visible.',
        { wallDeltaMs: wallDelta, monoDeltaMs: monoDelta, driftMs: driftMs }
      );
      return { status: INTEGRITY.SUSPICIOUS, driftMs: driftMs };
    }

    return { status: INTEGRITY.VERIFIED, driftMs: driftMs };
  }

  /* -------------------------------------------------------------------------
     6. DUPLICATE REQUEST / IDEMPOTENCY & REPLAY PROTECTION
     ------------------------------------------------------------------------- */
  function getIdempotencyKeyStorage(uid) {
    return getNsPrefix(uid) + 'ac_idem_v1';
  }

  function buildIdempotencyKey(params) {
    const uid = params.uid || runtime.hooks.getUid() || 'guest';
    const sid = params.sessionId || 'manual';
    const seq = params.checkpointSeq !== undefined ? String(params.checkpointSeq) : '0';
    const startMs = Math.round(Number(params.startMs) || 0);
    const endMs = Math.round(Number(params.endMs) || 0);
    return uid + ':' + sid + ':' + seq + ':' + startMs + ':' + endMs;
  }

  function checkAndReserveIdempotencyKey(key, requestId) {
    const uid = runtime.hooks.getUid() || null;
    const storeKey = getIdempotencyKeyStorage(uid);
    const ledger = readJSON(storeKey, {});

    if (Object.prototype.hasOwnProperty.call(ledger, key)) {
      recordIntegrityEvent(
        INTEGRITY.INVALID,
        'DUPLICATE_OR_REPLAY_SUBMISSION',
        'Rejected duplicate or replayed checkpoint submission with existing idempotency key.',
        { idempotencyKey: key, requestId: requestId }
      );
      return { allowed: false, duplicate: true, key: key };
    }

    ledger[key] = {
      requestId: requestId || generateSecureId('req'),
      ts: Date.now()
    };

    // Prune oldest keys if ledger grows too large
    const keys = Object.keys(ledger);
    if (keys.length > CONSTANTS.IDEMPOTENCY_MAX_ENTRIES) {
      keys.sort(function (a, b) { return (ledger[a].ts || 0) - (ledger[b].ts || 0); });
      const drop = keys.length - CONSTANTS.IDEMPOTENCY_MAX_ENTRIES;
      for (let i = 0; i < drop; i++) delete ledger[keys[i]];
    }

    writeJSON(storeKey, ledger);
    return { allowed: true, duplicate: false, key: key, requestId: ledger[key].requestId };
  }

  /* -------------------------------------------------------------------------
     7. ACTIVITY ANOMALY DETECTION & SUBMISSION VALIDATION
        (NEVER FLAGS INACTIVITY, SCREEN LOCK, TAB SWITCH, OR OFFLINE)
     ------------------------------------------------------------------------- */
  function recordInvalidAttempt(nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    runtime.invalidAttemptTimestamps = runtime.invalidAttemptTimestamps.filter(function (t) {
      return (now - t) < 5 * 60 * 1000;
    });
    runtime.invalidAttemptTimestamps.push(now);
    if (runtime.invalidAttemptTimestamps.length >= CONSTANTS.MAX_INVALID_ATTEMPTS_WINDOW) {
      recordIntegrityEvent(
        INTEGRITY.SUSPICIOUS,
        'REPEATED_INVALID_SYNC_ATTEMPTS',
        'Repeated invalid sync attempts detected (' + runtime.invalidAttemptTimestamps.length + ' in 5 minutes).',
        { count: runtime.invalidAttemptTimestamps.length }
      );
    }
  }

  function validateCheckpointSubmission(payload) {
    const now = typeof payload.nowMs === 'number' ? payload.nowMs : Date.now();
    const uid = payload.uid !== undefined ? payload.uid : (runtime.hooks.getUid() || null);
    const sessionId = payload.sessionId || null;
    const startMs = Math.round(Number(payload.startMs) || 0);
    const endMs = Math.round(Number(payload.endMs) || 0);
    const durationMs = endMs - startMs;
    const expiredMap = (runtime.hooks.getExpiredMap && runtime.hooks.getExpiredMap()) || {};
    const existingSessions = (runtime.hooks.getSessions && runtime.hooks.getSessions()) || [];

    // 1. Expired session modification attempt
    if (sessionId && expiredMap[sessionId]) {
      recordInvalidAttempt(now);
      const ev = recordIntegrityEvent(
        INTEGRITY.INVALID,
        'EXPIRED_SESSION_SUBMISSION',
        'Rejected submission for an already EXPIRED session.',
        { sessionId: sessionId }
      );
      return { allowed: false, status: INTEGRITY.INVALID, code: ev.code, reason: ev.reason };
    }

    // 2. Impossible timestamps / duration bounds
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs <= 0 || endMs <= startMs) {
      recordInvalidAttempt(now);
      const ev = recordIntegrityEvent(
        INTEGRITY.INVALID,
        'INVALID_TIMESTAMP_RANGE',
        'Rejected submission with invalid start/end timestamps.',
        { startMs: startMs, endMs: endMs }
      );
      return { allowed: false, status: INTEGRITY.INVALID, code: ev.code, reason: ev.reason };
    }

    if (endMs > now + CONSTANTS.FUTURE_CLOCK_TOLERANCE_MS) {
      recordInvalidAttempt(now);
      const ev = recordIntegrityEvent(
        INTEGRITY.INVALID,
        'FUTURE_TIMESTAMP_REJECTED',
        'Rejected submission whose end timestamp is in the future.',
        { endMs: endMs, now: now }
      );
      return { allowed: false, status: INTEGRITY.INVALID, code: ev.code, reason: ev.reason };
    }

    if (durationMs < 1000 || durationMs > CONSTANTS.MAX_SESSION_DURATION_MS) {
      recordInvalidAttempt(now);
      const ev = recordIntegrityEvent(
        INTEGRITY.INVALID,
        'IMPOSSIBLE_DURATION',
        'Rejected submission with impossible duration (' + Math.round(durationMs / 1000) + 's; max 6 hours).',
        { durationMs: durationMs }
      );
      return { allowed: false, status: INTEGRITY.INVALID, code: ev.code, reason: ev.reason };
    }

    // 3. Conflicting overlapping session records (> 5s overlap with an unrelated record)
    for (let i = 0; i < existingSessions.length; i++) {
      const s = existingSessions[i];
      if (!s || (payload.expectedSegmentPrefix && String(s.id).indexOf(payload.expectedSegmentPrefix) === 0)) continue;
      const overlap = Math.min(endMs, s.endMs) - Math.max(startMs, s.startMs);
      if (overlap > 5000) {
        recordInvalidAttempt(now);
        const ev = recordIntegrityEvent(
          INTEGRITY.INVALID,
          'CONFLICTING_SESSION_OVERLAP',
          'Rejected submission overlapping an existing recorded study session by ' + Math.round(overlap / 1000) + 's.',
          { conflictingSessionId: s.id, overlapMs: overlap }
        );
        return { allowed: false, status: INTEGRITY.INVALID, code: ev.code, reason: ev.reason };
      }
    }

    // 4. Unusually frequent checkpoint requests (burst rate limiting)
    runtime.checkpointTimestamps = runtime.checkpointTimestamps.filter(function (t) {
      return (now - t) < 60 * 1000;
    });
    if (runtime.checkpointTimestamps.length >= CONSTANTS.MAX_CHECKPOINTS_PER_MINUTE) {
      recordInvalidAttempt(now);
      const ev = recordIntegrityEvent(
        INTEGRITY.SUSPICIOUS,
        'CHECKPOINT_RATE_LIMIT',
        'Unusually frequent checkpoint submissions detected (' + runtime.checkpointTimestamps.length + ' in 60s).',
        { count: runtime.checkpointTimestamps.length }
      );
      return { allowed: false, status: INTEGRITY.SUSPICIOUS, code: ev.code, reason: ev.reason };
    }

    // 5. Idempotency & replay check
    const requestId = generateSecureId('req');
    const idempotencyKey = buildIdempotencyKey({
      uid: uid,
      sessionId: sessionId,
      checkpointSeq: payload.checkpointSeq,
      startMs: startMs,
      endMs: endMs
    });
    const idem = checkAndReserveIdempotencyKey(idempotencyKey, requestId);
    if (!idem.allowed) {
      recordInvalidAttempt(now);
      return {
        allowed: false,
        status: INTEGRITY.INVALID,
        code: 'DUPLICATE_OR_REPLAY_SUBMISSION',
        reason: 'Duplicate or replayed checkpoint submission blocked.'
      };
    }

    runtime.checkpointTimestamps.push(now);

    // Determine final integrity status (VERIFIED unless prior suspicious flags exist on session)
    const finalStatus = runtime.currentSessionStatus === INTEGRITY.SUSPICIOUS
      ? INTEGRITY.SUSPICIOUS
      : INTEGRITY.VERIFIED;

    broadcastMessage('CHECKPOINT_SUBMITTED', {
      uid: uid,
      sessionId: sessionId,
      idempotencyKey: idempotencyKey,
      requestId: requestId,
      status: finalStatus
    });

    return {
      allowed: true,
      status: finalStatus,
      requestId: requestId,
      idempotencyKey: idempotencyKey,
      deviceId: getOrCreateDeviceId(),
      reasons: runtime.currentSessionReasons.slice()
    };
  }

  /* -------------------------------------------------------------------------
     8. DEVICE & ACCOUNT SECURITY (TRACKING, CONFLICT DETECTION & REVOCATION)
     ------------------------------------------------------------------------- */
  async function registerActiveDeviceSession(sessionId) {
    const db = runtime.hooks.getDb && runtime.hooks.getDb();
    const uid = runtime.hooks.getUid && runtime.hooks.getUid();
    const isOnline = typeof global.navigator === 'undefined' || global.navigator.onLine !== false;
    const deviceId = getOrCreateDeviceId();
    if (!db || !uid || !isOnline) return { status: INTEGRITY.VERIFIED, conflict: false };

    try {
      const devicesRef = db.collection('users').doc(uid).collection('devices');
      const now = Date.now();

      // Check if THIS device has been revoked remotely
      const myDoc = await devicesRef.doc(deviceId).get();
      if (myDoc && myDoc.exists && myDoc.data() && myDoc.data().revoked === true) {
        recordIntegrityEvent(
          INTEGRITY.INVALID,
          'DEVICE_SESSION_REVOKED',
          'This device session was revoked from account security controls.',
          { deviceId: deviceId }
        );
        if (typeof runtime.hooks.onSessionRevoked === 'function') {
          runtime.hooks.onSessionRevoked({ deviceId: deviceId, reason: 'Device revoked remotely' });
        }
        return { status: INTEGRITY.INVALID, revoked: true };
      }

      // Check for simultaneous conflicting active session on another device
      const snap = await devicesRef.limit(20).get();
      let conflictDevice = null;
      if (snap && typeof snap.forEach === 'function') {
        snap.forEach(function (doc) {
          if (doc.id === deviceId) return;
          const d = doc.data();
          if (
            d &&
            !d.revoked &&
            d.activeSessionId &&
            d.activeSessionId !== sessionId &&
            (now - (Number(d.lastSeenAt) || 0)) < CONSTANTS.DEVICE_CONFLICT_WINDOW_MS
          ) {
            conflictDevice = { deviceId: doc.id, label: d.label || 'Another device', sessionId: d.activeSessionId };
          }
        });
      }

      await devicesRef.doc(deviceId).set({
        deviceId: deviceId,
        label: getDeviceLabel(),
        activeSessionId: sessionId || null,
        lastSeenAt: now,
        revoked: false
      }, { merge: true });

      if (conflictDevice && sessionId) {
        recordIntegrityEvent(
          INTEGRITY.SUSPICIOUS,
          'SIMULTANEOUS_MULTI_DEVICE_SESSION',
          'Simultaneous active study session detected on another device (' + conflictDevice.label + ').',
          conflictDevice
        );
        return { status: INTEGRITY.SUSPICIOUS, conflict: true, conflictDevice: conflictDevice };
      }

      return { status: INTEGRITY.VERIFIED, conflict: false };
    } catch (e) {
      // Offline / rule fallback must NEVER cause false positive
      return { status: INTEGRITY.VERIFIED, conflict: false };
    }
  }

  async function revokeDeviceSession(targetDeviceId) {
    const db = runtime.hooks.getDb && runtime.hooks.getDb();
    const uid = runtime.hooks.getUid && runtime.hooks.getUid();
    if (!db || !uid || !targetDeviceId) return false;
    try {
      await db.collection('users').doc(uid).collection('devices').doc(targetDeviceId).set({
        revoked: true,
        activeSessionId: null,
        revokedAt: Date.now()
      }, { merge: true });
      broadcastMessage('SESSION_REVOKED', { uid: uid, deviceId: targetDeviceId });
      recordIntegrityEvent(
        INTEGRITY.VERIFIED,
        'DEVICE_REVOKED_BY_USER',
        'User revoked authorized device session.',
        { targetDeviceId: targetDeviceId }
      );
      return true;
    } catch (e) {
      return false;
    }
  }

  /* -------------------------------------------------------------------------
     9. PUBLIC API & INITIALIZATION
     ------------------------------------------------------------------------- */
  function init(options) {
    if (options && typeof options === 'object') {
      Object.keys(options).forEach(function (k) {
        if (Object.prototype.hasOwnProperty.call(runtime.hooks, k) && typeof options[k] === 'function') {
          runtime.hooks[k] = options[k];
        }
      });
    }
    getOrCreateDeviceId();
    resetClockAnchors();
    if (!runtime.initialized) {
      runtime.initialized = true;
      setupMultiTabChannel();
      try {
        if (typeof global.document !== 'undefined' && typeof global.document.addEventListener === 'function') {
          global.document.addEventListener('visibilitychange', function () {
            checkClockIntegrity(Date.now());
          });
        }
        if (typeof global.addEventListener === 'function') {
          global.addEventListener('beforeunload', function () {
            releaseTabLease();
          });
        }
      } catch (e) {}
    }
    return true;
  }

  global.StudyAntiCheat = Object.freeze({
    INTEGRITY: INTEGRITY,
    CONSTANTS: CONSTANTS,
    init: init,
    getDeviceId: getOrCreateDeviceId,
    getTabId: function () { return runtime.tabId; },
    isLeaderTab: function () { return runtime.isLeaderTab; },
    getCurrentStatus: function () {
      return {
        status: runtime.currentSessionStatus,
        reasons: runtime.currentSessionReasons.slice()
      };
    },
    getAuditLog: getAuditLog,
    createSessionSeal: createSessionSeal,
    verifySessionIntegrity: verifySessionIntegrity,
    acquireTabLease: acquireTabLease,
    releaseTabLease: releaseTabLease,
    checkClockIntegrity: checkClockIntegrity,
    resetClockAnchors: resetClockAnchors,
    buildIdempotencyKey: buildIdempotencyKey,
    validateCheckpointSubmission: validateCheckpointSubmission,
    registerActiveDeviceSession: registerActiveDeviceSession,
    revokeDeviceSession: revokeDeviceSession,
    recordIntegrityEvent: recordIntegrityEvent
  });
})(typeof window !== 'undefined' ? window : globalThis);
