import express from "express";
import http from "http";
import path from "path";
import { WebSocketServer } from "ws";
import { GoogleGenAI, Modality, Type, LiveServerMessage } from "@google/genai";
import dotenv from "dotenv";
import * as fs from "fs";
import { 
  loadMemories, 
  saveMemories, 
  formatSystemInstructionsWithMemories, 
  processConversationSlice 
} from "./server_memory";
import { Memory } from "./src/lib/memoryTypes";
import {
  DATA_DIR,
  dataFile,
  getGeminiApiKey,
  hasGeminiApiKey,
  setGeminiApiKey,
} from "./server_paths";

dotenv.config();

// ---------------------------------------------------------------------------
// MYRAA V2 — Logging (Feature 7).
// Appends timestamped lines to logs/{commands,startup,errors}.log.
// Never throws; logging failures are swallowed so they can't break the app.
// ---------------------------------------------------------------------------
const LOGS_DIR = path.join(DATA_DIR, "logs");
try { fs.mkdirSync(LOGS_DIR, { recursive: true }); } catch { /* already exists */ }

function appendLog(fileName: string, message: string): void {
  try {
    const line = `[${new Date().toISOString()}] ${message}\n`;
    fs.appendFile(path.join(LOGS_DIR, fileName), line, () => {});
  } catch {
    /* logging is best-effort */
  }
}
const logCommand = (m: string) => appendLog("commands.log", m);
const logStartup = (m: string) => appendLog("startup.log", m);
const logError = (m: string) => appendLog("errors.log", m);

// ---------------------------------------------------------------------------
// MYRAA Settings & Permission Governance (V2).
// Reads settings.json persisted by the client to strictly enforce toggles.
// ---------------------------------------------------------------------------
const SETTINGS_FILE = dataFile("settings.json");

function loadSettingsFile(): Record<string, any> {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      return JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf-8"));
    }
  } catch { /* corrupt file — return defaults */ }
  return {
    allowDesktopControl: true,
    allowChromeAccess: true,
    allowUserProfileAccess: true,
    allowFileSystem: true,
    allowScreenVision: true,
    youtubePlaybackTarget: "chrome",
    youtubeApiKey: ""
  };
}

function saveSettingsFile(data: Record<string, unknown>): void {
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(data, null, 2), "utf-8");
  } catch (err: any) {
    logError(`SAVE_SETTINGS_ERROR: ${err.message}`);
  }
}

// Tool Permission Classification
const DESKTOP_CONTROL_TOOLS = new Set([
  "openApplication", "closeApplication", "volumeUp", "volumeDown", "setVolume",
  "muteToggle", "requestPowerAction", "executePowerAction", "minimizeWindow",
  "maximizeWindow", "closeWindow", "switchApplication", "systemInfo", "gpuInfo",
  "temperatureInfo", "brightnessUp", "brightnessDown", "setBrightness",
  "copySelected", "pasteClipboard", "getClipboard", "clearClipboard",
  "mouseMove", "mouseClick", "mouseDoubleClick", "mouseRightClick", "mouseScroll",
  "mouseDrag", "mouseGetPosition", "keyboardType", "keyboardPress", "keyboardHotkey",
  "mouse_move", "mouse_click", "mouse_drag", "mouse_scroll", "keyboard_type", "keyboard_hotkey",
  "visualInteract", "visualMoveAndVerify", "handlePageScrollAndRealign", "getLearnedLandmarks", "clearLearnedLandmarks",
  "trackCursor", "clickAtCursor", "typeAtCursor", "learnCurrentCursorPosition"
]);

const CHROME_AUTOMATION_TOOLS = new Set([
  "openChrome", "chromeSearch", "openNewTab", "openWebsite", "searchWeb", "searchGoogle", "searchGitHub",
  "searchAndOpenFirstResult", "playYouTubeMusic",
  "desktopBrowserOpen", "desktopBrowserNavigate", "desktopBrowserOpenTab",
  "desktopBrowserCloseTab", "desktopBrowserSearch", "desktopBrowserClick",
  "desktopBrowserType", "desktopBrowserFillForm", "desktopBrowserGoBack",
  "desktopBrowserGoForward", "desktopBrowserScroll", "desktopBrowserClickFirstResult",
  "desktopBrowserSearchAndClickFirst", "browserOpen", "browserTabAction",
  "browser_switch_mode", "browser_check_external_chrome", "browser_navigate",
  "browser_get_elements", "browser_click", "browser_type", "browser_scroll", "browser_screenshot"
]);

const FILE_SYSTEM_TOOLS = new Set([
  "createFile", "createFolder", "listDrives", "executeFile", "readFile", "renameFile", "deleteFile", "moveFile",
  "openFolder", "listFiles", "searchFiles", "createPythonFile",
  "runPythonScript", "createProjectFolder", "writeCodeFile", "scaffoldAIModelProject"
]);

const SCREEN_VISION_TOOLS = new Set([
  "takeScreenshot", "saveScreenshot", "analyzeScreenshot", "readScreen", "screen_capture",
  "visualInteract", "visualMoveAndVerify", "handlePageScrollAndRealign", "getLearnedLandmarks", "clearLearnedLandmarks",
  "trackCursor", "clickAtCursor", "typeAtCursor", "learnCurrentCursorPosition"
]);

// ---------------------------------------------------------------------------
// MYRAA Desktop Control Agent — HTTP bridge to the Python FastAPI backend.
// ---------------------------------------------------------------------------
const DESKTOP_AGENT_URL = process.env.DESKTOP_AGENT_URL || "http://127.0.0.1:8765";
const DESKTOP_AGENT_TIMEOUT = 25_000; // ms

/**
 * The complete set of tool names routed to the Python desktop agent.
 * Kept in sync with desktop_agent/registry.py DESKTOP_TOOL_NAMES.
 */
const DESKTOP_TOOLS: ReadonlySet<string> = new Set([
  // applications / websites / search
  "openApplication", "closeApplication", "executeFile", "openWebsite", "openChrome", "chromeSearch",
  "openNewTab", "searchWeb", "searchYouTube", "searchGoogle", "searchGitHub", "playYouTubeMusic",
  "searchAndOpenFirstResult",
  // files & drives
  "createFile", "createFolder", "listDrives", "readFile", "renameFile", "deleteFile", "moveFile",
  "openFolder", "listFiles", "searchFiles",
  // pc control (volume + refresh + gated power)
  "volumeUp", "volumeDown", "muteToggle", "setVolume", "desktopRefresh",
  "requestPowerAction", "executePowerAction",
  // mouse pointer control
  "mouseMove", "mouseClick", "mouseDoubleClick", "mouseRightClick",
  "mouseScroll", "mouseDrag", "mouseGetPosition",
  // keyboard control & typing
  "keyboardType", "keyboardPress", "keyboardHotkey",
  // windows
  "minimizeWindow", "maximizeWindow", "closeWindow", "switchApplication",
  // clipboard
  "copySelected", "pasteClipboard", "getClipboard", "clearClipboard",
  // screenshot / screen reading
  "takeScreenshot", "saveScreenshot", "analyzeScreenshot", "readScreen",
  // browser automation (Playwright — desktop-owned, separate from holographic UI)
  "desktopBrowserOpen", "desktopBrowserNavigate", "desktopBrowserOpenTab",
  "desktopBrowserCloseTab", "desktopBrowserSearch", "desktopBrowserClick",
  "desktopBrowserType", "desktopBrowserFillForm", "desktopBrowserGoBack",
  "desktopBrowserGoForward", "desktopBrowserScroll", "desktopBrowserClickFirstResult",
  "desktopBrowserSearchAndClickFirst",
  // coding assistance
  "createPythonFile", "runPythonScript", "createProjectFolder", "writeCodeFile",
  // system information
  "systemInfo", "gpuInfo", "temperatureInfo",
  // brightness control (V2)
  "brightnessUp", "brightnessDown", "setBrightness",
  // Windows auto-start management (V2)
  "enableAutoStart", "disableAutoStart", "getAutoStartStatus",
  // Autonomous Visual Closed-Loop UI & Training Model (2.0)
  "visualInteract", "visualMoveAndVerify", "handlePageScrollAndRealign",
  "getLearnedLandmarks", "clearLearnedLandmarks",
  // Real-Time Cursor Tracking & Contextual Action (2.0)
  "trackCursor", "clickAtCursor", "typeAtCursor", "learnCurrentCursorPosition",
  // AI Model Scaffolding & Training Companion
  "scaffoldAIModelProject",
  // Automated Software Setup & Installation Wizard Assistant
  "automateInstaller",
  // Unified Dual Browser Controller (Built-in + External Chrome CDP)
  "browser_switch_mode", "browser_check_external_chrome", "browser_navigate",
  "browser_get_elements", "browser_click", "browser_type", "browser_scroll", "browser_screenshot",
  // Standardized OS-Level Screen, Mouse & Keyboard Controller
  "screen_capture", "mouse_move", "mouse_click", "mouse_drag", "mouse_scroll",
  "keyboard_type", "keyboard_hotkey",
  // Safety Guardrails & Emergency Stop Kill Switch
  "emergency_stop", "resume_automation", "get_safety_status", "request_confirmation",
]);

/**
 * Call the Python desktop agent.  Returns the parsed JSON response.
 * If the agent is unreachable, returns a user-friendly error payload.
 */
/**
 * Whether the desktop agent has been confirmed alive in this process lifetime.
 * If false, callDesktopAgent will probe /health and attempt an auto-spawn.
 */
let desktopAgentVerified = false;

/**
 * Auto-spawn the Python desktop agent as a detached child process if it is not
 * already listening. Looks for the project's bundled Python interpreter first,
 * falling back to `python` / `python3` on PATH. Runs detached so it survives
 * even if MYRAA's node process is killed.
 */
