export type AnimationStateName =
  | "IDLE"
  | "LISTENING"
  | "THINKING"
  | "SPEAKING"
  | "WALKING"
  | "RUNNING"
  | "JUMPING"
  | "DANCING"
  | "GESTURING"
  | "CELEBRATING"
  | "INTERRUPTED";

export type FacialExpressionName =
  | "neutral"
  | "happy"
  | "cheerful"
  | "curious"
  | "thinking"
  | "surprised"
  | "confused"
  | "focused"
  | "excited"
  | "calm"
  | "concerned";

export type MouthVisemeName =
  | "neutral"
  | "smile"
  | "A"
  | "E"
  | "I"
  | "O"
  | "U"
  | "MBP"
  | "FV";

export type AnimationClipName =
  // Idle
  | "IdleRelaxed"
  | "IdleBreathing"
  | "IdleLookAround"
  | "IdleStretch"
  | "IdleWeightShift"
  // Locomotion
  | "WalkLeft"
  | "WalkRight"
  | "WalkInPlace"
  | "Run"
  | "TurnLeft"
  | "TurnRight"
  | "JumpStart"
  | "JumpAirborne"
  | "JumpLand"
  // Gestures
  | "Wave"
  | "NodYes"
  | "ShakeHeadNo"
  | "Clap"
  | "PointLeft"
  | "PointRight"
  | "ThumbsUp"
  | "Explain"
  | "Celebrate"
  | "Bow"
  | "Shrug"
  // Dance
  | "DanceBasic"
  | "DanceHappy"
  | "DanceSideStep"
  | "DanceArmsAndFeet"
  | "DanceFreestyle"
  // Interaction
  | "Listening"
  | "Thinking"
  | "Speaking"
  | "Curious"
  | "Surprised"
  | "Greeting"
  | "Focused"
  | "TaskCompleted"
  | "TaskFailed";

export type BoneGroupMask = "full" | "upper" | "head";

/** Full hierarchical rig bone pose in radians (rotations) and manifest px (offsets). */
export interface BonePose {
  rootXOffset: number; // root horizontal offset relative to rest (manifest units)
  rootYOffset: number; // vertical bounce/jump height (- is UP)
  rootScaleX: number; // subtle turn/foreshortening (-1..1 scale multiplier around 1)
  pelvisX: number;
  pelvisY: number;
  pelvisRot: number;
  spineRot: number;
  chestRot: number;
  neckRot: number;
  headRot: number;
  headY: number;

  shoulderL: number;
  elbowL: number;
  wristL: number;
  handOpenL: number; // 0 = relaxed curled idle fingers, 1 = spread open, -0.5 = gentle fist/clap cup
  handFoldL: number; // subtle palm turn/foreshortening scaleX

  shoulderR: number;
  elbowR: number;
  wristR: number;
  handOpenR: number;
  handFoldR: number;

  hipL: number;
  kneeL: number;
  legScaleL: number; // vertical foreshortening during front-facing knee step-up (0.8..1.02)
  ankleL: number;
  footRotL: number;

  hipR: number;
  kneeR: number;
  legScaleR: number;
  ankleR: number;
  footRotR: number;

  tieRot: number;
  skirtSway: number;
  upperBodyTwist: number;
}

export interface FacialState {
  leftEyeOpen: number;
  rightEyeOpen: number;
  gazeX: number;
  gazeY: number;
  browLHeight: number;
  browRHeight: number;
  browLAngle: number;
  browRAngle: number;
  mouthOpen: number;
  mouthWidth: number;
  viseme: MouthVisemeName;
  smileIntensity: number;
  blushIntensity: number;
}

export interface ClipRequest {
  name: AnimationClipName;
  durationSec?: number;
  speed?: number;
  repeat?: number;
  mask?: BoneGroupMask;
  onComplete?: () => void;
}

export interface AvatarDebugOptions {
  enabled: boolean;
  showBones: boolean;
  showPivots: boolean;
  showMesh: boolean;
  transitionMs: number;
  mouthSensitivity: number;
  blinkFrequencySec: number;
  blinkDurationMs: number;
  hairStiffness: number;
  hairDamping: number;
  manualMouthOpen: number | null;
  pointerTracking: boolean;
}

export interface AvatarDiagnostics {
  ready: boolean;
  fps: number;
  state: AnimationStateName;
  baseClip: AnimationClipName;
  upperClip: AnimationClipName | null;
  expression: FacialExpressionName;
  expressionIntensity: number;
  viseme: MouthVisemeName;
  mouthOpen: number;
  lipEnergy: number;
  blinkAmount: number;
  worldXOffsetPx: number;
  facingDir: number;
}

export interface ManifestLayer {
  id: string;
  file: string;
  group: string;
  zIndex: number;
  parentBone: string;
  visibleByDefault: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  pivotGlobal: [number, number];
  pivotLocal: [number, number];
}

export interface RigManifest {
  version: string;
  canvas: { width: number; height: number };
  skeleton: Record<string, [number, number]>;
  jointLimitsDeg: Record<string, [number, number]>;
  layers: ManifestLayer[];
}

export const SUPPORTED_CLIPS: readonly AnimationClipName[] = [
  "IdleRelaxed",
  "IdleBreathing",
  "IdleLookAround",
  "IdleStretch",
  "IdleWeightShift",
  "WalkLeft",
  "WalkRight",
  "WalkInPlace",
  "Run",
  "TurnLeft",
  "TurnRight",
  "JumpStart",
  "JumpAirborne",
  "JumpLand",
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
  "DanceBasic",
  "DanceHappy",
  "DanceSideStep",
  "DanceArmsAndFeet",
  "DanceFreestyle",
  "Listening",
  "Thinking",
  "Speaking",
  "Curious",
  "Surprised",
  "Greeting",
  "Focused",
  "TaskCompleted",
  "TaskFailed",
] as const;

export const SUPPORTED_EXPRESSIONS: readonly FacialExpressionName[] = [
  "neutral",
  "happy",
  "cheerful",
  "curious",
  "thinking",
  "surprised",
  "confused",
  "focused",
  "excited",
  "calm",
  "concerned",
] as const;

export function createNeutralBonePose(): BonePose {
  // Natural relaxed standing stance — arms tucked gracefully beside waist/skirt (no stiff A-pose splay!)
  return {
    rootXOffset: 0,
    rootYOffset: 0,
    rootScaleX: 1,
    pelvisX: 0,
    pelvisY: 0,
    pelvisRot: 0,
    spineRot: 0,
    chestRot: 0,
    neckRot: 0,
    headRot: 0,
    headY: 0,

    // On character's LEFT arm (viewer right), +shoulder & +elbow tuck forearm neatly vertical alongside skirt!
    shoulderL: 0.22,
    elbowL: 0.14,
    wristL: 0.14,
    handOpenL: 0.0,
    handFoldL: 0.56,

    // On character's RIGHT arm (viewer left), -shoulder & -elbow tuck forearm symmetrically alongside skirt!
    shoulderR: -0.22,
    elbowR: -0.14,
    wristR: -0.14,
    handOpenR: 0.0,
    handFoldR: 0.56,

    hipL: 0,
    kneeL: 0,
    legScaleL: 1,
    ankleL: 0,
    footRotL: 0,

    hipR: 0,
    kneeR: 0,
    legScaleR: 1,
    ankleR: 0,
    footRotR: 0,

    tieRot: 0,
    skirtSway: 0,
    upperBodyTwist: 0,
  };
}
