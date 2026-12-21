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

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (canPlan) void s.run();
      }}
      aria-label="Trip details"
    >
      <div className="relative space-y-2">
        <PlaceInput label="Origin" dot="origin" value={s.origin} onChange={s.setOrigin} placeholder="City, address or warehouse" />
        <PlaceInput label="Destination" dot="destination" value={s.destination} onChange={s.setDestination} placeholder="Where is the load going?" />
        <button type="button" className="swap-btn" onClick={s.swap} aria-label="Swap origin and destination" title="Swap">
          ⇅
        </button>
      </div>

      <div className="grid grid-cols-[1fr_auto] gap-2">
        <div>
          <label htmlFor="departure" className="field-label">
            Departure <span className="text-slate-500">({tzName()})</span>
          </label>
          <input
            id="departure"
            type="datetime-local"
            className="field"
            value={s.departure}
            min={now}
            max={max}
            onChange={(e) => s.setDeparture(e.target.value)}
            required
          />
        </div>
        <button type="button" className="btn-ghost self-end" onClick={() => s.setDeparture(toLocalInput(new Date()))}>
          Now
        </button>
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <label htmlFor="load" className="field-label">
            Load weight
          </label>
          <output htmlFor="load" className="text-sm font-semibold tabular-nums text-slate-100">
            {lb(s.loadLb)}
          </output>
        </div>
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
          style={{ "--fill": `${(Math.min(s.loadLb, 50000) / 50000) * 100}%` } as React.CSSProperties}
        />
        <div className="relative h-4 text-[10px] text-slate-500" aria-hidden>
          <span className="tick" style={{ left: "60%" }}>
            30k · wind rule
          </span>
          <span className="tick" style={{ left: "80%" }}>
            40k
          </span>
        </div>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {LOAD_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className={`chip ${s.loadLb === p.value ? "is-on" : ""}`}
              onClick={() => s.setLoad(p.value)}
            >
              {p.label}
            </button>
          ))}
          <input
            type="number"
            className="field !h-7 !w-24 !py-0 text-xs"
            aria-label="Load weight in pounds"
            min={0}
            max={200000}
            step={100}
            value={s.loadLb}
            onChange={(e) => s.setLoad(Number(e.target.value))}
          />
        </div>
      </div>

      <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-white/5 bg-white/[0.03] px-3 py-2">
        <span className="text-sm">
          <span className="font-medium text-slate-200">Hours-of-Service stops</span>
          <span className="block text-xs text-slate-400">30-min break after 8 h, 10-h rest after 11 h driving — shifts every ETA</span>
        </span>
        <input type="checkbox" className="toggle" checked={s.hos} onChange={(e) => s.setHos(e.target.checked)} />
      </label>

      <div className="flex gap-2">
        <button type="submit" className="btn-primary flex-1" disabled={!canPlan}>
          {busy ? "Planning…" : "Find safest route"}
        </button>
        {busy && (
          <button type="button" className="btn-ghost" onClick={s.cancel}>
            Cancel
          </button>
        )}
      </div>

      {!s.origin && !s.destination && (
        <div className="text-xs text-slate-400">
          Try:{" "}
          {DEMO_TRIPS.map((t, i) => (
            <span key={t.label}>
              {i > 0 && " · "}
              <button
                type="button"
                className="link"
                onClick={() => {
                  s.setOrigin(t.origin);
                  s.setDestination(t.destination);
                }}
              >
                {t.label}
              </button>
            </span>
          ))}
        </div>
      )}
    </form>
  );
}
