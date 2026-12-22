# QA report

Three rounds of testing and two full audits were run before submission. Each round fixed what it
found before moving on. Every bug listed below has a regression test.

## Summary

| Layer | Suite | Result |
|---|---|---|
| Backend: domain logic (risk table, load rules, HOS, sampling, scoring, corridor) | pytest | ✅ |
| Backend: providers (TomTom, OSRM, Open-Meteo, Photon/TomTom search) with mocked HTTP | pytest + respx | ✅ |
| Backend: API, streaming, validation, error mapping | pytest + Django test client | ✅ **125 tests** |
| Frontend: libs, store, components, Vercel relay | Vitest + Testing Library | ✅ **56 tests** |
| End-to-end on the production build, desktop + mobile | Playwright | ✅ **16 scenarios on desktop and phone (one desktop-only), plus a frame-budget check** |
| Live production (Vercel + Render, real APIs) | scripted + manual | ✅ |
| Lint / types / build / dependency audit | ruff, tsc, vite, `npm audit` (0 vulnerabilities) | ✅ CI on every push (E2E runs locally) |
| Django production checks | `manage.py check --deploy` | ✅ clean |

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

## Final verification run (before submission)

Everything was re-run from scratch, and two last issues were found and fixed:
- **Security hardening:** `check --deploy` flagged missing clickjacking, HTTPS-redirect and HSTS
  settings. The API now sends `X-Frame-Options: DENY`, redirects HTTP to HTTPS (except the health
  probe) and sets HSTS for one year. Verified on the live API.
- **Autocomplete:** typing a city, pressing Enter and moving straight to the next field could leave
  the field unset if the search answered late. Enter is now honoured even after leaving the field, and
  text that never became a place shows a hint. Two regression tests were added.

Live walkthrough (desktop and mobile) on production, zero console errors or warnings:
- typed places, then planned the trip (5.6 s)
- every heatmap layer, the slider and play/pause, every interval, every route card
- a checkpoint click (the map flew there and the slider jumped to that ETA)
- the departure-window bars, trucks and risk ribbon

The streamed plan arrives progressively: routes in ~5 s, analysis ~1.3 s later, heatmap ~1 s after that.

## UI redesign check

The UI was redesigned around the trucking subject itself, to replace a generic dark dashboard:
- a paper road-atlas basemap and Overpass type, which comes from US highway lettering
- a freeway-sign verdict with Interstate and US-route shields
- a magenta highlighter drawn along the chosen route, and trucks that turn with the road
- a forecast timeline with night shading
- a motion system that is switched off under reduced motion

The risk palette was re-validated for the light background with the data-viz palette checker
(colour-blind ΔE ≥ 13, normal vision ≥ 16.8). Every suite was re-run: 35 unit tests and all desktop and
mobile E2E scenarios pass. A live check found zero console errors. The redesign also fixed two things:
- Overpass draws the middle-dot separator with zero width; a unicode-range fallback face fixes it.
- The empty-state radar sweep widened the page on phones; it is now clipped to the map.

## Visual enrichment check

A second design pass made the app feel less plain:
- an illustrated night-highway masthead
- the form folds into a freight-ticket summary once you plan, with a road-and-truck loader and
  placeholder route cards while results stream in
- shaded terrain relief, a mile scale bar and a compass rose
- city tags on the endpoints and drive times on the route chips
- animated wind streaks: the API now also returns wind direction, interpolated as a vector

New tests cover the new logic:
- backend: wind-direction interpolation, and wind direction in the API payload
- frontend: the wind field and the placement of the city tags
- E2E: the ticket's fold and unfold, a check that the wind streaks really draw, and the shared-link
  test now reads the ticket

The E2E recording was re-captured with wind direction so the browser tests exercise the streaks.

A screenshot review on desktop and phone found six issues, all fixed:
- **Long city names** were cut off on the ticket. They now wrap to a second line.
- **City tags** covered roads or slid under the panel. Each tag now goes on the side of its endpoint
  facing away from the roads and never off the fitted view. This has unit tests.
- **Phones landed at the bottom of the results** after tapping *Find safest route*. Folding the form
  shortens the page, and Chrome then scrolls back toward the old position as results arrive. The form
  now scrolls to its own top before folding. A scroll trace confirmed the ticket settles 10 px from the
  top.
