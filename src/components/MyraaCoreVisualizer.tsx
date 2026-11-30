import React, { useEffect, useRef, useState } from "react";
import type { MyraaAudioSession, LiveState } from "../lib/audio";
import { MyraaPixiAvatarRenderer } from "../lib/avatar/pixiRenderer";
import { avatarIntentController } from "../lib/avatar/intentController";
import { AvatarDebugPanel } from "./AvatarDebugPanel";
import type { AvatarDiagnostics, FacialExpressionName } from "../lib/avatar/types";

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

function mapLegacyEmotion(emotion: MyraaEmotion | string, liveState: LiveState, charState: "idle" | "thinking" | "talking"): FacialExpressionName {
  if (charState === "thinking" || emotion === "thinking") return "thinking";
  if (emotion === "surprised") return "surprised";
  if (emotion === "curious") return "curious";
  if (emotion === "confused") return "confused";
  if (emotion === "sad") return "concerned";
  if (emotion === "excited") return "excited";
  if (emotion === "playful" || emotion === "proud") return "cheerful";
  if (emotion === "happy" || emotion === "embarrassed") return "happy";
  if (liveState === "listening") return "calm";
  return "happy";
}

const DEFAULT_DIAG: AvatarDiagnostics = {
  ready: false,
  fps: 60,
  state: "IDLE",
  baseClip: "IdleRelaxed",
  upperClip: null,
  expression: "happy",
  expressionIntensity: 0.75,
  viseme: "smile",
  mouthOpen: 0,
  lipEnergy: 0,
  blinkAmount: 0,
  worldXOffsetPx: 0,
  facingDir: 0,
};

/**
 * Pure transparent PixiJS skeletal & mesh animated avatar component.
 * Zero video loops, captions, character nameplates, circles, waveforms, or decorative particles.
 * Internal developer debug panel stays hidden by default (toggle with Ctrl+Shift+D or ?debugAvatar=1).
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
  const rendererRef = useRef<MyraaPixiAvatarRenderer | null>(null);
  const [diag, setDiag] = useState<AvatarDiagnostics>(DEFAULT_DIAG);
  const latestDiagRef = useRef<AvatarDiagnostics>(DEFAULT_DIAG);
  const [debugOpen, setDebugOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).get("debugAvatar") === "1";
  });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const renderer = new MyraaPixiAvatarRenderer(host, {
      onDiagnostics: (nextDiag) => {
        if (hostRef.current) {
          hostRef.current.dataset.rigReady = nextDiag.ready ? "true" : hostRef.current.dataset.rigReady || "true";
          hostRef.current.dataset.rigState = nextDiag.state;
          hostRef.current.dataset.baseClip = nextDiag.baseClip;
          hostRef.current.dataset.upperClip = nextDiag.upperClip || "";
          hostRef.current.dataset.expression = nextDiag.expression;
          hostRef.current.dataset.viseme = nextDiag.viseme;
          hostRef.current.dataset.lipEnergy = String(nextDiag.lipEnergy);
          hostRef.current.dataset.worldX = String(nextDiag.worldXOffsetPx);
        }
        latestDiagRef.current = nextDiag;
        setDiag(nextDiag);
      },
      onCharacterClick: () => {
        avatarIntentController.onContextEvent("character_clicked");
      },
    });

    rendererRef.current = renderer;
    avatarIntentController.attachRenderer(renderer);

    // Expose controller read-only & synthetic audio test hook for automated verification without altering page UI
    (window as any).__myraaAvatarDebug = {
      getDiagnostics: () => ({
        ...latestDiagRef.current,
        state: renderer.sm.getState(),
        baseClip: renderer.sm.getBaseClip(),
        upperClip: renderer.sm.getUpperClip(),
        worldX: renderer.sm.getWorldX(),
        expression: renderer.sm.getExpression(),
        screenBounds: renderer.getCharacterScreenBounds(),
      }),
      setDebugAudioSession: (fakeSession: MyraaAudioSession | null, liveState: LiveState, text: string) => {
        renderer.setSessionInputs(fakeSession, liveState, text);
      },
      intentController: avatarIntentController,
    };

    renderer
      .init()
      .then(() => {
        if (hostRef.current) {
          hostRef.current.dataset.rigReady = "true";
        }
      })
      .catch((err) => {
        console.error("[MyraaPixiAvatar] Init error:", err);
      });

    const onPointerMove = (e: PointerEvent) => {
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      renderer.setPointerNormalized((e.clientX / w) * 2 - 1, (e.clientY / h) * 2 - 1);
    };

    const onPointerLeave = () => {
      renderer.setPointerNormalized(null, null);
    };

    const onWindowClick = (e: MouseEvent) => {
      // Only trigger character reaction if click landed in open background area on character silhouette (not buttons/inputs!)
      const target = e.target as HTMLElement | null;
      if (target && target.closest("button, input, select, textarea, a, [role='dialog'], aside, header, footer")) {
        return;
      }
      renderer.handleStageClick(e.clientX, e.clientY);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && (e.key === "D" || e.key === "d")) {
        e.preventDefault();
        setDebugOpen((v) => !v);
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("mouseleave", onPointerLeave);
    window.addEventListener("click", onWindowClick);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("mouseleave", onPointerLeave);
      window.removeEventListener("click", onWindowClick);
      window.removeEventListener("keydown", onKeyDown);
      avatarIntentController.attachRenderer(null);
      delete (window as any).__myraaAvatarDebug;
      renderer.destroy();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    r.setSessionInputs(session, state, modelText);
    const mappedExpr = mapLegacyEmotion(activeEmotion, state, characterState);
    if (!isInterrupted && r.sm.getState() !== "DANCING") {
      r.sm.setExpression(mappedExpr, state === "disconnected" ? 0.72 : 0.88);
    }
  }, [session, state, activeEmotion, characterState, isInterrupted, modelText]);

  return (
    <>
      <div
        ref={hostRef}
        id="myraa-pixi-avatar-stage"
        data-rig-ready={String(diag.ready)}
        data-rig-state={diag.state}
        className="w-full h-full pointer-events-none select-none bg-transparent"
        style={{ background: "transparent" }}
      />
      {debugOpen && (
        <AvatarDebugPanel
          renderer={rendererRef.current}
          diagnostics={diag}
          onClose={() => setDebugOpen(false)}
        />
      )}
    </>
  );
};
