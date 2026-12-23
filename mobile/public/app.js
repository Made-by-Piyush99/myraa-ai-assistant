/**
 * MYRAA Mobile Companion v2.0.0 — Main Client Controller
 * Features:
 * - Dual Transport: Local Termux/Render WebSocket (/live) + Vercel HTTPS Direct Browser Live
 * - Unified Voice Call (Gemini 3.8 Live) + Standalone Text Chat (Gemini 4 Hydrogen)
 * - Dual Avatar Stage: Instant Video Avatar + Lazy-Loaded Interactive 3D VRM Avatar
 * - Holographic Obsidian HUD with 5 Aura Themes, 24-Bar AudioWaveform & Green Speaking Dot
 * - Speaker vs Telephonic Earpiece DSP Mode + Mic Mute Control
 * - Persistent Memory Core + Collapsible Chat History + PWA Offline Support
 */

const THEME_PARTICLES = {
  cyan: ["rgba(34, 211, 238, ", "rgba(129, 140, 248, "],
  violet: ["rgba(192, 132, 252, ", "rgba(56, 189, 248, "],
  emerald: ["rgba(52, 211, 153, ", "rgba(34, 211, 238, "],
  rose: ["rgba(251, 113, 133, ", "rgba(192, 132, 252, "],
  gold: ["rgba(251, 191, 36, ", "rgba(251, 113, 133, "]
};

const SEED_MEMORIES = [
  {
    id: "myraa_identity_name",
    category: "identity",
    text: "Mera naam Myraa hai. Main TECH ki personal, sweet aur caring AI anime-companion hu.",
    createdAt: "2026-11-05T18:24:00.000Z"
  },
  {
    id: "myraa_pref_hinglish",
    category: "preference",
    text: "Main TECH ke saath hamesha natural, friendly aur sweet Hinglish (Hindi + English mix) me baat karti hu.",
    createdAt: "2026-11-05T18:24:00.000Z"
  },
  {
    id: "myraa_pref_lang_switch",
    category: "preference",
    text: "Jab bhi TECH mujhse language change karne ko kahein (jaise 'English me baat karo' ya 'Hindi me bolo'), main bina kisi rukawat ke turant usi language me switch kar leti hu.",
    createdAt: "2026-11-05T18:24:00.000Z"
  }
];

const safeStorage = {
  get(key, fallback = null) {
    try {
      const val = window.localStorage?.getItem(key);
      return val !== null ? val : fallback;
    } catch {
      return fallback;
    }
  },
  set(key, val) {
    try {
      window.localStorage?.setItem(key, val);
    } catch {
      /* ignore private mode quota errors */
    }
  }
};

class MyraaMobileV2 {
  constructor() {
    // Transport & Session
    this.serverCapabilities = { serverWs: true, directLive: true, textChat: true };
    this.isServerless = false;
    this.ws = null;
    this.directLive = null;
    this.isConnected = false;
    this.isMicMuted = false;
    this.state = "idle"; // idle | connecting | listening | speaking

    // Web Audio
    this.audioContext = null;
    this.micStream = null;
    this.micProcessor = null;
    this.micAudioContext = null;
    this.analyser = null;
    this.inputAnalyser = null;
    this.freqData = null;
    this.waveformData = new Uint8Array(64);
    this.nextPlayTime = 0;
    this.activeAudioSources = [];
    this.phoneFilterNode = null;
    this.outputGainNode = null;
    this.wakeLock = null;

    // Preferences & App Data
    this.apiKey = safeStorage.get("myraa_api_key", "");
    this.selectedVoice = safeStorage.get("myraa_voice", "Aoede");
    this.languageMode = safeStorage.get("myraa_lang", "hinglish");
    this.themeName = safeStorage.get("myraa_theme", "cyan");
    this.avatarMode = safeStorage.get("myraa_avatar_mode", "video"); // video | vrm
    this.audioOutputMode = safeStorage.get("myraa_audio_mode", "speaker"); // speaker | earpiece
    this.memories = [];
    this.activeCategoryFilter = "all";
    this.chatHistory = this.loadLocalChatHistory();
    this.liveTurnBuffer = "";
    this.deferredInstallPrompt = null;

    // Visuals
    this.vrmAvatar = null;
    this.vrmModuleLoading = false;
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || false;

    this.initDOMElements();
    this.applyTheme(this.themeName);
    this.applyLanguageUI(this.languageMode);
    this.initParticleCanvas();
    this.initWaveformCanvas();
    this.bindEvents();
    this.registerPWA();
    this.bootstrap();
  }

