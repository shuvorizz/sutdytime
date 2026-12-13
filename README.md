# ⏱️ Study Time Counter (PWA + Firebase Cloud Sync)

A personal, offline-first **Study Time Counter** dashboard built as a Progressive Web App (PWA) with **Firebase Email/Password Authentication** and real-time **Cloud Firestore Sync**.

**Made by Shuv** • Instagram [@shuv.rizzz](https://instagram.com/shuv.rizzz)

---

## ✨ Features

- **Offline-First PWA:** Works seamlessly without an internet connection via Service Workers (`sw.js`) and installs natively on Android/Desktop.
- **Cloud Sync & Guest Mode:** Track study sessions locally without logging in, or sign in with Email/Password to sync your progress across devices via Firestore.
- **Clean Dashboard:** Lightweight, fast-loading interface designed for distraction-free study tracking.

---

## 📁 Project Structure

```text
├── index.html          # Main application UI & logic
├── firebase-config.js  # Firebase project credentials & initialization
├── firestore.rules     # Security rules for Cloud Firestore
├── manifest.json       # PWA manifest for installability
├── sw.js               # Service Worker for offline caching
├── icon.svg            # Vector app icon
├── icon-192.png        # Android/PWA icon (192x192)
├── icon-512.png        # Android/PWA splash icon (512x512)
├── .gitignore          # Git ignore rules
└── README.md           # Project documentation
