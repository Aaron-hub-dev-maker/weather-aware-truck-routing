import type { RouteDTO } from "./types";

/**
 * Play runs one trip: the selected truck drives from departure to arrival in
 * about this many seconds on screen, whatever the trip's length, with the
 * clock, the slider and the forecast moving in step with it.
 */
export const PLAY_SECONDS = 12;

/** Hours after departure at which Play stops: the route's arrival, kept
 * inside the forecast window. */
export function playEnd(route: RouteDTO | undefined, maxHour: number): number {
  const t = route?.vertex_times;
  return t && t.length ? Math.min(maxHour, t[t.length - 1] / 3600) : maxHour;
}

/** Forecast hours per real second for a trip that ends at ``endHour``:
 * slow enough to follow a short trip, never slower than half an hour a second
 * nor faster than four hours a second. */
export function playSpeed(endHour: number): number {
  return Math.min(4, Math.max(0.5, endHour / PLAY_SECONDS));
}
