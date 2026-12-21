import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { selectedCheckpoints, useStore } from "../store";
import { LEVEL_COLOR, LEVEL_LABEL, LEVEL_RANK } from "../lib/palette";
import { clock, duration, miles, shortClock, tzName, weatherText } from "../lib/format";
import { INTERVALS, LEVELS, type CheckpointDTO, type Level, type RouteDTO, type RouteRisk } from "../lib/types";

export function LevelPill({ level, small }: { level: Level | null; small?: boolean }) {
  return (
    <span className={`pill ${small ? "pill-sm" : ""}`} style={{ "--c": level ? LEVEL_COLOR[level] : "#64748b" } as React.CSSProperties}>
      {level ? LEVEL_LABEL[level] : "No data"}
    </span>
  );
}

/** A route's risk drawn along its length: each checkpoint's owned stretch. */
export function RiskStrip({ route, cps, height = 8 }: { route: RouteDTO; cps: CheckpointDTO[]; height?: number }) {
  const setHover = useStore((s) => s.setHoverCp);
  const selectedId = useStore((s) => s.selectedId);
  if (!cps.length) return <div className="skeleton rounded-full" style={{ height }} />;
  return (
    <div className="flex w-full overflow-hidden rounded-full bg-slate-800" style={{ height }} role="img" aria-label={`Risk along route ${route.id}`}>
      {cps.map((cp, k) => {
        const start = k === 0 ? 0 : (cps[k - 1].mile + cp.mile) / 2;
        const end = k === cps.length - 1 ? route.distance_mi : (cp.mile + cps[k + 1].mile) / 2;
        const w = ((end - start) / route.distance_mi) * 100;
        return (
          <span
            key={k}
            style={{ width: `${w}%`, background: cp.level ? LEVEL_COLOR[cp.level] : "#475569" }}
            onMouseEnter={() => route.id === selectedId && setHover(k)}
            onMouseLeave={() => route.id === selectedId && setHover(null)}
          />
        );
      })}
    </div>
  );
}

function MilesByLevel({ risk }: { risk: RouteRisk }) {
  const shown = LEVELS.filter((l) => l !== "low" && risk.miles_by_level[l] > 0);
  if (!shown.length) return <span className="text-emerald-300">Clear the whole way</span>;
  return (
    <span className="flex flex-wrap gap-x-2">
      {shown
        .sort((a, b) => LEVEL_RANK[b] - LEVEL_RANK[a])
        .map((l) => (
          <span key={l} className="tabular-nums" style={{ color: LEVEL_COLOR[l] }}>
            {Math.round(risk.miles_by_level[l])} mi {LEVEL_LABEL[l]}
          </span>
        ))}
    </span>
  );
}

function fastestOf(routes: RouteDTO[], id: string): number {
  return routes.find((x) => x.id === id)?.travel_s ?? 0;
}

/** One readable sentence explaining why a route lost to the recommendation. */
export function notChosen(recId: string, reason: { criterion: string; text: string }, slowerBy: number): string {
  switch (reason.criterion) {
    case "travel_time":
      return `just as safe, but ${duration(Math.abs(slowerBy))} slower than Route ${recId}.`;
    case "no_travel_miles":
      return `Route ${recId} ${reason.text}.`;
    case "tie":
      return `identical to Route ${recId} on every criterion.`;
    default:
      return `Route ${recId} has ${reason.text}.`;
  }
}

export function IntervalToggle() {
  const interval = useStore((s) => s.interval);
  const setInterval = useStore((s) => s.setInterval);
  return (
    <div className="segmented" role="group" aria-label="Weather sampling interval">
      {INTERVALS.map((iv) => (
        <button key={iv} type="button" aria-pressed={interval === iv} className={interval === iv ? "is-on" : ""} onClick={() => setInterval(iv)}>
          {iv} mi
        </button>
      ))}
    </div>
  );
}

