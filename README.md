# Study Time Counter

A 100% offline, privacy-focused personal Study Time Counter dashboard built with pure HTML5, CSS, and Vanilla JavaScript.

**Made by Shuv** • Instagram [@shuv.rizzz](https://instagram.com/shuv.rizzz)

## Privacy & Data Storage

- GitHub Pages hosts **only the static application code**.
- All study sessions, settings, and active timer states are stored in browser `localStorage`. After login, sessions, daily goal and idle threshold also sync to your Firebase Firestore. Upload `cloud.js` too; publish `firestore.rules` in Firebase.
- Never commit exported `study-backup-*.json` files to this repository (`.gitignore` already excludes them).
- Use **Settings → Export JSON Backup** and **Import JSON (Merge / Replace)** to transfer or back up data safely between Android and laptop.

## Deploy on GitHub Pages

1. Create a new repository on GitHub (e.g. `study-time-counter`).
2. Upload all files from this folder (`index.html`, `sw.js`, `manifest.json`, `icon.svg`, `icon-192.png`, `icon-512.png`, `.gitignore`, `README.md`) to the repository root (`main` branch).
3. Go to **Repository Settings → Pages**.
4. Under **Build and deployment**, select **Deploy from a branch**, choose `main` and `/ (root)`, then click **Save**.
5. Wait ~1 minute and open your HTTPS URL (`https://<your-username>.github.io/study-time-counter/`).
6. On Android Chrome, open the URL once while online so the Service Worker caches the app, then tap **⋮ → Add to Home screen / Install app** for full offline app access.