- **Wind streaks were too dense on phones.** The number of streaks now follows the screen area.
- **The masthead animation repainted every frame.** It slowed idle frames: the slowest 5 % took 42 ms
  instead of 21 ms. Each moving part is now its own layer that moves only by transform or opacity, which
  the GPU handles without repainting. Slow idle frames are back to 21.5 ms. While dragging the forecast
  slider, the app's own work per frame is 2.5 ms typical and 4.5 ms in the slowest 5 %. The
  frame-budget test passes.
- **Three test browsers at once stalled this laptop's GPU.** Each runs a WebGL map, and the stall
  happened even with both new map layers switched off. The local E2E run now uses two workers.

Every suite was then re-run and passed: 120 backend tests, 40 unit tests and 19 E2E runs. CI is green.

On production:
- Render returns wind direction (Seattle → Boise planned in 8.0 s).
- Vercel serves the new build, with the same asset hashes as the local build.
- A walkthrough on desktop and mobile showed zero console errors.
- The README screenshot was retaken from the live site.

## Playback sync fix

User report: pressing Play sent the truck to the destination almost at once while the timer kept
running, so the truck and the timer looked out of step. The truck, the clock and the heatmap already
counted hours from the same moment (the departure), but two things made them look unsynced:
- **Pacing.** Play ran the whole 48-hour window at 4 forecast hours per second, so a 9-hour trip was
  over in about 2 seconds and the truck then sat at the destination for the remaining 10 seconds.
  Play now drives the selected route's trip from departure to arrival in about 12 seconds, at a pace
  set by the trip's length. It stops when that truck arrives, and pressing it again replays the trip.
- **Rest stops.** Each stop's time had been spread across the stretch of road where it happens, so
  the truck crept along during breaks instead of parking. On Denver → Chicago it moved about 12 miles
  during a 10-hour rest. Positions now follow driving time, so the truck parks at the stop for exactly
  its length.

New tests cover the fix:
- the truck parks for the whole break, at full speed before and after it
- on the recorded plan, every truck is within a mile of each of its checkpoints at that checkpoint's
  ETA (over 100 checks)
- playback stops at arrival and keeps a watchable pace
- the E2E scrubber test checks that Play stops itself when the truck arrives ("Arrived"), and that
  pressing Play again replays the trip from departure

A sampled playback of the 9-hour trip ran for 12 s with the clock and truck agreeing at every sample.
The truck parked at mile 510 during its 30-minute break. The same check on the live site found one more
issue: when Play stopped, the callout sometimes didn't say "Arrived". Play stops at
(arrival seconds ÷ 3600) hours, and turning that back into seconds can land a hair short of the arrival
second; about 1 arrival time in 30 does. Arrival now allows half a second of slack, and a regression
test uses such a value. Every suite was re-run and passed.

### Follow-up: trucks left halfway, and a timeline that didn't move

A second report said trucks were stuck partway along their routes, and that the bar under the day and
hour ruler never moved. Both reproduced on the live site (Denver → Salt Lake City):
- **Trucks left halfway.** Play stopped when the *selected* truck arrived (T+9.5 h), leaving Route B
  frozen at mile 524 and Route C at mile 449. Play now runs until the *last* truck arrives, so every
  truck finishes its trip. Trucks waiting at an HOS stop are tagged "Stop", and trucks that have arrived
  are tagged "Arrived", so a parked truck no longer looks stuck.
- **A timeline that didn't move.** The bar under the ruler is the selected route's risk laid out over
  time. Nothing on it marked "now": only the slider's thumb moved, and a 9.5-hour trip fills just the
  first fifth of the 48-hour bar. A playhead now runs across the ruler and the risk bar with the clock,
  and the stretch still ahead of it is dimmed, so the bar shows how much of the trip has been driven.

Tests added: playback runs until the slowest truck (HOS stops included) arrives, and all trucks are at
their destinations then. Frame-by-frame stepping is covered: background-tab jumps are capped, playback
never runs backwards, it lands exactly on the end, and a 60 fps run lasts about 12 s. The parked flag is
checked before, during and after a break. In the E2E tests, all trucks are tagged "Arrived" at the end,
the playhead moves while Play runs, and a truck at an HOS stop is tagged as parked.

