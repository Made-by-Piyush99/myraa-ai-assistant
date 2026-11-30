import type { MyraaAudioSession, LiveState } from "../audio";
import {
  CLIP_METADATA,
  applyJointLimits,
  blendBonePoses,
  evaluateAnimationClip,
  lerp,
  smoothstep,
} from "./clips";
import {
  type AnimationClipName,
  type AnimationStateName,
  type AvatarDebugOptions,
  type BoneGroupMask,
  type BonePose,
  type ClipRequest,
  type FacialExpressionName,
  type FacialState,
  type MouthVisemeName,
  type RigManifest,
  createNeutralBonePose,
} from "./types";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

interface ActiveTrack {
  token: number;
  name: AnimationClipName;
  mask: BoneGroupMask;
  elapsed: number;
  durationSec: number; // total active time before ending (null/Infinity if indefinite loop)
  clipPeriod: number;
  speed: number;
  loop: boolean;
  fadeInSec: number;
  fadeOutSec: number;
  onComplete?: () => void;
}

interface CrossfadePrevTrack {
  name: AnimationClipName;
  mask: BoneGroupMask;
  elapsed: number;
  speed: number;
  weight: number;
  fadeRate: number;
}

export interface PhysicsState {
  hairAngle: number;
  hairVel: number;
  skirtLag: number;
  skirtVel: number;
  tieAngle: number;
  tieVel: number;
  verticalLag: number;
  prevWorldX: number;
  prevRootY: number;
}

interface ExpressionProfile {
  eyeOpen: number;
  browLY: number;
  browRY: number;
  browLRot: number;
  browRRot: number;
  smile: number;
  blush: number;
}

const EXPRESSION_PROFILES: Record<FacialExpressionName, ExpressionProfile> = {
  neutral: { eyeOpen: 1.0, browLY: 0, browRY: 0, browLRot: 0, browRRot: 0, smile: 0.25, blush: 0 },
  happy: { eyeOpen: 0.96, browLY: -2.4, browRY: -2.4, browLRot: -0.03, browRRot: 0.03, smile: 1.0, blush: 0.55 },
  cheerful: { eyeOpen: 0.98, browLY: -3.0, browRY: -3.0, browLRot: -0.04, browRRot: 0.04, smile: 1.0, blush: 0.72 },
  curious: { eyeOpen: 1.04, browLY: -3.2, browRY: -0.4, browLRot: -0.05, browRRot: 0.02, smile: 0.3, blush: 0.1 },
  thinking: { eyeOpen: 0.94, browLY: -1.4, browRY: 0.9, browLRot: 0.06, browRRot: -0.06, smile: 0.0, blush: 0 },
  surprised: { eyeOpen: 1.12, browLY: -5.2, browRY: -5.2, browLRot: -0.04, browRRot: 0.04, smile: 0.0, blush: 0.15 },
  confused: { eyeOpen: 0.95, browLY: -2.2, browRY: 1.4, browLRot: 0.08, browRRot: -0.08, smile: 0.0, blush: 0 },
  focused: { eyeOpen: 0.96, browLY: 0.8, browRY: 0.8, browLRot: 0.04, browRRot: -0.04, smile: 0.12, blush: 0 },
  excited: { eyeOpen: 1.08, browLY: -4.2, browRY: -4.2, browLRot: -0.05, browRRot: 0.05, smile: 1.0, blush: 0.65 },
  calm: { eyeOpen: 0.91, browLY: -0.5, browRY: -0.5, browLRot: 0, browRRot: 0, smile: 0.7, blush: 0.18 },
  concerned: { eyeOpen: 0.96, browLY: -1.2, browRY: -1.2, browLRot: -0.10, browRRot: 0.10, smile: 0.0, blush: 0 },
};

const IDLE_CLIPS: AnimationClipName[] = [
  "IdleRelaxed",
  "IdleBreathing",
  "IdleLookAround",
  "IdleWeightShift",
  "IdleStretch",
];

/**
 * 6-Layer Hierarchical Blended Animation State Machine:
 * 1. Base Full-Body Locomotion/Idle/Dance
 * 2. Masked Upper-Body Gestures & Speaking Co-articulation
 * 3. Head & Eye Gaze Controller
 * 4. Smooth Facial Expression & Irregular Blinker
 * 5. Real-Time Audio Playback Lip-Sync (FFT Amplitude + Spectral Formant Analysis)
 * 6. Hair, Skirt & Tie Secondary Spring Physics
 */
export class AvatarAnimationStateMachine {
  private manifest: RigManifest | null = null;
  private state: AnimationStateName = "IDLE";

  // Layer 1 (Base Full-Body) & Layer 2 (Masked Upper-Body)
  private baseTrack: ActiveTrack;
  private prevBaseTrack: CrossfadePrevTrack | null = null;
  private upperTrack: ActiveTrack | null = null;
  private prevUpperTrack: CrossfadePrevTrack | null = null;
  private clipQueue: ClipRequest[] = [];
  private nextToken = 1;

