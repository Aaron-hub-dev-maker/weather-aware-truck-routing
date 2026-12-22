import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { RAMPS, rampCss } from "../lib/palette";
import { clock } from "../lib/format";
import { nightSpans } from "../lib/sun";
import { arrivalHour, playEnd, playStep } from "../lib/playback";
import { rulerTicks, viewSpan, type Zoom } from "../lib/timeline";
import { layerHours, layerPresence } from "../lib/heatmap";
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

/** Hour ruler with shaded night bands for the corridor's midpoint: the
 * departure on the left, local midnights named for their day. */
const Ruler = memo(function Ruler({ start, span, lat, lon }: { start: Date; span: number; lat: number; lon: number }) {
  const nights = useMemo(() => nightSpans(start, span, lat, lon), [start, span, lat, lon]);
  // labels are placed in real pixels, so they never collide at any dock width
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setWidth(Math.round(el.clientWidth) || 600));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const ticks = useMemo(() => rulerTicks(start, span, width), [start, span, width]);
  const pct = (h: number) => `${(h / span) * 100}%`;
  return (
    <div className="ruler" aria-hidden ref={ref}>
      {nights.map(([a, b], i) => (
        <span key={i} className="night" style={{ left: pct(a), width: pct(b - a) }} />
      ))}
      {ticks.map((t) => (
        <span key={t.h} className={`tick ${t.kind}`} style={{ left: pct(t.h) }}>
          {t.label && <em>{t.label}</em>}
        </span>
      ))}
    </div>
  );
});

const ZOOMS: { id: Zoom; label: string; title: string }[] = [
  { id: "trip", label: "Trip", title: "Show departure to the last arrival" },
  { id: "full", label: "48 h", title: "Show the whole 48-hour forecast" },
];

