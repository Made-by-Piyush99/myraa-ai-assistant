import { Application, Assets, Container, Graphics, MeshPlane, Sprite, Texture } from "pixi.js";
import type { MyraaAudioSession, LiveState } from "./audio";

export type RigBehaviorState =
  | "idle"
  | "listening"
  | "thinking"
  | "speaking"
  | "happy"
  | "curious"
  | "surprised"
  | "interrupted";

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
  skeleton: {
    root: [number, number];
    torso: [number, number];
    neck: [number, number];
    head: [number, number];
    shoulder_l: [number, number];
    elbow_l: [number, number];
    wrist_l: [number, number];
    shoulder_r: [number, number];
    elbow_r: [number, number];
    wrist_r: [number, number];
    mouth: [number, number];
  };
  layers: ManifestLayer[];
}

interface MeshPhysicsItem {
  mesh: MeshPlane;
  restCoords: Float32Array;
  vertsX: number;
  vertsY: number;
  ampX: number;
  ampY: number;
  phaseOffset: number;
  anchorTopFraction: number;
}

export interface RigDiagnostics {
  ready: boolean;
  behaviorState: RigBehaviorState;
  viseme: string;
  lipEnergy: number;
  blinkAmount: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Lightweight, GPU-accelerated PixiJS v8 skeletal & mesh character engine.
 * Driven from genuine segmented PNG layers + `rig_manifest.json` + live Web Audio FFT.
 */
export class MyraaAvatarRigEngine {
  private host: HTMLElement;
  private app: Application | null = null;
  private manifest: RigManifest | null = null;
  private destroyed = false;

  // Root responsive stage
  private stageRoot: Container | null = null;
  private bodyPivot: Container | null = null;
  private hipsBone: Container | null = null;
  private torsoBone: Container | null = null;
  private neckBone: Container | null = null;
  private headBone: Container | null = null;

  // Articulated limb hierarchies
  private shoulderLBone: Container | null = null;
  private elbowLBone: Container | null = null;
  private wristLBone: Container | null = null;

  private shoulderRBone: Container | null = null;
  private elbowRBone: Container | null = null;
  private wristRBone: Container | null = null;

  // Facial parts
  private eyeOpenL: Container | null = null;
  private eyeOpenR: Container | null = null;
  private eyeClosedL: Sprite | null = null;
  private eyeClosedR: Sprite | null = null;
  private pupilL: Sprite | null = null;
  private pupilR: Sprite | null = null;
  private pupilLBase = { x: 0, y: 0 };
  private pupilRBase = { x: 0, y: 0 };

  private browL: Sprite | null = null;
  private browR: Sprite | null = null;
  private browLBase = { x: 0, y: 0 };
  private browRBase = { x: 0, y: 0 };

  private ribbonSprite: Sprite | null = null;
  private ribbonBaseY = 0;

  private mouthContainer: Container | null = null;
  private mouthSprites: Record<string, Sprite> = {};
  private legL: Sprite | null = null;
  private legR: Sprite | null = null;

  // Soft-body cloth/hair MeshPlanes
  private meshItems: MeshPhysicsItem[] = [];

  // Live animation state & smoothing accumulators
  private behaviorState: RigBehaviorState = "idle";
  private liveState: LiveState = "disconnected";
  private session: MyraaAudioSession | null = null;
  private modelText = "";
  private reducedMotion = false;

  private pointerNorm = { x: 0, y: 0 };
  private eyeCur = { x: 0, y: 0 };
  private hairSpring = { angle: 0, vel: 0 };
  private headCur = { rot: 0, x: 0, y: 0 };
  private torsoCur = { rot: 0, scaleY: 1, scaleX: 1, y: 0 };
  private armLCur = { sh: 0, el: 0, wr: 0 };
  private armRCur = { sh: 0, el: 0, wr: 0 };
  private browCur = { lY: 0, rY: 0, lRot: 0, rRot: 0 };
  private blinkState = { timer: 2.8, progress: 0, closing: false, active: false };
  private elapsed = 0;
  private gesturePhase = 0;
  private interruptImpulse = 0;

  // Pre-allocated audio analysis buffers (zero GC churn inside ticker!)
  private freqBuf: Uint8Array<ArrayBuffer> | null = null;
  private timeBuf: Uint8Array<ArrayBuffer> | null = null;
  private activeViseme = "mouth_smile";
  private visemeHoldMs = 0;
  private smoothEnergy = 0;

  private onDiagnostics?: (diag: RigDiagnostics) => void;
  private lastDiagEmit = 0;

