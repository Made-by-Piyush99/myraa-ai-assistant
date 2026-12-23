# 🌸 MYRAA Mobile Companion v2.0.0

Holographic Obsidian 2.0 Mobile AI Companion with **Gemini 3.8 Live Voice**, **Gemini 4 Text Chat**, **Interactive 3D VRM + Video Avatars**, **Speaker/Earpiece Call DSP**, and **PWA Installability**.

Supports **3 deployment modes** cleanly from the `mobile/` directory:
1. **Vercel Cloud HTTPS** (Zero-Termux cloud web app + PWA + Ephemeral-Token Direct Live)
2. **Render / Railway Cloud HTTPS** (`node server.js` with persistent WebSocket `/live`)
3. **Android Termux** (Local `http://localhost:3000` on your phone)

---

## ✨ What's New in Version 2.0.0

- **Holographic Obsidian HUD v2.0**: OKLCH theme engine with 5 aura palettes (`Cyan`, `Violet`, `Emerald`, `Rose`, `Gold`), 24-bar 60fps AudioWaveform, green speaking indicator dot, and polished preloader.
- **Dual Avatar Stage**: Instant-boot Video Avatar (`idle.mp4` / `thinking.mp4` / `talking.mp4`) + lazy-loaded Interactive **3D VRM Avatar** (`MYRAA.vrm`) with real-time audio lip-sync, eye blinking, touch rotation, and gestures.
- **Voice Call + Text Chat Unified**: Talk live via **Gemini 3.8 Live** OR type messages anytime via **Gemini 4 Hydrogen** (`POST /api/chat`) with collapsible Chat History drawer.
- **Vercel Cloud HTTPS Support**: Serverless API endpoints in `mobile/api/*` + browser-direct Gemini Live (`direct-live.js`) + `localStorage` fallback.
- **Hinglish & Dynamic Language Switcher**: Defaults to friendly Hinglish and switches smoothly between Hinglish / Hindi / English.
- **Installable PWA**: Full `manifest.json`, Service Worker offline shell, and Android Chrome Home Screen installation.

---

## ☁️ Option 1: Deploy on Vercel (Free HTTPS)

1. Push your repo to GitHub.
2. Open [Vercel](https://vercel.com/) → **Add New Project** → Import your repository.
3. Set **Root Directory** to `mobile`.
4. (Optional) Add Environment Variable `GEMINI_API_KEY` in Vercel Project Settings, or enter your key directly inside the mobile web app Settings (`localStorage`).
5. Click **Deploy**! You get an instant `https://your-app.vercel.app` link ready for Mobile Chrome & PWA install.

---

## 🌐 Option 2: Deploy on Render.com (Free HTTPS + Server WebSockets)

1. Open [Render.com](https://render.com/) → **New Web Service** → Connect your GitHub repo.
2. Configure:
   - **Root Directory**: `mobile`
   - **Build Command**: `npm install`
   - **Start Command**: `node server.js`
3. Deploy and open your `https://your-app.onrender.com` URL!

---

## 📱 Option 3: Run Locally on Android Termux

```bash
pkg update -y && pkg upgrade -y
pkg install git nodejs -y
git clone https://github.com/Made-by-Piyush99/myraa-ai-assistant.git
cd myraa-ai-assistant/mobile
npm install
bash start-termux.sh
```

Open `http://localhost:3000` in Mobile Chrome and grant Microphone permission.

To update an existing Termux install to v2.0.0:
```bash
cd ~/myraa-ai-assistant && git pull && cd mobile && npm install && node server.js
```
