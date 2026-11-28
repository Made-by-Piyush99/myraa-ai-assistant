import React, { useEffect, useState } from "react";
import {
  Settings,
  X,
  Power,
  Mic,
  Cpu,
  Info,
  Check,
  AlertTriangle,
  Volume2,
  Sparkles,
  Shield,
  Chrome,
  Folder,
  Eye,
  Play,
  CheckCircle2,
  Key,
  ShieldAlert,
  Copy,
  RefreshCw,
  Globe,
} from "lucide-react";
import { motion, AnimatePresence } from "motion/react";
import {
  MyraaSettings,
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
} from "../lib/settingsStore";

interface SettingsPanelProps {
  isOpen: boolean;
  onClose: () => void;
  /** Current settings (owned by App so wake-word state stays in sync). */
  settings: MyraaSettings;
  /** Persist a settings patch (also notifies App of changes). */
  onChange: (patch: Partial<MyraaSettings>) => void;
  themeColor: string;
}

type SettingsTab = "general" | "permissions" | "voice" | "system" | "about";

/** A single toggle row matching the existing "Screen Vision Mode" switch style. */
function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="py-3 border-t border-white/10 flex items-center justify-between gap-4 text-left">
      <div className="flex flex-col">
        <span className="text-xs font-semibold font-mono tracking-wide text-slate-100">{label}</span>
        <span className="text-[11px] font-sans text-slate-300/85 leading-snug max-w-[290px] mt-0.5">
          {description}
        </span>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`w-11 h-6 rounded-full p-0.5 shrink-0 transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#04060e] cursor-pointer ${
          checked ? "bg-cyan-500 shadow-[0_0_12px_rgba(34,211,238,0.4)]" : "bg-white/15 hover:bg-white/25"
        }`}
      >
        <div
          className={`bg-white w-5 h-5 rounded-full shadow-md transform transition-transform duration-200 ease-out ${
            checked ? "translate-x-5" : "translate-x-0"
          }`}
        />
      </button>
    </div>
  );
}