  // Root locomotion target in manifest pixels (-340..+340 around center)
  private worldX = 0;
  private walkTargetX: number | null = null;
  private walkSpeedMul = 1.0;
  private facingDir = 0;

  // Layer 3 (Gaze)
  private pointerGaze: { x: number; y: number } | null = null;
  private manualGaze: { x: number; y: number } | null = null;
  private autoGlance = { x: 0, y: 0, timer: 2.5 };

  // Layer 4 (Expressions & Blink)
  private targetExpression: FacialExpressionName = "happy";
  private expressionIntensity = 0.75;
  private facialCur: FacialState = {
    leftEyeOpen: 1,
    rightEyeOpen: 1,
    gazeX: 0,
    gazeY: 0,
    browLHeight: 0,
    browRHeight: 0,
    browLAngle: 0,
    browRAngle: 0,
    mouthOpen: 0,
    mouthWidth: 1,
    viseme: "smile",
    smileIntensity: 0.7,
    blushIntensity: 0.2,
  };
  private blink = { timer: 2.4, active: false, closing: true, progress: 0 };

  // Layer 5 (Audio Lip-Sync)
  private session: MyraaAudioSession | null = null;
  private liveState: LiveState = "disconnected";
  private modelText = "";
  private freqBuf: Uint8Array<ArrayBuffer> | null = null;
  private timeBuf: Uint8Array<ArrayBuffer> | null = null;
  private smoothEnergy = 0;
  private visemeHoldMs = 0;
  private activeViseme: MouthVisemeName = "smile";
  private silenceElapsedMs = 0;
  private manualVisemeOverride: MouthVisemeName | null = null;

  // Layer 6 (Spring Physics)
  public physics: PhysicsState = {
    hairAngle: 0,
    hairVel: 0,
    skirtLag: 0,
    skirtVel: 0,
    tieAngle: 0,
    tieVel: 0,
    verticalLag: 0,
    prevWorldX: 0,
    prevRootY: 0,
  };

  // Controlled random idle variety scheduler
  private idleRotateTimer = 8.0;
  private idleIndex = 0;
  private interruptTimer = 0;

  public debug: AvatarDebugOptions = {
    enabled: false,
    showBones: false,
    showPivots: false,
    showMesh: false,
    transitionMs: 240,
    mouthSensitivity: 1.0,
    blinkFrequencySec: 3.6,
    blinkDurationMs: 145,
    hairStiffness: 34,
    hairDamping: 6.4,
    manualMouthOpen: null,
    pointerTracking: true,
  };

  constructor() {
    this.baseTrack = this.makeTrack("IdleRelaxed", "full", true, undefined, 1.0);
  }

  public setManifest(manifest: RigManifest) {
    this.manifest = manifest;
  }

  public setSessionContext(session: MyraaAudioSession | null, liveState: LiveState, modelText: string) {
    const wasSpeaking = this.liveState === "speaking";
    this.session = session;
    this.liveState = liveState;
    this.modelText = modelText;

    // Auto-handle speaking speech state transitions smoothly cleanly on Layer 2 without killing walk!
    if (liveState === "speaking") {
      if (this.state === "IDLE" || this.state === "LISTENING" || this.state === "THINKING") {
        this.state = "SPEAKING";
      }
      if (!this.upperTrack) {
        this.playOverlayGesture("Speaking", undefined, 1.0, 999);
      }
    } else if (wasSpeaking && liveState === "listening") {
      if (this.upperTrack?.name === "Speaking") {
        this.stopUpperGesture();
      }
      if (this.state === "SPEAKING") {
        this.state = "LISTENING";
      }
    }
  }

  public triggerInterrupted() {
    this.interruptTimer = 0.72;
    this.state = "INTERRUPTED";
    this.smoothEnergy = 0;
    this.activeViseme = "neutral";
    this.upperTrack = null;
    this.prevUpperTrack = null;
    // Stop dance/gesture interruption cleanly while preserving graceful settle
    if (this.baseTrack.name.startsWith("Dance") || this.baseTrack.name.startsWith("Jump")) {
      this.transitionBase("Listening", true, undefined, 1.0, 0.16);
    }
    this.setExpression("surprised", 0.65);
    this.triggerBlink(true);
  }

  public setPointerGaze(nx: number | null, ny: number | null) {
    if (nx === null || ny === null) {
      this.pointerGaze = null;
    } else {
      this.pointerGaze = { x: clamp(nx, -1, 1), y: clamp(ny, -1, 1) };
    }
  }

  public setManualGaze(nx: number | null, ny: number | null) {
    this.manualGaze = nx === null || ny === null ? null : { x: clamp(nx, -1, 1), y: clamp(ny, -1, 1) };
  }

  public setExpression(expr: FacialExpressionName, intensity = 0.85, manualViseme?: MouthVisemeName | null) {
    this.targetExpression = expr;
    this.expressionIntensity = clamp(intensity, 0, 1);
    if (manualViseme !== undefined) {
      this.manualVisemeOverride = manualViseme;
    }
  }

