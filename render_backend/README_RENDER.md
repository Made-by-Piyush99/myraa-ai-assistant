# MYRAA AI — Always-On Render Cloud Backend

Ye backend folder aapko **Render.com** par deploy karne ke liye ready hai, taaki MYRAA APK ka voice server, Skydive screen planner aur cloud memory **24x7 online** rahe.

---

## 🚀 Step 1: Render.com par Deploy Kaise Karein (Free)

1. GitHub par aapka repo already connected hai (`render_backend/` folder ke sath).
2. [dashboard.render.com](https://dashboard.render.com) par login karein.
3. **New +** -> **Web Service** par click karein aur apna repo (`myraa-ai-assistant`) select karein.
4. Neeche diye settings fill karein (ya direct **Blueprint** use karein jo `render.yaml` auto-detect karega):
   - **Root Directory:** `render_backend`
   - **Runtime:** `Python 3`
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `uvicorn main:app --host 0.0.0.0 --port $PORT`
   - **Instance Type:** `Free`
5. *(Optional)* Environment Variables me `GEMINI_API_KEY` add kar dein.
6. **Create Web Service** dabayein!
7. 2 minute me aapko ek permanent HTTPS URL mil jayega, jaise:
   `https://myraa-ai-backend.onrender.com`

---

## ♾️ Step 2: Server Hamesha Shuru Kaise Rakhein (Zero Sleep!)

Render ka free server 15 minute bina request ke sleep ho jata hai. Isko **24x7 active rakhne** ke liye:

1. [cron-job.org](https://cron-job.org) (100% Free) par ek free account banayein.
2. **Create Cronjob** par click karein:
   - **URL:** `https://<aapka-render-url>.onrender.com/ping`
   - **Schedule:** Every **10 minutes** (`*/10 * * * *`)
3. Save karein! Ab aapka server kabhi sleep nahi hoga aur hamesha instant reply aur cute voice dega!

*(App khud bhi open hone par `/ping` bhejta hai, aur server `RENDER_EXTERNAL_URL` se self-ping bhi karta hai.)*

---

## 📱 Step 3: MYRAA Mobile App me Connect Karein

1. MYRAA AI Mobile App kholein -> **Settings (`⚙️`)** me jayein.
2. **Render Cloud Server URL** me apna link paste karein (e.g. `https://myraa-ai-backend.onrender.com`).
3. **Test & Save** dabayein!
4. Voice Engine me **☁️ Render Cute Neural Voice** select karein (`myraa_sweet`, `myraa_anime`, `myraa_soft`, `myraa_ava`).
