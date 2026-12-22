import { create } from "zustand";
import { ApiError, planTrip } from "./lib/api";
import { fromLocalInput, toLocalInput } from "./lib/format";
import { toQuery } from "./lib/share";
import type { Zoom } from "./lib/timeline";
import type {
  Advisor,
  CheckpointDTO,
  HeatLayer,
  Heatmap,
  Interval,
  IntervalAnalysis,
  Place,
  RouteDTO,
} from "./lib/types";

export type Status = "idle" | "loading" | "ready" | "error";
export type Stage = "routing" | "weather" | "analysis" | "advisor" | "heatmap";

/** The trip a plan was made for: the ticket shows it, and "Back to results"
 * puts it back in the form, whatever was edited since. */
export interface TripSnapshot {
  origin: Place;
  destination: Place;
  departure: string; // datetime-local value
  loadLb: number;
  hos: boolean;
}

export interface PlanState {
  routes: RouteDTO[];
  provider: string | null;
  fallbackReason: string | null;
  checkpoints: Record<string, CheckpointDTO[]> | null;
  intervals: Record<string, IntervalAnalysis> | null;
  advisor: Advisor | null;
  heatmap: Heatmap | null;
  heatmapNote: string | null;
  timings: Record<string, number> | null;
  loadLb: number; // the load the current plan was computed for
  trip: TripSnapshot | null;
}

const emptyPlan: PlanState = {
  routes: [],
  provider: null,
  fallbackReason: null,
  checkpoints: null,
  intervals: null,
  advisor: null,
  heatmap: null,
  heatmapNote: null,
  timings: null,
  loadLb: 0,
  trip: null,
};

const NO_FIELD = "The 48-hour forecast didn't arrive because planning stopped early.";

function nextHour(): Date {
  const d = new Date();
  d.setMinutes(0, 0, 0);
  d.setHours(d.getHours() + 1);
  return d;
}

interface Store {
  // form
  origin: Place | null;
  destination: Place | null;
  departure: string; // datetime-local value
  loadLb: number;
  hos: boolean;
  setOrigin: (p: Place | null) => void;
  setDestination: (p: Place | null) => void;
  swap: () => void;
  setDeparture: (v: string) => void;
  setLoad: (v: number) => void;
  setHos: (v: boolean) => void;

  // plan
  status: Status;
  stage: Stage | null;
  stagesDone: Stage[];
  error: string | null;
  plan: PlanState;
  run: () => Promise<void>;
  cancel: () => void;
  restoreTrip: () => void;

  // view
  selectedId: string | null;
  interval: Interval;
  hour: number;
  zoom: Zoom; // the timeline shows the trip, or the whole forecast window
  layer: HeatLayer;
  showHeatmap: boolean;
  playing: boolean;
  hoverCp: number | null; // index into the selected route's checkpoint list
  hoverRouteId: string | null;
  focus: { lon: number; lat: number; nonce: number } | null; // map fly-to request
  select: (id: string) => void;
  setHoverRoute: (id: string | null) => void;
  focusOn: (lon: number, lat: number) => void;
  setInterval: (iv: Interval) => void;
  setHour: (h: number) => void;
  setZoom: (z: Zoom) => void;
  setLayer: (l: HeatLayer) => void;
  setShowHeatmap: (v: boolean) => void;
  setPlaying: (v: boolean) => void;
  setHoverCp: (i: number | null) => void;
}

let controller: AbortController | null = null;