  public triggerBlink(fast = false) {
    this.blink.active = true;
    this.blink.closing = true;
    this.blink.progress = fast ? 0.35 : 0.05;
  }

  /** Primary public playback entry point supporting full clips, upper gestures, repeat counts, and durations. */
  public playAnimation(req: ClipRequest): number {
    const name = req.name;
    const speed = clamp(req.speed ?? 1.0, 0.4, 2.2);
    const meta = CLIP_METADATA[name];
    const token = this.nextToken++;

    // Handle Jump 3-phase full physical choreography automatically when JumpStart is requested cleanly!
    if (name === "JumpStart") {
      const repeats = clamp(req.repeat ?? 1, 1, 5);
      this.clipQueue = [];
      for (let i = 0; i < repeats; i++) {
        this.clipQueue.push({ name: "JumpStart", speed });
        this.clipQueue.push({ name: "JumpAirborne", speed });
        this.clipQueue.push({
          name: "JumpLand",
          speed,
          onComplete: i === repeats - 1 ? req.onComplete : undefined,
        });
      }
      return this.advanceQueueInternal();
    }

    const isUpperGesture =
      req.mask === "upper" ||
      [
        "Wave",
        "NodYes",
        "ShakeHeadNo",
        "Clap",
        "PointLeft",
        "PointRight",
        "ThumbsUp",
        "Explain",
        "Celebrate",
        "Bow",
        "Shrug",
        "Greeting",
        "TaskCompleted",
        "TaskFailed",
        "Speaking",
      ].includes(name);

    const durSec =
      req.durationSec !== undefined
        ? clamp(req.durationSec, 0.3, 60)
        : req.repeat !== undefined
        ? meta.defaultDurationSec * clamp(req.repeat, 1, 12) / speed
        : meta.loop && (name.startsWith("Dance") || name.startsWith("Walk") || name === "Run")
        ? 10.0 // bounded safe default for voiced "Dance karo" / "Walk karo" if no duration given
        : undefined;

    if (isUpperGesture) {
      this.playOverlayGesture(name, durSec, speed, req.repeat ?? 1, req.onComplete);
      return token;
    }

    // Layer 1 Base Animation
    this.clipQueue = [];
    const loop = req.repeat ? false : meta.loop || (durSec !== undefined && meta.loop);
    this.transitionBase(name, meta.loop, durSec, speed, this.debug.transitionMs / 1000, req.onComplete);

    // Synchronize state machine top-level status
    if (name.startsWith("Walk") || name === "TurnLeft" || name === "TurnRight") {
      this.state = "WALKING";
      this.facingDir = name === "WalkLeft" || name === "TurnLeft" ? -1 : name === "WalkRight" || name === "TurnRight" ? 1 : 0;
    } else if (name === "Run") {
      this.state = "RUNNING";
    } else if (name.startsWith("Jump")) {
      this.state = "JUMPING";
    } else if (name.startsWith("Dance")) {
      this.state = "DANCING";
      this.setExpression("cheerful", 0.9);
    } else if (name === "Listening") {
      this.state = "LISTENING";
    } else if (name === "Thinking") {
      this.state = "THINKING";
      this.setExpression("thinking", 0.9);
    } else if (name === "Focused") {
      this.state = "FOCUSED" as AnimationStateName;
      this.setExpression("focused", 0.85);
    } else {
      this.state = "IDLE";
    }

    void loop;
    return token;
  }

  public queueAnimations(requests: ClipRequest[]) {
    if (requests.length === 0) return;
    this.clipQueue = requests.slice(1);
    this.playAnimation(requests[0]);
  }

  /** Move horizontally inside avatar viewport with genuine walk cycle + stop cleanly on target. */
  public moveCharacter(direction: "left" | "right" | "center", distanceNorm = 0.45, speed = 1.0) {
    const maxOffset = 285;
    let targetX = this.worldX;
    if (direction === "center") {
      targetX = 0;
    } else if (direction === "left") {
      targetX = clamp(this.worldX - clamp(distanceNorm, 0.15, 1.0) * maxOffset, -maxOffset, maxOffset);
    } else {
      targetX = clamp(this.worldX + clamp(distanceNorm, 0.15, 1.0) * maxOffset, -maxOffset, maxOffset);
    }

    if (Math.abs(targetX - this.worldX) < 12) {
      this.playAnimation({ name: "WalkInPlace", durationSec: 1.1, speed });
      return;
    }

    this.walkTargetX = targetX;
    this.walkSpeedMul = clamp(speed, 0.6, 1.8);
    const clip = targetX < this.worldX ? "WalkLeft" : "WalkRight";
    this.transitionBase(clip, true, 6.0, this.walkSpeedMul, this.debug.transitionMs / 1000);
    this.state = "WALKING";
  }

