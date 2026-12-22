import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { selectedCheckpoints, useStore } from "../store";
import { LEVEL_COLOR, LEVEL_LABEL, LEVEL_RANK } from "../lib/palette";
import { clock, clockSpan, duration, miles, tzName, weatherText } from "../lib/format";
import { INTERVALS, LEVELS, type CheckpointDTO, type Level, type RouteDTO, type RouteRisk } from "../lib/types";
import { RoadShields } from "./RoadShield";

export function LevelPill({ level, small }: { level: Level | null; small?: boolean }) {
  return (
    <span className={`pill ${small ? "pill-sm" : ""}`} style={{ "--c": level ? LEVEL_COLOR[level] : "#8a8f87" } as React.CSSProperties}>
      {level ? LEVEL_LABEL[level] : "No data"}
    </span>
  );
}

/** A route's risk along its length — each checkpoint's owned stretch — drawn
 * to a shared mileage scale so longer routes are visibly longer. */
export function RiskStrip({ route, cps, scaleMi }: { route: RouteDTO; cps: CheckpointDTO[]; scaleMi?: number }) {
  const setHover = useStore((s) => s.setHoverCp);
  const selectedId = useStore((s) => s.selectedId);
  const width = scaleMi ? `${(route.distance_mi / scaleMi) * 100}%` : "100%";
  if (!cps.length) return <div className="strip strip-loading" style={{ width }} />;
  return (
    <div className="strip" style={{ width }} role="img" aria-label={`Risk along route ${route.id}`}>
      {cps.map((cp, k) => {
        const start = k === 0 ? 0 : (cps[k - 1].mile + cp.mile) / 2;
        const end = k === cps.length - 1 ? route.distance_mi : (cp.mile + cps[k + 1].mile) / 2;
        return (
          <span
            key={k}
            style={{ width: `${((end - start) / route.distance_mi) * 100}%`, background: cp.level ? LEVEL_COLOR[cp.level] : "#c9c3ad" }}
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
  const unknown = Math.round(risk.unknown_mi);
  const gap = unknown > 0 && (
    <span className="mbl-unknown" title="No forecast was available for these checkpoints">
      <i />
      {unknown} mi no forecast
    </span>
  );
  if (!shown.length)
    return gap ? (
      <span className="mbl">
        <span className="clear">Otherwise clear</span>
        {gap}
      </span>
    ) : (
      <span className="clear">Clear the whole way</span>
    );
  return (
    <span className="mbl">
      {shown
        .sort((a, b) => LEVEL_RANK[b] - LEVEL_RANK[a])
        .map((l) => (
          <span key={l}>
            <i style={{ background: LEVEL_COLOR[l] }} />
            {Math.round(risk.miles_by_level[l])} mi {LEVEL_LABEL[l]}
          </span>
        ))}
      {gap}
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
    <div className="seg" role="group" aria-label="Weather sampling interval">
      {INTERVALS.map((iv) => (
        <button key={iv} type="button" aria-pressed={interval === iv} onClick={() => setInterval(iv)}>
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
  const failed = useStore((s) => s.status === "error");
  const analysis = plan.intervals?.[String(interval)];
  const rec = analysis?.recommendation;
  const fastest = useMemo(() => Math.min(...plan.routes.map((r) => r.travel_s)), [plan.routes]);
  const longest = useMemo(() => Math.max(...plan.routes.map((r) => r.distance_mi)), [plan.routes]);
  const order = rec ? rec.ranking : plan.routes.map((r) => r.id);

  return (
    <div className="lanes" role="list" aria-label="Route options">
      {order.map((id, rank) => {
        const r = plan.routes.find((x) => x.id === id);
        if (!r) return null;
        const risk = analysis?.routes[id];
        const cps = plan.checkpoints && risk ? risk.indices.map((i) => plan.checkpoints![id][i]) : [];
        const isRec = rec?.recommended_id === id;
        const recWord = rec?.blocked ? "Least risky" : "Recommended";
        const reason = rec?.reasons.find((x) => x.other_id === id);
        return (
          <div key={id} role="listitem">
            <button
              type="button"
              aria-label={`Route ${id} ${r.name}${isRec ? `, ${recWord.toLowerCase()}` : ""}`}
              className={`lane ${selectedId === id ? "is-selected" : ""} ${hoverRouteId === id ? "is-hover" : ""}`}
              style={{ animationDelay: `${rank * 50}ms` }}
              onClick={() => select(id)}
              onMouseEnter={() => setHoverRoute(id)}
              onMouseLeave={() => setHoverRoute(null)}
              aria-pressed={selectedId === id}
            >
              <span className="lane-top">
                <span className="lane-id">{id}</span>
                <span className="lane-roads">{r.roads.length ? <RoadShields roads={r.roads} /> : <span className="lane-name">{r.name}</span>}</span>
                {isRec ? <span className="tag-rec">{recWord}</span> : rec ? <span className="lane-rank">#{rank + 1}</span> : null}
              </span>
              <span className="lane-figs">
                <b className="num">{duration(r.travel_s)}</b>
                <span className="num">{miles(r.distance_mi)}</span>
                {r.travel_s > fastest + 60 && <span className="num dim">+{duration(r.travel_s - fastest)}</span>}
                <span className="lane-arrive">Arrive {clock(r.arrival)}</span>
              </span>
              <RiskStrip route={r} cps={cps} scaleMi={longest} />
              <span className="lane-foot">
                {risk ? <MilesByLevel risk={risk} /> : <span className="dim">{failed ? "No weather: planning stopped early" : "Sampling weather…"}</span>}
                {risk && <LevelPill level={risk.max_level} small />}
              </span>
              {!isRec && reason && <span className="lane-why">Not chosen: {notChosen(rec!.recommended_id, reason, r.travel_s - fastestOf(plan.routes, rec!.recommended_id))}</span>}
              {r.generated && <span className="lane-why">Alternate corridor through a generated waypoint.</span>}
            </button>
          </div>
        );
      })}
    </div>
  );
}

/** The verdict, set as a green overhead freeway sign. */
export function RecommendationBanner() {
  const plan = useStore((s) => s.plan);
  const interval = useStore((s) => s.interval);
  const rec = plan.intervals?.[String(interval)]?.recommendation;
  if (!rec) return null;
  const r = plan.routes.find((x) => x.id === rec.recommended_id);
  const risk = plan.intervals?.[String(interval)]?.routes[rec.recommended_id];
  const severePlus = risk ? risk.miles_by_level.severe + risk.miles_by_level.no_travel : 0;
  return (
    <div className={`verdict ${rec.blocked ? "is-blocked" : ""}`} role="status" aria-live="polite">
      <div className="sign">
        <div className="sign-inner">
          <span className="sign-kicker">
            {rec.blocked ? "Least risky · no route is safe" : "Recommended"} · sampled every {interval} mi
          </span>
          <span className="sign-main">
            <span className="sign-route">Route {rec.recommended_id}</span>
            {r && <RoadShields roads={r.roads} size={26} />}
            <svg className="sign-arrow" viewBox="0 0 24 24" aria-hidden>
              <path d="M6 18 L17 7 M9 6 H18 V15" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </span>
          {r && (
            <span className="sign-sub num" title={`Times shown in ${tzName()}`}>
              Arrive {clock(r.arrival)} · {miles(r.distance_mi)} · {duration(r.travel_s)}
            </span>
          )}
        </div>
      </div>
      <p className="verdict-why">{rec.headline}</p>
      {risk && (
        <dl className="facts" aria-label="Recommended route summary">
          <div>
            <dt>Worst level</dt>
            <dd>
              <LevelPill level={risk.max_level} />
            </dd>
          </div>
          <div>
            <dt>Severe or worse</dt>
            <dd className="num">{Math.round(severePlus)} mi</dd>
          </div>
          <div>
            <dt>High</dt>
            <dd className="num">{Math.round(risk.miles_by_level.high)} mi</dd>
          </div>
          <div>
            <dt>Avg. risk</dt>
            <dd className="num">{risk.avg_risk.toFixed(2)}</dd>
          </div>
        </dl>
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
  const [active, setActive] = useState<number | null>(null);
  if (!advisor || advisor.options.length < 2) return null;
  const opts = advisor.options;
  const score = (o: (typeof opts)[number]) => o.no_travel_mi * 4 + o.severe_mi * 3 + o.high_mi * 2 + o.moderate_mi * 0.5;
  const maxScore = Math.max(1, ...opts.map(score));
  const sug = advisor.suggestion;
  const replan = (iso: string) => {
    setDeparture(toLocalValue(iso));
    void run();
  };
  // one Tab stop for the whole row of bars; arrow keys move between hours
  const sugIdx = sug ? opts.findIndex((o) => o.shift_h === sug.shift_h) : -1;
  const focusIdx = active ?? (sugIdx > 0 ? sugIdx : 1);
  const describe = (o: (typeof opts)[number]) => {
    const parts = [`${Math.round(o.severe_mi + o.no_travel_mi)} mi Severe or worse`, `${Math.round(o.high_mi)} mi High`, `${Math.round(o.moderate_mi)} mi Moderate`];
    return `Leave ${clock(o.departure)}${o.shift_h === 0 ? " (as planned)" : ""}: Route ${o.route_id}, worst ${LEVEL_LABEL[o.max_level]} · ${parts.join(" · ")}`;
  };
  const now = opts[0];
  const allBad = !sug && (now.max_level === "severe" || now.max_level === "no_travel");
  return (
    <section aria-labelledby="advisor-h" className="section">
      <h3 id="advisor-h">Departure window</h3>
      <p className="section-note">Weather on the best route if you leave later than planned (sampled every {advisor.interval_mi} mi). Pick an hour to re-plan.</p>
      <div className="bars" role="group" aria-label="Risk of the best route by departure hour; select a bar to re-plan">
        {opts.map((o, i) => (
          <button
            key={o.shift_h}
            type="button"
            disabled={busy || o.shift_h === 0}
            tabIndex={i === focusIdx ? 0 : -1}
            onClick={() => replan(o.departure)}
            onFocus={() => setActive(i)}
            onKeyDown={(e) => {
              const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
              const to = e.key === "Home" ? 1 : e.key === "End" ? opts.length - 1 : step ? Math.min(opts.length - 1, Math.max(1, i + step)) : -1;
              if (to < 0) return;
              e.preventDefault();
              ((e.currentTarget.parentElement?.children[to] as HTMLElement | undefined) ?? null)?.focus();
            }}
            aria-label={describe(o)}
            title={describe(o)}
            className={`${sug?.shift_h === o.shift_h ? "is-best" : ""} ${o.shift_h === 0 ? "is-now" : ""}`}
            style={{ ["--c" as string]: LEVEL_COLOR[o.max_level], ["--h" as string]: `${12 + (score(o) / maxScore) * 88}%`, animationDelay: `${o.shift_h * 12}ms` }}
          >
            <i />
          </button>
        ))}
      </div>
      <div className="bars-axis">
        <span>as planned</span>
        <span>+12 h</span>
        <span>+24 h</span>
      </div>
      {sug ? (
        <div className="advice">
          <span>{sug.message}</span>
          <button className="btn-quiet" disabled={busy} onClick={() => replan(sug.departure)}>
            Leave {clock(sug.departure)}
          </button>
        </div>
      ) : allBad ? (
        <p className="section-note is-warn">No departure in the next 24 h avoids this weather: every hour is as risky as leaving as planned.</p>
      ) : (
        <p className="section-note">Leaving as planned is as safe as any time in the next 24 h.</p>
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
    <section aria-labelledby="cp-h" className="section">
      <h3 id="cp-h">
        Route {route.id} checkpoints <span className="h-note">{cps.length}, every {s.interval} mi</span>
      </h3>
      {risk && risk.hazards.length > 0 && (
        <ul className="hazards">
          {risk.hazards.map((h, i) => (
            <li key={i} style={{ "--c": LEVEL_COLOR[h.level] } as React.CSSProperties}>
              <b>{LEVEL_LABEL[h.level]}</b> miles {Math.round(h.start_mile)}–{Math.round(h.end_mile)} · {clockSpan(h.eta_start, h.eta_end)}
            </li>
          ))}
        </ul>
      )}
      {/* keyed by route: a newly selected route's table starts at its first row */}
      <div key={route.id} className="cp-list" role="table" aria-label={`Route ${route.id} checkpoints`} onMouseLeave={() => s.setHoverCp(null)}>
        <div className="cp-row cp-head" role="row">
          <span role="columnheader">Mile</span>
          <span role="columnheader">ETA {tzName()}</span>
          <span role="columnheader" className="r" aria-label="Wind, mph">
            Wind<small>mph</small>
          </span>
          <span role="columnheader" className="r" aria-label="Rain, inches per hour">
            Rain<small>in/hr</small>
          </span>
          <span role="columnheader" className="r" aria-label="Snow, inches per hour">
            Snow<small>in/hr</small>
          </span>
          <span role="columnheader" className="r">
            Risk
          </span>
        </div>
        {cps.map((cp, i) => {
          const c = cp.conditions;
          const hot = (f: "wind" | "rain" | "snow") => cp.drivers.find((d) => d.factor === f && d.level !== "low");
          const cell = (f: "wind" | "rain" | "snow", text: string) => {
            const d = hot(f);
            return (
              <span role="cell" className={`r num ${d ? "hot" : ""}`} style={d ? ({ "--c": LEVEL_COLOR[d.level] } as React.CSSProperties) : undefined}>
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
                // stacked layouts: the map is far above the table, so bring it into view
                const map = document.querySelector('[aria-label="Route map"]');
                const box = map?.getBoundingClientRect();
                if (map && box && (box.bottom < 80 || box.top > window.innerHeight - 80)) map.scrollIntoView({ behavior: "smooth", block: "start" });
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
              <span role="cell" className="num dim">
                {Math.round(cp.mile)}
              </span>
              <span role="cell" className="num">
                {clock(cp.eta)}
              </span>
              {c ? (
                <>
                  {cell("wind", c.wind_mph.toFixed(0))}
                  {cell("rain", c.rain_in_hr.toFixed(2))}
                  {cell("snow", c.snow_in_hr.toFixed(2))}
                </>
              ) : (
                <span role="cell" className="r dim span3">
                  no forecast
                </span>
              )}
              <span role="cell" className="r">
                <LevelPill level={cp.level} small />
              </span>
            </div>
          );
        })}
      </div>
      {route.stops.length > 0 && (
        <p className="section-note">
          Hours of Service:{" "}
          {route.stops.map((st, i) => (
            <span key={i}>
              {i > 0 && " · "}
              {st.kind === "rest" ? "10 h rest" : "30 min break"} at mile {Math.round(st.mile)} ({clock(st.start)})
            </span>
          ))}
        </p>
      )}
    </section>
  );
}
