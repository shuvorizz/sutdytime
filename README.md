# Study Time Counter (PWA + Firebase Cloud Sync)

A personal, offline-first Study Time Counter dashboard with Firebase Email/Password login and Firestore sync.

**Made by Shuv** • Instagram [@shuv.rizzz](https://instagram.com/shuv.rizzz)

## Setup Steps

1. **Firebase Console setup**
   - Open your Firebase project in the Firebase Console (`study-counter-4d8d9`, or a new project).
   - Go to **Authentication → Sign-in method** and enable **Email/Password**.
   - Go to **Authentication → Settings → Authorized domains** and add your GitHub Pages domain (`<username>.github.io`).
   - Create a **Firestore Database** (Production mode), open the **Rules** tab, paste the contents of `firestore.rules`, and click **Publish**.
2. **Firebase config**
   - `firebase-config.js` already contains your `firebaseConfig`. If you create a new project, paste the new config there.
3. **GitHub Pages upload**
   - Upload all files (`index.html`, `firebase-config.js`, `anti-cheat.js`, `sw.js`, `manifest.json`, `icon.svg`, `icon-192.png`, `icon-512.png`, `firestore.rules`, `.gitignore`, `README.md`) to the root of your GitHub repository (`main` branch).
   - Go to **Settings → Pages**, choose **Deploy from a branch (`main` / `root`)**, and save.
4. **Install on Android**
   - Open your HTTPS link in Chrome, tap **⋮ → Install app**, and use the app with or without logging in.

## Backend Anti-Cheat (Cloud Functions) — required

The leaderboard is now **calculated by the server**. Clients are not allowed to write to the `leaderboard` collection.

- Server rules: at most **10 hours per day** (per `dateKey`) count toward the leaderboard, overlapping sessions are not double-counted, and sessions longer than 6 hours, in the future, or with an inconsistent duration are rejected.
- Deploy (requires the Blaze plan; cost is about zero within the free quota):
  1. `npm i -g firebase-tools`, then `firebase login`
  2. `cd functions && npm install && cd ..`
  3. `firebase deploy --only functions,firestore:rules`
- `REGION` in `functions/index.js` and `FUNCTIONS_REGION` in `index.html` must match your Firestore location (default: `us-central1`).
- After deploying, delete the old documents in the `leaderboard` collection (Firebase Console → Firestore). The server will rebuild them.
