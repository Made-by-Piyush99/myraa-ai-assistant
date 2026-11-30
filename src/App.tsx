import { useState, useEffect, useRef } from "react";
import { MyraaAudioSession, LiveState } from "./lib/audio";
import { MyraaCoreVisualizer, MyraaEmotion } from "./components/MyraaCoreVisualizer";
import { BrowserAgent } from "./components/BrowserAgent";
import { 
  Power, 
  Volume2, 
  Info, 
  Sparkles, 
  Globe, 
  Maximize2, 
  MessageSquareOff, 
  Compass, 
  CircleAlert,
  MicOff,
  Mic,
  X,
  Brain,
  Monitor,
  Play,
  Pause,
  Square,
  RefreshCw,
  Settings as SettingsIcon,
  ShieldAlert,
  Chrome,
  Send,
  Terminal,
  CheckCircle2,
  Cpu
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import { Memory, MemoryCategory } from "./lib/memoryTypes";
import { MemoryDashboard } from "./components/MemoryDashboard";
import { SettingsPanel } from "./components/SettingsPanel";
import { AudioWaveform } from "./components/AudioWaveform";
import { MyraaSettings, DEFAULT_SETTINGS, loadSettings, saveSettings } from "./lib/settingsStore";
import { MyraaWakeWordDetector } from "./lib/wakeWord";
import { avatarIntentController } from "./lib/avatar/intentController";

export default function App() {
  const [state, setState] = useState<LiveState>("disconnected");

  // Real-time Screen Sharing states
  const [isScreenSharing, setIsScreenSharing] = useState<boolean>(false);
  const [isScreenSharingPaused, setIsScreenSharingPaused] = useState<boolean>(false);
  const [screenVisionMode, setScreenVisionMode] = useState<boolean>(true);

  // References to preserve state across intervals
  const screenStreamRef = useRef<MediaStream | null>(null);
  const screenVideoRef = useRef<HTMLVideoElement | null>(null);
  const screenCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const screenIntervalRef = useRef<any>(null);

  const isPausedRef = useRef<boolean>(false);
  const screenVisionRef = useRef<boolean>(true);
  const stateRef = useRef<LiveState>("disconnected");

  // Sync state changes with refs to totally prevent stale closures in callbacks
  useEffect(() => {
    isPausedRef.current = isScreenSharingPaused;
  }, [isScreenSharingPaused]);

  useEffect(() => {
    screenVisionRef.current = screenVisionMode;
  }, [screenVisionMode]);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  // Clean up streaming intervals on unmount
  useEffect(() => {
    return () => {
      if (screenIntervalRef.current) {
        clearInterval(screenIntervalRef.current);
      }
    };
  }, []);

  const captureFrameAndSend = () => {
    // Permission governance check using fresh ref
    if (!settingsRef.current.allowScreenVision) {
      return;
    }

    const video = screenVideoRef.current;
    if (!video || isPausedRef.current || !screenVisionRef.current) {
      return;
    }

    if (stateRef.current === "disconnected") {
      return;
    }

    try {
      if (video.videoWidth === 0 || video.videoHeight === 0) return;

      if (!screenCanvasRef.current) {
        screenCanvasRef.current = document.createElement("canvas");
      }
      const canvas = screenCanvasRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      // Restrict maximum resolution size to keep payload light for Gemini Live
      const maxDim = 960;
      let width = video.videoWidth;
      let height = video.videoHeight;

      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }

      canvas.width = width;
      canvas.height = height;

      ctx.drawImage(video, 0, 0, width, height);

      // Highly compressed JPEG standard is optimized and preserves details perfectly
      const dataUrl = canvas.toDataURL("image/jpeg", 0.55);
      const base64 = dataUrl.split(",")[1];

      if (sessionRef.current && stateRef.current !== "disconnected") {
        sessionRef.current.sendVideoFrame(base64);
      }
    } catch (err) {
      console.error("[Screen Capture] Failed drawing frame to canvas:", err);
    }
  };

  const startScreenSharing = async () => {
    setErrorText(null);
    try {
      let stream: MediaStream | null = null;

      // 1. Primary path: standard getDisplayMedia (handled by Electron via setDisplayMediaRequestHandler)
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({
          video: {
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 5 }
          },
          audio: false
        });
      } catch (displayErr: any) {
        console.warn("[Screen Capture] getDisplayMedia error, attempting desktopCapturer fallback:", displayErr.message);

        // 2. Electron fallback: use desktopCapturer source ID via preload bridge
        if ((window as any).myraa?.getScreenSources) {
          const sources = await (window as any).myraa.getScreenSources();
          if (sources && sources.length > 0) {
            const screenSource = sources.find((s: any) => s.id.startsWith("screen")) || sources[0];
            stream = await (navigator.mediaDevices as any).getUserMedia({
              audio: false,
              video: {
                mandatory: {
                  chromeMediaSource: "desktop",
                  chromeMediaSourceId: screenSource.id,
                  maxWidth: 1280,
                  maxHeight: 720,
                  maxFrameRate: 5
                }
              }
            });
          }
        }
        if (!stream) {
          throw displayErr;
        }
      }

      screenStreamRef.current = stream;

      const video = document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;
      video.play().catch(e => console.error("Video play warning:", e));
      screenVideoRef.current = video;

      setIsScreenSharing(true);
      setIsScreenSharingPaused(false);

      // Stop handling when native stop sharing bar button ends
      stream.getVideoTracks()[0].onended = () => {
        stopScreenSharing();
      };

      // Set up frame capture interval (one frame every 2 seconds is highly robust, preventing overload)
      if (screenIntervalRef.current) {
        clearInterval(screenIntervalRef.current);
      }
      screenIntervalRef.current = setInterval(() => {
        captureFrameAndSend();
      }, 2000);

      // Promptly capture first frame immediately
      setTimeout(() => {
        captureFrameAndSend();
      }, 500);

    } catch (e: any) {
      console.error("Screen sharing permission declined or missing API:", e);
      if (e.name !== "NotAllowedError") {
        setErrorText(`Could not capture screen: ${e.message || e}`);
      }
    }
  };

  const stopScreenSharing = () => {
    if (screenIntervalRef.current) {
      clearInterval(screenIntervalRef.current);
      screenIntervalRef.current = null;
    }

    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (e) {}
      });
      screenStreamRef.current = null;
    }

    if (screenVideoRef.current) {
      screenVideoRef.current.pause();
      screenVideoRef.current = null;
    }

    setIsScreenSharing(false);
    setIsScreenSharingPaused(false);
  };

  const pauseScreenSharing = () => {
    setIsScreenSharingPaused(true);
  };

  const resumeScreenSharing = () => {
    setIsScreenSharingPaused(false);
    // Refresh first frame immediately
    setTimeout(() => {
      captureFrameAndSend();
    }, 100);
  };

  const switchScreenShare = async () => {
    if (screenStreamRef.current) {
      screenStreamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (e) {}
      });
    }
    await startScreenSharing();
  };

  const [activeEmotion, setActiveEmotion] = useState<MyraaEmotion>("idle");
  const [themeColor, setThemeColor] = useState<string>("charcoal");
  const [userCaption, setUserCaption] = useState<string>("");
  const [characterState, setCharacterState] = useState<"idle" | "thinking" | "talking">("idle");
  const [isInterrupted, setIsInterrupted] = useState<boolean>(false);
  const interruptTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const detectEmotionFromText = (text: string): MyraaEmotion => {
    const lower = text.toLowerCase();
    if (lower.includes("haha") || lower.includes("lol") || lower.includes("funny") || lower.includes("joke") || lower.includes("hehe") || lower.includes("wink")) return "playful";
    if (lower.includes("happy") || lower.includes("harmony") || lower.includes("glad") || lower.includes("joy") || lower.includes("wonderful") || lower.includes("love") || lower.includes("smile") || lower.includes("khush") || lower.includes("badhiya") || lower.includes("mst")) return "happy";
    if (lower.includes("wow") || lower.includes("awesome") || lower.includes("excited") || lower.includes("amazing") || lower.includes("yay") || lower.includes("incredible") || lower.includes("wah")) return "excited";
    if (lower.includes("really?") || lower.includes("curious") || lower.includes("interest") || lower.includes("tell me more") || lower.includes("why") || lower.includes("how") || lower.includes("wonder") || lower.includes("kaise") || lower.includes("kyun")) return "curious";
    if (lower.includes("think") || lower.includes("calculat") || lower.includes("analyz") || lower.includes("hmmm") || lower.includes("process") || lower.includes("let me see") || lower.includes("soch") || lower.includes("check")) return "thinking";
    if (lower.includes("proud") || lower.includes("achieved") || lower.includes("expert") || lower.includes("skill") || lower.includes("confidence") || lower.includes("succeed")) return "proud";
    if (lower.includes("sad") || lower.includes("sorry") || lower.includes("unfortunate") || lower.includes("grief") || lower.includes("bad") || lower.includes("regret") || lower.includes("alas") || lower.includes("cry")) return "sad";
    if (lower.includes("shock") || lower.includes("surprise") || lower.includes("gasp") || lower.includes("unexpected") || lower.includes("seriously") || lower.includes("oh my") || lower.includes("arre") || lower.includes("whoa")) return "surprised";
    if (lower.includes("blush") || lower.includes("shy") || lower.includes("embarrass") || lower.includes("nervous") || lower.includes("oops") || lower.includes("sorry about")) return "embarrassed";
    if (lower.includes("what?") || lower.includes("confus") || lower.includes("puzzled") || lower.includes("dont know") || lower.includes("not sure") || lower.includes("wait")) return "confused";
    return "idle";
  };
  const [modelCaption, setModelCaption] = useState<string>("");
  const [activeProjectorUrl, setActiveProjectorUrl] = useState<string | null>(null);
  const [showGuide, setShowGuide] = useState<boolean>(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  // Myraa Autopilot system controller state
  const [browserTrigger, setBrowserTrigger] = useState<{
    type: string;
    args: any;
    id: string;
    callback: (res: any) => void;
  } | null>(null);

  // Myraa recollections database core state
  const [memories, setMemories] = useState<Memory[]>([]);
  const [showMemoryDashboard, setShowMemoryDashboard] = useState<boolean>(false);

  // V2: Settings + wake word state + fresh settingsRef to prevent stale closures in WS callbacks
  const [settings, setSettings] = useState<MyraaSettings>(() => loadSettings());
  const settingsRef = useRef<MyraaSettings>(settings);
  useEffect(() => { settingsRef.current = settings; }, [settings]);
  const [showSettings, setShowSettings] = useState<boolean>(false);
  const showSettingsRef = useRef<boolean>(false);
  useEffect(() => { showSettingsRef.current = showSettings; }, [showSettings]);
  const [emergencyStopped, setEmergencyStopped] = useState<boolean>(false);

  // Live HUD Telemetry: Agent status, Dual Browser Mode, Chrome CDP :9222, DPI
  const [agentOnline, setAgentOnline] = useState<boolean>(false);
  const [agentToolCount, setAgentToolCount] = useState<number>(0);
  const [browserMode, setBrowserMode] = useState<"builtin" | "external">("builtin");
  const [chromeCdpRunning, setChromeCdpRunning] = useState<boolean>(false);
  const [dpiScaling, setDpiScaling] = useState<number>(100);
  const [switchingBrowser, setSwitchingBrowser] = useState<boolean>(false);

  // Text command bar + pending prompt queued while connecting
  const [commandInput, setCommandInput] = useState<string>("");
  const pendingPromptRef = useRef<string | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setStatusToast(msg);
    setTimeout(() => setStatusToast((cur) => (cur === msg ? null : cur)), 4200);
  };

  // Sync Emergency Kill Switch + Live Telemetry & Keyboard Shortcuts
  useEffect(() => {
    let mounted = true;
    const pollTelemetry = async () => {
      try {
        const [safRes, ahRes, cdpRes] = await Promise.all([
          fetch("/api/safety/status", { cache: "no-store" }),
          fetch("/api/agent-health", { cache: "no-store" }),
          fetch("/api/browser/cdp-status?port=9222", { cache: "no-store" }),
        ]);
        if (!mounted) return;
        if (safRes.ok) {
          const data = await safRes.json();
          setEmergencyStopped(Boolean(data.emergency_stopped));
          if (data.browser_mode === "external" || data.browser_mode === "builtin") {
            setBrowserMode(data.browser_mode);
          }
          if (data.dpi?.scaling_percent) setDpiScaling(data.dpi.scaling_percent);
        }
        if (ahRes.ok) {
          const ah = await ahRes.json();
          setAgentOnline(Boolean(ah.online));
          if (ah.tool_count) setAgentToolCount(Number(ah.tool_count));
        }
        if (cdpRes.ok) {
          const cdp = await cdpRes.json();
          setChromeCdpRunning(Boolean(cdp.running));
        }
      } catch {
        /* non-fatal during boot */
      }
    };
    pollTelemetry();
    const timer = setInterval(pollTelemetry, 4500);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key === "Escape") {
        e.preventDefault();
        void fetch("/api/safety/stop", { method: "POST" })
          .then((r) => r.json())
          .then((d) => {
            if (mounted) {
              setEmergencyStopped(Boolean(d.emergency_stopped ?? true));
              showToast("Emergency Kill Switch Activated");
            }
          })
          .catch(() => {});
      } else if (e.key === "Escape") {
        if (showSettingsRef.current) setShowSettings(false);
        setShowGuide(false);
        setShowMemoryDashboard(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      mounted = false;
      clearInterval(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const handleToggleKillSwitch = async () => {
    try {
      const endpoint = emergencyStopped ? "/api/safety/resume" : "/api/safety/stop";
      const res = await fetch(endpoint, { method: "POST" });
      if (res.ok) {
        const data = await res.json();
        const stopped = Boolean(data.emergency_stopped);
        setEmergencyStopped(stopped);
        showToast(stopped ? "Emergency Stop Activated" : "Automation Resumed");
      }
    } catch {
      /* ignore */
    }
  };

  const handleSwitchBrowserMode = async (targetMode: "builtin" | "external") => {
    if (switchingBrowser) return;
    setSwitchingBrowser(true);
    try {
      if (targetMode === "external" && !chromeCdpRunning) {
        // Auto-launch Chrome CDP on port 9222 first for frictionless UX!
        showToast("Launching Chrome with Remote Debugging (:9222)...");
        const launchRes = await fetch("/api/browser/launch-cdp?port=9222", { method: "POST" });
        if (launchRes.ok) {
          const lData = await launchRes.json();
          if (lData.running) setChromeCdpRunning(true);
        }
      }
      const res = await fetch("/api/browser/switch-mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: targetMode, port: 9222 }),
      });
      const data = await res.json();
      if (res.ok && data?.ok !== false && data?.result?.switched !== false) {
        setBrowserMode(targetMode);
        showToast(
          targetMode === "external"
            ? "Browser connected to External Chrome (:9222)"
            : "Browser switched to Built-in Chromium"
        );
      } else {
        const err = data?.result?.result || data?.error || "Check Settings -> System -> External Chrome (:9222)";
        showToast(err);
      }
    } catch {
      showToast("Desktop Agent unreachable — check Settings -> System");
    } finally {
      setSwitchingBrowser(false);
    }
  };

  const handleSendCommand = async (rawText?: string) => {
    const prompt = (rawText ?? commandInput).trim();
    if (!prompt) return;
    if (!rawText) setCommandInput("");

    // Immediate zero-latency local intent routing for avatar animations, walking, jumping, dancing, expressions
    const localIntent = avatarIntentController.handleLocalUserText(prompt);
    if (localIntent.matched) {
      showToast(localIntent.actionSummary || "Animation updated");
      if (localIntent.pureAvatarCommand && state === "disconnected") {
        return;
      }
    }

    if (!sessionRef.current) return;

    if (state === "disconnected") {
      pendingPromptRef.current = prompt;
      showToast("Waking MYRAA to run command...");
      await handleToggleConnection();
      return;
    }

    const sent = sessionRef.current.sendTextMessage(prompt);
    if (!sent) {
      pendingPromptRef.current = prompt;
    }
  };

  // Flush queued text prompt automatically once live connection settles
  useEffect(() => {
    if ((state === "listening" || state === "speaking") && pendingPromptRef.current && sessionRef.current) {
      const queued = pendingPromptRef.current;
      pendingPromptRef.current = null;
      setTimeout(() => {
        sessionRef.current?.sendTextMessage(queued);
      }, 350);
    }
  }, [state]);

  // V2: Wake word detector instance (Web Speech API, lives for the app lifetime)
  const wakeDetectorRef = useRef<MyraaWakeWordDetector | null>(null);
  // Ref indirection so the wake-word callback always calls the latest connect
  // handler, regardless of where it's declared in the component body.
  const connectHandlerRef = useRef<() => void>(() => {});

  // Initialize wake detector once on mount.
  useEffect(() => {
    const det = new MyraaWakeWordDetector();
    wakeDetectorRef.current = det;
    return () => {
      det.stop();
    };
  }, []);

  // Start / stop wake word detection when the setting changes.
  useEffect(() => {
    const det = wakeDetectorRef.current;
    if (!det) return;
    if (settings.wakeWordEnabled && state === "disconnected") {
      det.start({
        phrase: settings.wakePhrase,
        sensitivity: settings.sensitivity,
        onTriggered: () => {
          // When wake word fires, stop detector and connect MYRAA.
          det.stop();
          connectHandlerRef.current();
        },
      });
    } else {
      det.stop();
    }
  }, [settings.wakeWordEnabled, settings.wakePhrase, settings.sensitivity, state]);

  // Handle settings changes: persist to localStorage + update state.
  const handleSettingsChange = (patch: Partial<MyraaSettings>) => {
    const next = saveSettings(patch);
    setSettings(next);
  };

  const sessionRef = useRef<MyraaAudioSession | null>(null);

  // Fetch initial recollections from backend database
  useEffect(() => {
    fetch("/api/memories")
      .then(res => res.json())
      .then(data => {
        if (Array.isArray(data)) {
          setMemories(data);
        }
      })
      .catch(err => console.error("Initial persistent recollections load failure:", err));
  }, []);

  const handleAddManualMemory = async (category: MemoryCategory, text: string) => {
    try {
      const resp = await fetch("/api/memories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, text })
      });
      const saved = await resp.json();
      if (saved && saved.id) {
        setMemories((prev) => [...prev, saved]);
      }
    } catch (err) {
      console.error("Manual database recollect upload error:", err);
    }
  };

  const handleDeleteMemory = async (id: string) => {
    try {
      const resp = await fetch(`/api/memories/${id}`, {
        method: "DELETE"
      });
      const resObj = await resp.json();
      if (resObj && resObj.success) {
        setMemories((prev) => prev.filter(m => m.id !== id));
      }
    } catch (err) {
      console.error("Manual memory delete execution failed:", err);
    }
  };

  // Initialize the audio session handlers once on mount
  useEffect(() => {
    sessionRef.current = new MyraaAudioSession({
      onStateChange: (newState) => {
        setState(newState);
        if (newState === "disconnected") {
          // Reset captions on disconnect
          setUserCaption("");
          setModelCaption("");
          setActiveEmotion("idle");
          setCharacterState("idle");
        } else if (newState === "listening") {
          // Return to receptive resting state
          setActiveEmotion("idle");
          setCharacterState("idle");
        } else if (newState === "speaking") {
          setIsInterrupted(false);
          setCharacterState("talking");
        }
      },
      onInterrupted: () => {
        setIsInterrupted(true);
        setCharacterState("idle");
        avatarIntentController.onContextEvent("interrupted");
        if (interruptTimerRef.current) clearTimeout(interruptTimerRef.current);
        interruptTimerRef.current = setTimeout(() => setIsInterrupted(false), 750);
      },
      onTranscription: (role, text) => {
        if (role === "user") {
          setUserCaption(text);
          // Auto-clear the other caption when user starts talking
          setModelCaption("");
          const voiceIntent = avatarIntentController.handleLocalUserText(text);
          if (!voiceIntent.matched) {
            if (/^(hi|hello|hey|namaste|namaskar|good morning|good evening)\b/i.test(text.trim())) {
              avatarIntentController.onContextEvent("user_greeting");
            } else {
              avatarIntentController.onContextEvent("user_speech_start");
            }
          }
          setCharacterState("thinking");
        } else if (role === "model") {
          setModelCaption((prev) => {
            const next = prev + text;
            const newEmotion = detectEmotionFromText(next);
            setActiveEmotion(newEmotion);
            return next;
          });
          // Clear user caption when model replies
          setUserCaption("");
        }
      },
      onToolCall: (name, args, callback) => {
        console.log(`[App] Tool call triggered: ${name}`, args);

        // Structured 2D character animation, movement, dance, jump & expression tools
        const avatarTools = [
          "play_animation",
          "set_expression",
          "move_character",
          "set_gaze",
          "queue_animation",
          "stop_animation",
          "reset_character_pose",
        ];
        if (avatarTools.includes(name)) {
          const toolRes = avatarIntentController.executeStructuredTool(name, args || {});
          callback(toolRes.ok ? { result: toolRes.result || "ok" } : { error: toolRes.error || "Animation error" });
          return;
        }

        setCharacterState("thinking");
        avatarIntentController.onContextEvent("ai_reasoning");
        
        // Target: real Google Chrome / Default Browser for all tabs, searches, and sites
        if (name === "openChrome" || name === "openNewTab" || name === "openWebsite" || name === "browserOpen" || name === "browserTabAction") {
          if (!settingsRef.current.allowChromeAccess) {
            callback({ error: "Permission Denied: Google Chrome & Web Automation is disabled in Settings > Permissions." });
            return;
          }
          const targetUrl = args.url || "https://www.google.com";
          window.open(targetUrl, "_blank", "noopener,noreferrer");
          callback({ result: `Opened ${targetUrl} on your desktop in real Google Chrome.` });
          return;
        }

        // Direct YouTube Music Playback on Real Screen
        if (name === "playYouTubeMusic") {
          if (!settingsRef.current.allowChromeAccess) {
            callback({ error: "Permission Denied: Chrome automation is disabled in Settings > Permissions." });
            return;
          }
          const query = args.query || args.song || "trending music";
          const chromeUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}`;
          window.open(chromeUrl, "_blank", "noopener,noreferrer");
          callback({ result: `Opened YouTube for "${query}" in real Google Chrome.` });
          return;
        }

        const browserTools = [
          "browserSearch",
          "browserClick",
          "browserMediaControl",
          "browserScroll",
          "browserType",
          "browserGoBack"
        ];

        if (browserTools.includes(name)) {
          // Bring up the Holographic Browser Controller if it is not active
          if (!activeProjectorUrl) {
            let startingUrl = "https://youtube.com";
            if (name === "playYouTubeMusic" && (args.query || args.song)) {
              startingUrl = `https://youtube.com/results?search_query=${encodeURIComponent(args.query || args.song)}`;
            } else if ((name === "browserOpen" || name === "openWebsite") && args.url) {
              startingUrl = args.url;
            }
            setActiveProjectorUrl(startingUrl);
          }

          // Map instructions directly onto Browser Agent
          setBrowserTrigger({
            type: name === "openWebsite" ? "browserOpen" : name,
            args,
            id: Math.random().toString(),
            callback: (res) => {
              callback(res);
              setBrowserTrigger(null);
            }
          });
        } else if (name === "changeBackground") {
          const colorName = args.color?.toLowerCase();
          const validColors = ["violet", "crimson", "emerald", "celestial", "gold", "rose", "charcoal"];
          
          if (colorName && validColors.includes(colorName)) {
            setThemeColor(colorName);
            callback({ result: `Successfully shifted aesthetic atmosphere to ${colorName}.` });
          } else {
            callback({ error: `Unsupported color '${colorName}'. Supported themes are: ${validColors.join(", ")}` });
          }
        } else {
          callback({ error: `Tool ${name} is not implemented.` });
        }
      },
      onError: (err) => {
        setErrorText(err);
      },
      onMemorySync: (updatedMemories) => {
        console.log("[App] WebSocket memories sync triggered:", updatedMemories);
        if (Array.isArray(updatedMemories)) {
          setMemories(updatedMemories);
        }
      },
      onTaskEvent: (phase) => {
        if (phase === "started") {
          avatarIntentController.onContextEvent("browser_task_started");
        } else if (phase === "completed") {
          avatarIntentController.onContextEvent("browser_task_completed");
        } else if (phase === "failed") {
          avatarIntentController.onContextEvent("browser_task_failed");
        }
      }
    });

    return () => {
      if (sessionRef.current) {
        sessionRef.current.disconnect();
      }
    };
  }, []);

  const handleToggleConnection = async () => {
    setErrorText(null);
    if (!sessionRef.current) return;

    if (state === "disconnected") {
      await sessionRef.current.connect();
    } else {
      sessionRef.current.disconnect();
    }
  };
  // V2: keep the ref in sync so the wake-word callback calls this exact handler.
  connectHandlerRef.current = handleToggleConnection;

  // Maps theme colors to CSS ambient light spots
  const getAmbientStyles = () => {
    switch (themeColor) {
      case "violet":
        return "from-purple-950/40 via-violet-950/20 to-slate-950";
      case "crimson":
        return "from-red-950/40 via-orange-950/20 to-slate-950";
      case "emerald":
        return "from-emerald-950/40 via-teal-950/20 to-slate-950";
      case "celestial":
        return "from-sky-950/45 via-indigo-950/25 to-slate-950";
      case "gold":
        return "from-amber-950/30 via-yellow-950/15 to-slate-950";
      case "rose":
        return "from-rose-950/40 via-pink-950/20 to-slate-950";
      case "charcoal":
      default:
        return "from-slate-900/50 via-slate-950/30 to-slate-950";
    }
  };

  const getThemeTextGlow = () => {
    switch (themeColor) {
      case "violet": return "text-purple-400 drop-shadow-[0_0_12px_rgba(168,85,247,0.5)]";
      case "crimson": return "text-rose-400 drop-shadow-[0_0_12px_rgba(244,63,94,0.5)]";
      case "emerald": return "text-emerald-400 drop-shadow-[0_0_12px_rgba(16,185,129,0.5)]";
      case "celestial": return "text-sky-400 drop-shadow-[0_0_12px_rgba(14,165,233,0.5)]";
      case "gold": return "text-amber-400 drop-shadow-[0_0_12px_rgba(245,158,11,0.5)]";
      case "rose": return "text-pink-400 drop-shadow-[0_0_12px_rgba(244,63,94,0.5)]";
      case "charcoal":
      default:
        return "text-indigo-400 drop-shadow-[0_0_12px_rgba(99,102,241,0.5)]";
    }
  };

  const getOrbRingColor = () => {
    switch (state) {
      case "listening": return "border-indigo-500/50 shadow-[0_0_30px_rgba(99,102,241,0.3)] bg-indigo-500/10";
      case "speaking": return "border-purple-500/70 shadow-[0_0_40px_rgba(168,85,247,0.4)] bg-purple-500/10";
      case "connecting": return "border-amber-500/50 animate-pulse bg-amber-500/10";
      case "disconnected":
      default:
        return "border-white/10 hover:border-indigo-500/30 bg-white/5";
    }
  };

  return (
    <div
      id="myraa-holographic-desktop"
      className={`relative w-full h-screen overflow-hidden bg-[#030308] bg-gradient-to-br ${getAmbientStyles()} text-white theme-transition flex flex-col justify-between p-4 sm:p-7 select-none`}
    >
      {/* Ambient Background Gradients */}
      <div className="absolute top-[-12%] left-[-10%] w-[520px] h-[520px] bg-purple-900/15 rounded-full blur-[130px] pointer-events-none" />
      <div className="absolute bottom-[-12%] right-[-10%] w-[620px] h-[620px] bg-cyan-900/15 rounded-full blur-[150px] pointer-events-none" />
      <div className="absolute top-[22%] right-[12%] w-[320px] h-[320px] bg-indigo-800/10 rounded-full blur-[110px] pointer-events-none" />

      {/* Subtle Tactical Grid Overlay */}
      <div className="absolute inset-0 bg-[linear-gradient(rgba(255,255,255,0.015)_1px,transparent_1px),linear-gradient(90deg,rgba(255,255,255,0.015)_1px,transparent_1px)] bg-[size:36px_36px] pointer-events-none opacity-40" />

      {/* FULL VIEWPORT HOLOGRAPHIC STAGE */}
      <div className="absolute inset-0 z-0 pointer-events-none select-none">
        <MyraaCoreVisualizer
          session={sessionRef.current}
          state={state}
          themeColor={themeColor}
          activeEmotion={activeEmotion}
          characterState={characterState}
          isInterrupted={isInterrupted}
          modelText={modelCaption}
        />
      </div>

      {/* HEADER HUD BAR — Accessible frosted glass bar with live telemetry & 1-click dual browser control */}
      <header className="relative z-30 flex flex-wrap items-center justify-between gap-3 w-full max-w-6xl mx-auto px-4 py-2.5 rounded-2xl border border-white/10 bg-[#070812]/70 backdrop-blur-xl shadow-[0_8px_32px_rgba(0,0,0,0.45)] select-none">
        <div className="flex items-center gap-3.5">
          <div className="flex items-center gap-2.5">
            <span
              className={`w-2 h-2 rounded-full transition-colors ${
                state === "speaking"
                  ? "bg-purple-400 shadow-[0_0_10px_rgba(192,132,252,0.9)]"
                  : state === "listening"
                  ? "bg-cyan-400 shadow-[0_0_10px_rgba(34,211,238,0.9)] animate-pulse"
                  : state === "connecting"
                  ? "bg-amber-400 animate-ping"
                  : "bg-slate-500"
              }`}
            />
            <span className="text-sm font-semibold tracking-[0.35em] text-white uppercase font-display">
              MYRAA
            </span>
          </div>

          {/* Agent Status Pill */}
          <button
            type="button"
            onClick={() => setShowSettings(true)}
            aria-label={agentOnline ? `Desktop agent online with ${agentToolCount} tools` : "Desktop agent offline"}
            className="hidden md:flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-white/10 bg-white/[0.04] hover:bg-white/[0.08] text-[11px] font-mono text-slate-300 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
            title="View Agent & System Diagnostics"
          >
            <Cpu size={12} className={agentOnline ? "text-emerald-400" : "text-rose-400"} />
            <span>{agentOnline ? `${agentToolCount} Tools · DPI ${dpiScaling}%` : "Agent Booting…"}</span>
          </button>

          {/* Dual Browser Quick-Switch Pill */}
          <div
            role="group"
            aria-label="Browser Automation Mode"
            className="hidden lg:flex items-center p-0.5 rounded-full border border-white/10 bg-black/40"
          >
            <button
              type="button"
              disabled={switchingBrowser}
              onClick={() => handleSwitchBrowserMode("builtin")}
              className={`px-2.5 py-1 rounded-full text-[11px] font-mono transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer ${
                browserMode === "builtin"
                  ? "bg-cyan-500/20 text-cyan-200 border border-cyan-400/40 font-semibold"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="Use isolated MYRAA Built-in Chromium"
            >
              Built-in
            </button>
            <button
              type="button"
              disabled={switchingBrowser}
              onClick={() => handleSwitchBrowserMode("external")}
              className={`px-2.5 py-1 rounded-full text-[11px] font-mono flex items-center gap-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer ${
                browserMode === "external"
                  ? "bg-emerald-500/20 text-emerald-200 border border-emerald-400/40 font-semibold"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="Attach to your real Google Chrome on CDP port 9222"
            >
              <Chrome size={11} />
              <span>Chrome :9222</span>
              {chromeCdpRunning && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
            </button>
          </div>
        </div>

        {/* Utility Navigation Bar */}
        <nav className="flex items-center gap-2 sm:gap-2.5" aria-label="Primary Controls">
          <button
            type="button"
            onClick={() => setShowGuide(!showGuide)}
            aria-label="Toggle Quick Prompts and Themes"
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-mono tracking-wider transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer ${
              showGuide
                ? "border-indigo-400/50 bg-indigo-500/15 text-indigo-200"
                : "border-white/10 bg-white/[0.04] hover:bg-white/[0.1] text-slate-200"
            }`}
          >
            <Compass size={14} className="text-indigo-300" />
            <span className="hidden sm:inline">TOPICS</span>
          </button>

          <button
            type="button"
            onClick={() => setShowMemoryDashboard(!showMemoryDashboard)}
            aria-label={`Open Recalls Memory Core (${memories.length} memories)`}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-mono tracking-wider transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer ${
              showMemoryDashboard
                ? "border-cyan-400/50 bg-cyan-500/15 text-cyan-200"
                : "border-white/10 bg-white/[0.04] hover:bg-white/[0.1] text-slate-200"
            }`}
          >
            <Brain size={14} className="text-cyan-300" />
            <span className="hidden sm:inline">RECALLS</span>
            {memories.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-md bg-white/10 text-[10px] text-cyan-300 font-bold">
                {memories.length}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={isScreenSharing ? stopScreenSharing : startScreenSharing}
            aria-label={isScreenSharing ? "Stop Screen Sharing" : "Share Screen with MYRAA"}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-mono tracking-wider transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer ${
              isScreenSharing
                ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200 font-semibold"
                : "border-white/10 bg-white/[0.04] hover:bg-white/[0.1] text-slate-200"
            }`}
          >
            <Monitor size={14} className={isScreenSharing && !isScreenSharingPaused ? "animate-pulse text-cyan-300" : "text-slate-300"} />
            <span className="hidden md:inline">{isScreenSharing ? "SHARING" : "SCREEN"}</span>
          </button>

          {/* Emergency Kill Switch */}
          <button
            type="button"
            onClick={handleToggleKillSwitch}
            aria-label={emergencyStopped ? "Resume automation after Emergency Stop" : "Emergency Stop Automation Kill Switch"}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-mono tracking-wider transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 cursor-pointer ${
              emergencyStopped
                ? "border-rose-400 bg-rose-500/25 text-rose-100 font-bold animate-pulse"
                : "border-rose-500/25 bg-rose-500/10 hover:bg-rose-500/20 text-rose-200"
            }`}
            title="Emergency Kill Switch (Ctrl+Shift+Esc or move mouse to top-left corner)"
          >
            <ShieldAlert size={14} className="text-rose-300" />
            <span className="hidden sm:inline">{emergencyStopped ? "STOPPED" : "KILL"}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowSettings(!showSettings)}
            aria-label="Open MYRAA Configuration and Permissions"
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-mono tracking-wider transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer ${
              showSettings
                ? "border-cyan-400/50 bg-cyan-500/15 text-cyan-200 font-semibold"
                : "border-white/10 bg-white/[0.04] hover:bg-white/[0.1] text-slate-200"
            }`}
          >
            <SettingsIcon size={14} className={showSettings ? "animate-spin [animation-duration:6s]" : ""} />
            <span className="hidden sm:inline">SETTINGS</span>
          </button>
        </nav>
      </header>

      {/* Emergency Stop Active Banner & Live Action Toast */}
      <AnimatePresence>
        {emergencyStopped && (
          <motion.div
            initial={{ opacity: 0, y: -12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -12 }}
            role="alert"
            className="relative z-30 mx-auto mt-3 px-4 py-2.5 rounded-xl border border-rose-400/50 bg-rose-950/80 backdrop-blur-xl flex items-center gap-3 shadow-lg max-w-xl"
          >
            <ShieldAlert size={18} className="text-rose-300 shrink-0" />
            <span className="text-xs font-mono text-rose-100">
              EMERGENCY KILL SWITCH ACTIVE — OS &amp; Browser automation paused.
            </span>
            <button
              type="button"
              onClick={handleToggleKillSwitch}
              className="px-3 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/40 text-xs font-mono text-emerald-200 font-semibold transition cursor-pointer shrink-0"
            >
              Resume
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {statusToast && (
          <motion.div
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="fixed top-[72px] left-1/2 -translate-x-1/2 z-40 px-3.5 py-1 rounded-full border border-cyan-400/30 bg-[#080a16]/90 backdrop-blur-xl text-[11px] font-mono text-cyan-200 flex items-center gap-2 shadow-xl pointer-events-none"
          >
            <CheckCircle2 size={13} className="text-cyan-400" />
            <span>{statusToast}</span>
          </motion.div>
        )}
      </AnimatePresence>

      {/* CORE AVATAR AND VISUALS */}
      <main className="relative z-10 flex-1 w-full max-w-4xl mx-auto flex flex-col items-center justify-between py-4">
        
        {/* Holographic Projection Screen Widget (if website opened) */}
        <AnimatePresence>
          {activeProjectorUrl && (
            <div className="absolute inset-x-0 top-0 z-30 flex justify-center p-2">
              <motion.div
                initial={{ opacity: 0, y: -20, scale: 0.95 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -20, scale: 0.95 }}
                className="flex items-center justify-between gap-4 p-3.5 rounded-2xl border border-indigo-500/25 bg-indigo-950/60 backdrop-blur-xl shadow-lg w-full max-w-md"
              >
                <div className="flex items-center gap-3 overflow-hidden text-left">
                  <div className="p-2 ml-1 rounded-xl bg-indigo-500/20 text-indigo-300">
                    <Globe size={18} />
                  </div>
                  <div className="overflow-hidden">
                    <h4 className="text-xs font-bold font-mono tracking-wide text-indigo-200 uppercase">Holographic Projection</h4>
                    <p className="text-xs text-indigo-300 truncate max-w-[200px]">{activeProjectorUrl}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setActiveProjectorUrl(activeProjectorUrl)}
                    className="p-2 rounded-xl bg-indigo-500 text-white hover:bg-indigo-400 transition cursor-pointer"
                    title="View Frame"
                  >
                    <Maximize2 size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveProjectorUrl(null)}
                    className="p-2 rounded-xl hover:bg-white/5 text-slate-300 hover:text-white transition cursor-pointer"
                    aria-label="Close projection widget"
                  >
                    <X size={14} />
                  </button>
                </div>
              </motion.div>
            </div>
          )}
        </AnimatePresence>

        <div className="h-2 sm:h-4" />

        {/* Live Subtitle & Dialogue HUD with legible dark scrim */}
        <div id="cinematic-subtitles" className="w-full max-w-2xl flex flex-col items-center justify-center text-center px-4 relative z-25 mt-auto mb-1.5 pointer-events-none min-h-[2.75rem]">
          <AnimatePresence mode="wait">
            {(() => {
              const textType = modelCaption
                ? "model"
                : userCaption
                ? "user"
                : "status";

              const activeText = modelCaption
                ? modelCaption
                : userCaption
                ? userCaption
                : state === "listening"
                ? "Listening carefully — speak or type any command below"
                : state === "connecting"
                ? "Linking Gemini Live Core & Desktop Agent…"
                : "Click the Power button to start voice call — or type a command below";

              return (
                <motion.div
                  key={textType + state}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.3 }}
                  className={`flex flex-col items-center justify-center px-5 py-2.5 rounded-2xl ${
                    textType === "status"
                      ? "bg-[#05060d]/45 border border-white/5 backdrop-blur-md"
                      : "bg-[#060813]/75 border border-white/15 backdrop-blur-xl shadow-2xl"
                  }`}
                >
                  {textType === "model" && (
                    <h2 className="text-base sm:text-xl font-normal text-white leading-relaxed tracking-wide font-display max-w-2xl">
                      {activeText}
                    </h2>
                  )}

                  {textType === "user" && (
                    <p className="text-cyan-200 font-mono text-xs sm:text-sm tracking-wide flex items-center justify-center gap-2 font-medium">
                      <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                      <span>&ldquo;{activeText}&rdquo;</span>
                    </p>
                  )}

                  {textType === "status" && (
                    <span className="text-[11px] sm:text-xs tracking-[0.18em] uppercase font-mono text-slate-300/80">
                      {activeText}
                    </span>
                  )}
                </motion.div>
              );
            })()}
          </AnimatePresence>
        </div>

        {/* Interactive Suggestions & Theme Launcher Card */}
        <AnimatePresence>
          {showGuide && (
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 10 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 10 }}
              className="mt-4 p-5 rounded-2xl border border-white/15 bg-[#070914]/95 backdrop-blur-2xl max-w-md text-left w-full absolute z-40 shadow-2xl"
            >
              <div className="flex items-center justify-between mb-3 text-white">
                <div className="flex items-center gap-2 font-display text-sm font-semibold tracking-wide">
                  <Compass size={16} className="text-indigo-400" />
                  <span>QUICK COMMANDS &amp; THEMES</span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition cursor-pointer"
                  aria-label="Close quick commands panel"
                >
                  <X size={15} />
                </button>
              </div>
              <p className="text-xs text-slate-300 mb-3.5 font-sans leading-relaxed">
                Click any prompt below to test MYRAA right away, or choose an ambient core theme:
              </p>
              <div className="space-y-2 text-xs">
                {[
                  {
                    cmd: "Open external Chrome mode on port 9222 and go to youtube.com",
                    desc: "Dual Browser CDP Control",
                  },
                  {
                    cmd: "Take a screen capture and tell me what is open right now",
                    desc: "DPI-Aware Vision + mss",
                  },
                  {
                    cmd: "Scaffold a custom AI sentiment model project in Documents",
                    desc: "Conversational AI Model Builder",
                  },
                ].map((item) => (
                  <button
                    key={item.cmd}
                    type="button"
                    onClick={() => {
                      setShowGuide(false);
                      void handleSendCommand(item.cmd);
                    }}
                    className="w-full text-left p-2.5 rounded-xl bg-white/[0.04] border border-white/10 hover:bg-cyan-500/10 hover:border-cyan-400/35 transition cursor-pointer"
                  >
                    <div className="text-slate-100 font-medium">&ldquo;{item.cmd}&rdquo;</div>
                    <span className="text-[11px] font-mono text-cyan-300/90 block mt-0.5">{item.desc}</span>
                  </button>
                ))}
              </div>

              <div className="mt-4 pt-3 border-t border-white/10">
                <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400 block mb-2">
                  Ambient Aura Theme
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {["charcoal", "violet", "crimson", "emerald", "celestial", "gold", "rose"].map((col) => (
                    <button
                      key={col}
                      type="button"
                      onClick={() => setThemeColor(col)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-mono capitalize border transition cursor-pointer ${
                        themeColor === col
                          ? "border-cyan-400 bg-cyan-500/20 text-white font-semibold"
                          : "border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/10"
                      }`}
                    >
                      {col}
                    </button>
                  ))}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Global Error Banner */}
        <AnimatePresence>
          {errorText && (
            <motion.div
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 15 }}
              className="mt-4 flex items-start gap-3 p-4 rounded-2xl border border-rose-500/30 bg-rose-950/60 backdrop-blur-xl max-w-md w-full text-left z-30"
            >
              <CircleAlert className="text-rose-400 shrink-0 mt-0.5" size={18} />
              <div className="flex-1">
                <h4 className="text-xs font-bold uppercase tracking-widest text-rose-200 font-mono">Connection Alert</h4>
                <p className="text-xs text-rose-100/90 mt-1 leading-relaxed">{errorText}</p>
                <button
                  type="button"
                  onClick={() => setErrorText(null)}
                  className="mt-2 text-xs font-semibold text-rose-300 hover:text-white underline font-mono uppercase cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

      </main>

      {/* FOOTER COMMAND & VOICE CONSOLE DECK */}
      <footer className="relative z-20 w-full max-w-3xl mx-auto flex flex-col items-center gap-3 mt-auto">
        
        {/* Real 60fps Audio-Reactive FFT Waveform */}
        <AudioWaveform session={sessionRef.current} state={state} themeColor={themeColor} />

        {/* Ergonomic Control Deck: Text Command Bar + Call Orb + Quick Actions */}
        <div className="w-full flex flex-col items-center gap-3">
          <div className="w-full flex items-center gap-3 px-3 py-2 rounded-2xl border border-white/15 bg-[#080a16]/85 backdrop-blur-2xl shadow-[0_12px_40px_rgba(0,0,0,0.6)]">
            {/* Primary Voice Orb Button */}
            <motion.button
              type="button"
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              onClick={handleToggleConnection}
              aria-label={state === "disconnected" ? "Connect Voice Session with MYRAA" : "Disconnect Voice Session"}
              className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 ${
                state === "disconnected"
                  ? "bg-white/10 hover:bg-cyan-500/20 border border-white/15 text-white"
                  : state === "listening"
                  ? "bg-cyan-500/25 border border-cyan-400 text-cyan-200 shadow-[0_0_20px_rgba(34,211,238,0.35)]"
                  : state === "speaking"
                  ? "bg-purple-500/80 border border-purple-300 text-white shadow-[0_0_24px_rgba(168,85,247,0.45)]"
                  : "bg-amber-500/80 border border-amber-300 text-white"
              }`}
              title={state === "disconnected" ? "Start Voice Call" : "End Voice Call"}
            >
              {state === "disconnected" ? (
                <Power size={20} />
              ) : state === "connecting" ? (
                <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
              ) : state === "listening" ? (
                <Mic size={20} className="text-cyan-200" />
              ) : (
                <Volume2 size={20} className="text-white" />
              )}
            </motion.button>

            {/* Silent Text Command Input */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSendCommand();
              }}
              className="flex-1 flex items-center gap-2"
            >
              <Terminal size={14} className="text-slate-400 hidden sm:block shrink-0" />
              <input
                type="text"
                value={commandInput}
                onChange={(e) => setCommandInput(e.target.value)}
                placeholder="Type a command for MYRAA (e.g. 'Open chrome and search AI news')…"
                aria-label="Send text command to MYRAA"
                className="w-full bg-transparent text-xs sm:text-sm text-white placeholder-slate-400 font-sans focus:outline-none py-1.5"
              />
              <button
                type="submit"
                disabled={!commandInput.trim()}
                aria-label="Send command"
                className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-indigo-500 to-cyan-500 hover:brightness-110 disabled:opacity-35 disabled:cursor-not-allowed text-xs font-mono font-semibold text-white flex items-center gap-1.5 transition cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
              >
                <Send size={13} />
                <span className="hidden sm:inline">RUN</span>
              </button>
            </form>
          </div>

          {/* Subtle Quick-Trigger Chips */}
          <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] font-mono">
            {[
              { label: "Switch Chrome :9222", action: () => handleSwitchBrowserMode("external") },
              { label: "Open Built-in Browser", action: () => handleSwitchBrowserMode("builtin") },
              { label: "Inspect Screen", action: () => handleSendCommand("Look at my screen and explain what is visible.") },
              { label: "Build AI Model", action: () => handleSendCommand("Help me scaffold and train a new AI model project.") },
            ].map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={chip.action}
                className="px-3 py-1 rounded-full border border-white/10 bg-white/[0.03] hover:bg-white/[0.09] hover:border-cyan-400/35 text-slate-300 hover:text-white transition cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

      </footer>

      {/* Holographic Website frame projections */}
      <AnimatePresence>
        {activeProjectorUrl && (
          <BrowserAgent
            url={activeProjectorUrl}
            onClose={() => {
              setActiveProjectorUrl(null);
              setBrowserTrigger(null);
            }}
            actionTrigger={browserTrigger}
          />
        )}
      </AnimatePresence>

      {/* Dynamic Floating Glassmorphic Screen Sharing Control Hub */}
      <AnimatePresence>
        {isScreenSharing && (
          <motion.div
            initial={{ opacity: 0, scale: 0.85, x: 50 }}
            animate={{ opacity: 1, scale: 1, x: 0 }}
            exit={{ opacity: 0, scale: 0.85, x: 50 }}
            className={`absolute bottom-6 md:bottom-10 right-6 md:right-10 z-50 w-72 p-4 rounded-2xl border ${
              isScreenSharingPaused 
                ? "border-amber-500/20 bg-slate-950/70" 
                : "border-cyan-500/20 bg-slate-950/70"
            } backdrop-blur-2xl shadow-2xl overflow-hidden`}
          >
            {/* Header / Indicator */}
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <div className={`w-2 h-2 rounded-full ${isScreenSharingPaused ? "bg-amber-400" : "bg-cyan-400 animate-pulse"}`} />
                <span className="text-[10px] font-bold font-mono tracking-widest text-slate-200">
                  {isScreenSharingPaused ? "SCREEN VISION PAUSED" : "SCREEN VISION ACTIVE"}
                </span>
              </div>
              <button 
                onClick={stopScreenSharing}
                className="text-slate-400 hover:text-white transition-colors duration-150 p-1 rounded-lg hover:bg-white/5 cursor-pointer"
                title="Stop Sharing"
              >
                <X size={14} />
              </button>
            </div>

            {/* Smart Video PIP Preview Holder */}
            <div className="relative aspect-video w-full rounded-xl overflow-hidden bg-slate-900 border border-white/5 mb-3 flex items-center justify-center group select-none">
              <video
                ref={(el) => {
                  if (el && screenStreamRef.current && el.srcObject !== screenStreamRef.current) {
                    el.srcObject = screenStreamRef.current;
                    el.muted = true;
                    el.play().catch(err => console.log("Mini preview stream play issue:", err));
                  }
                }}
                className={`w-full h-full object-cover transition-opacity duration-300 ${
                  isScreenSharingPaused ? "opacity-30 blur-sm" : "opacity-90"
                }`}
                autoPlay
                playsInline
                muted
              />

              {isScreenSharingPaused && (
                <div className="absolute inset-0 flex items-center justify-center">
                  <span className="text-[10px] uppercase tracking-widest font-mono text-amber-400 font-bold px-2 py-1 bg-amber-950/40 border border-amber-500/20 rounded-md">
                    Transmission Paused
                  </span>
                </div>
              )}
              
              {!isScreenSharingPaused && screenVisionMode && (
                <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2 py-0.5 rounded bg-cyan-950/50 border border-cyan-400/20 text-[9px] font-mono text-cyan-300">
                  <span className="w-1.5 h-1.5 bg-cyan-400 rounded-full animate-ping" />
                  <span>Streaming FPS: 0.5</span>
                </div>
              )}
            </div>

            {/* Quick Action Control Strip */}
            <div className="flex items-center justify-between gap-1.5 mb-2.5">
              {isScreenSharingPaused ? (
                <button
                  onClick={resumeScreenSharing}
                  className="flex-1 py-1.5 px-2 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/20 rounded-lg text-xs font-mono font-medium text-cyan-300 flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                  title="Resume Streaming Feed"
                >
                  <Play size={10} />
                  <span>Resume</span>
                </button>
              ) : (
                <button
                  onClick={pauseScreenSharing}
                  className="flex-1 py-1.5 px-2 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/20 rounded-lg text-xs font-mono font-medium text-amber-300 flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                  title="Pause Streaming Feed"
                >
                  <Pause size={10} />
                  <span>Pause</span>
                </button>
              )}

              <button
                onClick={switchScreenShare}
                className="py-1.5 px-2 bg-white/5 hover:bg-white/10 border border-white/10 rounded-lg text-xs font-mono text-slate-300 hover:text-white flex items-center justify-center gap-1 transition-all cursor-pointer"
                title="Choose Another Screen or Window"
              >
                <RefreshCw size={11} />
                <span>Switch</span>
              </button>

              <button
                onClick={stopScreenSharing}
                className="py-1.5 px-2 bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/20 rounded-lg text-xs font-mono text-rose-400 flex items-center justify-center gap-1 transition-all cursor-pointer hover:scale-[1.02] active:scale-[0.98]"
                title="Terminate Stream"
              >
                <Square size={9} />
                <span>Stop</span>
              </button>
            </div>

            {/* Core Mode Configuration Toggle */}
            <div className="pt-2 border-t border-white/5 flex items-center justify-between text-left">
              <div className="flex flex-col">
                <span className="text-[10px] font-bold font-mono text-slate-200">SCREEN VISION MODE</span>
                <span className="text-[8px] text-slate-400 uppercase font-mono max-w-[150px]">Gemini Auto-Analysis</span>
              </div>
              <button
                onClick={() => setScreenVisionMode(!screenVisionMode)}
                className={`w-10 h-5 rounded-full p-0.5 transition-colors duration-200 focus:outline-none cursor-pointer ${
                  screenVisionMode ? "bg-cyan-500" : "bg-white/10"
                }`}
              >
                <div
                  className={`bg-white w-4 h-4 rounded-full shadow-md transform duration-200 ease-in-out ${
                    screenVisionMode ? "translate-x-5" : "translate-x-0"
                  }`}
                />
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Recollections sliding core panel */}
      <MemoryDashboard
        isOpen={showMemoryDashboard}
        onClose={() => setShowMemoryDashboard(false)}
        memories={memories}
        onAddMemory={handleAddManualMemory}
        onDeleteMemory={handleDeleteMemory}
        themeColor={themeColor}
      />

      {/* V2: Settings sliding core panel */}
      <SettingsPanel
        isOpen={showSettings}
        onClose={() => setShowSettings(false)}
        settings={settings}
        onChange={handleSettingsChange}
        themeColor={themeColor}
      />
    </div>
  );
}