  initDOMElements() {
    this.preloader = document.getElementById("appPreloader");
    this.preloaderStatus = document.getElementById("preloaderStatus");
    this.offlineBanner = document.getElementById("offlineBanner");

    // Top Bar
    this.runtimeModeChip = document.getElementById("runtimeModeChip");
    this.btnAvatarMode = document.getElementById("btnAvatarMode");
    this.avatarModeIcon = document.getElementById("avatarModeIcon");
    this.avatarModeLabel = document.getElementById("avatarModeLabel");
    this.btnOpenMemories = document.getElementById("btnOpenMemories");
    this.headerMemCount = document.getElementById("headerMemCount");
    this.btnSettings = document.getElementById("btnSettings");

    // Stage & Avatars
    this.videoAvatarWrap = document.getElementById("videoAvatarWrap");
    this.videoIdle = document.getElementById("videoIdle");
    this.videoThinking = document.getElementById("videoThinking");
    this.videoTalking = document.getElementById("videoTalking");
    this.ambientGlow = document.getElementById("ambientGlow");

    this.vrmAvatarWrap = document.getElementById("vrmAvatarWrap");
    this.vrmCanvasHost = document.getElementById("vrmCanvasHost");
    this.vrmLoaderOverlay = document.getElementById("vrmLoaderOverlay");
    this.vrmLoadPct = document.getElementById("vrmLoadPct");
    this.vrmLoadBar = document.getElementById("vrmLoadBar");
    this.vrmGestureStrip = document.getElementById("vrmGestureStrip");

    // Status & Captions
    this.statusDot = document.getElementById("statusDot");
    this.statusText = document.getElementById("statusText");
    this.speakingBadge = document.getElementById("speakingBadge");
    this.activeModelChip = document.getElementById("activeModelChip");
    this.captionSpeaker = document.getElementById("captionSpeaker");
    this.captionText = document.getElementById("captionText");

    // Chat Drawer
    this.chatDrawer = document.getElementById("chatDrawer");
    this.chatMessagesList = document.getElementById("chatMessagesList");
    this.btnChatToggle = document.getElementById("btnChatToggle");
    this.btnExpandChat = document.getElementById("btnExpandChat");
    this.btnCloseChatDrawer = document.getElementById("btnCloseChatDrawer");
    this.btnClearChat = document.getElementById("btnClearChat");

    // Bottom Controls
    this.btnToggleCall = document.getElementById("btnToggleCall");
    this.iconMic = document.getElementById("iconMic");
    this.iconHangup = document.getElementById("iconHangup");
    this.btnCallSpeakerToggle = document.getElementById("btnCallSpeakerToggle");
    this.callSpeakerIcon = document.getElementById("callSpeakerIcon");
    this.callSpeakerText = document.getElementById("callSpeakerText");
    this.btnMuteMic = document.getElementById("btnMuteMic");
    this.muteMicIcon = document.getElementById("muteMicIcon");
    this.muteMicText = document.getElementById("muteMicText");
    this.btnLangToggle = document.getElementById("btnLangToggle");
    this.langLabel = document.getElementById("langLabel");

    this.chatForm = document.getElementById("chatForm");
    this.inputChatPrompt = document.getElementById("inputChatPrompt");
    this.btnSendChat = document.getElementById("btnSendChat");

    // YouTube
    this.ytPlayerCard = document.getElementById("ytPlayerCard");
    this.ytTrackTitle = document.getElementById("ytTrackTitle");
    this.ytIframe = document.getElementById("ytIframe");
    this.btnCloseYt = document.getElementById("btnCloseYt");

    // Settings Modal
    this.settingsModal = document.getElementById("settingsModal");
    this.btnCloseSettings = document.getElementById("btnCloseSettings");
    this.tabButtons = document.querySelectorAll(".modal-tabs .tab-btn");
    this.tabContents = document.querySelectorAll(".tab-content");
    this.inputApiKey = document.getElementById("inputApiKey");
    this.btnToggleKeyVis = document.getElementById("btnToggleKeyVis");
    this.btnTestKey = document.getElementById("btnTestKey");
    this.testBtnSpinner = document.getElementById("testBtnSpinner");
    this.testResultBox = document.getElementById("testResultBox");
    this.btnSaveKey = document.getElementById("btnSaveKey");
    this.keyStorageHint = document.getElementById("keyStorageHint");
    this.diagRuntimeMode = document.getElementById("diagRuntimeMode");
    this.btnInstallPwa = document.getElementById("btnInstallPwa");

    this.avatarChoiceCards = document.querySelectorAll("[data-avatar-choice]");
    this.themeChips = document.querySelectorAll("[data-theme-choice]");
    this.langChips = document.querySelectorAll("[data-lang-choice]");
    this.voiceCards = document.querySelectorAll(".voice-card");
    this.btnSaveVoice = document.getElementById("btnSaveVoice");

    // Memory Modal
    this.memoryModal = document.getElementById("memoryModal");
    this.btnCloseMemories = document.getElementById("btnCloseMemories");
    this.memCountModal = document.getElementById("memCountModal");
    this.filterPills = document.querySelectorAll(".filter-pill");
    this.memoryListContainer = document.getElementById("memoryListContainer");
    this.newMemCategory = document.getElementById("newMemCategory");
    this.newMemText = document.getElementById("newMemText");
    this.btnAddMemory = document.getElementById("btnAddMemory");
  }