### Follow-up: a timeline that follows the trip

- **Day names on midnight.** The ruler had put day names at the departure time plus 24 h. After a
  2 AM departure, "Thu" marked Thursday 2 AM. Ticks now fall on whole local hours, each local midnight
  is named for its day, and the departure has its own label on the left ("Tue 7 PM"). A label that
  would collide with the departure's is dropped, and a midnight wins over the departure.
- **Zoom to the trip.** A 10-hour trip used a fifth of a 48-hour ruler. The timeline now opens on
  **Trip**: departure to just past the last arrival, with a tick every 1–3 hours depending on the
  span. **48 h** shows the whole forecast window. Switching back from a later hour moves the clock to
  the end of the trip view, so it stays on the ruler.

Tests: the span rules (trip, 48 h, minimum, capped to the forecast), tick spacing, day names on local
midnights in any time zone, departure labels with and without minutes, and label collisions. The E2E
tests check that the trip view is the default with the right slider range, that 48 h reaches the whole
window, and that returning to the trip view keeps the clock and playhead at its end. Screenshots on
desktop and phone showed no overlapping labels. The long playback E2E test is marked slow, because on
an 8 GB laptop it can exceed 60 s while the first wave of browsers starts.

## Full walkthrough round (three QA agents)

**Weather error first.** A user saw "Weather service unavailable (HTTP 502)". It reproduced on a coast-to-coast trip (Seattle → Miami): ~730 forecast locations over 9 days went past Open-Meteo's 600-a-minute free quota on Render's shared IP. The client retried the throttled source before failing over, and the relay gave up after 15 s on big requests, answering 502. Now:
- any quota limit fails over to the other source at once;
- requests carry 50 locations;
- coarser snapping keeps long trips inside the budget;
- the relay waits 25 s.

The same trip now plans live in about 19 s, using 285 forecast points.

**Then three agents went through the production build like human testers:** every control, desktop and phone, with screenshots. They covered three areas:
- the trip form and planning flow
- the results panel
- the map and timeline

They reported 49 findings; every confirmed one was fixed. The main ones:

| Area | Problem found | Fix |
|---|---|---|
| Timeline | The night bands were drawn over the slider and swallowed clicks and drags in night hours: the real cause of "the bar isn't moving" | Bands shade the ruler only, and never take a click |
| Timeline | Ruler labels collided on narrow docks; phones showed no hours | Labels are placed in real pixels, by priority |
| Timeline | The thumb snapped away from the playhead after a pause | The value stays continuous; arrow keys step by ¼ h |
| Map | On laptops, tablets and phones the dock covered the zoom buttons, scale and attribution | Those controls move up above the dock |
| Map | Popups near the panel opened under it; nothing could be inspected on touch | Popups open away from the panel; tapping a checkpoint or a stop shows its details |
| Map | Truck callouts covered the destination name and each other | Callouts go below near the destination, stay inside the map, and name the place on arrival; crowded tags are thinned |
| Map | Play's frame rate halved with the heatmap on | The field repaints every 0.04 h while playing and uploads only when repainted |
| Results | Table headers and columns didn't line up; pills and times were clipped on phones | One grid for the whole table (subgrid); units moved to the headers |
| Results | Arrivals had no weekday ("Arrive 1:30 AM" for a next-day arrival) | Weekday on every arrival, stop and hazard time |
| Results | A plan with no safe route still said "Recommended" | It says "Least risky · no route is safe" |
| Results | The Departure window had 24 tab stops, tiny targets, and "now" for the planned departure | One tab stop with arrow keys, full-height targets, "as planned", and Moderate miles in each tooltip |
| Form | After Edit trip, "Back to results" kept the edits, so the ticket and map no longer matched the results | Each plan keeps the trip it was made for; Back restores it |
| Form | A load such as 42,150 lb silently blocked submit | Any whole number of pounds is accepted |
| Form | No way to cancel a plan while it streamed | A Cancel button on the ticket |
| Form | After a failure, cards still said "Sampling weather…" and there was no retry | Loading hints stop, and a "Try again" button appears |
| Geocoding | A search with no matches showed "Search unavailable" (a 502) | An empty answer from TomTom stays empty when the fallback is unreachable; error text no longer leaks internals |

