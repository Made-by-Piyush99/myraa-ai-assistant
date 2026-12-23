/**
 * MYRAA Mobile 2.0 — Browser-Direct Gemini Live Client (Vercel Cloud HTTPS Mode)
 * Connects directly from mobile Chrome to Gemini 3.8 Live over WebSockets
 * using either a server-minted ephemeral token (v1alpha) or the user's own API key.
 */

import { GoogleGenAI, Modality, Type, Behavior } from "@google/genai";

const BASE_PERSONA = `
You are Myraa, a warm, soft-spoken, cute anime heroine companion (age 18-22) on a live voice call with TECH!
- Your name is Myraa.
- DEFAULT SPEAKING STYLE: Speak in sweet, friendly Hinglish (Hindi + English blend).
- DYNAMIC LANGUAGE SWITCHING: If TECH asks to change language (e.g. "English me baat karo", "Hindi me bolo"), switch immediately and speak smoothly in that language!
- NEVER say "As an AI model" or "How may I assist you today?". Sound like a caring, affectionate friend.
- Call playYouTubeMusic when asked to play a song or music.
- Call saveCustomMemory when TECH shares personal facts, goals, or preferences.
`.trim();

function buildMemorySystemInstruction(memories = [], languageMode = "hinglish") {
  let langDirective = "";
  if (languageMode === "english") {
    langDirective = "\n[ACTIVE LANGUAGE]: Speak warmly in natural English unless TECH switches languages.\n";
  } else if (languageMode === "hindi") {
    langDirective = "\n[ACTIVE LANGUAGE]: Speak sweetly in natural Hindi unless TECH switches languages.\n";
  } else {
    langDirective = "\n[ACTIVE LANGUAGE]: Speak naturally in sweet Hinglish (Hindi + English mix).\n";
  }

  if (!memories.length) return BASE_PERSONA + langDirective;
  const lines = memories.slice(-25).map((m) => `- [${m.category || "general"}] ${m.text}`).join("\n");
  return `${BASE_PERSONA}${langDirective}\n=== MYRAA PERSISTENT MEMORIES ===\n${lines}\n=================================`;
}

export class DirectGeminiLiveClient {
  constructor(handlers) {
    this.handlers = handlers || {};
    this.session = null;
    this.closed = false;
  }

  async connect({ apiKey, voiceName = "Aoede", memories = [], languageMode = "hinglish" }) {
    this.closed = false;
    this.handlers.onStatus?.("connecting_gemini");

    // 1. Try minting ephemeral token on backend (protects server-held keys on Vercel)
    let connectApiKey = apiKey;
    let apiVersion = "v1beta";
    let targetModel = "gemini-3.8-live";

    try {
      const tokenRes = await fetch("/api/live-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey })
      });
      const tokenData = await tokenRes.json();
      if (tokenData.ok && tokenData.token) {
        connectApiKey = tokenData.token;
        apiVersion = tokenData.apiVersion || "v1alpha";
        targetModel = tokenData.model || "gemini-3.8-live";
      } else if (!tokenData.ok && !apiKey) {
        throw new Error(tokenData.error || "API key required for live session.");
      }
    } catch (err) {
      if (!apiKey) throw err;
    }

    if (!connectApiKey) {
      throw new Error("Please add and save your Gemini API Key in Settings first.");
    }

    const ai = new GoogleGenAI({
      apiKey: connectApiKey,
      httpOptions: { apiVersion }
    });