export const useStore = create<Store>((set, get) => ({
  origin: null,
  destination: null,
  departure: toLocalInput(nextHour()),
  loadLb: 42000,
  hos: true,
  setOrigin: (origin) => set({ origin }),
  setDestination: (destination) => set({ destination }),
  swap: () => set((s) => ({ origin: s.destination, destination: s.origin })),
  setDeparture: (departure) => set({ departure }),
  setLoad: (loadLb) => set({ loadLb: Math.max(0, Math.min(200000, Math.round(loadLb))) }),
  setHos: (hos) => set({ hos }),

  status: "idle",
  stage: null,
  stagesDone: [],
  error: null,
  plan: emptyPlan,

  cancel: () => {
    controller?.abort();
    controller = null;
    // A plan without its risk analysis is not a result: drop the partial routes.
    if (!get().plan.intervals) {
      set({ status: "idle", stage: null, plan: emptyPlan, selectedId: null });
      window.history.replaceState(null, "", window.location.pathname);
    } else {
      set({ status: "ready", stage: null });
    }
  },

  restoreTrip: () => {
    const t = get().plan.trip;
    if (t) set({ origin: t.origin, destination: t.destination, departure: t.departure, loadLb: t.loadLb, hos: t.hos });
  },

  run: async () => {
    const { origin, destination, departure, loadLb, hos } = get();
    if (!origin || !destination) {
      set({ status: "error", error: "Choose an origin and a destination." });
      return;
    }
    const dep = fromLocalInput(departure);
    if (Number.isNaN(dep.getTime())) {
      set({ status: "error", error: "Enter a valid departure date and time." });
      return;
    }
    controller?.abort();
    const ctrl = new AbortController();
    controller = ctrl;
    set({
      status: "loading",
      stage: "routing",
      stagesDone: [],
      error: null,
      plan: { ...emptyPlan, loadLb, trip: { origin, destination, departure, loadLb, hos } },
      selectedId: null,
      hour: 0,
      playing: false,
      hoverCp: null,
    });
    const query = toQuery({ origin, destination, departure: dep, loadLb, hos });
    window.history.replaceState(null, "", query);

    // a failed plan stops every "loading" hint, keeping whatever did arrive
    const fail = (error: string) =>
      set((st) => ({
        status: "error",
        stage: null,
        error,
        plan: st.plan.routes.length && !st.plan.heatmap && !st.plan.heatmapNote ? { ...st.plan, heatmapNote: NO_FIELD } : st.plan,
      }));
    const done = (s: Stage) => set((st) => ({ stagesDone: st.stagesDone.includes(s) ? st.stagesDone : [...st.stagesDone, s] }));
    try {
      for await (const ev of planTrip(
        { origin, destination, departure: dep.toISOString(), load_weight_lb: loadLb, hos },
        ctrl.signal,
      )) {
        if (ctrl.signal.aborted) return;
        switch (ev.type) {
          case "progress":
            if (ev.stage === "weather") set({ stage: "weather" });
            break;
          case "routes":
            done("routing");
            set((s) => ({
              plan: { ...s.plan, routes: ev.routes, provider: ev.routing.provider, fallbackReason: ev.routing.fallback_reason },
              selectedId: ev.routes[0]?.id ?? null,
            }));
            break;
          case "analysis": {
            done("weather");
            done("analysis");
            const iv = get().interval;
            set((s) => ({
              stage: "advisor",
              plan: { ...s.plan, checkpoints: ev.checkpoints, intervals: ev.intervals },
              selectedId: ev.intervals[String(iv)]?.recommendation.recommended_id ?? s.selectedId,
            }));
            break;
          }
          case "advisor":
            done("advisor");
            set((s) => ({ stage: "heatmap", plan: { ...s.plan, advisor: ev } }));
            break;
          case "heatmap":
            done("heatmap");
            if ("unavailable" in ev) {
              // supporting context only — the plan itself is complete
              set((s) => ({ plan: { ...s.plan, heatmap: null, heatmapNote: "Weather heatmap is unavailable right now (forecast service busy)." } }));
            } else {
              set((s) => ({ plan: { ...s.plan, heatmap: ev, heatmapNote: null } }));
            }
            break;
          case "done":
            set((s) => ({ status: "ready", stage: null, plan: { ...s.plan, timings: ev.timings_ms } }));
            break;
        }
      }
      if (!ctrl.signal.aborted && get().status === "loading") {
        // the stream ended without "done": the connection dropped mid-plan
        fail("The connection to the routing server was interrupted. Please try again.");
      }
    } catch (e) {
      if ((e as Error).name === "AbortError" || ctrl.signal.aborted) return;
      fail(e instanceof ApiError ? e.message : "Something went wrong while planning this trip.");
    } finally {
      if (controller === ctrl) controller = null;
    }
  },

  selectedId: null,
  interval: 25,
  hour: 0,
  layer: "risk",
  showHeatmap: true,
  playing: false,
  hoverCp: null,
  hoverRouteId: null,
  focus: null,
  select: (selectedId) => set({ selectedId, hoverCp: null }),
  setHoverRoute: (hoverRouteId) => set({ hoverRouteId }),
  focusOn: (lon, lat) => set((s) => ({ focus: { lon, lat, nonce: (s.focus?.nonce ?? 0) + 1 } })),
  setInterval: (interval) =>
    set((s) => ({
      interval,
      hoverCp: null,
      // follow the recommendation if the user was looking at it
      selectedId:
        s.plan.intervals && s.selectedId === s.plan.intervals[String(s.interval)]?.recommendation.recommended_id
          ? s.plan.intervals[String(interval)].recommendation.recommended_id
          : s.selectedId,
    })),
  setHour: (hour) => set({ hour }),
  zoom: "trip",
  setZoom: (zoom) => set({ zoom }),
  setLayer: (layer) => set({ layer, showHeatmap: true }),
  setShowHeatmap: (showHeatmap) => set({ showHeatmap }),
  setPlaying: (playing) => set({ playing }),
  setHoverCp: (hoverCp) => set({ hoverCp }),
}));

/** Checkpoints of the selected route for the active interval. */
export function selectedCheckpoints(s: Pick<Store, "plan" | "selectedId" | "interval">): CheckpointDTO[] {
  const id = s.selectedId;
  if (!id || !s.plan.checkpoints || !s.plan.intervals) return [];
  const all = s.plan.checkpoints[id] ?? [];
  const idx = s.plan.intervals[String(s.interval)]?.routes[id]?.indices ?? [];
  return idx.map((i) => all[i]);
}

export function checkpointsFor(s: Pick<Store, "plan" | "interval">, id: string): CheckpointDTO[] {
  if (!s.plan.checkpoints || !s.plan.intervals) return [];
  const all = s.plan.checkpoints[id] ?? [];
  return (s.plan.intervals[String(s.interval)]?.routes[id]?.indices ?? []).map((i) => all[i]);
}