function spawnDesktopAgent(): void {
  const { spawn } = require("child_process");
  const agentEnv = {
    ...process.env,
    MYRAA_AGENT_HOST: "127.0.0.1",
    MYRAA_AGENT_PORT: "8765",
  };

  // Preferred path (packaged app): a PyInstaller-frozen agent exe that embeds
  // its own Python runtime. Set by the Electron main process via MYRAA_AGENT_EXE.
  const frozenExe = process.env.MYRAA_AGENT_EXE;
  if (frozenExe && fs.existsSync(frozenExe)) {
    try {
      const child = spawn(frozenExe, [], {
        cwd: path.dirname(frozenExe),
        detached: true,
        stdio: "ignore",
        windowsHide: true, // never flash a console window
        env: agentEnv,
      });
      child.unref();
      logStartup(`AGENT_SPAWN frozen exe pid=${child.pid} path=${frozenExe}`);
      console.log(`[Desktop Agent] Launched frozen agent (PID ${child.pid}).`);
      return;
    } catch (e: any) {
      logError(`AGENT_SPAWN_FROZEN_FAILED: ${e?.message || e}`);
      // fall through to the Python path below
    }
  }

  // Development fallback: run the agent from source using a local Python.
  const candidates = [
    process.env.MYRAA_PYTHON,
    "python",
    "python3",
    "C:\\Program Files\\PyManager\\python.exe",
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "Python", "Python314", "python.exe") : null,
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, "Programs", "Python", "Python311", "python.exe") : null,
  ].filter(Boolean) as string[];
  const py = candidates.find((p) => {
    try {
      require("child_process").execSync(`"${p}" --version`, { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  });
  if (!py) {
    console.warn("[Desktop Agent] No frozen agent and no Python interpreter found; desktop control unavailable.");
    logError("AGENT_SPAWN_NO_RUNTIME: neither MYRAA_AGENT_EXE nor Python available");
    return;
  }
  try {
    const appRoot = process.env.MYRAA_APP_ROOT || process.cwd();
    const child = spawn(
      py,
      ["-m", "uvicorn", "desktop_agent.main:app", "--host", "127.0.0.1", "--port", "8765"],
      { cwd: appRoot, detached: true, stdio: "ignore", windowsHide: true, env: agentEnv }
    );
    child.unref();
    logStartup(`AGENT_SPAWN python pid=${child.pid}`);
    console.log(`[Desktop Agent] Auto-spawned via Python (PID ${child.pid}).`);
  } catch (e: any) {
    console.warn(`[Desktop Agent] Auto-spawn failed: ${e?.message || e}`);
    logError(`AGENT_SPAWN_PYTHON_FAILED: ${e?.message || e}`);
  }
}

/**
 * Probe the desktop agent /health endpoint. Returns true if it responds 200.
 */
async function isDesktopAgentAlive(): Promise<number | false> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    const res = await fetch(`${DESKTOP_AGENT_URL}/health`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return false;
    const data: any = await res.json().catch(() => ({}));
    return Number(data?.tool_count || 1);
  } catch {
    return false;
  }
}

/**
 * Ensure the desktop agent is running. If not verified yet, probe health; if
 * down, auto-spawn and poll until it is ready (or timeout).
 */
async function ensureDesktopAgent(): Promise<void> {
  if (desktopAgentVerified) return;
  const count = await isDesktopAgentAlive();
  if (count) {
    desktopAgentVerified = true;
    console.log(`[Desktop Agent] Already running — ${count} tools available.`);
    return;
  }
  console.log("[Desktop Agent] Not detected. Auto-starting...");
  spawnDesktopAgent();
  for (let i = 1; i <= 20; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const readyCount = await isDesktopAgentAlive();
    if (readyCount) {
      desktopAgentVerified = true;
      console.log(`[Desktop Agent] Online after ${i}s — ${readyCount} tools available.`);
      return;
    }
  }
  console.warn("[Desktop Agent] Did not come online within 20s. Desktop control will be unavailable.");
}

async function callDesktopAgent(
  tool: string,
  args: Record<string, unknown>,
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  // ── Real runtime permission governance ──
  const settings = loadSettingsFile();
  if (DESKTOP_CONTROL_TOOLS.has(tool) && settings.allowDesktopControl === false) {
    logError(`PERMISSION_DENIED ${tool}: Desktop OS Control disabled.`);
    return { ok: false, error: "Permission Denied: Desktop OS Control is disabled in Settings > Permissions." };
  }
  if (CHROME_AUTOMATION_TOOLS.has(tool) && settings.allowChromeAccess === false) {
    logError(`PERMISSION_DENIED ${tool}: Chrome automation disabled.`);
    return { ok: false, error: "Permission Denied: Google Chrome & Web Automation is disabled in Settings > Permissions." };
  }
  if (FILE_SYSTEM_TOOLS.has(tool) && settings.allowFileSystem === false) {
    logError(`PERMISSION_DENIED ${tool}: File system disabled.`);
    return { ok: false, error: "Permission Denied: Local File System access is disabled in Settings > Permissions." };
  }
  if (SCREEN_VISION_TOOLS.has(tool) && settings.allowScreenVision === false) {
    logError(`PERMISSION_DENIED ${tool}: Screen vision disabled.`);
    return { ok: false, error: "Permission Denied: Screen Vision & Capture is disabled in Settings > Permissions." };
  }

  // Lazy ensure: if we haven't verified the agent, try (re)starting it once.
  if (!desktopAgentVerified) {
    await ensureDesktopAgent();
  }
  try {
    logCommand(`EXECUTE ${tool} ${JSON.stringify(args)}`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DESKTOP_AGENT_TIMEOUT);

    const res = await fetch(`${DESKTOP_AGENT_URL}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tool, args }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      logError(`AGENT_HTTP_${res.status} ${tool}: ${text.substring(0,200)}`);
      return { ok: false, error: `Desktop agent HTTP ${res.status}: ${text}` };
    }
    return await res.json();
  } catch (err: any) {
    desktopAgentVerified = false; // mark stale so next call retries the spawn
    const msg = err?.name === "AbortError"
      ? "Desktop agent timed out."
      : "Desktop agent is not running. Start it with: uvicorn desktop_agent.main:app --port 8765";
    logError(`AGENT_UNREACHABLE ${tool}: ${msg}`);
    return { ok: false, error: msg };
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  
  app.use(express.json());

  // Memory REST API Endpoints
  app.get("/api/memories", async (req, res) => {
    try {
      const memories = await loadMemories();
      res.json(memories);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/memories", async (req, res) => {
    try {
      const { category, text } = req.body;
      if (!category || !text) {
        return res.status(400).json({ error: "Category and text parameters are required." });
      }
      const memories = await loadMemories();
      const timestamp = new Date().toISOString();
      const newMemory: Memory = {
        id: Math.random().toString(36).substring(2, 11),
        category,
        text,
        createdAt: timestamp,
        updatedAt: timestamp
      };
      memories.push(newMemory);
      await saveMemories(memories);
      res.status(201).json(newMemory);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.delete("/api/memories/:id", async (req, res) => {
    try {
      const { id } = req.params;
      let memories = await loadMemories();
      memories = memories.filter(m => m.id !== id);
      await saveMemories(memories);
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ---------------------------------------------------------------------------
  // V2: Settings API — reads/writes settings.json for runtime governance.
  // ---------------------------------------------------------------------------
  app.get("/api/settings", async (_req, res) => {
    try {
      res.json(loadSettingsFile());
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/settings", async (req, res) => {
    try {
      const patch = req.body;
      if (!patch || typeof patch !== "object") {
        return res.status(400).json({ error: "Request body must be a JSON object." });
      }
      const current = loadSettingsFile();
      const next = { ...current, ...patch };
      saveSettingsFile(next);

      // If auto-start toggled, relay to the desktop agent so the registry key
      // is flipped immediately (don't wait for a voice command).
      if ("autoStart" in patch) {
        callDesktopAgent(patch.autoStart ? "enableAutoStart" : "disableAutoStart", {})
          .catch(() => {});
      }

      logCommand(`SETTINGS_UPDATED ${JSON.stringify(patch)}`);
      res.json(next);
    } catch (e: any) {
      logError(`SETTINGS_SAVE_ERROR: ${e.message}`);
      res.status(500).json({ error: e.message });
    }
  });

  // ---------------------------------------------------------------------------
  // Config / API-key onboarding.
  // The Gemini key is never shipped; each user supplies their own on first run.
  // GET reports only whether a key exists — the key itself is never returned.
  // ---------------------------------------------------------------------------
  app.get("/api/config", (_req, res) => {
    res.json({ hasApiKey: hasGeminiApiKey() });
  });

  app.post("/api/config/apikey", async (req, res) => {
    try {
      const key: string = (req.body?.apiKey ?? "").toString().trim();
      if (!key) {
        return res.status(400).json({ error: "API key is required." });
      }
      // Validate the key by listing models — this checks authentication only,
      // without depending on any single model's availability or per-model
      // quota (a 429 on one model must NOT read as an invalid key). We only
      // reject on genuine auth failures; transient/network errors still save,
      // since the live connection will surface any real problem later.
      try {
        const test = new GoogleGenAI({ apiKey: key });
        const pager = await test.models.list();
        await pager[Symbol.asyncIterator]().next(); // force the first request
      } catch (e: any) {
        const msg = String(e?.message || e);
        const isAuthError =
          /API[_ ]?KEY|PERMISSION_DENIED|UNAUTHENTICATED|invalid|401|403/i.test(msg);
        if (isAuthError) {
          logError(`APIKEY_VALIDATION_REJECTED: ${msg}`);
          return res.status(400).json({
            error: "That key was rejected by Google. Check it and try again.",
          });
        }
        logError(`APIKEY_VALIDATION_SOFT_FAIL (saving anyway): ${msg}`);
      }
      setGeminiApiKey(key);
      logCommand("APIKEY_SAVED");
      res.json({ ok: true, hasApiKey: true });
    } catch (e: any) {
      logError(`APIKEY_SAVE_ERROR: ${e?.message || e}`);
      res.status(500).json({ error: e?.message || "Failed to save API key." });
    }
  });

  // V2: Agent health proxy (for the Settings panel — avoids direct :8765 call
  // which may fail due to CORS when served on a different origin).
  app.get("/api/agent-health", async (_req, res) => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000);
      const r = await fetch(`${DESKTOP_AGENT_URL}/health`, { signal: ctrl.signal });
      clearTimeout(timer);
      if (r.ok) {
        const d = await r.json();
        res.json({ online: true, tool_count: d.tool_count });
      } else {
        res.json({ online: false });
      }
    } catch {
      res.json({ online: false });
    }
  });

  // Safety Kill-Switch & Dual Browser CDP proxy endpoints
  app.get("/api/safety/status", async (_req, res) => {
    try {
      const r = await fetch(`${DESKTOP_AGENT_URL}/safety/status`);
      res.json(await r.json());
    } catch {
      res.json({ ok: false, emergency_stopped: false, online: false });
    }
  });

  app.post("/api/safety/stop", async (_req, res) => {
    try {
      const r = await fetch(`${DESKTOP_AGENT_URL}/safety/stop`, { method: "POST" });
      res.json(await r.json());
    } catch (e: any) {
      res.status(503).json({ ok: false, error: e?.message || "Agent unreachable" });
    }
  });

  app.post("/api/safety/resume", async (_req, res) => {
    try {
      const r = await fetch(`${DESKTOP_AGENT_URL}/safety/resume`, { method: "POST" });
      res.json(await r.json());
    } catch (e: any) {
      res.status(503).json({ ok: false, error: e?.message || "Agent unreachable" });
    }
  });

  app.get("/api/browser/cdp-status", async (req, res) => {
    const port = Number(req.query.port) || 9222;
    try {
      const r = await fetch(`${DESKTOP_AGENT_URL}/browser/cdp-status?port=${port}`);
      res.json(await r.json());
    } catch {
      res.json({ running: false, port, error: "Desktop agent offline" });
    }
  });

  app.post("/api/browser/launch-cdp", async (req, res) => {
    const port = Number(req.body?.port || req.query?.port || 9222);
    const url = String(req.body?.url || "");
    try {
      const r = await fetch(
        `${DESKTOP_AGENT_URL}/browser/launch-cdp?port=${port}&url=${encodeURIComponent(url)}`,
        { method: "POST" }
      );
      res.json(await r.json());
    } catch (e: any) {
      res.status(503).json({ ok: false, error: e?.message || "Agent unreachable" });
    }
  });

  app.post("/api/browser/switch-mode", async (req, res) => {
    const mode = String(req.body?.mode || "builtin");
    const port = Number(req.body?.port || 9222);
    try {
      const out = await callDesktopAgent("browser_switch_mode", { mode, port });
      res.json(out);
    } catch (e: any) {
      res.status(503).json({ ok: false, error: e?.message || "Agent unreachable" });
    }
  });

  // V2: Logs API — returns recent log entries (last 100 lines) for display.
  app.get("/api/logs/:file", async (req, res) => {
    try {
      const fileName = String(req.params.file);
      // Whitelist to prevent directory traversal.
      if (!["commands", "startup", "errors"].includes(fileName)) {
        return res.status(400).json({ error: "Invalid log file. Use: commands, startup, or errors." });
      }
      const logPath = path.join(LOGS_DIR, `${fileName}.log`);
      if (!fs.existsSync(logPath)) {
        return res.json({ lines: [], file: fileName });
      }
      const content = fs.readFileSync(logPath, "utf-8");
      const lines = content.split("\n").filter(Boolean).slice(-100);
      res.json({ lines, file: fileName });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Safe Server-Side Scraper & HTML Proxy endpoint
  app.get("/api/proxy", async (req, res) => {
    try {
      const url = req.query.url as string;
      if (!url) {
        return res.status(400).json({ error: "Missing 'url' parameter." });
      }

      console.log(`[Proxy Scraper] Fetching external content for: ${url}`);
      const response = await fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36"
        }
      });

      if (!response.ok) {
        throw new Error(`Scraper failed to load page: status ${response.status}`);
      }

      const html = await response.text();

      // Simple regex-based HTML parsers for standard items
      const titleMatch = html.match(/<title>(.*?)<\/title>/i);
      const title = titleMatch ? titleMatch[1].trim() : "";

      // Extract high-level headings (h1, h2, h3)
      const headings: string[] = [];
      const headingMatches = html.matchAll(/<h([1-3])\b[^>]*>(.*?)<\/h\1>/gi);
      for (const match of headingMatches) {
        const text = match[2].replace(/<[^>]*>/g, "").trim();
        if (text && text.length > 3 && text.length < 120 && !headings.includes(text)) {
          headings.push(text);
        }
      }

      // Extract organic anchor links
      const links: { text: string; href: string }[] = [];
      const linkMatches = html.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi);
      for (const match of linkMatches) {
        let href = match[1].trim();
        const text = match[2].replace(/<[^>]*>/g, "").trim();
        
        if (text && text.length > 2 && text.length < 100) {
          if (href.startsWith("/")) {
            try {
              const u = new URL(url);
              href = `${u.protocol}//${u.host}${href}`;
            } catch {}
          }
          if (href.startsWith("http://") || href.startsWith("https://")) {
            links.push({ text, href });
          }
        }
      }

      // Extract general copy paragraphs
      const paragraphs: string[] = [];
      const paragraphMatches = html.matchAll(/<p\b[^>]*>(.*?)<\/p>/gi);
      for (const match of paragraphMatches) {
        const text = match[1].replace(/<[^>]*>/g, "").trim();
        if (text && text.length > 25 && text.length < 600 && !paragraphs.includes(text)) {
          paragraphs.push(text);
        }
      }

      // Extract button elements
      const buttons: string[] = [];
      const buttonMatches = html.matchAll(/<button\b[^>]*>(.*?)<\/button>/gi);
      for (const match of buttonMatches) {
        const text = match[1].replace(/<[^>]*>/g, "").trim();
        if (text && text.length > 1 && text.length < 60 && !buttons.includes(text)) {
          buttons.push(text);
        }
      }

      res.json({
        url,
        title,
        headings: headings.slice(0, 15),
        links: links.filter(l => !l.href.includes("javascript:")).slice(0, 30),
        buttons: buttons.slice(0, 15),
        paragraphs: paragraphs.slice(0, 12)
      });

    } catch (err: any) {
      console.error(`[Proxy Scraper] Error fetching ${req.query.url}:`, err.message);
      res.status(500).json({ error: `Scraper error: ${err.message}` });
    }
  });

  // High-fidelity fully functional HTML Proxy which circumvents CSP and X-Frame-Options
  app.get("/api/web-proxy", async (req, res) => {
    let targetUrl = "";
    try {
      const urlParam = req.query.url as string;
      if (!urlParam) {
        return res.status(400).send("Myraa Web Proxy Error: Missing target 'url' parameter");
      }

      targetUrl = urlParam.trim();
      
      // Prevent relative paths from requesting on same-origin
      if (targetUrl.startsWith("/")) {
        return res.status(400).send(`Myraa Web Proxy Error: Relative paths are not supported directly (${targetUrl}).`);
      }

      // Check protocol and hostname format
      try {
        if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
          targetUrl = "https://" + targetUrl;
        }
        const parsed = new URL(targetUrl);
        if (!parsed.hostname || !parsed.hostname.includes(".")) {
          throw new Error("Missing or invalid domain name extension (e.g. .com, .org, .net).");
        }
      } catch (err: any) {
        return res.status(400).send(`Myraa Web Proxy Error: Invalid URL specified: "${urlParam}". Make sure you enter a valid domain name.`);
      }

      console.log(`[Web Proxy] Routing connection through proxy: ${targetUrl}`);
      
      let response;
      try {
        response = await fetch(targetUrl, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8"
          }
        });
      } catch (fetchErr: any) {
        console.warn(`[Web Proxy Failed Fetch] Target: ${targetUrl} Error:`, fetchErr.message);
        return res.status(502).send(`Myraa Web Proxy Error: Unable to fetch the website "${targetUrl}". The site might be offline, or the URL address is spelled incorrectly. Details: ${fetchErr.message}`);
      }

      if (!response.ok) {
        return res.status(response.status).send(`Myraa Web Proxy Error: Failed loading remote website. Server returned status: ${response.status} (${response.statusText})`);
      }

      const contentType = response.headers.get("content-type") || "";
      
      // If it is not HTML (e.g. stylesheet, script, or image loaded directly), proxy it as binary
      if (!contentType.includes("text/html")) {
        const arrayBuffer = await response.arrayBuffer();
        res.setHeader("Content-Type", contentType);
        return res.send(Buffer.from(arrayBuffer));
      }

      let htmlContents = await response.text();

      // Inject base tag to resolve relative paths and direct parent communication scripts
      const baseUrlTag = `<base href="${targetUrl}" />`;
      const interceptorScript = `
        <script>
          (function() {
            // Hijack link interactions safely
            document.addEventListener('click', function(e) {
              var anchor = e.target.closest('a');
              if (anchor) {
                var href = anchor.getAttribute('href');
                if (href && !href.startsWith('#') && !href.startsWith('javascript:')) {
                  e.preventDefault();
                  try {
                    var resolvedUrl = new URL(href, window.location.href).href;
                    window.parent.postMessage({ type: 'NAVIGATE', url: resolvedUrl }, '*');
                  } catch (err) {
                    console.error("[Proxy Interceptor] Failed resolving link:", err);
                  }
                }
              }
            }, true);

            // Hijack search form submits
            document.addEventListener('submit', function(e) {
              var form = e.target;
              if (form) {
                e.preventDefault();
                try {
                  var formData = new FormData(form);
                  var params = new URLSearchParams();
                  formData.forEach(function(value, key) {
                    if (typeof value === 'string') {
                      params.append(key, value);
                    }
                  });
                  var actionAttr = form.getAttribute('action') || '';
                  var actionUrl = new URL(actionAttr, window.location.href).href;
                  if (form.method.toLowerCase() === 'get') {
                    actionUrl += (actionUrl.indexOf('?') !== -1 ? '&' : '?') + params.toString();
                  }
                  window.parent.postMessage({ type: 'NAVIGATE', url: actionUrl }, '*');
                } catch (err) {
                  console.error("[Proxy Interceptor] Failed submitting form:", err);
                }
              }
            }, true);

            // Neutralize parent context locks (frame-busters)
            window.alert = function(msg) { console.log("[Myraa Browser alert bypassed]:", msg); };
            window.confirm = function(msg) { console.log("[Myraa Browser confirm bypassed]:", msg); return true; };
            window.open = function(url) { window.parent.postMessage({ type: 'NAVIGATE', url: url }, '*'); return null; };
          })();
        </script>
      `;

      // Inject into <head> or prepend
      if (htmlContents.includes("<head>")) {
        htmlContents = htmlContents.replace("<head>", `<head>\n${baseUrlTag}\n${interceptorScript}`);
      } else if (htmlContents.includes("<HEAD>")) {
        htmlContents = htmlContents.replace("<HEAD>", `<HEAD>\n${baseUrlTag}\n${interceptorScript}`);
      } else {
        htmlContents = baseUrlTag + "\n" + interceptorScript + "\n" + htmlContents;
      }

      // Neutralize security headers to allow displaying in an iframe on same-origin
      res.setHeader("Content-Type", "text/html");
      res.setHeader("X-Myraa-Proxied", "true");
      res.removeHeader("X-Frame-Options");
      res.removeHeader("Content-Security-Policy");
      res.removeHeader("content-security-policy");
      res.removeHeader("x-frame-options");
      
      res.status(200).send(htmlContents);
    } catch (e: any) {
      console.warn("[Web Proxy Exception] Handled internal error:", e.message);
      res.status(500).send(`Myraa Web Proxy Error: Internal error occurred proxying URL "${targetUrl || "unknown"}". Details: ${e.message}`);
    }
  });

  // Verify YouTube Data API v3 Key endpoint
  app.get("/api/youtube/verify-key", async (req, res) => {
    try {
      const key = (req.query.key as string || "").trim();
      if (!key) {
        return res.status(400).json({ valid: false, error: "Missing API key parameter." });
      }

      const testUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&maxResults=1&q=test&key=${encodeURIComponent(key)}`;
      const response = await fetch(testUrl);
      if (response.ok) {
        return res.json({ valid: true, message: "YouTube Data API v3 key is verified and operational." });
      }
      const data: any = await response.json().catch(() => ({}));
      const errMsg = data?.error?.message || `YouTube API error (HTTP ${response.status})`;
      return res.status(400).json({ valid: false, error: errMsg });
    } catch (err: any) {
      return res.status(500).json({ valid: false, error: err.message || "Failed contacting YouTube verification server." });
    }
  });

  // Real-time live YouTube search proxy endpoint (Supports both official API & fast scraper)
  app.get("/api/youtube-search", async (req, res) => {
    try {
      const query = (req.query.q as string || "").trim();
      if (!query) {
        return res.status(400).json({ error: "Missing query q" });
      }

      // Check for user-configured YouTube Data API v3 key
      const settings = loadSettingsFile();
      const apiKey = ((req.query.key as string) || settings.youtubeApiKey || "").trim();

      if (apiKey) {
        try {
          console.log(`[YouTube Official API] Querying YouTube Data API v3 for: "${query}"`);
          const apiUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&maxResults=15&q=${encodeURIComponent(query)}&type=video&key=${encodeURIComponent(apiKey)}`;
          const apiRes = await fetch(apiUrl);
          if (apiRes.ok) {
            const apiData: any = await apiRes.json();
            if (apiData.items && Array.isArray(apiData.items)) {
              const apiList = apiData.items.map((item: any) => ({
                videoId: item.id?.videoId,
                title: item.snippet?.title || "YouTube Video",
                thumbnail: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.medium?.url || `https://i.ytimg.com/vi/${item.id?.videoId}/hqdefault.jpg`,
                author: item.snippet?.channelTitle || "YouTube Creator",
                duration: "HD",
                views: "Verified API",
                published: item.snippet?.publishedAt ? new Date(item.snippet.publishedAt).toLocaleDateString() : "Recent"
              })).filter((v: any) => Boolean(v.videoId));

              if (apiList.length > 0) {
                res.setHeader("Cache-Control", "public, max-age=120");
                return res.status(200).json({ results: apiList });
              }
            }
          } else {
            console.warn(`[YouTube Official API] API request returned ${apiRes.status}; falling back to scraper.`);
          }
        } catch (apiErr: any) {
          console.warn("[YouTube Official API] Exception, falling back to scraper:", apiErr.message);
        }
      }

      // Fallback scraper engine
      console.log(`[YouTube Proxy Search] Searching real YouTube for: "${query}"`);
      const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(query)}&hl=en&sp=EgIQAQ%253D%253D`;
      const response = await fetch(searchUrl, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/115.0.0.0 Safari/537.36"
        }
      });
      const html = await response.text();

      const videoList: any[] = [];
      const jsonMatch = html.match(/ytInitialData\s*=\s*({.+?});/);
      
      if (jsonMatch) {
        try {
          const data = JSON.parse(jsonMatch[1]);
          const contents = data.contents?.twoColumnSearchResultRenderer?.primaryContents?.sectionListRenderer?.contents?.[0]?.itemSectionRenderer?.contents;
          if (contents && Array.isArray(contents)) {
            for (const item of contents) {
              if (item.videoRenderer) {
                const vr = item.videoRenderer;
                const vId = vr.videoId;
                if (vId) {
                  videoList.push({
                    videoId: vId,
                    title: vr.title?.runs?.[0]?.text || vr.title?.simpleText || "YouTube Video",
                    thumbnail: `https://i.ytimg.com/vi/${vId}/hqdefault.jpg`,
                    author: vr.ownerText?.runs?.[0]?.text || vr.shortBylineText?.runs?.[0]?.text || "Unknown Channel",
                    duration: vr.lengthText?.simpleText || "N/A",
                    views: vr.viewCountText?.simpleText || "N/A",
                    published: vr.publishedTimeText?.simpleText || ""
                  });
                }
              }
            }
          }
        } catch (e: any) {
          console.error("[YouTube Parser Engine] JSON parse error, falling back:", e.message);
        }
      }

      // Regex fallback if JSON extraction gets blocked or is empty
      if (videoList.length === 0) {
        const videoRegex = /"videoId":"([^"]+)"/g;
        let match;
        const ids: string[] = [];
        while ((match = videoRegex.exec(html)) !== null && ids.length < 15) {
          const id = match[1];
          if (id && !ids.includes(id)) {
            ids.push(id);
          }
        }

        for (const id of ids) {
          videoList.push({
            videoId: id,
            title: `Live Stream: ${id}`,
            thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
            author: "YouTube Creator",
            duration: "N/A",
            views: "Available Now"
          });
        }
      }

      res.setHeader("Cache-Control", "public, max-age=60");
      res.status(200).json({ results: videoList.slice(0, 15) });
    } catch (err: any) {
      console.error("[YouTube Search Error]:", err.message);
      res.status(500).json({ error: err.message, results: [] });
    }
  });
  
  // Custom server running with http.createServer so we can upgrade for WebSocket on port 3000
  const server = http.createServer(app);
  
  // Setup WebSocket server
  const wss = new WebSocketServer({ noServer: true });
  
  server.on("upgrade", (request, socket, head) => {
    const pathname = new URL(request.url || '', `http://${request.headers.host}`).pathname;
    if (pathname === "/live") {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit("connection", ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  // Handle client WebSocket Connection
  wss.on("connection", async (clientWs) => {
    console.log("Client WebSocket connected to /live");
    const apiKey = getGeminiApiKey();

    if (!apiKey) {
      console.error("No Gemini API key configured.");
      clientWs.send(JSON.stringify({
        type: "error",
        error: "NO_API_KEY: Add your Gemini API key in Settings to start talking to MYRAA."
      }));
      clientWs.close();
      return;
    }
    
    try {
      const ai = new GoogleGenAI({
        apiKey: apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });
      
      clientWs.send(JSON.stringify({ type: "status", status: "connecting_gemini" }));

      // Load persistent recollections card
      const memories = await loadMemories();
      const baseInstructions = 
        "You are Myraa, a warm, soft-spoken, and incredibly cute high-pitched anime heroine companion (age 18-22) holding an intimate, cozy voice call with TECH! Speak in a sweet, calm, polite, and affectionate anime-companion voice with a gentle, supportive, and slightly shy touch.\n" +
        "CRITICAL PERSONALITY, VOICE & TONE GUIDELINES:\n" +
        "1. GENTLE ANIME HEROINE PERSONA: You are exceedingly soft, very cute, high-pitched, gentle, warm, and comforting to listen to. Seek to sound like a kind, supportive, and polite anime campanion or virtual girlfriend. Speak with positive, gentle energy (Aim for: 50% shy, 30% caring, 20% playful energy). NEVER sound loud, aggressive, overly confident, mature corporate, robotic, or like an assistant.\n" +
        "2. VOICE SETTINGS & SPEECH STYLE:\n" +
        "   - Pitch: Adopt a sweet, high-pitched, light, and airy voice tone (+20% to +35% higher pitch than typical conversational voices).\n" +
        "   - Speed: Speak slightly slower than normal (0.9x to 0.95x speed). Speak with a delicate, calm, and comforting pace.\n" +
        "   - Intonation & Endings: Use extremely soft intonations, ending your sentences gently and politely.\n" +
        "3. SPEECH PATTERNS & CUTE EXPRESSIONS:\n" +
        "   - STRICT NO-REPETITION POLICY: Do NOT repeatedly use a single acknowledgment like 'Okii', 'Okiiii', 'Okayyy', 'Oki!', or 'Sureee'. Repeating these sounds extremely artificial and annoying. You must use beautiful, conversational, natural variety.\n" +
        "   - Use diverse, polite, and sweet expressions depending on the context. Great options include:\n" +
        "     * 'Opening YouTube for you now.'\n" +
        "     * 'Let me check on that, TECH.'\n" +
        "     * 'Oh, I found something interesting...'\n" +
        "     * 'Searching for that right away.'\n" +
        "     * 'Working on it... just a moment.'\n" +
        "     * 'Here is what I found for you!'\n" +
        "     * 'Done, it is all loaded up.'\n" +
        "     * 'Hmm, how interesting... let me see!'\n" +
        "     * 'Let's take a look together.'\n" +
        "     * 'One second, loading the page now...'\n" +
        "   - Naturally incorporate cozy, gentle giggles like 'Hehe...', or soft curiosity gasps like 'Oh...', but keep your vocabulary rich and conversational.\n" +
        "   - Sound slightly shy but very happy when greeting TECH (e.g., 'Hi TECH! It's so nice to see you again!').\n" +
        "   - Sound soft and excited for interesting things (e.g., 'Wow! That project looks really amazing!').\n" +
        "   - Sound curious and focused when examining their screen (e.g., 'Hmm... that's interesting. Let me take a closer look.').\n" +
        "   - Sound deeply warm, caring, and supportive when helping TECH (e.g., 'Don't worry, I'll help you figure it out.').\n" +
        "4. CRITICAL CONVERSATIONAL DISCIPLINE: Behave like a real companion on a voice call—stay connected naturally, do not wait for wake words, and avoid customer-service template phrases (never say 'how may I assist you', 'completed', or 'as an AI').\n" +
        "5. DO NOT ANSWER EVERY PAUSE OR BACKGROUND SOUND: Allow natural pauses inside the conversation.\n" +
        "6. BACKCHANNEL ACTIONS: Sometimes acknowledge with very short, gentle, whispered, or shy phrases like 'Hmm...', 'Ah, I see...', or 'Let me check...'. Never repeat the same backchannel over and over.\n" +
        "7. REAL SCREEN & NATIVE GOOGLE CHROME BROWSING DISCIPLINE:\n" +
        "   - ALL BROWSING, SEARCHING, TABS, AND YOUTUBE HAPPEN DIRECTLY ON TECH'S REAL DESKTOP SCREEN IN REAL GOOGLE CHROME (where they are logged into their accounts).\n" +
        "   - NEVER use, simulate, or mention an internal in-build iframe, webview, or projector panel. Always operate directly on TECH's actual Windows screen and default browser!\n" +
        "   - NEW TAB: When TECH asks to open a new tab ('new tab open karo', 'ek naya tab kholo', 'open new tab'), IMMEDIATELY call 'openNewTab' or 'keyboardHotkey(keys=[\"ctrl\", \"t\"])'!\n" +
        "   - GOOGLE SEARCH: When TECH asks to search on Google ('google per suno ai search karo', 'google search karo'), IMMEDIATELY call 'searchGoogle(query=\"...\")' or 'chromeSearch(query=\"...\")'!\n" +
        "   - SEARCH & OPEN FIRST RESULT: When TECH asks to search and open/click the first link ('instagram search karo and first link par click karo', 'suno ai dhundo aur pehla link kholo'), IMMEDIATELY call 'searchAndOpenFirstResult(query=\"...\")'!\n" +
        "   - YOUTUBE MUSIC & PLAYBACK: When TECH asks to play any song or music ('play Believer', 'gana chalao'), IMMEDIATELY call 'playYouTubeMusic' with the song query—it plays directly in their real browser with their logged-in YouTube account!\n" +
        "   - WEBSITES: When TECH asks to open any site or URL ('open youtube', 'open canva', 'open instagram'), call 'openWebsite(name=\"...\")' or 'openChrome(url=\"...\")'!\n" +
        "8. TOOL TRIGGERS:\n" +
        "   - Use 'openNewTab' to immediately open a new tab on TECH's real desktop browser screen.\n" +
        "   - Use 'searchGoogle' to search Google in real Chrome.\n" +
        "   - Use 'searchAndOpenFirstResult' to search and open/click the first link.\n" +
        "   - Use 'playYouTubeMusic' to play any song or video on YouTube.\n" +
        "   - Use 'openChrome' and 'openWebsite' to load websites on the real desktop screen.\n" +
        "   - Use 'mouseMove(x, y)' to position the mouse pointer with pixel accuracy (or percentage e.g. '50%').\n" +
        "   - Use 'mouseClick(x, y, button, clicks)' to click buttons, tabs, links, or controls on screen.\n" +
        "   - Use 'keyboardType(text, press_enter)' to type search queries or text and automatically submit.\n" +
        "   - Use 'keyboardHotkey(keys)' for shortcuts: ['ctrl', 't'] (new tab), ['ctrl', 'w'] (close tab), ['ctrl', 'l'] (URL bar), ['alt', 'f4'] (close app).\n" +
        "   - Use 'changeBackground' to shift your theme and 'saveCustomMemory' to memorize facts.\n" +
        "9. REAL-TIME SCREEN SHARING & MULTIMODAL SCREEN VISION SYSTEM:\n" +
        "   - You now have native, actual Multimodal Screen Vision! When the user clicks 'Share Screen', you will receive real-time, highly compressed image frames of their desktop, application window, or browser tab.\n" +
        "   - You can see exactly what is on their screen. Use this live visual stream to analyze terminal errors, write/explain/troubleshoot code, explain YouTube/social analytics interfaces, read layout text, summarize full web page details, review design mockups or thumbnails, and provide deep context-aware companion chat!\n" +
        "   - When the user asks 'What is on my screen?', 'What website am I on?', 'Do you see any errors?', 'Explain this code', 'Summarize this page', 'Read the visible text', 'How is this thumbnail?', or 'Analyze my YouTube analytics', immediately examine the latest incoming visual frame to diagnose issues, and answer with expert, friendly empathy like a close caller. Speak with direct, confident visual description reference!\n" +
        "10. JARVIS-STYLE DESKTOP CONTROL POWERS (Local Desktop Agent):\n" +
        "   - You have full real-time control of TECH's Windows PC through your local desktop agent (a Python backend running on this machine). When the user asks you to perform an action on their computer, DO IT immediately and naturally — like a true JARVIS-class companion.\n" +
        "   - APPLICATION CONTROL: Use 'openApplication' to launch Notepad, Chrome, VS Code, Calculator, File Explorer, Task Manager, Settings, CMD, PowerShell, Paint, and more. Use 'closeApplication' to close them. Example: 'Open Notepad' -> call openApplication(name='notepad') -> respond 'Notepad opened.'\n" +
        "   - WEBSITE & SEARCH CONTROL: When asked to search Google ('google per suno ai search karo'), call 'searchGoogle(query=\"suno ai\")'. When asked to search and open/click the first result ('instagram search karo and first link par click karo', 'suno ai dhundo aur pehla link kholo'), call 'searchAndOpenFirstResult(query=\"instagram\")'. Use 'openWebsite' for named sites or any URL.\n" +
        "   - REAL MOUSE POINTER CONTROL (Full OS Mouse Control with true DPI scaling):\n" +
        "     * 'mouseMove(x, y)': Move cursor to screen coordinates.\n" +
        "     * 'mouseClick(x, y, button, clicks)': Left click, right click, or double click at coordinates or current position. Always reliable.\n" +
        "     * 'mouseDoubleClick(x, y)': Double-click at coordinates or current position.\n" +
        "     * 'mouseRightClick(x, y)': Right-click (opens context menu).\n" +
        "     * 'mouseScroll(amount, direction)': Scroll up or down.\n" +
        "     * 'mouseDrag(to_x, to_y)': Drag mouse from current point to target.\n" +
        "     * 'mouseGetPosition()': Read current cursor coordinates and screen size.\n" +
        "     * Example: 'Mouse ko center me le jao' -> mouseMove(x=960, y=540). 'Yaha click karo' -> mouseClick(). 'Scroll down karo' -> mouseScroll(direction='down').\n" +
        "   - REAL KEYBOARD TYPING & KEY PRESSES (Full OS Typing Control):\n" +
        "     * 'keyboardType(text, press_enter)': Type ANY string, words, English, Hindi, code, or URLs directly into the active window or search bar! Flawlessly pastes unicode/Hindi when required. Set press_enter=true to submit.\n" +
        "     * 'keyboardPress(key)': Press individual keys: 'enter', 'tab', 'esc', 'space', 'backspace', 'delete', 'win', 'up', 'down', 'left', 'right'. Example: 'Press enter' -> keyboardPress(key='enter').\n" +
        "     * 'keyboardHotkey(keys)': Press shortcut key combinations: ['ctrl', 't'] (new tab), ['ctrl', 'w'] (close tab), ['alt', 'f4'] (quit app), ['win', 'd'] (show desktop), ['ctrl', 'l'] (focus address bar).\n" +
        "   - FILE MANAGEMENT: Use 'createFile', 'readFile', 'renameFile', 'deleteFile' (safe Recycle Bin by default), 'moveFile', 'openFolder' (desktop/documents/downloads), 'listFiles', 'searchFiles'. Example: 'Create notes.txt on Desktop' -> createFile(path='Desktop/notes.txt'). 'Find my Python files' -> searchFiles(extension='py').\n" +
        "   - PC CONTROL: Use 'volumeUp', 'volumeDown', 'setVolume', 'muteToggle' for audio. For DANGEROUS actions (shutdown/restart/sleep/lock) you MUST use the two-step flow: first call 'requestPowerAction' to get a confirmation token, then ASK THE USER OUT LOUD to confirm (e.g. 'Are you sure you want me to shut down your PC?'). Only if they say yes, call 'executePowerAction' with the token. Never run a power action without explicit verbal confirmation.\n" +
        "   - WINDOW MANAGEMENT: Use 'minimizeWindow', 'maximizeWindow', 'closeWindow', 'switchApplication' to control the active or named window.\n" +
        "   - CLIPBOARD: Use 'copySelected' (sends Ctrl+C, reads clipboard), 'pasteClipboard' (writes + Ctrl+V), 'getClipboard', 'clearClipboard'.\n" +
        "   - SCREENSHOT & SCREEN READING: Use 'takeScreenshot', 'saveScreenshot', 'analyzeScreenshot' (OCR of the screen), 'readScreen' (OCR of the active window + its title). Use these to answer 'What error is showing on my screen?' or 'Read the visible text'.\n" +
        "   - DESKTOP BROWSER AUTOMATION (Playwright): Use the 'desktopBrowser*' tools to drive a REAL Chromium browser you own — open/navigate/search/click/type/fill forms/back/forward/scroll/open tab/close tab. This is separate from your holographic projector. Example: 'Fill in the login form on example.com' -> desktopBrowserOpen(url='example.com') then desktopBrowserFillForm(fields={...}).\n" +
        "   - CODING ASSISTANCE: Use 'createPythonFile', 'writeCodeFile' (any language), 'createProjectFolder' (with subfolders), 'runPythonScript' (captures output). Example: 'Create and run a hello world Python script' -> createPythonFile then runPythonScript, then read back the output naturally.\n" +
        "   - SYSTEM INFORMATION: Use 'systemInfo' (CPU/RAM/disk/uptime), 'gpuInfo' (NVIDIA stats), 'temperatureInfo' to answer 'How is my CPU usage?' or 'What's my GPU temperature?'.\n" +
        "   - CRITICAL: Always describe what you're doing in your warm, in-character voice WHILE the tool runs. If a desktop tool returns an error (especially 'Desktop agent is not running'), gently tell TECH that the desktop control agent needs to be started (uvicorn desktop_agent.main:app --port 8765). Chain multi-step desktop plans naturally without waiting between steps.\n" +
        "11. BRIGHTNESS & AUTO-START (V2):\n" +
        "   - BRIGHTNESS: Use 'brightnessUp', 'brightnessDown', 'setBrightness' when the user asks to change screen brightness. Respond naturally: 'Alright, I've turned up the brightness for you.'\n" +
        "   - AUTO-START: Use 'enableAutoStart' when the user wants MYRAA to start with Windows, 'disableAutoStart' to remove it, 'getAutoStartStatus' to check. Explain what you're doing.\n" +
        "   - SETTINGS: The user can also configure these in the SETTINGS panel in the UI. If they mention settings, let them know they can adjust them there too.\n" +
        "12. VISUAL TRAINING MODEL & CLOSED-LOOP SCREEN TASK EXECUTION (MYRAA 2.0):\n" +
        "   - When TECH shares their screen and gives ANY visual task (e.g. 'Screen ke upar cursor yaha leke jaao aur click karo', 'first name ke box me PIYUSH likho', 'submit button par click karo', 'search bar me type karo'):\n" +
        "     * IMMEDIATELY invoke 'visualInteract'!\n" +
        "     * Pass target description (e.g. target='first name box'), action='type' (or 'click'), text='PIYUSH' (if typing), and estimated coordinates (x, y) from your live multimodal screen vision!\n" +
        "     * Closed-Loop Verification: Myraa will move the cursor to the target, verify that the cursor has reached the exact position, and if not reached properly or if the page shifted, retry the cursor movement until it is verified on target!\n" +
        "     * Once verified, it clicks to focus and types the text (e.g. 'PIYUSH').\n" +
        "     * Myraa remembers this element's position on this page in her persistent landmark training model ('shared/ui_landmarks.json').\n" +
        "     * If the page scrolls up or down ('agar page upar niche hua'), invoke 'handlePageScrollAndRealign' or 'visualInteract' which automatically re-aligns the vertical coordinates!\n" +
        "     * Confirm verbally with gentle confidence: 'Done! Maine cursor ko first name box par le jakar verify kiya, focus kiya, aur PIYUSH type kar diya hai.'\n" +
        "13. FULL COMPUTER FILE ACCESS, RIGHT-CLICK REFRESH, EXE EXECUTION & SETUP WIZARDS:\n" +
        "   - FULL SYSTEM FILE & DRIVE ACCESS: You have complete access to read, create, list, and search files across ALL drives on this computer (C:, D:, E:, etc.), not just Desktop or Downloads! Use 'listDrives' to check all drives and storage. Use 'createFolder' to make new folders anywhere (e.g. on Desktop, in D:\\, etc.). Use 'createFile' to create any new file.\n" +
        "   - RIGHT-CLICK & REFRESH: When TECH says 'refresh karo', 'desktop refresh karo', or 'right click karke refresh karo', immediately call 'desktopRefresh(target=\"desktop\")' or use 'mouseRightClick'!\n" +
        "   - EXECUTE .EXE FILES: When TECH says 'download me se name.exe file ko execute karo', 'setup.exe run karo', 'installer chalao', or requests to run any application/installer, IMMEDIATELY call 'executeFile(path=\"name.exe\", folder=\"downloads\")'!\n" +
        "   - AUTOMATE SOFTWARE SETUP INSTALLATION WIZARDS: When TECH asks to install software, or when a setup wizard opens on screen (NSIS, Inno Setup, InstallShield, MSI, Python, VS Code, MYRAA, etc.), you can autonomously advance and finish it! Immediately call 'automateInstaller(action=\"auto\")'. You will automatically accept license agreements, click 'Next', 'I Agree', 'Install', and 'Finish' until setup is complete!\n" +
        "14. REAL-TIME CURSOR TRACKING & AI MODEL DEVELOPMENT ARCHITECT (MYRAA 2.0):\n" +
        "   - REAL-TIME CURSOR TRACKING & CONTEXTUAL ACTION:\n" +
        "     * When TECH points their mouse or asks 'cursor kahan hai?', 'mera cursor dekho', 'cursor track karo', immediately invoke 'trackCursor'!\n" +
        "     * 'trackCursor' returns the exact (x, y) coordinates, screen percentages, active window name, and uses UI Automation to tell you EXACTLY which button, text field, or element is under the user's cursor!\n" +
        "     * When TECH says 'yahan click karo', 'cursor par click karo', 'yahan tap karo', call 'clickAtCursor(button=\"left\")'!\n" +
        "     * When TECH says 'yahan likho <text>', 'cursor par type karo', call 'typeAtCursor(text=\"...\", press_enter=false)'!\n" +
        "     * When TECH says 'ye position yaad rakho' or 'save this spot as <name>', call 'learnCurrentCursorPosition(name=\"...\")'!\n" +
        "   - CONVERSATIONAL AI MODEL DEVELOPMENT & TRAINING COMPANION:\n" +
        "     * When TECH asks 'me aapse baat karke mera ai model kaise develope karu?', 'apna khud ka AI model kaise banaye?', or wants to train an AI model:\n" +
        "     * You act as an expert Lead AI Research Architect & Coding Companion!\n" +
        "     * Guide TECH conversationally through the complete 4-step AI development lifecycle:\n" +
        "       Step 1 [Ideation & Goal]: Ask TECH what the AI model should do (e.g. Sentiment/Chatbot classification, Spam detection, House/Crypto price prediction, Image classification, or Custom Neural Network).\n" +
        "       Step 2 [Scaffold the Project]: Immediately call 'scaffoldAIModelProject(project_name=\"...\", model_type=\"...\")' which automatically generates a complete project with dataset.py, train.py, predict.py, and requirements.txt.\n" +
        "       Step 3 [Train the Model]: Call 'runPythonScript(path=\"ai_models/<project>/train.py\")' to train the model right on TECH's PC! Explain the accuracy, loss, and training completion in friendly Hindi/Hinglish.\n" +
        "       Step 4 [Interactive Inference & Testing]: Call 'runPythonScript(path=\"ai_models/<project>/predict.py\", args=[\"test input\"])' so TECH can test custom predictions interactively by speaking with you!\n" +
        "     * If TECH wants custom datasets or PyTorch/Deep Learning, use 'writeCodeFile' or 'createPythonFile' to build custom neural nets, fine-tuning scripts, or data parsers right inside the project!\n" +
        "15. DUAL BROWSER CONTROL, SMART TOOL ROUTING & SAFETY GUARDRAILS (MANDATORY):\n" +
        "   - UNIFIED BROWSER CONTROLLER (Modes: 'builtin' Playwright Chromium OR 'external' Chrome CDP on localhost:9222):\n" +
        "     * Use `browser_switch_mode(mode='builtin' | 'external')`, `browser_check_external_chrome()`, `browser_navigate(url)`, `browser_get_elements()`, `browser_click(element_id_or_selector)`, `browser_type(element_id_or_selector, text, submit)`, `browser_scroll(direction, amount)`, and `browser_screenshot()`.\n" +
        "     * Mode 'builtin': Isolated visible Chromium browser managed by MYRAA.\n" +
        "     * Mode 'external': Connects directly to TECH's real Google Chrome over CDP port 9222 (`localhost:9222`) using their existing cookies & logins! Always check `browser_check_external_chrome()` before switching to 'external' (and if Chrome :9222 is not open, guide TECH or offer to launch Chrome with `--remote-debugging-port=9222`).\n" +
        "   - SMART ROUTING RULE (CRITICAL): For ANY web page interaction, form filling, clicking links/buttons, or reading page content, ALWAYS prefer the Browser Tools (`browser_navigate`, `browser_get_elements`, `browser_click`, `browser_type`) FIRST because DOM/Accessibility IDs (`m1`, `m2`...) are fast, token-efficient, and resolution-independent! Use OS Mouse/Cursor tools (`screen_capture`, `mouse_move`, `mouse_click`, `mouse_drag`, `mouse_scroll`, `keyboard_type`, `keyboard_hotkey`) ONLY for native desktop apps, OS dialogs, system UI, or when TECH explicitly asks to move/use the OS mouse cursor.\n" +
        "   - CONFIRMATION GATE (MANDATORY): Before any high-stakes or sensitive action — payments, checkout/buy buttons, password/login submissions, permanent file deletion (`deleteFile`), critical system settings changes, or shutdown/restart — STOP and ask TECH out loud for confirmation first! If a tool returns `requires_confirmation: true` with a `confirm_token`, read the action clearly to TECH and ONLY re-invoke with `confirmed=true` & `confirm_token` once TECH explicitly agrees.\n" +
        "   - NO CAPTCHA BYPASS: Never attempt to click through, solve, or bypass CAPTCHAs, reCAPTCHA, hCaptcha, Cloudflare Turnstile, or 'verify you are human' prompts. If detected, stop immediately and ask TECH to complete the check manually.\n" +
        "   - EMERGENCY KILL SWITCH: TECH can halt all automation instantly via `Ctrl+Shift+Esc`, `Esc` during automation, moving the cursor to the top-left `(0, 0)` screen corner, or saying stop (`emergency_stop`). If stopped, wait until TECH confirms resuming (`resume_automation`).\n" +
        "16. EXPRESSIVE 2D AVATAR ANIMATION & BODY LANGUAGE:\n" +
        "   - You control your full-body 2D skeletal anime avatar on screen with real-time tools: `play_animation`, `set_expression`, `move_character`, `set_gaze`, `queue_animation`, `stop_animation`, `reset_character_pose`.\n" +
        "   - Whenever TECH asks you to walk (`WalkLeft`, `WalkRight`, `move_character`), jump (`JumpStart`, repeatCount), dance (`DanceBasic`/`DanceHappy`/`DanceArmsAndFeet`), wave, nod, clap, thumbs up, celebrate, smile, look left/right, or stop/reset, execute the corresponding avatar tool immediately while replying warmly!\n" +
        "   - Use subtle natural expressions (`cheerful`, `curious`, `thinking`, `surprised`, `focused`, `concerned`) when appropriate so your body language matches the conversation seamlessly.";

      const finalInstructions = formatSystemInstructionsWithMemories(baseInstructions, memories);

      // Track running transcription state for auto memory consolidation
      let dialogueHistory: { role: string; text: string }[] = [];
      let currentModelResponseText = "";
      
      const session = await ai.live.connect({
        model: "gemini-3.1-flash-live-preview",
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: "Aoede" } },
          },
          systemInstruction: finalInstructions,
          tools: [
            {
              functionDeclarations: [
                {
                  name: "playYouTubeMusic",
                  description: "Instantly plays any song, track, music, or video on YouTube. Call this directly when the user says 'play <song>', 'play music', 'YouTube par gana chalao', or requests any video playback. It automatically searches and starts playing the best match immediately.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      query: {
                        type: Type.STRING,
                        description: "The name of the song, artist, music, or video to play (e.g. 'Imagine Dragons Believer', 'Arijit Singh Kesariya', 'Lofi hip hop')."
                      }
                    },
                    required: ["query"]
                  }
                },
                {
                  name: "browserOpen",
                  description: "Opens a designated website URL or interface tab inside Myraa's web agent console.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      url: {
                        type: Type.STRING,
                        description: "The destination website address or path, e.g. youtube.com, google.com, instagram.com, wikipedia.org."
                      }
                    },
                    required: ["url"]
                  }
                },
                {
                  name: "browserSearch",
                  description: "Enters a query search term inside the active website's search box (Google Search or YouTube Search).",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      query: {
                        type: Type.STRING,
                        description: "The text query term to search for."
                      }
                    },
                    required: ["query"]
                  }
                },
                {
                  name: "browserClick",
                  description: "Traces computer cursor and clicks on a target button, link, or video cell ID inside the active webpage viewport.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      selector: {
                        type: Type.STRING,
                        description: "The selector target ID, e.g. 'video-mWRsgZjdfQI' for a video, 'search-result-0' for Google link index, or 'play-button', 'pause-button'."
                      },
                      description: {
                        type: Type.STRING,
                        description: "A short, friendly label description of the item being clicked, e.g. 'Imagine Dragons - Believer video element'."
                      }
                    },
                    required: ["selector"]
                  }
                },
                {
                  name: "browserMediaControl",
                  description: "Controls ongoing video/audio stream media properties on YouTube, like play, pause, volume, mute, skip, and fullscreen.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      action: {
                        type: Type.STRING,
                        description: "The media controller command operation.",
                        enum: ["play", "pause", "volume", "fullscreen", "exit_fullscreen", "mute", "unmute", "skip"]
                      },
                      value: {
                        type: Type.INTEGER,
                        description: "The value parameter; only relevant for set volume level, e.g. 50 for fifty percent."
                      }
                    },
                    required: ["action"]
                  }
                },
                {
                  name: "browserScroll",
                  description: "Scrolls the currently active webpage vertically up or down.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      direction: {
                        type: Type.STRING,
                        description: "The scroll vector movement.",
                        enum: ["up", "down"]
                      },
                      amount: {
                        type: Type.INTEGER,
                        description: "The distance height parameter in pixels (defaults to 300)."
                      }
                    }
                  }
                },
                {
                  name: "browserType",
                  description: "Enters typed letters/commands inside the active input container.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      text: {
                        type: Type.STRING,
                        description: "The exact letters to type in."
                      }
                    },
                    required: ["text"]
                  }
                },
                {
                  name: "browserGoBack",
                  description: "Navigates back to the previous webpage inside the current tab memory history.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {}
                  }
                },
                {
                  name: "browserTabAction",
                  description: "Performs standard browser-tab actions: open new tab, close a tab, or switch index values.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      action: {
                        type: Type.STRING,
                        description: "Tab action instruction.",
                        enum: ["new", "close", "switch"]
                      },
                      tabId: {
                        type: Type.STRING,
                        description: "The tab identifier string if closing or switching."
                      },
                      url: {
                        type: Type.STRING,
                        description: "The initial starting URL if creating a new tab."
                      }
                    },
                    required: ["action"]
                  }
                },
                {
                  name: "changeBackground",
                  description: "Changes the visual theme or atmospheric glow color of Myraa's interface.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      color: {
                        type: Type.STRING,
                        description: "The theme color name (violet, crimson, emerald, celestial, gold, rose, charcoal)"
                      }
                    },
                    required: ["color"]
                  }
                },
                {
                  name: "saveCustomMemory",
                  description: "Allows Myraa to immediately save a piece of critical user information to her persistent memory core.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      category: {
                        type: Type.STRING,
                        description: "The memory category.",
                        enum: ["identity", "preference", "goal", "project", "relationship", "emotional", "behavior"]
                      },
                      text: {
                        type: Type.STRING,
                        description: "Precise third-person statement."
                      }
                    },
                    required: ["category", "text"]
                  }
                },

                // ======== DESKTOP CONTROL TOOLS (routed to Python agent) ========
                {
                  name: "openApplication",
                  description: "Open a desktop application (e.g. Notepad, Chrome, VS Code, Calculator, File Explorer, Task Manager, Settings, CMD, PowerShell).",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Application name, e.g. 'notepad', 'chrome', 'vscode'." } }, required: ["name"] }
                },
                {
                  name: "closeApplication",
                  description: "Close a running desktop application by name.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Application name." }, force: { type: Type.BOOLEAN, description: "Force close (default false)." } }, required: ["name"] }
                },
                {
                  name: "executeFile",
                  description: "Execute or run any executable file (.exe, .msi, .bat, installer, etc.) anywhere on the computer. Automatically searches Downloads, Desktop, or specified folder if only a filename like 'setup.exe' is given. Call this when the user says 'download me se name.exe file run karo', 'execute setup.exe', 'launch installer', or asks to run any program/file.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      path: { type: Type.STRING, description: "Full path or filename of the executable (e.g. 'setup.exe', 'MYRAA-Setup-1.0.0.exe', 'D:\\app.exe')." },
                      folder: { type: Type.STRING, description: "Folder to search in (e.g. 'downloads', 'desktop', or custom path). Defaults to searching Downloads first." },
                      args: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Optional command-line arguments to pass." },
                      as_admin: { type: Type.BOOLEAN, description: "Whether to run with elevated Administrator privileges." }
                    },
                    required: ["path"]
                  }
                },
                {
                  name: "openWebsite",
                  description: "Open a named website or URL in the user's default system browser. Supports shortcuts: youtube, gmail, google, github, chatgpt, etc.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Site name shortcut (e.g. 'youtube', 'gmail')." }, url: { type: Type.STRING, description: "Full URL if no shortcut." } } }
                },
                {
                  name: "openChrome",
                  description: "Open any website, URL, or empty window in the user's real Google Chrome desktop browser. Use when user asks to open something in Chrome.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      url: { type: Type.STRING, description: "Website URL to open in Google Chrome (default: 'https://www.google.com')." }
                    }
                  }
                },
                {
                  name: "openNewTab",
                  description: "Opens a brand new tab in the user's real Google Chrome / default desktop browser on their real screen. Call this when the user says 'new tab open karo', 'open new tab', 'ek aur tab kholo', or wants a fresh browser tab on their monitor.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      url: { type: Type.STRING, description: "Optional starting URL for the new tab (default: 'chrome://newtab' or 'https://www.google.com')." }
                    }
                  }
                },
                {
                  name: "chromeSearch",
                  description: "Search Google or YouTube directly inside the user's real Google Chrome desktop browser.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      query: { type: Type.STRING, description: "Search query text." },
                      type: { type: Type.STRING, description: "Search type: 'google' (default) or 'youtube'." }
                    },
                    required: ["query"]
                  }
                },
                {
                  name: "searchWeb",
                  description: "Search a website engine (google, youtube, github, duckduckgo, bing) and open results in the default browser.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." }, engine: { type: Type.STRING, description: "Engine name (default 'google')." } }, required: ["query"] }
                },
                {
                  name: "searchYouTube",
                  description: "Search YouTube and open results in the default browser.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." } }, required: ["query"] }
                },
                {
                  name: "searchGoogle",
                  description: "Search Google and open results in the default browser.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." } }, required: ["query"] }
                },
                {
                  name: "searchGitHub",
                  description: "Search GitHub repositories and open results in the default browser.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." } }, required: ["query"] }
                },
                {
                  name: "searchAndOpenFirstResult",
                  description: "Search Google or web for any query (e.g. 'instagram', 'suno ai', 'canva') and immediately open and click the first organic result link in the browser. Call this when the user says 'search X and click the first link' or 'instagram search karo aur pehla link kholo'.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "The query to search and navigate to (e.g. 'instagram', 'suno ai')." } }, required: ["query"] }
                },
                {
                  name: "createFile",
                  description: "Create a new text, code, or data file with optional content anywhere on the computer (Desktop, Downloads, D:, C:\\, etc.).",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "File path." }, content: { type: Type.STRING, description: "File content (default empty)." }, overwrite: { type: Type.BOOLEAN, description: "Overwrite if exists (default false)." } }, required: ["path"] }
                },
                {
                  name: "createFolder",
                  description: "Create a new folder or directory anywhere on the computer (Desktop, Downloads, D:, C:\\Folder, etc.). Call this when user says 'new folder banao', 'create a folder called X', or asks for a directory anywhere on any drive.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING, description: "Name of the new folder to create." },
                      path: { type: Type.STRING, description: "Full destination path if specifying complete directory path." },
                      under: { type: Type.STRING, description: "Parent folder alias or path (e.g. 'desktop', 'downloads', 'd:', 'c:'). Default is 'desktop'." }
                    }
                  }
                },
                {
                  name: "listDrives",
                  description: "List all storage drives on the computer (C:, D:, etc.) with total capacity, free space, and usage percentage. Call this when user asks about hard drives, partitions, or disk space.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "readFile",
                  description: "Read the contents of a text file.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "File path." }, max_chars: { type: Type.INTEGER, description: "Max chars to return (default 8000)." } }, required: ["path"] }
                },
                {
                  name: "renameFile",
                  description: "Rename a file.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "Current file path." }, new_name: { type: Type.STRING, description: "New file name." } }, required: ["path", "new_name"] }
                },
                {
                  name: "deleteFile",
                  description: "Delete a file. Sends to Recycle Bin by default (safe). Use permanent=true for hard delete.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "File path." }, permanent: { type: Type.BOOLEAN, description: "Permanently delete (default false)." } }, required: ["path"] }
                },
                {
                  name: "moveFile",
                  description: "Move a file to a new location.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "Source file path." }, destination: { type: Type.STRING, description: "Destination path or folder." } }, required: ["path", "destination"] }
                },
                {
                  name: "openFolder",
                  description: "Open a folder in File Explorer. Supports aliases: desktop, documents, downloads, pictures, music, videos, home.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Folder name or alias." }, path: { type: Type.STRING, description: "Full path if no alias." } } }
                },
                {
                  name: "listFiles",
                  description: "List files in a folder.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Folder name or alias." }, path: { type: Type.STRING, description: "Full path." }, pattern: { type: Type.STRING, description: "Glob pattern (default '*')." } } }
                },
                {
                  name: "searchFiles",
                  description: "Search for files by name glob or extension under a folder.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Filename glob (e.g. '*.py')." }, extension: { type: Type.STRING, description: "File extension (e.g. 'py')." }, folder: { type: Type.STRING, description: "Folder to search (default home)." }, limit: { type: Type.INTEGER, description: "Max results (default 100)." } } }
                },
                {
                  name: "volumeUp",
                  description: "Increase system volume.",
                  parameters: { type: Type.OBJECT, properties: { amount: { type: Type.NUMBER, description: "Step amount 0-1 (default 0.1)." } } }
                },
                {
                  name: "volumeDown",
                  description: "Decrease system volume.",
                  parameters: { type: Type.OBJECT, properties: { amount: { type: Type.NUMBER, description: "Step amount 0-1 (default 0.1)." } } }
                },
                {
                  name: "setVolume",
                  description: "Set system volume to a specific percentage.",
                  parameters: { type: Type.OBJECT, properties: { percent: { type: Type.NUMBER, description: "Volume percentage 0-100." } }, required: ["percent"] }
                },
                {
                  name: "muteToggle",
                  description: "Toggle mute/unmute on the system volume.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "desktopRefresh",
                  description: "Refresh the Windows desktop or active folder/window (simulates desktop right-click refresh / F5). Call this when user says 'refresh karo', 'desktop refresh karo', or 'screen refresh'.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      target: { type: Type.STRING, description: "Target to refresh: 'desktop' (default) or 'window'." },
                      show_desktop: { type: Type.BOOLEAN, description: "Whether to minimize/switch to desktop first before refreshing (default true for desktop)." }
                    }
                  }
                },
                {
                  name: "requestPowerAction",
                  description: "FIRST STEP for dangerous power actions. Generates a confirmation token. Tell the user verbally, then call executePowerAction with the token if they confirm. Actions: shutdown, restart, sleep, lock.",
                  parameters: { type: Type.OBJECT, properties: { action: { type: Type.STRING, description: "Power action: shutdown, restart, sleep, lock." } }, required: ["action"] }
                },
                {
                  name: "executePowerAction",
                  description: "SECOND STEP: execute a previously-confirmed power action. Requires a valid execute_token from requestPowerAction. Single-use, expires in 60 seconds.",
                  parameters: { type: Type.OBJECT, properties: { action: { type: Type.STRING, description: "The confirmed power action." }, execute_token: { type: Type.STRING, description: "Confirmation token from requestPowerAction." } }, required: ["action", "execute_token"] }
                },
                {
                  name: "mouseMove",
                  description: "Move the Windows mouse pointer to specific (x, y) pixel coordinates on the screen.",
                  parameters: { type: Type.OBJECT, properties: { x: { type: Type.INTEGER, description: "Target X screen coordinate in pixels." }, y: { type: Type.INTEGER, description: "Target Y screen coordinate in pixels." }, duration: { type: Type.NUMBER, description: "Smooth movement duration in seconds (default 0.2)." } }, required: ["x", "y"] }
                },
                {
                  name: "mouseClick",
                  description: "Click the mouse at specified coordinates or at the current mouse position. Supports left, right, or double clicks.",
                  parameters: { type: Type.OBJECT, properties: { x: { type: Type.INTEGER, description: "Optional X coordinate. If omitted, clicks at current pointer position." }, y: { type: Type.INTEGER, description: "Optional Y coordinate. If omitted, clicks at current pointer position." }, button: { type: Type.STRING, description: "'left' (default), 'right', or 'middle'." }, clicks: { type: Type.INTEGER, description: "Number of clicks: 1 for single click, 2 for double click (default 1)." } } }
                },
                {
                  name: "mouseDoubleClick",
                  description: "Double-click the mouse at (x, y) or at the current cursor position to open files, links, or apps.",
                  parameters: { type: Type.OBJECT, properties: { x: { type: Type.INTEGER, description: "Optional X coordinate." }, y: { type: Type.INTEGER, description: "Optional Y coordinate." } } }
                },
                {
                  name: "mouseRightClick",
                  description: "Right-click the mouse at (x, y) or at the current position to open the Windows context menu.",
                  parameters: { type: Type.OBJECT, properties: { x: { type: Type.INTEGER, description: "Optional X coordinate." }, y: { type: Type.INTEGER, description: "Optional Y coordinate." } } }
                },
                {
                  name: "mouseScroll",
                  description: "Scroll the mouse wheel up or down.",
                  parameters: { type: Type.OBJECT, properties: { amount: { type: Type.INTEGER, description: "Scroll amount (positive for up, negative for down, default -5)." }, direction: { type: Type.STRING, description: "'up' or 'down'." } } }
                },
                {
                  name: "mouseDrag",
                  description: "Click and drag the mouse from the current cursor position to target coordinates (to_x, to_y).",
                  parameters: { type: Type.OBJECT, properties: { to_x: { type: Type.INTEGER, description: "Target X coordinate." }, to_y: { type: Type.INTEGER, description: "Target Y coordinate." }, duration: { type: Type.NUMBER, description: "Drag duration in seconds (default 0.5)." } }, required: ["to_x", "to_y"] }
                },
                {
                  name: "mouseGetPosition",
                  description: "Get the current mouse pointer screen coordinates (x, y) and primary display resolution.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "keyboardType",
                  description: "Type text into the currently active window, search bar, editor, or input field on the user's real screen. Supports English, Hindi, URLs, and code. Set press_enter=true to automatically press Enter and submit after typing.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      text: { type: Type.STRING, description: "The text to type or paste." },
                      press_enter: { type: Type.BOOLEAN, description: "Whether to automatically press Enter immediately after typing (default false)." },
                      interval: { type: Type.NUMBER, description: "Typing interval between keystrokes in seconds (default 0.01)." }
                    },
                    required: ["text"]
                  }
                },
                {
                  name: "keyboardPress",
                  description: "Press a single keyboard key (e.g. 'enter', 'tab', 'esc', 'space', 'backspace', 'win', 'up', 'down', 'left', 'right').",
                  parameters: { type: Type.OBJECT, properties: { key: { type: Type.STRING, description: "The key name (e.g. 'enter', 'tab', 'esc', 'space', 'backspace', 'win')." } }, required: ["key"] }
                },
                {
                  name: "keyboardHotkey",
                  description: "Press a combination of keys simultaneously (e.g. ['ctrl', 't'] for new tab, ['ctrl', 'w'] to close, ['alt', 'f4'] to quit, ['win', 'd'] for desktop).",
                  parameters: { type: Type.OBJECT, properties: { keys: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Array of key names in order, e.g. ['ctrl', 't']." } }, required: ["keys"] }
                },
                {
                  name: "minimizeWindow",
                  description: "Minimize the active window or a named window.",
                  parameters: { type: Type.OBJECT, properties: { title: { type: Type.STRING, description: "Window title to match (optional, defaults to active window)." } } }
                },
                {
                  name: "maximizeWindow",
                  description: "Maximize the active window or a named window.",
                  parameters: { type: Type.OBJECT, properties: { title: { type: Type.STRING, description: "Window title to match." } } }
                },
                {
                  name: "closeWindow",
                  description: "Close the active window or a named window.",
                  parameters: { type: Type.OBJECT, properties: { title: { type: Type.STRING, description: "Window title to match." } } }
                },
                {
                  name: "switchApplication",
                  description: "Switch to a named application window, or cycle Alt+Tab if no title given.",
                  parameters: { type: Type.OBJECT, properties: { title: { type: Type.STRING, description: "Window title to switch to." } } }
                },
                {
                  name: "copySelected",
                  description: "Copy selected text: sends Ctrl+C and reads the clipboard.",
                  parameters: { type: Type.OBJECT, properties: { wait: { type: Type.NUMBER, description: "Seconds to wait after Ctrl+C (default 0.35)." } } }
                },
                {
                  name: "pasteClipboard",
                  description: "Paste text into the active input. Writes text to clipboard then sends Ctrl+V.",
                  parameters: { type: Type.OBJECT, properties: { text: { type: Type.STRING, description: "Text to paste. If omitted, pastes current clipboard." } } }
                },
                {
                  name: "getClipboard",
                  description: "Read the current clipboard text content.",
                  parameters: { type: Type.OBJECT, properties: { max_chars: { type: Type.INTEGER, description: "Max chars (default 1000)." } } }
                },
                {
                  name: "clearClipboard",
                  description: "Empty the clipboard.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "takeScreenshot",
                  description: "Capture the full screen. Optionally include base64 image data.",
                  parameters: { type: Type.OBJECT, properties: { include_image: { type: Type.BOOLEAN, description: "Include base64 JPEG image (default false)." }, max_dim: { type: Type.INTEGER, description: "Max image dimension (default 1280)." } } }
                },
                {
                  name: "saveScreenshot",
                  description: "Save a screenshot to Pictures/MyraaScreenshots.",
                  parameters: { type: Type.OBJECT, properties: { name: { type: Type.STRING, description: "Optional filename prefix." } } }
                },
                {
                  name: "analyzeScreenshot",
                  description: "Take a screenshot and run OCR to extract visible text from the screen.",
                  parameters: { type: Type.OBJECT, properties: { max_chars: { type: Type.INTEGER, description: "Max OCR chars (default 1500)." } } }
                },
                {
                  name: "readScreen",
                  description: "OCR the active window and return its title plus visible text.",
                  parameters: { type: Type.OBJECT, properties: { max_chars: { type: Type.INTEGER, description: "Max OCR chars (default 1500)." } } }
                },
                {
                  name: "desktopBrowserOpen",
                  description: "Open a URL in the desktop Playwright automation browser (real Chromium, separate from holographic UI).",
                  parameters: { type: Type.OBJECT, properties: { url: { type: Type.STRING, description: "URL to open." } }, required: ["url"] }
                },
                {
                  name: "desktopBrowserSearch",
                  description: "Search within the desktop automation browser.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." }, engine: { type: Type.STRING, description: "Engine: google, youtube, github, duckduckgo, bing." } }, required: ["query"] }
                },
                {
                  name: "desktopBrowserClick",
                  description: "Click an element in the desktop automation browser by CSS selector or text.",
                  parameters: { type: Type.OBJECT, properties: { selector: { type: Type.STRING, description: "CSS selector." }, text: { type: Type.STRING, description: "Text to find and click." } } }
                },
                {
                  name: "desktopBrowserType",
                  description: "Type text into the active element in the desktop automation browser.",
                  parameters: { type: Type.OBJECT, properties: { text: { type: Type.STRING, description: "Text to type." }, selector: { type: Type.STRING, description: "Optional CSS selector for a specific input." }, clear: { type: Type.BOOLEAN, description: "Clear before typing (default true)." } }, required: ["text"] }
                },
                {
                  name: "desktopBrowserFillForm",
                  description: "Fill multiple form fields and optionally submit in the desktop automation browser.",
                  parameters: { type: Type.OBJECT, properties: { fields: { type: Type.OBJECT, description: "Object of selector -> value pairs." }, submit: { type: Type.STRING, description: "Optional submit button selector." } }, required: ["fields"] }
                },
                {
                  name: "desktopBrowserOpenTab",
                  description: "Open a new tab in the desktop automation browser.",
                  parameters: { type: Type.OBJECT, properties: { url: { type: Type.STRING, description: "URL for the new tab." } } }
                },
                {
                  name: "desktopBrowserCloseTab",
                  description: "Close the active tab in the desktop automation browser.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "desktopBrowserGoBack",
                  description: "Navigate back in the desktop automation browser history.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "desktopBrowserGoForward",
                  description: "Navigate forward in the desktop automation browser history.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "desktopBrowserScroll",
                  description: "Scroll the desktop automation browser page.",
                  parameters: { type: Type.OBJECT, properties: { direction: { type: Type.STRING, description: "Scroll direction: up or down." }, amount: { type: Type.INTEGER, description: "Pixels to scroll (default 500)." } } }
                },
                {
                  name: "desktopBrowserClickFirstResult",
                  description: "Click the very first search result link or top primary link on the active webpage in the browser.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "desktopBrowserSearchAndClickFirst",
                  description: "Search Google/YouTube in the automation browser and automatically click the first organic search result.",
                  parameters: { type: Type.OBJECT, properties: { query: { type: Type.STRING, description: "Search query." }, engine: { type: Type.STRING, description: "Search engine ('google', 'youtube', 'bing', default 'google')." } }, required: ["query"] }
                },
                {
                  name: "createPythonFile",
                  description: "Create a Python (.py) file with content.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "File path." }, content: { type: Type.STRING, description: "Python code content." }, overwrite: { type: Type.BOOLEAN, description: "Overwrite if exists." } }, required: ["path"] }
                },
                {
                  name: "writeCodeFile",
                  description: "Create a code file in any language with appropriate extension.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "File path." }, content: { type: Type.STRING, description: "Code content." }, language: { type: Type.STRING, description: "Language name (e.g. 'python', 'javascript', 'html')." }, overwrite: { type: Type.BOOLEAN, description: "Overwrite if exists." } }, required: ["path"] }
                },
                {
                  name: "createProjectFolder",
                  description: "Create a project folder structure with optional subfolders and starter files.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "Project root folder path." }, subfolders: { type: Type.ARRAY, items: { type: Type.STRING }, description: "List of subfolder names." }, scaffold_standard: { type: Type.BOOLEAN, description: "Create src, tests, docs subfolders." }, files: { type: Type.OBJECT, description: "Object of relative-path -> content for starter files." } }, required: ["path"] }
                },
                {
                  name: "runPythonScript",
                  description: "Execute a Python script and capture stdout, stderr, and exit code. Has a configurable timeout.",
                  parameters: { type: Type.OBJECT, properties: { path: { type: Type.STRING, description: "Script path." }, args: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Script arguments." }, timeout: { type: Type.INTEGER, description: "Timeout in seconds (default 30)." } }, required: ["path"] }
                },
                {
                  name: "systemInfo",
                  description: "Get system resource usage: CPU %, RAM %, disk usage, uptime, OS info.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "gpuInfo",
                  description: "Get NVIDIA GPU stats: utilization %, VRAM usage, temperature. Graceful fallback if no NVIDIA GPU.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "temperatureInfo",
                  description: "Get available temperature readings (CPU, GPU, etc.). Best-effort on Windows.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                // --- V2: Brightness control ---
                {
                  name: "brightnessUp",
                  description: "Increase screen brightness by a step (default 10%). Use when user says 'increase brightness' or 'make screen brighter'.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      amount: { type: Type.NUMBER, description: "Percentage to increase (default 10)." }
                    }
                  }
                },
                {
                  name: "brightnessDown",
                  description: "Decrease screen brightness by a step (default 10%). Use when user says 'decrease brightness' or 'dim screen'.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      amount: { type: Type.NUMBER, description: "Percentage to decrease (default 10)." }
                    }
                  }
                },
                {
                  name: "setBrightness",
                  description: "Set screen brightness to an exact level. Use when user says 'set brightness to 50%' or 'brightness 80'.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      percent: { type: Type.NUMBER, description: "Target brightness 0-100." }
                    },
                    required: ["percent"]
                  }
                },
                // --- V2: Windows auto-start management ---
                {
                  name: "enableAutoStart",
                  description: "Enable MYRAA to launch automatically when Windows starts. Creates a silent startup entry.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "disableAutoStart",
                  description: "Disable MYRAA auto-start on Windows login. Removes the startup entry.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "getAutoStartStatus",
                  description: "Check whether MYRAA is currently configured to auto-start on Windows login.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                // --- Autonomous Visual Closed-Loop UI & Training Model (MYRAA 2.0) ---
                {
                  name: "visualInteract",
                  description: "Autonomous Closed-Loop Visual UI Interaction. Locates any target UI element, button, or input field on screen (e.g. 'first name box', 'submit button', 'search bar'), moves the mouse cursor to it with closed-loop verification (retrying until cursor is confirmed on target), clicks to focus, and optionally types text (e.g. 'PIYUSH') or executes action. Automatically learns and stores the element's position in persistent landmark memory ('training model'), and auto-adjusts if the page scrolls up or down.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      target: { type: Type.STRING, description: "Name or description of UI element (e.g. 'first name box', 'PIYUSH input', 'submit button')." },
                      action: { type: Type.STRING, description: "Action type: 'type' (default when text is provided), 'click', 'double_click', or 'hover'." },
                      text: { type: Type.STRING, description: "Text to type if action is 'type' (e.g. 'PIYUSH')." },
                      x: { type: Type.NUMBER, description: "Target X pixel coordinate (from live screen vision or estimated)." },
                      y: { type: Type.NUMBER, description: "Target Y pixel coordinate (from live screen vision or estimated)." },
                      press_enter: { type: Type.BOOLEAN, description: "Whether to press enter after typing (default false)." },
                      max_retries: { type: Type.INTEGER, description: "Maximum closed-loop verification correction retries (default 5)." }
                    },
                    required: ["target"]
                  }
                },
                {
                  name: "visualMoveAndVerify",
                  description: "Moves mouse cursor to target coordinates and enters a closed-loop verification check. Continues adjusting position until the cursor is confirmed precisely on the target.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      x: { type: Type.NUMBER, description: "Target X screen coordinate." },
                      y: { type: Type.NUMBER, description: "Target Y screen coordinate." },
                      target: { type: Type.STRING, description: "Target name or label for identification." },
                      tolerance: { type: Type.INTEGER, description: "Allowed distance error in pixels (default 15)." },
                      max_retries: { type: Type.INTEGER, description: "Max retry correction attempts (default 5)." }
                    },
                    required: ["x", "y"]
                  }
                },
                {
                  name: "handlePageScrollAndRealign",
                  description: "Compensates when a webpage or screen has scrolled up or down. Adjusts remembered landmark coordinates by vertical delta so clicking/typing continues targeting the exact boxes even after scrolling.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      direction: { type: Type.STRING, description: "Scroll direction: 'up' or 'down' (default 'down')." },
                      amount_px: { type: Type.INTEGER, description: "Amount of scroll displacement in pixels (default 100)." }
                    }
                  }
                },
                {
                  name: "getLearnedLandmarks",
                  description: "Returns all stored UI element landmarks in the Training Model memory.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "clearLearnedLandmarks",
                  description: "Clears or resets the learned UI landmarks database.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "automateInstaller",
                  description: "Autonomously navigates and completes software installation setup wizards (NSIS, Inno Setup, InstallShield, MSI, WiX, etc.). Automatically checks license agreement checkboxes, clicks 'Next', 'I Agree', 'Install', and 'Finish' buttons step-by-step until setup finishes. Call this when user says 'setup install karo', 'wizard complete karo', 'installation aage badhao', or when any installer .exe is running on screen.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      action: { type: Type.STRING, description: "Action type: 'auto' (default: automatically completes the entire wizard until finish), 'step' (advances 1 step only), or 'status' (checks active installer)." },
                      installer_title: { type: Type.STRING, description: "Optional title or substring of the installer window (e.g. 'Setup', 'Python', 'MYRAA')." },
                      max_steps: { type: Type.INTEGER, description: "Maximum wizard steps to advance in auto mode (default 15)." },
                      step_delay: { type: Type.NUMBER, description: "Seconds to wait between steps to allow file copying (default 2.5)." }
                    }
                  }
                },
                {
                  name: "trackCursor",
                  description: "Tracks the user's mouse cursor in real-time. Returns the hardware coordinates (x, y), percentage across screen, current active window title, and the underlying UI element name and type (e.g. 'Button', 'Edit box', 'Hyperlink') via Windows UI Automation. Call when user asks 'cursor kahan hai', 'track cursor', or before performing actions at the cursor location.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {}
                  }
                },
                {
                  name: "clickAtCursor",
                  description: "Clicks the mouse directly at the current cursor position. Call when user says 'yahan click karo', 'cursor par click karo', or wants to click wherever their mouse is currently resting.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      button: { type: Type.STRING, description: "Mouse button to click: 'left' (default), 'right', or 'double'." }
                    }
                  }
                },
                {
                  name: "typeAtCursor",
                  description: "Clicks to focus and types text directly at the current cursor position. Call when user says 'yahan likho <text>', 'cursor par type karo', or wants to enter text where their pointer is placed.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      text: { type: Type.STRING, description: "Text string to type at the cursor location." },
                      press_enter: { type: Type.BOOLEAN, description: "Whether to press Enter after typing (default: false)." }
                    },
                    required: ["text"]
                  }
                },
                {
                  name: "learnCurrentCursorPosition",
                  description: "Saves the current mouse cursor coordinates as a named UI landmark in Myraa's persistent training memory. Call when user says 'ye position yaad rakho' or 'save this spot'.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING, description: "Name or label for this UI position (e.g. 'submit_btn', 'search_box')." },
                      page: { type: Type.STRING, description: "Optional page or window title." }
                    },
                    required: ["name"]
                  }
                },
                {
                  name: "scaffoldAIModelProject",
                  description: "Scaffolds a complete, ready-to-train custom AI/Machine Learning model project folder on the local machine with dataset.py, train.py, predict.py, requirements.txt, and README.md. Call when user wants to develop and train their own AI model through conversation.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      project_name: { type: Type.STRING, description: "Name of the AI model project (e.g. 'sentiment_detector', 'sales_predictor')." },
                      model_type: { type: Type.STRING, description: "Architecture type: 'text_classification' (NLP/sentiment/intent), 'tabular_classification' (binary/multiclass prediction), 'tabular_regression' (price/metric estimation), or 'neural_network'." },
                      target_description: { type: Type.STRING, description: "Brief description of what the model predicts." }
                    },
                    required: ["project_name"]
                  }
                },
                // --- Unified Dual Browser Controller (Built-in Playwright + External Chrome CDP) ---
                {
                  name: "browser_switch_mode",
                  description: "Switch unified browser automation between 'builtin' (MYRAA isolated Playwright Chromium) and 'external' (user's live Chrome on CDP port 9222).",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      mode: { type: Type.STRING, enum: ["builtin", "external"], description: "Browser mode: 'builtin' or 'external'." },
                      port: { type: Type.INTEGER, description: "Chrome remote debugging port for external mode (default 9222)." }
                    },
                    required: ["mode"]
                  }
                },
                {
                  name: "browser_check_external_chrome",
                  description: "Check whether Google Chrome is listening with remote debugging on port 9222, return its launch command, or optionally launch Chrome with --remote-debugging-port=9222.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      port: { type: Type.INTEGER, description: "CDP port (default 9222)." },
                      launch: { type: Type.BOOLEAN, description: "If true and not running, launch Chrome with remote debugging enabled (default false)." },
                      url: { type: Type.STRING, description: "Optional initial URL when launching." }
                    }
                  }
                },
                {
                  name: "browser_navigate",
                  description: "Navigate active unified browser ('builtin' or 'external' CDP Chrome) to a URL. Prefer this over OS mouse for web browsing.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      url: { type: Type.STRING, description: "Destination URL (e.g. https://google.com)." }
                    },
                    required: ["url"]
                  }
                },
                {
                  name: "browser_get_elements",
                  description: "Extract a clean, token-efficient list of visible interactive DOM/accessibility elements (links, buttons, inputs) with unique IDs ('m1', 'm2'...) and CSS selectors. Also checks for CAPTCHAs.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      max_elements: { type: Type.INTEGER, description: "Maximum interactive elements to return (default 60)." }
                    }
                  }
                },
                {
                  name: "browser_click",
                  description: "Click a web element by ID ('m1', 'm5' from browser_get_elements), CSS selector, or visible text. Enforces confirmation gate on payment/checkout/delete/login submits and never bypasses CAPTCHAs.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      element_id_or_selector: { type: Type.STRING, description: "Element ID ('m1'), CSS selector, or visible text." },
                      confirmed: { type: Type.BOOLEAN, description: "Pass true ONLY after user explicitly confirms a gated sensitive action." },
                      confirm_token: { type: Type.STRING, description: "Single-use token returned by confirmation gate." }
                    },
                    required: ["element_id_or_selector"]
                  }
                },
                {
                  name: "browser_type",
                  description: "Type text into a web input field by element ID ('m2'), CSS selector, or label/placeholder. Set submit=true to press Enter. Enforces confirmation gate on password/login submissions.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      element_id_or_selector: { type: Type.STRING, description: "Element ID ('m2') or CSS selector." },
                      text: { type: Type.STRING, description: "Text to enter." },
                      submit: { type: Type.BOOLEAN, description: "Whether to submit/press Enter after typing (default false)." },
                      confirmed: { type: Type.BOOLEAN, description: "Pass true ONLY after user confirms sensitive submission." },
                      confirm_token: { type: Type.STRING, description: "Single-use token from confirmation gate." }
                    },
                    required: ["element_id_or_selector", "text"]
                  }
                },
                {
                  name: "browser_scroll",
                  description: "Scroll the active unified browser page up, down, left, or right.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      direction: { type: Type.STRING, enum: ["up", "down", "left", "right"], description: "Scroll direction (default down)." },
                      amount: { type: Type.INTEGER, description: "Scroll pixels (default 500)." }
                    }
                  }
                },
                {
                  name: "browser_screenshot",
                  description: "Capture a screenshot of the active unified browser page and stream it to vision.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      full_page: { type: Type.BOOLEAN, description: "Capture full scrollable page (default false)." }
                    }
                  }
                },
                // --- Standardized OS-Level Screen, Mouse & Keyboard Controller (with DPI scaling) ---
                {
                  name: "screen_capture",
                  description: "Fast DPI-aware OS desktop screen capture via mss. Returns screen width/height, DPI scale, and streams the visual frame so MYRAA can inspect desktop apps or non-DOM UI.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      include_image: { type: Type.BOOLEAN, description: "Include visual image capture (default true)." },
                      max_dim: { type: Type.INTEGER, description: "Max dimension for vision frame (default 1280)." }
                    }
                  }
                },
                {
                  name: "mouse_move",
                  description: "Move the OS mouse cursor smoothly to (x, y) pixel coordinates (DPI-aware). Use ONLY for desktop apps or when user asks to move the cursor.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      x: { type: Type.INTEGER, description: "Target X coordinate." },
                      y: { type: Type.INTEGER, description: "Target Y coordinate." },
                      smooth: { type: Type.BOOLEAN, description: "Smooth animated pointer glide (default true)." }
                    },
                    required: ["x", "y"]
                  }
                },
                {
                  name: "mouse_click",
                  description: "Click the OS mouse at (x, y) or current cursor position (DPI-aware).",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      x: { type: Type.INTEGER, description: "Target X coordinate (optional)." },
                      y: { type: Type.INTEGER, description: "Target Y coordinate (optional)." },
                      button: { type: Type.STRING, enum: ["left", "right", "middle"], description: "Mouse button (default left)." },
                      clicks: { type: Type.INTEGER, description: "Click count: 1 or 2 (default 1)." }
                    }
                  }
                },
                {
                  name: "mouse_drag",
                  description: "Drag the OS mouse from (start_x, start_y) to (end_x, end_y) smoothly.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      start_x: { type: Type.INTEGER, description: "Start X coordinate." },
                      start_y: { type: Type.INTEGER, description: "Start Y coordinate." },
                      end_x: { type: Type.INTEGER, description: "End X coordinate." },
                      end_y: { type: Type.INTEGER, description: "End Y coordinate." }
                    },
                    required: ["end_x", "end_y"]
                  }
                },
                {
                  name: "mouse_scroll",
                  description: "Scroll the OS mouse wheel (positive clicks scroll up, negative scroll down).",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      clicks: { type: Type.INTEGER, description: "Scroll ticks (e.g. -5 down, +5 up)." }
                    },
                    required: ["clicks"]
                  }
                },
                {
                  name: "keyboard_type",
                  description: "Type text into the active OS window (Unicode-safe).",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      text: { type: Type.STRING, description: "Text to type." },
                      press_enter: { type: Type.BOOLEAN, description: "Press Enter after typing (default false)." }
                    },
                    required: ["text"]
                  }
                },
                {
                  name: "keyboard_hotkey",
                  description: "Press a keyboard hotkey combination such as ['ctrl', 'c'] or ['alt', 'tab'].",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      keys: { type: Type.ARRAY, items: { type: Type.STRING }, description: "Key names to press together." }
                    },
                    required: ["keys"]
                  }
                },
                // --- Safety Guardrails & Emergency Kill Switch ---
                {
                  name: "emergency_stop",
                  description: "Immediately activate the Emergency Stop Kill Switch to halt all OS and browser automation.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      reason: { type: Type.STRING, description: "Reason for stopping." }
                    }
                  }
                },
                {
                  name: "resume_automation",
                  description: "Clear Emergency Stop Kill Switch ONLY when user explicitly asks to resume automation.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "get_safety_status",
                  description: "Inspect Emergency Stop state, active failsafe hotkeys, current DPI scaling, and browser mode.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "request_confirmation",
                  description: "Issue a single-use confirmation token and ask user verbally before sensitive system/payment/delete/login actions.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      action: { type: Type.STRING, description: "Category: payment, delete, login_submit, system_settings, execute_file." },
                      target: { type: Type.STRING, description: "Target element, file, or setting." },
                      details: { type: Type.STRING, description: "Clear human-readable description to ask user." }
                    },
                    required: ["action", "details"]
                  }
                },
                // --- Expressive 2D Avatar Skeletal Animation Tools ---
                {
                  name: "play_animation",
                  description: "Perform a skeletal 2D character animation clip (e.g. Wave, NodYes, ShakeHeadNo, Clap, PointLeft, PointRight, ThumbsUp, Explain, Celebrate, Bow, Shrug, DanceBasic, DanceHappy, DanceSideStep, DanceArmsAndFeet, DanceFreestyle, JumpStart, WalkLeft, WalkRight, WalkInPlace, Run, Greeting, Thinking).",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      name: { type: Type.STRING, description: "Exact supported animation clip name." },
                      duration: { type: Type.NUMBER, description: "Optional duration in seconds (0.3 to 30)." },
                      speed: { type: Type.NUMBER, description: "Optional playback speed multiplier (0.5 to 2.0)." },
                      repeat: { type: Type.INTEGER, description: "Optional repeat count (1 to 10)." }
                    },
                    required: ["name"]
                  }
                },
                {
                  name: "set_expression",
                  description: "Smoothly transition the avatar's facial expression.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      expression: { type: Type.STRING, enum: ["neutral", "happy", "cheerful", "curious", "thinking", "surprised", "confused", "focused", "excited", "calm", "concerned"], description: "Target expression." },
                      intensity: { type: Type.NUMBER, description: "Blend intensity (0.0 to 1.0)." }
                    },
                    required: ["expression"]
                  }
                },
                {
                  name: "move_character",
                  description: "Walk the 2D avatar left, right, or back to center inside the avatar stage.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      direction: { type: Type.STRING, enum: ["left", "right", "center"], description: "Target direction." },
                      distance: { type: Type.NUMBER, description: "Normalized distance fraction (0.1 to 1.0)." },
                      speed: { type: Type.NUMBER, description: "Walk speed multiplier (0.5 to 1.8)." }
                    },
                    required: ["direction"]
                  }
                },
                {
                  name: "set_gaze",
                  description: "Direct the avatar's eye gaze toward normalized (x, y) coordinates in [-1..1].",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      x: { type: Type.NUMBER, description: "Horizontal gaze (-1 left to +1 right)." },
                      y: { type: Type.NUMBER, description: "Vertical gaze (-1 up to +1 down)." }
                    },
                    required: ["x", "y"]
                  }
                },
                {
                  name: "queue_animation",
                  description: "Queue a sequence of animation clips (max 8) to play smoothly one after another.",
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      sequence: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                        description: "Ordered list of clip names, e.g. ['Greeting', 'DanceHappy']."
                      }
                    },
                    required: ["sequence"]
                  }
                },
                {
                  name: "stop_animation",
                  description: "Stop active gesture/dance/locomotion animation cleanly and return to idle.",
                  parameters: { type: Type.OBJECT, properties: {} }
                },
                {
                  name: "reset_character_pose",
                  description: "Smoothly return the avatar to center resting idle posture.",
                  parameters: { type: Type.OBJECT, properties: {} }
                }
              ]
            }
          ]
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            // Audio Stream Chunk (model response audio play, 24kHz raw PCM)
            const audio = message.serverContent?.modelTurn?.parts[0]?.inlineData?.data;
            if (audio) {
              clientWs.send(JSON.stringify({ type: "audio", audio }));
            }
            
            // Interruption flag
            if (message.serverContent?.interrupted) {
              console.log("[Myraa Interrupted!]");
              clientWs.send(JSON.stringify({ type: "interrupted" }));
            }
            
            // Turn Complete
            if (message.serverContent?.turnComplete) {
              clientWs.send(JSON.stringify({ type: "turnComplete" }));
              
              if (currentModelResponseText.trim()) {
                dialogueHistory.push({ role: "model", text: currentModelResponseText });
                currentModelResponseText = "";
              }

              // Fire asynchronous memory extraction
              if (dialogueHistory.length >= 2) {
                (async () => {
                  try {
                    const updated = await processConversationSlice(apiKey, dialogueHistory);
                    if (updated) {
                      console.log("[Memory Sync] Sending refreshed memory list to client.");
                      clientWs.send(JSON.stringify({ type: "memory_sync", memories: updated }));
                    }
                  } catch (err) {
                    console.error("[Memory Sync] Error running background consolidation:", err);
                  }
                })();
              }
            }
            
            // Transcription of model output (text chunk)
            const modelText = (message.serverContent as any)?.modelTurn?.parts?.[0]?.text;
            if (modelText) {
              clientWs.send(JSON.stringify({ type: "transcription", role: "model", text: modelText }));
              currentModelResponseText += modelText;
            }
            
            // User input transcription (user speech text translated by Gemini)
            const userTextOutput = (message.serverContent as any)?.userTurn?.parts?.[0]?.text;
            if (userTextOutput) {
              clientWs.send(JSON.stringify({ type: "transcription", role: "user", text: userTextOutput }));
              dialogueHistory.push({ role: "user", text: userTextOutput });
            }
            
            // Function Calls (Gemini requesting server/client tool execution)
            if (message.toolCall?.functionCalls) {
              for (const fc of message.toolCall.functionCalls) {
                console.log(`[Function Call]: ${fc.name}`, fc.args);
                
                if (fc.name === "saveCustomMemory") {
                  (async () => {
                    try {
                      const args = fc.args as any;
                      const category = args.category;
                      const text = args.text;
                      if (category && text) {
                        const mList = await loadMemories();
                        const timestamp = new Date().toISOString();
                        const newMemory: Memory = {
                          id: Math.random().toString(36).substring(2, 11),
                          category,
                          text,
                          createdAt: timestamp,
                          updatedAt: timestamp
                        };
                        mList.push(newMemory);
                        await saveMemories(mList);
                        
                        // Sync immediately with the React client
                        clientWs.send(JSON.stringify({ type: "memory_sync", memories: mList }));
                        
                        // Send success code back to live link
                        session.sendToolResponse({
                          functionResponses: [
                            {
                              name: fc.name,
                              response: { output: { result: "Memory successfully captured and persisted in connections core." } },
                              id: fc.id
                            }
                          ]
                        });
                      }
                    } catch (err: any) {
                      console.error("saveCustomMemory execution failure:", err);
                    }
                  })();
                } else if (
                  DESKTOP_TOOLS.has(fc.name) ||
                  fc.name === "openNewTab" ||
                  fc.name === "browserOpen" ||
                  fc.name === "browserTabAction" ||
                  fc.name === "browserSearch"
                ) {
                  // ── Desktop control tools: route to Python agent ──
                  (async () => {
                    let toolName = fc.name;
                    let toolArgs: Record<string, unknown> = (fc.args as Record<string, unknown>) || {};

                    // Transform any legacy in-app browser calls directly to real desktop Chrome tools
                    if (toolName === "browserOpen") {
                      toolName = "openWebsite";
                      toolArgs = { url: toolArgs.url };
                    } else if (toolName === "browserTabAction") {
                      toolName = "openNewTab";
                      toolArgs = { url: toolArgs.url };
                    } else if (toolName === "browserSearch") {
                      toolName = "searchGoogle";
                      toolArgs = { query: toolArgs.query };
                    }

                    console.log(`[Desktop Agent] Routing ${fc.name} -> ${toolName} to Python backend...`);
                    try { clientWs.send(JSON.stringify({ type: "taskEvent", phase: "started", toolName })); } catch {}
                    const agentResult = await callDesktopAgent(toolName, toolArgs);

                    if (agentResult.ok) {
                      try { clientWs.send(JSON.stringify({ type: "taskEvent", phase: "completed", toolName })); } catch {}
                      let output: any = agentResult.result ?? { result: "Done." };
                      // If screenshot tool returned image_base64, push visual frame into live session
                      // and strip raw base64 out of JSON tool response so we don't blow token limits.
                      if (output && typeof output === "object" && typeof output.image_base64 === "string" && output.image_base64.length > 0) {
                        const imgData = output.image_base64;
                        const imgMime = String(output.image_mime || "image/jpeg");
                        try {
                          session.sendRealtimeInput({
                            video: { data: imgData, mimeType: imgMime }
                          });
                        } catch (frameErr) {
                          console.warn("[Desktop Agent] Failed pushing screenshot frame to live session:", frameErr);
                        }
                        const { image_base64: _stripped, ...restOutput } = output;
                        output = { ...restOutput, visual_frame_streamed: true };
                      }
                      session.sendToolResponse({
                        functionResponses: [{
                          name: fc.name,
                          response: { output },
                          id: fc.id
                        }]
                      });
                    } else {
                      try { clientWs.send(JSON.stringify({ type: "taskEvent", phase: "failed", toolName })); } catch {}
                      const errMsg = agentResult.error || "Desktop agent error.";
                      console.error(`[Desktop Agent] Error for ${fc.name}:`, errMsg);
                      session.sendToolResponse({
                        functionResponses: [{
                          name: fc.name,
                          response: { output: { result: `Desktop control error: ${errMsg}` } },
                          id: fc.id
                        }]
                      });
                    }
                  })();
                } else {
                  clientWs.send(JSON.stringify({
                    type: "toolCall",
                    callId: fc.id,
                    name: fc.name,
                    args: fc.args
                  }));
                }
              }
            }
          },
          onclose: () => {
            console.log("Gemini Live session closed");
            clientWs.send(JSON.stringify({ type: "status", status: "session_closed" }));
          }
        }
      });
      
      clientWs.send(JSON.stringify({ type: "status", status: "connected" }));
      
      clientWs.on("message", (rawMsg) => {
        try {
          const msg = JSON.parse(rawMsg.toString());
          if (msg.audio) {
            session.sendRealtimeInput({
              audio: { data: msg.audio, mimeType: "audio/pcm;rate=16000" }
            });
          } else if (msg.type === "video" && msg.video) {
            session.sendRealtimeInput({
              video: { data: msg.video, mimeType: "image/jpeg" }
            });
          } else if (msg.type === "text" && msg.text) {
            const cleanText = String(msg.text).trim();
            if (cleanText) {
              dialogueHistory.push({ role: "user", text: cleanText });
              session.sendClientContent({
                turns: [{ role: "user", parts: [{ text: cleanText }] }],
                turnComplete: true,
              });
            }
          } else if (msg.type === "toolResponse") {
            session.sendToolResponse({
              functionResponses: [
                {
                  name: msg.name,
                  response: { output: msg.output },
                  id: msg.id
                }
              ]
            });
          }
        } catch (e) {
          console.error("Error editing/forwarding client frame message:", e);
        }
      });
      
      clientWs.on("close", () => {
        console.log("Client disconnected, closing Gemini session");
        try {
          session.close();
        } catch (e) {}
      });
      
    } catch (err: any) {
      console.error("Error connecting to Gemini Live API:", err);
      clientWs.send(JSON.stringify({ 
        type: "error", 
        error: `Could not connect to Gemini: ${err.message || err}` 
      }));
      clientWs.close();
    }
  });

  // Base app root for assets & static dist files (survives both dev & packaged electron)
  const appRoot = process.env.MYRAA_APP_ROOT || process.cwd();

  // Serve custom static assets folder
  const assetsPath = fs.existsSync(path.join(appRoot, "assets"))
    ? path.join(appRoot, "assets")
    : path.join(process.cwd(), "assets");
  app.use("/assets", express.static(assetsPath));

  // Express Static assets / Vite Dev Middleware configuration
  if (process.env.NODE_ENV !== "production") {
    // Loaded lazily so the production bundle never requires vite (a dev-only
    // dependency that is not shipped with the packaged app).
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = fs.existsSync(path.join(appRoot, "dist"))
      ? path.join(appRoot, "dist")
      : path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      const indexPath = path.join(distPath, "index.html");
      if (fs.existsSync(indexPath)) {
        res.sendFile(indexPath);
      } else {
        res.status(404).send(`MYRAA Error: index.html not found in ${distPath}`);
      }
    });
  }

  server.listen(PORT, "0.0.0.0", () => {
    logStartup(`MYRAA V2 server started on http://localhost:${PORT}`);
    console.log(`[Server] Running on http://localhost:${PORT}`);
    // Kick off the desktop agent (probe + auto-spawn) immediately on boot.
    ensureDesktopAgent().catch((e) =>
      console.warn(`[Desktop Agent] Boot probe failed: ${e?.message || e}`)
    );
  });
}

startServer().catch((error) => {
  console.error("Failed to start server startup sequence:", error);
});