export function RouteCards() {
  const plan = useStore((s) => s.plan);
  const interval = useStore((s) => s.interval);
  const selectedId = useStore((s) => s.selectedId);
  const select = useStore((s) => s.select);
  const hoverRouteId = useStore((s) => s.hoverRouteId);
  const setHoverRoute = useStore((s) => s.setHoverRoute);
  const analysis = plan.intervals?.[String(interval)];
  const rec = analysis?.recommendation;
  const fastest = useMemo(() => Math.min(...plan.routes.map((r) => r.travel_s)), [plan.routes]);
  const order = rec ? rec.ranking : plan.routes.map((r) => r.id);

  return (
    <div className="space-y-2" role="list" aria-label="Route options">
      {order.map((id, rank) => {
        const r = plan.routes.find((x) => x.id === id);
        if (!r) return null;
        const risk = analysis?.routes[id];
        const cps = plan.checkpoints && risk ? risk.indices.map((i) => plan.checkpoints![id][i]) : [];
        const isRec = rec?.recommended_id === id;
        const reason = rec?.reasons.find((x) => x.other_id === id);
        return (
          <div key={id} role="listitem">
          <button
            type="button"
            aria-label={`Route ${id} ${r.name}${isRec ? ", recommended" : ""}`}
            className={`route-card ${selectedId === id ? "is-selected" : ""} ${isRec ? "is-rec" : ""} ${hoverRouteId === id ? "is-hover" : ""}`}
            style={{ animationDelay: `${rank * 45}ms` }}
            onClick={() => select(id)}
            onMouseEnter={() => setHoverRoute(id)}
            onMouseLeave={() => setHoverRoute(null)}
            aria-pressed={selectedId === id}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <span className="route-letter">{id}</span>
                <div className="min-w-0 text-left">
                  <div className="truncate text-sm font-semibold text-slate-100" title={r.name}>
                    {r.name}
                  </div>
                  <div className="text-xs text-slate-400 tabular-nums">
                    {miles(r.distance_mi)} · {duration(r.travel_s)}
                    {r.travel_s > fastest + 60 && <span className="text-slate-400"> (+{duration(r.travel_s - fastest)})</span>}
                  </div>
                </div>
              </div>
              <div className="shrink-0 text-right">
                {isRec ? (
                  <span className="badge-rec">★ Recommended</span>
                ) : rec ? (
                  <span className="text-[11px] text-slate-400">#{rank + 1}</span>
                ) : null}
                {risk && <div className="mt-1"><LevelPill level={risk.max_level} small /></div>}
              </div>
            </div>
            <div className="mt-2">
              <RiskStrip route={r} cps={cps} />
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2 text-xs">
              {risk ? <MilesByLevel risk={risk} /> : <span className="text-slate-400">Sampling weather…</span>}
              <span className="shrink-0 text-slate-400">Arrive {shortClock(r.arrival)}</span>
            </div>
            {!isRec && reason && (
              <div className="mt-1 text-left text-[11px] text-slate-400">Not chosen: {notChosen(rec!.recommended_id, reason, r.travel_s - fastestOf(plan.routes, rec!.recommended_id))}</div>
            )}
            {r.generated && <div className="mt-1 text-left text-[10px] uppercase tracking-wide text-slate-400">alternate corridor via waypoint</div>}
          </button>
          </div>
        );
      })}
    </div>
  );
}

export function RecommendationBanner() {
  const plan = useStore((s) => s.plan);
  const interval = useStore((s) => s.interval);
  const rec = plan.intervals?.[String(interval)]?.recommendation;
  if (!rec) return null;
  const tone = rec.blocked ? "danger" : rec.all_clear ? "ok" : "warn";
  const r = plan.routes.find((x) => x.id === rec.recommended_id);
  const risk = plan.intervals?.[String(interval)]?.routes[rec.recommended_id];
  const severePlus = risk ? risk.miles_by_level.severe + risk.miles_by_level.no_travel : 0;
  return (
    <div className={`hero hero-${tone}`} role="status" aria-live="polite">
      <div className="eyebrow">Recommended · sampled every {interval} mi</div>
      <div className="mt-1 flex items-start gap-2.5">
        <span className="route-letter route-letter-lg">{rec.recommended_id}</span>
        <div className="min-w-0 text-[13px] font-medium leading-snug text-slate-50">{rec.headline}</div>
      </div>
      {r && risk && (
        <div className="bento" aria-label="Recommended route summary">
          <div title={`Times shown in ${tzName()}`}>
            <span>Arrive</span>
            <b>{shortClock(r.arrival)}</b>
          </div>
          <div>
            <span>Distance</span>
            <b>{miles(r.distance_mi)}</b>
          </div>
          <div>
            <span>Trip time</span>
            <b>{duration(r.travel_s)}</b>
          </div>
          <div>
            <span>Worst</span>
            <b style={{ color: LEVEL_COLOR[risk.max_level] }}>{LEVEL_LABEL[risk.max_level]}</b>
          </div>
          <div className="col-span-2">
            <span>Severe or worse</span>
            <b className="tabular-nums">{Math.round(severePlus)} mi</b>
          </div>
          <div className="col-span-2">
            <span>High</span>
            <b className="tabular-nums">{Math.round(risk.miles_by_level.high)} mi</b>
          </div>
        </div>
      )}
    </div>
  );
}

