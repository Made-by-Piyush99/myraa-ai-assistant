import React, { useEffect, useRef } from "react";
import type { MyraaAudioSession, LiveState } from "../lib/audio";
import { MyraaAvatarRigEngine, type RigBehaviorState } from "../lib/avatarRigEngine";

export type MyraaEmotion =
  | "idle"
  | "happy"
  | "excited"
  | "curious"
  | "thinking"
  | "proud"
  | "sad"
  | "confused"
  | "surprised"
  | "embarrassed"
  | "playful";

export interface MyraaCoreVisualizerProps {
  session: MyraaAudioSession | null;
  state: LiveState;
  themeColor?: string;
  activeEmotion?: MyraaEmotion;
  characterState: "idle" | "thinking" | "talking";
  isInterrupted?: boolean;
  modelText?: string;
}

function resolveBehaviorState(
  state: LiveState,
  characterState: "idle" | "thinking" | "talking",
  emotion: MyraaEmotion,
  isInterrupted: boolean
): RigBehaviorState {
  if (isInterrupted) return "interrupted";
  if (state === "speaking" || characterState === "talking") return "speaking";
  if (characterState === "thinking" || emotion === "thinking") return "thinking";
  if (emotion === "surprised") return "surprised";
  if (emotion === "curious" || emotion === "confused") return "curious";
  if (emotion === "happy" || emotion === "excited" || emotion === "proud" || emotion === "playful") {
    return "happy";
  }
  if (state === "listening") return "listening";
  return "idle";
}

/**
 * Pure transparent PixiJS skeletal & mesh avatar renderer.
 * Renders only the rigged character with zero background circles, particles, captions, waveforms, or UI chrome.
 */
export const MyraaCoreVisualizer: React.FC<MyraaCoreVisualizerProps> = ({
  session,
  state,
  activeEmotion = "idle",
  characterState,
  isInterrupted = false,
  modelText = "",
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<MyraaAvatarRigEngine | null>(null);

  const behaviorState = resolveBehaviorState(
    state,
    characterState,
    activeEmotion as MyraaEmotion,
    isInterrupted
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const engine = new MyraaAvatarRigEngine(host, (diag) => {
      if (!hostRef.current) return;
      hostRef.current.dataset.rigReady = diag.ready ? "true" : hostRef.current.dataset.rigReady || "true";
      hostRef.current.dataset.rigState = diag.behaviorState;
      hostRef.current.dataset.viseme = diag.viseme;
      hostRef.current.dataset.lipEnergy = String(diag.lipEnergy);
    });
    engineRef.current = engine;

    engine
      .init()
      .then(() => {
        if (hostRef.current) {
          hostRef.current.dataset.rigReady = "true";
        }
      })
      .catch((err) => {
        console.error("[AvatarRig] Initialization failed:", err);
      });

    const handlePointerMove = (e: PointerEvent) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      const nx = (e.clientX / w) * 2 - 1;
      const ny = (e.clientY / h) * 2 - 1;
      engine.setPointerNormalized(nx, ny);
    };

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      engine.destroy();
      engineRef.current = null;
    };
  }, []);

  useEffect(() => {
    engineRef.current?.setInputs({
      session,
      liveState: state,
      behaviorState,
      modelText,
    });
  }, [session, state, behaviorState, modelText]);

  return (
    <div
      ref={hostRef}
      id="myraa-pixi-avatar-stage"
      data-rig-ready="false"
      data-rig-state={behaviorState}
      className="w-full h-full pointer-events-none select-none bg-transparent"
      style={{ background: "transparent" }}
    />
  );
};
