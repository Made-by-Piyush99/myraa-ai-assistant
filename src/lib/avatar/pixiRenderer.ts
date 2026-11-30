import {
  Application,
  Assets,
  Container,
  Graphics,
  MeshPlane,
  Sprite,
  Texture,
} from "pixi.js";
import type { MyraaAudioSession, LiveState } from "../audio";
import { AvatarAnimationStateMachine } from "./stateMachine";
import type {
  AvatarDiagnostics,
  BonePose,
  FacialState,
  RigManifest,
} from "./types";

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

interface DeformableMesh {
  id: string;
  mesh: MeshPlane;
  rest: Float32Array;
  vx: number;
  vy: number;
}

/**
 * Hierarchical PixiJS v8 Skeletal + Weighted Mesh Rig Renderer.
 * Implements complete 22-bone skeleton + spring cloth/hair + hand finger-curl mesh + transparent WebGL canvas.
 */
export class MyraaPixiAvatarRenderer {
  private host: HTMLElement;
  private app: Application | null = null;
  private manifest: RigManifest | null = null;
  private destroyed = false;

  public readonly sm = new AvatarAnimationStateMachine();

  // Hierarchical bone scene graph
  private stageRoot: Container | null = null;
  private rootContainer: Container | null = null;
  private pelvisBone: Container | null = null;
  private spineBone: Container | null = null;
  private chestBone: Container | null = null;
  private neckBone: Container | null = null;
  private headBone: Container | null = null;
  private tieBone: Container | null = null;

  // Arms (Shoulder -> Elbow -> Wrist -> Hand mesh)
  private shoulderL: Container | null = null;
  private elbowL: Container | null = null;
  private wristL: Container | null = null;
  private handMeshL: DeformableMesh | null = null;

  private shoulderR: Container | null = null;
  private elbowR: Container | null = null;
  private wristR: Container | null = null;
  private handMeshR: DeformableMesh | null = null;

  // Legs (Hip -> Knee -> Ankle -> Foot)
  private hipL: Container | null = null;
  private kneeL: Container | null = null;
  private ankleL: Container | null = null;

  private hipR: Container | null = null;
  private kneeR: Container | null = null;
  private ankleR: Container | null = null;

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
  private blushSprite: Sprite | null = null;
  private ribbonSprite: Sprite | null = null;
  private ribbonBaseY = 0;

  private mouthContainer: Container | null = null;
  private mouthSprites: Record<string, Sprite> = {};

  // Soft-body meshes (hair, skirt, torso spine bend)
  private hairBackContainer: Container | null = null;
  private hairMeshes: DeformableMesh[] = [];
  private skirtMesh: DeformableMesh | null = null;
  private torsoMesh: DeformableMesh | null = null;

  // Optional debug vector layer
  private debugGraphics: Graphics | null = null;

  private reducedMotion = false;
  private elapsed = 0;
  private fpsSamples: number[] = [];
  private currentFps = 60;
  private lastDiagEmit = 0;
  private onDiagnostics?: (diag: AvatarDiagnostics) => void;
  private onClickCallback?: () => void;
  private lastClickTime = 0;

  private lastStageScale = 0.36;

  constructor(
    host: HTMLElement,
    opts?: {
      onDiagnostics?: (diag: AvatarDiagnostics) => void;
      onCharacterClick?: () => void;
    }
  ) {
    this.host = host;
    this.onDiagnostics = opts?.onDiagnostics;
    this.onClickCallback = opts?.onCharacterClick;
    this.reducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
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

    const resp = await fetch("/assets/avatar/rig_manifest.json", { cache: "no-store" });
    if (!resp.ok) {
      throw new Error(`Failed loading rig_manifest.json (${resp.status})`);
    }
    const manifest: RigManifest = await resp.json();
    this.manifest = manifest;
    this.sm.setManifest(manifest);

    // Cache all transparent textures cleanly via PixiJS Assets loader
    const textures: Record<string, Texture> = {};
    await Promise.all(
      manifest.layers.map(async (lyr) => {
        textures[lyr.id] = await Assets.load<Texture>(`/assets/avatar/${lyr.file}`);
      })
    );

    if (this.destroyed) return;

    this.buildScene(manifest, textures);
    this.fitToViewport();

    window.addEventListener("resize", this.handleResize);
    app.ticker.add(this.onTick);

    this.emitDiag(true, 0, "smile");
  }

  public setSessionInputs(session: MyraaAudioSession | null, liveState: LiveState, modelText: string) {
    this.sm.setSessionContext(session, liveState, modelText);
  }

