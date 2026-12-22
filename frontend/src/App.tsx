import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useStore } from "./store";
import { TripForm } from "./components/TripForm";
import { TripTicket } from "./components/TripTicket";
import { HeroBand } from "./components/HeroBand";
import { CheckpointList, DepartureAdvisor, IntervalToggle, RecommendationBanner, RouteCards } from "./components/Results";
import { TimeScrubber } from "./components/TimeScrubber";
import { health } from "./lib/api";
import { fromQuery } from "./lib/share";
import { toLocalInput } from "./lib/format";
import { LEVEL_COLOR, LEVEL_LABEL } from "./lib/palette";
import { LEVELS } from "./lib/types";

const MapView = lazy(() => import("./components/MapView").then((m) => ({ default: m.MapView })));

function Timings() {
  const status = useStore((s) => s.status);
  const timings = useStore((s) => s.plan.timings);
  if (status === "loading" || !timings) return null;
  return (
    <div className="meta-row">
      <p className="timings" data-testid="timings" title={`Routes ${(timings.routing / 1000).toFixed(1)} s · forecasts ${((timings.weather - timings.routing) / 1000).toFixed(1)} s`}>
        Planned in {(timings.heatmap / 1000).toFixed(1)} s
      </p>
      <ShareButton />
    </div>
  );
}

/** Placeholder lanes while the first routes are on their way. */
function SkeletonLanes() {
  return (
    <div className="skeleton" aria-hidden>
      {[0, 1, 2].map((i) => (
        <div key={i} className="sk-lane" style={{ animationDelay: `${i * 120}ms` }}>
          <i className="sk-chip" />
          <i className="sk-line sk-w60" />
          <i className="sk-line sk-w90" />
          <i className="sk-bar" />
        </div>
      ))}
    </div>
  );
}

/** Decorative atlas compass rose (the map never rotates, so north is up). */
function CompassRose() {
  return (
    <svg className="compass" viewBox="0 0 64 64" aria-hidden>
      <circle cx="32" cy="32" r="22" fill="rgba(251,251,242,0.85)" stroke="#13242e" strokeWidth="1.2" />
      <circle cx="32" cy="32" r="17" fill="none" stroke="#a8551b" strokeWidth="0.8" strokeDasharray="1.5 2.2" />
      <path d="M32 6 L36 32 L32 30 L28 32 Z" fill="#13242e" />
      <path d="M32 58 L28 32 L32 34 L36 32 Z" fill="#fbfbf2" stroke="#13242e" strokeWidth="1" />
      <path d="M6 32 L32 28 L30 32 L32 36 Z" fill="#fbfbf2" stroke="#13242e" strokeWidth="1" />
      <path d="M58 32 L32 36 L34 32 L32 28 Z" fill="#13242e" />
      <circle cx="32" cy="32" r="2.4" fill="#d6127e" />
      <text x="32" y="5.5" textAnchor="middle" fontSize="7.5" fontWeight="800" fill="#13242e">
        N
      </text>
    </svg>
  );
}

/** Wakes a sleeping free-tier API as soon as the page opens, and says so. */
function useServer() {
  const [state, setState] = useState<"checking" | "ok" | "waking" | "down">("checking");
  const [provider, setProvider] = useState<string | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    const slow = setTimeout(() => setState((s) => (s === "checking" ? "waking" : s)), 2500);
    let tries = 0;
    const ping = async () => {
      try {
        const h = await health(ctrl.signal);
        setProvider(h.routing_provider);
        setState("ok");
        clearTimeout(slow);
      } catch {
        if (ctrl.signal.aborted) return;
        if (++tries < 12) setTimeout(ping, 5000);
        else setState("down");
      }
    };
    void ping();
    return () => {
      ctrl.abort();
      clearTimeout(slow);
    };
  }, []);
  return { state, provider };
}

