import type { MyraaPixiAvatarRenderer } from "./pixiRenderer";
import {
  SUPPORTED_CLIPS,
  SUPPORTED_EXPRESSIONS,
  type AnimationClipName,
  type ClipRequest,
  type FacialExpressionName,
} from "./types";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

const HINGLISH_NUMBERS: Record<string, number> = {
  ek: 1, one: 1, once: 1,
  do: 2, two: 2, twice: 2,
  teen: 3, three: 3, thrice: 3,
  char: 4, four: 4,
  paanch: 5, panch: 5, five: 5,
  chhe: 6, six: 6,
  saat: 7, seven: 7,
  aath: 8, eight: 8,
  nau: 9, nine: 9,
  das: 10, ten: 10,
  pandra: 15, fifteen: 15,
  bees: 20, twenty: 20,
};

function parseCount(text: string, fallback: number): number {
  const digits = text.match(/\b(\d{1,2})\b/);
  if (digits) return parseInt(digits[1], 10);
  const words = text.toLowerCase().split(/[\s,.-]+/);
  for (const w of words) {
    if (HINGLISH_NUMBERS[w] !== undefined) return HINGLISH_NUMBERS[w];
  }
  return fallback;
}

export type ContextEventType =
  | "user_speech_start"
  | "ai_reasoning"
  | "user_greeting"
  | "browser_task_started"
  | "browser_task_completed"
  | "browser_task_failed"
  | "interrupted"
  | "character_clicked";

export class AnimationIntentController {
  private renderer: MyraaPixiAvatarRenderer | null = null;
  private lastGestureAt = 0;
  private lastTaskReactAt = 0;

  public attachRenderer(renderer: MyraaPixiAvatarRenderer | null) {
    this.renderer = renderer;
  }

  public executeStructuredTool(name: string, args: Record<string, any>): { ok: boolean; result?: string; error?: string } {
    const r = this.renderer;
    if (!r) {
      return { ok: false, error: "Avatar renderer is not mounted yet." };
    }

    switch (name) {
      case "play_animation": {
        const clipName = String(args?.name || "").trim() as AnimationClipName;
        if (!SUPPORTED_CLIPS.includes(clipName)) {
          return { ok: false, error: `Unsupported animation '${clipName}'. Allowed: ${SUPPORTED_CLIPS.join(", ")}` };
        }
        const duration = args?.duration !== undefined ? clamp(Number(args.duration) || 2, 0.3, 30) : undefined;
        const speed = args?.speed !== undefined ? clamp(Number(args.speed) || 1, 0.4, 2.2) : 1.0;
        const repeat = args?.repeat !== undefined ? clamp(Math.round(Number(args.repeat) || 1), 1, 10) : undefined;
        r.sm.playAnimation({ name: clipName, durationSec: duration, speed, repeat });
        return { ok: true, result: `Playing animation '${clipName}'.` };
      }

      case "set_expression": {
        const expr = String(args?.expression || "").trim().toLowerCase() as FacialExpressionName;
        if (!SUPPORTED_EXPRESSIONS.includes(expr)) {
          return { ok: false, error: `Unsupported expression '${expr}'. Allowed: ${SUPPORTED_EXPRESSIONS.join(", ")}` };
        }
        const intensity = args?.intensity !== undefined ? clamp(Number(args.intensity), 0, 1) : 0.9;
        r.sm.setExpression(expr, intensity);
        return { ok: true, result: `Expression smoothly shifted to '${expr}' (${Math.round(intensity * 100)}%).` };
      }

      case "move_character": {
        const dir = String(args?.direction || "center").toLowerCase();
        if (!["left", "right", "center"].includes(dir)) {
          return { ok: false, error: "direction must be 'left', 'right', or 'center'." };
        }
        const distance = args?.distance !== undefined ? clamp(Number(args.distance), 0.1, 1.0) : 0.48;
        const speed = args?.speed !== undefined ? clamp(Number(args.speed), 0.5, 1.8) : 1.0;
        r.sm.moveCharacter(dir as "left" | "right" | "center", distance, speed);
        return { ok: true, result: `Walking smoothly toward ${dir}.` };
      }

      case "set_gaze": {
        if (args?.x === null || args?.y === null) {
          r.sm.setManualGaze(null, null);
          return { ok: true, result: "Gaze returned to natural dynamic tracking." };
        }
        const x = clamp(Number(args?.x ?? 0), -1, 1);
        const y = clamp(Number(args?.y ?? 0), -1, 1);
        r.sm.setManualGaze(x, y);
        return { ok: true, result: `Gaze directed to (${x.toFixed(2)}, ${y.toFixed(2)}).` };
      }

      case "queue_animation": {
        const rawSeq = Array.isArray(args?.sequence) ? args.sequence.slice(0, 8) : [];
        const validated: ClipRequest[] = [];
        for (const item of rawSeq) {
          const nm = (typeof item === "string" ? item : item?.name) as AnimationClipName;
          if (!SUPPORTED_CLIPS.includes(nm)) {
            return { ok: false, error: `Invalid clip in sequence: '${String(nm)}'` };
          }
          validated.push({
            name: nm,
            durationSec: typeof item === "object" && item?.duration ? clamp(Number(item.duration), 0.3, 20) : undefined,
            speed: typeof item === "object" && item?.speed ? clamp(Number(item.speed), 0.5, 2.0) : 1.0,
            repeat: typeof item === "object" && item?.repeat ? clamp(Math.round(Number(item.repeat)), 1, 6) : undefined,
          });
        }
        if (validated.length === 0) {
          return { ok: false, error: "Animation sequence cannot be empty." };
        }
        r.sm.queueAnimations(validated);
        return { ok: true, result: `Queued ${validated.length} animations: ${validated.map((v) => v.name).join(" -> ")}` };
      }

      case "stop_animation": {
        r.sm.stopAllMotion(false);
        return { ok: true, result: "Stopped current animation cleanly back to idle." };
      }

      case "reset_character_pose": {
        r.sm.stopAllMotion(true);
        return { ok: true, result: "Character returned smoothly to center resting pose." };
      }

      default:
        return { ok: false, error: `Unknown animation tool: ${name}` };
    }
  }