  public stopAllMotion(resetPose = false) {
    this.clipQueue = [];
    this.walkTargetX = null;
    this.stopUpperGesture();
    if (resetPose) {
      this.worldX = 0;
      this.manualGaze = null;
      this.manualVisemeOverride = null;
      this.setExpression("happy", 0.72);
    }
    this.transitionBase("IdleRelaxed", true, undefined, 1.0, this.debug.transitionMs / 1000);
    this.state = this.liveState === "speaking" ? "SPEAKING" : this.liveState === "listening" ? "LISTENING" : "IDLE";
  }

  private playOverlayGesture(
    name: AnimationClipName,
    durationSec?: number,
    speed = 1.0,
    repeat = 1,
    onComplete?: () => void
  ) {
    const fadeSec = this.debug.transitionMs / 1000;
    if (this.upperTrack) {
      this.prevUpperTrack = {
        name: this.upperTrack.name,
        mask: this.upperTrack.mask,
        elapsed: this.upperTrack.elapsed,
        speed: this.upperTrack.speed,
        weight: 1.0,
        fadeRate: 1 / Math.max(0.08, fadeSec),
      };
    }
    const meta = CLIP_METADATA[name];
    const totalDur =
      durationSec !== undefined
        ? durationSec
        : repeat >= 50
        ? Infinity
        : (meta.defaultDurationSec * clamp(repeat, 1, 10)) / speed;

    this.upperTrack = {
      token: this.nextToken++,
      name,
      mask: "upper",
      elapsed: 0,
      durationSec: totalDur,
      clipPeriod: meta.defaultDurationSec,
      speed,
      loop: meta.loop || repeat > 1,
      fadeInSec: Math.min(fadeSec, Number.isFinite(totalDur) ? totalDur * 0.25 : fadeSec),
      fadeOutSec: Math.min(fadeSec * 1.15, Number.isFinite(totalDur) ? totalDur * 0.28 : fadeSec),
      onComplete,
    };
    if (this.state === "IDLE" || this.state === "LISTENING") {
      this.state = name === "Celebrate" || name === "TaskCompleted" ? "CELEBRATING" : "GESTURING";
    }
  }

  private stopUpperGesture() {
    if (this.upperTrack) {
      this.prevUpperTrack = {
        name: this.upperTrack.name,
        mask: this.upperTrack.mask,
        elapsed: this.upperTrack.elapsed,
        speed: this.upperTrack.speed,
        weight: 1.0,
        fadeRate: 1 / Math.max(0.12, this.debug.transitionMs / 1000),
      };
      this.upperTrack = null;
    }
  }

  private makeTrack(
    name: AnimationClipName,
    mask: BoneGroupMask,
    loop: boolean,
    durationSec?: number,
    speed = 1.0,
    onComplete?: () => void
  ): ActiveTrack {
    const meta = CLIP_METADATA[name];
    const totalDur =
      durationSec !== undefined ? durationSec : meta.loop && loop ? Infinity : meta.defaultDurationSec / speed;
    return {
      token: this.nextToken++,
      name,
      mask,
      elapsed: 0,
      durationSec: totalDur,
      clipPeriod: meta.defaultDurationSec,
      speed,
      loop,
      fadeInSec: this.debug.transitionMs / 1000,
      fadeOutSec: this.debug.transitionMs / 1000,
      onComplete,
    };
  }

  private transitionBase(
    name: AnimationClipName,
    loop: boolean,
    durationSec: number | undefined,
    speed: number,
    fadeSec: number,
    onComplete?: () => void
  ) {
    if (this.baseTrack && this.baseTrack.name !== name) {
      this.prevBaseTrack = {
        name: this.baseTrack.name,
        mask: this.baseTrack.mask,
        elapsed: this.baseTrack.elapsed,
        speed: this.baseTrack.speed,
        weight: 1.0,
        fadeRate: 1 / Math.max(0.08, fadeSec),
      };
    }
    this.baseTrack = this.makeTrack(name, "full", loop, durationSec, speed, onComplete);
    this.baseTrack.fadeInSec = fadeSec;
  }

  private advanceQueueInternal(): number {
    if (this.clipQueue.length === 0) {
      this.walkTargetX = null;
      this.transitionBase(
        this.liveState === "listening" ? "Listening" : "IdleRelaxed",
        true,
        undefined,
        1.0,
        this.debug.transitionMs / 1000
      );
      this.state = this.liveState === "speaking" ? "SPEAKING" : this.liveState === "listening" ? "LISTENING" : "IDLE";
      if (this.targetExpression === "cheerful" && !this.upperTrack) {
        this.setExpression("happy", 0.72);
      }
      return 0;
    }
    const next = this.clipQueue.shift()!;
    const meta = CLIP_METADATA[next.name];
    const speed = next.speed ?? 1.0;
    const isJump = next.name.startsWith("Jump");
    this.transitionBase(
      next.name,
      false,
      meta.defaultDurationSec / speed,
      speed,
      isJump ? 0.09 : this.debug.transitionMs / 1000,
      next.onComplete
    );
    this.state = isJump ? "JUMPING" : this.state;
    return this.baseTrack.token;
  }

