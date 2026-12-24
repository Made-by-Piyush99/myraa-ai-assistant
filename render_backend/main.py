import asyncio
import base64
import io
import json
import logging
import os
import re
import struct
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import edge_tts
try:
    from gtts import gTTS
except ImportError:
    gTTS = None
import httpx
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, JSONResponse, Response
from pydantic import BaseModel

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
logger = logging.getLogger("myraa-render-backend")

START_TIME = time.time()
DATA_DIR = Path(os.environ.get("MYRAA_DATA_DIR", "./data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
STATE_FILE = DATA_DIR / "state.json"

VOICE_PROFILES: Dict[str, Dict[str, str]] = {
    "myraa_sweet": {
        "voice": "hi-IN-SwaraNeural",
        "pitch": "+16Hz",
        "rate": "+4%",
        "label": "MYRAA Sweet (Hindi/Hinglish Cute)",
    },
    "myraa_anime": {
        "voice": "en-US-AnaNeural",
        "pitch": "+10Hz",
        "rate": "+3%",
        "label": "MYRAA Anime (Bubbly Cute)",
    },
    "myraa_soft": {
        "voice": "en-IN-NeerjaNeural",
        "pitch": "+12Hz",
        "rate": "+0%",
        "label": "MYRAA Soft (Calm Indian)",
    },
    "myraa_ava": {
        "voice": "en-US-AvaMultilingualNeural",
        "pitch": "+12Hz",
        "rate": "+4%",
        "label": "MYRAA Ava (Multilingual Natural)",
    },
    "hi-IN-SwaraNeural": {
        "voice": "hi-IN-SwaraNeural",
        "pitch": "+14Hz",
        "rate": "+3%",
        "label": "Swara Neural (Cute Tuned)",
    },
    "en-US-AnaNeural": {
        "voice": "en-US-AnaNeural",
        "pitch": "+8Hz",
        "rate": "+2%",
        "label": "Ana Neural (Cute Anime)",
    },
    "en-IN-NeerjaNeural": {
        "voice": "en-IN-NeerjaNeural",
        "pitch": "+10Hz",
        "rate": "+0%",
        "label": "Neerja Neural (Soft)",
    },
}

DEFAULT_STATE: Dict[str, Any] = {
    "colab_tts_url": os.environ.get("COLAB_TTS_URL", ""),
    "prefer_colab": False,
    "default_voice": "myraa_sweet",
    "requests_served": 0,
    "tts_generated": 0,
    "memories": [
        {"id": "1", "title": "Creator", "detail": "Piyush (Piyu) - Creator & Developer of MYRAA AI"},
        {"id": "2", "title": "Language", "detail": "Natural Hindi / Hinglish companion tone"},
        {"id": "3", "title": "Capabilities", "detail": "Skydive Screen Pilot, Touch Accessibility, Local :3002 & Render Cloud"},
    ],
}


def load_state() -> Dict[str, Any]:
    if STATE_FILE.exists():
        try:
            data = json.loads(STATE_FILE.read_text(encoding="utf-8"))
            merged = {**DEFAULT_STATE, **data}
            return merged
        except Exception as exc:
            logger.warning("Failed to load state file: %s", exc)
    return dict(DEFAULT_STATE)


def save_state(state: Dict[str, Any]) -> None:
    try:
        STATE_FILE.write_text(json.dumps(state, indent=2, ensure_ascii=False), encoding="utf-8")
    except Exception as exc:
        logger.warning("Failed to save state file: %s", exc)


app_state = load_state()


async def keep_alive_loop() -> None:
    """Self-ping loop when RENDER_EXTERNAL_URL is configured."""
    external_url = os.environ.get("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
    if not external_url:
        logger.info("RENDER_EXTERNAL_URL not set; skipping self-ping loop.")
        return

    ping_target = f"{external_url}/ping"
    logger.info("Always-on keep-alive loop started for %s", ping_target)
    async with httpx.AsyncClient(timeout=10.0) as client:
        while True:
            await asyncio.sleep(540)  # every 9 minutes
            try:
                resp = await client.get(ping_target)
                logger.info("Keep-alive ping status=%s", resp.status_code)
            except Exception as exc:
                logger.warning("Keep-alive ping failed: %s", exc)


@asynccontextmanager
async def lifespan(app: FastAPI):
    task = asyncio.create_task(keep_alive_loop())
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


app = FastAPI(
    title="MYRAA AI Always-On Cloud Backend",
    description="24/7 Cloud Backend for MYRAA Android App: Cute Neural TTS, Skydive Screen Vision Planner, Gemini Proxy & Memory Sync.",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class SpeakRequest(BaseModel):
    text: str
    voice: Optional[str] = "myraa_sweet"
    pitch: Optional[str] = None
    rate: Optional[str] = None
    lang: Optional[str] = "hi"
    use_colab: Optional[bool] = None
    apiKey: Optional[str] = None


class ConfigUpdateRequest(BaseModel):
    colab_tts_url: Optional[str] = None
    prefer_colab: Optional[bool] = None
    default_voice: Optional[str] = None


class MemoryItem(BaseModel):
    id: Optional[str] = None
    title: str
    detail: str


class ChatRequest(BaseModel):
    query: str
    history: Optional[List[Dict[str, Any]]] = None
    apiKey: Optional[str] = None
    systemPrompt: Optional[str] = None


class SkydivePlanRequest(BaseModel):
    goal: str
    screenTree: Any
    screenWidth: int = 1080
    screenHeight: int = 2400
    step: int = 1
    history: Optional[List[Dict[str, Any]]] = None
    apiKey: Optional[str] = None


def clean_speech_text(text: str) -> str:
    cleaned = re.sub(r"[*_~`#]+", "", text or "").strip()
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned[:1200]


def normalize_offset(val: Optional[str], unit: str, default: str) -> str:
    if not val:
        return default
    v = val.strip()
    if re.match(r"^[+-]?\d+(Hz|%)$", v):
        if not v.startswith(("+", "-")):
            v = "+" + v
        return v
    return default


async def synthesize_edge_mp3(text: str, voice_key: str, pitch: Optional[str], rate: Optional[str]) -> bytes:
    profile = VOICE_PROFILES.get(voice_key or "", VOICE_PROFILES["myraa_sweet"])
    edge_voice = profile["voice"]
    final_pitch = normalize_offset(pitch, "Hz", profile["pitch"])
    final_rate = normalize_offset(rate, "%", profile["rate"])

    # If user picked a Hindi text with an English-only voice (Ana), swap seamlessly or keep Swara for Devanagari
    if edge_voice == "en-US-AnaNeural" and re.search(r"[\u0900-\u097F]", text):
        edge_voice = "hi-IN-SwaraNeural"
        final_pitch = "+18Hz"

    communicate = edge_tts.Communicate(
        text=text,
        voice=edge_voice,
        pitch=final_pitch,
        rate=final_rate,
    )
    chunks: List[bytes] = []
    async for chunk in communicate.stream():
        if chunk.get("type") == "audio":
            chunks.append(chunk["data"])
    audio_bytes = b"".join(chunks)
    if not audio_bytes:
        raise RuntimeError("Empty audio returned from Edge Neural TTS")
    return audio_bytes


async def try_colab_tts(text: str, lang: str = "hi") -> Optional[bytes]:
    colab_url = (app_state.get("colab_tts_url") or "").strip()
    if not colab_url:
        return None
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            res = await client.post(colab_url, json={"text": text, "lang": lang})
            if res.status_code == 200 and len(res.content) > 256:
                return res.content
    except Exception as exc:
        logger.info("Colab TTS unavailable, using Edge Neural fallback: %s", exc)
    return None


def wrap_pcm_wav(pcm: bytes, sample_rate: int = 24000) -> bytes:
    header = struct.pack(
        "<4sI4s4sIHHIIHH4sI",
        b"RIFF", 36 + len(pcm), b"WAVE",
        b"fmt ", 16, 1, 1, sample_rate, sample_rate * 2, 2, 16,
        b"data", len(pcm),
    )
    return header + pcm


async def try_gemini_aoede_tts(text: str, api_key: str) -> Optional[bytes]:
    if not api_key:
        return None
    url = f"https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key={api_key}"
    payload = {
        "contents": [{"parts": [{"text": f"Speak warmly, softly, and cutely like a friendly AI companion: {text}"}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {"voiceConfig": {"prebuiltVoiceConfig": {"voiceName": "Aoede"}}},
        },
    }
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            res = await client.post(url, json=payload)
            if res.status_code == 200:
                data = res.json()
                parts = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
                for part in parts:
                    inline = part.get("inlineData")
                    if inline and inline.get("data"):
                        raw = base64.b64decode(inline["data"])
                        mime = (inline.get("mimeType") or "").lower()
                        return wrap_pcm_wav(raw) if ("pcm" in mime or "l16" in mime or "wav" not in mime) else raw
    except Exception as exc:
        logger.warning("Gemini Aoede fallback failed: %s", exc)
    return None


def synthesize_gtts_mp3(text: str) -> bytes:
    if gTTS is None:
        raise RuntimeError("gTTS not installed")
    is_hindi = bool(re.search(r"[\u0900-\u097F]", text)) or bool(
        re.search(r"\b(hai|hoon|kya|karo|aap|main|aur|se|me|ko|ki|ka|nahi|haan|thik|namaste|piyu)\b", text, re.I)
    )
    buf = io.BytesIO()
    tts = gTTS(text=text, lang="hi" if is_hindi else "en", tld="co.in", slow=False)
    tts.write_to_fp(buf)
    return buf.getvalue()


async def synthesize_best_audio(
    text: str,
    voice_key: str = "myraa_sweet",
    pitch: Optional[str] = None,
    rate: Optional[str] = None,
    api_key: Optional[str] = None,
) -> Tuple[bytes, str, str]:
    try:
        mp3 = await synthesize_edge_mp3(text, voice_key, pitch, rate)
        return mp3, "audio/mpeg", "edge-tts"
    except Exception as edge_err:
        logger.warning("Edge TTS failed (%s), trying fallback engines...", edge_err)

    key = (api_key or os.environ.get("GEMINI_API_KEY", "")).strip()
    if key:
        wav = await try_gemini_aoede_tts(text, key)
        if wav:
            return wav, "audio/wav", "gemini-aoede"

    mp3_fallback = await asyncio.to_thread(synthesize_gtts_mp3, text)
    return mp3_fallback, "audio/mpeg", "gtts-co-in"


@app.api_route("/", methods=["GET", "HEAD"], response_class=HTMLResponse)
async def home_dashboard():
    uptime = int(time.time() - START_TIME)
    return f"""
    <!DOCTYPE html>
    <html>
    <head>
      <title>MYRAA AI Cloud Server</title>
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <style>
        body {{ font-family: system-ui, sans-serif; background: #070711; color: #f1f5f9; padding: 24px; max-width: 720px; margin: 0 auto; }}
        .card {{ background: rgba(255,255,255,0.05); border: 1px solid rgba(139,92,246,0.35); border-radius: 16px; padding: 20px; margin-bottom: 16px; }}
        h1 {{ background: linear-gradient(135deg, #c084fc, #38bdf8); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }}
        .badge {{ display: inline-block; padding: 4px 10px; border-radius: 999px; background: rgba(16,185,129,0.2); color: #34d399; font-size: 12px; font-weight: 600; }}
        input, select, button {{ width: 100%; padding: 10px; margin-top: 8px; border-radius: 10px; border: 1px solid rgba(255,255,255,0.12); background: #0f1021; color: #fff; }}
        button {{ background: linear-gradient(135deg, #8b5cf6, #06b6d4); border: none; font-weight: 600; cursor: pointer; }}
      </style>
    </head>
    <body>
      <div class="card">
        <span class="badge">● 24/7 ONLINE ON RENDER</span>
        <h1>MYRAA AI Always-On Backend</h1>
        <p>Uptime: <strong>{uptime}s</strong> | TTS Served: <strong>{app_state.get('tts_generated', 0)}</strong></p>
      </div>
      <div class="card">
        <h3>Test Cute Neural Voice</h3>
        <input id="txt" value="Namaste Piyu! Main MYRAA hoon, ab main Render cloud server se hamesha online hoon!" />
        <select id="voice">
          <option value="myraa_sweet">MYRAA Sweet (Swara Cute Hinglish)</option>
          <option value="myraa_anime">MYRAA Anime (Ana Bubbly)</option>
          <option value="myraa_soft">MYRAA Soft (Neerja Calm)</option>
          <option value="myraa_ava">MYRAA Ava (Multilingual)</option>
        </select>
        <button onclick="playVoice()">Speak Now</button>
        <audio id="player" controls style="width:100%; margin-top:12px;"></audio>
      </div>
      <script>
        async function playVoice() {{
          const res = await fetch('/api/speak', {{
            method: 'POST',
            headers: {{'Content-Type': 'application/json'}},
            body: JSON.stringify({{ text: document.getElementById('txt').value, voice: document.getElementById('voice').value }})
          }});
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const p = document.getElementById('player');
          p.src = url;
          p.play();
        }}
      </script>
    </body>
    </html>
    """


@app.api_route("/health", methods=["GET", "HEAD"])
@app.api_route("/ping", methods=["GET", "HEAD"])
@app.api_route("/api/health", methods=["GET", "HEAD"])
async def health():
    app_state["requests_served"] = app_state.get("requests_served", 0) + 1
    return {
        "ok": True,
        "status": "online",
        "service": "MYRAA AI Render Cloud Backend",
        "uptimeSeconds": int(time.time() - START_TIME),
        "ttsGenerated": app_state.get("tts_generated", 0),
        "defaultVoice": app_state.get("default_voice", "myraa_sweet"),
        "colabConfigured": bool(app_state.get("colab_tts_url")),
        "voices": [
            {"id": k, "label": v["label"], "voice": v["voice"]}
            for k, v in VOICE_PROFILES.items()
            if k.startswith("myraa_")
        ],
    }


@app.post("/api/speak")
@app.post("/speak")
async def speak_post(req: SpeakRequest):
    cleaned = clean_speech_text(req.text)
    if not cleaned:
        raise HTTPException(status_code=400, detail="Text is empty")

    use_colab = req.use_colab if req.use_colab is not None else app_state.get("prefer_colab", False)
    if use_colab:
        colab_audio = await try_colab_tts(cleaned, req.lang or "hi")
        if colab_audio:
            app_state["tts_generated"] = app_state.get("tts_generated", 0) + 1
            save_state(app_state)
            return Response(content=colab_audio, media_type="audio/wav")

    try:
        voice_id = req.voice or app_state.get("default_voice", "myraa_sweet")
        audio_bytes, media_type, engine_used = await synthesize_best_audio(
            cleaned, voice_id, req.pitch, req.rate, req.apiKey
        )
        app_state["tts_generated"] = app_state.get("tts_generated", 0) + 1
        save_state(app_state)
        return Response(
            content=audio_bytes,
            media_type=media_type,
            headers={"Cache-Control": "no-store", "X-MYRAA-Voice-Engine": engine_used},
        )
    except Exception as exc:
        logger.exception("TTS synthesis failed")
        raise HTTPException(status_code=500, detail=f"TTS error: {exc}")


@app.get("/api/speak")
async def speak_get(
    text: str = Query(..., min_length=1),
    voice: str = Query("myraa_sweet"),
    pitch: Optional[str] = Query(None),
    rate: Optional[str] = Query(None),
):
    cleaned = clean_speech_text(text)
    audio_bytes, media_type, engine_used = await synthesize_best_audio(cleaned, voice, pitch, rate)
    app_state["tts_generated"] = app_state.get("tts_generated", 0) + 1
    return Response(content=audio_bytes, media_type=media_type, headers={"X-MYRAA-Voice-Engine": engine_used})


@app.get("/api/config")
async def get_config():
    return {
        "ok": True,
        "colab_tts_url": app_state.get("colab_tts_url", ""),
        "prefer_colab": app_state.get("prefer_colab", False),
        "default_voice": app_state.get("default_voice", "myraa_sweet"),
    }


@app.post("/api/config")
async def update_config(req: ConfigUpdateRequest):
    if req.colab_tts_url is not None:
        app_state["colab_tts_url"] = req.colab_tts_url.strip()
    if req.prefer_colab is not None:
        app_state["prefer_colab"] = req.prefer_colab
    if req.default_voice and req.default_voice in VOICE_PROFILES:
        app_state["default_voice"] = req.default_voice
    save_state(app_state)
    return {"ok": True, "config": await get_config()}


@app.get("/api/memories")
async def list_memories():
    return {"ok": True, "memories": app_state.get("memories", [])}


@app.post("/api/memories")
async def add_memory(item: MemoryItem):
    memories = app_state.setdefault("memories", [])
    new_item = {
        "id": item.id or str(int(time.time() * 1000)),
        "title": item.title.strip(),
        "detail": item.detail.strip(),
    }
    memories.append(new_item)
    save_state(app_state)
    return {"ok": True, "memory": new_item, "memories": memories}


async def call_gemini_with_fallback(payload: Dict[str, Any], api_key: str) -> Dict[str, Any]:
    models = ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-2.5-pro"]
    last_err: Any = {"error": {"message": "No Gemini response"}}
    async with httpx.AsyncClient(timeout=25.0) as client:
        for model in models:
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
            try:
                res = await client.post(url, json=payload)
                data = res.json()
                if res.status_code == 200 and data.get("candidates"):
                    return {"ok": True, "model": model, "data": data}
                last_err = data
                if res.status_code in (400, 403):
                    break
            except Exception as exc:
                last_err = {"error": {"message": str(exc)}}
    return {"ok": False, "error": last_err}


@app.post("/api/chat")
async def cloud_chat(req: ChatRequest):
    api_key = (req.apiKey or os.environ.get("GEMINI_API_KEY", "")).strip()
    if not api_key:
        raise HTTPException(status_code=400, detail="Missing Gemini API key")

    contents = list(req.history or [])
    contents.append({"role": "user", "parts": [{"text": req.query}]})
    sys_text = req.systemPrompt or (
        "You are MYRAA, a warm, cute, helpful AI companion built by Piyush (Piyu). "
        "Reply in natural, concise Hindi/Hinglish and call the user Piyu."
    )
    payload = {
        "systemInstruction": {"parts": [{"text": sys_text}]},
        "contents": contents[-10:],
    }
    result = await call_gemini_with_fallback(payload, api_key)
    if not result["ok"]:
        return JSONResponse(status_code=502, content=result["error"])
    return result["data"]


@app.post("/api/skydive/plan")
async def skydive_plan(req: SkydivePlanRequest):
    """
    Skydive Screen-Pilot Planner:
    Inspects the Android screen UI tree (interactive elements with centerX, centerY, text, desc)
    and returns the exact next Android touch/input/navigation action in strict JSON.
    """
    api_key = (req.apiKey or os.environ.get("GEMINI_API_KEY", "")).strip()
    if not api_key:
        raise HTTPException(status_code=400, detail="Missing Gemini API key for Skydive Planner")

    tree_str = json.dumps(req.screenTree, ensure_ascii=False)[:12000]
    history_str = json.dumps(req.history or [], ensure_ascii=False)[-2500:]

    prompt = f"""You are MYRAA Skydive Autonomous Android Pilot.
Goal: {req.goal}
Screen size: {req.screenWidth}x{req.screenHeight}
Current Step: {req.step}
Previous steps: {history_str}

Current visible UI tree (buttons, inputs, labels with coordinates):
{tree_str}

Return ONLY valid JSON with ONE next action to move toward the goal:
{{
  "action": "tap" | "click_text" | "type_text" | "swipe" | "open_app" | "back" | "home" | "wait" | "done",
  "x": 540,
  "y": 1200,
  "text": "text to type or click",
  "app": "app name like whatsapp or youtube",
  "direction": "down" | "up" | "left" | "right",
  "speech": "short cute Hinglish update for Piyu",
  "reason": "why this action"
}}
Rules:
1. If an input box needs text, use "type_text" (or tap the input box first if not focused).
2. If you see a target button with centerX/centerY, prefer "tap" with exact centerX and centerY, or "click_text".
3. If the goal is achieved, return action="done" with a sweet Hinglish confirmation in "speech".
4. Do not wrap JSON in markdown code fences."""

    payload = {
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"responseMimeType": "application/json", "temperature": 0.2},
    }
    result = await call_gemini_with_fallback(payload, api_key)
    if not result["ok"]:
        return JSONResponse(status_code=502, content=result["error"])

    try:
        raw_text = result["data"]["candidates"][0]["content"]["parts"][0]["text"]
        plan = json.loads(raw_text)
        return {"ok": True, "model": result["model"], "plan": plan}
    except Exception as exc:
        return {"ok": False, "error": f"Invalid planner JSON: {exc}"}
