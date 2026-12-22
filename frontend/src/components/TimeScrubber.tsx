import { memo, useEffect, useMemo, useRef } from "react";
import { useStore } from "../store";
import { RAMPS, rampCss } from "../lib/palette";
import { clock } from "../lib/format";
import { nightSpans } from "../lib/sun";
import { playEnd, playStep } from "../lib/playback";
import { RiskRibbon } from "./RiskRibbon";
import type { HeatLayer } from "../lib/types";

const ICONS: Record<HeatLayer, string> = {
  risk: "M12 3 2.5 20h19L12 3Zm0 6v5m0 3v.5",
  wind: "M3 8h11a3 3 0 1 0-3-3M3 12h16a3 3 0 1 1-3 3M3 16h7",
  rain: "M7 13a5 5 0 1 1 9.9-1H17a3.5 3.5 0 0 1 0 7H7a4 4 0 0 1 0-6Zm1 8-1 2m5-2-1 2m5-2-1 2",
  snow: "M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9M9.5 4.5 12 7l2.5-2.5M9.5 19.5 12 17l2.5 2.5",
};
const LAYERS: { id: HeatLayer; label: string }[] = [
  { id: "risk", label: "Risk" },
  { id: "wind", label: "Wind" },
  { id: "rain", label: "Rain" },
  { id: "snow", label: "Snow" },
];

/** Hour ruler with shaded night bands for the corridor's midpoint. */
const Ruler = memo(function Ruler({ start, maxHour, lat, lon }: { start: Date; maxHour: number; lat: number; lon: number }) {
  const nights = useMemo(() => nightSpans(start, maxHour, lat, lon), [start, maxHour, lat, lon]);
  const pct = (h: number) => `${(h / maxHour) * 100}%`;
  const ticks = [];
  for (let h = 0; h <= maxHour; h += 6) {
    const t = new Date(start.getTime() + h * 3_600_000);
    ticks.push({ h, label: h % 24 === 0 ? t.toLocaleDateString("en-US", { weekday: "short" }) : t.toLocaleTimeString("en-US", { hour: "numeric" }) });
  }
  return (
    <div className="ruler" aria-hidden>
      {nights.map(([a, b], i) => (
        <span key={i} className="night" style={{ left: pct(a), width: pct(b - a) }} />
      ))}
      {ticks.map((t) => (
        <span key={t.h} className={`tick ${t.h % 24 === 0 ? "major" : ""}`} style={{ left: pct(t.h) }}>
          <em>{t.label}</em>
        </span>
      ))}
    </div>
  );
});

/** 0–48 h forecast timeline. Play drives every truck from departure until the
 * last one arrives, in about 12 s: the trucks, the clock, the playhead on the
 * ruler and the forecast share one clock (hours after departure). Playback
 * runs on requestAnimationFrame with fractional hours, so the heatmap blends
 * smoothly between forecast hours. Dragging the slider reaches the rest of
 * the window. */
export function TimeScrubber() {
  const heatmap = useStore((s) => s.plan.heatmap);
  const heatmapNote = useStore((s) => s.plan.heatmapNote);
  const routes = useStore((s) => s.plan.routes);
  const selectedId = useStore((s) => s.selectedId);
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
  const end = playEnd(routes, max);

  useEffect(() => {
    if (!playing) return;
    let last = performance.now();
    const tick = (now: number) => {
      const step = playStep(useStore.getState().hour, (now - last) / 1000, end);
      last = now;
      setHour(step.hour);
      if (step.done) {
        setPlaying(false); // the last truck has arrived
        return;
      }
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => {
      if (raf.current) cancelAnimationFrame(raf.current);
    };
  }, [playing, end, setHour, setPlaying]);

  const start = useMemo(() => (heatmap ? new Date(heatmap.start) : routes[0] ? new Date(routes[0].departure) : null), [heatmap, routes]);
  const at = start ? new Date(start.getTime() + hour * 3600_000) : null;
  const ramp = RAMPS[layer];
  const mid = useMemo(() => {
    const r = routes.find((x) => x.id === selectedId) ?? routes[0];
    const g = r?.geometry[Math.floor((r?.geometry.length ?? 0) / 2)];
    return g ? { lon: g[0], lat: g[1] } : { lon: -98, lat: 39 };
  }, [routes, selectedId]);

  return (
    <div className="dock" aria-label="Forecast time controls">
      <div className="dock-row">
        <button
          className="play"
          disabled={!heatmap}
          onClick={() => {
            if (!playing && hour >= end - 1e-6) setHour(0); // trip over: drive it again
            setPlaying(!playing);
          }}
          aria-label={playing ? "Pause forecast animation" : "Play forecast animation"}
          title={routes.length ? "Play the trip, from departure until every truck arrives" : undefined}
        >
          <svg viewBox="0 0 24 24" aria-hidden>
            {playing ? <path d="M8 5v14M16 5v14" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /> : <path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor" />}
          </svg>
        </button>
        <div className="readout">
          <b className="num">T+{hour.toFixed(hour % 1 === 0 ? 0 : 1)} h</b>
          {at && <span>{clock(at)}</span>}
        </div>
        <div className={`timeline${hour > 0 ? " is-running" : ""}`} style={{ "--t": Math.min(1, hour / max) } as React.CSSProperties}>
          {start && <Ruler start={start} maxHour={max} lat={mid.lat} lon={mid.lon} />}
          <RiskRibbon maxHour={max} />
          {/* "now" on the ruler and the risk ribbon, in step with the trucks */}
          <span className="playhead-track" aria-hidden>
            <span className="playhead" />
          </span>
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
        </div>
      </div>
      <div className="dock-row dock-foot">
        <div className="seg seg-icons" role="group" aria-label="Heatmap layer">
          {LAYERS.map((l) => (
            <button key={l.id} type="button" aria-pressed={layer === l.id && show} onClick={() => setLayer(l.id)}>
              <svg viewBox="0 0 24 24" aria-hidden>
                <path d={ICONS[l.id]} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {l.label}
            </button>
          ))}
          <button type="button" aria-pressed={!show} onClick={() => setShow(false)}>
            Off
          </button>
        </div>
        <div className="ramp">
          <div className="ramp-bar" style={{ background: rampCss(layer) }} />
          <div className="ramp-ticks">
            {ramp.ticks.map((t) => (
              <span key={t.label}>{t.label}</span>
            ))}
          </div>
        </div>
        <span className="ramp-unit">{ramp.unit}</span>
      </div>
      {!heatmap && <p className="dock-note">{heatmapNote ?? "Loading the 48-hour forecast field…"}</p>}
    </div>
  );
}
