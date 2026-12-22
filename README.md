# Weather-Aware Truck Routing

Pick the **safest** truck route, not just the fastest. The app plans three truck routes, reads the
forecast for the hour the truck will actually reach each checkpoint, grades every checkpoint with the
assessment's wind / rain / snow + load-weight rules, and recommends a route by
**fewest Severe miles → fewest High miles → lowest average risk → shortest time**. A smooth, animated
weather heatmap along the corridor (0–48 h) shows *why*.

| | |
|---|---|
| **Live app** | https://weather-aware-truck-routing-orpin.vercel.app |
| **API** | https://weather-truck-routing-api-4z5a.onrender.com/api/health |
| **Stack** | Django 5 + DRF · React 19 + TypeScript · MapLibre GL · TomTom Truck Routing · Open-Meteo |
| **QA** | 125 backend + 56 frontend tests, 16 Playwright E2E scenarios on desktop and phone, 3 test rounds, 2 audits — see [docs/QA-REPORT.md](docs/QA-REPORT.md) |

![Seattle → Boise at T+5 h: three truck corridors coloured by forecast risk at each checkpoint's ETA, every truck's position at that hour, wind streaks drifting over shaded terrain, and the risk-over-time ribbon on the scrubber](docs/screenshot.png)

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
  waiting avoids risky weather, the app says e.g. *"Leaving 1 h later avoids 25 mi of Moderate (on
  Route A)"* — often the faster route once a pass clears — and any hour on the chart re-plans in one
  click.
- **Risk-over-time ribbon.** The scrubber shows the selected route's risk on the *time* axis (HOS
  stops hatched, arrival marked), so scrubbing shows exactly which weather the truck is driving in.
- **Streaming results.** The API streams NDJSON events — routes appear in ~1 s, checkpoints colour in
  next, then the advisor and heatmap — instead of one long spinner.
- **A heatmap that's both correct and smooth.** The corridor is sampled on a lattice that is regular in
  *Web Mercator* space, so one lattice node = one pixel of an image overlay that lines up exactly with
  the map. Each frame repaints a few hundred pixels and the browser/GPU upscales them with bilinear
  smoothing, so the 0–48 h slider animates at display refresh rate. Colour stops sit on the risk-table
  band edges, so a colour on the heatmap means the same thing as the matching checkpoint pill.
  Any measurable rain or snow shows as a clear blue or violet wash, even below the Moderate band. When
  a layer has nothing, or only scattered specks, at the scrubbed hour, the timeline says so and offers
  to jump to the hour with the most of it, or says none is forecast in the 48-hour window.
- **See the truck move through the forecast.** Scrubbing time moves a marker for every route to where
  that truck would be at that moment, on top of the forecast for that moment. Positions follow
  *driving* time, so a truck parks exactly where and for as long as its HOS stop lasts. **Play** drives
  every truck from departure until the last one arrives, in about 12 s. The clock, the slider, a playhead
  on the hour ruler and risk ribbon, and the forecast all move in step, and Play stops on its own. Trucks
  at an HOS stop are tagged "Stop", and trucks that have arrived are tagged "Arrived". The timeline
  opens zoomed to the trip (departure to the last arrival). **48 h** shows the whole forecast window.
  The ruler starts at the departure and names each local midnight for its day.
- **Wind you can see.** The API also returns wind *direction*, and the map animates streaks through the
  corridor's wind field at the scrubbed hour: they drift with the wind and darken (red at 45+ mph) as it
  strengthens. Particles live in lattice coordinates and one linear transform per frame maps them to
  pixels, so about a thousand streaks cost well under a millisecond and never redraw the WebGL map.
- **Terrain where it matters.** Shaded relief (AWS Terrain Tiles) sits under the roads, because mountain
  passes are where winter weather bites. City tags sit on the side of each endpoint facing away from
  the roads, and route chips carry the drive time.
- **A road atlas, not a dashboard.** An illustrated night-highway masthead, a freight-ticket trip summary
  that folds the form away once you plan, and a road-and-truck loader. Every decorative animation moves
  a whole layer by transform or opacity, so the compositor runs it without main-thread repaints, and all
  motion stops under `prefers-reduced-motion`.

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
- `providers/` wraps every upstream API with timeouts, retries/back-off (honouring `Retry-After`),
  typed errors and caching. Missing forecast values are treated as *unknown*, never as "Low".
- **Weather failover.** Open-Meteo's free quota is per IP and free hosts share IPs, so the API falls
  back to a narrow relay running as a Vercel Function ([`frontend/api/forecast.ts`](frontend/api/forecast.ts):
  whitelisted parameters, ≤ 100 locations, 15-min CDN cache). A source that reports its daily limit is
  skipped for an hour.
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

CI (GitHub Actions) runs lint, format check, type-check, unit tests and the production build on every
push. The full QA log — three test rounds, two audits, what each found and how it was fixed — is in
[docs/QA-REPORT.md](docs/QA-REPORT.md).

## Assumptions & limits

- Forecasts are reliable for ~7 days, so departures are limited to the next 7 days.
- HOS model: driver starts fresh; the 14-hour window and 60/70-hour cycle are not modelled.
- The departure advisor keeps driving times fixed (traffic at other hours isn't re-queried).
- Free-tier hosting: an UptimeRobot monitor checks `/api/health` every 5 min so the API never sleeps
  (a scheduled GitHub Action is a backup pinger).

Routing © TomTom / OSRM · Weather © Open-Meteo (CC BY 4.0) · Map © CARTO, © OpenStreetMap contributors