  /**
   * Zero-latency local recognition for English, Hindi & Hinglish avatar commands.
   * Fires visual animation immediately without waiting for cloud roundtrip!
   */
  public handleLocalUserText(rawText: string): { matched: boolean; pureAvatarCommand: boolean; actionSummary?: string } {
    const t = rawText.toLowerCase().trim();
    const r = this.renderer;
    if (!t || !r) return { matched: false, pureAvatarCommand: false };

    const isShortDirect = t.split(/\s+/).length <= 8;

    // 1. Stop / Reset commands
    if (/^(stop|stop dancing|stop walking|ruk jao|band karo|bas karo)\b/.test(t)) {
      r.sm.stopAllMotion(false);
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Stopped motion cleanly." };
    }
    if (/(normal ho jao|reset pose|seedha khade|idle ho jao)/.test(t)) {
      r.sm.stopAllMotion(true);
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Returned to natural idle pose." };
    }

    // 2. Walking & Locomotion (Left, Right, Center, In-Place, Run)
    if (/(walk|chalo|jao|move|idhar|udhar)/.test(t) && /(center|beech|middle|wapas)/.test(t)) {
      r.sm.moveCharacter("center", 0.5, 1.0);
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Walking back to center." };
    }
    if (/(walk|jao|move|thoda)/.test(t) && /(left|baayen|baye)/.test(t)) {
      const dist = t.includes("thoda") ? 0.35 : 0.65;
      r.sm.moveCharacter("left", dist, 1.0);
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Walking left." };
    }
    if (/(walk|jao|move|thoda)/.test(t) && /(right|daayen|daye)/.test(t)) {
      const dist = t.includes("thoda") ? 0.35 : 0.65;
      r.sm.moveCharacter("right", dist, 1.0);
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Walking right." };
    }
    if (/(run karo|bhaago|jog karo|run in place)/.test(t)) {
      r.sm.playAnimation({ name: "Run", durationSec: 3.5 });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Running in place." };
    }
    if (/^(walk karo|chalo walk|walk)/.test(t)) {
      r.sm.playAnimation({ name: "WalkInPlace", durationSec: 3.8 });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Walking." };
    }

    // 3. Jump commands ("Jump karo", "Do baar jump karo")
    if (/(jump|kood|uchhl)/.test(t)) {
      const count = clamp(parseCount(t, 1), 1, 5);
      r.sm.playAnimation({ name: "JumpStart", repeat: count });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: `Jumping ${count}x.` };
    }