function toLocalValue(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function DepartureAdvisor() {
  const advisor = useStore((s) => s.plan.advisor);
  const setDeparture = useStore((s) => s.setDeparture);
  const run = useStore((s) => s.run);
  const busy = useStore((s) => s.status === "loading");
  if (!advisor || advisor.options.length < 2) return null;
  const score = (o: (typeof advisor.options)[number]) => o.no_travel_mi * 4 + o.severe_mi * 3 + o.high_mi * 2 + o.moderate_mi * 0.5;
  const maxScore = Math.max(1, ...advisor.options.map(score));
  const sug = advisor.suggestion;
  const replan = (iso: string) => {
    setDeparture(toLocalValue(iso));
    void run();
  };
  return (
    <section aria-labelledby="advisor-h" className="panel-section">
      <h3 id="advisor-h" className="section-title">
        Departure window <span className="font-normal text-slate-400">· best route if you leave later</span>
      </h3>
      <div className="advisor-bars" role="group" aria-label="Risk of the best route by departure hour; select a bar to re-plan">
        {advisor.options.map((o) => (
          <button
            key={o.shift_h}
            type="button"
            disabled={busy || o.shift_h === 0}
            onClick={() => replan(o.departure)}
            aria-label={`Leave ${clock(o.departure)}: Route ${o.route_id}, ${Math.round(o.severe_mi + o.no_travel_mi)} miles Severe or worse, ${Math.round(o.high_mi)} miles High`}
            title={`Leave ${clock(o.departure)} → Route ${o.route_id} · ${Math.round(o.severe_mi + o.no_travel_mi)} mi Severe+ · ${Math.round(o.high_mi)} mi High`}
            className={`${sug?.shift_h === o.shift_h ? "is-best" : ""} ${o.shift_h === 0 ? "is-now" : ""}`}
            style={{ height: `${10 + (score(o) / maxScore) * 90}%`, ["--c" as string]: sug?.shift_h === o.shift_h ? "#2dd4bf" : LEVEL_COLOR[o.max_level], animationDelay: `${o.shift_h * 12}ms` }}
          />
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-slate-400">
        <span>now</span>
        <span>+12 h</span>
        <span>+24 h</span>
      </div>
      {sug ? (
        <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-teal-400/25 bg-teal-400/10 px-3 py-2 text-xs text-teal-100">
          <span>{sug.message}</span>
          <button className="btn-ghost !h-7 shrink-0 text-xs" disabled={busy} onClick={() => replan(sug.departure)}>
            Leave {shortClock(sug.departure)}
          </button>
        </div>
      ) : (
        <p className="mt-2 text-xs text-slate-400">Leaving now is as safe as any time in the next 24 h.</p>
      )}
    </section>
  );
}

export function CheckpointList() {
  // Not subscribed to the forecast hour: the table must not re-render on every scrubber frame.
  const s = useStore(
    useShallow((st) => ({
      plan: st.plan,
      selectedId: st.selectedId,
      interval: st.interval,
      hoverCp: st.hoverCp,
      setHoverCp: st.setHoverCp,
      focusOn: st.focusOn,
      setHour: st.setHour,
      setPlaying: st.setPlaying,
    })),
  );
  const cps = selectedCheckpoints(s);
  const route = s.plan.routes.find((r) => r.id === s.selectedId);
  const risk = s.selectedId ? s.plan.intervals?.[String(s.interval)]?.routes[s.selectedId] : undefined;
  if (!route || !cps.length) return null;
  return (
    <section aria-labelledby="cp-h" className="panel-section">
      <div className="flex items-baseline justify-between">
        <h3 id="cp-h" className="section-title">
          Route {route.id} checkpoints <span className="font-normal text-slate-400">· {cps.length} every {s.interval} mi</span>
        </h3>
      </div>
      {risk && risk.hazards.length > 0 && (
        <ul className="mb-2 space-y-1">
          {risk.hazards.map((h, i) => (
            <li key={i} className="rounded-md border-l-2 bg-white/[0.03] px-2 py-1 text-xs" style={{ borderColor: LEVEL_COLOR[h.level] }}>
              <b style={{ color: LEVEL_COLOR[h.level] }}>{LEVEL_LABEL[h.level]}</b> miles {Math.round(h.start_mile)}–{Math.round(h.end_mile)} ·{" "}
              {shortClock(h.eta_start)}–{shortClock(h.eta_end)}
            </li>
          ))}
        </ul>
      )}
      <div className="cp-list" role="table" aria-label={`Route ${route.id} checkpoints`} onMouseLeave={() => s.setHoverCp(null)}>
        <div className="cp-row cp-head" role="row">
          <span role="columnheader">Mile</span>
          <span role="columnheader">ETA {tzName()}</span>
          <span role="columnheader" className="text-right">Wind</span>
          <span role="columnheader" className="text-right">Rain</span>
          <span role="columnheader" className="text-right">Snow</span>
          <span role="columnheader" className="text-right">Risk</span>
        </div>
        {cps.map((cp, i) => {
          const c = cp.conditions;
          const hot = (f: "wind" | "rain" | "snow") => cp.drivers.find((d) => d.factor === f && d.level !== "low");
          const cell = (f: "wind" | "rain" | "snow", text: string) => {
            const d = hot(f);
            return (
              <span role="cell" className="text-right tabular-nums" style={d ? { color: LEVEL_COLOR[d.level], fontWeight: 600 } : undefined}>
                {text}
              </span>
            );
          };
          return (
            <div
              key={i}
              role="row"
              tabIndex={i === (s.hoverCp ?? 0) ? 0 : -1}
              className={`cp-row ${s.hoverCp === i ? "is-hover" : ""}`}
              onMouseEnter={() => s.setHoverCp(i)}
              onFocus={() => s.setHoverCp(i)}
              onClick={() => {
                s.focusOn(cp.lon, cp.lat);
                const h = (Date.parse(cp.eta) - Date.parse(route.departure)) / 3_600_000;
                s.setPlaying(false);
                s.setHour(Math.max(0, Math.min(48, Math.round(h * 4) / 4)));
              }}
              onKeyDown={(e) => {
                // one Tab stop for the whole table; arrows move between rows
                const el = e.currentTarget as HTMLElement;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  el.click();
                } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const next = (e.key === "ArrowDown" ? el.nextElementSibling : el.previousElementSibling) as HTMLElement | null;
                  if (next?.getAttribute("role") === "row" && !next.classList.contains("cp-head")) next.focus();
                }
              }}
              title={c ? weatherText(c.weather_code) : "No forecast for this ETA"}
            >
              <span role="cell" className="tabular-nums text-slate-400">{Math.round(cp.mile)}</span>
              <span role="cell" className="tabular-nums">{clock(cp.eta)}</span>
              {c ? (
                <>
                  {cell("wind", `${c.wind_mph.toFixed(0)} mph`)}
                  {cell("rain", `${c.rain_in_hr.toFixed(2)}″`)}
                  {cell("snow", `${c.snow_in_hr.toFixed(2)}″`)}
                </>
              ) : (
                <span role="cell" className="col-span-3 text-right text-slate-400">no forecast</span>
              )}
              <span role="cell" className="text-right">
                <LevelPill level={cp.level} small />
              </span>
            </div>
          );
        })}
      </div>
      {route.stops.length > 0 && (
        <p className="mt-2 text-xs text-slate-400">
          HOS:{" "}
          {route.stops.map((st, i) => (
            <span key={i}>
              {i > 0 && " · "}
              {st.kind === "rest" ? "10 h rest" : "30 min break"} at mile {Math.round(st.mile)} ({shortClock(st.start)})
            </span>
          ))}
        </p>
      )}
    </section>
  );
}