  constructor(host: HTMLElement, onDiagnostics?: (diag: RigDiagnostics) => void) {
    this.host = host;
    this.onDiagnostics = onDiagnostics;
    this.reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  public setInputs(params: {
    session: MyraaAudioSession | null;
    liveState: LiveState;
    behaviorState: RigBehaviorState;
    modelText?: string;
  }) {
    const prev = this.behaviorState;
    this.session = params.session;
    this.liveState = params.liveState;
    this.behaviorState = params.behaviorState;
    if (params.modelText !== undefined) {
      this.modelText = params.modelText;
    }
    if (params.behaviorState === "interrupted" && prev !== "interrupted") {
      this.interruptImpulse = 1.0;
      this.triggerBlink(true);
    }
  }

  public setPointerNormalized(nx: number, ny: number) {
    this.pointerNorm.x = clamp(nx, -1, 1);
    this.pointerNorm.y = clamp(ny, -1, 1);
  }

  public triggerBlink(fast = false) {
    this.blinkState.active = true;
    this.blinkState.closing = true;
    this.blinkState.progress = fast ? 0.35 : 0.05;
  }

  public async init(): Promise<void> {
    const app = new Application();
    await app.init({
      resizeTo: this.host,
      backgroundAlpha: 0,
      antialias: true,
      autoDensity: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      preference: "webgl",
    });

    if (this.destroyed) {
      app.destroy(true);
      return;
    }

    this.app = app;
    const canvas = app.canvas;
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.background = "transparent";
    canvas.setAttribute("aria-hidden", "true");
    this.host.innerHTML = "";
    this.host.appendChild(canvas);

    // Fetch rig_manifest.json + all PNG layer textures in parallel
    const resp = await fetch("/assets/avatar/rig_manifest.json", { cache: "no-store" });
    if (!resp.ok) {
      throw new Error(`Failed to fetch /assets/avatar/rig_manifest.json (${resp.status})`);
    }
    const manifest: RigManifest = await resp.json();
    this.manifest = manifest;

    const textures: Record<string, Texture> = {};
    await Promise.all(
      manifest.layers.map(async (layer) => {
        const tex = await Assets.load<Texture>(`/assets/avatar/${layer.file}`);
        textures[layer.id] = tex;
      })
    );

    if (this.destroyed) return;

    this.buildSkeletonScene(manifest, textures);
    this.fitToViewport();

    window.addEventListener("resize", this.handleResize);
    app.ticker.add(this.updateFrame);

    this.emitDiag(true);
  }

  private handleResize = () => {
    this.fitToViewport();
  };

  private fitToViewport() {
    if (!this.app || !this.stageRoot || !this.manifest) return;
    const vw = this.host.clientWidth || window.innerWidth;
    const vh = this.host.clientHeight || window.innerHeight;
    const cw = this.manifest.canvas.width;
    const ch = this.manifest.canvas.height;

    // Reserve clearance below floating top HUD bar so hair crown & head are never overlapped
    const topClearance = vh > 620 ? 84 : 56;
    const bottomPad = 14;
    const availH = Math.max(240, vh - topClearance - bottomPad);
    const scale = Math.min((vw * 0.94) / cw, availH / ch);
    this.stageRoot.scale.set(scale);
    this.stageRoot.position.set(
      (vw - cw * scale) * 0.5,
      topClearance
    );
  }

  private buildSkeletonScene(manifest: RigManifest, tex: Record<string, Texture>) {
    if (!this.app) return;
    const sk = manifest.skeleton;
    const byId = Object.fromEntries(manifest.layers.map((l) => [l.id, l]));

    const stageRoot = new Container();
    this.stageRoot = stageRoot;
    this.app.stage.addChild(stageRoot);

    const makeSprite = (id: string, parentOrigin: [number, number]): Sprite => {
      const m = byId[id];
      const sp = new Sprite(tex[id]);
      sp.position.set(m.x - parentOrigin[0], m.y - parentOrigin[1]);
      return sp;
    };

    const makeMesh = (
      id: string,
      parentOrigin: [number, number],
      vertsX: number,
      vertsY: number,
      ampX: number,
      ampY: number,
      phaseOffset: number,
      anchorTopFraction = 0.12
    ): MeshPlane => {
      const m = byId[id];
      const plane = new MeshPlane({ texture: tex[id], verticesX: vertsX, verticesY: vertsY });
      plane.position.set(m.x - parentOrigin[0], m.y - parentOrigin[1]);
      const buf = plane.geometry.getAttribute("aPosition").buffer;
      const restCoords = new Float32Array(buf.data as Float32Array);
      this.meshItems.push({
        mesh: plane,
        restCoords,
        vertsX,
        vertsY,
        ampX,
        ampY,
        phaseOffset,
        anchorTopFraction,
      });
      return plane;
    };

    // Root body pivot centered at hips/torso root
    const bodyPivot = new Container();
    bodyPivot.position.set(sk.root[0], sk.root[1]);
    this.bodyPivot = bodyPivot;
    stageRoot.addChild(bodyPivot);

    // 1. Hair behind torso & arms (soft-body MeshPlanes inside bodyPivot + head-lag motion)
    const hairBackLayer = new Container();
    hairBackLayer.position.set(0, sk.head[1] - sk.root[1]);
    bodyPivot.addChild(hairBackLayer);
    const backHairOrigin: [number, number] = [sk.root[0], sk.head[1]];
    hairBackLayer.addChild(makeMesh("back_hair", backHairOrigin, 6, 12, 5.5, 1.5, 0.0, 0.14));
    hairBackLayer.addChild(makeMesh("side_hair_l", backHairOrigin, 5, 10, 6.2, 1.2, 0.9, 0.12));
    hairBackLayer.addChild(makeMesh("side_hair_r", backHairOrigin, 5, 10, 6.2, 1.2, 1.6, 0.12));

    // 2. Hips & legs (grounded counter-sway + pleated skirt cloth sway)
    const hipsBone = new Container();
    hipsBone.position.set(0, 0);
    this.hipsBone = hipsBone;
    bodyPivot.addChild(hipsBone);

    const legL = makeSprite("leg_l", sk.root);
    const legR = makeSprite("leg_r", sk.root);
    this.legL = legL;
    this.legR = legR;
    hipsBone.addChild(legL);
    hipsBone.addChild(legR);

    // Skirt mesh (below arms behind? No: in front of hips/thighs!)
    const skirtMesh = makeMesh("clothes_skirt", sk.root, 8, 7, 3.8, 1.0, 0.5, 0.1);

    // 3. Torso bone (upper body breathing, posture tilt, articulated arms, neck->head)
    const torsoBone = new Container();
    torsoBone.position.set(0, 0);
    torsoBone.sortableChildren = true;
    this.torsoBone = torsoBone;
    bodyPivot.addChild(torsoBone);

    // Helper for 3-bone articulated arm chain: Shoulder -> UpperArm + Elbow -> (Hand under Cuff + Forearm over Cuff)
    const buildArmChain = (side: "l" | "r", shPt: [number, number], elPt: [number, number], wrPt: [number, number]) => {
      const shBone = new Container();
      shBone.position.set(shPt[0] - sk.torso[0], shPt[1] - sk.torso[1]);
      shBone.zIndex = 2;
      torsoBone.addChild(shBone);

      const upperSp = makeSprite(`upper_arm_${side}`, shPt);
      shBone.addChild(upperSp);

      const elBone = new Container();
      elBone.position.set(elPt[0] - shPt[0], elPt[1] - shPt[1]);
      elBone.sortableChildren = true;
      shBone.addChild(elBone);

      const wrBone = new Container();
      wrBone.position.set(wrPt[0] - elPt[0], wrPt[1] - elPt[1]);
      wrBone.zIndex = 1; // renders beneath forearm cuff overlap!
      elBone.addChild(wrBone);

      const handSp = makeSprite(`hand_${side}`, wrPt);
      wrBone.addChild(handSp);

      const forearmSp = makeSprite(`forearm_${side}`, elPt);
      forearmSp.zIndex = 2; // navy cuff covers wrist plug seamlessly
      elBone.addChild(forearmSp);

      return { shBone, elBone, wrBone };
    };

    const armL = buildArmChain("l", sk.shoulder_l, sk.elbow_l, sk.wrist_l);
    const armR = buildArmChain("r", sk.shoulder_r, sk.elbow_r, sk.wrist_r);
    this.shoulderLBone = armL.shBone;
    this.elbowLBone = armL.elBone;
    this.wristLBone = armL.wrBone;
    this.shoulderRBone = armR.shBone;
    this.elbowRBone = armR.elBone;
    this.wristRBone = armR.wrBone;

    const neckTorso = makeSprite("neck_torso", sk.torso);
    neckTorso.zIndex = 4;
    torsoBone.addChild(neckTorso);

    skirtMesh.zIndex = 5;
    torsoBone.addChild(skirtMesh);

    const clothesTop = makeSprite("clothes_top", sk.torso);
    clothesTop.zIndex = 6;
    torsoBone.addChild(clothesTop);

    // 4. Neck & Head bone hierarchy
    const neckBone = new Container();
    neckBone.position.set(sk.neck[0] - sk.torso[0], sk.neck[1] - sk.torso[1]);
    neckBone.zIndex = 8;
    this.neckBone = neckBone;
    torsoBone.addChild(neckBone);

    const headBone = new Container();
    headBone.position.set(sk.head[0] - sk.neck[0], sk.head[1] - sk.neck[1]);
    this.headBone = headBone;
    neckBone.addChild(headBone);

    headBone.addChild(makeSprite("ear_l", sk.head));
    headBone.addChild(makeSprite("ear_r", sk.head));
    headBone.addChild(makeSprite("face_base", sk.head));

    // Helper for each Eye: clipped sclera mask + cursor-tracking pupil + lash + closed blink sprite
    const buildEye = (side: "l" | "r") => {
      const ewM = byId[`eye_white_${side}`];
      const lashM = byId[`eyelash_${side}`];
      const eyeCenterX = ewM.x + ewM.width * 0.5 - sk.head[0];
      const eyeCenterY = ewM.y + ewM.height * 0.55 - sk.head[1];

      const openWrap = new Container();
      openWrap.position.set(eyeCenterX, eyeCenterY);
      headBone.addChild(openWrap);

      const eyeAnchor: [number, number] = [sk.head[0] + eyeCenterX, sk.head[1] + eyeCenterY];
      const whiteSp = makeSprite(`eye_white_${side}`, eyeAnchor);
      openWrap.addChild(whiteSp);

      // Clipping ellipse inside eye_white bounds so pupil never spills on face
      const pupilClip = new Graphics();
      pupilClip.ellipse(0, -1, ewM.width * 0.44, ewM.height * 0.52);
      pupilClip.fill(0xffffff);
      openWrap.addChild(pupilClip);

      const pupilSp = makeSprite(`pupil_${side}`, eyeAnchor);
      pupilSp.mask = pupilClip;
      openWrap.addChild(pupilSp);

      const lashSp = makeSprite(`eyelash_${side}`, eyeAnchor);
      openWrap.addChild(lashSp);

      const closedSp = makeSprite(`eye_closed_${side}`, sk.head);
      closedSp.visible = false;
      headBone.addChild(closedSp);

      return {
        openWrap,
        closedSp,
        pupilSp,
        pupilBase: { x: pupilSp.position.x, y: pupilSp.position.y },
        lashM,
      };
    };

    const eL = buildEye("l");
    const eR = buildEye("r");
    this.eyeOpenL = eL.openWrap;
    this.eyeClosedL = eL.closedSp;
    this.pupilL = eL.pupilSp;
    this.pupilLBase = eL.pupilBase;

    this.eyeOpenR = eR.openWrap;
    this.eyeClosedR = eR.closedSp;
    this.pupilR = eR.pupilSp;
    this.pupilRBase = eR.pupilBase;

    // Eyebrows (centered anchor for smooth tilt)
    const makeCenteredBrow = (id: string) => {
      const m = byId[id];
      const sp = new Sprite(tex[id]);
      sp.anchor.set(0.5, 0.5);
      sp.position.set(m.x + m.width * 0.5 - sk.head[0], m.y + m.height * 0.5 - sk.head[1]);
      headBone.addChild(sp);
      return { sp, base: { x: sp.position.x, y: sp.position.y } };
    };
    const bL = makeCenteredBrow("eyebrow_l");
    const bR = makeCenteredBrow("eyebrow_r");
    this.browL = bL.sp;
    this.browLBase = bL.base;
    this.browR = bR.sp;
    this.browRBase = bR.base;

    headBone.addChild(makeSprite("nose", sk.head));

    // Mouth Viseme Switcher Container anchored around mouth center
    const mouthContainer = new Container();
    mouthContainer.position.set(sk.mouth[0] - sk.head[0], sk.mouth[1] - sk.head[1]);
    this.mouthContainer = mouthContainer;
    headBone.addChild(mouthContainer);

    const mouthIds = ["mouth_smile", "mouth_neutral", "mouth_A", "mouth_E", "mouth_I", "mouth_O", "mouth_U"];
    for (const mid of mouthIds) {
      const sp = makeSprite(mid, sk.mouth);
      sp.visible = mid === "mouth_smile";
      mouthContainer.addChild(sp);
      this.mouthSprites[mid] = sp;
    }

    // Front hair bangs (gentle mesh sway) + temple ribbon
    headBone.addChild(makeMesh("front_hair", sk.head, 6, 7, 2.2, 0.7, 2.1, 0.2));
    const ribbonSp = makeSprite("hair_ribbon", sk.head);
    this.ribbonSprite = ribbonSp;
    this.ribbonBaseY = ribbonSp.position.y;
    headBone.addChild(ribbonSp);
  }

  private analyzeAudioAndSelectMouth(dtMs: number) {
    const analyser = this.session?.outputAnalyser;
    let energy = 0;
    let lowE = 0;
    let midE = 0;
    let highE = 0;

    if (analyser && (this.behaviorState === "speaking" || this.liveState === "speaking")) {
      const len = analyser.frequencyBinCount;
      if (!this.freqBuf || this.freqBuf.length !== len) {
        this.freqBuf = new Uint8Array(new ArrayBuffer(len));
        this.timeBuf = new Uint8Array(new ArrayBuffer(len));
      }
      analyser.getByteFrequencyData(this.freqBuf);
      analyser.getByteTimeDomainData(this.timeBuf!);

      // Real time-domain RMS for responsive syllable closure on silences
      let sumSq = 0;
      for (let i = 0; i < len; i++) {
        const v = (this.timeBuf![i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / len);
      energy = clamp(rms * 4.5, 0, 1);

      // 3 spectral vocal formant bands
      for (let i = 2; i < Math.min(10, len); i++) lowE += this.freqBuf[i];
      for (let i = 10; i < Math.min(26, len); i++) midE += this.freqBuf[i];
      for (let i = 26; i < Math.min(54, len); i++) highE += this.freqBuf[i];
      lowE /= 8 * 255;
      midE /= 16 * 255;
      highE /= 28 * 255;
    }

    this.smoothEnergy = lerp(this.smoothEnergy, energy, energy > this.smoothEnergy ? 0.45 : 0.25);

    this.visemeHoldMs -= dtMs;
    if (this.smoothEnergy > 0.045) {
      // Live voice active: choose A / E / I / O / U based on formant ratios + optional vowel bias from caption tail
      if (this.visemeHoldMs <= 0) {
        const hint = this.extractTailVowelHint();
        let next = "mouth_A";
        if (this.smoothEnergy < 0.14) {
          next = highE > lowE ? "mouth_I" : "mouth_U";
        } else if (lowE > midE * 1.15 && lowE > highE * 1.35) {
          next = hint === "U" ? "mouth_U" : this.smoothEnergy > 0.42 ? "mouth_A" : "mouth_O";
        } else if (midE >= lowE && highE > 0.15) {
          next = hint === "I" ? "mouth_I" : "mouth_E";
        } else {
          next = hint ? `mouth_${hint}` : this.smoothEnergy > 0.35 ? "mouth_A" : "mouth_E";
        }
        this.activeViseme = next;
        this.visemeHoldMs = 78;
      }
      // Subtle jaw open stretch synced to amplitude
      if (this.mouthContainer) {
        const s = 1.0 + this.smoothEnergy * 0.14;
        this.mouthContainer.scale.set(1.0 + this.smoothEnergy * 0.04, s);
      }
    } else {
      // Quiet / paused state -> crisp non-speaking mouth shape
      if (this.behaviorState === "surprised" || this.interruptImpulse > 0.2) {
        this.activeViseme = this.behaviorState === "surprised" ? "mouth_O" : "mouth_neutral";
      } else if (
        this.behaviorState === "thinking" ||
        this.behaviorState === "curious"
      ) {
        this.activeViseme = "mouth_neutral";
      } else {
        this.activeViseme = "mouth_smile";
      }
      if (this.mouthContainer) {
        this.mouthContainer.scale.set(lerp(this.mouthContainer.scale.x, 1, 0.25), lerp(this.mouthContainer.scale.y, 1, 0.25));
      }
    }

    for (const [id, sp] of Object.entries(this.mouthSprites)) {
      sp.visible = id === this.activeViseme;
    }
  }

  private extractTailVowelHint(): "A" | "E" | "I" | "O" | "U" | null {
    if (!this.modelText) return null;
    const tail = this.modelText.slice(-8).toLowerCase();
    for (let i = tail.length - 1; i >= 0; i--) {
      const ch = tail[i];
      if (ch === "a") return "A";
      if (ch === "e") return "E";
      if (ch === "i" || ch === "y") return "I";
      if (ch === "o") return "O";
      if (ch === "u") return "U";
    }
    return null;
  }

  private updateFrame = () => {
    if (!this.app || this.destroyed) return;
    const dtMs = this.app.ticker.deltaMS;
    const dt = Math.min(dtMs / 1000, 0.05);
    this.elapsed += dt;
    this.interruptImpulse = Math.max(0, this.interruptImpulse - dt * 1.8);

    const motionMult = this.reducedMotion ? 0.15 : 1.0;

    // 1. Breathing & Pose Targets per Behavioral State
    const breath = Math.sin(this.elapsed * 2.05) * motionMult;
    const sway = Math.sin(this.elapsed * 0.9) * motionMult;
    this.gesturePhase += dt * (this.behaviorState === "speaking" ? 3.2 : 1.2);

    let targetHeadRot = degToRad(sway * 1.4);
    let targetHeadY = 0;
    let targetTorsoRot = degToRad(sway * 0.7);
    let targetTorsoScale = 1.0;
    let targetTorsoY = breath * -2.8;

    let targetArmL = { sh: degToRad(-1.2 + breath * 0.8), el: degToRad(2.2), wr: degToRad(sway * 1.8) };
    let targetArmR = { sh: degToRad(1.2 - breath * 0.8), el: degToRad(-2.2), wr: degToRad(-sway * 1.8) };
    let targetEye = { x: this.pointerNorm.x * 5.2, y: this.pointerNorm.y * 3.0 };
    let targetBrow = { lY: 0, rY: 0, lRot: 0, rRot: 0 };

    switch (this.behaviorState) {
      case "listening":
        targetTorsoScale = 1.012;
        targetHeadRot = degToRad(2.2 + this.pointerNorm.x * 2.5);
        targetBrow = { lY: -1.8, rY: -1.8, lRot: 0, rRot: 0 };
        targetArmL.el = degToRad(-5.5);
        targetArmR.el = degToRad(5.5);
        break;

      case "thinking":
        targetHeadRot = degToRad(-5.5 + sway * 0.8);
        targetTorsoRot = degToRad(-1.8);
        targetEye = { x: 3.4 + this.pointerNorm.x * 1.5, y: -2.2 + this.pointerNorm.y * 0.8 };
        targetBrow = { lY: -1.5, rY: 0.8, lRot: degToRad(3.5), rRot: degToRad(-3.5) };
        // Gentle pensive arm lift on right arm (shoulder slight out, forearm gently folded inward!)
        targetArmR = { sh: degToRad(5.0), el: degToRad(-16.0), wr: degToRad(-10.0) };
        targetArmL = { sh: degToRad(-2.0), el: degToRad(3.5), wr: degToRad(4.0) };
        break;

      case "speaking": {
        const phrase = Math.sin(this.gesturePhase) * motionMult;
        const accent = Math.sin(this.gesturePhase * 0.55 + 1.1) * motionMult;
        const boost = 1.0 + this.smoothEnergy * 0.8;
        targetHeadRot = degToRad(phrase * 3.2 * boost);
        targetHeadY = Math.sin(this.gesturePhase * 1.4) * (1.8 + this.smoothEnergy * 3.2) * motionMult;
        targetTorsoRot = degToRad(accent * 1.6);
        targetBrow = {
          lY: -1.6 - this.smoothEnergy * 3.2,
          rY: -1.6 - this.smoothEnergy * 3.2,
          lRot: 0,
          rRot: 0,
        };
        // Conversational expressive hand/forearm gestures synced to voice cadence
        targetArmL = {
          sh: degToRad(-3.5 - Math.max(0, phrase) * 4.0 * boost),
          el: degToRad(-9.0 - Math.sin(this.gesturePhase + 0.4) * 7.5 * boost),
          wr: degToRad(phrase * 9.0),
        };
        targetArmR = {
          sh: degToRad(3.5 + Math.max(0, -accent) * 4.0 * boost),
          el: degToRad(8.5 + Math.sin(this.gesturePhase + 2.0) * 6.5 * boost),
          wr: degToRad(-accent * 8.5),
        };
        break;
      }

      case "happy":
        targetHeadRot = degToRad(Math.sin(this.elapsed * 3.2) * 3.8 * motionMult);
        targetHeadY = Math.abs(Math.sin(this.elapsed * 3.2)) * -3.5 * motionMult;
        targetBrow = { lY: -3.2, rY: -3.2, lRot: degToRad(-2), rRot: degToRad(2) };
        targetArmL = { sh: degToRad(-5.5), el: degToRad(-11.0), wr: degToRad(8.0) };
        targetArmR = { sh: degToRad(5.5), el: degToRad(11.0), wr: degToRad(-8.0) };
        break;

      case "curious":
        targetHeadRot = degToRad(7.2);
        targetTorsoScale = 1.015;
        targetBrow = { lY: -3.6, rY: -0.6, lRot: degToRad(-3.5), rRot: degToRad(1.5) };
        targetArmL = { sh: degToRad(-3.0), el: degToRad(-7.0), wr: degToRad(6.0) };
        break;

      case "surprised":
        targetHeadY = -5.0 * motionMult;
        targetHeadRot = degToRad(-2.5);
        targetBrow = { lY: -5.2, rY: -5.2, lRot: 0, rRot: 0 };
        targetArmL = { sh: degToRad(-7.0), el: degToRad(-14.0), wr: degToRad(12.0) };
        targetArmR = { sh: degToRad(7.0), el: degToRad(14.0), wr: degToRad(-12.0) };
        break;

      case "interrupted":
        targetHeadRot = degToRad(-4.5 * Math.max(0.35, this.interruptImpulse));
        targetHeadY = -4.0 * this.interruptImpulse;
        targetTorsoRot = degToRad(-2.0 * this.interruptImpulse);
        targetBrow = { lY: -4.2, rY: -4.2, lRot: 0, rRot: 0 };
        targetArmL = { sh: degToRad(-4.0), el: degToRad(-12.0), wr: degToRad(10.0) };
        targetArmR = { sh: degToRad(4.0), el: degToRad(12.0), wr: degToRad(-10.0) };
        break;

      case "idle":
      default:
        // Micro natural gaze glance + calm head drift
        targetHeadRot = degToRad(sway * 1.5 + this.pointerNorm.x * 2.0);
        break;
    }

    // 2. Smooth Spring Interpolation on Bones
    const k = clamp(dt * 9.5, 0.05, 0.45);
    this.headCur.rot = lerp(this.headCur.rot, targetHeadRot, k);
    this.headCur.y = lerp(this.headCur.y, targetHeadY, k);

    this.torsoCur.rot = lerp(this.torsoCur.rot, targetTorsoRot, k);
    this.torsoCur.scaleY = lerp(this.torsoCur.scaleY, targetTorsoScale + breath * 0.005, k);
    this.torsoCur.scaleX = lerp(this.torsoCur.scaleX, targetTorsoScale - breath * 0.003, k);
    this.torsoCur.y = lerp(this.torsoCur.y, targetTorsoY, k);

    this.armLCur.sh = lerp(this.armLCur.sh, targetArmL.sh, k);
    this.armLCur.el = lerp(this.armLCur.el, targetArmL.el, k);
    this.armLCur.wr = lerp(this.armLCur.wr, targetArmL.wr, k);

    this.armRCur.sh = lerp(this.armRCur.sh, targetArmR.sh, k);
    this.armRCur.el = lerp(this.armRCur.el, targetArmR.el, k);
    this.armRCur.wr = lerp(this.armRCur.wr, targetArmR.wr, k);

    this.eyeCur.x = lerp(this.eyeCur.x, targetEye.x, clamp(dt * 12, 0.05, 0.5));
    this.eyeCur.y = lerp(this.eyeCur.y, targetEye.y, clamp(dt * 12, 0.05, 0.5));

    this.browCur.lY = lerp(this.browCur.lY, targetBrow.lY, k);
    this.browCur.rY = lerp(this.browCur.rY, targetBrow.rY, k);
    this.browCur.lRot = lerp(this.browCur.lRot, targetBrow.lRot, k);
    this.browCur.rRot = lerp(this.browCur.rRot, targetBrow.rRot, k);

    // Apply bone transforms
    if (this.bodyPivot && this.manifest) {
      this.bodyPivot.position.set(this.manifest.skeleton.root[0], this.manifest.skeleton.root[1] + this.torsoCur.y);
    }
    if (this.torsoBone) {
      this.torsoBone.rotation = this.torsoCur.rot;
      this.torsoBone.scale.set(this.torsoCur.scaleX, this.torsoCur.scaleY);
    }
    if (this.hipsBone) {
      this.hipsBone.rotation = -this.torsoCur.rot * 0.25;
    }
    if (this.legL && this.legR) {
      this.legL.rotation = this.torsoCur.rot * 0.25;
      this.legR.rotation = this.torsoCur.rot * 0.25;
    }

    if (this.shoulderLBone && this.elbowLBone && this.wristLBone) {
      this.shoulderLBone.rotation = this.armLCur.sh;
      this.elbowLBone.rotation = this.armLCur.el;
      this.wristLBone.rotation = this.armLCur.wr;
    }
    if (this.shoulderRBone && this.elbowRBone && this.wristRBone) {
      this.shoulderRBone.rotation = this.armRCur.sh;
      this.elbowRBone.rotation = this.armRCur.el;
      this.wristRBone.rotation = this.armRCur.wr;
    }
    if (this.headBone && this.manifest) {
      const sk = this.manifest.skeleton;
      this.headBone.rotation = this.headCur.rot;
      this.headBone.position.set(sk.head[0] - sk.neck[0], sk.head[1] - sk.neck[1] + this.headCur.y);
    }

    // 3. Pupils (cursor follow + surprised zoom) & Natural Periodic Blink
    if (this.pupilL && this.pupilR) {
      this.pupilL.position.set(this.pupilLBase.x + this.eyeCur.x, this.pupilLBase.y + this.eyeCur.y);
      this.pupilR.position.set(this.pupilRBase.x + this.eyeCur.x, this.pupilRBase.y + this.eyeCur.y);
      const pScale = this.behaviorState === "surprised" ? 0.92 : 1.0;
      this.pupilL.scale.set(pScale);
      this.pupilR.scale.set(pScale);
    }

    this.updateBlink(dt);

    if (this.browL && this.browR) {
      this.browL.position.set(this.browLBase.x, this.browLBase.y + this.browCur.lY);
      this.browR.position.set(this.browRBase.x, this.browRBase.y + this.browCur.rY);
      this.browL.rotation = this.browCur.lRot;
      this.browR.rotation = this.browCur.rRot;
    }

    // 4. Spring Hair & Skirt Mesh Physics
    const hairForce = (this.headCur.rot * 35.0 - this.hairSpring.angle) * 28.0 - this.hairSpring.vel * 6.5;
    this.hairSpring.vel += hairForce * dt;
    this.hairSpring.angle += this.hairSpring.vel * dt;

    if (this.ribbonSprite) {
      this.ribbonSprite.position.y = this.ribbonBaseY + Math.sin(this.elapsed * 2.1 + 0.6) * 1.4 * motionMult;
    }

    for (const item of this.meshItems) {
      const buf = item.mesh.geometry.getAttribute("aPosition").buffer;
      const data = buf.data as Float32Array;
      const rest = item.restCoords;
      const rows = item.vertsY;
      const cols = item.vertsX;
      for (let r = 0; r < rows; r++) {
        const vNorm = r / Math.max(1, rows - 1);
        const w = Math.max(0, (vNorm - item.anchorTopFraction) / (1 - item.anchorTopFraction));
        const flex = w * w; // quadratic bend toward loose hair/skirt tips!
        const wave =
          Math.sin(this.elapsed * 2.1 + item.phaseOffset - vNorm * 2.2) * item.ampX * flex * motionMult +
          this.hairSpring.angle * 18.0 * flex;
        const bob = Math.cos(this.elapsed * 1.7 + item.phaseOffset) * item.ampY * flex * motionMult;
        for (let c = 0; c < cols; c++) {
          const idx = (r * cols + c) * 2;
          data[idx] = rest[idx] + wave;
          data[idx + 1] = rest[idx + 1] + bob;
        }
      }
      buf.update();
    }

    // 5. Real-time Audio Lip-Sync + Syllable Switching
    this.analyzeAudioAndSelectMouth(dtMs);

    // Throttled diagnostics emission (for UI telemetry / verification tests)
    if (this.onDiagnostics && this.elapsed - this.lastDiagEmit > 0.08) {
      this.emitDiag(false);
    }
  };

  private updateBlink(dt: number) {
    if (!this.blinkState.active) {
      this.blinkState.timer -= dt;
      if (this.blinkState.timer <= 0) {
        this.blinkState.active = true;
        this.blinkState.closing = true;
        this.blinkState.progress = 0;
        this.blinkState.timer = 2.6 + Math.random() * 3.2;
      }
    } else {
      const speed = 13.0;
      if (this.blinkState.closing) {
        this.blinkState.progress += dt * speed;
        if (this.blinkState.progress >= 1) {
          this.blinkState.progress = 1;
          this.blinkState.closing = false;
        }
      } else {
        this.blinkState.progress -= dt * speed;
        if (this.blinkState.progress <= 0) {
          this.blinkState.progress = 0;
          this.blinkState.active = false;
        }
      }
    }

    const b = this.blinkState.progress;
    const isClosed = b >= 0.72;
    const openScaleY = (this.behaviorState === "surprised" ? 1.12 : 1.0) * Math.max(0.08, 1.0 - b * 0.9);

    if (this.eyeOpenL && this.eyeClosedL) {
      this.eyeOpenL.visible = !isClosed;
      this.eyeOpenL.scale.y = openScaleY;
      this.eyeClosedL.visible = isClosed;
    }
    if (this.eyeOpenR && this.eyeClosedR) {
      this.eyeOpenR.visible = !isClosed;
      this.eyeOpenR.scale.y = openScaleY;
      this.eyeClosedR.visible = isClosed;
    }
  }

  private emitDiag(ready: boolean) {
    this.lastDiagEmit = this.elapsed;
    this.onDiagnostics?.({
      ready,
      behaviorState: this.behaviorState,
      viseme: this.activeViseme,
      lipEnergy: Number(this.smoothEnergy.toFixed(3)),
      blinkAmount: Number(this.blinkState.progress.toFixed(2)),
    });
  }

  public destroy() {
    this.destroyed = true;
    window.removeEventListener("resize", this.handleResize);
    if (this.app) {
      this.app.ticker.remove(this.updateFrame);
      this.app.destroy(true, { children: true, texture: true });
      this.app = null;
    }
    this.host.innerHTML = "";
  }
}