/** The forecast timeline. Play drives every truck from departure until the
 * last one arrives, in about 12 s: the trucks, the clock, the playhead on the
 * ruler and the forecast share one clock (hours after departure). Playback
 * runs on requestAnimationFrame with fractional hours, so the heatmap blends
 * smoothly between forecast hours. The ruler spans the trip ("Trip") or the
 * whole forecast window ("48 h"), where the slider reaches every forecast
 * hour. */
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
  const dockRef = useRef<HTMLDivElement>(null);
  // the map's bottom-right controls sit above the dock, whatever its height
  useEffect(() => {
    const el = dockRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const root = document.documentElement;
    const ro = new ResizeObserver(() => root.style.setProperty("--dock-h", `${el.offsetHeight}px`));
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--dock-h");
    };
  }, []);
  const max = heatmap ? heatmap.hours - 1 : 48;
  const end = playEnd(routes, max);
  const zoom = useStore((s) => s.zoom);
  const setZoom = useStore((s) => s.setZoom);
  const span = viewSpan(zoom, end, max);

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
  // Rain and snow can be absent at an hour, or for the whole window: say so,
  // rather than leave a layer that seems to do nothing
  const byHour = useMemo(() => (heatmap && (layer === "rain" || layer === "snow") ? layerHours(heatmap, layer) : null), [heatmap, layer]);
  const presence = byHour && show ? layerPresence(byHour, layer, hour) : null;
  const layerName = layer === "rain" ? "rain" : "snow";
  // a trip longer than the forecast: say so, rather than stopping silently
  const sel = routes.find((r) => r.id === selectedId);
  const beyond = sel && arrivalHour(sel) > max ? sel : routes.find((r) => arrivalHour(r) > max);
  const mid = useMemo(() => {
    const r = routes.find((x) => x.id === selectedId) ?? routes[0];
    const g = r?.geometry[Math.floor((r?.geometry.length ?? 0) / 2)];
    return g ? { lon: g[0], lat: g[1] } : { lon: -98, lat: 39 };
  }, [routes, selectedId]);

  return (
    <div className="dock" aria-label="Forecast time controls" ref={dockRef}>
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
        <div className={`timeline${hour > 0 ? " is-running" : ""}`} style={{ "--t": Math.min(1, hour / span) } as React.CSSProperties}>
          {start && <Ruler start={start} span={span} lat={mid.lat} lon={mid.lon} />}
          <RiskRibbon maxHour={span} />
          {/* "now" on the ruler and the risk ribbon, in step with the trucks */}
          <span className="playhead-track" aria-hidden>
            <span className="playhead" />
          </span>
          <input
            type="range"
            className="range range-time"
            min={0}
            max={span}
            step="any"
            value={hour}
            disabled={!heatmap}
            aria-label="Forecast hour after departure"
            aria-valuetext={`${hour.toFixed(1)} hours after departure`}
            onChange={(e) => {
              setPlaying(false);
              setHour(Number(e.target.value));
            }}
            onKeyDown={(e) => {
              // quarter-hour steps from the keyboard; the value itself stays
              // continuous so a paused or finished Play isn't snapped
              const q = Math.round(hour * 4) / 4;
              const to =
                e.key === "ArrowRight" || e.key === "ArrowUp" ? (q > hour + 1e-6 ? q : q + 0.25)
                : e.key === "ArrowLeft" || e.key === "ArrowDown" ? (q < hour - 1e-6 ? q : q - 0.25)
                : e.key === "PageUp" ? q + 1
                : e.key === "PageDown" ? q - 1
                : e.key === "Home" ? 0
                : e.key === "End" ? span
                : null;
              if (to == null) return;
              e.preventDefault();
              setPlaying(false);
              setHour(Math.max(0, Math.min(span, to)));
            }}
            style={{ "--fill": `${Math.min(100, (hour / span) * 100)}%` } as React.CSSProperties}
          />
        </div>
      </div>
      <div className="dock-row dock-foot">
        <div className="seg seg-zoom" role="group" aria-label="Timeline span">
          {ZOOMS.map((z) => (
            <button
              key={z.id}
              type="button"
              title={z.title}
              aria-pressed={zoom === z.id}
              onClick={() => {
                setZoom(z.id);
                const s = viewSpan(z.id, end, max);
                if (hour > s) {
                  setPlaying(false);
                  setHour(s); // keep the clock on the ruler
                }
              }}
            >
              {z.label}
            </button>
          ))}
        </div>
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
        <div className={`ramp${show ? "" : " is-off"}`} title={show ? undefined : "Heatmap off"}>
          <div className="ramp-bar" style={{ background: rampCss(layer) }} />
          <div className="ramp-ticks">
            {ramp.ticks.map((t) => (
              <span key={t.label}>{t.label}</span>
            ))}
          </div>
        </div>
        <span className="ramp-unit">{ramp.unit}</span>
      </div>
      {presence && presence.state !== "shown" && (
        <p className="dock-note layer-note" role="status">
          {!presence.peak ? (
            <>No {layerName} is forecast along the route in the next {max} hours.</>
          ) : (
            <>
              {presence.state === "none"
                ? `No ${layerName} along the route at this hour.`
                : `Only scattered ${layerName} at this hour (${presence.wet} small ${presence.wet === 1 ? "patch" : "patches"}, up to ${presence.value.toFixed(2)} in/hr).`}{" "}
              {start && Math.abs(presence.peak.hour - hour) >= 0.5 && (
                <>
                  Most {layerName}: {clock(new Date(start.getTime() + presence.peak.hour * 3_600_000))} (T+{presence.peak.hour} h), up to{" "}
                  {presence.peak.value.toFixed(2)} in/hr.{" "}
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => {
                      setPlaying(false);
                      if (presence.peak!.hour > span) setZoom("full");
                      setHour(presence.peak!.hour);
                    }}
                  >
                    Show it
                  </button>
                </>
              )}
            </>
          )}
        </p>
      )}
      {!heatmap && <p className="dock-note">{heatmapNote ?? "Loading the 48-hour forecast field…"}</p>}
      {heatmap && beyond && start && (
        <p className="dock-note">
          Route {beyond.id} arrives {clock(new Date(start.getTime() + arrivalHour(beyond) * 3_600_000))}, after the {max}-hour forecast window: the timeline and Play end at T+{max} h.
        </p>
      )}
    </div>
  );
}
