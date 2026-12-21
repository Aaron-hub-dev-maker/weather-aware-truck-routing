# QA report

Three rounds of testing and two full audits were run before submission. Each round fixed what it
found before moving on. Every bug listed below has a regression test.

## Summary

| Layer | Suite | Result |
|---|---|---|
| Backend: domain logic (risk table, load rules, HOS, sampling, scoring, corridor) | pytest | ✅ |
| Backend: providers (TomTom, OSRM, Open-Meteo, Photon/TomTom search) with mocked HTTP | pytest + respx | ✅ |
| Backend: API, streaming, validation, error mapping | pytest + Django test client | ✅ **118 tests** |
| Frontend: libs, store, components, Vercel relay | Vitest + Testing Library | ✅ **32 tests** |
| End-to-end on the production build, desktop + mobile | Playwright | ✅ **17 scenarios** |
| Live production (Vercel + Render, real APIs) | scripted + manual | ✅ |
| Lint / types / build | ruff, tsc, vite | ✅ CI on every push |

## Round 1: unit and integration

- **Risk rules:** every band edge for wind, rain and snow, including the table's shared endpoints, and
  both load rules at 30,000 lb and 40,000 lb exactly. Unit tests also check that each heatmap
  colour score falls inside the same risk band as its checkpoint pill, and that the score rises
  steadily with wind speed.
- **HOS:** the 8-hour break and 11-hour rest, multi-day cycles, and a checkpoint reached exactly when a
  stop starts. Also wall-clock time ↔ driving time in both directions.
- **Ranking:** each of the four criteria decides alone; No Travel ranks before Severe; floating-point
  noise can't decide; unknown miles never make a route look safer.
- **Providers:** truck speed cap, TomTom truck parameters, generated alternatives, deduplication,
  failover, batching and caching.
- **API:** full document, NDJSON event order, field validation, 422 for no route, mid-stream failures.

## Round 2: end-to-end (Playwright, production build)

The suite runs against `vite preview` with a **recorded real plan stream** as the API, on desktop
(1440×900) and a Pixel 7 profile. It covers:
- the full plan flow with no console errors
- keyboard autocomplete
- 10/25/50-mile intervals, route selection and checkpoint popups
- scrubber, play/pause, every heatmap layer
- share links
- server validation errors and mid-stream failures
- responsive layout (no sideways scroll; map first on phones)
- a frame-budget check while scrubbing

**Performance (headless Chromium on an Intel UHD 620):** scrubbing the heatmap costs **3–4 ms of app
JS per frame** at the median. Frame cadence stayed the same with every app layer hidden, so the map
redraw is not the bottleneck.

## Round 3: live production

- Streamed plans from Render with real TomTom and Open-Meteo data. Trips tested: Chicago→Minneapolis,
  Seattle→Boise, a 33-mile Denver city trip, and New York→Los Angeles (2,860 mi, 88 h with 8 HOS stops).
- Error paths: same origin and destination → 400; Honolulu→Denver → 422 "no drivable route";
  departure 9 days out → 400; malformed JSON → 400.
- HOS on vs off on Denver→Chicago: a 10.5 h shift in the final ETA, as expected.

## Audit 1: every screen, option and state on the live site

| Found | Fix |
|---|---|
| Render's shared IP had used up Open-Meteo's **daily** free quota | Failover to a whitelisted relay on Vercel with its own egress and a 15-min CDN cache; an exhausted source is skipped for 1 h |
| Gzip buffered the NDJSON stream in production, so nothing rendered progressively | Streaming-safe gzip middleware; test asserts no `Content-Encoding` |
| Pressing Enter before suggestions arrived did nothing; late suggestions popped open over another field | Enter now picks the top result as soon as it arrives; the list only opens in the focused field |
| Points of interest cluttered search results | Search limited to places and addresses |
| "Not chosen" sentences were ungrammatical for some criteria | Sentence built per criterion |
| ETAs wrapped onto two lines in the checkpoint table | Grid widths adjusted; no wrapping |
| When trucks shared a spot, another truck's marker covered the selected one | Selected truck drawn on top |
| The map moved below the panel on phones | Restored; covered by an E2E layout test |
| The advisor ignored later departures that only avoided Moderate weather (e.g. waiting 1 h clears snow on the faster route) | Suggestions now include Moderate miles and name the route |
| Headline compared against the runner-up, not the fastest route | Headline explains the choice against the fastest route and its time cost |

## Audit 2: independent code reviews (backend, then frontend) and accessibility

**Backend review:**
- Missing forecast values now count as *unknown*, never as "Low".
- Partial chunk failures keep and cache what succeeded, and `Retry-After` is honoured.
- An adaptive forecast-grid budget keeps each plan within quota; the heatmap is non-fatal.
- TomTom gets truck dimensions, and spurs are removed from generated alternatives.
- Short trips still get 3 distinct routes.
- A departure slightly in the past is planned from the current time.
- The in-memory cache stays within Render's 512 MB.

**Frontend review:**
- Editing a chosen place no longer wipes it.
- Cancelling before the analysis drops the partial plan; a dropped stream is reported as an error.
- A stale stream can't overwrite a newer run.
- No camera bounce on re-plan.
- Route hover is paint-only (no geometry rebuild).
- The scrubber thumb moves smoothly during playback.
- The heatmap isn't painted while hidden.
- Reduced motion is respected.
- Map padding is clamped on short screens.

**Accessibility:**
- Real buttons inside list items, and toggle buttons with `aria-pressed`.
- One Tab stop plus arrow keys in the checkpoint table.
- Small text raised to about 7:1 contrast.
- Time-zone labels on ETAs.

**Lighthouse on the live site (desktop):** Accessibility **100** · Best Practices **100** · SEO **100**.
The Performance score (~50) is dominated by WebGL map drawing, which headless Lighthouse runs on the
CPU (no GPU). LCP is 1.7–2.0 s and CLS 0.04. The basemap was pruned to the ~55 layers that matter at
trucking zoom levels, which cuts parsing and per-frame draw work for real users too.

## Known limits

- HOS model: the driver starts fresh; the 14-hour window and 60/70-hour cycle are not modelled.
- The departure advisor holds drive times constant (traffic at other hours isn't re-queried).
- Free hosting: a GitHub Action pings the API every 10 min to avoid cold starts. Free weather quotas
  are per IP, which the relay mitigates but can't fully guarantee.