  public getCharacterScreenBounds(): { left: number; right: number; top: number; bottom: number; scale: number } | null {
    if (!this.stageRoot || !this.manifest) return null;
    const s = this.lastStageScale;
    const ox = this.stageRoot.position.x;
    const oy = this.stageRoot.position.y;
    const cx = ox + (768 + this.sm.getWorldX()) * s;
    return {
      left: Math.round(cx - 240 * s),
      right: Math.round(cx + 240 * s),
      top: Math.round(oy + 20 * s),
      bottom: Math.round(oy + 1525 * s),
      scale: Number(s.toFixed(4)),
    };
  }

  public setPointerNormalized(nx: number | null, ny: number | null) {
    this.sm.setPointerGaze(nx, ny);
  }

  public handleStageClick(clientX: number, clientY: number): boolean {
    if (!this.manifest || !this.stageRoot) return false;
    const rect = this.host.getBoundingClientRect();
    const localX = clientX - rect.left;
    const localY = clientY - rect.top;

    // Check if click falls inside character world bounding box (respecting horizontal walk!)
    const s = this.lastStageScale;
    const cx = this.stageRoot.position.x + (768 + this.sm.getWorldX()) * s;
    const halfW = 240 * s;
    const topY = this.stageRoot.position.y + 20 * s;
    const botY = this.stageRoot.position.y + 1515 * s;

    if (localX >= cx - halfW && localX <= cx + halfW && localY >= topY && localY <= botY) {
      const now = performance.now();
      if (now - this.lastClickTime > 1200) {
        this.lastClickTime = now;
        this.onClickCallback?.();
        return true;
      }
    }
    return false;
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

    // Keep full body (hair crown down to loafers) cleanly framed in open area BELOW header/toast and ABOVE subtitles & deck!
    const topClear = vh > 680 ? 106 : 68;
    const botClear = vh > 740 ? 268 : vh > 620 ? 232 : 160;
    const availH = Math.max(240, vh - topClear - botClear);
    const scale = Math.min((vw * 0.92) / cw, availH / ch);
    this.lastStageScale = scale;
    this.stageRoot.scale.set(scale);
    this.stageRoot.position.set((vw - cw * scale) * 0.5, topClear);
  }