  /** Step entire 6-layer rig animation by delta seconds (60fps frame-rate independent). */
  public update(dtSec: number, reducedMotion: boolean): { pose: BonePose; facial: FacialState; worldX: number } {
    const dt = clamp(dtSec, 0.001, 0.05);
    const dtMs = dt * 1000;
    const mScale = reducedMotion ? 0.2 : 1.0;

    if (this.interruptTimer > 0) {
      this.interruptTimer = Math.max(0, this.interruptTimer - dt);
      if (this.interruptTimer === 0 && this.state === "INTERRUPTED") {
        this.state = this.liveState === "listening" ? "LISTENING" : "IDLE";
        this.setExpression("calm", 0.75);
      }
    }

    // ── Layer 5: Real-Time Audio Lip-Sync (computed first so Speaking upper gestures co-articulate!) ──
    this.updateLipSync(dtMs);

    // ── Layer 1: Base Track Update + Root Motion + Idle Variation ──
    this.baseTrack.elapsed += dt * this.baseTrack.speed;

    // Auto-advance base non-looping / timed clip
    if (Number.isFinite(this.baseTrack.durationSec) && this.baseTrack.elapsed >= this.baseTrack.durationSec) {
      const doneCb = this.baseTrack.onComplete;
      doneCb?.();
      this.advanceQueueInternal();
    }

    // Controlled natural idle cycling so she shifts weight, looks around, breathes softly without robotic loop
    if (this.state === "IDLE" && IDLE_CLIPS.includes(this.baseTrack.name) && !this.upperTrack) {
      this.idleRotateTimer -= dt;
      if (this.idleRotateTimer <= 0) {
        this.idleRotateTimer = 6.5 + Math.random() * 6.5;
        this.idleIndex = (this.idleIndex + 1 + Math.floor(Math.random() * 2)) % IDLE_CLIPS.length;
        const pick = IDLE_CLIPS[this.idleIndex];
        this.transitionBase(pick, CLIP_METADATA[pick].loop, undefined, 1.0, 0.38);
      }
    }

    // Root Motion synced with WalkLeft / WalkRight + smooth stop on target!
    if (this.baseTrack.name === "WalkLeft" || this.baseTrack.name === "WalkRight") {
      const vel = (CLIP_METADATA[this.baseTrack.name].rootVelocityX ?? 0) * this.baseTrack.speed;
      // Foot-push stride modulation prevents uniform robotic slide!
      const stridePulse = 0.62 + 0.55 * Math.abs(Math.sin((this.baseTrack.elapsed / this.baseTrack.clipPeriod) * Math.PI * 2));
      this.worldX = clamp(this.worldX + vel * stridePulse * dt, -300, 300);

      if (this.walkTargetX !== null) {
        const rem = this.walkTargetX - this.worldX;
        if ((vel < 0 && rem >= -6) || (vel > 0 && rem <= 6)) {
          this.worldX = this.walkTargetX;
          this.walkTargetX = null;
          this.transitionBase(
            this.liveState === "listening" ? "Listening" : "IdleRelaxed",
            true,
            undefined,
            1.0,
            this.debug.transitionMs / 1000
          );
          this.state = this.liveState === "speaking" ? "SPEAKING" : this.liveState === "listening" ? "LISTENING" : "IDLE";
        }
      }
    }

    let basePose = evaluateAnimationClip(
      this.baseTrack.name,
      this.baseTrack.elapsed,
      this.manifest,
      this.smoothEnergy
    );

    // Crossfade previous base clip out smoothly
    if (this.prevBaseTrack) {
      this.prevBaseTrack.elapsed += dt * this.prevBaseTrack.speed;
      this.prevBaseTrack.weight -= this.prevBaseTrack.fadeRate * dt;
      if (this.prevBaseTrack.weight <= 0) {
        this.prevBaseTrack = null;
      } else {
        const oldPose = evaluateAnimationClip(
          this.prevBaseTrack.name,
          this.prevBaseTrack.elapsed,
          this.manifest,
          this.smoothEnergy
        );
        basePose = blendBonePoses(basePose, oldPose, smoothstep(this.prevBaseTrack.weight), "full");
      }
    }

    // ── Layer 2: Upper-Body Gestures with Smooth In/Out Envelope & Bone Mask ──
    let finalPose = { ...basePose };
    if (this.upperTrack) {
      this.upperTrack.elapsed += dt * this.upperTrack.speed;
      if (Number.isFinite(this.upperTrack.durationSec) && this.upperTrack.elapsed >= this.upperTrack.durationSec) {
        const cb = this.upperTrack.onComplete;
        this.upperTrack = null;
        if (this.state === "GESTURING" || this.state === "CELEBRATING") {
          this.state = this.liveState === "speaking" ? "SPEAKING" : this.liveState === "listening" ? "LISTENING" : "IDLE";
        }
        cb?.();
      }
    }

    if (this.upperTrack) {
      const ut = this.upperTrack;
      let env = 1.0;
      if (ut.elapsed < ut.fadeInSec) {
        env = smoothstep(ut.elapsed / Math.max(0.04, ut.fadeInSec));
      } else if (Number.isFinite(ut.durationSec) && ut.elapsed > ut.durationSec - ut.fadeOutSec) {
        env = smoothstep((ut.durationSec - ut.elapsed) / Math.max(0.04, ut.fadeOutSec));
      }
      const gestPose = evaluateAnimationClip(ut.name, ut.elapsed, this.manifest, this.smoothEnergy);
      finalPose = blendBonePoses(finalPose, gestPose, env, ut.mask);
    }

    if (this.prevUpperTrack) {
      this.prevUpperTrack.elapsed += dt * this.prevUpperTrack.speed;
      this.prevUpperTrack.weight -= this.prevUpperTrack.fadeRate * dt;
      if (this.prevUpperTrack.weight <= 0) {
        this.prevUpperTrack = null;
      } else {
        const prevG = evaluateAnimationClip(
          this.prevUpperTrack.name,
          this.prevUpperTrack.elapsed,
          this.manifest,
          this.smoothEnergy
        );
        finalPose = blendBonePoses(
          finalPose,
          prevG,
          smoothstep(this.prevUpperTrack.weight) * 0.85,
          this.prevUpperTrack.mask
        );
      }
    }

    // Apply reduced motion attenuation cleanly around neutral rest
    if (mScale < 0.99) {
      finalPose = blendBonePoses(createNeutralBonePose(), finalPose, mScale, "full");
    }

    // ── Layer 3: Eye Gaze & Head-Follow Micro Look ──
    this.updateGazeAndHeadFollow(dt, finalPose, mScale);

    // ── Layer 4: Facial Expression Crossfade & Irregular Blinking ──
    this.updateExpressionsAndBlink(dt);

    // ── Layer 6: Hair, Skirt & Tie Secondary Spring Physics ──
    this.updateSecondaryPhysics(dt, finalPose, mScale);

    // Apply clamped anatomical joint limits after all blending
    finalPose = applyJointLimits(finalPose, this.manifest);

    return {
      pose: finalPose,
      facial: { ...this.facialCur },
      worldX: this.worldX + finalPose.rootXOffset,
    };
  }

