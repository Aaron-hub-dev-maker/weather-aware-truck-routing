import { memo, useMemo } from "react";
import { selectedCheckpoints, useStore } from "../store";
import { LEVEL_COLOR, LEVEL_LABEL } from "../lib/palette";
import { shortClock } from "../lib/format";

/**
 * The selected route's risk laid out on the *time* axis of the forecast
 * scrubber: each checkpoint's stretch of road is drawn over the hours the
 * truck spends on it, HOS stops are hatched, and arrival is marked. Scrubbing
 * the slider therefore shows exactly which weather the truck is in.
 */
export const RiskRibbon = memo(function RiskRibbon({ maxHour }: { maxHour: number }) {
  const plan = useStore((s) => s.plan);
  const selectedId = useStore((s) => s.selectedId);
  const interval = useStore((s) => s.interval);
  const route = plan.routes.find((r) => r.id === selectedId);

  const parts = useMemo(() => {
    if (!route) return null;
    const cps = selectedCheckpoints({ plan, selectedId, interval });
    if (!cps.length) return null;
    const dep = Date.parse(route.departure);
    const hrs = (iso: string) => (Date.parse(iso) - dep) / 3_600_000;
    const segs = cps.map((cp, k) => {
      const start = k === 0 ? 0 : (hrs(cps[k - 1].eta) + hrs(cp.eta)) / 2;
      const end = k === cps.length - 1 ? hrs(cp.eta) : (hrs(cp.eta) + hrs(cps[k + 1].eta)) / 2;
      return { start, end, level: cp.level, mile: cp.mile, eta: cp.eta };
    });
    const stops = route.stops.map((s) => ({ start: hrs(s.start), end: hrs(s.end), kind: s.kind }));
    return { segs, stops, arrive: route.travel_s / 3600 };
  }, [plan, route, selectedId, interval]);

  if (!parts) return <div className="ribbon ribbon-empty" aria-hidden />;
  const pct = (h: number) => `${(Math.max(0, Math.min(h, maxHour)) / maxHour) * 100}%`;
  const w = (a: number, b: number) => `${((Math.min(b, maxHour) - Math.max(a, 0)) / maxHour) * 100}%`;

  return (
    <div className="ribbon" role="img" aria-label={`Route ${selectedId} risk over time, arriving after ${parts.arrive.toFixed(1)} hours`}>
      {parts.segs
        .filter((s) => s.end > s.start && s.start < maxHour)
        .map((s, i) => (
          <span
            key={i}
            className="ribbon-seg"
            style={{ left: pct(s.start), width: w(s.start, s.end), background: s.level ? LEVEL_COLOR[s.level] : "#475569" }}
            title={`Mile ${Math.round(s.mile)} · ${shortClock(s.eta)} · ${s.level ? LEVEL_LABEL[s.level] : "no forecast"}`}
          />
        ))}
      {parts.stops
        .filter((s) => s.start < maxHour)
        .map((s, i) => (
          <span key={`s${i}`} className="ribbon-stop" style={{ left: pct(s.start), width: w(s.start, s.end) }} title={s.kind === "rest" ? "10-hour rest" : "30-minute break"} />
        ))}
      {parts.arrive <= maxHour && <span className="ribbon-arrive" style={{ left: pct(parts.arrive) }} title="Arrival" />}
    </div>
  );
});
