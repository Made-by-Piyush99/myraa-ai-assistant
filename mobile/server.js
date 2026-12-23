/**
 * MYRAA Mobile Voice & AI Companion — Core Server (v2.0.0)
 * Full-duplex real-time voice + text companion for Android (Termux), Render, Railway & Local Web.
 * (Vercel HTTPS deployments automatically route through mobile/api/*.js + direct browser Live).
 */

import express from "express";
import http from "http";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { WebSocketServer } from "ws";
import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
import {
  APP_VERSION,
  LIVE_PRIMARY_MODEL,
  LIVE_EXTENDED_MODEL,
  DEFAULT_SEED_MEMORIES,
  cleanApiKey,
  parseCleanGeminiError,
  testGeminiConnection,
  createEphemeralLiveToken,
  searchYouTubeVideo,
  chatWithMyraa,
  buildLiveConnectConfig
} from "./lib/gemini.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load env (.env in mobile/ or repo root)
const localEnv = path.join(__dirname, ".env");
const rootEnv = path.join(__dirname, "..", ".env");
if (fs.existsSync(localEnv)) {
  dotenv.config({ path: localEnv });
} else if (fs.existsSync(rootEnv)) {
  dotenv.config({ path: rootEnv });
} else {
  dotenv.config();
}

// Memory file resolution (monorepo shared/ -> standalone mobile/)
const sharedMemoriesFile = path.join(__dirname, "..", "shared", "memories.json");
const localMemoriesFile = path.join(__dirname, "memories.json");
const MEMORIES_PATH = fs.existsSync(sharedMemoriesFile) ? sharedMemoriesFile : localMemoriesFile;

// Local config / secrets file
const SECRETS_FILE = path.join(__dirname, "secrets.json");

function loadSecrets() {
  if (fs.existsSync(SECRETS_FILE)) {
    try {
      return JSON.parse(fs.readFileSync(SECRETS_FILE, "utf-8")) || {};
    } catch {
      /* ignore */
    }
  }
  return {};
}

function saveSecrets(data) {
  const current = loadSecrets();
  const merged = { ...current, ...data };
  fs.writeFileSync(SECRETS_FILE, JSON.stringify(merged, null, 2), "utf-8");
  return merged;
}

function getApiKey() {
  const secrets = loadSecrets();
  if (secrets?.geminiApiKey?.trim()) return cleanApiKey(secrets.geminiApiKey);
  return cleanApiKey(process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY || "");
}

function getSelectedVoice() {
  return loadSecrets()?.voice || "Aoede";
}

function getLanguageMode() {
  return loadSecrets()?.languageMode || "hinglish";
}