  private updateGazeAndHeadFollow(dt: number, pose: BonePose, mScale: number) {
    this.autoGlance.timer -= dt;
    if (this.autoGlance.timer <= 0) {
      this.autoGlance.timer = 2.8 + Math.random() * 4.2;
      this.autoGlance.x = (Math.random() - 0.5) * 0.45;
      this.autoGlance.y = (Math.random() - 0.5) * 0.28;
    }

    let gx = 0;
    let gy = 0;
    if (this.manualGaze) {
      gx = this.manualGaze.x;
      gy = this.manualGaze.y;
    } else if (this.debug.pointerTracking && this.pointerGaze) {
      gx = this.pointerGaze.x;
      gy = this.pointerGaze.y;
    } else if (this.state === "THINKING" || this.targetExpression === "thinking") {
      gx = 0.62;
      gy = -0.42;
    } else if (this.state === "WALKING") {
      gx = this.facingDir * 0.45;
      gy = -0.05;
    } else {
      gx = this.autoGlance.x;
      gy = this.autoGlance.y;
    }

    const gk = clamp(dt * 10.5, 0.05, 0.45);
    this.facialCur.gazeX = lerp(this.facialCur.gazeX, gx, gk);
    this.facialCur.gazeY = lerp(this.facialCur.gazeY, gy, gk);

    // Subtle additive head-follow toward pointer (only when not turning strongly in walk/shake)
    if (this.state === "IDLE" || this.state === "LISTENING" || this.state === "SPEAKING") {
      pose.headRot += this.facialCur.gazeX * 0.048 * mScale;
      pose.neckRot += this.facialCur.gazeX * 0.018 * mScale;
      pose.headY += this.facialCur.gazeY * 2.5 * mScale;
    }
  }

