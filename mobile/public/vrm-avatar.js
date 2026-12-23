/**
 * MYRAA Mobile 2.0 — Interactive 3D VRM Avatar Renderer
 * Lazy-loaded Three.js + @pixiv/three-vrm engine with real-time Web Audio lip-sync,
 * natural blinking, breathing, touch rotation, and graceful resource disposal.
 */

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";

const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const lerp = (a, b, t) => a + (b - a) * t;

export class MyraaMobile3DAvatar {
  constructor(container, { onProgress, onReady, onError } = {}) {
    this.container = container;
    this.onProgress = onProgress;
    this.onReady = onReady;
    this.onError = onError;

    this.scene = new THREE.Scene();
    const w = Math.max(container.clientWidth || 320, 240);
    const h = Math.max(container.clientHeight || 300, 240);

    this.camera = new THREE.PerspectiveCamera(26, w / h, 0.1, 20);
    this.camera.position.set(0, 1.38, 1.55);

    this.renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: true,
      powerPreference: "high-performance",
      premultipliedAlpha: true
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.renderer.domElement.style.width = "100%";
    this.renderer.domElement.style.height = "100%";
    this.renderer.domElement.style.display = "block";
    this.container.innerHTML = "";
    this.container.appendChild(this.renderer.domElement);

    // 3-point soft anime lighting
    this.scene.add(new THREE.HemisphereLight(0xf2f7ff, 0x262d42, 0.92));

    const keyLight = new THREE.DirectionalLight(0xfff7ee, 1.55);
    keyLight.position.set(1.5, 2.4, 2.2);
    this.scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xcfe4ff, 0.72);
    fillLight.position.set(-1.6, 1.2, 1.4);
    this.scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xd9e8ff, 0.85);
    rimLight.position.set(-0.3, 2.0, -2.0);
    this.scene.add(rimLight);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.enablePan = false;
    this.controls.enableZoom = true;
    this.controls.minDistance = 0.95;
    this.controls.maxDistance = 2.9;
    this.controls.minPolarAngle = Math.PI * 0.28;
    this.controls.maxPolarAngle = Math.PI * 0.62;
    this.controls.target.set(0, 1.28, 0);
    this.controls.update();

    this.lookAtTarget = new THREE.Object3D();
    this.lookAtTarget.position.set(0, 1.42, 2.2);
    this.scene.add(this.lookAtTarget);

    this.vrm = null;
    this.analyser = null;
    this.liveState = "idle"; // idle | connecting | listening | speaking
    this.gesture = null; // { name, elapsed, duration }
    this.destroyed = false;
    this.rafId = 0;
    this.lastMs = performance.now();
    this.elapsedSec = 0;

    // Blink & Lip-sync preallocated state
    this.blinkWait = 2.8;
    this.blinkActive = false;
    this.blinkElapsed = 0;
    this.blinkValue = 0;
    this.smoothEnergy = 0;
    this.mouthWeights = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    this.freqBuf = null;
    this.timeBuf = null;
    this.reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches || false;

    this.resizeObserver = typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => this.handleResize())
      : null;
    if (this.resizeObserver) {
      this.resizeObserver.observe(this.container);
    } else {
      window.addEventListener("resize", this.handleResize);
    }
  }

  handleResize = () => {
    if (this.destroyed) return;
    const w = Math.max(this.container.clientWidth || 300, 220);
    const h = Math.max(this.container.clientHeight || 280, 220);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
  };

  async init(modelUrl = "/assets/avatar3d/MYRAA.vrm") {
    try {
      const loader = new GLTFLoader();
      loader.register((parser) => new VRMLoaderPlugin(parser));

      const gltf = await loader.loadAsync(modelUrl, (ev) => {
        if (ev.total > 0 && this.onProgress) {
          this.onProgress(Math.min(99, Math.round((ev.loaded / ev.total) * 100)));
        }
      });

      if (this.destroyed) return;
      const vrm = gltf.userData.vrm;
      if (!vrm) throw new Error("VRM data missing in loaded model");

      VRMUtils.removeUnnecessaryVertices(gltf.scene);
      VRMUtils.combineSkeletons(gltf.scene);
      VRMUtils.rotateVRM0(vrm);

      vrm.scene.traverse((obj) => {
        obj.frustumCulled = false;
      });

      if (vrm.lookAt) {
        vrm.lookAt.target = this.lookAtTarget;
      }

      this.vrm = vrm;
      this.scene.add(vrm.scene);
      this.applyPose(0.016);
      vrm.springBoneManager?.reset();

      if (this.onProgress) this.onProgress(100);
      if (this.onReady) this.onReady();

      this.lastMs = performance.now();
      this.animate();
    } catch (err) {
      if (this.onError) this.onError(err);
      else console.error("[3D VRM] Init error:", err);
    }
  }

  setState(liveState, analyser = null) {
    this.liveState = liveState;
    if (analyser) this.analyser = analyser;
  }

  triggerGesture(name = "wave") {
    const duration = name === "wave" ? 2.1 : name === "nod" ? 1.1 : 1.8;
    this.gesture = { name, elapsed: 0, duration };
  }

  animate = () => {
    if (this.destroyed) return;
    this.rafId = requestAnimationFrame(this.animate);

    if (document.hidden) {
      this.lastMs = performance.now();
      return;
    }

    const now = performance.now();
    const dt = clamp((now - this.lastMs) / 1000, 0.001, 0.045);
    this.lastMs = now;
    this.elapsedSec += dt;

    this.controls.update();
    if (this.vrm) {
      this.applyPose(dt);
    }
    this.renderer.render(this.scene, this.camera);
  };

  updateLipSync() {
    let rawRms = 0;
    let lowE = 0;
    let midE = 0;

    if (this.analyser && this.liveState === "speaking") {
      const len = this.analyser.frequencyBinCount;
      if (!this.freqBuf || this.freqBuf.length !== len) {
        this.freqBuf = new Uint8Array(len);
        this.timeBuf = new Uint8Array(len);
      }
      this.analyser.getByteFrequencyData(this.freqBuf);
      this.analyser.getByteTimeDomainData(this.timeBuf);

      let sumSq = 0;
      for (let i = 0; i < len; i++) {
        const v = (this.timeBuf[i] - 128) / 128;
        sumSq += v * v;
      }
      rawRms = clamp(Math.sqrt(sumSq / len) * 4.2, 0, 1);
      for (let i = 2; i < Math.min(10, len); i++) lowE += this.freqBuf[i];
      for (let i = 10; i < Math.min(26, len); i++) midE += this.freqBuf[i];
      lowE /= 8 * 255;
      midE /= 16 * 255;
    }

    this.smoothEnergy = lerp(this.smoothEnergy, rawRms, rawRms > this.smoothEnergy ? 0.55 : 0.32);
    if (this.smoothEnergy < 0.045) this.smoothEnergy = 0;

    const amp = clamp(this.smoothEnergy * 1.1, 0, 0.9);
    const targetAA = lowE >= midE ? amp : amp * 0.45;
    const targetIH = midE > lowE ? amp * 0.8 : amp * 0.25;
    const targetOU = amp * 0.3;

    this.mouthWeights.aa = lerp(this.mouthWeights.aa, targetAA, 0.42);
    this.mouthWeights.ih = lerp(this.mouthWeights.ih, targetIH, 0.42);
    this.mouthWeights.ou = lerp(this.mouthWeights.ou, targetOU, 0.42);
  }

  applyPose(dt) {
    const t = this.reducedMotion ? 0 : this.elapsedSec;
    const hm = this.vrm.humanoid;
    const setRot = (bone, x, y, z) => {
      const n = hm.getNormalizedBoneNode(bone);
      if (n) n.rotation.set(x, y, z);
    };

    // Soft breathing & idle sway
    const breath = Math.sin(t * 1.8) * 0.025;
    const sway = Math.sin(t * 0.85) * 0.022;
    setRot("hips", 0, sway * 0.5, sway * 0.35);
    setRot("spine", breath * 0.5, 0, sway * 0.4);
    setRot("chest", breath, 0, 0);

    // Head subtle expression
    let headX = breath * 0.6;
    let headY = Math.sin(t * 0.55) * 0.06;
    let headZ = Math.cos(t * 0.7) * 0.03;

    if (this.liveState === "connecting") {
      headZ += 0.11;
      headX -= 0.05;
    } else if (this.liveState === "speaking") {
      headX += Math.sin(t * 4.5) * 0.035 * Math.max(0.3, this.smoothEnergy);
      headY += Math.sin(t * 2.1) * 0.045;
    }

    // Natural relaxed arms (VRM T-pose down to sides)
    let rUpperX = 0.06;
    let rUpperZ = -1.16 + Math.sin(t * 1.4) * 0.02;
    let rLowerX = 0.08;
    let rLowerZ = -0.18;
    let lUpperX = 0.06;
    let lUpperZ = 1.16 - Math.sin(t * 1.4) * 0.02;
    let lLowerX = 0.08;
    let lLowerZ = 0.18;

    // Active interactive gesture
    if (this.gesture) {
      this.gesture.elapsed += dt;
      const p = clamp(this.gesture.elapsed / this.gesture.duration, 0, 1);
      const env = Math.sin(p * Math.PI);
      if (this.gesture.name === "wave") {
        rUpperZ = lerp(rUpperZ, 0.55, env);
        rUpperX = lerp(rUpperX, -0.35, env);
        rLowerZ = lerp(rLowerZ, 0.75 + Math.sin(t * 11) * 0.32, env);
      } else if (this.gesture.name === "nod") {
        headX += Math.sin(p * Math.PI * 3) * 0.16;
      }
      if (p >= 1) this.gesture = null;
    }

    setRot("head", headX, headY, headZ);
    setRot("neck", headX * 0.35, headY * 0.35, 0);
    setRot("rightUpperArm", rUpperX, 0, rUpperZ);
    setRot("rightLowerArm", rLowerX, 0, rLowerZ);
    setRot("leftUpperArm", lUpperX, 0, lUpperZ);
    setRot("leftLowerArm", lLowerX, 0, lLowerZ);

    // Subtle eye gaze drift
    this.lookAtTarget.position.set(
      Math.sin(t * 0.45) * 0.35,
      1.42 + Math.cos(t * 0.35) * 0.12,
      2.2
    );

    // Blinking
    if (!this.blinkActive) {
      this.blinkWait -= dt;
      if (this.blinkWait <= 0) {
        this.blinkActive = true;
        this.blinkElapsed = 0;
      }
      this.blinkValue = lerp(this.blinkValue, 0, 0.35);
    } else {
      this.blinkElapsed += dt;
      const dur = 0.15;
      if (this.blinkElapsed >= dur) {
        this.blinkActive = false;
        this.blinkValue = 0;
        this.blinkWait = 2.4 + Math.random() * 3.0;
      } else {
        const k = this.blinkElapsed / dur;
        this.blinkValue = k < 0.45 ? k / 0.45 : (1 - k) / 0.55;
      }
    }

    this.updateLipSync();

    const em = this.vrm.expressionManager;
    if (em) {
      const isHappy = this.liveState === "speaking" || this.gesture?.name === "happy";
      em.setValue("happy", isHappy ? 0.42 : 0.18);
      em.setValue("relaxed", this.liveState === "idle" ? 0.3 : 0.1);
      em.setValue("blink", clamp(this.blinkValue, 0, 1));
      em.setValue("aa", this.mouthWeights.aa);
      em.setValue("ih", this.mouthWeights.ih);
      em.setValue("ou", this.mouthWeights.ou);
    }

    this.vrm.update(dt);
  }

  dispose() {
    this.destroyed = true;
    cancelAnimationFrame(this.rafId);
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
    } else {
      window.removeEventListener("resize", this.handleResize);
    }
    this.controls?.dispose();
    if (this.vrm) {
      this.vrm.scene.traverse((obj) => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach((m) => m.dispose?.());
        }
      });
    }
    this.renderer?.dispose();
    this.container.innerHTML = "";
  }
}
