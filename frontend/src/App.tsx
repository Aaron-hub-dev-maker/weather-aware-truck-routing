import { lazy, Suspense, useEffect, useState } from "react";
import { useStore, type Stage } from "./store";
import { TripForm } from "./components/TripForm";
import { CheckpointList, DepartureAdvisor, IntervalToggle, RecommendationBanner, RouteCards } from "./components/Results";
import { TimeScrubber } from "./components/TimeScrubber";
import { health } from "./lib/api";
import { fromQuery } from "./lib/share";
import { toLocalInput } from "./lib/format";
import { LEVEL_COLOR, LEVEL_LABEL } from "./lib/palette";
import { LEVELS } from "./lib/types";

const MapView = lazy(() => import("./components/MapView").then((m) => ({ default: m.MapView })));

const STAGES: { id: Stage; label: string }[] = [
  { id: "routing", label: "Truck routes" },
  { id: "weather", label: "Forecast at each ETA" },
  { id: "analysis", label: "Risk & recommendation" },
  { id: "advisor", label: "Departure window" },
  { id: "heatmap", label: "Corridor heatmap" },
];

function Progress() {
  const status = useStore((s) => s.status);
  const done = useStore((s) => s.stagesDone);
  const timings = useStore((s) => s.plan.timings);
  if (status !== "loading" && !timings) return null;
  if (status !== "loading" && timings)
    return (
      <p className="text-[11px] text-slate-500" data-testid="timings">
        Planned in {(timings.heatmap / 1000).toFixed(1)} s · routes {(timings.routing / 1000).toFixed(1)} s · forecasts {((timings.weather - timings.routing) / 1000).toFixed(1)} s
      </p>
    );
  const current = STAGES.find((s) => !done.includes(s.id))?.id;
  return (
    <ol className="progress" aria-live="polite" aria-label="Planning progress">
      {STAGES.map((s) => (
        <li key={s.id} className={done.includes(s.id) ? "is-done" : s.id === current ? "is-active" : ""}>
          {s.label}
        </li>
      ))}
    </ol>
  );
}

function Warmup() {
  const [state, setState] = useState<"ok" | "waking" | "down">("ok");
  const [provider, setProvider] = useState<string | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    const slow = setTimeout(() => setState("waking"), 2500);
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
  useEffect(() => {
    if (provider) document.documentElement.dataset.provider = provider;
  }, [provider]);
  if (state === "ok") return null;
  return (
    <div className={`banner ${state === "down" ? "banner-danger" : "banner-warn"}`} role="status">
      {state === "waking"
        ? "Waking the routing server (free hosting sleeps when idle — first request can take ~30 s)…"
        : "The routing server isn't responding. Please try again shortly."}
    </div>
  );
}

function ShareButton() {
  const [copied, setCopied] = useState(false);
  const ready = useStore((s) => s.status === "ready");
  if (!ready) return null;
  return (
    <button
      className="btn-ghost !h-7 shrink-0 whitespace-nowrap text-xs"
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
      {copied ? "Link copied ✓" : "Share link"}
    </button>
  );
}

function RiskKey() {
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

function EmptyHero() {
  const steps = [
    { k: "01", t: "Truck routes", d: "Three options from TomTom's truck profile, weighted by your load." },
    { k: "02", t: "Forecast at your ETA", d: "Weather read for the hour you reach every checkpoint — HOS stops included." },
    { k: "03", t: "Risk-ranked", d: "Fewest Severe → fewest High → lowest average risk → fastest." },
  ];
  return (
    <section className="empty-hero" aria-labelledby="hero-h">
      <h2 id="hero-h">
        Plan around the weather,
        <br />
        <span>not through it.</span>
      </h2>
      <ol>
        {steps.map((s) => (
          <li key={s.k}>
            <b>{s.k}</b>
            <div>
              <strong>{s.t}</strong>
              <p>{s.d}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

export default function App() {
  const status = useStore((s) => s.status);
  const error = useStore((s) => s.error);
  const routes = useStore((s) => s.plan.routes);
  const provider = useStore((s) => s.plan.provider);
  const fallback = useStore((s) => s.plan.fallbackReason);
  const loadLb = useStore((s) => s.plan.loadLb);

  // Restore a shared trip from the URL and plan it straight away.
  useEffect(() => {
    const t = fromQuery(window.location.search);
    if (!t) return;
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
        <header className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden>
              <rect width="32" height="32" rx="8" fill="#0f3d4a" />
              <path d="M6 21c4-9 9-9 12-4s6 4 8-3" stroke="#2dd4bf" strokeWidth="2.6" fill="none" strokeLinecap="round" />
              <circle cx="6" cy="21" r="2.4" fill="#34d399" />
              <circle cx="26" cy="14" r="2.4" fill="#ef4444" />
            </svg>
            <div>
              <h1 className="text-[15px] font-semibold leading-tight text-slate-50">Weather-Aware Truck Routing</h1>
              <p className="text-[11px] leading-tight text-slate-400">Safest route by forecast at every ETA, load & time</p>
            </div>
          </div>
          <ShareButton />
        </header>

        <Warmup />
        <TripForm />
        <Progress />

        {status === "error" && error && (
          <div className="banner banner-danger" role="alert">
            {error}
          </div>
        )}

        {routes.length > 0 && (
          <>
            <div className="flex items-center justify-between gap-2 pt-1">
              <h2 className="section-title !mb-0">
                {routes.length} route{routes.length > 1 ? "s" : ""}
                <span className="ml-1 font-normal text-slate-500">
                  · {provider === "tomtom" ? "TomTom truck routing" : "OSRM"} · {loadLb.toLocaleString()} lb
                </span>
              </h2>
              <IntervalToggle />
            </div>
            {fallback && <p className="text-[11px] text-amber-300/80">Primary router unavailable, using fallback ({fallback}).</p>}
            <RecommendationBanner />
            <RouteCards />
            <DepartureAdvisor />
            <CheckpointList />
          </>
        )}

        {routes.length === 0 && status !== "loading" && <EmptyHero />}
        <footer className="mt-auto pt-2 text-[10px] text-slate-600">
          Routing © TomTom / OSRM · Weather © Open-Meteo · Map © CARTO, OpenStreetMap
        </footer>
      </aside>

      <main className="map-wrap">
        <Suspense fallback={<div className="absolute inset-0 grid place-items-center text-sm text-slate-500">Loading map…</div>}>
          <MapView />
        </Suspense>
        <RiskKey />
        {routes.length > 0 && <TimeScrubber />}
      </main>
    </div>
  );
}