  private updateExpressionsAndBlink(dt: number) {
    // Irregular natural blinking
    if (!this.blink.active) {
      this.blink.timer -= dt;
      if (this.blink.timer <= 0) {
        this.blink.active = true;
        this.blink.closing = true;
        this.blink.progress = 0;
        const baseFreq = Math.max(1.2, this.debug.blinkFrequencySec);
        this.blink.timer = baseFreq * (0.65 + Math.random() * 0.85);
      }
    } else {
      const halfDurSec = Math.max(0.05, this.debug.blinkDurationMs / 1000 / 2);
      const speed = 1 / halfDurSec;
      if (this.blink.closing) {
        this.blink.progress += dt * speed;
        if (this.blink.progress >= 1) {
          this.blink.progress = 1;
          this.blink.closing = false;
        }
      } else {
        this.blink.progress -= dt * speed;
        if (this.blink.progress <= 0) {
          this.blink.progress = 0;
          this.blink.active = false;
        }
      }
    }

    // Resolve contextual expression blend smoothly
    const prof = EXPRESSION_PROFILES[this.targetExpression];
    const baseOpen = lerp(1.0, prof.eyeOpen, this.expressionIntensity);
    const ek = clamp(dt * 8.5, 0.05, 0.4);

    const openTarget = Math.max(0, baseOpen * (1 - this.blink.progress));
    this.facialCur.leftEyeOpen = openTarget;
    this.facialCur.rightEyeOpen = openTarget;

    this.facialCur.browLHeight = lerp(this.facialCur.browLHeight, prof.browLY * this.expressionIntensity, ek);
    this.facialCur.browRHeight = lerp(this.facialCur.browRHeight, prof.browRY * this.expressionIntensity, ek);
    this.facialCur.browLAngle = lerp(this.facialCur.browLAngle, prof.browLRot * this.expressionIntensity, ek);
    this.facialCur.browRAngle = lerp(this.facialCur.browRAngle, prof.browRRot * this.expressionIntensity, ek);
    this.facialCur.smileIntensity = lerp(this.facialCur.smileIntensity, prof.smile * this.expressionIntensity, ek);
    this.facialCur.blushIntensity = lerp(this.facialCur.blushIntensity, prof.blush * this.expressionIntensity, ek);
  }

  private updateLipSync(dtMs: number) {
    // Allow developer manual override testing
    if (this.debug.manualMouthOpen !== null) {
      const mo = clamp(this.debug.manualMouthOpen, 0, 1);
      this.facialCur.mouthOpen = mo;
      this.facialCur.viseme =
        this.manualVisemeOverride ??
        (mo < 0.05 ? "neutral" : mo < 0.3 ? "I" : mo < 0.65 ? "E" : "A");
      this.smoothEnergy = mo;
      return;
    }
    if (this.manualVisemeOverride) {
      this.facialCur.viseme = this.manualVisemeOverride;
      this.facialCur.mouthOpen = this.manualVisemeOverride === "neutral" || this.manualVisemeOverride === "smile" ? 0 : 0.7;
      return;
    }

    const analyser = this.session?.outputAnalyser;
    let rawRms = 0;
    let lowE = 0;
    let midE = 0;
    let highE = 0;

    if (analyser && this.liveState === "speaking" && this.interruptTimer <= 0) {
      const len = analyser.frequencyBinCount;
      if (!this.freqBuf || this.freqBuf.length !== len) {
        this.freqBuf = new Uint8Array(new ArrayBuffer(len));
        this.timeBuf = new Uint8Array(new ArrayBuffer(len));
      }
      analyser.getByteFrequencyData(this.freqBuf);
      analyser.getByteTimeDomainData(this.timeBuf!);

      let sumSq = 0;
      for (let i = 0; i < len; i++) {
        const v = (this.timeBuf![i] - 128) / 128;
        sumSq += v * v;
      }
      rawRms = Math.sqrt(sumSq / len) * 4.6 * this.debug.mouthSensitivity;
      rawRms = clamp(rawRms, 0, 1);

      for (let i = 2; i < Math.min(10, len); i++) lowE += this.freqBuf[i];
      for (let i = 10; i < Math.min(26, len); i++) midE += this.freqBuf[i];
      for (let i = 26; i < Math.min(54, len); i++) highE += this.freqBuf[i];
      lowE /= 8 * 255;
      midE /= 16 * 255;
      highE /= 28 * 255;
    }

    // Attack / release asymmetric envelope smoothing for lifelike syllable opening/closing
    const rate = rawRms > this.smoothEnergy ? 0.58 : this.liveState === "speaking" ? 0.34 : 0.72;
    this.smoothEnergy = lerp(this.smoothEnergy, rawRms, rate);
    if (rawRms < 0.01 && this.smoothEnergy < 0.065) {
      this.smoothEnergy = 0;
    }

    const SILENCE_THRESH = 0.055;
    this.visemeHoldMs -= dtMs;

    if (this.smoothEnergy > SILENCE_THRESH) {
      this.silenceElapsedMs = 0;
      if (this.visemeHoldMs <= 0) {
        const hint = this.extractTailVowelHint();
        let vis: MouthVisemeName = "A";
        if (this.smoothEnergy < 0.11) {
          vis = highE > lowE * 1.15 ? "FV" : "MBP";
        } else if (lowE > midE * 1.18 && lowE > highE * 1.35) {
          vis = hint === "U" ? "U" : this.smoothEnergy > 0.44 ? "A" : "O";
        } else if (midE >= lowE && highE > 0.14) {
          vis = hint === "I" ? "I" : "E";
        } else if (highE > midE * 1.25) {
          vis = "I";
        } else {
          vis = hint ?? (this.smoothEnergy > 0.36 ? "A" : "E");
        }
        this.activeViseme = vis;
        this.visemeHoldMs = 74;
      }
      this.facialCur.mouthOpen = clamp((this.smoothEnergy - SILENCE_THRESH) * 1.25, 0, 1);
      this.facialCur.mouthWidth = this.activeViseme === "O" || this.activeViseme === "U" ? 0.94 : 1.0 + this.smoothEnergy * 0.05;
      this.facialCur.viseme = this.activeViseme;
    } else {
      // Strictly closed during silence — zero continuous mouth oscillation!
      this.silenceElapsedMs += dtMs;
      this.facialCur.mouthOpen = lerp(this.facialCur.mouthOpen, 0, 0.35);
      this.facialCur.mouthWidth = lerp(this.facialCur.mouthWidth, 1.0, 0.25);

      if (this.targetExpression === "surprised" || this.interruptTimer > 0.18) {
        this.activeViseme = this.targetExpression === "surprised" ? "O" : "neutral";
      } else if (
        this.facialCur.smileIntensity > 0.35 &&
        this.targetExpression !== "thinking" &&
        this.targetExpression !== "concerned" &&
        this.targetExpression !== "confused"
      ) {
        this.activeViseme = "smile";
      } else {
        this.activeViseme = "neutral";
      }
      this.facialCur.viseme = this.activeViseme;
    }
  }