function loadMemories() {
  try {
    if (fs.existsSync(MEMORIES_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(MEMORIES_PATH, "utf-8"));
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (err) {
    console.error("[Memory] Error loading memories:", err.message);
  }
  return [...DEFAULT_SEED_MEMORIES];
}

function saveMemories(memories) {
  try {
    fs.writeFileSync(MEMORIES_PATH, JSON.stringify(memories, null, 2), "utf-8");
    return true;
  } catch (err) {
    console.error("[Memory] Error saving memories:", err.message);
    return false;
  }
}

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: "2mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/assets", express.static(path.join(__dirname, "public", "assets")));
app.use("/assets", express.static(path.join(__dirname, "..", "assets")));

// ─── REST APIs ──────────────────────────────────────────────────────────────

app.get("/api/health", (_req, res) => {
  res.json({
    status: "online",
    version: APP_VERSION,
    mode: "mobile-voice-v2",
    capabilities: {
      serverWs: true,
      directLive: true,
      textChat: true,
      ephemeralToken: true
    },
    timestamp: new Date().toISOString()
  });
});

app.get("/api/config", (_req, res) => {
  const key = getApiKey();
  const masked = key ? `${key.substring(0, 6)}...${key.substring(key.length - 4)}` : "";
  res.json({
    version: APP_VERSION,
    hasApiKey: Boolean(key),
    apiKeyMasked: masked,
    voice: getSelectedVoice(),
    languageMode: getLanguageMode(),
    platform: "Mobile Web & Termux",
    serverless: false,
    memoryCount: loadMemories().length
  });
});

app.post("/api/config", (req, res) => {
  saveConfigUpdate(req, res);
});

app.post("/api/config/apikey", (req, res) => {
  saveConfigUpdate(req, res);
});

function saveConfigUpdate(req, res) {
  const key = cleanApiKey(req.body?.apiKey);
  const voice = (req.body?.voice || "").trim();
  const languageMode = (req.body?.languageMode || "").trim().toLowerCase();
  const update = {};
  if (key) update.geminiApiKey = key;
  if (voice) update.voice = voice;
  if (["hinglish", "hindi", "english"].includes(languageMode)) {
    update.languageMode = languageMode;
  }

  saveSecrets(update);
  res.json({
    ok: true,
    hasApiKey: Boolean(getApiKey()),
    voice: getSelectedVoice(),
    languageMode: getLanguageMode()
  });
}

app.post("/api/config/test", async (req, res) => {
  const keyToTest = cleanApiKey(req.body?.apiKey) || getApiKey();
  const result = await testGeminiConnection(keyToTest);
  if (result.ok) {
    console.log(`[API Test] Success with ${result.model} in ${result.latencyMs}ms`);
  } else {
    console.error(`[API Test] Failed in ${result.latencyMs || 0}ms:`, result.error);
  }
  res.status(result.status || 200).json(result);
});

app.post("/api/live-token", async (req, res) => {
  const clientKey = cleanApiKey(req.body?.apiKey);
  const key = clientKey || getApiKey();
  if (!key) {
    return res.status(400).json({ ok: false, error: "No API key configured." });
  }
  const tokenRes = await createEphemeralLiveToken(key);
  if (tokenRes.ok) {
    return res.json(tokenRes);
  }
  res.json({
    ok: true,
    directKeyFallback: Boolean(clientKey),
    model: LIVE_PRIMARY_MODEL,
    apiVersion: "v1beta",
    note: tokenRes.error
  });
});

app.post("/api/chat", async (req, res) => {
  const { apiKey: clientKey, message, history, memories: clientMemories, languageMode } = req.body || {};
  const apiKey = cleanApiKey(clientKey) || getApiKey();
  const storedMemories = loadMemories();
  const mergedMemories = Array.isArray(clientMemories) && clientMemories.length > 0 ? clientMemories : storedMemories;

  const result = await chatWithMyraa({
    apiKey,
    message,
    history,
    memories: mergedMemories,
    languageMode: languageMode || getLanguageMode()
  });

  if (result.ok && Array.isArray(result.actions)) {
    const mList = loadMemories();
    let changed = false;
    for (const act of result.actions) {
      if (act.type === "memory_add" && act.memory) {
        mList.push(act.memory);
        changed = true;
      }
    }
    if (changed) saveMemories(mList);
  }

  res.status(result.status || 200).json(result);
});

// Memory APIs (List, Add, Delete)
app.get("/api/memories", (_req, res) => {
  res.json({ memories: loadMemories(), storage: "server-file" });
});

app.post("/api/memories", (req, res) => {
  const { category, text } = req.body || {};
  if (!text || !text.trim()) {
    return res.status(400).json({ ok: false, error: "Memory text is required." });
  }

  const list = loadMemories();
  const newMemory = {
    id: Math.random().toString(36).substring(2, 11),
    category: (category || "preference").trim().toLowerCase(),
    text: text.trim(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  list.push(newMemory);
  saveMemories(list);
  console.log(`[Memory] Added: [${newMemory.category}] ${newMemory.text}`);
  res.json({ ok: true, memory: newMemory, total: list.length });
});

app.delete("/api/memories/:id", (req, res) => {
  const id = req.params.id;
  const list = loadMemories();
  const filtered = list.filter((m) => m.id !== id);
  if (filtered.length === list.length) {
    return res.status(404).json({ ok: false, error: "Memory not found." });
  }

  saveMemories(filtered);
  console.log(`[Memory] Deleted memory ID: ${id}`);
  res.json({ ok: true, remaining: filtered.length });
});

// YouTube Search & Autoplay
app.get("/api/youtube/search", async (req, res) => {
  const query = (req.query.q || "").trim();
  const result = await searchYouTubeVideo(query);
  if (!query) return res.status(400).json(result);
  res.json(result);
});

// ─── WEBSOCKET GEMINI LIVE STREAMING ────────────────────────────────────────

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/live" });

wss.on("connection", async (clientWs, req) => {
  console.log("[Mobile Live] Client connected from mobile web");
  const reqUrl = new URL(req.url || "/live", `http://${req.headers.host || "localhost"}`);
  const apiKey = getApiKey();
  const voiceName = reqUrl.searchParams.get("voice") || getSelectedVoice();
  const languageMode = reqUrl.searchParams.get("lang") || getLanguageMode();

  if (!apiKey) {
    clientWs.send(
      JSON.stringify({
        type: "error",
        error: "NO_API_KEY: Please add and test your Gemini API Key in Settings to talk with Myraa."
      })
    );
    return;
  }

  clientWs.send(JSON.stringify({ type: "status", status: "connecting_gemini" }));

  try {
    const ai = new GoogleGenAI({ apiKey });
    const memories = loadMemories();

    let session = null;
    let connectedLiveModel = "";
    const candidateLiveModels = [LIVE_PRIMARY_MODEL, LIVE_EXTENDED_MODEL];

    const liveCallbacks = {
      onopen: () => {
        console.log(`[Mobile Live] Gemini Live connection open via ${connectedLiveModel || LIVE_PRIMARY_MODEL}!`);
      },
      onmessage: async (message) => {
        try {
          const content = message.serverContent;

          // 1. Audio and text parts from Myraa
          const parts = content?.modelTurn?.parts || [];
          for (const part of parts) {
            if (part.inlineData && part.inlineData.mimeType?.startsWith("audio/")) {
              clientWs.send(
                JSON.stringify({
                  type: "audio",
                  data: part.inlineData.data
                })
              );
            }
            if (part.text) {
              clientWs.send(
                JSON.stringify({
                  type: "transcript",
                  role: "myraa",
                  text: part.text
                })
              );
            }
          }

          // 2. Output & Input Audio Transcriptions (Gemini 3.8 Live)
          const outputTrans = content?.outputTranscription?.text;
          if (outputTrans) {
            clientWs.send(
              JSON.stringify({
                type: "transcript",
                role: "myraa",
                text: outputTrans
              })
            );
          }

          const inputTrans = content?.inputTranscription?.text || content?.userTurn?.parts?.[0]?.text;
          if (inputTrans) {
            clientWs.send(
              JSON.stringify({
                type: "user_transcript",
                text: inputTrans
              })
            );
          }

          // 3. User interruption
          if (content?.interrupted) {
            console.log("[Mobile Live] User interrupted Myraa.");
            clientWs.send(JSON.stringify({ type: "interrupted" }));
          }

          // 4. Turn complete
          if (content?.turnComplete) {
            clientWs.send(JSON.stringify({ type: "turnComplete" }));
          }

          // 5. Function & Tool Calls
          if (message.toolCall?.functionCalls && session) {
            for (const fc of message.toolCall.functionCalls) {
              console.log("[Mobile Tool Call]:", fc.name, fc.args);

              if (fc.name === "playYouTubeMusic") {
                const query = fc.args?.query || "";
                const yt = await searchYouTubeVideo(query);

                clientWs.send(
                  JSON.stringify({
                    type: "youtube_play",
                    query,
                    videoId: yt.videoId || "",
                    embedUrl: yt.embedUrl || ""
                  })
                );

                session.sendToolResponse({
                  functionResponses: [
                    {
                      name: fc.name,
                      id: fc.id,
                      response: {
                        output: {
                          result: yt.ok
                            ? `Playing '${query}' on YouTube player (Video ID: ${yt.videoId})`
                            : `Searched YouTube for '${query}'`
                        }
                      }
                    }
                  ]
                });
              } else if (fc.name === "saveCustomMemory") {
                const category = (fc.args?.category || "general").toLowerCase();
                const text = (fc.args?.text || "").trim();
                if (text) {
                  const mList = loadMemories();
                  const newM = {
                    id: Math.random().toString(36).substring(2, 11),
                    category,
                    text,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                  };
                  mList.push(newM);
                  saveMemories(mList);
                  clientWs.send(JSON.stringify({ type: "memory_sync", memory: newM, memories: mList }));
                  session.sendToolResponse({
                    functionResponses: [
                      {
                        name: fc.name,
                        id: fc.id,
                        response: { output: { result: `Memory captured and stored: ${text}` } }
                      }
                    ]
                  });
                }
              }
            }
          }
        } catch (msgErr) {
          console.error("[Mobile Live Message Handler Error]:", msgErr.message || msgErr);
        }
      },
      onerror: (liveErr) => {
        console.error("[Mobile Live Session Error]:", liveErr?.message || liveErr);
        clientWs.send(JSON.stringify({ type: "error", error: parseCleanGeminiError(liveErr) }));
      },
      onclose: () => {
        console.log("[Mobile Live] Gemini connection closed.");
        clientWs.send(JSON.stringify({ type: "status", status: "session_closed" }));
      }
    };

    for (const lm of candidateLiveModels) {
      try {
        const isExtended = lm === LIVE_EXTENDED_MODEL;
        const liveConfig = buildLiveConnectConfig({
          memories,
          voiceName,
          languageMode,
          extendedThinking: isExtended
        });
        connectedLiveModel = lm;
        session = await ai.live.connect({
          model: lm,
          config: liveConfig,
          callbacks: liveCallbacks
        });
        break;
      } catch (liveErr) {
        console.warn(`[Mobile Live] Connecting with ${lm} failed: ${liveErr.message || liveErr}. Trying next...`);
        session = null;
      }
    }

    if (!session) {
      throw new Error("Could not connect to Gemini 3.8 Live models. Please verify your API key and connection.");
    }

    console.log(`[Mobile Live] Gemini Live session connected successfully via ${connectedLiveModel}!`);
    clientWs.send(
      JSON.stringify({
        type: "status",
        status: "ready",
        voice: voiceName,
        languageMode,
        model: connectedLiveModel
      })
    );

    clientWs.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());

        if ((msg.type === "audio_chunk" || msg.type === "audio") && msg.data) {
          session.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: "audio/pcm;rate=16000"
            }
          });
        } else if (msg.type === "audio_stream_end") {
          session.sendRealtimeInput({ audioStreamEnd: true });
        } else if (msg.type === "text" && msg.text) {
          session.sendRealtimeInput({
            text: msg.text
          });
        }
      } catch (err) {
        console.error("[Mobile Live] Error sending input to Gemini:", err.message);
      }
    });

    clientWs.on("close", () => {
      console.log("[Mobile Live] Mobile client disconnected.");
      try {
        session.close();
      } catch {
        /* ignore */
      }
    });
  } catch (err) {
    console.error("[Mobile Live Init Failure]:", err.message || err);
    clientWs.send(
      JSON.stringify({
        type: "error",
        error: `Gemini Connection Failed: ${parseCleanGeminiError(err)}`
      })
    );
  }
});

server.on("error", (err) => {
  if (err?.code === "EADDRINUSE") {
    console.error(`\n[!] Port ${PORT} already in use!`);
    console.error("    Purana server band karne ke liye Termux me run karein: killall node");
    console.error(`    Ya dusre port par chalayein: PORT=${Number(PORT) + 1} node server.js\n`);
    process.exit(1);
  }
  console.error("[Mobile Server Error]:", err?.message || err);
  process.exit(1);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log("\n==================================================");
  console.log(`   🌸 MYRAA Mobile Companion v${APP_VERSION} Ready! 🌸`);
  console.log(`   Local URL   : http://localhost:${PORT}`);
  console.log(`   Network URL : http://0.0.0.0:${PORT}`);
  console.log("==================================================\n");
});
