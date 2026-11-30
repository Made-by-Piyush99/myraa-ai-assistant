import React, { useState } from "react";
import { createPortal } from "react-dom";
import { X, Play, Square, Eye, Layers, Sparkles } from "lucide-react";
import type { MyraaPixiAvatarRenderer } from "../lib/avatar/pixiRenderer";
import {
  SUPPORTED_CLIPS,
  SUPPORTED_EXPRESSIONS,
  type AnimationClipName,
  type AvatarDiagnostics,
  type FacialExpressionName,
  type MouthVisemeName,
} from "../lib/avatar/types";

interface AvatarDebugPanelProps {
  renderer: MyraaPixiAvatarRenderer | null;
  diagnostics: AvatarDiagnostics;
  onClose: () => void;
}

const VISEMES: ("auto" | MouthVisemeName)[] = [
  "auto",
  "neutral",
  "smile",
  "A",
  "E",
  "I",
  "O",
  "U",
  "MBP",
  "FV",
];

/**
 * Developer-only animation testing & rig inspector overlay.
 * Disabled by default in production UI (toggle via Ctrl+Shift+D or ?debugAvatar=1).
 */
export const AvatarDebugPanel: React.FC<AvatarDebugPanelProps> = ({
  renderer,
  diagnostics,
  onClose,
}) => {
  const [selectedClip, setSelectedClip] = useState<AnimationClipName>("Wave");
  const [speed, setSpeed] = useState(1.0);
  const [selectedExpr, setSelectedExpr] = useState<FacialExpressionName>("happy");
  const [exprIntensity, setExprIntensity] = useState(0.85);
  const [visemeOverride, setVisemeOverride] = useState<"auto" | MouthVisemeName>("auto");
  const [manualMouth, setManualMouth] = useState<number>(-1);
  const [showBones, setShowBones] = useState(false);
  const [showPivots, setShowPivots] = useState(false);
  const [showMesh, setShowMesh] = useState(false);
  const [hairStiffness, setHairStiffness] = useState(34);
  const [hairDamping, setHairDamping] = useState(6.4);
  const [transitionMs, setTransitionMs] = useState(240);
  const [pointerTrack, setPointerTrack] = useState(true);
  const [gazePreset, setGazePreset] = useState<"auto" | "left" | "right" | "up">("auto");

  if (!renderer || typeof document === "undefined") return null;

  const syncDebugFlag = (nextB: boolean, nextP: boolean, nextM: boolean) => {
    renderer.sm.debug.enabled = nextB || nextP || nextM;
    renderer.sm.debug.showBones = nextB;
    renderer.sm.debug.showPivots = nextP;
    renderer.sm.debug.showMesh = nextM;
  };

  return createPortal(
    <aside
      id="avatar-developer-debug-panel"
      className="fixed left-4 top-[82px] z-[70] w-80 max-h-[calc(100vh-110px)] overflow-y-auto rounded-2xl border border-cyan-400/35 bg-[#060913]/95 backdrop-blur-xl p-4 text-xs font-mono text-slate-100 shadow-2xl pointer-events-auto space-y-3"
    >
      <div className="flex items-center justify-between border-b border-white/10 pb-2">
        <div className="flex items-center gap-2 text-cyan-300 font-semibold">
          <Layers size={14} />
          <span>RIG DEBUGGER (CTRL+SHIFT+D)</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-white/10 text-slate-300 cursor-pointer"
          aria-label="Close rig debugger"
        >
          <X size={14} />
        </button>
      </div>

      {/* Telemetry Readout */}
      <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-black/40 p-2.5 text-[11px] border border-white/10">
        <div>
          FPS: <span className="text-emerald-300 font-bold">{diagnostics.fps}</span>
        </div>
        <div>
          STATE: <span className="text-cyan-300 font-bold">{diagnostics.state}</span>
        </div>
        <div className="col-span-2 truncate">
          BASE: <span className="text-white">{diagnostics.baseClip}</span>
        </div>
        <div className="col-span-2 truncate">
          UPPER: <span className="text-purple-300">{diagnostics.upperClip || "—"}</span>
        </div>
        <div>
          VISEME: <span className="text-amber-300">{diagnostics.viseme}</span>
        </div>
        <div>
          WORLD X: <span className="text-slate-200">{diagnostics.worldXOffsetPx}px</span>
        </div>
      </div>

      {/* Animation Clip Playback */}
      <div className="space-y-1.5">
        <label className="block text-[11px] text-slate-400 uppercase">Animation Clip</label>
        <div className="flex gap-1.5">
          <select
            value={selectedClip}
            onChange={(e) => setSelectedClip(e.target.value as AnimationClipName)}
            className="flex-1 rounded-lg bg-slate-900 border border-white/15 px-2 py-1.5 text-[11px] text-white"
          >
            {SUPPORTED_CLIPS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => renderer.sm.playAnimation({ name: selectedClip, speed })}
            className="px-2.5 py-1.5 rounded-lg bg-cyan-500/20 border border-cyan-400/50 text-cyan-200 hover:bg-cyan-500/35 cursor-pointer flex items-center gap-1"
          >
            <Play size={11} /> Play
          </button>
          <button
            type="button"
            onClick={() => renderer.sm.stopAllMotion(false)}
            className="px-2 py-1.5 rounded-lg bg-rose-500/20 border border-rose-400/40 text-rose-200 hover:bg-rose-500/35 cursor-pointer"
            title="Stop Animation"
          >
            <Square size={11} />
          </button>
        </div>

        {/* Quick Locomotion & Dance Test Buttons */}
        <div className="grid grid-cols-3 gap-1 pt-1">
          {[
            { label: "Walk L", fn: () => renderer.sm.moveCharacter("left", 0.55, speed) },
            { label: "Walk C", fn: () => renderer.sm.moveCharacter("center", 0.5, speed) },
            { label: "Walk R", fn: () => renderer.sm.moveCharacter("right", 0.55, speed) },
            { label: "Jump 1x", fn: () => renderer.sm.playAnimation({ name: "JumpStart", repeat: 1, speed }) },
            { label: "Jump 2x", fn: () => renderer.sm.playAnimation({ name: "JumpStart", repeat: 2, speed }) },
            { label: "Dance 10s", fn: () => renderer.sm.playAnimation({ name: "DanceHappy", durationSec: 10, speed }) },
          ].map((btn) => (
            <button
              key={btn.label}
              type="button"
              onClick={btn.fn}
              className="py-1 rounded bg-white/5 hover:bg-white/15 border border-white/10 text-[10px] text-slate-200 cursor-pointer"
            >
              {btn.label}
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between text-[11px] pt-1">
          <span className="text-slate-400">Speed ({speed.toFixed(2)}x)</span>
          <input
            type="range"
            min={0.5}
            max={2.0}
            step={0.05}
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            className="w-36 accent-cyan-400"
          />
        </div>
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-slate-400">Blend ({transitionMs}ms)</span>
          <input
            type="range"
            min={120}
            max={450}
            step={10}
            value={transitionMs}
            onChange={(e) => {
              const v = Number(e.target.value);
              setTransitionMs(v);
              renderer.sm.debug.transitionMs = v;
            }}
            className="w-36 accent-cyan-400"
          />
        </div>
      </div>

      {/* Expression & Mouth Controls */}
      <div className="space-y-1.5 border-t border-white/10 pt-2">
        <div className="flex items-center gap-1.5 text-[11px] text-slate-400 uppercase">
          <Sparkles size={11} /> Facial Expression &amp; Mouth
        </div>
        <div className="flex gap-1.5">
          <select
            value={selectedExpr}
            onChange={(e) => {
              const ex = e.target.value as FacialExpressionName;
              setSelectedExpr(ex);
              renderer.sm.setExpression(ex, exprIntensity);
            }}
            className="flex-1 rounded-lg bg-slate-900 border border-white/15 px-2 py-1 text-[11px] text-white"
          >
            {SUPPORTED_EXPRESSIONS.map((ex) => (
              <option key={ex} value={ex}>
                {ex}
              </option>
            ))}
          </select>
          <select
            value={visemeOverride}
            onChange={(e) => {
              const val = e.target.value as "auto" | MouthVisemeName;
              setVisemeOverride(val);
              renderer.sm.setExpression(
                selectedExpr,
                exprIntensity,
                val === "auto" ? null : val
              );
            }}
            className="w-24 rounded-lg bg-slate-900 border border-white/15 px-2 py-1 text-[11px] text-amber-200"
          >
            {VISEMES.map((v) => (
              <option key={v} value={v}>
                {v === "auto" ? "Mouth:Auto" : v}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center justify-between text-[11px]">
          <span className="text-slate-400">Expr Intensity ({Math.round(exprIntensity * 100)}%)</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={exprIntensity}
            onChange={(e) => {
              const v = Number(e.target.value);
              setExprIntensity(v);
              renderer.sm.setExpression(selectedExpr, v);
            }}
            className="w-32 accent-cyan-400"
          />
        </div>

        <div className="flex items-center justify-between text-[11px]">
          <span className="text-slate-400">
            Mouth Open ({manualMouth < 0 ? "Audio" : `${Math.round(manualMouth * 100)}%`})
          </span>
          <input
            type="range"
            min={-0.1}
            max={1.0}
            step={0.05}
            value={manualMouth}
            onChange={(e) => {
              const v = Number(e.target.value);
              setManualMouth(v);
              renderer.sm.debug.manualMouthOpen = v < 0 ? null : v;
            }}
            className="w-32 accent-amber-400"
          />
        </div>
      </div>

      {/* Eye Gaze & Skeletal Overlay Controls */}
      <div className="space-y-1.5 border-t border-white/10 pt-2">
        <div className="flex items-center justify-between text-[11px] text-slate-400">
          <span className="flex items-center gap-1 uppercase"><Eye size={11} /> Gaze &amp; Physics</span>
          <label className="flex items-center gap-1 text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={pointerTrack}
              onChange={(e) => {
                setPointerTrack(e.target.checked);
                renderer.sm.debug.pointerTracking = e.target.checked;
              }}
            />
            Pointer
          </label>
        </div>

        <div className="grid grid-cols-4 gap-1">
          {(["auto", "left", "right", "up"] as const).map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => {
                setGazePreset(g);
                if (g === "auto") renderer.sm.setManualGaze(null, null);
                if (g === "left") renderer.sm.setManualGaze(-0.9, 0);
                if (g === "right") renderer.sm.setManualGaze(0.9, 0);
                if (g === "up") renderer.sm.setManualGaze(0, -0.85);
              }}
              className={`py-1 rounded border text-[10px] uppercase cursor-pointer ${
                gazePreset === g
                  ? "border-cyan-400 bg-cyan-500/20 text-cyan-200"
                  : "border-white/10 bg-white/5 text-slate-300"
              }`}
            >
              {g}
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between text-[11px] pt-1">
          <span className="text-slate-400">Hair Stiff ({hairStiffness})</span>
          <input
            type="range"
            min={10}
            max={80}
            value={hairStiffness}
            onChange={(e) => {
              const v = Number(e.target.value);
              setHairStiffness(v);
              renderer.sm.debug.hairStiffness = v;
            }}
            className="w-36 accent-cyan-400"
          />
        </div>
        <div className="flex items-center justify-between text-[11px]">
          <span className="text-slate-400">Hair Damp ({hairDamping.toFixed(1)})</span>
          <input
            type="range"
            min={2}
            max={14}
            step={0.2}
            value={hairDamping}
            onChange={(e) => {
              const v = Number(e.target.value);
              setHairDamping(v);
              renderer.sm.debug.hairDamping = v;
            }}
            className="w-36 accent-cyan-400"
          />
        </div>

        <div className="grid grid-cols-3 gap-1.5 pt-1">
          {[
            {
              label: "Bones",
              active: showBones,
              toggle: () => {
                const n = !showBones;
                setShowBones(n);
                syncDebugFlag(n, showPivots, showMesh);
              },
            },
            {
              label: "Pivots",
              active: showPivots,
              toggle: () => {
                const n = !showPivots;
                setShowPivots(n);
                syncDebugFlag(showBones, n, showMesh);
              },
            },
            {
              label: "Mesh",
              active: showMesh,
              toggle: () => {
                const n = !showMesh;
                setShowMesh(n);
                syncDebugFlag(showBones, showPivots, n);
              },
            },
          ].map((ov) => (
            <button
              key={ov.label}
              type="button"
              onClick={ov.toggle}
              className={`py-1 rounded border text-[10px] cursor-pointer ${
                ov.active
                  ? "border-emerald-400 bg-emerald-500/20 text-emerald-200 font-semibold"
                  : "border-white/10 bg-white/5 text-slate-300"
              }`}
            >
              {ov.label}
            </button>
          ))}
        </div>
      </div>
    </aside>,
    document.body
  );
};