function ShareButton() {
  const [copied, setCopied] = useState(false);
  const ready = useStore((s) => s.status === "ready");
  if (!ready) return null;
  return (
    <button
      className="btn-quiet btn-sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(window.location.href);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard blocked */
        }
      }}
    >
      {copied ? "Link copied" : "Share link"}
    </button>
  );
}

function MapKey() {
  return (
    <div className="map-key" aria-label="Risk levels">
      {LEVELS.map((l) => (
        <span key={l}>
          <i style={{ background: LEVEL_COLOR[l] }} />
          {LEVEL_LABEL[l]}
        </span>
      ))}
    </div>
  );
}

/** Empty state: the grading rules themselves, set like a map legend. */
function Legend() {
  const rows: { name: string; unit: string; bands: string[] }[] = [
    { name: "Wind", unit: "mph", bands: ["< 25", "25–34", "35–44", "45–54", "≥ 55"] },
    { name: "Rain", unit: "in/hr", bands: ["< .10", ".10–.25", ".25–.50", ".50–1.0", "> 1.0"] },
    { name: "Snow", unit: "in/hr", bands: ["< .5", ".5–1", "1–2", "2–3", "> 3"] },
  ];
  return (
    <section className="legend" aria-labelledby="legend-h">
      <h2 id="legend-h">Plan around the weather, not through it.</h2>
      <p>
        Three truck routes, the forecast for the hour you reach every checkpoint, graded by the table below and ranked by fewest
        Severe miles, then fewest High miles, then lowest average risk, then time.
      </p>
      <div className="grade" role="table" aria-label="Risk grading">
        <div role="row" className="grade-head">
          <span role="columnheader" />
          {LEVELS.map((l) => (
            <span role="columnheader" key={l} style={{ "--c": LEVEL_COLOR[l] } as React.CSSProperties}>
              {LEVEL_LABEL[l]}
            </span>
          ))}
        </div>
        {rows.map((r) => (
          <div role="row" key={r.name}>
            <span role="rowheader">
              {r.name} <small>{r.unit}</small>
            </span>
            {r.bands.map((b, i) => (
              <span role="cell" className="num" key={i}>
                {b}
              </span>
            ))}
          </div>
        ))}
      </div>
      <ul className="rules">
        <li>
          <b>Load rules.</b> 45–54 mph with more than 30,000 lb is No Travel; 35–44 mph with more than 40,000 lb is Severe.
        </li>
        <li>
          <b>Timing.</b> ETAs include Hours-of-Service breaks and rests, so each checkpoint reads the right forecast hour.
        </li>
      </ul>
    </section>
  );
}

