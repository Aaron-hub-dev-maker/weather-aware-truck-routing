import type { RouteDTO } from "./types";

/**
 * Play runs the trip: every truck drives from departure until the last one
 * arrives, in about this many seconds on screen whatever the trips' length,
 * with the clock, the slider, the timeline's playhead and the forecast moving
 * in step with them.
 */
export const PLAY_SECONDS = 12;

/** Hours after departure at which ``route`` arrives. */
export function arrivalHour(route: RouteDTO): number {
  const t = route.vertex_times;
  return t.length ? t[t.length - 1] / 3600 : 0;
}

/** Hours after departure at which Play stops: when the last truck arrives,
 * so no truck is left parked halfway, kept inside the forecast window. */
export function playEnd(routes: RouteDTO[], maxHour: number): number {
  if (!routes.length) return maxHour;
  return Math.min(maxHour, Math.max(...routes.map(arrivalHour)));
}

/** Forecast hours per real second for a run that ends at ``endHour``:
 * slow enough to follow a short trip, never slower than half an hour a second
 * nor faster than four hours a second. */
export function playSpeed(endHour: number): number {
  return Math.min(4, Math.max(0.5, endHour / PLAY_SECONDS));
}

/** Longest real-time step one frame may advance: slow frames still keep the
 * trip near its 12 s, while a tab back from the background doesn't jump. */
export const MAX_FRAME_S = 0.25;

/** One frame of playback: the next hour, and whether Play should stop there.
 * ``dt`` is real seconds since the last frame. */
export function playStep(hour: number, dt: number, end: number): { hour: number; done: boolean } {
  if (hour >= end) return { hour, done: true };
  const next = Math.min(end, hour + Math.min(MAX_FRAME_S, Math.max(0, dt)) * playSpeed(end));
  return { hour: next, done: next >= end };
}
