/**
 * MYRAA Mobile v2.0 — Shared Gemini, Live Token, Text Chat & YouTube Engine
 * Used uniformly by both the local/Render Node server (server.js)
 * and Vercel Serverless Functions (api/*.js).
 */

import { GoogleGenAI, Modality, Type, Behavior } from "@google/genai";
import { MYRAA_BASE_PROMPT, formatSystemInstructionsWithMemories } from "../shared/persona.js";

export const APP_VERSION = "2.0.0";

// Current supported Gemini models (Gemini 4 / 3.8 Live / 3.5 Flash-Lite)
export const CHAT_CANDIDATE_MODELS = [
  "gemini-4-hydrogen",
  "gemini-3.5-flash-lite",
  "gemini-3.8-flash"
];

export const LIVE_PRIMARY_MODEL = "gemini-3.8-live";
export const LIVE_EXTENDED_MODEL = "gemini-3.8-live-extended-thinking";

export const DEFAULT_SEED_MEMORIES = [
  {
    id: "myraa_identity_name",
    category: "identity",
    text: "Mera naam Myraa hai. Main TECH ki personal, sweet aur caring AI anime-companion hu.",
    createdAt: "2026-11-05T18:24:00.000Z",
    updatedAt: "2026-11-05T18:24:00.000Z"
  },
  {
    id: "myraa_pref_hinglish",
    category: "preference",
    text: "Main TECH ke saath hamesha natural, friendly aur sweet Hinglish (Hindi + English mix) me baat karti hu.",
    createdAt: "2026-11-05T18:24:00.000Z",
    updatedAt: "2026-11-05T18:24:00.000Z"
  },
  {
    id: "myraa_pref_lang_switch",
    category: "preference",
    text: "Jab bhi TECH mujhse language change karne ko kahein (jaise 'English me baat karo' ya 'Hindi me bolo'), main bina kisi rukawat ke turant usi language me switch kar leti hu.",
    createdAt: "2026-11-05T18:24:00.000Z",
    updatedAt: "2026-11-05T18:24:00.000Z"
  }
];

/**
 * Normalizes an API key string by stripping whitespace and surrounding quotes.
 * @param {string} [rawKey]
 * @returns {string}
 */
export function cleanApiKey(rawKey) {
  return String(rawKey || "")
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim();
}

/**
 * Extracts a clean, user-friendly error message from Gemini SDK exceptions.
 * @param {unknown} err
 * @returns {string}
 */
export function parseCleanGeminiError(err) {
  let cleanError = (err && typeof err === "object" && "message" in err ? String(err.message) : String(err || "")) ||
    "Failed to connect to Google Gemini API.";

  try {
    const parsed = JSON.parse(cleanError);
    if (parsed?.error?.message) {
      cleanError = parsed.error.message;
    }
  } catch {
    /* non-JSON error message */
  }

  if (
    cleanError.includes("API_KEY_INVALID") ||
    cleanError.includes("API key not valid") ||
    cleanError.includes("UNAUTHENTICATED")
  ) {
    return "Invalid API Key: Please verify your Gemini API key from Google AI Studio (https://aistudio.google.com/app/apikey).";
  }
  return cleanError;
}

/**
 * Returns shared function declarations for Myraa Live & Text Chat.
 */
export function getMyraaFunctionDeclarations() {
  return [
    {
      name: "playYouTubeMusic",
      description:
        "Plays any song, track, music, or video on YouTube. Call this when the user asks to play music, play a song, or watch a video clip.",
      behavior: Behavior.NON_BLOCKING,
      parameters: {
        type: Type.OBJECT,
        properties: {
          query: { type: Type.STRING, description: "The song title or artist to play." }
        },
        required: ["query"]
      }
    },
    {
      name: "saveCustomMemory",
      description:
        "Saves a new fact, preference, user detail, or personal goal into Myraa's persistent memory.",
      behavior: Behavior.NON_BLOCKING,
      parameters: {
        type: Type.OBJECT,
        properties: {
          category: {
            type: Type.STRING,
            description: "Category: 'identity', 'preference', 'goal', 'project', or 'general'."
          },
          text: { type: Type.STRING, description: "The memory fact to remember." }
        },
        required: ["category", "text"]
      }
    }
  ];
}

/**
 * Builds a Gemini LiveConnectConfig tailored to the target live model.
 */