export default function App() {
  const status = useStore((s) => s.status);
  const error = useStore((s) => s.error);
  const routes = useStore((s) => s.plan.routes);
  const provider = useStore((s) => s.plan.provider);
  const fallback = useStore((s) => s.plan.fallbackReason);
  const interval = useStore((s) => s.interval);
  const canRetry = useStore((s) => !!s.origin && !!s.destination);
  const server = useServer();
  // After a plan starts the form folds into a trip ticket so results come
  // first; "Edit trip" unfolds it again.
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (status === "loading") setEditing(false);
  }, [status]);
  const showForm = editing || (routes.length === 0 && status !== "loading");
  // Desktop: the panel scrolls on its own. If folding the form leaves the
  // ticket above the panel's view, bring it back. (Phones are handled in the
  // form's submit, before the fold.)
  useEffect(() => {
    if (showForm) return;
    const el = document.querySelector<HTMLElement>(".ticket");
    const panel = el?.closest<HTMLElement>(".panel");
    if (!el || !panel || getComputedStyle(panel).overflowY === "visible") return;
    if (el.getBoundingClientRect().top < panel.getBoundingClientRect().top) {
      const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      el.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
    }
  }, [showForm]);

  // The button that was pressed (Find, Edit trip, Back) unmounts with the
  // form or the ticket: move focus to what replaced it, not to <body>.
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const lost = !document.activeElement || document.activeElement === document.body;
    if (!lost) return;
    const target = showForm ? document.querySelector<HTMLElement>(".trip input") : document.querySelector<HTMLElement>(".ticket");
    target?.focus({ preventScroll: true });
  }, [showForm]);

  // An error can appear below the fold on phones: bring it into view.
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (status === "error" && error) alertRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [status, error]);

  // Restore a shared trip from the URL and plan it straight away.
  useEffect(() => {
    const t = fromQuery(window.location.search);
    if (!t) {
      if (/[?&](from|to)=/.test(window.location.search))
        useStore.setState({ status: "error", error: "That shared link is incomplete, so the trip couldn't be restored. Plan it again below." });
      return;
    }
    const s = useStore.getState();
    s.setOrigin(t.origin);
    s.setDestination(t.destination);
    const future = t.departure.getTime() > Date.now() - 30 * 60_000 ? t.departure : new Date();
    s.setDeparture(toLocalInput(future));
    s.setLoad(t.loadLb);
    s.setHos(t.hos);
    void s.run();
  }, []);

  return (
    <div className="app">
      <aside className="panel" aria-label="Trip planner">
        <HeroBand>
          <h1>Weather-Aware Truck Routing</h1>
          <p className={`status status-${server.state}`}>
            <i aria-hidden />
            {server.state === "ok"
              ? `Live · ${(provider ?? server.provider) === "tomtom" ? "TomTom truck routing" : "OSRM routing"} · Open-Meteo forecasts`
              : server.state === "waking"
                ? "Waking the routing server, about 30 s on free hosting…"
                : server.state === "down"
                  ? "Routing server isn't responding; try again shortly"
                  : "Connecting…"}
          </p>
        </HeroBand>

        {showForm ? (
          <TripForm
            onClose={
              editing && routes.length > 0
                ? () => {
                    useStore.getState().restoreTrip(); // edits not planned are discarded
                    setEditing(false);
                  }
                : undefined
            }
          />
        ) : (
          <TripTicket onEdit={() => setEditing(true)} />
        )}
        <Timings />

        {status === "error" && error && (
          <div className="alert" role="alert" ref={alertRef}>
            <span>{error}</span>
            {canRetry && (
              <button type="button" className="btn-quiet btn-sm" onClick={() => void useStore.getState().run()}>
                Try again
              </button>
            )}
          </div>
        )}

        {routes.length > 0 && (
          <>
            <div className="results-head">
              <h2>
                {routes.length} route{routes.length > 1 ? "s" : ""}
                <span className="h-note">{provider === "tomtom" ? "TomTom truck routing" : "OSRM routing"}</span>
              </h2>
              <IntervalToggle />
            </div>
            {/* phones stack the map above the panel: a way back up to it */}
            <button
              type="button"
              className="btn-quiet btn-sm map-jump"
              onClick={() => document.querySelector('[aria-label="Route map"]')?.scrollIntoView({ behavior: "smooth", block: "start" })}
            >
              ↑ Show the routes on the map
            </button>
            {fallback && <p className="note-warn">Primary router unavailable, using the fallback ({fallback}).</p>}
            {/* keyed by interval: switching re-plays the entrance so the change reads as a transition */}
            <div className="results" key={interval}>
              <RecommendationBanner />
              <RouteCards />
              <DepartureAdvisor />
              <CheckpointList />
            </div>
          </>
        )}

        {routes.length === 0 && status === "loading" && <SkeletonLanes />}
        {routes.length === 0 && status !== "loading" && <Legend />}
        <footer className="credits">Routing © TomTom, OSRM · Weather © Open-Meteo · Map © CARTO, OpenStreetMap contributors</footer>
      </aside>

      <main className={`map-wrap ${routes.length ? "" : "is-empty"}`}>
        <Suspense fallback={<div className="map-loading">Loading map…</div>}>
          <MapView />
        </Suspense>
        <MapKey />
        <CompassRose />
        {routes.length > 0 && <TimeScrubber />}
      </main>
    </div>
  );
}
