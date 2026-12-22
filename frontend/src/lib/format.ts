export function duration(seconds: number): string {
  const mins = Math.round(Math.abs(seconds) / 60);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h === 0) return `${m} min`;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    return `${d}d ${h % 24}h ${m.toString().padStart(2, "0")}m`;
  }
  return `${h}h ${m.toString().padStart(2, "0")}m`;
}

export function miles(mi: number, digits = 0): string {
  return `${mi.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits })} mi`;
}

const timeFmt = new Intl.DateTimeFormat("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
const shortFmt = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const tzFmt = new Intl.DateTimeFormat("en-US", { timeZoneName: "short" });

export function clock(iso: string | Date): string {
  return timeFmt.format(typeof iso === "string" ? new Date(iso) : iso);
}

export function shortClock(iso: string | Date): string {
  return shortFmt.format(typeof iso === "string" ? new Date(iso) : iso);
}

/** "Tue 6:08 AM–6:55 AM", or with both weekdays when the span crosses midnight. */
export function clockSpan(a: string | Date, b: string | Date): string {
  const da = typeof a === "string" ? new Date(a) : a;
  const db = typeof b === "string" ? new Date(b) : b;
  return `${clock(da)}–${da.toDateString() === db.toDateString() ? shortClock(db) : clock(db)}`;
}

export function tzName(): string {
  return tzFmt.formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? "";
}

/** ``<input type="datetime-local">`` value (local time) ↔ ISO UTC string. */
export function toLocalInput(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fromLocalInput(v: string): Date {
  return new Date(v); // parsed as local time per the HTML spec
}

export function lb(v: number): string {
  return `${v.toLocaleString("en-US")} lb`;
}

/** WMO weather code → short description (Open-Meteo). */
export function weatherText(code: number | null | undefined): string {
  if (code == null) return "—";
  if (code === 0) return "Clear";
  if (code <= 2) return "Partly cloudy";
  if (code === 3) return "Overcast";
  if (code <= 48) return "Fog";
  if (code <= 55) return "Drizzle";
  if (code <= 57) return "Freezing drizzle";
  if (code <= 65) return "Rain";
  if (code <= 67) return "Freezing rain";
  if (code <= 75) return "Snow";
  if (code === 77) return "Snow grains";
  if (code <= 82) return "Rain showers";
  if (code <= 86) return "Snow showers";
  return "Thunderstorm";
}
