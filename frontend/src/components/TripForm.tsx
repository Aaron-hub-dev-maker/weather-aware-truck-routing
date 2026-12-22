import { useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useStore } from "../store";
import { PlaceInput } from "./PlaceInput";
import { lb, toLocalInput, tzName } from "../lib/format";
import type { Place } from "../lib/types";

const LOAD_PRESETS = [
  { label: "Empty", value: 0 },
  { label: "30k", value: 30000 },
  { label: "42k", value: 42000 },
  { label: "Max 45k", value: 45000 },
];

export const DEMO_TRIPS: { label: string; note: string; miles: number; origin: Place; destination: Place }[] = [
  {
    label: "Denver → Salt Lake City",
    note: "Rocky Mountain passes",
    miles: 525,
    origin: { label: "Denver, Colorado", lat: 39.7392, lon: -104.9903 },
    destination: { label: "Salt Lake City, Utah", lat: 40.7608, lon: -111.891 },
  },
  {
    label: "Seattle → Boise",
    note: "Snoqualmie Pass snow",
    miles: 505,
    origin: { label: "Seattle, Washington", lat: 47.6062, lon: -122.3321 },
    destination: { label: "Boise, Idaho", lat: 43.615, lon: -116.2023 },
  },
  {
    label: "Chicago → Minneapolis",
    note: "Great Lakes wind",
    miles: 410,
    origin: { label: "Chicago, Illinois", lat: 41.8781, lon: -87.6298 },
    destination: { label: "Minneapolis, Minnesota", lat: 44.9778, lon: -93.265 },
  },
];

/** A tiny sketch of the trip: two endpoints joined by a dashed arc. */
function TripSketch({ o, d }: { o: Place; d: Place }) {
  const minX = Math.min(o.lon, d.lon);
  const maxX = Math.max(o.lon, d.lon);
  const minY = Math.min(o.lat, d.lat);
  const maxY = Math.max(o.lat, d.lat);
  const span = Math.max(maxX - minX, (maxY - minY) * 1.3, 0.1);
  const px = (lon: number) => 10 + ((lon - minX) / span) * 76 + (76 - ((maxX - minX) / span) * 76) / 2;
  const py = (lat: number) => 40 - ((lat - minY) / span) * 30 - (30 - ((maxY - minY) / span) * 30) / 2;
  const [x1, y1, x2, y2] = [px(o.lon), py(o.lat), px(d.lon), py(d.lat)];
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2 - 9;
  return (
    <svg className="sketch" viewBox="0 0 96 48" aria-hidden>
      <path d="M0 34 C 18 28 30 36 48 31 S 78 26 96 32" fill="none" stroke="#a8551b" strokeWidth="0.8" opacity="0.45" />
      <path d="M0 42 C 22 37 40 44 58 39 S 84 36 96 40" fill="none" stroke="#a8551b" strokeWidth="0.8" opacity="0.3" />
      <path d={`M${x1} ${y1} Q ${mx} ${my} ${x2} ${y2}`} fill="none" stroke="#d6127e" strokeWidth="2.2" strokeDasharray="4 3" strokeLinecap="round" />
      <circle cx={x1} cy={y1} r="3.4" fill="#fbfbf2" stroke="#13242e" strokeWidth="1.6" />
      <rect x={x2 - 3.2} y={y2 - 3.2} width="6.4" height="6.4" rx="1.2" fill="#d6127e" stroke="#13242e" strokeWidth="1.2" />
    </svg>
  );
}