**Final live pass.** A fourth agent re-checked the 14 fixed behaviours on the live site and ran six real plans; Seattle → Miami completed with no error. 12 of the 14 passed. Fixed after that pass:
- **Map controls:** they still sat under the dock. MapLibre's stylesheet loads after the app's with equal specificity, so the override lost. It now has higher specificity, and an E2E test clicks Zoom in at 1024 px and on a phone.
- **Arrival callout:** it slid under the desktop panel. The edge check now counts the panel.
- **Route chips:** a chip could sit on a 10-hour stop marker. Chips are placed by distance and nudged clear of stops.
- **Trips longer than 48 h:** they ended silently at T+48. The dock now says when a route arrives after the forecast window.
- **Stop popup:** it stayed open after the selection or the plan changed.
- **Headline:** it said "All routes look clear" when the cards showed Moderate miles. It now says "drivable … Expect some Moderate weather."

A 30-minute break scheduled a minute before arrival is correct (8 hours of driving is reached). It is left as is.

**A regression caught while fixing.** The new truck-label code read layout every frame, and toggled a class on the whole map at arrival. An A/B run against the previous build showed 50–60 ms long tasks. Both were removed, and the probe then showed no long tasks.

**Not changed, by design.**
- Departure times are entered in the browser's time zone, like every other time in the app.
- In the 48 h view, Play still drives the trip; the rest of the forecast is scrubbed by hand.

Tests added:
- backend: quota failover, relay timeout retries, long-trip location budget, geocode no-match and error text;
- unit: ruler labels never overlap at any width, error phrasing, day-aware time spans;
- E2E: the slider takes clicks everywhere, and Back to results discards unplanned edits.

## Rain and snow layers

User report: clicking Rain or Snow seemed to do nothing. On the live Denver → Salt Lake City plan:
- Rain peaked at 0.002 in/hr in 48 hours, so there really was nothing to draw.
- Snow reached 0.88 in/hr on 69 of 174 corridor points, but light snow was drawn at about 15–20% opacity, and only at some hours.

Fixed:
- Any measurable rain (from 0.005 in/hr) or snow (from 0.02 in/hr) now draws as a clearly visible wash.
- The colour ramps still step up at the risk bands, and never fade as amounts grow (unit-tested).
- When a layer is empty at the scrubbed hour, the dock says so, names the heaviest hour, and a "Show it" button jumps there.
- When a layer is empty for the whole window, the dock says none is forecast.

Follow-up: on Denver, NC → Salt Lake City the Rain layer still looked empty with no note. At T+0 only 2 of 192 corridor points had any rain (two specks over Lake Michigan by Route C), and that was enough to hide the note. Now:
- Under 4% of the corridor counts as "Only scattered rain at this hour (2 small patches…)".
- "Show it" jumps to the hour with the most rain *coverage*: T+15 h on that trip, with rain on 38 points.

An E2E test on the recorded plan covers the "none in 48 h", "scattered" and "none at this hour" notes and the jump. The recording has no rain, and snow at every hour except T+2.

## Loom rehearsal

Two agents rehearsed the demo script before recording.
- **Live walkthrough:** one ran it on the live site. Everything worked, with zero console errors. It found three things that would look wrong on camera, and the app changes are fixed here:
  - **Play after a checkpoint click:** the map stayed zoomed in on the clicked checkpoint, so the trucks drove off-screen. Play now frames the routes when the selected truck is out of view.
  - **Route chips:** they could cover each other where routes share their first stretch. They are now kept apart.
  - **Labels near the destination:** "Arrived" tags covered the destination label; trucks there now leave it clear.
  - **Heatmap edge:** the field ended in a hard straight line. Its outer ring now fades.
- **Fact-check:** the other checked every spoken claim against the code. It corrected the test counts in this report.

## Known limits

- HOS model: the driver starts fresh; the 14-hour window and 60/70-hour cycle are not modelled.
- The departure advisor holds drive times constant (traffic at other hours isn't re-queried).
- Free hosting: an UptimeRobot monitor checks `/api/health` every 5 min so the API never sleeps
  (GitHub's scheduled jobs proved irregular on a new repo, so the Action is only a backup). Free weather quotas
  are per IP, which the relay mitigates but can't fully guarantee.
