import { useShallow } from "zustand/react/shallow";
import { useStore, type Stage } from "../store";
import { clock, fromLocalInput, lb } from "../lib/format";

const STAGES: { id: Stage; label: string }[] = [
  { id: "routing", label: "Finding truck routes" },
  { id: "weather", label: "Reading the forecast at each ETA" },
  { id: "analysis", label: "Grading risk and ranking routes" },
  { id: "advisor", label: "Checking later departure times" },
  { id: "heatmap", label: "Painting the corridor forecast" },
];

function split(label: string): [string, string] {
  const i = label.indexOf(",");
  return i < 0 ? [label, ""] : [label.slice(0, i), label.slice(i + 1).trim()];
}

/** A road with moving lane lines and a truck that advances stage by stage. */
export function RoadProgress() {
  const done = useStore((s) => s.stagesDone);
  const current = STAGES.find((s) => !done.includes(s.id)) ?? STAGES[STAGES.length - 1];
  const finished = done.length >= STAGES.length;
  const pct = finished ? 96 : Math.min(96, ((done.length + 0.5) / STAGES.length) * 100);
  return (
    <div className="road-progress">
      <div className="road" role="progressbar" aria-label="Planning progress" aria-valuemin={0} aria-valuemax={STAGES.length} aria-valuenow={done.length} aria-valuetext={current.label}>
        <span className="road-lane" />
        <span className="road-truck" style={{ left: `${pct}%` }}>
          <svg viewBox="0 0 40 18" aria-hidden>
            <rect x="1" y="2" width="24" height="11" rx="1.5" fill="#fbfbf2" stroke="#13242e" strokeWidth="1.2" />
            <path d="M26 13 V5 Q26 3.5 27.5 3.5 H33 L37 8 Q38 9 38 10.5 V13 Z" fill="#d6127e" />
            <circle cx="7" cy="14.5" r="2.4" fill="#13242e" />
            <circle cx="30" cy="14.5" r="2.4" fill="#13242e" />
          </svg>
        </span>
      </div>
      {/* announced as each stage starts (a progressbar's own text is not) */}
      <p className="road-label" aria-live="polite">
        {finished ? "Ready" : `${current.label}…`} <span className="num">{done.length}/{STAGES.length}</span>
      </p>
    </div>
  );
}

/** The planned trip as a freight ticket: compact, so results come first. */
export function TripTicket({ onEdit }: { onEdit: () => void }) {
  // the trip the results were planned for, not the form being edited
  const s = useStore(
    useShallow((st) => ({
      ...(st.plan.trip ?? { origin: st.origin, destination: st.destination, departure: st.departure, loadLb: st.loadLb, hos: st.hos }),
      status: st.status,
      cancel: st.cancel,
    })),
  );
  if (!s.origin || !s.destination) return null;
  const [oCity, oRest] = split(s.origin.label);
  const [dCity, dRest] = split(s.destination.label);
  const dep = fromLocalInput(s.departure);
  return (
    <section className="ticket" aria-label="Trip" tabIndex={-1}>
      <div className="ticket-route">
        <div className="ticket-end">
          <span className="ticket-k">From</span>
          <b title={s.origin.label}>{oCity}</b>
          <small>{oRest}</small>
        </div>
        <svg className="ticket-line" viewBox="0 0 80 20" preserveAspectRatio="none" aria-hidden>
          <path d="M2 10 H78" stroke="#d6127e" strokeWidth="2" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
          <circle cx="2" cy="10" r="2.5" fill="#13242e" vectorEffect="non-scaling-stroke" />
          <rect x="74" y="7" width="5" height="5" fill="#d6127e" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className="ticket-end ticket-end-r">
          <span className="ticket-k">To</span>
          <b title={s.destination.label}>{dCity}</b>
          <small>{dRest}</small>
        </div>
      </div>
      <div className="ticket-meta">
        <span>
          Departs <b>{Number.isNaN(dep.getTime()) ? "—" : clock(dep)}</b>
        </span>
        <span>
          <b className="num">{lb(s.loadLb)}</b>
        </span>
        <span>HOS {s.hos ? "on" : "off"}</span>
        {s.status === "loading" ? (
          <button type="button" className="btn-quiet btn-sm" onClick={s.cancel}>
            Cancel
          </button>
        ) : (
          <button type="button" className="btn-quiet btn-sm" onClick={onEdit}>
            Edit trip
          </button>
        )}
      </div>
      {s.status === "loading" && <RoadProgress />}
    </section>
  );
}