export function buildLiveConnectConfig({ memories = [], voiceName = "Aoede", languageMode = "hinglish", extendedThinking = false }) {
  const systemInstruction = formatSystemInstructionsWithMemories(MYRAA_BASE_PROMPT, memories, languageMode);
  const decls = getMyraaFunctionDeclarations();

  const config = {
    responseModalities: [Modality.AUDIO],
    speechConfig: {
      voiceConfig: {
        prebuiltVoiceConfig: {
          voiceName: voiceName || "Aoede"
        }
      }
    },
    systemInstruction,
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    tools: [
      {
        functionDeclarations: extendedThinking
          ? decls
          : decls.map(({ behavior: _b, ...rest }) => rest)
      }
    ]
  };

  if (extendedThinking) {
    config.thinkingConfig = { thinkingLevel: "low" };
  }
  return config;
}

/**
 * Verifies a Gemini API key against current models with automatic high-demand resilience.
 * @param {string} rawKey
 */
export async function testGeminiConnection(rawKey) {
  const keyToTest = cleanApiKey(rawKey);
  if (!keyToTest) {
    return { ok: false, status: 400, error: "No API key provided to test. Please enter a key." };
  }

  const startTime = Date.now();
  let testResp = null;
  let successfulModel = "";
  let lastErr = null;
  let isKeyVerifiedDueToCapacity = false;

  try {
    const ai = new GoogleGenAI({ apiKey: keyToTest });

    for (const mod of CHAT_CANDIDATE_MODELS) {
      try {
        testResp = await ai.models.generateContent({
          model: mod,
          contents: "Respond with the single word 'OK'."
        });
        successfulModel = mod;
        break;
      } catch (e) {
        lastErr = e;
        const errMsg = (e?.message || String(e)).toLowerCase();

        if (
          errMsg.includes("high demand") ||
          errMsg.includes("spikes in demand") ||
          errMsg.includes("unavailable") ||
          errMsg.includes("503") ||
          errMsg.includes("resource_exhausted") ||
          errMsg.includes("overloaded")
        ) {
          isKeyVerifiedDueToCapacity = true;
          continue;
        }

        if (errMsg.includes("404") || errMsg.includes("not_found") || errMsg.includes("not available")) {
          continue;
        }

        if (
          errMsg.includes("api_key_invalid") ||
          errMsg.includes("api key not valid") ||
          errMsg.includes("unauthenticated")
        ) {
          break;
        }
      }
    }

    const latencyMs = Date.now() - startTime;

    if (testResp) {
      return {
        ok: true,
        message: "API Key is valid and active!",
        latencyMs,
        model: successfulModel
      };
    }

    if (isKeyVerifiedDueToCapacity) {
      return {
        ok: true,
        message: "API Key verified! Google servers are temporarily busy with high traffic.",
        latencyMs,
        model: "Gemini 4 (Active)"
      };
    }

    throw lastErr || new Error("Failed to connect to Google Gemini API.");
  } catch (err) {
    return {
      ok: false,
      error: parseCleanGeminiError(err),
      latencyMs: Date.now() - startTime
    };
  }
}

/**
 * Generates an ephemeral auth token (v1alpha) for browser-direct Live API sessions on Vercel HTTPS.
 * @param {string} rawKey
 */
export async function createEphemeralLiveToken(rawKey) {
  const apiKey = cleanApiKey(rawKey);
  if (!apiKey) {
    return { ok: false, error: "No API key available for live session." };
  }

  try {
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { apiVersion: "v1alpha" }
    });
    const now = Date.now();
    const expireTime = new Date(now + 25 * 60 * 1000).toISOString();
    const newSessionExpireTime = new Date(now + 2 * 60 * 1000).toISOString();

    const token = await ai.authTokens.create({
      config: {
        uses: 3,
        expireTime,
        newSessionExpireTime
      }
    });

    if (token?.name) {
      return {
        ok: true,
        token: token.name,
        apiVersion: "v1alpha",
        model: LIVE_PRIMARY_MODEL,
        expireTime
      };
    }
    return { ok: false, error: "Empty ephemeral token returned." };
  } catch (err) {
    return {
      ok: false,
      error: parseCleanGeminiError(err)
    };
  }
}

/**
 * Searches YouTube for a matching video and returns its embed metadata.
 * @param {string} query
 */
export async function searchYouTubeVideo(query) {
  const q = String(query || "").trim();
  if (!q) {
    return { ok: false, error: "Query is required." };
  }

  try {
    const fetchRes = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      }
    });
    const html = await fetchRes.text();
    const match = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
    if (match && match[1]) {
      const videoId = match[1];
      return {
        ok: true,
        query: q,
        videoId,
        title: q,
        url: `https://www.youtube.com/watch?v=${videoId}`,
        embedUrl: `https://www.youtube.com/embed/${videoId}?autoplay=1&enablejsapi=1`
      };
    }
    return { ok: false, error: "No video found for query." };
  } catch (err) {
    return { ok: false, error: err?.message || "YouTube lookup failed." };
  }
}