    // 4. Dance commands ("Dance karo", "Das second dance karo", "Do a happy dance")
    if (/(dance|naach|nach)/.test(t)) {
      const secs = /(second|sec|s\b)/.test(t) ? clamp(parseCount(t, 10), 2, 30) : 10;
      const clip: AnimationClipName =
        t.includes("happy") || t.includes("khush")
          ? "DanceHappy"
          : t.includes("side")
          ? "DanceSideStep"
          : t.includes("freestyle")
          ? "DanceFreestyle"
          : "DanceArmsAndFeet";
      r.sm.setExpression("cheerful", 0.95);
      r.sm.playAnimation({ name: clip, durationSec: secs });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: `Dancing (${clip}) for ${secs}s.` };
    }

    // 5. Gestures & Expressions ("Smile karo", "Haath hilao", "Hello bolo", "Clap karo", "Head tilt karo", "Celebrate karo")
    if (/(smile karo|muskurao|haso|khush ho)/.test(t)) {
      r.sm.setExpression("happy", 1.0);
      r.sm.playAnimation({ name: "NodYes" });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Smiling warmly." };
    }
    if (/(haath hilao|wave|bye karo|say hi)/.test(t)) {
      r.sm.setExpression("cheerful", 0.9);
      r.sm.playAnimation({ name: "Wave" });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Waving friendly hand." };
    }
    if (/(hello bolo|hi myraa|hey myraa|hello myraa|namaste)/.test(t)) {
      r.sm.setExpression("happy", 0.92);
      r.sm.playAnimation({ name: "Greeting" });
      return { matched: true, pureAvatarCommand: false, actionSummary: "Greeting gesture triggered." };
    }
    if (/(clap|taali|tali)/.test(t)) {
      r.sm.setExpression("cheerful", 0.9);
      r.sm.playAnimation({ name: "Clap" });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Clapping." };
    }
    if (/(head tilt|sar jhukao|tilt head|curious look)/.test(t)) {
      r.sm.setExpression("curious", 0.95);
      r.sm.playAnimation({ name: "Curious", durationSec: 2.6 });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Tilting head curiously." };
    }
    if (/(celebrate|jashn|party|hurray)/.test(t)) {
      r.sm.setExpression("excited", 1.0);
      r.sm.playAnimation({ name: "Celebrate" });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Celebrating." };
    }
    if (/(bow karo|jhuko|adab)/.test(t)) {
      r.sm.setExpression("calm", 0.85);
      r.sm.playAnimation({ name: "Bow" });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Respectful bow." };
    }
    if (/(thumbs up|like karo|badhiya dikhao)/.test(t)) {
      r.sm.setExpression("happy", 0.9);
      r.sm.playAnimation({ name: "ThumbsUp" });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Thumbs up!" };
    }
    if (/(shrug|pata nahi)/.test(t)) {
      r.sm.setExpression("confused", 0.8);
      r.sm.playAnimation({ name: "Shrug" });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Shrugging." };
    }
    if (/(point left|left dikhao)/.test(t)) {
      r.sm.playAnimation({ name: "PointLeft" });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Pointing left." };
    }
    if (/(point right|right dikhao)/.test(t)) {
      r.sm.playAnimation({ name: "PointRight" });
      return { matched: true, pureAvatarCommand: isShortDirect, actionSummary: "Pointing right." };
    }

    return { matched: false, pureAvatarCommand: false };
  }

  /** Context-aware event reactions with anti-spam cooldowns. */
  public onContextEvent(ev: ContextEventType) {
    const r = this.renderer;
    if (!r) return;
    const now = performance.now();

    switch (ev) {
      case "interrupted":
        r.sm.triggerInterrupted();
        break;

      case "user_speech_start":
        r.sm.setExpression("calm", 0.8);
        if (r.sm.getState() === "IDLE") {
          r.sm.playAnimation({ name: "Listening", durationSec: 3.5 });
        }
        break;

      case "ai_reasoning":
        r.sm.setExpression("thinking", 0.85);
        if (r.sm.getState() !== "WALKING" && r.sm.getState() !== "DANCING") {
          r.sm.playAnimation({ name: "Thinking", durationSec: 2.8 });
        }
        break;

      case "user_greeting":
        if (now - this.lastGestureAt > 3500) {
          this.lastGestureAt = now;
          r.sm.setExpression("cheerful", 0.92);
          r.sm.playAnimation({ name: "Wave" });
        }
        break;

      case "browser_task_started":
        if (now - this.lastTaskReactAt > 2500) {
          this.lastTaskReactAt = now;
          r.sm.setExpression("focused", 0.9);
          r.sm.playAnimation({ name: "Focused", durationSec: 3.0 });
        }
        break;

      case "browser_task_completed":
        if (now - this.lastTaskReactAt > 2800) {
          this.lastTaskReactAt = now;
          r.sm.setExpression("cheerful", 0.92);
          r.sm.playAnimation({ name: "ThumbsUp" });
        }
        break;

      case "browser_task_failed":
        if (now - this.lastTaskReactAt > 2800) {
          this.lastTaskReactAt = now;
          r.sm.setExpression("concerned", 0.85);
          r.sm.playAnimation({ name: "TaskFailed" });
        }
        break;

      case "character_clicked":
        if (now - this.lastGestureAt > 1200) {
          this.lastGestureAt = now;
          r.sm.setExpression("cheerful", 1.0);
          r.sm.triggerBlink(true);
          const picks: AnimationClipName[] = ["Wave", "NodYes", "ThumbsUp"];
          const pick = picks[Math.floor(Math.random() * picks.length)];
          r.sm.playAnimation({ name: pick });
        }
        break;
    }
  }
}

export const avatarIntentController = new AnimationIntentController();
