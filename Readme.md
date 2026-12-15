# Study Time Counter (PWA + Firebase Cloud Sync)

Personal offline-first **Study Time Counter** Liquid Glass PWA with Firebase Email/Password Auth, Firestore Cloud Sync, Smart Study Session Confirmation, Strict 6-Hour Auto-Cancellation, Confirmed-Only Top 100 Leaderboard, Spotify Now Playing, and an independent Anti-Cheat & Study Integrity System.

**Made by Shuv** • Instagram [@shuv.rizzz](https://instagram.com/shuv.rizzz)

---

## Core Features

### 1. Continuous Smart Study Timer
- Uses reliable `Date.now()` timestamps (never `setInterval` alone) so elapsed time stays accurate across tab switches, app switches, phone screen locks, and browser reloads.
- Never auto-pauses on inactivity—only manual **Pause**, manual **Stop**, or the strict **6-hour session deadline** can end a session.
- Compact mobile Hero Timer card so both the **Study Timer** and **Spotify Now Playing** card fit cleanly on phone screens.

### 2. Periodic Study Confirmation & Pending Telemetry
- Displays a Liquid Glass **"Are you still studying?"** popup (`YES, CONFIRM & SYNC` / `REMIND ME LATER`) without pausing or interrupting the running timer.
- Configurable first check-in interval in Settings (`60 min`, `90 min`, or `120 min` default) with `60 min` repeat checkpoints.
- Tracks **Total Tracked**, **Confirmed**, **Pending**, **Synced**, **Next Check-in**, and **6h Deadline** separately, with a clickable pending confirmation badge.

### 3. Strict 6-Hour Maximum Session Deadline & Confirmed Time Protection
- Every session locks an immutable deadline (`originalStartMs + 6 hours`) that never resets or extends on popups, dismissals, pauses, refreshes, closing/reopening, or screen locks.
- If unconfirmed time remains at or past 6 hours, the session automatically stops, discards all unconfirmed time, marks the `sessionId` as `EXPIRED` (permanently blocking recovery), and shows **"SESSION EXPIRED"**.
- **Confirmed Time Protection**: Any intervals already confirmed and synced before the 6-hour deadline remain permanently safe in statistics and the leaderboard.

### 4. Confirmed-Only Top 100 Leaderboard
- Counts **confirmed & synced** study time only (never unconfirmed live timer or unsynced offline entries).
- Includes a **Your Rank** summary bar, race-condition protection on rapid `Today` / `This week` / `Refresh` clicks, ordered Firestore Top 100 queries with fallback, and anti-cheat score clamping (`24h` daily / `168h` weekly).

### 5. Standalone Anti-Cheat & Study Integrity System (`anti-cheat.js` + `firestore.rules`)
- **Client-Side Detection (`anti-cheat.js`)**: Session fingerprint & tamper detection, multi-tab lock (`BroadcastChannel` + Web Locks API + `localStorage` heartbeat), monotonic vs. wall-clock manipulation detection, idempotency/replay ledger, anomaly checks (expired session writes, impossible durations, overlapping sessions, rapid checkpoint bursts), per-device tracking & revocation, and `VERIFIED` / `SUSPICIOUS` / `INVALID` audit logs.
- **Backend-Enforced Security (`firestore.rules`)**: Enforces Firebase Auth ownership, exact duration arithmetic (`durationMs == endMs - startMs`), `[1s, 6h]` session bounds, server-clock future timestamp rejection (`request.time + 2m`), create-only idempotency keys, append-only integrity audit logs, and rejects `INVALID` records on sessions and `leaderboard/{uid}`.
- **False-Positive Safe**: Legitimate habits—locking your phone, reading physical books or PDFs without touching the screen, switching tabs/apps, and temporary offline periods—are never flagged.
- *Security Note*: Browser-side anti-cheat improves detection and coordination but cannot be impossible to bypass completely; authoritative validation is enforced on the backend via `firestore.rules`.

### 6. Extra Productivity Tools
- **Spotify Now Playing**: OAuth 2.0 PKCE integration with live track progress and Firestore token sync.
- **Calendar Heatmap & Sessions Manager**: Monthly/weekly heatmaps, midnight-splitting, manual missed session entry, and JSON backup Export/Import.

---

## Project Files

| File | Purpose |
| :--- | :--- |
| `index.html` | Main Liquid Glass PWA (Timer, Periodic Confirmation, 6h Deadline, Leaderboard, Calendar, Sessions, Spotify, Settings) |
| `anti-cheat.js` | Standalone zero-dependency Anti-Cheat & Study Integrity module (`window.StudyAntiCheat`) |
| `firebase-config.js` | Firebase Web SDK config & Spotify OAuth PKCE Client ID |
| `firestore.rules` | Backend-enforced Firestore Security Rules (Spark & Blaze compatible) |
| `sw.js` | Offline-first PWA Service Worker (`study-time-counter-v14`) |
| `manifest.json` | Web App Manifest for Android / Desktop PWA installation |
| `README.md` | Project overview and setup instructions |
| `cloud.js` / `leaderboard.js` | Legacy standalone reference scripts (not loaded by `index.html`) |

---

## Setup Steps (Hinglish)

1. **Firebase Console Setup:**
   - Firebase Console mein apna project kholein (`study-counter-4d8d9` ya naya project).
   - **Authentication → Sign-in method** mein **Email/Password** enable karein.
   - **Authentication → Settings → Authorized domains** mein apna GitHub Pages domain (`<username>.github.io`) add karein.
   - **Firestore Database → Rules** tab mein `firestore.rules` ka updated code paste karke **Publish** kar dein (is se backend anti-cheat rules aur leaderboard permissions active ho jayenge).
2. **Firebase & Spotify Config:**
   - `firebase-config.js` mein aapka `firebaseConfig` aur Spotify `clientId` already dala hua hai (naya project ho toh wahan update kar dein, aur Spotify Developer Dashboard mein apna exact GitHub Pages Redirect URI add karein).
3. **GitHub Pages Upload:**
   - Saari root files (`index.html`, `anti-cheat.js`, `firebase-config.js`, `sw.js`, `manifest.json`, `firestore.rules`, `README.md`, aur icons) apne GitHub repo ke root (`main` branch) mein upload karein.
   - **Settings → Pages → Deploy from a branch (`main` / `root`)** save karein.
4. **Install on Android:**
   - Chrome mein apna HTTPS link open karein, **⋮ → Install app** tap karein.
   - Note: Browser security limitations ke karan web apps Android lock screen ya dusre apps ke upar popup nahi dikha sakte—jaise hi aap app par wapas aayenge, koi bhi overdue confirmation ya 6-hour expiration turant trigger ho jayega.