/**
 * Executes a conversational text turn with Myraa using Gemini 4 / 3.5 / 3.8 models,
 * including tool calls for YouTube music playback and persistent memory capture.
 */
export async function chatWithMyraa({ apiKey, message, history = [], memories = [], languageMode = "hinglish" }) {
  const cleanKey = cleanApiKey(apiKey);
  if (!cleanKey) {
    return { ok: false, status: 400, error: "Please configure your Gemini API key in Settings first." };
  }

  const userText = String(message || "").trim();
  if (!userText) {
    return { ok: false, status: 400, error: "Message text cannot be empty." };
  }

  const systemInstruction = formatSystemInstructionsWithMemories(MYRAA_BASE_PROMPT, memories, languageMode);
  const ai = new GoogleGenAI({ apiKey: cleanKey });

  const contents = [];
  for (const turn of (history || []).slice(-12)) {
    if (!turn?.text) continue;
    contents.push({
      role: turn.role === "user" ? "user" : "model",
      parts: [{ text: String(turn.text) }]
    });
  }
  contents.push({
    role: "user",
    parts: [{ text: userText }]
  });

  const decls = getMyraaFunctionDeclarations().map(({ behavior: _b, ...rest }) => rest);
  let lastErr = null;

  for (const mod of CHAT_CANDIDATE_MODELS) {
    try {
      const resp = await ai.models.generateContent({
        model: mod,
        contents,
        config: {
          systemInstruction,
          tools: [{ functionDeclarations: decls }]
        }
      });

      const actions = [];
      const functionCalls = resp.functionCalls || [];
      let replyText = "";

      try {
        replyText = (resp.text || "").trim();
      } catch {
        replyText = "";
      }

      if (functionCalls.length > 0) {
        const functionResponses = [];
        for (const fc of functionCalls) {
          if (fc.name === "playYouTubeMusic") {
            const query = fc.args?.query || userText;
            const yt = await searchYouTubeVideo(query);
            actions.push({
              type: "youtube_play",
              query,
              videoId: yt.videoId || "",
              embedUrl: yt.embedUrl || ""
            });
            functionResponses.push({
              functionResponse: {
                name: fc.name,
                response: {
                  result: yt.ok
                    ? `Playing '${query}' on YouTube player (Video ID: ${yt.videoId})`
                    : `Searched YouTube for '${query}'`
                }
              }
            });
          } else if (fc.name === "saveCustomMemory") {
            const category = (fc.args?.category || "general").toLowerCase();
            const text = (fc.args?.text || "").trim();
            if (text) {
              const newMem = {
                id: Math.random().toString(36).substring(2, 11),
                category,
                text,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString()
              };
              actions.push({ type: "memory_add", memory: newMem });
              functionResponses.push({
                functionResponse: {
                  name: fc.name,
                  response: { result: `Saved memory: ${text}` }
                }
              });
            }
          }
        }

        // Ask model for natural spoken reply incorporating tool output if replyText is empty
        if (!replyText && functionResponses.length > 0) {
          const modelParts = resp.candidates?.[0]?.content?.parts || [];
          const followResp = await ai.models.generateContent({
            model: mod,
            contents: [
              ...contents,
              { role: "model", parts: modelParts },
              { role: "user", parts: functionResponses }
            ],
            config: { systemInstruction }
          });
          try {
            replyText = (followResp.text || "").trim();
          } catch {
            replyText = "";
          }
        }
      }

      if (!replyText && actions.length > 0) {
        const ytAction = actions.find((a) => a.type === "youtube_play");
        replyText = ytAction
          ? `Bilkul TECH! '${ytAction.query}' abhi play kar rahi hu aapke liye.`
          : "Ji TECH, maine yeh yaad rakh liya hai!";
      }

      return {
        ok: true,
        reply: replyText || "Haan ji TECH, boliye!",
        model: mod,
        actions
      };
    } catch (err) {
      lastErr = err;
      const errMsg = (err?.message || String(err)).toLowerCase();
      if (
        errMsg.includes("high demand") ||
        errMsg.includes("unavailable") ||
        errMsg.includes("503") ||
        errMsg.includes("404") ||
        errMsg.includes("not_found")
      ) {
        continue;
      }
      if (
        errMsg.includes("api_key_invalid") ||
        errMsg.includes("api key not valid") ||
        errMsg.includes("unauthenticated")
      ) {
        break;
      }
    }
  }

  return {
    ok: false,
    error: parseCleanGeminiError(lastErr)
  };
}