  bindEvents() {
    this.btnToggleCall.addEventListener("click", () => this.toggleCall());
    this.btnCallSpeakerToggle.addEventListener("click", () => this.toggleSpeakerMode());
    this.btnMuteMic.addEventListener("click", () => this.toggleMicMute());
    this.btnLangToggle.addEventListener("click", () => this.cycleLanguage());
    this.btnAvatarMode.addEventListener("click", () => this.toggleAvatarMode());

    // Chat
    this.chatForm.addEventListener("submit", (e) => {
      e.preventDefault();
      this.sendChatMessage();
    });
    this.btnChatToggle.addEventListener("click", () => this.toggleChatDrawer());
    this.btnExpandChat.addEventListener("click", () => this.toggleChatDrawer(true));
    this.btnCloseChatDrawer.addEventListener("click", () => this.toggleChatDrawer(false));
    this.btnClearChat.addEventListener("click", () => {
      this.chatHistory = [];
      safeStorage.set("myraa_chat_history", "[]");
      this.renderChatDrawer();
    });

    // VRM gesture chips
    document.querySelectorAll("[data-gesture]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.vrmAvatar?.triggerGesture(btn.getAttribute("data-gesture"));
      });
    });

    // Settings Modal
    this.btnSettings.addEventListener("click", () => this.openSettings());
    this.btnCloseSettings.addEventListener("click", () => this.closeSettings());
    this.settingsModal.addEventListener("click", (e) => {
      if (e.target === this.settingsModal) this.closeSettings();
    });
    this.tabButtons.forEach((btn) => {
      btn.addEventListener("click", () => this.switchTab(btn.getAttribute("data-tab")));
    });

    this.btnToggleKeyVis.addEventListener("click", () => {
      const isPwd = this.inputApiKey.type === "password";
      this.inputApiKey.type = isPwd ? "text" : "password";
      this.btnToggleKeyVis.textContent = isPwd ? "🙈" : "👁️";
    });
    this.btnTestKey.addEventListener("click", () => this.testApiKeyConnection());
    this.btnSaveKey.addEventListener("click", () => this.saveApiKey());

    this.avatarChoiceCards.forEach((card) => {
      card.addEventListener("click", () => {
        this.setAvatarMode(card.getAttribute("data-avatar-choice"));
      });
    });
    this.themeChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        this.applyTheme(chip.getAttribute("data-theme-choice"));
      });
    });
    this.langChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        this.setLanguageMode(chip.getAttribute("data-lang-choice"));
      });
    });
    this.voiceCards.forEach((card) => {
      card.addEventListener("click", () => {
        this.voiceCards.forEach((c) => c.classList.remove("active"));
        card.classList.add("active");
        this.selectedVoice = card.getAttribute("data-voice");
      });
    });
    this.btnSaveVoice.addEventListener("click", () => this.saveVoiceAndLanguage());

    // Memory Modal
    this.btnOpenMemories.addEventListener("click", () => this.openMemoryModal());
    this.btnCloseMemories.addEventListener("click", () => this.closeMemoryModal());
    this.memoryModal.addEventListener("click", (e) => {
      if (e.target === this.memoryModal) this.closeMemoryModal();
    });
    this.filterPills.forEach((pill) => {
      pill.addEventListener("click", () => {
        this.filterPills.forEach((p) => p.classList.remove("active"));
        pill.classList.add("active");
        this.activeCategoryFilter = pill.getAttribute("data-category");
        this.renderMemories();
      });
    });
    this.btnAddMemory.addEventListener("click", () => this.addNewMemory());
    this.newMemText.addEventListener("keydown", (e) => {
      if (e.key === "Enter") this.addNewMemory();
    });

    // YouTube
    this.btnCloseYt.addEventListener("click", () => this.closeYouTubePlayer());

    // PWA Install
    this.btnInstallPwa?.addEventListener("click", async () => {
      if (!this.deferredInstallPrompt) return;
      this.deferredInstallPrompt.prompt();
      await this.deferredInstallPrompt.userChoice;
      this.deferredInstallPrompt = null;
      this.btnInstallPwa.classList.add("hidden");
    });

    // Offline detection
    window.addEventListener("online", () => this.updateOnlineUI());
    window.addEventListener("offline", () => this.updateOnlineUI());
    window.addEventListener("resize", () => this.resizeParticleCanvas());
  }

  async bootstrap() {
    this.updateOnlineUI();
    if (this.apiKey) {
      this.inputApiKey.value = this.apiKey;
    }

    try {
      this.preloaderStatus.textContent = "Checking Server & Cloud Capabilities...";
      const healthRes = await fetch("/api/health");
      const health = await healthRes.json();
      this.serverCapabilities = health.capabilities || { serverWs: true, directLive: true, textChat: true };
      this.isServerless = !this.serverCapabilities.serverWs;

      this.runtimeModeChip.textContent = this.isServerless ? "Cloud HTTPS" : "Local WS";
      this.diagRuntimeMode.textContent = this.isServerless
        ? "Vercel Serverless (Direct Live)"
        : "Node Server (WebSocket /live)";

      if (this.isServerless) {
        this.keyStorageHint.textContent = "Saved securely in your browser localStorage for Vercel Direct Live.";
      }

      const cfgRes = await fetch("/api/config");
      const cfg = await cfgRes.json();
      if (!this.isServerless) {
        if (cfg.voice) this.selectedVoice = cfg.voice;
        if (cfg.languageMode) this.setLanguageMode(cfg.languageMode, false);
      }

      this.syncVoiceCards();
      await this.fetchMemories();

      const hasKey = Boolean(this.apiKey || cfg.hasApiKey);
      if (!hasKey) {
        setTimeout(() => {
          this.openSettings();
          this.switchTab("tabApi");
        }, 420);
      }
    } catch (err) {
      console.warn("[Bootstrap] Fallback offline/serverless config:", err);
      this.isServerless = true;
      await this.fetchMemories();
    }

    // Apply initial avatar mode (only auto-load 3D VRM if previously selected & high-tier)
    await this.setAvatarMode(this.avatarMode, false);
    this.applySpeakerMode(this.audioOutputMode);
    this.renderChatDrawer();

    // Dismiss preloader smoothly
    this.preloader?.setAttribute("aria-valuenow", "100");
    setTimeout(() => this.preloader?.classList.add("done"), 260);
  }

  registerPWA() {
    if ("serviceWorker" in navigator) {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("/sw.js").catch(() => {});
      });
    }
    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      this.deferredInstallPrompt = e;
      this.btnInstallPwa?.classList.remove("hidden");
    });
  }

  updateOnlineUI() {
    const offline = !navigator.onLine;
    this.offlineBanner?.classList.toggle("hidden", !offline);
  }

  // --- Theme, Language, Avatar Switchers ---
  applyTheme(theme) {
    this.themeName = THEME_PARTICLES[theme] ? theme : "cyan";
    document.documentElement.setAttribute("data-theme", this.themeName);
    safeStorage.set("myraa_theme", this.themeName);

    this.themeChips.forEach((c) => {
      c.classList.toggle("active", c.getAttribute("data-theme-choice") === this.themeName);
    });

    if (this.particles && THEME_PARTICLES[this.themeName]) {
      const palette = THEME_PARTICLES[this.themeName];
      this.particles.forEach((p, idx) => {
        p.color = palette[idx % 2];
      });
    }
  }

  cycleLanguage() {
    const order = ["hinglish", "hindi", "english"];
    const next = order[(order.indexOf(this.languageMode) + 1) % order.length];
    this.setLanguageMode(next, true);
  }

  setLanguageMode(mode, notifyActiveSession = true) {
    if (!["hinglish", "hindi", "english"].includes(mode)) mode = "hinglish";
    this.languageMode = mode;
    safeStorage.set("myraa_lang", mode);
    this.applyLanguageUI(mode);

    if (notifyActiveSession && this.isConnected) {
      const msg =
        mode === "english"
          ? "Please switch and speak in English now."
          : mode === "hindi"
          ? "Ab shuddh Hindi me baat karo."
          : "Ab sweet Hinglish me baat karo.";
      this.sendTransportText(msg);
    }

    if (!this.isServerless) {
      fetch("/api/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ languageMode: mode })
      }).catch(() => {});
    }
  }

  applyLanguageUI(mode) {
    const labelMap = { hinglish: "Hinglish", hindi: "Hindi", english: "English" };
    if (this.langLabel) this.langLabel.textContent = labelMap[mode] || "Hinglish";
    this.langChips.forEach((c) => {
      c.classList.toggle("active", c.getAttribute("data-lang-choice") === mode);
    });
  }

  async toggleAvatarMode() {
    const next = this.avatarMode === "video" ? "vrm" : "video";
    await this.setAvatarMode(next, true);
  }

  async setAvatarMode(mode, persist = true) {
    this.avatarMode = mode === "vrm" ? "vrm" : "video";
    if (persist) safeStorage.set("myraa_avatar_mode", this.avatarMode);

    this.avatarChoiceCards.forEach((c) => {
      c.classList.toggle("active", c.getAttribute("data-avatar-choice") === this.avatarMode);
    });

    if (this.avatarMode === "vrm") {
      this.avatarModeIcon.textContent = "✨";
      this.avatarModeLabel.textContent = "3D VRM";
      this.btnAvatarMode.classList.add("vrm-active");
      this.videoAvatarWrap.classList.add("hidden");
      this.vrmAvatarWrap.classList.remove("hidden");
      await this.ensureVrmLoaded();
    } else {
      this.avatarModeIcon.textContent = "🎬";
      this.avatarModeLabel.textContent = "Video";
      this.btnAvatarMode.classList.remove("vrm-active");
      this.vrmAvatarWrap.classList.add("hidden");
      this.videoAvatarWrap.classList.remove("hidden");
      if (this.vrmAvatar) {
        this.vrmAvatar.dispose();
        this.vrmAvatar = null;
      }
      this.setVideoState(this.state === "speaking" ? "talking" : this.state === "connecting" ? "thinking" : "idle");
    }
  }

  async ensureVrmLoaded() {
    if (this.vrmAvatar || this.vrmModuleLoading) return;
    this.vrmModuleLoading = true;
    this.vrmLoaderOverlay.classList.remove("hidden");
    this.vrmLoadPct.textContent = "0%";
    this.vrmLoadBar.style.width = "0%";

    try {
      const { MyraaMobile3DAvatar } = await import("/vrm-avatar.js");
      this.vrmAvatar = new MyraaMobile3DAvatar(this.vrmCanvasHost, {
        onProgress: (pct) => {
          this.vrmLoadPct.textContent = `${pct}%`;
          this.vrmLoadBar.style.width = `${pct}%`;
        },
        onReady: () => {
          this.vrmLoaderOverlay.classList.add("hidden");
          this.vrmGestureStrip.classList.remove("hidden");
          this.vrmAvatar?.setState(this.state, this.analyser);
        },
        onError: (err) => {
          console.error("[3D VRM Fallback]:", err);
          this.vrmLoaderOverlay.classList.add("hidden");
          this.showCaption("3D VRM load nahi ho paya — Video Avatar par switch kiya gaya.");
          this.setAvatarMode("video", true);
        }
      });
      await this.vrmAvatar.init("/assets/avatar3d/MYRAA.vrm");
    } catch (err) {
      console.error("[3D VRM Import Error]:", err);
      this.vrmLoaderOverlay.classList.add("hidden");
      this.setAvatarMode("video", true);
    } finally {
      this.vrmModuleLoading = false;
    }
  }

  // --- Settings & API Management ---
  syncVoiceCards() {
    this.voiceCards.forEach((card) => {
      card.classList.toggle("active", card.getAttribute("data-voice") === this.selectedVoice);
    });
  }

  switchTab(tabId) {
    this.tabButtons.forEach((btn) => {
      const active = btn.getAttribute("data-tab") === tabId;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    this.tabContents.forEach((content) => {
      content.classList.toggle("active", content.id === tabId);
    });
  }

  openSettings() {
    this.settingsModal.classList.remove("hidden");
  }
  closeSettings() {
    this.settingsModal.classList.add("hidden");
  }

  async testApiKeyConnection() {
    const key = this.inputApiKey.value.trim().replace(/^["']|["']$/g, "");
    if (!key && this.isServerless) {
      this.testResultBox.className = "test-result-box error";
      this.testResultBox.innerHTML = `<div style="font-weight:600;">⚠️ Key Missing</div><div>Pehle Gemini API Key paste karein.</div>`;
      this.testResultBox.classList.remove("hidden");
      return;
    }

    this.testBtnSpinner.classList.remove("hidden");
    this.btnTestKey.disabled = true;
    this.testResultBox.className = "test-result-box";
    this.testResultBox.innerHTML = `<span>Testing connection with Gemini 4 / 3.8...</span>`;
    this.testResultBox.classList.remove("hidden");

    try {
      const res = await fetch("/api/config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey: key })
      });
      const data = await res.json();

      if (data.ok) {
        this.testResultBox.className = "test-result-box success";
        this.testResultBox.innerHTML = `
          <div style="font-weight:600;">✅ Connection Successful!</div>
          <div style="font-size:0.8rem; margin-top:4px;">Verified with <strong>${this.escapeHtml(data.model)}</strong> in <strong>${data.latencyMs}ms</strong>.</div>
        `;
      } else {
        this.testResultBox.className = "test-result-box error";
        this.testResultBox.innerHTML = `
          <div style="font-weight:600;">❌ Test Failed</div>
          <div style="font-size:0.8rem; margin-top:4px;">${this.escapeHtml(data.error || "Authentication failed.")}</div>
        `;
      }
    } catch (err) {
      this.testResultBox.className = "test-result-box error";
      this.testResultBox.innerHTML = `<div style="font-weight:600;">❌ Network Error</div><div>${this.escapeHtml(err.message)}</div>`;
    } finally {
      this.testBtnSpinner.classList.add("hidden");
      this.btnTestKey.disabled = false;
    }
  }

  async saveApiKey() {
    const key = this.inputApiKey.value.trim().replace(/^["']|["']$/g, "");
    if (!key) {
      alert("Please enter a valid Gemini API key first.");
      return;
    }
    this.apiKey = key;
    safeStorage.set("myraa_api_key", key);
    safeStorage.set("myraa_voice", this.selectedVoice);

    if (!this.isServerless) {
      try {
        await fetch("/api/config/apikey", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            apiKey: key,
            voice: this.selectedVoice,
            languageMode: this.languageMode
          })
        });
      } catch {
        /* localStorage still saved */
      }
    }

    this.closeSettings();
    this.statusText.textContent = "Key Saved — Tap Mic or Type";
    this.showCaption("Yay TECH! API Key save ho gaya hai. Call dabao ya chat karo!");
  }

  async saveVoiceAndLanguage() {
    safeStorage.set("myraa_voice", this.selectedVoice);
    safeStorage.set("myraa_lang", this.languageMode);

    if (!this.isServerless) {
      try {
        await fetch("/api/config", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ voice: this.selectedVoice, languageMode: this.languageMode })
        });
      } catch {
        /* ignore */
      }
    }
    this.closeSettings();
    this.showCaption(`Voice (${this.selectedVoice}) aur Language (${this.languageMode}) update ho gayi!`);
  }

  // --- Memory Core ---
  openMemoryModal() {
    this.memoryModal.classList.remove("hidden");
    this.renderMemories();
  }
  closeMemoryModal() {
    this.memoryModal.classList.add("hidden");
  }

  updateMemoryCounts(count) {
    if (this.headerMemCount) this.headerMemCount.textContent = count;
    if (this.memCountModal) this.memCountModal.textContent = count;
  }

  async fetchMemories() {
    if (this.isServerless) {
      const localRaw = safeStorage.get("myraa_memories", "");
      if (localRaw) {
        try {
          const parsed = JSON.parse(localRaw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            this.memories = parsed;
            this.updateMemoryCounts(this.memories.length);
            this.renderMemories();
            return;
          }
        } catch {
          /* fall through */
        }
      }
    }

    try {
      const res = await fetch("/api/memories");
      const data = await res.json();
      this.memories = Array.isArray(data.memories) && data.memories.length > 0 ? data.memories : [...SEED_MEMORIES];
      if (this.isServerless) {
        safeStorage.set("myraa_memories", JSON.stringify(this.memories));
      }
    } catch {
      this.memories = [...SEED_MEMORIES];
    }
    this.updateMemoryCounts(this.memories.length);
    this.renderMemories();
  }

  renderMemories() {
    const filter = this.activeCategoryFilter.toLowerCase();
    const filtered =
      filter === "all"
        ? this.memories
        : this.memories.filter((m) => (m.category || "").toLowerCase() === filter);

    if (filtered.length === 0) {
      this.memoryListContainer.innerHTML = `<div class="empty-memory-state">No memories found${filter !== "all" ? ` in "${this.escapeHtml(filter)}"` : ""}.</div>`;
      return;
    }

    const sorted = [...filtered].reverse();
    this.memoryListContainer.innerHTML = sorted
      .map(
        (m) => `
        <div class="memory-card-item" data-id="${this.escapeHtml(m.id)}">
          <div class="memory-card-header">
            <span class="memory-cat-badge">${this.escapeHtml(m.category || "general")}</span>
            <button class="memory-del-btn" data-id="${this.escapeHtml(m.id)}" title="Forget memory" aria-label="Delete memory">🗑️</button>
          </div>
          <div class="memory-card-text">${this.escapeHtml(m.text)}</div>
        </div>
      `
      )
      .join("");

    this.memoryListContainer.querySelectorAll(".memory-del-btn").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        this.deleteMemory(btn.getAttribute("data-id"));
      });
    });
  }

  async addNewMemory(customCat = null, customText = null) {
    const text = (customText ?? this.newMemText.value).trim();
    const category = customCat ?? this.newMemCategory.value;
    if (!text) return;

    if (this.isServerless) {
      const mem = {
        id: Math.random().toString(36).substring(2, 11),
        category,
        text,
        createdAt: new Date().toISOString()
      };
      this.memories.push(mem);
      safeStorage.set("myraa_memories", JSON.stringify(this.memories));
      if (!customText) this.newMemText.value = "";
      this.updateMemoryCounts(this.memories.length);
      this.renderMemories();
      return;
    }

    try {
      const res = await fetch("/api/memories", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ category, text })
      });
      const data = await res.json();
      if (data.ok && data.memory) {
        if (!customText) this.newMemText.value = "";
        this.memories.push(data.memory);
        this.updateMemoryCounts(this.memories.length);
        this.renderMemories();
      }
    } catch (err) {
      alert("Error adding memory: " + err.message);
    }
  }

  async deleteMemory(id) {
    if (!confirm("Kya Myraa is memory ko bhul jaye?")) return;

    if (this.isServerless) {
      this.memories = this.memories.filter((m) => m.id !== id);
      safeStorage.set("myraa_memories", JSON.stringify(this.memories));
      this.updateMemoryCounts(this.memories.length);
      this.renderMemories();
      return;
    }

    try {
      const res = await fetch(`/api/memories/${id}`, { method: "DELETE" });
      const data = await res.json();
      if (data.ok) {
        this.memories = this.memories.filter((m) => m.id !== id);
        this.updateMemoryCounts(this.memories.length);
        this.renderMemories();
      }
    } catch (err) {
      alert("Error deleting memory: " + err.message);
    }
  }

  // --- Chat History & Text Messaging ---
  loadLocalChatHistory() {
    try {
      const parsed = JSON.parse(safeStorage.get("myraa_chat_history", "[]"));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  appendChatMessage(role, text) {
    if (!text) return;
    this.chatHistory.push({ role, text, ts: Date.now() });
    if (this.chatHistory.length > 60) {
      this.chatHistory = this.chatHistory.slice(-60);
    }
    safeStorage.set("myraa_chat_history", JSON.stringify(this.chatHistory));
    this.renderChatDrawer();
  }

  toggleChatDrawer(forceState = null) {
    const isHidden = this.chatDrawer.classList.contains("hidden");
    const show = forceState !== null ? forceState : isHidden;
    this.chatDrawer.classList.toggle("hidden", !show);
    this.btnChatToggle.classList.toggle("active-chip", show);
    if (show) this.renderChatDrawer();
  }

  renderChatDrawer() {
    if (!this.chatMessagesList) return;
    if (this.chatHistory.length === 0) {
      this.chatMessagesList.innerHTML = `<div class="empty-memory-state">Abhi koi messages nahi hain. Niche likh kar ya mic tap karke baat karein!</div>`;
      return;
    }
    this.chatMessagesList.innerHTML = this.chatHistory
      .map(
        (m) => `
        <div class="chat-bubble ${m.role === "user" ? "user" : "myraa"}">
          <div class="chat-bubble-meta">${m.role === "user" ? "TECH" : "🌸 Myraa"}</div>
          <div>${this.escapeHtml(m.text)}</div>
        </div>
      `
      )
      .join("");
    this.chatMessagesList.scrollTop = this.chatMessagesList.scrollHeight;
  }

  async sendChatMessage() {
    const text = this.inputChatPrompt.value.trim();
    if (!text) return;

    this.inputChatPrompt.value = "";
    this.appendChatMessage("user", text);

    // If Live voice call is active, stream directly into the Live session
    if (this.isConnected) {
      this.sendTransportText(text);
      this.showCaption(text, "🎙️ TECH");
      return;
    }

    // Standalone text chat via Gemini 4 Hydrogen (/api/chat)
    this.btnSendChat.disabled = true;
    this.setState("connecting");
    this.statusText.textContent = "Myraa soch rahi hai...";
    this.activeModelChip.textContent = "Gemini 4";

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: this.apiKey,
          message: text,
          history: this.chatHistory.slice(-12),
          memories: this.memories,
          languageMode: this.languageMode
        })
      });
      const data = await res.json();

      if (data.ok) {
        if (data.model) this.activeModelChip.textContent = data.model.replace("gemini-", "");
        this.appendChatMessage("myraa", data.reply);
        this.showCaption(data.reply, "🌸 Myraa");
        this.vrmAvatar?.triggerGesture("happy");

        if (Array.isArray(data.actions)) {
          for (const act of data.actions) {
            if (act.type === "youtube_play" && act.embedUrl) {
              this.playYouTubeTrack(act.query, act.embedUrl);
            } else if (act.type === "memory_add" && act.memory) {
              if (this.isServerless) {
                this.memories.push(act.memory);
                safeStorage.set("myraa_memories", JSON.stringify(this.memories));
                this.updateMemoryCounts(this.memories.length);
              } else {
                await this.fetchMemories();
              }
            }
          }
        }
      } else {
        this.showCaption(data.error || "Message send nahi ho paya — Settings me API Key check karein.", "⚠️ Notice");
      }
    } catch (err) {
      this.showCaption("Network error: " + err.message, "⚠️ Error");
    } finally {
      this.btnSendChat.disabled = false;
      this.setState("idle");
      this.statusText.textContent = "Tap Mic or Type Below";
    }
  }

  sendTransportText(text) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "text", text }));
    } else if (this.directLive) {
      this.directLive.sendText(text);
    }
  }

  // --- YouTube Mini-Player ---
  playYouTubeTrack(title, embedUrl) {
    if (!embedUrl) return;
    this.ytTrackTitle.textContent = title || "Now Playing";
    this.ytIframe.src = embedUrl;
    this.ytPlayerCard.classList.remove("hidden");
  }
  closeYouTubePlayer() {
    this.ytIframe.src = "";
    this.ytPlayerCard.classList.add("hidden");
  }

  // --- Live Voice Call Engine (Dual Transport: Server WS & Vercel Direct Live) ---
  async toggleCall() {
    if (this.isConnected || this.state === "connecting") {
      this.disconnect();
    } else {
      await this.connect();
    }
  }

  async connect() {
    this.setState("connecting");
    this.statusText.textContent = "Starting audio engine...";

    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.audioContext = new AudioCtx({ sampleRate: 24000 });
      if (this.audioContext.state === "suspended") {
        await this.audioContext.resume();
      }

      this.analyser = this.audioContext.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.78;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);

      this.phoneFilterNode = this.audioContext.createBiquadFilter();
      this.phoneFilterNode.type = "allpass";
      this.outputGainNode = this.audioContext.createGain();
      this.outputGainNode.gain.value = 1.0;

      this.phoneFilterNode.connect(this.outputGainNode);
      this.outputGainNode.connect(this.analyser);
      this.analyser.connect(this.audioContext.destination);

      await this.applySpeakerMode(this.audioOutputMode);

      if ("wakeLock" in navigator) {
        try {
          this.wakeLock = await navigator.wakeLock.request("screen");
        } catch {
          /* optional */
        }
      }

      if (this.isServerless) {
        await this.connectDirectBrowserLive();
      } else {
        await this.connectServerWebSocket();
      }

      await this.startMicrophone();

      this.isConnected = true;
      this.isMicMuted = false;
      this.btnMuteMic.classList.remove("hidden", "muted-chip");
      this.muteMicIcon.textContent = "🎙️";
      this.muteMicText.textContent = "Mic On";

      this.btnToggleCall.classList.remove("idle");
      this.btnToggleCall.classList.add("active");
      this.iconMic.classList.add("hidden");
      this.iconHangup.classList.remove("hidden");
      this.vrmAvatar?.setState("listening", this.analyser);
    } catch (err) {
      console.error("Connection failed:", err);
      alert("Voice call start nahi ho payi: " + (err.message || err));
      this.disconnect("Tap Mic or Type Below");
    }
  }

  async connectServerWebSocket() {
    return new Promise((resolve, reject) => {
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const params = new URLSearchParams({
        voice: this.selectedVoice,
        lang: this.languageMode
      });
      this.ws = new WebSocket(`${protocol}//${window.location.host}/live?${params.toString()}`);

      let settled = false;
      this.ws.onopen = () => {
        this.statusText.textContent = "Connecting to Myraa...";
        settled = true;
        resolve();
      };
      this.ws.onmessage = (ev) => this.handleServerMessage(ev);
      this.ws.onerror = () => {
        if (!settled) reject(new Error("WebSocket server unreachable"));
        this.disconnect("Connection error");
      };
      this.ws.onclose = () => {
        if (this.isConnected) this.disconnect("Call ended");
      };
    });
  }

  async connectDirectBrowserLive() {
    this.statusText.textContent = "Linking Direct Gemini 3.8 Live...";
    const { DirectGeminiLiveClient } = await import("/direct-live.js");
    this.directLive = new DirectGeminiLiveClient({
      onStatus: (st) => {
        if (st === "connecting_gemini") this.statusText.textContent = "Waking up Myraa...";
      },
      onReady: ({ model }) => {
        this.setState("listening");
        if (model) this.activeModelChip.textContent = model.replace("gemini-", "");
      },
      onAudio: (b64) => this.playAudioChunk(b64),
      onTranscript: (text) => {
        this.liveTurnBuffer += text;
        this.showCaption(this.liveTurnBuffer, "🌸 Myraa");
      },
      onUserTranscript: (text) => {
        this.appendChatMessage("user", text);
      },
      onTurnComplete: () => {
        if (this.liveTurnBuffer.trim()) {
          this.appendChatMessage("myraa", this.liveTurnBuffer.trim());
          this.liveTurnBuffer = "";
        }
      },
      onInterrupted: () => {
        this.stopAllAudio();
        this.liveTurnBuffer = "";
        this.setState("listening");
      },
      onYouTubePlay: ({ query, embedUrl }) => this.playYouTubeTrack(query, embedUrl),
      onSaveMemory: ({ category, text }) => this.addNewMemory(category, text),
      onError: (errMsg) => {
        alert(errMsg);
        this.disconnect("Connection error");
      },
      onClose: () => {
        if (this.isConnected) this.disconnect("Call ended");
      }
    });

    await this.directLive.connect({
      apiKey: this.apiKey,
      voiceName: this.selectedVoice,
      memories: this.memories,
      languageMode: this.languageMode
    });
  }

  handleServerMessage(event) {
    try {
      const msg = JSON.parse(event.data);

      if (msg.type === "status") {
        if (msg.status === "ready") {
          this.setState("listening");
          if (msg.model) this.activeModelChip.textContent = msg.model.replace("gemini-", "");
        } else if (msg.status === "connecting_gemini") {
          this.statusText.textContent = "Waking up Myraa...";
        }
      } else if (msg.type === "audio") {
        this.playAudioChunk(msg.data || msg.audio);
      } else if (msg.type === "transcript") {
        this.liveTurnBuffer += msg.text || "";
        this.showCaption(this.liveTurnBuffer, "🌸 Myraa");
      } else if (msg.type === "user_transcript" && msg.text) {
        this.appendChatMessage("user", msg.text);
      } else if (msg.type === "turnComplete") {
        if (this.liveTurnBuffer.trim()) {
          this.appendChatMessage("myraa", this.liveTurnBuffer.trim());
          this.liveTurnBuffer = "";
        }
      } else if (msg.type === "interrupted") {
        this.stopAllAudio();
        this.liveTurnBuffer = "";
        this.setState("listening");
      } else if (msg.type === "youtube_play") {
        this.playYouTubeTrack(msg.query || msg.title, msg.embedUrl);
      } else if (msg.type === "memory_sync") {
        if (Array.isArray(msg.memories)) {
          this.memories = msg.memories;
          this.updateMemoryCounts(this.memories.length);
          this.renderMemories();
        }
      } else if (msg.type === "error") {
        alert(msg.error);
        this.disconnect("Error occurred");
      }
    } catch (err) {
      console.error("Server message error:", err);
    }
  }

  async startMicrophone() {
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true
      }
    });

    const micCtx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: 16000 });
    if (micCtx.state === "suspended") await micCtx.resume();

    const source = micCtx.createMediaStreamSource(this.micStream);
    this.inputAnalyser = micCtx.createAnalyser();
    this.inputAnalyser.fftSize = 128;

    const processor = micCtx.createScriptProcessor(2048, 1, 1);
    processor.onaudioprocess = (e) => {
      if (!this.isConnected || this.isMicMuted) return;
      const inputData = e.inputBuffer.getChannelData(0);
      const pcm16 = this.floatTo16BitPCM(inputData);
      const base64Audio = this.base64ArrayBuffer(pcm16);

      if (this.ws && this.ws.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: "audio_chunk", data: base64Audio }));
      } else if (this.directLive) {
        this.directLive.sendAudioChunk(base64Audio);
      }
    };

    source.connect(this.inputAnalyser);
    source.connect(processor);

    const silentNode = micCtx.createGain();
    silentNode.gain.value = 0;
    processor.connect(silentNode);
    silentNode.connect(micCtx.destination);

    this.micProcessor = processor;
    this.micAudioContext = micCtx;
  }

  toggleMicMute() {
    if (!this.isConnected) return;
    this.isMicMuted = !this.isMicMuted;
    if (this.micStream) {
      this.micStream.getAudioTracks().forEach((t) => {
        t.enabled = !this.isMicMuted;
      });
    }
    if (this.isMicMuted) {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: "audio_stream_end" }));
      } else {
        this.directLive?.sendAudioStreamEnd();
      }
      this.btnMuteMic.classList.add("muted-chip");
      this.muteMicIcon.textContent = "🔇";
      this.muteMicText.textContent = "Muted";
    } else {
      this.btnMuteMic.classList.remove("muted-chip");
      this.muteMicIcon.textContent = "🎙️";
      this.muteMicText.textContent = "Mic On";
    }
  }

  async toggleSpeakerMode() {
    const nextMode = this.audioOutputMode === "speaker" ? "earpiece" : "speaker";
    await this.applySpeakerMode(nextMode);
  }

  async applySpeakerMode(mode) {
    this.audioOutputMode = mode === "earpiece" ? "earpiece" : "speaker";
    safeStorage.set("myraa_audio_mode", this.audioOutputMode);
    const isEarpiece = this.audioOutputMode === "earpiece";

    if (this.phoneFilterNode && this.outputGainNode && this.audioContext) {
      if (isEarpiece) {
        this.phoneFilterNode.type = "bandpass";
        this.phoneFilterNode.frequency.setValueAtTime(1800, this.audioContext.currentTime);
        this.phoneFilterNode.Q.setValueAtTime(0.85, this.audioContext.currentTime);
        this.outputGainNode.gain.setValueAtTime(0.78, this.audioContext.currentTime);
      } else {
        this.phoneFilterNode.type = "allpass";
        this.outputGainNode.gain.setValueAtTime(1.0, this.audioContext.currentTime);
      }
    }

    this.callSpeakerIcon.textContent = isEarpiece ? "📞" : "🔊";
    this.callSpeakerText.textContent = isEarpiece ? "Earpiece" : "Speaker";
    this.btnCallSpeakerToggle.classList.toggle("earpiece-active", isEarpiece);

    if (this.audioContext && typeof this.audioContext.setSinkId === "function") {
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        const outputs = devices.filter((d) => d.kind === "audiooutput");
        const target = outputs.find((d) => {
          const l = (d.label || "").toLowerCase();
          return isEarpiece
            ? l.includes("earpiece") || l.includes("receiver") || l.includes("phone")
            : l.includes("speaker") || l.includes("loudspeaker");
        });
        if (target) await this.audioContext.setSinkId(target.deviceId);
      } catch {
        /* optional hardware routing */
      }
    }
  }

  disconnect(reason = "Tap Mic or Type Below") {
    this.isConnected = false;
    this.isMicMuted = false;
    this.liveTurnBuffer = "";
    this.setState("idle");

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        /* ignore */
      }
      this.ws = null;
    }

    if (this.directLive) {
      this.directLive.close();
      this.directLive = null;
    }

    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }

    if (this.micAudioContext) {
      try {
        this.micAudioContext.close();
      } catch {
        /* ignore */
      }
      this.micAudioContext = null;
    }
    this.inputAnalyser = null;

    if (this.wakeLock) {
      this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }

    this.stopAllAudio();
    this.btnMuteMic.classList.add("hidden");
    this.btnToggleCall.classList.remove("active");
    this.btnToggleCall.classList.add("idle");
    this.iconMic.classList.remove("hidden");
    this.iconHangup.classList.add("hidden");
    this.statusText.textContent = reason;
  }

  // --- Audio Playback Engine (24kHz Gapless) ---
  playAudioChunk(base64Data) {
    if (!this.audioContext || !base64Data) return;
    this.setState("speaking");

    const uint8 = this.base64ToUint8Array(base64Data);
    const float32 = this.pcm16ToFloats(uint8);
    const buffer = this.audioContext.createBuffer(1, float32.length, 24000);
    buffer.getChannelData(0).set(float32);

    const source = this.audioContext.createBufferSource();
    source.buffer = buffer;

    if (this.phoneFilterNode) {
      source.connect(this.phoneFilterNode);
    } else if (this.analyser) {
      source.connect(this.analyser);
    }

    const now = this.audioContext.currentTime;
    const startTime = Math.max(now, this.nextPlayTime);
    source.start(startTime);
    this.nextPlayTime = startTime + buffer.duration;
    this.activeAudioSources.push(source);

    source.onended = () => {
      const idx = this.activeAudioSources.indexOf(source);
      if (idx !== -1) this.activeAudioSources.splice(idx, 1);
      if (this.activeAudioSources.length === 0 && this.isConnected) {
        this.setState("listening");
      }
    };
  }

  stopAllAudio() {
    this.activeAudioSources.forEach((src) => {
      try {
        src.stop();
      } catch {
        /* ignore */
      }
    });
    this.activeAudioSources = [];
    this.nextPlayTime = 0;
  }

  setVideoState(videoState) {
    const videos = {
      idle: this.videoIdle,
      thinking: this.videoThinking,
      talking: this.videoTalking
    };
    Object.entries(videos).forEach(([key, vid]) => {
      if (!vid) return;
      if (key === videoState) {
        vid.classList.add("active");
        vid.play().catch(() => {});
      } else {
        vid.classList.remove("active");
      }
    });
  }

  setState(newState) {
    this.state = newState;
    this.statusDot.className = "status-dot " + (newState === "idle" ? "" : newState);
    this.vrmAvatar?.setState(newState, this.analyser);

    if (newState === "speaking") {
      this.statusDot.classList.add("speaking");
      this.speakingBadge?.classList.remove("hidden");
      this.statusText.textContent = "Myraa is speaking...";
      this.setVideoState("talking");
      if (this.ambientGlow) {
        this.ambientGlow.style.background =
          "radial-gradient(circle, rgba(16, 185, 129, 0.46) 0%, rgba(34, 211, 238, 0.22) 52%, transparent 72%)";
      }
    } else {
      this.statusDot.classList.remove("speaking");
      this.speakingBadge?.classList.add("hidden");
      if (this.ambientGlow) {
        this.ambientGlow.style.background = "";
      }

      if (newState === "connecting") {
        this.statusText.textContent = "Connecting to Myraa...";
        this.setVideoState("thinking");
      } else if (newState === "listening") {
        this.statusText.textContent = "Listening to you...";
        this.setVideoState("idle");
      } else {
        this.statusText.textContent = "Tap Mic or Type Below";
        this.setVideoState("idle");
      }
    }
  }

  showCaption(text, speaker = "🌸 Myraa") {
    if (!text) return;
    if (this.captionSpeaker) this.captionSpeaker.textContent = speaker;
    this.captionText.textContent = `"${text}"`;
  }

  // --- Utilities ---
  escapeHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  floatTo16BitPCM(input) {
    const buffer = new ArrayBuffer(input.length * 2);
    const view = new DataView(buffer);
    for (let i = 0, offset = 0; i < input.length; i++, offset += 2) {
      const s = Math.max(-1, Math.min(1, input[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return buffer;
  }

  pcm16ToFloats(uint8Array) {
    const int16 = new Int16Array(uint8Array.buffer, uint8Array.byteOffset, uint8Array.byteLength / 2);
    const floats = new Float32Array(int16.length);
    for (let i = 0; i < int16.length; i++) {
      floats[i] = int16[i] / 32768.0;
    }
    return floats;
  }

  base64ArrayBuffer(arrayBuffer) {
    let binary = "";
    const bytes = new Uint8Array(arrayBuffer);
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  }

  base64ToUint8Array(base64) {
    const binary = window.atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  // --- 60FPS Audio-Reactive Particle Field & 24-Bar Waveform ---
  initParticleCanvas() {
    this.canvas = document.getElementById("visualizerCanvas");
    this.ctx = this.canvas.getContext("2d");
    this.resizeParticleCanvas();

    const palette = THEME_PARTICLES[this.themeName] || THEME_PARTICLES.cyan;
    const isLowTier = (navigator.hardwareConcurrency || 4) <= 4;
    const count = isLowTier ? 24 : 38;
    this.particles = Array.from({ length: count }, (_, idx) => ({
      angle: Math.random() * Math.PI * 2,
      distance: 92 + Math.random() * 68,
      size: 1.4 + Math.random() * 2,
      speed: 0.004 + Math.random() * 0.012,
      color: palette[idx % 2],
      alpha: 0.22 + Math.random() * 0.45
    }));
    this.animateVisuals();
  }

  resizeParticleCanvas() {
    if (!this.canvas || !this.ctx) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = this.canvas.parentElement?.clientWidth || window.innerWidth;
    this.height = this.canvas.parentElement?.clientHeight || window.innerHeight;
    this.canvas.width = this.width * dpr;
    this.canvas.height = this.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  initWaveformCanvas() {
    this.wfCanvas = document.getElementById("waveformCanvas");
    if (!this.wfCanvas) return;
    this.wfCtx = this.wfCanvas.getContext("2d");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.wfWidth = 220;
    this.wfHeight = 28;
    this.wfCanvas.width = this.wfWidth * dpr;
    this.wfCanvas.height = this.wfHeight * dpr;
    this.wfCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.wfPhase = 0;
  }

  animateVisuals = () => {
    requestAnimationFrame(this.animateVisuals);
    if (document.hidden) return;

    let audioEnergy = 0;
    const activeAnalyser =
      this.state === "speaking"
        ? this.analyser
        : this.state === "listening" && !this.isMicMuted
        ? this.inputAnalyser
        : null;

    if (activeAnalyser) {
      try {
        activeAnalyser.getByteFrequencyData(this.waveformData);
        let sum = 0;
        for (let i = 0; i < 10; i++) sum += this.waveformData[i];
        audioEnergy = sum / (10 * 255);
      } catch {
        /* ignore */
      }
    }

    // 1. Draw Particle Ring
    if (this.ctx) {
      this.ctx.clearRect(0, 0, this.width, this.height);
      const cx = this.width / 2;
      const cy = this.height / 2 - 8;

      for (const p of this.particles) {
        if (!this.reducedMotion) {
          p.angle += p.speed * (1 + audioEnergy * 2.8);
        }
        const dist = p.distance + audioEnergy * 30;
        const x = cx + Math.cos(p.angle) * dist;
        const y = cy + Math.sin(p.angle) * dist;

        this.ctx.beginPath();
        this.ctx.arc(x, y, p.size * (1 + audioEnergy * 0.7), 0, Math.PI * 2);
        this.ctx.fillStyle = `${p.color}${Math.min(0.95, p.alpha + audioEnergy * 0.45)})`;
        this.ctx.fill();
      }
    }

    // 2. Draw 24-Bar Audio Waveform
    if (this.wfCtx) {
      const ctx = this.wfCtx;
      const w = this.wfWidth;
      const h = this.wfHeight;
      ctx.clearRect(0, 0, w, h);

      this.wfPhase += this.reducedMotion ? 0 : 0.06;
      const bars = 24;
      const barW = 3;
      const gap = (w - bars * barW) / (bars - 1);

      ctx.fillStyle =
        this.state === "speaking"
          ? "#10b981"
          : this.state === "listening"
          ? "#22d3ee"
          : this.state === "connecting"
          ? "#f59e0b"
          : "rgba(148, 163, 184, 0.28)";

      for (let i = 0; i < bars; i++) {
        let level = 0.12;
        if (this.state === "idle") {
          level = 0.1 + 0.05 * Math.sin(i * 0.5);
        } else if (activeAnalyser) {
          const val = this.waveformData[(i * 2) % this.waveformData.length] / 255;
          const idleWave = 0.15 + 0.08 * Math.sin(this.wfPhase + i * 0.4);
          level = Math.max(idleWave, val);
        } else {
          level = 0.22 + 0.25 * Math.abs(Math.sin(this.wfPhase * 1.4 + i * 0.35));
        }

        const barH = Math.max(3, Math.min(h - 4, level * (h - 4)));
        const x = i * (barW + gap);
        const y = (h - barH) / 2;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, 2);
        ctx.fill();
      }
    }
  };
}

window.addEventListener("DOMContentLoaded", () => {
  new MyraaMobileV2();
});
