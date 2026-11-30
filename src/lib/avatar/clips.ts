import {
  type AnimationClipName,
  type BonePose,
  type RigManifest,
  createNeutralBonePose,
} from "./types";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

export function easeOutCubic(t: number): number {
  const x = clamp(t, 0, 1);
  return 1 - Math.pow(1 - x, 3);
}

export function easeInOutSine(t: number): number {
  return -(Math.cos(Math.PI * clamp(t, 0, 1)) - 1) / 2;
}

function normAngle(rad: number): number {
  let a = rad;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export interface ClipMetadata {
  name: AnimationClipName;
  defaultDurationSec: number;
  loop: boolean;
  rootVelocityX?: number; // manifest units / sec during active clip if root motion drives horizontal travel
}

export const CLIP_METADATA: Record<AnimationClipName, ClipMetadata> = {
  IdleRelaxed: { name: "IdleRelaxed", defaultDurationSec: 5.5, loop: true },
  IdleBreathing: { name: "IdleBreathing", defaultDurationSec: 4.4, loop: true },
  IdleLookAround: { name: "IdleLookAround", defaultDurationSec: 4.8, loop: true },
  IdleStretch: { name: "IdleStretch", defaultDurationSec: 3.6, loop: false },
  IdleWeightShift: { name: "IdleWeightShift", defaultDurationSec: 4.6, loop: true },

  WalkLeft: { name: "WalkLeft", defaultDurationSec: 0.92, loop: true, rootVelocityX: -145 },
  WalkRight: { name: "WalkRight", defaultDurationSec: 0.92, loop: true, rootVelocityX: 145 },
  WalkInPlace: { name: "WalkInPlace", defaultDurationSec: 0.92, loop: true },
  Run: { name: "Run", defaultDurationSec: 0.64, loop: true },
  TurnLeft: { name: "TurnLeft", defaultDurationSec: 0.75, loop: false },
  TurnRight: { name: "TurnRight", defaultDurationSec: 0.75, loop: false },
  JumpStart: { name: "JumpStart", defaultDurationSec: 0.24, loop: false },
  JumpAirborne: { name: "JumpAirborne", defaultDurationSec: 0.44, loop: false },
  JumpLand: { name: "JumpLand", defaultDurationSec: 0.28, loop: false },

  Wave: { name: "Wave", defaultDurationSec: 2.1, loop: false },
  NodYes: { name: "NodYes", defaultDurationSec: 1.35, loop: false },
  ShakeHeadNo: { name: "ShakeHeadNo", defaultDurationSec: 1.4, loop: false },
  Clap: { name: "Clap", defaultDurationSec: 1.75, loop: false },
  PointLeft: { name: "PointLeft", defaultDurationSec: 1.85, loop: false },
  PointRight: { name: "PointRight", defaultDurationSec: 1.85, loop: false },
  ThumbsUp: { name: "ThumbsUp", defaultDurationSec: 1.8, loop: false },
  Explain: { name: "Explain", defaultDurationSec: 2.4, loop: true },
  Celebrate: { name: "Celebrate", defaultDurationSec: 2.2, loop: false },
  Bow: { name: "Bow", defaultDurationSec: 2.0, loop: false },
  Shrug: { name: "Shrug", defaultDurationSec: 1.65, loop: false },

  DanceBasic: { name: "DanceBasic", defaultDurationSec: 2.0, loop: true },
  DanceHappy: { name: "DanceHappy", defaultDurationSec: 2.0, loop: true },
  DanceSideStep: { name: "DanceSideStep", defaultDurationSec: 2.0, loop: true },
  DanceArmsAndFeet: { name: "DanceArmsAndFeet", defaultDurationSec: 2.0, loop: true },
  DanceFreestyle: { name: "DanceFreestyle", defaultDurationSec: 4.0, loop: true },

  Listening: { name: "Listening", defaultDurationSec: 3.6, loop: true },
  Thinking: { name: "Thinking", defaultDurationSec: 3.4, loop: true },
  Speaking: { name: "Speaking", defaultDurationSec: 2.6, loop: true },
  Curious: { name: "Curious", defaultDurationSec: 3.0, loop: true },
  Surprised: { name: "Surprised", defaultDurationSec: 1.5, loop: false },
  Greeting: { name: "Greeting", defaultDurationSec: 2.1, loop: false },
  Focused: { name: "Focused", defaultDurationSec: 3.2, loop: true },
  TaskCompleted: { name: "TaskCompleted", defaultDurationSec: 1.7, loop: false },
  TaskFailed: { name: "TaskFailed", defaultDurationSec: 1.8, loop: false },
};

export interface KeyframeNode {
  t: number; // 0..1 normalized
  pose: Partial<BonePose>;
}

/** Smooth Catmull/Cubic-eased keyframe interpolation across normalized clip phase 0..1. */
function evalKeyframes(keyframes: KeyframeNode[], phase: number): BonePose {
  const p = clamp(phase, 0, 1);
  let k0 = keyframes[0];
  let k1 = keyframes[keyframes.length - 1];
  for (let i = 0; i < keyframes.length - 1; i++) {
    if (p >= keyframes[i].t && p <= keyframes[i + 1].t) {
      k0 = keyframes[i];
      k1 = keyframes[i + 1];
      break;
    }
  }
  const span = Math.max(1e-4, k1.t - k0.t);
  const u = smoothstep((p - k0.t) / span);
  const out = createNeutralBonePose();

  const keys = Object.keys(out) as (keyof BonePose)[];
  for (const key of keys) {
    const base = out[key];
    const v0 = k0.pose[key] ?? base;
    const v1 = k1.pose[key] ?? base;
    out[key] = lerp(v0, v1, u);
  }
  return out;
}

/** Two-bone analytical IK solver calibrated from exact manifest skeleton rest vectors. */
export function solveTwoBoneIK(
  origin: [number, number],
  midRest: [number, number],
  endRest: [number, number],
  targetWorld: [number, number],
  bendDir: 1 | -1
): { upperRot: number; lowerRot: number } {
  const v1x = midRest[0] - origin[0];
  const v1y = midRest[1] - origin[1];
  const v2x = endRest[0] - midRest[0];
  const v2y = endRest[1] - midRest[1];

  const L1 = Math.max(10, Math.hypot(v1x, v1y));
  const L2 = Math.max(10, Math.hypot(v2x, v2y));
  const restA1 = Math.atan2(v1y, v1x);
  const restA2 = Math.atan2(v2y, v2x);

  const tx = targetWorld[0] - origin[0];
  const ty = targetWorld[1] - origin[1];
  const minD = Math.abs(L1 - L2) + 4;
  const maxD = L1 + L2 - 2;
  const d = clamp(Math.hypot(tx, ty), minD, maxD);
  const targetAngle = Math.atan2(ty, tx);

  const cosA = clamp((L1 * L1 + d * d - L2 * L2) / (2 * L1 * d), -1, 1);
  const alpha = Math.acos(cosA);
  const cosB = clamp((L1 * L1 + L2 * L2 - d * d) / (2 * L1 * L2), -1, 1);
  const interior = Math.acos(cosB);

  const desiredWorld1 = targetAngle + bendDir * alpha;
  const desiredWorld2 = desiredWorld1 - bendDir * (Math.PI - interior);

  const upperRot = normAngle(desiredWorld1 - restA1);
  const lowerRot = normAngle(desiredWorld2 - restA2 - upperRot);
  return { upperRot, lowerRot };
}

/** Clamp all joint rotations to anatomical limits declared in rig_manifest.json. */
export function applyJointLimits(pose: BonePose, manifest: RigManifest | null): BonePose {
  const lim = manifest?.jointLimitsDeg;
  if (!lim) return pose;
  const degLimit = (val: number, key: string): number => {
    const pair = lim[key];
    if (!pair) return val;
    return clamp(val, (pair[0] * Math.PI) / 180, (pair[1] * Math.PI) / 180);
  };
  pose.spineRot = degLimit(pose.spineRot, "spine");
  pose.chestRot = degLimit(pose.chestRot, "chest");
  pose.neckRot = degLimit(pose.neckRot, "neck");
  pose.headRot = degLimit(pose.headRot, "head");
  pose.shoulderL = degLimit(pose.shoulderL, "shoulder_l");
  pose.elbowL = degLimit(pose.elbowL, "elbow_l");
  pose.wristL = degLimit(pose.wristL, "wrist_l");
  pose.shoulderR = degLimit(pose.shoulderR, "shoulder_r");
  pose.elbowR = degLimit(pose.elbowR, "elbow_r");
  pose.wristR = degLimit(pose.wristR, "wrist_r");
  pose.hipL = degLimit(pose.hipL, "hip_l");
  pose.kneeL = degLimit(pose.kneeL, "knee_l");
  pose.ankleL = degLimit(pose.ankleL, "ankle_l");
  pose.hipR = degLimit(pose.hipR, "hip_r");
  pose.kneeR = degLimit(pose.kneeR, "knee_r");
  pose.ankleR = degLimit(pose.ankleR, "ankle_r");
  return pose;
}

/** Blend pose A toward pose B by normalized weight w (0..1), optionally applying a bone group mask. */
export function blendBonePoses(
  base: BonePose,
  target: BonePose,
  w: number,
  mask: "full" | "upper" | "head" = "full"
): BonePose {
  const weight = clamp(w, 0, 1);
  if (weight <= 0) return { ...base };
  const out = { ...base };

  const applyField = (k: keyof BonePose) => {
    out[k] = lerp(base[k], target[k], weight);
  };

  if (mask === "full") {
    for (const k of Object.keys(out) as (keyof BonePose)[]) {
      applyField(k);
    }
    return out;
  }

  if (mask === "upper") {
    const upperFields: (keyof BonePose)[] = [
      "spineRot",
      "chestRot",
      "neckRot",
      "headRot",
      "headY",
      "shoulderL",
      "elbowL",
      "wristL",
      "handOpenL",
      "handFoldL",
      "shoulderR",
      "elbowR",
      "wristR",
      "handOpenR",
      "handFoldR",
      "tieRot",
      "upperBodyTwist",
    ];
    for (const f of upperFields) applyField(f);
    return out;
  }

  // mask === "head"
  for (const f of ["neckRot", "headRot", "headY"] as (keyof BonePose)[]) {
    applyField(f);
  }
  return out;
}

/** Evaluate any animation clip at elapsed time (sec) using IK + keyframed curves. */
export function evaluateAnimationClip(
  clipName: AnimationClipName,
  elapsedSec: number,
  manifest: RigManifest | null,
  speechEnergy = 0
): BonePose {
  const meta = CLIP_METADATA[clipName];
  const dur = meta.defaultDurationSec;
  const rawPhase = meta.loop ? (elapsedSec % dur) / dur : clamp(elapsedSec / dur, 0, 1);
  const t = elapsedSec;
  const sk = manifest?.skeleton;

  // Helpers using calibrated manifest coordinates for exact IK poses
  const ikArmL = (tx: number, ty: number, bend: 1 | -1 = 1) =>
    sk
      ? solveTwoBoneIK(sk.shoulder_l, sk.elbow_l, sk.wrist_l, [tx, ty], bend)
      : { upperRot: 0, lowerRot: 0 };
  const ikArmR = (tx: number, ty: number, bend: 1 | -1 = -1) =>
    sk
      ? solveTwoBoneIK(sk.shoulder_r, sk.elbow_r, sk.wrist_r, [tx, ty], bend)
      : { upperRot: 0, lowerRot: 0 };

  switch (clipName) {
    // ───────────────────────────────────────────────────────────────
    // PHASE 3 — IDLE ANIMATIONS (subtle, natural, alive, non-repetitive)
    // ───────────────────────────────────────────────────────────────
    case "IdleRelaxed": {
      const b = Math.sin(t * 1.45);
      const s = Math.sin(t * 0.65);
      const p = createNeutralBonePose();
      p.pelvisY = b * -2.2;
      p.pelvisX = s * 3.5;
      p.pelvisRot = s * 0.012;
      p.spineRot = -s * 0.014;
      p.chestRot = b * 0.008;
      p.headRot = s * 0.022;
      p.headY = b * -1.4;
      p.shoulderL = 0.22 + b * 0.014;
      p.elbowL = 0.14 - Math.sin(t * 0.9) * 0.02;
      p.wristL = 0.14 + s * 0.025;
      p.shoulderR = -0.22 - b * 0.014;
      p.elbowR = -0.14 + Math.sin(t * 0.9 + 0.5) * 0.02;
      p.wristR = -0.14 + s * 0.025;
      p.skirtSway = s * 0.014;
      return applyJointLimits(p, manifest);
    }

    case "IdleBreathing": {
      const b = Math.sin(t * 1.65);
      const p = createNeutralBonePose();
      p.pelvisY = b * -3.5;
      p.chestRot = b * 0.015;
      p.neckRot = -b * 0.01;
      p.headY = b * -2.0;
      p.shoulderL = 0.21 + b * 0.018;
      p.elbowL = 0.15;
      p.shoulderR = -0.21 - b * 0.018;
      p.elbowR = -0.15;
      return applyJointLimits(p, manifest);
    }

    case "IdleLookAround": {
      const kf: KeyframeNode[] = [
        { t: 0, pose: { headRot: 0, neckRot: 0, spineRot: 0 } },
        { t: 0.22, pose: { headRot: -0.075, neckRot: -0.035, spineRot: -0.018, pelvisX: -4 } },
        { t: 0.45, pose: { headRot: -0.06, neckRot: -0.03, spineRot: -0.01 } },
        { t: 0.72, pose: { headRot: 0.08, neckRot: 0.035, spineRot: 0.02, pelvisX: 4 } },
        { t: 1.0, pose: { headRot: 0, neckRot: 0, spineRot: 0, pelvisX: 0 } },
      ];
      const p = evalKeyframes(kf, rawPhase);
      p.pelvisY = Math.sin(t * 1.5) * -2.0;
      return applyJointLimits(p, manifest);
    }

    case "IdleStretch": {
      // Gentle friendly shoulder/chest roll & subtle stretch, NOT wild full split
      const kf: KeyframeNode[] = [
        { t: 0, pose: createNeutralBonePose() },
        { t: 0.35, pose: { pelvisY: -5, chestRot: 0.02, headRot: -0.04, shoulderL: -0.18, elbowL: -0.35, shoulderR: 0.18, elbowR: 0.35, handOpenL: 0.5, handOpenR: 0.5 } },
        { t: 0.65, pose: { pelvisY: -7, chestRot: 0.03, headRot: 0.03, shoulderL: -0.25, elbowL: -0.45, shoulderR: 0.25, elbowR: 0.45, handOpenL: 0.7, handOpenR: 0.7 } },
        { t: 1.0, pose: createNeutralBonePose() },
      ];
      return applyJointLimits(evalKeyframes(kf, rawPhase), manifest);
    }

    case "IdleWeightShift": {
      const kf: KeyframeNode[] = [
        { t: 0, pose: createNeutralBonePose() },
        { t: 0.32, pose: { pelvisX: -14, pelvisY: 5, pelvisRot: 0.028, spineRot: -0.035, headRot: 0.03, hipL: -0.06, kneeL: 0.08, legScaleL: 0.96, footRotL: 0.04, shoulderL: 0.24, elbowL: 0.12, skirtSway: -0.03 } },
        { t: 0.55, pose: { pelvisX: 0, pelvisY: 0 } },
        { t: 0.82, pose: { pelvisX: 14, pelvisY: 5, pelvisRot: -0.028, spineRot: 0.035, headRot: -0.03, hipR: 0.06, kneeR: -0.08, legScaleR: 0.96, footRotR: -0.04, shoulderR: -0.24, elbowR: -0.12, skirtSway: 0.03 } },
        { t: 1.0, pose: createNeutralBonePose() },
      ];
      return applyJointLimits(evalKeyframes(kf, rawPhase), manifest);
    }

    // ───────────────────────────────────────────────────────────────
    // PHASE 7 — WALKING, RUNNING, TURNING (Stylized Front-2.5D IK Gait)
    // ───────────────────────────────────────────────────────────────
    case "WalkLeft":
    case "WalkRight":
    case "WalkInPlace": {
      const dir = clipName === "WalkLeft" ? -1 : clipName === "WalkRight" ? 1 : 0;
      const wPhase = rawPhase * Math.PI * 2;
      const stepL = Math.sin(wPhase); // > 0 => left leg pushes forward/lifted
      const stepR = -stepL;           // alternating opposite stride!
      const liftL = Math.max(0, stepL);
      const liftR = Math.max(0, stepR);

      // Weight drops twice per gait cycle on foot plant (double-frequency vertical bounce!)
      const doubleStep = -Math.abs(Math.sin(wPhase)) * 11 + 4;
      const hipShiftX = Math.cos(wPhase) * 14 + dir * 8;

      const p = createNeutralBonePose();
      p.rootScaleX = dir === 0 ? 1.0 : lerp(1.0, 0.94, 1); // subtle 3/4 walk angle turn
      p.pelvisX = hipShiftX;
      p.pelvisY = doubleStep;
      p.pelvisRot = stepL * 0.038 + dir * 0.025;
      p.spineRot = -stepL * 0.045 + dir * 0.03;
      p.chestRot = -stepL * 0.025;
      p.neckRot = stepL * 0.02;
      p.headRot = -stepL * 0.018 + dir * 0.025; // natural head stabilization looking toward travel!
      p.headY = doubleStep * 0.22;

      // Stride legs with foreshortened lifting knee + grounded standing leg (zero foot-float!)
      p.hipL = dir * 0.045 + liftL * -0.08 + stepL * 0.04;
      p.kneeL = liftL * 0.22;
      p.legScaleL = 1.0 - liftL * 0.085;
      p.ankleL = -liftL * 0.14;
      p.footRotL = -liftL * 0.12 + dir * 0.08;

      p.hipR = dir * 0.045 + liftR * 0.08 + stepR * 0.04;
      p.kneeR = -liftR * 0.22;
      p.legScaleR = 1.0 - liftR * 0.085;
      p.ankleR = liftR * 0.14;
      p.footRotR = liftR * 0.12 + dir * 0.08;

      // Coordinated OPPOSITE arm swing (Left leg steps -> Right arm swings forward!)
      p.shoulderL = 0.21 - stepL * 0.15 - dir * 0.03;
      p.elbowL = 0.08 - liftR * 0.16;
      p.wristL = 0.12 + stepR * 0.08;
      p.handOpenL = 0.05;
      p.handFoldL = 0.58;

      p.shoulderR = -0.21 - stepR * 0.15 - dir * 0.03;
      p.elbowR = -0.08 + liftL * 0.16;
      p.wristR = -0.12 - stepL * 0.08;
      p.handOpenR = 0.05;
      p.handFoldR = 0.58;

      p.tieRot = -p.spineRot * 1.4 - dir * 0.04;
      p.skirtSway = -p.pelvisRot * 1.5 - dir * 0.04;
      return applyJointLimits(p, manifest);
    }

    case "Run": {
      const wPhase = rawPhase * Math.PI * 2;
      const s = Math.sin(wPhase);
      const liftL = Math.max(0, s);
      const liftR = Math.max(0, -s);
      const bounceY = -Math.abs(Math.sin(wPhase)) * 24 + 8;

      const p = createNeutralBonePose();
      p.pelvisY = bounceY;
      p.pelvisX = Math.cos(wPhase) * 16;
      p.pelvisRot = s * 0.055;
      p.spineRot = -s * 0.065;
      p.chestRot = 0.03;
      p.headRot = -s * 0.025;
      p.headY = bounceY * 0.28;

      p.hipL = -liftL * 0.14;
      p.kneeL = liftL * 0.42;
      p.legScaleL = 1.0 - liftL * 0.15;
      p.ankleL = -liftL * 0.22;

      p.hipR = liftR * 0.14;
      p.kneeR = -liftR * 0.42;
      p.legScaleR = 1.0 - liftR * 0.15;
      p.ankleR = liftR * 0.22;

      // Active bent running arms
      p.shoulderL = 0.12 - s * 0.28;
      p.elbowL = -0.58 - liftR * 0.35;
      p.handOpenL = 0.0;
      p.handFoldL = 0.72;

      p.shoulderR = -0.12 - s * 0.28;
      p.elbowR = 0.58 + liftL * 0.35;
      p.handOpenR = 0.0;
      p.handFoldR = 0.72;

      p.tieRot = Math.cos(wPhase) * 0.12;
      p.skirtSway = -s * 0.09;
      return applyJointLimits(p, manifest);
    }

    case "TurnLeft":
    case "TurnRight": {
      const sign = clipName === "TurnLeft" ? -1 : 1;
      const kf: KeyframeNode[] = [
        { t: 0, pose: createNeutralBonePose() },
        { t: 0.35, pose: { rootScaleX: 0.82, pelvisRot: sign * 0.05, headRot: sign * 0.14, spineRot: sign * 0.06, hipL: -0.05, kneeL: 0.08, legScaleL: 0.95, shoulderL: 0.1, elbowL: -0.25 } },
        { t: 0.7, pose: { rootScaleX: 0.88, pelvisRot: sign * 0.04, headRot: sign * 0.10, spineRot: sign * 0.04 } },
        { t: 1.0, pose: createNeutralBonePose() },
      ];
      return applyJointLimits(evalKeyframes(kf, rawPhase), manifest);
    }

    // ───────────────────────────────────────────────────────────────
    // PHASE 8 — REALISTIC JUMP (Squash Anticipation -> Push-off -> Gravity Arc -> Soft Compression Land)
    // ───────────────────────────────────────────────────────────────
    case "JumpStart": {
      const kf: KeyframeNode[] = [
        { t: 0, pose: createNeutralBonePose() },
        { t: 0.65, pose: { pelvisY: 40, rootYOffset: 10, pelvisRot: 0.01, spineRot: 0.02, headY: 8, hipL: -0.12, kneeL: 0.38, legScaleL: 0.86, ankleL: -0.18, footRotL: -0.04, hipR: 0.12, kneeR: -0.38, legScaleR: 0.86, ankleR: 0.18, footRotR: 0.04, shoulderL: 0.26, elbowL: 0.14, shoulderR: -0.26, elbowR: -0.14, skirtSway: -0.04 } },
        { t: 1.0, pose: { pelvisY: 8, rootYOffset: -14, hipL: -0.04, kneeL: 0.12, legScaleL: 0.96, footRotL: 0.08, hipR: 0.04, kneeR: -0.12, legScaleR: 0.96, footRotR: -0.08, shoulderL: -1.72, elbowL: -0.32, shoulderR: 1.72, elbowR: 0.32, handOpenL: 0.65, handOpenR: 0.65 } },
      ];
      return applyJointLimits(evalKeyframes(kf, rawPhase), manifest);
    }

    case "JumpAirborne": {
      // Parabolic gravity arc peaking at -84 units up (visible airy jump while staying cleanly below top HUD bar!)
      const p01 = rawPhase;
      const arcY = -84 * (4 * p01 * (1 - p01)) - 8;
      const velY = 84 * 4 * (1 - 2 * p01);
      const tuck = Math.sin(p01 * Math.PI);

      const p = createNeutralBonePose();
      p.rootYOffset = arcY;
      p.pelvisY = -8;
      p.spineRot = 0.02 * (velY > 0 ? -1 : 1);
      p.headRot = clamp(-velY * 0.00014, -0.08, 0.08);
      p.headY = clamp(velY * 0.01, -5, 5);

      // Knees tuck cleanly mid-air + toes pointed downward
      p.hipL = -0.10 * tuck;
      p.kneeL = 0.32 * tuck;
      p.legScaleL = 1.0 - 0.12 * tuck;
      p.ankleL = -0.2 * tuck;
      p.footRotL = 0.12;

      p.hipR = 0.10 * tuck;
      p.kneeR = -0.32 * tuck;
      p.legScaleR = 1.0 - 0.12 * tuck;
      p.ankleR = 0.2 * tuck;
      p.footRotR = -0.12;

      // Arms lift in an expressive curved cheer-V cleanly below header bar!
      p.shoulderL = -1.62 - tuck * 0.18;
      p.elbowL = -0.48;
      p.wristL = 0.15;
      p.handOpenL = 0.72;
      p.handFoldL = 0.84;
      p.shoulderR = 1.62 + tuck * 0.18;
      p.elbowR = 0.48;
      p.wristR = -0.15;
      p.handOpenR = 0.72;
      p.handFoldR = 0.84;

      p.tieRot = clamp(velY * 0.00028, -0.14, 0.14);
      p.skirtSway = clamp(velY * 0.00022, -0.1, 0.1);
      return applyJointLimits(p, manifest);
    }

    case "JumpLand": {
      const kf: KeyframeNode[] = [
        { t: 0, pose: { rootYOffset: -6, pelvisY: 22, hipL: -0.08, kneeL: 0.22, legScaleL: 0.91, hipR: 0.08, kneeR: -0.22, legScaleR: 0.91, shoulderL: -1.45, elbowL: -0.28, shoulderR: 1.45, elbowR: 0.28 } },
        { t: 0.42, pose: { rootYOffset: 8, pelvisY: 40, headY: 10, hipL: -0.14, kneeL: 0.40, legScaleL: 0.85, ankleL: -0.20, hipR: 0.14, kneeR: -0.40, legScaleR: 0.85, ankleR: 0.20, shoulderL: 0.26, elbowL: 0.14, shoulderR: -0.26, elbowR: -0.14 } },
        { t: 1.0, pose: createNeutralBonePose() },
      ];
      return applyJointLimits(evalKeyframes(kf, rawPhase), manifest);
    }

    // ───────────────────────────────────────────────────────────────
    // PHASE 6 — GESTURES (Using exact IK coordinates — smooth & cute!)
    // ───────────────────────────────────────────────────────────────
    case "Wave":
    case "Greeting": {
      // Friendly Wave using character's LEFT arm (viewer RIGHT) raised beside ear + soft body tilt!
      const waveCycle = Math.sin(rawPhase * Math.PI * 5.0);
      const liftCurve =
        rawPhase < 0.2
          ? easeOutCubic(rawPhase / 0.2)
          : rawPhase > 0.8
          ? 1 - smoothstep((rawPhase - 0.8) / 0.2)
          : 1;

      const base = createNeutralBonePose();
      // Target wrist high beside shoulder/ear: around [1065, 225] when raised!
      const restWristL: [number, number] = sk ? sk.wrist_l : [984, 701];
      const waveX = 1045 + waveCycle * 36 * liftCurve;
      const waveY = 215 + Math.abs(waveCycle) * 14;
      const tx = lerp(restWristL[0] - 25, waveX, liftCurve);
      const ty = lerp(restWristL[1], waveY, liftCurve);
      const ikL = ikArmL(tx, ty, 1);

      base.shoulderL = lerp(base.shoulderL, ikL.upperRot, liftCurve);
      base.elbowL = lerp(base.elbowL, ikL.lowerRot, liftCurve);
      base.wristL = lerp(0.08, waveCycle * 0.28, liftCurve);
      base.handOpenL = lerp(0.15, 0.95, liftCurve);
      base.handFoldL = lerp(0.88, 1.0, liftCurve);

      // Natural happy posture counterbalance
      base.headRot = -0.075 * liftCurve;
      base.spineRot = -0.028 * liftCurve;
      base.pelvisX = -6 * liftCurve;
      base.shoulderR = lerp(base.shoulderR, -0.24, liftCurve);
      base.elbowR = lerp(base.elbowR, -0.14, liftCurve);
      return applyJointLimits(base, manifest);
    }

    case "NodYes": {
      const nod = Math.sin(rawPhase * Math.PI * 4.0);
      const env = Math.sin(rawPhase * Math.PI);
      const p = createNeutralBonePose();
      p.headY = Math.max(0, nod) * 11 * env;
      p.neckRot = nod * 0.04 * env;
      p.chestRot = nod * 0.025 * env;
      p.pelvisY = Math.max(0, nod) * 4 * env;
      return applyJointLimits(p, manifest);
    }

    case "ShakeHeadNo": {
      const osc = Math.sin(rawPhase * Math.PI * 5.0);
      const env = Math.sin(rawPhase * Math.PI);
      const p = createNeutralBonePose();
      p.headRot = osc * 0.14 * env;
      p.neckRot = osc * 0.05 * env;
      p.spineRot = -osc * 0.015 * env;
      return applyJointLimits(p, manifest);
    }

    case "Clap": {
      const env =
        rawPhase < 0.18
          ? easeOutCubic(rawPhase / 0.18)
          : rawPhase > 0.84
          ? 1 - smoothstep((rawPhase - 0.84) / 0.16)
          : 1;
      // Smooth playful front waist/torso claps within anatomical elbow limits!
      const clapPulse = Math.abs(Math.sin(rawPhase * Math.PI * 5.0));
      const p = createNeutralBonePose();
      p.shoulderL = lerp(p.shoulderL, 0.34 - clapPulse * 0.14, env);
      p.elbowL = lerp(p.elbowL, 0.38 - clapPulse * 0.12, env);
      p.wristL = lerp(p.wristL, 0.24, env);
      p.handFoldL = lerp(0.56, 0.72, env);
      p.handOpenL = 0.25;

      p.shoulderR = lerp(p.shoulderR, -0.34 + clapPulse * 0.14, env);
      p.elbowR = lerp(p.elbowR, -0.38 + clapPulse * 0.12, env);
      p.wristR = lerp(p.wristR, -0.24, env);
      p.handFoldR = lerp(0.56, 0.72, env);
      p.handOpenR = 0.25;

      p.pelvisY = -clapPulse * 5 * env;
      p.headRot = Math.sin(rawPhase * Math.PI * 2.5) * 0.045 * env;
      return applyJointLimits(p, manifest);
    }

    case "PointLeft": {
      // Point toward viewer's LEFT (character's Right arm)
      const env =
        rawPhase < 0.22
          ? easeOutCubic(rawPhase / 0.22)
          : rawPhase > 0.78
          ? 1 - smoothstep((rawPhase - 0.78) / 0.22)
          : 1;
      const ikR = ikArmR(425, 365, -1);
      const p = createNeutralBonePose();
      p.shoulderR = lerp(p.shoulderR, ikR.upperRot, env);
      p.elbowR = lerp(p.elbowR, ikR.lowerRot, env);
      p.wristR = lerp(p.wristR, -0.25, env);
      p.handOpenR = 0.35;
      p.handFoldR = lerp(0.88, 0.75, env);
      p.headRot = -0.08 * env;
      p.spineRot = -0.04 * env;
      return applyJointLimits(p, manifest);
    }

    case "PointRight": {
      // Point toward viewer's RIGHT (character's Left arm)
      const env =
        rawPhase < 0.22
          ? easeOutCubic(rawPhase / 0.22)
          : rawPhase > 0.78
          ? 1 - smoothstep((rawPhase - 0.78) / 0.22)
          : 1;
      const ikL = ikArmL(1115, 365, 1);
      const p = createNeutralBonePose();
      p.shoulderL = lerp(p.shoulderL, ikL.upperRot, env);
      p.elbowL = lerp(p.elbowL, ikL.lowerRot, env);
      p.wristL = lerp(p.wristL, 0.25, env);
      p.handOpenL = 0.35;
      p.handFoldL = lerp(0.88, 0.75, env);
      p.headRot = 0.08 * env;
      p.spineRot = 0.04 * env;
      return applyJointLimits(p, manifest);
    }

    case "ThumbsUp": {
      const env =
        rawPhase < 0.22
          ? easeOutCubic(rawPhase / 0.22)
          : rawPhase > 0.78
          ? 1 - smoothstep((rawPhase - 0.78) / 0.22)
          : 1;
      // Bring right arm cheerfully outward/upward in an enthusiastic approval pose!
      const p = createNeutralBonePose();
      p.shoulderR = lerp(p.shoulderR, 0.14, env);
      p.elbowR = lerp(p.elbowR, 1.55, env);
      p.wristR = lerp(p.wristR, -0.24, env);
      p.handOpenR = -0.25;
      p.handFoldR = lerp(0.56, 0.72, env);
      p.headRot = -0.055 * env;
      p.headY = -3 * env;
      return applyJointLimits(p, manifest);
    }

    case "Explain": {
      const c = Math.sin(t * 2.4);
      const c2 = Math.cos(t * 1.9);
      const p = createNeutralBonePose();
      p.shoulderL = 0.14 + c * 0.08;
      p.elbowL = -0.45 - Math.max(0, c2) * 0.32;
      p.wristL = c * 0.18;
      p.handOpenL = 0.55;
      p.handFoldL = 0.74;

      p.shoulderR = -0.14 - c * 0.08;
      p.elbowR = 0.45 + Math.max(0, -c2) * 0.32;
      p.wristR = -c2 * 0.18;
      p.handOpenR = 0.48;
      p.handFoldR = 0.74;

      p.spineRot = c * 0.025;
      p.headRot = c2 * 0.045;
      p.headY = Math.sin(t * 3.1) * -2.2;
      return applyJointLimits(p, manifest);
    }

    case "Celebrate":
    case "TaskCompleted": {
      const env =
        rawPhase < 0.22
          ? easeOutCubic(rawPhase / 0.22)
          : rawPhase > 0.8
          ? 1 - smoothstep((rawPhase - 0.8) / 0.2)
          : 1;
      const pump = Math.sin(rawPhase * Math.PI * 4.0) * 18;
      const ikL = ikArmL(1015, 220 + pump, 1);
      const ikR = ikArmR(520, 220 - pump, -1);
      const p = createNeutralBonePose();
      p.shoulderL = lerp(p.shoulderL, ikL.upperRot, env);
      p.elbowL = lerp(p.elbowL, ikL.lowerRot, env);
      p.handOpenL = lerp(0.15, 0.9, env);
      p.shoulderR = lerp(p.shoulderR, ikR.upperRot, env);
      p.elbowR = lerp(p.elbowR, ikR.lowerRot, env);
      p.handOpenR = lerp(0.15, 0.9, env);

      p.rootYOffset = -Math.abs(Math.sin(rawPhase * Math.PI * 2.0)) * 24 * env;
      p.headRot = Math.sin(rawPhase * Math.PI * 2.0) * 0.06 * env;
      return applyJointLimits(p, manifest);
    }

    case "Bow": {
      const kf: KeyframeNode[] = [
        { t: 0, pose: createNeutralBonePose() },
        { t: 0.38, pose: { pelvisY: 14, spineRot: 0.03, chestRot: 0.12, neckRot: 0.12, headRot: 0.02, headY: 22, shoulderL: 0.24, elbowL: 0.14, wristL: 0.16, shoulderR: -0.24, elbowR: -0.14, wristR: -0.16, handOpenL: 0.0, handOpenR: 0.0, tieRot: -0.12 } },
        { t: 0.65, pose: { pelvisY: 14, spineRot: 0.03, chestRot: 0.12, neckRot: 0.12, headRot: 0.02, headY: 22, shoulderL: 0.24, elbowL: 0.14, wristL: 0.16, shoulderR: -0.24, elbowR: -0.14, wristR: -0.16, handOpenL: 0.0, handOpenR: 0.0, tieRot: -0.12 } },
        { t: 1.0, pose: createNeutralBonePose() },
      ];
      return applyJointLimits(evalKeyframes(kf, rawPhase), manifest);
    }

    case "Shrug": {
      const env =
        rawPhase < 0.25
          ? easeOutCubic(rawPhase / 0.25)
          : rawPhase > 0.72
          ? 1 - smoothstep((rawPhase - 0.72) / 0.28)
          : 1;
      const ikL = ikArmL(975, 500, 1);
      const ikR = ikArmR(560, 500, -1);
      const p = createNeutralBonePose();
      p.shoulderL = lerp(p.shoulderL, ikL.upperRot, env);
      p.elbowL = lerp(p.elbowL, ikL.lowerRot, env);
      p.wristL = lerp(p.wristL, -0.32, env);
      p.handOpenL = lerp(0.15, 0.9, env);
      p.shoulderR = lerp(p.shoulderR, ikR.upperRot, env);
      p.elbowR = lerp(p.elbowR, ikR.lowerRot, env);
      p.wristR = lerp(p.wristR, 0.32, env);
      p.handOpenR = lerp(0.15, 0.9, env);
      p.headRot = 0.095 * env;
      p.pelvisY = -5 * env;
      return applyJointLimits(p, manifest);
    }

    // ───────────────────────────────────────────────────────────────
    // PHASE 9 — PROFESSIONAL DANCE SYSTEM (Rhythmic 120 BPM Choreography)
    // ───────────────────────────────────────────────────────────────
    case "DanceBasic": {
      const beat = rawPhase * Math.PI * 2;
      const sway = Math.sin(beat);
      const bounce = -Math.abs(Math.sin(beat * 2)) * 18 + 6;
      const p = createNeutralBonePose();
      p.pelvisX = sway * 24;
      p.pelvisY = bounce;
      p.pelvisRot = sway * 0.055;
      p.spineRot = -sway * 0.06;
      p.chestRot = Math.cos(beat * 2) * 0.025;
      p.headRot = sway * 0.065;
      p.headY = bounce * 0.25;

      const stepL = Math.max(0, sway);
      const stepR = Math.max(0, -sway);
      p.hipL = -stepL * 0.1;
      p.kneeL = stepL * 0.26;
      p.legScaleL = 1 - stepL * 0.09;
      p.hipR = stepR * 0.1;
      p.kneeR = -stepR * 0.26;
      p.legScaleR = 1 - stepR * 0.09;

      p.shoulderL = 0.10 - Math.max(0, sway) * 0.32;
      p.elbowL = -0.45 - Math.abs(sway) * 0.35;
      p.wristL = sway * 0.16;
      p.handOpenL = 0.55;
      p.handFoldL = 0.76;
      p.shoulderR = -0.10 + Math.max(0, -sway) * 0.32;
      p.elbowR = 0.45 + Math.abs(sway) * 0.35;
      p.wristR = sway * 0.16;
      p.handOpenR = 0.55;
      p.handFoldR = 0.76;
      p.skirtSway = -sway * 0.08;
      p.tieRot = sway * 0.09;
      return applyJointLimits(p, manifest);
    }

    case "DanceHappy": {
      const beat = rawPhase * Math.PI * 2;
      const sway = Math.sin(beat);
      const stepAlt = Math.sin(beat * 2);
      const bounce = -Math.abs(Math.sin(beat * 2)) * 22 + 6;
      const p = createNeutralBonePose();
      p.pelvisX = sway * 26;
      p.pelvisY = bounce;
      p.pelvisRot = sway * 0.06;
      p.spineRot = -sway * 0.07;
      p.headRot = Math.sin(beat * 2) * 0.085;
      p.headY = bounce * 0.3;

      const liftL = Math.max(0, stepAlt);
      const liftR = Math.max(0, -stepAlt);
      p.kneeL = liftL * 0.28;
      p.legScaleL = 1 - liftL * 0.1;
      p.footRotL = -liftL * 0.14;
      p.kneeR = -liftR * 0.28;
      p.legScaleR = 1 - liftR * 0.1;
      p.footRotR = liftR * 0.14;

      // Cheerful alternating upward V arm arcs
      const upL = 0.5 + 0.5 * Math.cos(beat);
      const upR = 0.5 - 0.5 * Math.cos(beat);
      p.shoulderL = lerp(-0.15, -2.05, upL);
      p.elbowL = lerp(-0.32, -0.25, upL);
      p.wristL = Math.sin(beat * 2) * 0.24;
      p.handOpenL = 0.85;
      p.handFoldL = 0.85;

      p.shoulderR = lerp(0.15, 2.05, upR);
      p.elbowR = lerp(0.32, 0.25, upR);
      p.wristR = -Math.sin(beat * 2) * 0.24;
      p.handOpenR = 0.85;
      p.handFoldR = 0.85;

      p.skirtSway = -sway * 0.09;
      p.tieRot = Math.cos(beat) * 0.11;
      return applyJointLimits(p, manifest);
    }

    case "DanceSideStep": {
      const beat = rawPhase * Math.PI * 2;
      const side = Math.sin(beat);
      const stepPhase = Math.abs(Math.sin(beat * 2));
      const p = createNeutralBonePose();
      p.rootXOffset = side * 62; // clean balanced step left <-> right inside viewport!
      p.pelvisY = -stepPhase * 16 + 5;
      p.pelvisRot = side * 0.05;
      p.spineRot = -side * 0.05;
      p.headRot = -side * 0.045;

      const liftL = Math.max(0, Math.cos(beat));
      const liftR = Math.max(0, -Math.cos(beat));
      p.hipL = -liftL * 0.12;
      p.kneeL = liftL * 0.25;
      p.legScaleL = 1 - liftL * 0.09;
      p.hipR = liftR * 0.12;
      p.kneeR = -liftR * 0.25;
      p.legScaleR = 1 - liftR * 0.09;

      p.shoulderL = 0.10 - Math.max(0, side) * 0.28;
      p.elbowL = -0.35 - stepPhase * 0.35;
      p.handOpenL = 0.5;
      p.handFoldL = 0.74;
      p.shoulderR = -0.10 + Math.max(0, -side) * 0.28;
      p.elbowR = 0.35 + stepPhase * 0.35;
      p.handOpenR = 0.5;
      p.handFoldR = 0.74;
      p.skirtSway = -side * 0.1;
      p.tieRot = -side * 0.08;
      return applyJointLimits(p, manifest);
    }

    case "DanceArmsAndFeet": {
      const beat = rawPhase * Math.PI * 2;
      const b2 = Math.sin(beat * 2);
      const p = createNeutralBonePose();
      p.pelvisX = Math.sin(beat) * 20;
      p.pelvisY = -Math.abs(b2) * 22 + 7;
      p.pelvisRot = b2 * 0.048;
      p.spineRot = -b2 * 0.055;
      p.headRot = Math.sin(beat) * 0.07;

      const lUp = Math.max(0, Math.sin(beat));
      const rUp = Math.max(0, -Math.sin(beat));
      p.hipL = -lUp * 0.14;
      p.kneeL = lUp * 0.34;
      p.legScaleL = 1 - lUp * 0.11;
      p.ankleL = -lUp * 0.18;
      p.hipR = rUp * 0.14;
      p.kneeR = -rUp * 0.34;
      p.legScaleR = 1 - rUp * 0.11;
      p.ankleR = rUp * 0.18;

      p.shoulderL = lerp(-0.18, -1.98, lUp);
      p.elbowL = lerp(-0.35, -0.25, lUp);
      p.wristL = Math.sin(beat * 2) * 0.24;
      p.handOpenL = 0.75;
      p.handFoldL = 0.84;
      p.shoulderR = lerp(0.18, 1.98, rUp);
      p.elbowR = lerp(0.35, 0.25, rUp);
      p.wristR = -Math.sin(beat * 2) * 0.24;
      p.handOpenR = 0.75;
      p.handFoldR = 0.84;
      p.skirtSway = -Math.sin(beat) * 0.1;
      return applyJointLimits(p, manifest);
    }

    case "DanceFreestyle": {
      // Flows organically across side-step -> happy cheer arms -> rhythmic groove!
      if (rawPhase < 0.5) {
        const a = evaluateAnimationClip("DanceSideStep", rawPhase * 2 * 2.0, manifest);
        const b = evaluateAnimationClip("DanceArmsAndFeet", rawPhase * 2 * 2.0, manifest);
        return blendBonePoses(a, b, smoothstep((rawPhase - 0.3) / 0.2), "full");
      }
      return evaluateAnimationClip("DanceHappy", (rawPhase - 0.5) * 2 * 2.0, manifest);
    }

    // ───────────────────────────────────────────────────────────────
    // INTERACTION STATES
    // ───────────────────────────────────────────────────────────────
    case "Listening": {
      const b = Math.sin(t * 1.8);
      const p = createNeutralBonePose();
      p.pelvisY = b * -2.2 - 3;
      p.chestRot = 0.015;
      p.headRot = 0.038 + Math.sin(t * 0.7) * 0.02;
      p.shoulderL = 0.22;
      p.elbowL = 0.14;
      p.shoulderR = -0.22;
      p.elbowR = -0.14;
      return applyJointLimits(p, manifest);
    }

    case "Thinking": {
      // Natural pensive pose: gentle head tilt + right hand raised comfortably near chin/cheek!
      const sw = Math.sin(t * 0.9);
      const p = createNeutralBonePose();
      p.headRot = -0.095 + sw * 0.015;
      p.spineRot = -0.028;
      p.pelvisX = -7;
      p.pelvisY = Math.sin(t * 1.4) * -2.0;
      p.shoulderR = -0.28 + sw * 0.03;
      p.elbowR = 1.92;
      p.wristR = -0.22;
      p.handOpenR = 0.05;
      p.handFoldR = 0.65;
      p.shoulderL = 0.22;
      p.elbowL = 0.14;
      return applyJointLimits(p, manifest);
    }

    case "Speaking": {
      const phrase = Math.sin(t * 2.3);
      const accent = Math.sin(t * 1.45 + 0.9);
      const boost = 0.65 + speechEnergy * 0.9;

      const p = createNeutralBonePose();
      p.pelvisY = Math.sin(t * 1.8) * -2.5;
      p.spineRot = accent * 0.024;
      p.headRot = phrase * 0.042 * boost;
      p.headY = Math.sin(t * 3.1) * (1.8 + speechEnergy * 3.2);
      // Warm gentle conversational waist-height hand gestures (ZERO horizontal T-pose!)
      p.shoulderL = 0.15 + phrase * 0.08 * boost;
      p.elbowL = -0.32 - Math.max(0, phrase) * 0.34 * boost;
      p.wristL = phrase * 0.15;
      p.handOpenL = clamp(0.12 + speechEnergy * 0.38, 0.1, 0.55);
      p.handFoldL = 0.68;

      p.shoulderR = -0.15 - accent * 0.08 * boost;
      p.elbowR = 0.32 + Math.max(0, -accent) * 0.34 * boost;
      p.wristR = -accent * 0.15;
      p.handOpenR = clamp(0.12 + speechEnergy * 0.38, 0.1, 0.55);
      p.handFoldR = 0.68;
      p.tieRot = -p.spineRot * 1.2;
      return applyJointLimits(p, manifest);
    }

    case "Curious": {
      const p = createNeutralBonePose();
      p.headRot = 0.115;
      p.spineRot = 0.032;
      p.pelvisY = -4 + Math.sin(t * 1.6) * -2.0;
      p.shoulderL = 0.22;
      p.elbowL = 0.14;
      p.shoulderR = -0.22;
      p.elbowR = -0.14;
      return applyJointLimits(p, manifest);
    }

    case "Surprised": {
      const env = rawPhase < 0.25 ? easeOutCubic(rawPhase / 0.25) : 1 - smoothstep((rawPhase - 0.25) / 0.75);
      const p = createNeutralBonePose();
      p.pelvisY = -12 * env;
      p.headY = -7 * env;
      p.headRot = -0.05 * env;
      p.shoulderL = lerp(p.shoulderL, -0.05, env);
      p.elbowL = lerp(p.elbowL, -0.68, env);
      p.handOpenL = lerp(0.0, 0.75, env);
      p.handFoldL = lerp(0.56, 0.78, env);
      p.shoulderR = lerp(p.shoulderR, 0.05, env);
      p.elbowR = lerp(p.elbowR, 0.68, env);
      p.handOpenR = lerp(0.0, 0.75, env);
      p.handFoldR = lerp(0.56, 0.78, env);
      return applyJointLimits(p, manifest);
    }

    case "Focused": {
      const b = Math.sin(t * 1.6);
      const p = createNeutralBonePose();
      p.pelvisY = b * -1.8;
      p.headRot = -0.025;
      p.headY = 4;
      p.chestRot = 0.02;
      p.shoulderL = 0.22;
      p.elbowL = 0.15;
      p.shoulderR = -0.22;
      p.elbowR = -0.15;
      return applyJointLimits(p, manifest);
    }

    case "TaskFailed": {
      const env = Math.sin(rawPhase * Math.PI);
      const p = createNeutralBonePose();
      p.pelvisY = 6 * env;
      p.headRot = 0.06 * env;
      p.headY = 7 * env;
      p.spineRot = 0.015 * env;
      p.shoulderL = 0.23;
      p.elbowL = 0.15;
      p.shoulderR = -0.23;
      p.elbowR = -0.15;
      return applyJointLimits(p, manifest);
    }

    default:
      return createNeutralBonePose();
  }
}
