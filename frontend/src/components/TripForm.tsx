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

export const DEMO_TRIPS: { label: string; origin: Place; destination: Place }[] = [
  {
    label: "Denver → Salt Lake City",
    origin: { label: "Denver, Colorado", lat: 39.7392, lon: -104.9903 },
    destination: { label: "Salt Lake City, Utah", lat: 40.7608, lon: -111.891 },
  },
  {
    label: "Chicago → Minneapolis",
    origin: { label: "Chicago, Illinois", lat: 41.8781, lon: -87.6298 },
    destination: { label: "Minneapolis, Minnesota", lat: 44.9778, lon: -93.265 },
  },
  {
    label: "Dallas → Atlanta",
    origin: { label: "Dallas, Texas", lat: 32.7767, lon: -96.797 },
    destination: { label: "Atlanta, Georgia", lat: 33.749, lon: -84.388 },
  },
];

export function TripForm() {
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

  return (
    <form
      className="trip"
      onSubmit={(e) => {
        e.preventDefault();
        if (canPlan) void s.run();
      }}
      aria-label="Trip details"
    >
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
            className="field field-sm num"
            aria-label="Load weight in pounds"
            min={0}
            max={200000}
            step={100}
            value={s.loadLb}
            onChange={(e) => s.setLoad(Number(e.target.value))}
          />
        </div>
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

      {!s.origin && !s.destination && (
        <div className="demos">
          <span>Try a trip</span>
          {DEMO_TRIPS.map((t) => (
            <button
              key={t.label}
              type="button"
              className="demo"
              onClick={() => {
                s.setOrigin(t.origin);
                s.setDestination(t.destination);
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}
    </form>
  );
}