export function TripForm({ onClose }: { onClose?: () => void }) {
  const s = useStore(
    useShallow((st) => ({
      origin: st.origin,
      destination: st.destination,
      departure: st.departure,
      loadLb: st.loadLb,
      hos: st.hos,
      status: st.status,
      setOrigin: st.setOrigin,
      setDestination: st.setDestination,
      swap: st.swap,
      setDeparture: st.setDeparture,
      setLoad: st.setLoad,
      setHos: st.setHos,
      run: st.run,
      cancel: st.cancel,
    })),
  );
  const busy = s.status === "loading";
  const now = toLocalInput(new Date(Date.now() - 30 * 60 * 1000));
  const max = toLocalInput(new Date(Date.now() + 7 * 24 * 3600 * 1000 - 60_000));
  const canPlan = !!s.origin && !!s.destination && !busy;
  const fill = (Math.min(s.loadLb, 50000) / 50000) * 100;
  // the number field keeps what is being typed (empty, "4", "42") and only
  // commits whole, in-range pounds; it shows the stored value again on blur
  const [draft, setDraft] = useState<string | null>(null);

  return (
    <form
      className="trip"
      onSubmit={(e) => {
        e.preventDefault();
        if (!canPlan) return;
        // On phones the page itself scrolls: the form is about to fold into
        // the much shorter trip ticket, so move to its top first. Otherwise
        // the browser clamps the offset and later drifts back toward it as
        // results stream in, ending at the bottom of the page.
        const form = e.currentTarget;
        const panel = form.closest<HTMLElement>(".panel");
        if (panel && getComputedStyle(panel).overflowY === "visible" && form.getBoundingClientRect().top < 0)
          form.scrollIntoView({ block: "start", behavior: "instant" });
        void s.run();
      }}
      aria-label="Trip details"
    >
      {onClose && (
        <button type="button" className="btn-back" onClick={onClose}>
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Back to results
        </button>
      )}
      <div className="legs">
        <PlaceInput label="Origin" dot="origin" value={s.origin} onChange={s.setOrigin} placeholder="City, address or warehouse" />
        <PlaceInput label="Destination" dot="destination" value={s.destination} onChange={s.setDestination} placeholder="Where is the load going?" />
        <button type="button" className="swap" onClick={s.swap} aria-label="Swap origin and destination" title="Swap">
          <svg viewBox="0 0 24 24" aria-hidden>
            <path d="M8 4v15m0 0-3.5-3.5M8 19l3.5-3.5M16 20V5m0 0-3.5 3.5M16 5l3.5 3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>

      <div className="when">
        <div className="grow">
          <label htmlFor="departure" className="label">
            Departure <span className="label-note">{tzName()}</span>
          </label>
          <input id="departure" type="datetime-local" className="field" value={s.departure} min={now} max={max} onChange={(e) => s.setDeparture(e.target.value)} required />
        </div>
        <button type="button" className="btn-quiet" onClick={() => s.setDeparture(toLocalInput(new Date()))}>
          Now
        </button>
      </div>

      <div className="load">
        <div className="load-head">
          <label htmlFor="load" className="label">
            Load weight
          </label>
          <output htmlFor="load" className="load-value num">
            {lb(s.loadLb)}
          </output>
        </div>
        <div className="load-track">
          <input
            id="load"
            type="range"
            min={0}
            max={50000}
            step={500}
            value={Math.min(s.loadLb, 50000)}
            onChange={(e) => s.setLoad(Number(e.target.value))}
            className="range"
            aria-valuetext={lb(s.loadLb)}
            style={{ "--fill": `${fill}%` } as React.CSSProperties}
          />
          <span className="rule" style={{ left: "60%" }} aria-hidden>
            30k wind rule
          </span>
          <span className="rule" style={{ left: "80%" }} aria-hidden>
            40k
          </span>
        </div>
        <div className="presets">
          {LOAD_PRESETS.map((p) => (
            <button key={p.label} type="button" className="chip" aria-pressed={s.loadLb === p.value} onClick={() => s.setLoad(p.value)}>
              {p.label}
            </button>
          ))}
          <input
            type="number"
            inputMode="numeric"
            className="field field-sm num"
            aria-label="Load weight in pounds"
            min={0}
            max={200000}
            step={1}
            value={draft ?? String(s.loadLb)}
            onChange={(e) => {
              const v = e.target.value.replace(/^0+(?=\d)/, ""); // no "05"
              setDraft(v);
              const n = Number(v);
              if (v.trim() !== "" && Number.isFinite(n)) s.setLoad(n);
            }}
            onBlur={() => setDraft(null)}
          />
        </div>
        {s.loadLb > 48000 && (
          <p className="field-msg">Heavier than a typical legal payload (about 45,000 lb on an 80,000 lb truck). Planned as entered.</p>
        )}
      </div>

      <label className="hos">
        <span>
          <b>Hours-of-Service stops</b>
          <small>30-min break after 8 h and a 10-h rest after 11 h of driving move every ETA.</small>
        </span>
        <input type="checkbox" className="toggle" checked={s.hos} onChange={(e) => s.setHos(e.target.checked)} />
      </label>

      <div className="go">
        <button type="submit" className="btn-go" disabled={!canPlan}>
          {busy ? "Planning…" : "Find safest route"}
          {!busy && (
            <svg viewBox="0 0 24 24" aria-hidden>
              <path d="M5 12h13m-5-5 5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </button>
        {busy && (
          <button type="button" className="btn-quiet" onClick={s.cancel}>
            Cancel
          </button>
        )}
      </div>
      {!busy && (!s.origin || !s.destination) && (s.origin || s.destination) && (
        <p className="field-msg go-hint">Choose {s.origin ? "a destination" : "an origin"} from the suggestions to plan the trip.</p>
      )}

      {!s.origin && !s.destination && (
        <section className="demos" aria-label="Example trips">
          <h2>Try a winter corridor</h2>
          <div className="demo-grid">
            {DEMO_TRIPS.map((t, i) => (
              <button
                key={t.label}
                type="button"
                className="demo"
                aria-label={t.label}
                style={{ animationDelay: `${120 + i * 70}ms` }}
                onClick={() => {
                  s.setOrigin(t.origin);
                  s.setDestination(t.destination);
                }}
              >
                <TripSketch o={t.origin} d={t.destination} />
                <b>{t.label}</b>
                <small>
                  {t.note} · ~{t.miles} mi
                </small>
              </button>
            ))}
          </div>
        </section>
      )}
    </form>
  );
}