  private extractTailVowelHint(): MouthVisemeName | null {
    if (!this.modelText) return null;
    const tail = this.modelText.slice(-10).toLowerCase();
    for (let i = tail.length - 1; i >= 0; i--) {
      const c = tail[i];
      if (c === "a") return "A";
      if (c === "e") return "E";
      if (c === "i" || c === "y") return "I";
      if (c === "o") return "O";
      if (c === "u") return "U";
      if (c === "m" || c === "b" || c === "p") return "MBP";
      if (c === "f" || c === "v") return "FV";
    }
    return null;
  }

  private updateSecondaryPhysics(dt: number, pose: BonePose, mScale: number) {
    const curX = this.worldX + pose.rootXOffset;
    const curY = pose.rootYOffset + pose.pelvisY;
    const vx = clamp((curX - this.physics.prevWorldX) / Math.max(dt, 0.008), -900, 900);
    const vy = clamp((curY - this.physics.prevRootY) / Math.max(dt, 0.008), -900, 900);
    this.physics.prevWorldX = curX;
    this.physics.prevRootY = curY;

    const stiff = this.debug.hairStiffness;
    const damp = this.debug.hairDamping;

    // Hair spring responds to horizontal travel drag, head tilt inertia & landing acceleration
    const targetHair = clamp((-vx * 0.00055 + pose.headRot * 0.65) * mScale, -0.28, 0.28);
    const hairAcc = (targetHair - this.physics.hairAngle) * stiff - this.physics.hairVel * damp;
    this.physics.hairVel += hairAcc * dt;
    this.physics.hairAngle = clamp(this.physics.hairAngle + this.physics.hairVel * dt, -0.35, 0.35);

    // Skirt lags hips + travel speed cleanly
    const targetSkirt = clamp((-vx * 0.0004 + pose.skirtSway + Math.abs(vy) * 0.00008) * mScale, -0.22, 0.22);
    const skAcc = (targetSkirt - this.physics.skirtLag) * (stiff * 0.85) - this.physics.skirtVel * (damp * 1.1);
    this.physics.skirtVel += skAcc * dt;
    this.physics.skirtLag = clamp(this.physics.skirtLag + this.physics.skirtVel * dt, -0.25, 0.25);

    // Necktie lags torso twist & jumping velocity (clamped tightly to prevent chest clipping!)
    const targetTie = clamp((-pose.spineRot * 0.9 - vx * 0.00035 + pose.tieRot) * mScale, -0.22, 0.22);
    const tieAcc = (targetTie - this.physics.tieAngle) * (stiff * 1.2) - this.physics.tieVel * (damp * 1.15);
    this.physics.tieVel += tieAcc * dt;
    this.physics.tieAngle = clamp(this.physics.tieAngle + this.physics.tieVel * dt, -0.24, 0.24);

    // Vertical impulse (e.g. jump peak lift tilts loose hair tips UP as she falls!)
    this.physics.verticalLag = lerp(this.physics.verticalLag, clamp(vy * 0.015 * mScale, -16, 16), clamp(dt * 8, 0.05, 0.5));
  }

  public getState(): AnimationStateName {
    return this.state;
  }
  public getBaseClip(): AnimationClipName {
    return this.baseTrack.name;
  }
  public getUpperClip(): AnimationClipName | null {
    return this.upperTrack?.name ?? null;
  }
  public getExpression(): { name: FacialExpressionName; intensity: number } {
    return { name: this.targetExpression, intensity: this.expressionIntensity };
  }
  public getWorldX(): number {
    return this.worldX;
  }
  public getFacingDir(): number {
    return this.facingDir;
  }
  public getSmoothEnergy(): number {
    return this.smoothEnergy;
  }
  public getBlinkProgress(): number {
    return this.blink.progress;
  }
}
