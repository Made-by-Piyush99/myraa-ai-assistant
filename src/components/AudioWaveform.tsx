import React, { useEffect, useRef } from "react";
import { LiveState, MyraaAudioSession } from "../lib/audio";

interface AudioWaveformProps {
  session: MyraaAudioSession | null;
  state: LiveState;
  themeColor: string;
}

const BAR_COUNT = 24;

export const AudioWaveform: React.FC<AudioWaveformProps> = ({ session, state, themeColor }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bufferRef = useRef<Uint8Array | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = 220;
    const height = 36;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    if (!bufferRef.current) {
      bufferRef.current = new Uint8Array(64);
    }

    const prefersReducedMotion =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    let rafId = 0;
    let phase = 0;

    const resolveStrokeColor = () => {
      if (state === "speaking") {
        if (themeColor === "crimson") return "#fb7185";
        if (themeColor === "emerald") return "#34d399";
        if (themeColor === "gold") return "#fbbf24";
        return "#c084fc";
      }
      if (state === "listening") return "#22d3ee";
      if (state === "connecting") return "#fbbf24";
      return "rgba(148, 163, 184, 0.25)";
    };

    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      const data = bufferRef.current!;
      const analyser =
        state === "speaking"
          ? session?.outputAnalyser
          : state === "listening"
          ? session?.inputAnalyser
          : null;

      if (analyser) {
        try {
          analyser.getByteFrequencyData(data);
        } catch {
          /* ignore */
        }
      }

      phase += prefersReducedMotion ? 0 : 0.06;
      const barWidth = 3;
      const gap = (width - BAR_COUNT * barWidth) / (BAR_COUNT - 1);
      const color = resolveStrokeColor();

      ctx.fillStyle = color;
      for (let i = 0; i < BAR_COUNT; i++) {
        let level = 0.12;
        if (state === "disconnected") {
          level = 0.1 + 0.06 * Math.sin(i * 0.45);
        } else if (analyser) {
          const binVal = data[(i * 2) % data.length] / 255;
          const idleWave = 0.15 + 0.08 * Math.sin(phase + i * 0.4);
          level = Math.max(idleWave, binVal);
        } else {
          level = 0.2 + 0.28 * Math.abs(Math.sin(phase * 1.4 + i * 0.35));
        }

        const barH = Math.max(3, Math.min(height - 4, level * (height - 4)));
        const x = i * (barWidth + gap);
        const y = (height - barH) / 2;

        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, 2);
        ctx.fill();
      }

      if (!prefersReducedMotion) {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [session, state, themeColor]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="w-[220px] h-[36px] pointer-events-none select-none"
    />
  );
};
