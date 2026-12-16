# Study Time Counter (PWA + Firebase Cloud Sync)

Personal offline-first Study Time Counter dashboard with Firebase Email/Password Login & Firestore Sync.

**Made by Shuv** • Instagram [@shuv.rizzz](https://instagram.com/shuv.rizzz)

## Setup Steps (Hinglish)

1. **Firebase Console Setup:**
   - Firebase Console mein apna project kholein (`study-counter-4d8d9` ya naya project).
   - **Authentication → Sign-in method** mein **Email/Password** enable karein.
   - **Authentication → Settings → Authorized domains** mein apna GitHub Pages domain (`<username>.github.io`) add karein.
   - **Firestore Database** create karein (Production mode) aur **Rules** tab mein `firestore.rules` ka code paste karke **Publish** kar dein.
2. **Firebase Config:**
   - `firebase-config.js` mein aapka `firebaseConfig` already dala hua hai (agar naya project banaya ho toh wahan paste kar dein).
3. **GitHub Pages Upload:**
   - Saari files (`index.html`, `firebase-config.js`, `sw.js`, `manifest.json`, `icon.svg`, `icon-192.png`, `icon-512.png`, `firestore.rules`, `.gitignore`, `README.md`) apne GitHub repo ke root (`main` branch) mein upload karein.
   - **Settings → Pages → Deploy from a branch (`main` / `root`)** save karein.
4. **Install on Android:**
   - Chrome mein apna HTTPS link open karein, **⋮ → Install app** tap karein, aur bina login ya login karke use karein!
