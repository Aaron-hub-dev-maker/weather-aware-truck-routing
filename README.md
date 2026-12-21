# Weather-Aware Truck Routing

Pick the **safest** truck route, not just the fastest. The app plans three truck routes, reads the
forecast for the hour the truck will actually reach each checkpoint, grades every checkpoint with the
assessment's wind / rain / snow + load-weight rules, and recommends a route by
**fewest Severe miles → fewest High miles → lowest average risk → shortest time**. A smooth, animated
weather heatmap along the corridor (0–48 h) shows *why*.

| | |
|---|---|
| **Live app** | https://weather-aware-truck-routing.vercel.app |
| **API** | https://weather-truck-routing-api-4z5a.onrender.com/api/health |
| **Stack** | Django 5 + DRF · React 19 + TypeScript · MapLibre GL · TomTom Truck Routing · Open-Meteo |

---

## What makes it different

- **Truck-aware routing.** TomTom's truck profile with the *gross* vehicle weight (load + typical
  tractor-trailer tare) and live traffic; keyless OSRM fallback that converts car times to truck times
  (65 mph cap). When a router returns fewer than three genuinely different routes, extra corridors are
  generated through perpendicular via-points and kept only if they share < 80 % of their road with
  every other option.
- **ETAs that respect Hours of Service.** A 30-minute break after 8 h driving and a 10-hour rest after
  11 h shift every downstream ETA — and therefore which forecast hour each checkpoint uses. (Spotter
  builds HOS/ELD tooling; ignoring this would make multi-day ETAs wrong by half a day.)
- **Forecast at the arrival time, interpolated.** Open-Meteo hourly data is linearly interpolated to the
  exact ETA minute, not rounded to the nearest hour.
- **All three intervals at once.** Weather is fetched for the union of the 10 / 25 / 50-mile
  checkpoints, so switching interval in the UI is instant and needs no new request.
- **Departure-window advisor.** The same forecasts are re-scored for departures 0–24 h later; if
  waiting avoids Severe / High weather, the app says *"Leave 6 h later to avoid 42 mi of Severe on
  Route B"* and offers a one-click re-plan.
- **Streaming results.** The API streams NDJSON events — routes appear in ~1 s, checkpoints colour in
  next, then the advisor and heatmap — instead of one long spinner.
- **A heatmap that's both correct and smooth.** The corridor is sampled on a lattice that is regular in
  *Web Mercator* space, so one lattice node = one pixel of an image overlay that lines up exactly with
  the map. Each frame repaints a few hundred pixels and the browser/GPU upscales them with bilinear
  smoothing, so the 0–48 h slider animates at display refresh rate. Colour stops sit on the risk-table
  band edges, so a colour on the heatmap means the same thing as the matching checkpoint pill.
- **See the truck move through the forecast.** Scrubbing time moves a marker for every route to where
  that truck would be at that moment (parked during HOS stops), on top of the forecast for that moment.

## Risk & recommendation rules

| Condition | Low | Moderate | High | Severe | No Travel |
|---|---|---|---|---|---|
| Wind (mph) | < 25 | 25–34 | 35–44 | 45–54 | ≥ 55 |
| Rain (in/hr) | < 0.10 | 0.10–0.25 | 0.25–0.50 | 0.50–1.00 | > 1.00 |
| Snow (in/hr) | < 0.5 | 0.5–1.0 | 1.0–2.0 | 2.0–3.0 | > 3.0 |

Load rules: ≥ 55 mph → No Travel for any load · 45–54 mph with > 30,000 lb → No Travel ·
35–44 mph with > 40,000 lb → Severe.

**Interpretation choices** (all in [`backend/planner/domain/risk.py`](backend/planner/domain/risk.py),
each covered by boundary tests):

- Shared range endpoints (e.g. rain 0.25 sits in both "0.10–0.25" and "0.25–0.50") belong to the
  **more severe** band (lower-inclusive bins). "No Travel" for rain/snow is strictly `>` as written, so
  exactly 1.00 in/hr rain is Severe.
- A checkpoint's level is the worst of wind (after load rules), rain and snow.
- "Wind" is the forecast *sustained* 10 m wind speed; gusts are shown alongside but not scored.
- Rain = Open-Meteo `rain + showers` (liquid); snow = `snowfall`, both in in/hr.
- **Miles**: each checkpoint owns the road half-way to its neighbours, so attributed miles sum exactly to
  the route length.
- **Average risk**: mile-weighted mean of the level (Low 0 … No Travel 4).
- **Ranking**: No Travel miles first (a route through No-Travel weather must never win), then the four
  assessment criteria in order. Miles compare at 0.1 mi and average risk at 0.01 so floating-point
  noise can't decide.

## Architecture

```
frontend/ (Vercel)                              backend/ (Render)
React + MapLibre                                 Django + DRF
 ├─ TripForm ─────── POST /api/plan ──────────▶  PlanView ─▶ pipeline.plan_events()  (generator)
 │                ◀── NDJSON stream ───────────     │
 │  routes → analysis → advisor → heatmap → done    ├─ providers/routing.py   TomTom truck │ OSRM (+ via alternatives)
 ├─ MapView  (route risk segments, checkpoints,     ├─ domain/hos.py          HOS stops → wall-clock ETAs
 │            HOS stops, trucks, canvas heatmap)    ├─ domain/sampling.py     10/25/50-mi checkpoints (union)
 ├─ Results  (recommendation, cards, advisor,       ├─ providers/weather.py   Open-Meteo, batched + cached per cell
 │            checkpoint table)                     ├─ domain/risk.py         table + load rules (pure)
 └─ TimeScrubber (0–48 h, play, layers)             ├─ domain/scoring.py      miles attribution, hazards, ranking
                                                    └─ domain/corridor.py     Mercator-regular heatmap lattice
```

- `domain/` is pure Python (no I/O, no Django) and is where the graded logic lives.
- `providers/` wraps every upstream API with timeouts, retries/back-off, typed errors and caching.
- Upstream failures become typed NDJSON `error` events; routes already streamed stay on screen.

## Run locally

```bash
# API  (Python 3.12+)
cd backend
python -m venv .venv && . .venv/bin/activate      # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env                                # optional: add TOMTOM_API_KEY
python manage.py runserver 8000

# Web  (Node 20+)
cd frontend
npm install
npm run dev                                         # http://localhost:5173
```

Without `TOMTOM_API_KEY` everything still works (OSRM + Photon geocoding).

## Tests

```bash
cd backend && pytest                    # domain, providers (mocked HTTP), API + streaming
cd frontend && npm test                 # Vitest: libs, store, components
cd frontend && npx playwright test      # E2E on the production build, desktop + mobile
```

CI (GitHub Actions) runs lint, type-check, unit and build on every push.

## Assumptions & limits

- Forecasts are reliable for ~7 days, so departures are limited to the next 7 days.
- HOS model: driver starts fresh; the 14-hour window and 60/70-hour cycle are not modelled.
- The departure advisor keeps driving times fixed (traffic at other hours isn't re-queried).
- Free-tier hosting: a scheduled GitHub Action pings the API every 10 min so it doesn't sleep.

Routing © TomTom / OSRM · Weather © Open-Meteo (CC BY 4.0) · Map © CARTO, © OpenStreetMap contributors