export function SettingsPanel({ isOpen, onClose, settings, onChange, themeColor }: SettingsPanelProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>("general");
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [agentHealth, setAgentHealth] = useState<{
    online: boolean;
    toolCount?: number;
    cpu?: string;
    ram?: string;
  }>({ online: false });

  const [ytTesting, setYtTesting] = useState(false);
  const [ytStatus, setYtStatus] = useState<{ ok?: boolean; message?: string } | null>(null);
  const [cdpStatus, setCdpStatus] = useState<{
    running: boolean;
    port: number;
    open_tabs?: number;
    recommended_command?: string;
    launching?: boolean;
  }>({ running: false, port: 9222 });
  const [safetyState, setSafetyState] = useState<{
    emergency_stopped: boolean;
    reason?: string;
    dpi?: { scaling_percent?: number; width?: number; height?: number };
    browser_mode?: string;
  }>({ emergency_stopped: false });
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [copiedPathKey, setCopiedPathKey] = useState<string | null>(null);
  const [switchingMode, setSwitchingMode] = useState(false);
  const [browserSwitchNote, setBrowserSwitchNote] = useState<string | null>(null);

  const handleCopyValue = (key: string, val: string) => {
    navigator.clipboard?.writeText(val);
    setCopiedPathKey(key);
    setTimeout(() => setCopiedPathKey(null), 1800);
  };

  const handleSwitchBrowser = async (mode: "builtin" | "external") => {
    setSwitchingMode(true);
    setBrowserSwitchNote(null);
    try {
      const r = await fetch("/api/browser/switch-mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, port: 9222 }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.ok !== false) {
        setSafetyState((prev) => ({ ...prev, browser_mode: mode }));
        setBrowserSwitchNote(
          mode === "external"
            ? "Switched to External Chrome (CDP :9222)."
            : "Switched to Built-in Playwright Chromium."
        );
      } else {
        setBrowserSwitchNote(d.error || d.message || "Switch failed — ensure Chrome :9222 is running.");
      }
    } catch {
      setBrowserSwitchNote("Desktop Agent offline on port 8765.");
    } finally {
      setSwitchingMode(false);
    }
  };

  const handleTestYoutubeKey = async () => {
    if (!settings.youtubeApiKey?.trim()) {
      setYtStatus({ ok: false, message: "Please enter an API key first." });
      return;
    }
    setYtTesting(true);
    setYtStatus(null);
    try {
      const res = await fetch(`/api/youtube/verify-key?key=${encodeURIComponent(settings.youtubeApiKey.trim())}`);
      const data = await res.json();
      if (res.ok && data.valid) {
        setYtStatus({ ok: true, message: "Key verified! YouTube Data API v3 connected." });
      } else {
        setYtStatus({ ok: false, message: data.error || "Key validation failed." });
      }
    } catch (err: any) {
      setYtStatus({ ok: false, message: err.message || "Could not contact verification server." });
    } finally {
      setYtTesting(false);
    }
  };

  // Enumerate microphones (mirrors how audio.ts grabs getUserMedia).
  useEffect(() => {
    if (!isOpen) return;
    const enumerate = async () => {
      try {
        if (!navigator.mediaDevices?.enumerateDevices) return;
        const devices = await navigator.mediaDevices.enumerateDevices();
        setMics(devices.filter((d) => d.kind === "audioinput"));
      } catch {
        /* permission may be needed first */
      }
    };
    enumerate();
  }, [isOpen]);

  // Probe desktop agent health (port 8765) via the server-side logs/health proxy.
  useEffect(() => {
    if (!isOpen) return;
    const probe = async () => {
      try {
        // Re-use the local agent directly (same machine, same browser).
        const res = await fetch("http://127.0.0.1:8765/health", { cache: "no-store" });
        if (!res.ok) {
          setAgentHealth({ online: false });
          return;
        }
        const data = await res.json();
        setAgentHealth({ online: true, toolCount: data.tool_count });
      } catch {
        // Cross-origin may fail; try the server proxy as a fallback.
        try {
          const res2 = await fetch("/api/agent-health", { cache: "no-store" });
          if (res2.ok) {
            const d = await res2.json();
            setAgentHealth({ online: !!d.online, toolCount: d.tool_count });
            return;
          }
        } catch {
          /* ignore */
        }
        setAgentHealth({ online: false });
      }
    };
    probe();
    const probeDualAndSafety = async () => {
      try {
        const [cdpRes, safRes] = await Promise.all([
          fetch("/api/browser/cdp-status?port=9222", { cache: "no-store" }),
          fetch("/api/safety/status", { cache: "no-store" }),
        ]);
        if (cdpRes.ok) setCdpStatus(await cdpRes.json());
        if (safRes.ok) setSafetyState(await safRes.json());
      } catch {
        /* ignore */
      }
    };
    probeDualAndSafety();
    const id = setInterval(() => {
      probe();
      probeDualAndSafety();
    }, 5000);
    return () => clearInterval(id);
  }, [isOpen]);

  const getThemeBadgeGlow = () => {
    switch (themeColor) {
      case "violet": return "border-purple-500/30 text-purple-400 bg-purple-500/10";
      case "crimson": return "border-rose-500/30 text-rose-400 bg-rose-500/10";
      case "emerald": return "border-emerald-500/30 text-emerald-400 bg-emerald-500/10";
      case "celestial": return "border-sky-500/30 text-sky-400 bg-sky-500/10";
      case "gold": return "border-amber-500/30 text-amber-400 bg-amber-500/10";
      case "rose": return "border-pink-500/30 text-pink-400 bg-pink-500/10";
      case "charcoal":
      default:
        return "border-indigo-500/30 text-indigo-400 bg-indigo-500/10";
    }
  };

  const tabs: { id: SettingsTab; label: string; icon: any }[] = [
    { id: "general", label: "GENERAL", icon: Power },
    { id: "permissions", label: "PERMISSIONS", icon: Shield },
    { id: "voice", label: "VOICE", icon: Mic },
    { id: "system", label: "SYSTEM", icon: Cpu },
    { id: "about", label: "ABOUT", icon: Info },
  ];

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {/* Backdrop Overlay — identical to MemoryDashboard */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="absolute inset-0 bg-black/70 z-40 backdrop-blur-sm"
          />

          {/* Slide-over Container — identical shell to MemoryDashboard */}
          <motion.div
            role="dialog"
            aria-modal="true"
            aria-label="Myraa Configuration"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", damping: 30, stiffness: 320 }}
            className="absolute inset-y-0 right-0 w-full max-w-lg bg-[#04060e]/95 border-l border-white/15 backdrop-blur-2xl z-50 flex flex-col shadow-[0_0_60px_rgba(0,0,0,0.85)]"
          >
            {/* Header */}
            <div className="p-6 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className={`p-2.5 rounded-xl border ${getThemeBadgeGlow()}`}>
                  <Settings size={22} className="animate-spin [animation-duration:10s]" />
                </div>
                <div>
                  <h3 className="font-display font-semibold text-lg tracking-tight text-white flex items-center gap-2">
                    Myraa Configuration
                    <Sparkles size={14} className="text-cyan-400" />
                  </h3>
                  <p className="text-[11px] font-mono uppercase tracking-widest text-slate-300 mt-0.5">
                    System settings &amp; preferences
                  </p>
                </div>
              </div>
              <button
                type="button"
                aria-label="Close configuration"
                onClick={onClose}
                className="p-2.5 rounded-xl border border-white/10 bg-white/5 hover:bg-white/15 text-slate-300 hover:text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            {/* Tab selector row — sized so all 5 tabs fit cleanly without edge clipping */}
            <div
              role="tablist"
              aria-label="Configuration sections"
              className="px-5 py-3 border-b border-white/10 flex items-center justify-between gap-1.5 overflow-x-auto no-scrollbar"
            >
              {tabs.map((t) => {
                const Icon = t.icon;
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(t.id)}
                    className={`relative flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-mono tracking-wide transition shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer ${
                      active
                        ? "border-cyan-400/70 text-cyan-200 font-semibold"
                        : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="settings-tab-pill"
                        transition={{ type: "spring", stiffness: 360, damping: 28 }}
                        className="absolute inset-0 rounded-xl bg-cyan-400/15 -z-10"
                      />
                    )}
                    <Icon size={13} />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Scrollable content area */}
            <div className="flex-1 overflow-y-auto p-6 space-y-5">
              {/* ---------------- GENERAL ---------------- */}
              {activeTab === "general" && (
                <div className="space-y-4">
                  <div className="text-[11px] font-mono uppercase tracking-widest text-slate-400">
                    Startup &amp; Appearance
                  </div>

                  <ToggleRow
                    label="LAUNCH AT STARTUP"
                    description="Start Myraa silently when Windows logs in"
                    checked={settings.autoStart}
                    onChange={(v) => {
                      onChange({ autoStart: v });
                      // Persist + push to backend; the desktop agent flips the
                      // HKCU Run registry key. We just record intent here.
                      void fetch("/api/settings", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ autoStart: v }),
                      }).catch(() => {});
                    }}
                  />

                  <ToggleRow
                    label="UI ANIMATIONS"
                    description="Enable motion and orb transitions"
                    checked={settings.animations}
                    onChange={(v) => onChange({ animations: v })}
                  />

                  {settings.autoStart && (
                    <div className="mt-2 p-3 rounded-xl border border-emerald-500/25 bg-emerald-500/10 flex items-center gap-2">
                      <Check size={14} className="text-emerald-400 shrink-0" />
                      <span className="text-[11px] font-mono text-emerald-200">
                        Myraa will auto-launch on next Windows login.
                      </span>
                    </div>
                  )}
                </div>
              )}

              {/* ---------------- PERMISSIONS ---------------- */}
              {activeTab === "permissions" && (
                <div className="space-y-5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-mono uppercase tracking-widest text-slate-400">
                      Security &amp; Device Permissions
                    </span>
                    <span className="text-[11px] font-mono text-cyan-300 bg-cyan-400/10 px-2.5 py-0.5 rounded-full border border-cyan-400/25 font-semibold">
                      ENFORCED AT RUNTIME
                    </span>
                  </div>

                  <div className="p-3.5 rounded-xl border border-white/10 bg-white/5 space-y-1">
                    <div className="flex items-center gap-2 text-xs font-mono text-white font-semibold">
                      <Shield size={14} className="text-cyan-400" />
                      Active Permission Governance
                    </div>
                    <p className="text-[11px] font-sans text-slate-300/85 leading-relaxed">
                      Toggle exact device access levels for Myraa. Any disallowed feature will be blocked instantly with zero execution.
                    </p>
                  </div>

                  {/* Core Permissions */}
                  <div className="space-y-3">
                    <ToggleRow
                      label="DESKTOP OS CONTROL"
                      description="Launch/close apps, adjust volume, screen brightness &amp; system power actions"
                      checked={settings.allowDesktopControl}
                      onChange={(v) => onChange({ allowDesktopControl: v })}
                    />

                    <ToggleRow
                      label="GOOGLE CHROME AUTOMATION"
                      description="Open tabs, search Google, navigate websites and control real Google Chrome"
                      checked={settings.allowChromeAccess}
                      onChange={(v) => onChange({ allowChromeAccess: v })}
                    />

                    <ToggleRow
                      label="USER BROWSER PROFILE & SAVED LOGINS"
                      description="Allow Myraa to open Google Chrome with your saved user profile, cookies, passwords, and accounts (YouTube, Instagram, Google, GitHub)"
                      checked={settings.allowUserProfileAccess}
                      onChange={(v) => onChange({ allowUserProfileAccess: v })}
                    />

                    <ToggleRow
                      label="LOCAL FILE SYSTEM ACCESS"
                      description="Allow creating, reading, listing, and searching project files on your PC"
                      checked={settings.allowFileSystem}
                      onChange={(v) => onChange({ allowFileSystem: v })}
                    />

                    <ToggleRow
                      label="SCREEN VISION &amp; CAPTURE"
                      description="Allow real-time screen capture streaming to Gemini multimodal vision"
                      checked={settings.allowScreenVision}
                      onChange={(v) => onChange({ allowScreenVision: v })}
                    />
                  </div>

                  {/* YouTube Integration Section */}
                  <div className="pt-3 border-t border-white/10 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-mono uppercase tracking-widest text-slate-400">
                        YouTube Integration &amp; Playback Target
                      </span>
                      <Play size={13} className="text-red-400" />
                    </div>

                    {/* Playback target toggle */}
                    <div className="p-3.5 rounded-xl border border-white/10 bg-white/5 space-y-2.5">
                      <label className="block text-[11px] font-mono tracking-wider text-slate-200 uppercase">
                        Playback Destination
                      </label>
                      <div className="grid grid-cols-2 gap-2.5">
                        <button
                          type="button"
                          onClick={() => onChange({ youtubePlaybackTarget: "inapp" })}
                          className={`p-3 rounded-xl border text-xs font-mono flex flex-col items-center justify-center gap-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400 cursor-pointer ${
                            settings.youtubePlaybackTarget === "inapp"
                              ? "border-red-500/60 bg-red-500/15 text-red-200 shadow-[0_0_15px_rgba(239,68,68,0.18)]"
                              : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
                          }`}
                        >
                          <Play size={14} />
                          <span className="font-bold">In-App Player</span>
                          <span className="text-[11px] font-sans text-slate-300/80">Holographic portal</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onChange({ youtubePlaybackTarget: "chrome" })}
                          className={`p-3 rounded-xl border text-xs font-mono flex flex-col items-center justify-center gap-1 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer ${
                            settings.youtubePlaybackTarget === "chrome"
                              ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-200 shadow-[0_0_15px_rgba(6,182,212,0.18)]"
                              : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
                          }`}
                        >
                          <Chrome size={14} />
                          <span className="font-bold">Google Chrome</span>
                          <span className="text-[11px] font-sans text-slate-300/80">External desktop tab</span>
                        </button>
                      </div>
                    </div>

                    {/* YouTube API Key */}
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <label className="text-[11px] font-mono tracking-wider text-slate-200 uppercase flex items-center gap-1.5">
                          <Key size={12} className="text-amber-400" />
                          YouTube API v3 Key (Optional)
                        </label>
                        <span className="text-[11px] font-mono text-slate-400">
                          {settings.youtubeApiKey ? "CUSTOM KEY SET" : "DEFAULT ENGINE ACTIVE"}
                        </span>
                      </div>
                      
                      <div className="flex gap-2">
                        <input
                          type="password"
                          value={settings.youtubeApiKey || ""}
                          onChange={(e) => {
                            onChange({ youtubeApiKey: e.target.value });
                            setYtStatus(null);
                          }}
                          placeholder="AIzaSy..."
                          className="flex-1 px-3 py-2 rounded-xl border border-white/15 bg-white/5 text-xs text-white font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 transition"
                        />
                        <button
                          type="button"
                          onClick={handleTestYoutubeKey}
                          disabled={ytTesting || !settings.youtubeApiKey}
                          className="px-3.5 py-2 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 disabled:opacity-40 text-[11px] font-mono text-cyan-200 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
                        >
                          {ytTesting ? "TESTING..." : "TEST KEY"}
                        </button>
                      </div>

                      {ytStatus && (
                        <div
                          className={`p-2.5 rounded-lg border text-[11px] font-mono flex items-center gap-1.5 ${
                            ytStatus.ok
                              ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                              : "border-rose-500/30 bg-rose-500/10 text-rose-200"
                          }`}
                        >
                          {ytStatus.ok ? <CheckCircle2 size={13} /> : <AlertTriangle size={13} />}
                          <span>{ytStatus.message}</span>
                        </div>
                      )}

                      <span className="text-[11px] text-slate-300/80 font-sans block leading-relaxed">
                        Direct API connects live video stats, search &amp; trending lists. If left empty, Myraa uses the built-in fast scraper engine.
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* ---------------- VOICE ---------------- */}
              {activeTab === "voice" && (
                <div className="space-y-4">
                  <div className="text-[11px] font-mono uppercase tracking-widest text-slate-400">
                    Wake Word &amp; Microphone
                  </div>

                  <ToggleRow
                    label="WAKE WORD"
                    description="Always-listen for the activation phrase"
                    checked={settings.wakeWordEnabled}
                    onChange={(v) => onChange({ wakeWordEnabled: v })}
                  />

                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-mono tracking-wider text-slate-200 uppercase">
                      Wake Phrase
                    </label>
                    <input
                      type="text"
                      value={settings.wakePhrase}
                      onChange={(e) => onChange({ wakePhrase: e.target.value })}
                      placeholder="hey myraa"
                      className="w-full px-3 py-2.5 rounded-xl border border-white/15 bg-white/5 text-sm text-white font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 transition"
                    />
                    <span className="text-[11px] text-slate-300/80 font-sans block">
                      Say this phrase to activate Myraa hands-free
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block text-[11px] font-mono tracking-wider text-slate-200 uppercase">
                      Microphone
                    </label>
                    <select
                      value={settings.micDeviceId}
                      onChange={(e) => onChange({ micDeviceId: e.target.value })}
                      className="w-full px-3 py-2.5 rounded-xl border border-white/15 bg-[#0a0d18] text-sm text-white font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 transition cursor-pointer"
                    >
                      <option value="">System Default</option>
                      {mics.map((m, i) => (
                        <option key={m.deviceId || i} value={m.deviceId}>
                          {m.label || `Microphone ${i + 1}`}
                        </option>
                      ))}
                    </select>
                    <span className="text-[11px] text-slate-300/80 font-mono block">
                      {mics.length === 0
                        ? "Grant mic permission to list devices"
                        : `${mics.length} device(s) detected`}
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="block text-[11px] font-mono tracking-wider text-slate-200 uppercase">
                        Sensitivity
                      </label>
                      <span className="text-xs font-mono text-cyan-300 font-semibold">
                        {settings.sensitivity}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={settings.sensitivity}
                      onChange={(e) => onChange({ sensitivity: Number(e.target.value) })}
                      className="w-full accent-cyan-400 cursor-pointer"
                    />
                    <span className="text-[11px] text-slate-300/80 font-sans block">
                      Higher sensitivity gives faster re-arm and more matches
                    </span>
                  </div>
                </div>
              )}

              {/* ---------------- SYSTEM ---------------- */}
              {activeTab === "system" && (
                <div className="space-y-4">
                  <div className="text-[11px] font-mono uppercase tracking-widest text-slate-400">
                    Desktop Control Agent
                  </div>

                  <div
                    className={`p-4 rounded-xl border flex items-center gap-3 ${
                      agentHealth.online
                        ? "border-emerald-500/25 bg-emerald-500/10"
                        : "border-rose-500/25 bg-rose-500/10"
                    }`}
                  >
                    <div
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                        agentHealth.online ? "bg-emerald-400 animate-pulse" : "bg-rose-400"
                      }`}
                    />
                    <div className="flex-1">
                      <div className="text-xs font-mono font-semibold text-white">
                        {agentHealth.online ? "Agent Online (127.0.0.1:8765)" : "Agent Offline"}
                      </div>
                      <div className="text-[11px] font-mono text-slate-300">
                        {agentHealth.online
                          ? `${agentHealth.toolCount ?? 0} automation tools registered`
                          : "Start the Python agent on port 8765"}
                      </div>
                    </div>
                    <Cpu size={18} className="text-slate-300" />
                  </div>

                  <div className="p-3.5 rounded-xl border border-white/10 bg-white/5 space-y-2">
                    <div className="flex items-center gap-2 text-[11px] font-mono text-slate-300 uppercase tracking-wider">
                      <Volume2 size={12} /> Capabilities
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 text-[11px] font-mono text-slate-200">
                      <span>✓ App control</span>
                      <span>✓ Dual Browser (CDP)</span>
                      <span>✓ OS Mouse / Keys</span>
                      <span>✓ DPI Scaling Aware</span>
                      <span>✓ Kill Switch</span>
                      <span>✓ Files &amp; Power Gate</span>
                      <span>✓ mss Screen Capture</span>
                      <span>✓ Clipboard &amp; OCR</span>
                    </div>
                  </div>

                  {/* Dual Browser Engine + External Chrome CDP (:9222) */}
                  <div className="p-4 rounded-xl border border-white/10 bg-white/5 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-mono uppercase tracking-widest text-slate-200 flex items-center gap-1.5">
                        <Chrome size={13} className="text-cyan-400" />
                        Dual Browser Controller
                      </span>
                      <span
                        className={`text-[11px] font-mono px-2.5 py-0.5 rounded-full border ${
                          cdpStatus.running
                            ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
                            : "border-amber-500/35 bg-amber-500/15 text-amber-200"
                        }`}
                      >
                        {cdpStatus.running ? `CDP :9222 (${cdpStatus.open_tabs ?? 0} TABS)` : "CDP NOT LISTENING"}
                      </span>
                    </div>

                    {/* 1-Click Browser Mode Switcher */}
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={switchingMode}
                        onClick={() => handleSwitchBrowser("builtin")}
                        className={`px-3 py-2 rounded-xl border text-[11px] font-mono flex items-center justify-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer disabled:opacity-50 ${
                          (safetyState.browser_mode || "builtin") !== "external"
                            ? "border-cyan-400/60 bg-cyan-500/15 text-cyan-200 font-semibold"
                            : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
                        }`}
                      >
                        <Globe size={13} />
                        <span>Built-in Browser</span>
                      </button>

                      <button
                        type="button"
                        disabled={switchingMode}
                        onClick={() => handleSwitchBrowser("external")}
                        className={`px-3 py-2 rounded-xl border text-[11px] font-mono flex items-center justify-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400 cursor-pointer disabled:opacity-50 ${
                          safetyState.browser_mode === "external"
                            ? "border-emerald-400/60 bg-emerald-500/15 text-emerald-200 font-semibold"
                            : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
                        }`}
                      >
                        <Chrome size={13} />
                        <span>External Chrome :9222</span>
                      </button>
                    </div>

                    {browserSwitchNote && (
                      <div className="text-[11px] font-mono text-cyan-200 bg-cyan-500/10 border border-cyan-400/25 px-3 py-1.5 rounded-lg">
                        {browserSwitchNote}
                      </div>
                    )}

                    <p className="text-[11px] font-sans text-slate-300/85 leading-relaxed">
                      {cdpStatus.running
                        ? `External Chrome is ready on port ${cdpStatus.port}. MYRAA can attach directly to your logged-in Chrome tabs.`
                        : "Launch Chrome with remote debugging on port 9222 so MYRAA can operate your existing logins safely."}
                    </p>

                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={cdpStatus.launching}
                        onClick={async () => {
                          setCdpStatus((prev) => ({ ...prev, launching: true }));
                          try {
                            const r = await fetch("/api/browser/launch-cdp?port=9222", { method: "POST" });
                            if (r.ok) {
                              const data = await r.json();
                              setCdpStatus({ ...data, launching: false });
                              return;
                            }
                          } catch {
                            /* ignore */
                          }
                          setCdpStatus((prev) => ({ ...prev, launching: false }));
                        }}
                        className="px-3 py-2 rounded-xl border border-cyan-500/35 bg-cyan-500/15 hover:bg-cyan-500/25 text-[11px] font-mono text-cyan-200 flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer disabled:opacity-50"
                      >
                        <RefreshCw size={12} className={cdpStatus.launching ? "animate-spin" : ""} />
                        <span>{cdpStatus.running ? "Re-check Port 9222" : "Launch Chrome (:9222)"}</span>
                      </button>

                      {cdpStatus.recommended_command && (
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(cdpStatus.recommended_command || "");
                            setCopiedCmd(true);
                            setTimeout(() => setCopiedCmd(false), 2000);
                          }}
                          className="px-3 py-2 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 text-[11px] font-mono text-slate-200 flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/40 cursor-pointer"
                        >
                          {copiedCmd ? <Check size={12} className="text-emerald-400" /> : <Copy size={12} />}
                          <span>{copiedCmd ? "Copied Command" : "Copy Launch Cmd"}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Safety Kill Switch & DPI Calibration */}
                  <div className="p-4 rounded-xl border border-white/10 bg-white/5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-mono uppercase tracking-widest text-slate-200 flex items-center gap-1.5">
                        <ShieldAlert size={13} className={safetyState.emergency_stopped ? "text-rose-400" : "text-emerald-400"} />
                        Emergency Kill Switch
                      </span>
                      <span
                        className={`text-[11px] font-mono px-2.5 py-0.5 rounded-full border ${
                          safetyState.emergency_stopped
                            ? "border-rose-500/40 bg-rose-500/15 text-rose-200"
                            : "border-emerald-500/35 bg-emerald-500/15 text-emerald-200"
                        }`}
                      >
                        {safetyState.emergency_stopped ? "STOPPED" : "ARMED"}
                      </span>
                    </div>

                    <div className="text-[11px] font-mono text-slate-300 space-y-1">
                      <div>Hotkeys: Ctrl+Shift+Esc · Esc (during action) · Cursor top-left (0,0)</div>
                      {safetyState.dpi && (
                        <div>
                          Display: {safetyState.dpi.width}x{safetyState.dpi.height} @ {safetyState.dpi.scaling_percent}% DPI · Browser: {(safetyState.browser_mode || "builtin").toUpperCase()}
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={async () => {
                        const ep = safetyState.emergency_stopped ? "/api/safety/resume" : "/api/safety/stop";
                        const r = await fetch(ep, { method: "POST" });
                        if (r.ok) {
                          const d = await r.json();
                          setSafetyState((prev) => ({ ...prev, ...d }));
                        }
                      }}
                      className={`px-3.5 py-2 rounded-xl border text-[11px] font-mono flex items-center gap-1.5 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-400 cursor-pointer ${
                        safetyState.emergency_stopped
                          ? "border-emerald-500/35 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-200"
                          : "border-rose-500/35 bg-rose-500/15 hover:bg-rose-500/25 text-rose-200"
                      }`}
                    >
                      <ShieldAlert size={13} />
                      <span>{safetyState.emergency_stopped ? "Resume Automation" : "Trigger Emergency Stop"}</span>
                    </button>
                  </div>
                </div>
              )}

              {/* ---------------- ABOUT ---------------- */}
              {activeTab === "about" && (
                <div className="space-y-4">
                  <div className="text-[11px] font-mono uppercase tracking-widest text-slate-400">
                    About Myraa &amp; Installation Paths
                  </div>

                  <div className="p-4 rounded-xl border border-white/10 bg-white/5 space-y-3">
                    <div className="flex items-center gap-2">
                      <Info size={15} className="text-cyan-400" />
                      <span className="text-sm font-display font-semibold text-white">MYRAA AI Assistant</span>
                    </div>
                    <div className="space-y-1.5 text-xs font-mono text-slate-300">
                      <div className="flex justify-between">
                        <span className="text-slate-400">VERSION</span>
                        <span className="text-slate-100 font-semibold">V2.0.0 (Build 1.0.0)</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">ENGINE</span>
                        <span className="text-slate-100">Gemini Live 2.5</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">DESKTOP AGENT</span>
                        <span className="text-slate-100">FastAPI + Playwright + PyAutoGUI</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">WAKE WORD</span>
                        <span className="text-slate-100">Web Speech API</span>
                      </div>
                    </div>
                  </div>

                  {/* Executable & Installation Paths Card */}
                  <div className="p-4 rounded-xl border border-cyan-500/20 bg-cyan-500/[0.04] space-y-2.5">
                    <div className="flex items-center gap-2 text-[11px] font-mono uppercase tracking-widest text-cyan-300">
                      <Folder size={13} />
                      <span>Windows EXE &amp; Install Locations</span>
                    </div>
                    <div className="space-y-2">
                      {[
                        { key: "exe", label: "Installed App EXE", value: "C:\\Program Files\\MYRAA\\MYRAA.exe" },
                        { key: "dir", label: "Install Directory", value: "C:\\Program Files\\MYRAA" },
                        { key: "agent", label: "Desktop Agent EXE", value: "C:\\Program Files\\MYRAA\\resources\\agent\\myraa-agent.exe" },
                        { key: "setup", label: "Setup Installer EXE", value: "D:\\myraa\\MYRAA_\\myraa-ai-assistant\\release\\MYRAA-Setup-1.0.0.exe" },
                        { key: "portable", label: "Portable EXE", value: "D:\\myraa\\MYRAA_\\myraa-ai-assistant\\release\\MYRAA-Portable-1.0.0.exe" },
                        { key: "appdata", label: "Logs & Config", value: "%APPDATA%\\MYRAA" },
                      ].map((item) => (
                        <div
                          key={item.key}
                          className="p-2.5 rounded-lg border border-white/10 bg-black/40 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="text-[11px] font-mono text-slate-400">{item.label}</div>
                            <div className="text-[11px] font-mono text-slate-100 break-all leading-snug">
                              {item.value}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleCopyValue(item.key, item.value)}
                            aria-label={`Copy ${item.label}`}
                            className="px-2.5 py-1.5 rounded-lg border border-white/10 bg-white/5 hover:bg-white/15 text-[11px] font-mono text-cyan-200 flex items-center gap-1 shrink-0 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400 cursor-pointer"
                          >
                            {copiedPathKey === item.key ? (
                              <>
                                <Check size={11} className="text-emerald-400" />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy size={11} />
                                <span>Copy</span>
                              </>
                            )}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="p-3.5 rounded-xl border border-amber-500/20 bg-amber-500/10 flex items-start gap-2.5">
                    <AlertTriangle size={14} className="text-amber-300 shrink-0 mt-0.5" />
                    <span className="text-[11px] font-sans text-amber-200/90 leading-relaxed">
                      Keep this tab active for wake-word detection. Microphone access is required for hands-free voice activation.
                    </span>
                  </div>
                </div>
              )}
            </div>

            {/* Footer status bar — mirrors MemoryDashboard */}
            <div className="px-6 py-3.5 border-t border-white/10 bg-white/5 flex items-center justify-between">
              <span className="text-[11px] font-mono uppercase tracking-widest text-slate-400">
                Preferences auto-save
              </span>
              <span className="text-[11px] font-mono uppercase tracking-widest text-slate-400">
                Myraa V2
              </span>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