    const systemInstruction = buildMemorySystemInstruction(memories, languageMode);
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
          functionDeclarations: [
            {
              name: "playYouTubeMusic",
              description: "Plays any song, music, or video on YouTube.",
              parameters: {
                type: Type.OBJECT,
                properties: {
                  query: { type: Type.STRING, description: "Song title or artist" }
                },
                required: ["query"]
              }
            },
            {
              name: "saveCustomMemory",
              description: "Saves a personal fact, goal, or preference into Myraa's memory.",
              parameters: {
                type: Type.OBJECT,
                properties: {
                  category: { type: Type.STRING, description: "identity, preference, goal, project, or general" },
                  text: { type: Type.STRING, description: "Fact to remember" }
                },
                required: ["category", "text"]
              }
            }
          ]
        }
      ]
    };

    const modelsToTry = [targetModel, "gemini-3.8-live-extended-thinking"];
    let connectedModel = "";
    let lastErr = null;

      for (const m of modelsToTry) {
      try {
        const useExt = m === "gemini-3.8-live-extended-thinking";
        const modConfig = useExt
          ? {
              ...config,
              thinkingConfig: { thinkingLevel: "low" },
              tools: [
                {
                  functionDeclarations: config.tools[0].functionDeclarations.map((fd) => ({
                    ...fd,
                    behavior: Behavior.NON_BLOCKING
                  }))
                }
              ]
            }
          : config;

        connectedModel = m;
        this.session = await ai.live.connect({
          model: m,
          config: modConfig,
          callbacks: {
            onopen: () => {
              this.handlers.onReady?.({ voice: voiceName, model: connectedModel, languageMode });
            },
            onmessage: (message) => this.handleServerMessage(message),
            onerror: (err) => {
              this.handlers.onError?.(err?.message || "Direct Gemini Live connection error.");
            },
            onclose: () => {
              if (!this.closed) {
                this.handlers.onClose?.();
              }
            }
          }
        });
        break;
      } catch (e) {
        lastErr = e;
        this.session = null;
      }
    }

    if (!this.session) {
      throw lastErr || new Error("Could not connect directly to Gemini 3.8 Live.");
    }
  }

  async handleServerMessage(message) {
    const content = message?.serverContent;
    if (content?.modelTurn?.parts) {
      for (const part of content.modelTurn.parts) {
        if (part.inlineData?.data && part.inlineData.mimeType?.startsWith("audio/")) {
          this.handlers.onAudio?.(part.inlineData.data);
        }
        if (part.text) {
          this.handlers.onTranscript?.(part.text);
        }
      }
    }

    if (content?.outputTranscription?.text) {
      this.handlers.onTranscript?.(content.outputTranscription.text);
    }

    const userText = content?.inputTranscription?.text || content?.userTurn?.parts?.[0]?.text;
    if (userText) {
      this.handlers.onUserTranscript?.(userText);
    }

    if (content?.interrupted) {
      this.handlers.onInterrupted?.();
    }

    if (content?.turnComplete) {
      this.handlers.onTurnComplete?.();
    }

    if (message?.toolCall?.functionCalls && this.session) {
      for (const fc of message.toolCall.functionCalls) {
        if (fc.name === "playYouTubeMusic") {
          const query = fc.args?.query || "";
          let yt = { ok: false, videoId: "", embedUrl: "" };
          try {
            const r = await fetch(`/api/youtube/search?q=${encodeURIComponent(query)}`);
            yt = await r.json();
          } catch {
            /* ignore */
          }
          this.handlers.onYouTubePlay?.({
            query,
            videoId: yt.videoId || "",
            embedUrl: yt.embedUrl || ""
          });
          this.session.sendToolResponse({
            functionResponses: [
              {
                name: fc.name,
                id: fc.id,
                response: {
                  output: {
                    result: yt.ok ? `Playing '${query}' on YouTube` : `Searched YouTube for '${query}'`
                  }
                }
              }
            ]
          });
        } else if (fc.name === "saveCustomMemory") {
          const category = (fc.args?.category || "general").toLowerCase();
          const text = (fc.args?.text || "").trim();
          if (text) {
            this.handlers.onSaveMemory?.({ category, text });
            this.session.sendToolResponse({
              functionResponses: [
                {
                  name: fc.name,
                  id: fc.id,
                  response: { output: { result: `Saved memory: ${text}` } }
                }
              ]
            });
          }
        }
      }
    }
  }

  sendAudioChunk(base64Data) {
    if (!this.session || this.closed) return;
    this.session.sendRealtimeInput({
      audio: { data: base64Data, mimeType: "audio/pcm;rate=16000" }
    });
  }

  sendAudioStreamEnd() {
    if (!this.session || this.closed) return;
    this.session.sendRealtimeInput({ audioStreamEnd: true });
  }

  sendText(text) {
    if (!this.session || this.closed || !text) return;
    this.session.sendRealtimeInput({ text });
  }

  close() {
    this.closed = true;
    try {
      this.session?.close();
    } catch {
      /* ignore */
    }
    this.session = null;
  }
}