  private buildScene(manifest: RigManifest, tex: Record<string, Texture>) {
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

    const makeDeformable = (
      id: string,
      parentOrigin: [number, number],
      vx: number,
      vy: number
    ): DeformableMesh => {
      const m = byId[id];
      const mesh = new MeshPlane({ texture: tex[id], verticesX: vx, verticesY: vy });
      mesh.position.set(m.x - parentOrigin[0], m.y - parentOrigin[1]);
      const buf = mesh.geometry.getAttribute("aPosition").buffer;
      const rest = new Float32Array(buf.data as Float32Array);
      return { id, mesh, rest, vx, vy };
    };

    // Root container positioned cleanly at ground level (bottom center [769, 1525])!
    const rootPt = sk.root;
    const rootContainer = new Container();
    rootContainer.position.set(rootPt[0], rootPt[1]);
    rootContainer.sortableChildren = true;
    this.rootContainer = rootContainer;
    stageRoot.addChild(rootContainer);

    // 1. Hair behind body (rotates subtly with pelvis/chest/head, deformable waves)
    const hairBack = new Container();
    hairBack.position.set(0, sk.head[1] - rootPt[1]);
    hairBack.zIndex = 0;
    this.hairBackContainer = hairBack;
    rootContainer.addChild(hairBack);
    const hairOrigin: [number, number] = [rootPt[0], sk.head[1]];
    const mBack = makeDeformable("back_hair", hairOrigin, 6, 12);
    const mSideL = makeDeformable("side_hair_l", hairOrigin, 5, 10);
    const mSideR = makeDeformable("side_hair_r", hairOrigin, 5, 10);
    this.hairMeshes.push(mBack, mSideL, mSideR);
    hairBack.addChild(mBack.mesh, mSideL.mesh, mSideR.mesh);

    // 2. Pelvis Bone (Center of mass + weight shift + hip articulation!)
    const pelvisPt = sk.pelvis;
    const pelvisBone = new Container();
    pelvisBone.position.set(pelvisPt[0] - rootPt[0], pelvisPt[1] - rootPt[1]);
    pelvisBone.sortableChildren = true;
    pelvisBone.zIndex = 2;
    this.pelvisBone = pelvisBone;
    rootContainer.addChild(pelvisBone);

    // Hierarchical Left & Right Leg Chains (Hip -> Thigh -> Knee -> LowerLeg -> Ankle -> Foot)
    const buildLegChain = (side: "l" | "r", hipPt: [number, number], kneePt: [number, number], anklePt: [number, number]) => {
      const hBone = new Container();
      hBone.position.set(hipPt[0] - pelvisPt[0], hipPt[1] - pelvisPt[1]);
      hBone.sortableChildren = true;
      hBone.zIndex = 1;
      pelvisBone.addChild(hBone);

      const thighSp = makeSprite(`upper_leg_${side}`, hipPt);
      thighSp.zIndex = 2; // thigh overlaps lower leg plug seamlessly!
      hBone.addChild(thighSp);

      const kBone = new Container();
      kBone.position.set(kneePt[0] - hipPt[0], kneePt[1] - hipPt[1]);
      kBone.sortableChildren = true;
      kBone.zIndex = 1;
      hBone.addChild(kBone);

      const calfSp = makeSprite(`lower_leg_${side}`, kneePt);
      calfSp.zIndex = 2; // sock overlaps ankle plug cleanly!
      kBone.addChild(calfSp);

      const aBone = new Container();
      aBone.position.set(anklePt[0] - kneePt[0], anklePt[1] - kneePt[1]);
      aBone.zIndex = 1;
      kBone.addChild(aBone);

      const footSp = makeSprite(`foot_${side}`, anklePt);
      aBone.addChild(footSp);

      return { hBone, kBone, aBone };
    };

    const legL = buildLegChain("l", sk.hip_l, sk.knee_l, sk.ankle_l);
    const legR = buildLegChain("r", sk.hip_r, sk.knee_r, sk.ankle_r);
    this.hipL = legL.hBone;
    this.kneeL = legL.kBone;
    this.ankleL = legL.aBone;
    this.hipR = legR.hBone;
    this.kneeR = legR.kBone;
    this.ankleR = legR.aBone;

    // 3. Spine Bone -> Chest Bone -> Arms, Neck, Head, Clothes
    const spinePt = sk.spine;
    const spineBone = new Container();
    spineBone.position.set(spinePt[0] - pelvisPt[0], spinePt[1] - pelvisPt[1]);
    spineBone.sortableChildren = true;
    spineBone.zIndex = 3;
    this.spineBone = spineBone;
    pelvisBone.addChild(spineBone);

    const chestPt = sk.chest;
    const chestBone = new Container();
    chestBone.position.set(chestPt[0] - spinePt[0], chestPt[1] - spinePt[1]);
    chestBone.sortableChildren = true;
    chestBone.zIndex = 3;
    this.chestBone = chestBone;
    spineBone.addChild(chestBone);

    // Skirt attaches on pelvis (renders IN FRONT of thighs/arms? Behind arms/clothes_top -> zIndex 4 inside pelvis!)
    const skirtDeform = makeDeformable("clothes_skirt", pelvisPt, 8, 8);
    skirtDeform.mesh.zIndex = 4;
    this.skirtMesh = skirtDeform;
    pelvisBone.addChild(skirtDeform.mesh);

    // Independent Arm Chains (Shoulder -> UpperArm + Elbow -> (HandMesh inside WristBone z=1 + Forearm z=2))
    const buildArmChain = (side: "l" | "r", shPt: [number, number], elPt: [number, number], wrPt: [number, number]) => {
      const shBone = new Container();
      shBone.position.set(shPt[0] - chestPt[0], shPt[1] - chestPt[1]);
      shBone.zIndex = 1; // sleeves attach neatly behind vest shoulder straps!
      chestBone.addChild(shBone);

      shBone.addChild(makeSprite(`upper_arm_${side}`, shPt));

      const elBone = new Container();
      elBone.position.set(elPt[0] - shPt[0], elPt[1] - shPt[1]);
      elBone.sortableChildren = true;
      shBone.addChild(elBone);

      const wrBone = new Container();
      wrBone.position.set(wrPt[0] - elPt[0], wrPt[1] - elPt[1]);
      wrBone.zIndex = 1; // hidden wrist plug sits tucked cleanly inside navy cuff!
      elBone.addChild(wrBone);

      // Deformable MeshPlane for hand (smoothly relaxes/curls fingers inward vs opening cleanly!)
      const handMesh = makeDeformable(`hand_${side}`, wrPt, 6, 6);
      wrBone.addChild(handMesh.mesh);

      const foreSp = makeSprite(`forearm_${side}`, elPt);
      foreSp.zIndex = 2;
      elBone.addChild(foreSp);

      return { shBone, elBone, wrBone, handMesh };
    };

    const aL = buildArmChain("l", sk.shoulder_l, sk.elbow_l, sk.wrist_l);
    const aR = buildArmChain("r", sk.shoulder_r, sk.elbow_r, sk.wrist_r);
    this.shoulderL = aL.shBone;
    this.elbowL = aL.elBone;
    this.wristL = aL.wrBone;
    this.handMeshL = aL.handMesh;
    this.shoulderR = aR.shBone;
    this.elbowR = aR.elBone;
    this.wristR = aR.wrBone;
    this.handMeshR = aR.handMesh;

    // Neck torso base + weighted multi-bone MeshPlane `clothes_top` + swaying `tie`
    const neckTorso = makeSprite("neck_torso", chestPt);
    neckTorso.zIndex = 3;
    chestBone.addChild(neckTorso);

    const torsoDeform = makeDeformable("clothes_top", chestPt, 8, 12);
    torsoDeform.mesh.zIndex = 5;
    this.torsoMesh = torsoDeform;
    chestBone.addChild(torsoDeform.mesh);

    const tiePt = sk.tie;
    const tieBone = new Container();
    tieBone.position.set(tiePt[0] - chestPt[0], tiePt[1] - chestPt[1]);
    tieBone.zIndex = 6;
    this.tieBone = tieBone;
    chestBone.addChild(tieBone);
    tieBone.addChild(makeSprite("tie", tiePt));

    // 4. Neck -> Head Bone Hierarchy
    const neckPt = sk.neck;
    const neckBone = new Container();
    neckBone.position.set(neckPt[0] - chestPt[0], neckPt[1] - chestPt[1]);
    neckBone.zIndex = 8;
    this.neckBone = neckBone;
    chestBone.addChild(neckBone);

    const headPt = sk.head;
    const headBone = new Container();
    headBone.position.set(headPt[0] - neckPt[0], headPt[1] - neckPt[1]);
    this.headBone = headBone;
    neckBone.addChild(headBone);

    headBone.addChild(makeSprite("ear_l", headPt));
    headBone.addChild(makeSprite("ear_r", headPt));
    headBone.addChild(makeSprite("face_base", headPt));

    const blushSp = makeSprite("cheek_blush", headPt);
    blushSp.alpha = 0.25;
    this.blushSprite = blushSp;
    headBone.addChild(blushSp);

    // Eyes (Independent L/R sclera mask + pupil tracking + closed lashes)
    const buildEye = (side: "l" | "r") => {
      const ewM = byId[`eye_white_${side}`];
      const eyeCX = ewM.x + ewM.width * 0.5 - headPt[0];
      const eyeCY = ewM.y + ewM.height * 0.55 - headPt[1];

      const openWrap = new Container();
      openWrap.position.set(eyeCX, eyeCY);
      headBone.addChild(openWrap);

      const eyeAnchor: [number, number] = [headPt[0] + eyeCX, headPt[1] + eyeCY];
      openWrap.addChild(makeSprite(`eye_white_${side}`, eyeAnchor));

      const clip = new Graphics();
      clip.ellipse(0, -1, ewM.width * 0.44, ewM.height * 0.52);
      clip.fill(0xffffff);
      openWrap.addChild(clip);

      const pupilSp = makeSprite(`pupil_${side}`, eyeAnchor);
      pupilSp.mask = clip;
      openWrap.addChild(pupilSp);

      openWrap.addChild(makeSprite(`eyelash_${side}`, eyeAnchor));

      const closedSp = makeSprite(`eye_closed_${side}`, headPt);
      closedSp.visible = false;
      headBone.addChild(closedSp);

      return { openWrap, closedSp, pupilSp, pupilBase: { x: pupilSp.position.x, y: pupilSp.position.y } };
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

    // Eyebrows (centered anchor for tilt/lift)
    const makeBrow = (id: string) => {
      const m = byId[id];
      const sp = new Sprite(tex[id]);
      sp.anchor.set(0.5, 0.5);
      sp.position.set(m.x + m.width * 0.5 - headPt[0], m.y + m.height * 0.5 - headPt[1]);
      headBone.addChild(sp);
      return { sp, base: { x: sp.position.x, y: sp.position.y } };
    };
    const bL = makeBrow("eyebrow_l");
    const bR = makeBrow("eyebrow_r");
    this.browL = bL.sp;
    this.browLBase = bL.base;
    this.browR = bR.sp;
    this.browRBase = bR.base;

    headBone.addChild(makeSprite("nose", headPt));

    // All 9 Mouth Viseme Layers (Neutral, Smile, A, E, I, O, U, MBP, FV)
    const mouthPt = sk.mouth;
    const mouthContainer = new Container();
    mouthContainer.position.set(mouthPt[0] - headPt[0], mouthPt[1] - headPt[1]);
    this.mouthContainer = mouthContainer;
    headBone.addChild(mouthContainer);

    for (const vid of ["neutral", "smile", "A", "E", "I", "O", "U", "MBP", "FV"]) {
      const id = `mouth_${vid}`;
      const sp = makeSprite(id, mouthPt);
      sp.visible = vid === "smile";
      mouthContainer.addChild(sp);
      this.mouthSprites[vid] = sp;
    }

    // Front hair mesh & temple ribbon
    const mFront = makeDeformable("front_hair", headPt, 6, 7);
    this.hairMeshes.push(mFront);
    headBone.addChild(mFront.mesh);

    const rib = makeSprite("hair_ribbon", headPt);
    this.ribbonSprite = rib;
    this.ribbonBaseY = rib.position.y;
    headBone.addChild(rib);

    // Developer Debug Visualization Layer (Bones, Joint Pivots, Mesh Grid)
    const dbg = new Graphics();
    dbg.zIndex = 999;
    this.debugGraphics = dbg;
    stageRoot.addChild(dbg);
  }

  private onTick = () => {
    if (!this.app || this.destroyed || !this.manifest) return;
    const dtMs = this.app.ticker.deltaMS;
    const dtSec = dtMs / 1000;
    this.elapsed += Math.min(dtSec, 0.05);

    if (dtMs > 0 && dtMs < 200) {
      this.fpsSamples.push(1000 / dtMs);
      if (this.fpsSamples.length > 30) this.fpsSamples.shift();
      this.currentFps = Math.round(
        this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length
      );
    }

    const { pose, facial, worldX } = this.sm.update(dtSec, this.reducedMotion);
    this.applyPoseToBones(pose, facial, worldX);
    this.updateMeshes(pose, dtSec);
    this.drawDebugOverlay();

    if (this.onDiagnostics && this.elapsed - this.lastDiagEmit > 0.08) {
      this.emitDiag(true, facial.mouthOpen, facial.viseme);
    }
  };

  private applyPoseToBones(pose: BonePose, facial: FacialState, worldX: number) {
    if (!this.manifest) return;
    const sk = this.manifest.skeleton;

    if (this.rootContainer) {
      this.rootContainer.position.set(sk.root[0] + worldX, sk.root[1] + pose.rootYOffset);
      this.rootContainer.scale.set(pose.rootScaleX, 1.0);
    }

    if (this.pelvisBone) {
      this.pelvisBone.position.set(sk.pelvis[0] - sk.root[0] + pose.pelvisX, sk.pelvis[1] - sk.root[1] + pose.pelvisY);
      this.pelvisBone.rotation = pose.pelvisRot;
    }

    if (this.spineBone) this.spineBone.rotation = pose.spineRot;
    if (this.chestBone) this.chestBone.rotation = pose.chestRot;
    if (this.neckBone) this.neckBone.rotation = pose.neckRot;

    if (this.headBone) {
      this.headBone.position.set(sk.head[0] - sk.neck[0], sk.head[1] - sk.neck[1] + pose.headY);
      this.headBone.rotation = pose.headRot;
    }

    if (this.tieBone) {
      this.tieBone.rotation = this.sm.physics.tieAngle;
    }

    // Arms
    if (this.shoulderL && this.elbowL && this.wristL) {
      this.shoulderL.rotation = pose.shoulderL;
      this.elbowL.rotation = pose.elbowL;
      this.wristL.rotation = pose.wristL;
      this.wristL.scale.set(pose.handFoldL, 1.0);
    }
    if (this.shoulderR && this.elbowR && this.wristR) {
      this.shoulderR.rotation = pose.shoulderR;
      this.elbowR.rotation = pose.elbowR;
      this.wristR.rotation = pose.wristR;
      this.wristR.scale.set(pose.handFoldR, 1.0);
    }

    // Legs (Hierarchical Hip -> Knee + Foreshortening -> Ankle + Foot Grounding!)
    if (this.hipL && this.kneeL && this.ankleL) {
      this.hipL.rotation = pose.hipL;
      this.kneeL.rotation = pose.kneeL;
      this.kneeL.scale.set(1.0, pose.legScaleL);
      this.ankleL.rotation = pose.ankleL + pose.footRotL;
    }
    if (this.hipR && this.kneeR && this.ankleR) {
      this.hipR.rotation = pose.hipR;
      this.kneeR.rotation = pose.kneeR;
      this.kneeR.scale.set(1.0, pose.legScaleR);
      this.ankleR.rotation = pose.ankleR + pose.footRotR;
    }

    // Back Hair container tracks gentle fraction of pelvis + head tilt
    if (this.hairBackContainer) {
      this.hairBackContainer.position.set(pose.pelvisX * 0.5, sk.head[1] - sk.root[1] + pose.pelvisY * 0.8 + pose.headY * 0.7);
      this.hairBackContainer.rotation = pose.spineRot * 0.5 + pose.headRot * 0.35;
    }

    // Eyes: independent Left/Right eye openness & cursor gaze pupils
    const applyEye = (
      openWrap: Container | null,
      closedSp: Sprite | null,
      pupil: Sprite | null,
      base: { x: number; y: number },
      openVal: number
    ) => {
      const closed = openVal < 0.28;
      if (openWrap) {
        openWrap.visible = !closed;
        openWrap.scale.y = Math.max(0.1, openVal);
      }
      if (closedSp) {
        closedSp.visible = closed;
      }
      if (pupil) {
        pupil.position.set(base.x + facial.gazeX * 5.2, base.y + facial.gazeY * 3.0);
      }
    };
    applyEye(this.eyeOpenL, this.eyeClosedL, this.pupilL, this.pupilLBase, facial.leftEyeOpen);
    applyEye(this.eyeOpenR, this.eyeClosedR, this.pupilR, this.pupilRBase, facial.rightEyeOpen);

    // Eyebrows & Cheek Blush
    if (this.browL) {
      this.browL.position.set(this.browLBase.x, this.browLBase.y + facial.browLHeight);
      this.browL.rotation = facial.browLAngle;
    }
    if (this.browR) {
      this.browR.position.set(this.browRBase.x, this.browRBase.y + facial.browRHeight);
      this.browR.rotation = facial.browRAngle;
    }
    if (this.blushSprite) {
      this.blushSprite.alpha = facial.blushIntensity * 0.65;
      this.blushSprite.visible = facial.blushIntensity > 0.04;
    }
    if (this.ribbonSprite) {
      this.ribbonSprite.position.y = this.ribbonBaseY + this.sm.physics.verticalLag * 0.14;
    }

    // Mouth Visemes & Width/Openness Modulation
    if (this.mouthContainer) {
      const stretchY = 0.94 + facial.mouthOpen * 0.14;
      this.mouthContainer.scale.set(facial.mouthWidth, stretchY);
    }
    for (const [k, sp] of Object.entries(this.mouthSprites)) {
      sp.visible = k === facial.viseme;
    }
  }

  private updateMeshes(pose: BonePose, _dt: number) {
    const ph = this.sm.physics;
    const mScale = this.reducedMotion ? 0.15 : 1.0;

    // 1. Soft-body Hair Meshes (Back, Side L/R, Front bangs)
    for (const hm of this.hairMeshes) {
      const buf = hm.mesh.geometry.getAttribute("aPosition").buffer;
      const data = buf.data as Float32Array;
      const rest = hm.rest;
      const isFront = hm.id === "front_hair";
      const ampX = isFront ? 2.4 : 6.0;
      const springMult = isFront ? 10 : 58;

      for (let r = 0; r < hm.vy; r++) {
        const vNorm = r / Math.max(1, hm.vy - 1);
        const w = Math.max(0, (vNorm - 0.12) / 0.88);
        const flex = w * w;
        const sway =
          Math.sin(this.elapsed * 2.0 - vNorm * 2.3 + (hm.id === "side_hair_l" ? 0.8 : hm.id === "side_hair_r" ? 1.7 : 0)) *
            ampX *
            flex *
            mScale +
          ph.hairAngle * springMult * flex;
        const liftY = -Math.abs(ph.verticalLag) * flex * (isFront ? 0.25 : 0.75);
        for (let c = 0; c < hm.vx; c++) {
          const i = (r * hm.vx + c) * 2;
          data[i] = rest[i] + sway;
          data[i + 1] = rest[i + 1] + liftY;
        }
      }
      buf.update();
    }

    // 2. Skirt Weighted Mesh Pleats
    if (this.skirtMesh) {
      const sm = this.skirtMesh;
      const buf = sm.mesh.geometry.getAttribute("aPosition").buffer;
      const data = buf.data as Float32Array;
      const rest = sm.rest;
      for (let r = 0; r < sm.vy; r++) {
        const vNorm = r / Math.max(1, sm.vy - 1);
        const flex = vNorm * vNorm;
        const wave =
          ph.skirtLag * 52 * flex +
          Math.sin(this.elapsed * 1.9 + vNorm * 1.5) * 2.5 * flex * mScale;
        const flareY = -ph.verticalLag * 0.45 * flex;
        for (let c = 0; c < sm.vx; c++) {
          const uNorm = c / Math.max(1, sm.vx - 1) - 0.5;
          const flareX = uNorm * Math.abs(ph.verticalLag) * 0.4 * flex;
          const i = (r * sm.vx + c) * 2;
          data[i] = rest[i] + wave + flareX;
          data[i + 1] = rest[i + 1] + flareY;
        }
      }
      buf.update();
    }

    // 3. Weighted Torso Mesh (`clothes_top`) Bending Smoothly Across Pelvis->Spine->Chest!
    if (this.torsoMesh) {
      const tm = this.torsoMesh;
      const buf = tm.mesh.geometry.getAttribute("aPosition").buffer;
      const data = buf.data as Float32Array;
      const rest = tm.rest;
      const twistShift = pose.spineRot * -45 + pose.pelvisX * 0.15;
      for (let r = 0; r < tm.vy; r++) {
        const vNorm = r / Math.max(1, tm.vy - 1); // 0 = neck/shoulders, 1 = bottom vest hem!
        // Linear/smooth interpolation so vest hem matches pelvis while upper collar tracks chest!
        const dx = twistShift * vNorm;
        for (let c = 0; c < tm.vx; c++) {
          const i = (r * tm.vx + c) * 2;
          data[i] = rest[i] + dx;
          data[i + 1] = rest[i + 1];
        }
      }
      buf.update();
    }

    // 4. Hand Open/Relax Finger-Curl Mesh Deformation (`hand_l`, `hand_r`)
    // When handOpen -> 0.15 (relaxed idle/walk), outer lower finger tips smoothly curl gently inward!
    const deformHand = (hm: DeformableMesh | null, openVal: number, isLeft: boolean) => {
      if (!hm) return;
      const buf = hm.mesh.geometry.getAttribute("aPosition").buffer;
      const data = buf.data as Float32Array;
      const rest = hm.rest;
      // clamp relaxation curve: openVal=1 -> 0 curl, openVal=0 -> inward curl, openVal<0 -> fist cup
      const curl = clamp(1.0 - openVal, 0, 1.35);
      const dirInward = isLeft ? -1 : 1;
      for (let r = 0; r < hm.vy; r++) {
        const vNorm = r / Math.max(1, hm.vy - 1);
        const fingerMask = Math.max(0, (vNorm - 0.36) / 0.64);
        const w = fingerMask * fingerMask;
        for (let c = 0; c < hm.vx; c++) {
          const uNorm = c / Math.max(1, hm.vx - 1) - 0.5;
          const i = (r * hm.vx + c) * 2;
          // Squeeze splayed finger width gently & curl upward smoothly along palm arc!
          data[i] = rest[i] + (-uNorm * 14 * curl + dirInward * 3.5 * curl) * w;
          data[i + 1] = rest[i + 1] - 11.5 * curl * w;
        }
      }
      buf.update();
    };
    deformHand(this.handMeshL, pose.handOpenL, true);
    deformHand(this.handMeshR, pose.handOpenR, false);
  }

  private drawDebugOverlay() {
    const g = this.debugGraphics;
    if (!g) return;
    g.clear();

    const dbg = this.sm.debug;
    if (!dbg.enabled || (!dbg.showBones && !dbg.showPivots && !dbg.showMesh)) return;
    if (!this.stageRoot) return;

    const toStage = (c: Container | null): [number, number] | null => {
      if (!c) return null;
      const pt = this.stageRoot!.toLocal({ x: 0, y: 0 }, c);
      return [pt.x, pt.y];
    };

    const drawLink = (a: Container | null, b: Container | null, col = 0x22d3ee) => {
      if (!dbg.showBones) return;
      const pa = toStage(a);
      const pb = toStage(b);
      if (pa && pb) {
        g.moveTo(pa[0], pa[1]);
        g.lineTo(pb[0], pb[1]);
        g.stroke({ width: 3, color: col, alpha: 0.9 });
      }
    };

    const drawJoint = (c: Container | null, col = 0x34d399) => {
      if (!dbg.showPivots) return;
      const pt = toStage(c);
      if (pt) {
        g.circle(pt[0], pt[1], 7);
        g.fill({ color: col, alpha: 0.95 });
      }
    };

    // Draw full skeletal chains cleanly
    drawLink(this.rootContainer, this.pelvisBone, 0xa855f7);
    drawLink(this.pelvisBone, this.spineBone, 0x22d3ee);
    drawLink(this.spineBone, this.chestBone, 0x22d3ee);
    drawLink(this.chestBone, this.neckBone, 0x22d3ee);
    drawLink(this.neckBone, this.headBone, 0x22d3ee);

    drawLink(this.chestBone, this.shoulderL, 0x38bdf8);
    drawLink(this.shoulderL, this.elbowL, 0x38bdf8);
    drawLink(this.elbowL, this.wristL, 0x38bdf8);

    drawLink(this.chestBone, this.shoulderR, 0x38bdf8);
    drawLink(this.shoulderR, this.elbowR, 0x38bdf8);
    drawLink(this.elbowR, this.wristR, 0x38bdf8);

    drawLink(this.pelvisBone, this.hipL, 0xf59e0b);
    drawLink(this.hipL, this.kneeL, 0xf59e0b);
    drawLink(this.kneeL, this.ankleL, 0xf59e0b);

    drawLink(this.pelvisBone, this.hipR, 0xf59e0b);
    drawLink(this.hipR, this.kneeR, 0xf59e0b);
    drawLink(this.kneeR, this.ankleR, 0xf59e0b);

    for (const j of [
      this.rootContainer,
      this.pelvisBone,
      this.spineBone,
      this.chestBone,
      this.neckBone,
      this.headBone,
      this.shoulderL,
      this.elbowL,
      this.wristL,
      this.shoulderR,
      this.elbowR,
      this.wristR,
      this.hipL,
      this.kneeL,
      this.ankleL,
      this.hipR,
      this.kneeR,
      this.ankleR,
    ]) {
      drawJoint(j, 0x10b981);
    }

    if (dbg.showMesh) {
      const meshes: DeformableMesh[] = [...this.hairMeshes];
      if (this.skirtMesh) meshes.push(this.skirtMesh);
      if (this.torsoMesh) meshes.push(this.torsoMesh);
      if (this.handMeshL) meshes.push(this.handMeshL);
      if (this.handMeshR) meshes.push(this.handMeshR);

      for (const m of meshes) {
        const buf = m.mesh.geometry.getAttribute("aPosition").buffer.data as Float32Array;
        const p0 = this.stageRoot.toLocal({ x: 0, y: 0 }, m.mesh);
        for (let r = 0; r < m.vy; r++) {
          for (let c = 0; c < m.vx; c++) {
            const idx = (r * m.vx + c) * 2;
            const px = p0.x + buf[idx];
            const py = p0.y + buf[idx + 1];
            if (c + 1 < m.vx) {
              const ni = (r * m.vx + (c + 1)) * 2;
              g.moveTo(px, py);
              g.lineTo(p0.x + buf[ni], p0.y + buf[ni + 1]);
            }
            if (r + 1 < m.vy) {
              const di = ((r + 1) * m.vx + c) * 2;
              g.moveTo(px, py);
              g.lineTo(p0.x + buf[di], p0.y + buf[di + 1]);
            }
          }
        }
        g.stroke({ width: 1.2, color: 0xfb923c, alpha: 0.45 });
      }
    }
  }

  private emitDiag(ready: boolean, mouthOpen: number, viseme: AvatarDiagnostics["viseme"]) {
    this.lastDiagEmit = this.elapsed;
    const expr = this.sm.getExpression();
    this.onDiagnostics?.({
      ready,
      fps: this.currentFps,
      state: this.sm.getState(),
      baseClip: this.sm.getBaseClip(),
      upperClip: this.sm.getUpperClip(),
      expression: expr.name,
      expressionIntensity: expr.intensity,
      viseme,
      mouthOpen: Number(mouthOpen.toFixed(3)),
      lipEnergy: Number(this.sm.getSmoothEnergy().toFixed(3)),
      blinkAmount: Number(this.sm.getBlinkProgress().toFixed(2)),
      worldXOffsetPx: Math.round(this.sm.getWorldX()),
      facingDir: this.sm.getFacingDir(),
    });
  }

  public destroy() {
    this.destroyed = true;
    window.removeEventListener("resize", this.handleResize);
    if (this.app) {
      this.app.ticker.remove(this.onTick);
      this.app.destroy(true, { children: true, texture: true });
      this.app = null;
    }
    this.host.innerHTML = "";
  }
}
