import { useEffect, useRef } from "react";
import { useStore } from "../store";
import { RAMPS, rampCss } from "../lib/palette";
import { clock } from "../lib/format";
import { RiskRibbon } from "./RiskRibbon";
import type { HeatLayer } from "../lib/types";

const LAYERS: { id: HeatLayer; label: string }[] = [
  { id: "risk", label: "Risk" },
  { id: "wind", label: "Wind" },
  { id: "rain", label: "Rain" },
  { id: "snow", label: "Snow" },
];
const HOURS_PER_SECOND = 4; // playback speed

/** 0–48 h forecast scrubber. Playback runs on requestAnimationFrame with
 * fractional hours, so the heatmap blends smoothly between forecast hours. */
export function TimeScrubber() {
  const heatmap = useStore((s) => s.plan.heatmap);
  const heatmapNote = useStore((s) => s.plan.heatmapNote);
  const hour = useStore((s) => s.hour);
  const setHour = useStore((s) => s.setHour);
  const playing = useStore((s) => s.playing);
  const setPlaying = useStore((s) => s.setPlaying);
  const layer = useStore((s) => s.layer);
  const setLayer = useStore((s) => s.setLayer);
  const show = useStore((s) => s.showHeatmap);
  const setShow = useStore((s) => s.setShowHeatmap);
  const raf = useRef<number | null>(null);
  const max = heatmap ? heatmap.hours - 1 : 48;

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const next = useStore.getState().hour + dt * HOURS_PER_SECOND;
      if (next >= max) {
        setHour(max);
        setPlaying(false);
        return;
      }
      setHour(next);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [playing, max, setHour, setPlaying]);

  const start = heatmap ? new Date(heatmap.start) : null;
  const at = start ? new Date(start.getTime() + hour * 3600_000) : null;
  const ramp = RAMPS[layer];

  return (
    <div className="scrubber" aria-label="Forecast time controls">
      <div className="flex items-center gap-3">
        <button
          className="play-btn"
          disabled={!heatmap}
          onClick={() => {
            if (!playing && hour >= max) setHour(0);
            setPlaying(!playing);
          }}
          aria-label={playing ? "Pause forecast animation" : "Play forecast animation"}
        >
          {playing ? "❚❚" : "▶"}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2 text-xs">
            <span className="font-semibold tabular-nums text-slate-100">
              T+{hour.toFixed(hour % 1 === 0 ? 0 : 1)} h{at && <span className="ml-2 font-normal text-slate-400">{clock(at)}</span>}
            </span>
            <span className="hint text-slate-400">{heatmap ? "ribbon = selected route's risk over time" : heatmapNote ?? "heatmap loading…"}</span>
          </div>
          <RiskRibbon maxHour={max} />
          <input
            type="range"
            className="range range-time"
            min={0}
            max={max}
            step={playing ? "any" : 0.25}
            value={hour}
            disabled={!heatmap}
            aria-label="Forecast hour after departure"
            aria-valuetext={`${hour.toFixed(1)} hours after departure`}
            onChange={(e) => {
              setPlaying(false);
              setHour(Number(e.target.value));
            }}
            style={{ "--fill": `${(hour / max) * 100}%` } as React.CSSProperties}
          />
          <div className="flex justify-between text-[10px] text-slate-400" aria-hidden>
            {[0, 12, 24, 36, 48].map((h) => (
              <span key={h}>{h}h</span>
            ))}
          </div>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <div className="segmented" role="group" aria-label="Heatmap layer">
          {LAYERS.map((l) => (
            <button key={l.id} type="button" aria-pressed={layer === l.id && show} className={layer === l.id && show ? "is-on" : ""} onClick={() => setLayer(l.id)}>
              {l.label}
            </button>
          ))}
          <button type="button" aria-pressed={!show} className={!show ? "is-on" : ""} onClick={() => setShow(false)}>
            Off
          </button>
        </div>
        <div className="legend ml-auto min-w-[160px] flex-1">
          <div className="h-2 rounded-full" style={{ background: rampCss(layer) }} />
          <div className="mt-0.5 flex justify-between text-[10px] text-slate-400">
            {ramp.ticks.map((t) => (
              <span key={t.label}>{t.label}</span>
            ))}
          </div>
        </div>
        <span className="text-[10px] text-slate-400">{ramp.unit}</span>
      </div>
    </div>
  );
}
