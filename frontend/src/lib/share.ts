import type { Place } from "./types";

/** Trip ⇄ URL query, so any plan can be shared or bookmarked. */
export interface SharedTrip {
  origin: Place;
  destination: Place;
  departure: Date;
  loadLb: number;
  hos: boolean;
}

const enc = (p: Place) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)},${p.label}`;

function dec(v: string | null): Place | null {
  if (!v) return null;
  const [lat, lon, ...rest] = v.split(",");
  const la = Number(lat);
  const lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) return null;
  return { lat: la, lon: lo, label: rest.join(",") || `${la.toFixed(3)}, ${lo.toFixed(3)}` };
}

export function toQuery(t: SharedTrip): string {
  const q = new URLSearchParams();
  q.set("from", enc(t.origin));
  q.set("to", enc(t.destination));
  q.set("depart", t.departure.toISOString());
  q.set("load", String(t.loadLb));
  if (!t.hos) q.set("hos", "0");
  return `?${q.toString()}`;
}

export function fromQuery(search: string): SharedTrip | null {
  const q = new URLSearchParams(search);
  const origin = dec(q.get("from"));
  const destination = dec(q.get("to"));
  if (!origin || !destination) return null;
  const dep = new Date(q.get("depart") ?? "");
  const load = Number(q.get("load"));
  return {
    origin,
    destination,
    departure: Number.isNaN(dep.getTime()) ? new Date() : dep,
    loadLb: Number.isFinite(load) && load >= 0 ? Math.round(load) : 40000,
    hos: q.get("hos") !== "0",
  };
}
