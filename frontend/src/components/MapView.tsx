import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MLMap, MapLayerMouseEvent, LayerSpecification } from "maplibre-gl";
import type { Feature, FeatureCollection } from "geojson";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";

// maplibre v6 ships its worker as a separate ES module; point it at the
// bundled copy so it loads the same way in dev and in the production build.
maplibregl.setWorkerUrl(workerUrl);
import "maplibre-gl/dist/maplibre-gl.css";
import { checkpointsFor, selectedCheckpoints, useStore } from "../store";
import { bounds, positionAt, riskSegments } from "../lib/geometry";
import { paintHeatmap } from "../lib/heatmap";
import { ATLAS, BASEMAP_URL, pruneStyle } from "../lib/basemap";
import { LEVEL_COLOR, LEVEL_LABEL } from "../lib/palette";
import { clock, weatherText } from "../lib/format";
import type { CheckpointDTO, Heatmap, RouteDTO } from "../lib/types";

const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };

const levelColorExpr: maplibregl.ExpressionSpecification = [
  "match",
  ["get", "level"],
  "low",
  LEVEL_COLOR.low,
  "moderate",
  LEVEL_COLOR.moderate,
  "high",
  LEVEL_COLOR.high,
  "severe",
  LEVEL_COLOR.severe,
  "no_travel",
  LEVEL_COLOR.no_travel,
  "#94a3b8",
];

/** Map padding that keeps routes clear of the floating panel and scrubber. */
function fitPadding(map?: MLMap): maplibregl.PaddingOptions {
  const pad =
    window.innerWidth > 900
      ? { top: 72, bottom: 200, left: 470, right: 72 }
      : { top: 36, bottom: 170, left: 28, right: 28 };
  // never pad away more than ~70% of the canvas (short/landscape screens)
  const c = map?.getContainer();
  if (c) {
    const vScale = Math.min(1, (c.clientHeight * 0.7) / (pad.top + pad.bottom));
    const hScale = Math.min(1, (c.clientWidth * 0.7) / (pad.left + pad.right));
    pad.top = Math.round(pad.top * vScale);
    pad.bottom = Math.round(pad.bottom * vScale);
    pad.left = Math.round(pad.left * hScale);
    pad.right = Math.round(pad.right * hScale);
  }
  return pad;
}

const HEAT_OPACITY = 0.85;

/** Top-down tractor-trailer, nose up (north); rotated to the road heading. */
const TRUCK_SVG = `<svg viewBox="0 0 20 40" width="16" height="32" aria-hidden="true"><rect x="2.5" y="12" width="15" height="26" rx="2" fill="#fbfbf2" stroke="#13242e" stroke-width="1.6"/><rect x="4" y="2" width="12" height="9" rx="3" fill="var(--cab,#13242e)" stroke="#13242e" stroke-width="1.2"/><path d="M5.5 5h9" stroke="#bfe3ee" stroke-width="1.6" stroke-linecap="round"/></svg>`;

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export function checkpointHtml(cp: CheckpointDTO, routeId: string): string {
  const lvl = cp.level;
  const c = cp.conditions;
  const head = `<div class="pop-head"><span class="pill" style="--c:${lvl ? LEVEL_COLOR[lvl] : "#8a8f87"}">${lvl ? LEVEL_LABEL[lvl] : "No forecast"}</span><span>Route ${esc(routeId)} · mile ${Math.round(cp.mile)}</span></div>`;
  const eta = `<div class="pop-eta">ETA ${esc(clock(cp.eta))}</div>`;
  if (!c) return head + eta;
  const rows = [
    ["Wind", `${c.wind_mph.toFixed(0)} mph${c.gust_mph ? ` <span class="dim">(gusts ${c.gust_mph.toFixed(0)})</span>` : ""}`],
    ["Rain", `${c.rain_in_hr.toFixed(2)} in/hr`],
    ["Snow", `${c.snow_in_hr.toFixed(2)} in/hr`],
    ["Sky", `${esc(weatherText(c.weather_code))}${c.temp_f != null ? ` · ${c.temp_f.toFixed(0)}°F` : ""}`],
  ]
    .map(([k, v]) => `<div class="pop-row"><span>${k}</span><span>${v}</span></div>`)
    .join("");
  const note = `<div class="pop-note">Risk uses sustained wind; gusts shown for context.</div>`;
  const why =
    lvl && lvl !== "low"
      ? `<div class="pop-why">${cp.drivers
          .filter((d) => d.level === lvl)
          .map((d) => esc(d.detail))
          .join("<br/>")}</div>`
      : "";
  return head + eta + rows + why + note;
}

export function MapView() {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const trucks = useRef<Map<string, maplibregl.Marker>>(new Map());
  const stopMarkers = useRef<maplibregl.Marker[]>([]);
  const chips = useRef<maplibregl.Marker[]>([]);
  const lastPair = useRef("");
  const popup = useRef<maplibregl.Popup | null>(null);
  const heatCanvas = useRef<HTMLCanvasElement | null>(null);
  const heatSmall = useRef<HTMLCanvasElement | null>(null);
  const heatBuffer = useRef<ImageData | null>(null);
  const heatOf = useRef<Heatmap | null>(null);
  const shownLayer = useRef(useStore.getState().layer);
  const [heatTick, bumpHeat] = useState(0);
  const [ready, setReady] = useState(false);

  const routes = useStore((s) => s.plan.routes);
  const intervals = useStore((s) => s.plan.intervals);
  const heatmap = useStore((s) => s.plan.heatmap);
  const selectedId = useStore((s) => s.selectedId);
  const interval = useStore((s) => s.interval);
  const hour = useStore((s) => s.hour);
  const layer = useStore((s) => s.layer);
  const showHeatmap = useStore((s) => s.showHeatmap);
  const hoverCp = useStore((s) => s.hoverCp);
  const hoverRouteId = useStore((s) => s.hoverRouteId);
  const focus = useStore((s) => s.focus);
  const playing = useStore((s) => s.playing);
  const origin = useStore((s) => s.origin);
  const destination = useStore((s) => s.destination);

  // ---- init -------------------------------------------------------------
  useEffect(() => {
    if (!container.current) return;
    const map = new maplibregl.Map({
      container: container.current,
      style: BASEMAP_URL,
      transformStyle: (_prev, next) => pruneStyle(next),
      // continental US, nudged east so it isn't hidden behind the panel
      center: window.innerWidth > 900 ? [-92.5, 38.8] : [-98.5, 39.3],
      zoom: window.innerWidth > 900 ? 3.6 : 2.6,
      attributionControl: { compact: true },
      dragRotate: false,
      pitchWithRotate: false,
      fadeDuration: 0,
    });
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
    mapRef.current = map;
    // Exposed for end-to-end tests and debugging (read-only use).
    (window as unknown as { __map?: MLMap }).__map = map;
    map.on("error", (e) => console.warn("map error:", e.error?.message ?? e));
    popup.current = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 12, maxWidth: "260px", className: "cp-popup" });

    map.on("load", () => {
      const firstSymbol = map.getStyle().layers?.find((l: LayerSpecification) => l.type === "symbol")?.id;
      map.addSource("routes", { type: "geojson", data: EMPTY, lineMetrics: false });
      map.addSource("checkpoints", { type: "geojson", data: EMPTY, promoteId: "idx" });
      const SEL: maplibregl.FilterSpecification = ["==", ["get", "selected"], 1];
      const ALT: maplibregl.FilterSpecification = ["==", ["get", "selected"], 0];
      // Alternates: dashed risk-coloured lines on a paper-white casing.
      map.addLayer({
        id: "route-alt-case",
        type: "line",
        source: "routes",
        filter: ALT,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": "#fbfbf2", "line-width": ["interpolate", ["linear"], ["zoom"], 4, 4.5, 10, 7], "line-opacity": 0.9 },
      });
      map.addLayer({
        id: "route-alt",
        type: "line",
        source: "routes",
        filter: ALT,
        layout: { "line-cap": "butt", "line-join": "round" },
        paint: {
          "line-color": levelColorExpr,
          "line-width": ["interpolate", ["linear"], ["zoom"], 4, 2.2, 10, 4],
          "line-opacity": 0.55,
          "line-dasharray": [2, 1.4],
        },
      });
      // Selected route: a magenta highlighter stroke (drawn in, like marking up
      // a paper atlas), then an ink casing and the risk-coloured core.
      map.addSource("highlight", { type: "geojson", data: EMPTY });
      map.addLayer({
        id: "route-highlight",
        type: "line",
        source: "highlight",
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ATLAS.route, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 13, 10, 24], "line-opacity": 0.28 },
      });
      map.addLayer({
        id: "route-casing",
        type: "line",
        source: "routes",
        filter: SEL,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ATLAS.ink, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 6.5, 10, 11] },
      });
      map.addLayer({
        id: "route-line",
        type: "line",
        source: "routes",
        filter: SEL,
        layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": levelColorExpr, "line-width": ["interpolate", ["linear"], ["zoom"], 4, 3.8, 10, 7] },
      });
      map.addLayer({
        id: "route-hit",
        type: "line",
        source: "routes",
        paint: { "line-color": "#000", "line-width": 18, "line-opacity": 0 },
      });
      map.addLayer({
        id: "cp-circle",
        type: "circle",
        source: "checkpoints",
        paint: {
          "circle-color": levelColorExpr,
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["zoom"],
            4,
            ["case", ["boolean", ["feature-state", "hover"], false], 7, 3.5],
            9,
            ["case", ["boolean", ["feature-state", "hover"], false], 10, 6],
          ],
          "circle-stroke-color": ["case", ["boolean", ["feature-state", "hover"], false], ATLAS.route, ATLAS.ink],
          "circle-stroke-width": ["case", ["boolean", ["feature-state", "hover"], false], 3, 1.6],
        },
      });
      // keep heat under labels
      (map as MLMap & { __beforeHeat?: string }).__beforeHeat = firstSymbol;

      map.on("mouseenter", "route-hit", () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", "route-hit", () => {
        map.getCanvas().style.cursor = "";
        useStore.getState().setHoverRoute(null);
      });
      map.on("mousemove", "route-hit", (e: MapLayerMouseEvent) => {
        const id = e.features?.[0]?.properties?.route as string | undefined;
        if (id && useStore.getState().hoverRouteId !== id) useStore.getState().setHoverRoute(id);
      });
      map.on("click", "route-hit", (e: MapLayerMouseEvent) => {
        const id = e.features?.[0]?.properties?.route as string | undefined;
        if (id) useStore.getState().select(id);
      });
      map.on("mousemove", "cp-circle", (e: MapLayerMouseEvent) => {
        const idx = e.features?.[0]?.properties?.idx as number | undefined;
        if (idx != null) useStore.getState().setHoverCp(idx);
        map.getCanvas().style.cursor = "pointer";
      });
      map.on("mouseleave", "cp-circle", () => {
        useStore.getState().setHoverCp(null);
        map.getCanvas().style.cursor = "";
      });
      setReady(true);
    });
    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, []);

  // ---- endpoints (shown as soon as places are chosen) -------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    markers.current.forEach((m) => m.remove());
    markers.current = [];
    for (const [p, kind] of [
      [origin, "origin"],
      [destination, "destination"],
    ] as const) {
      if (!p) continue;
      const el = document.createElement("div");
      el.className = `endpoint endpoint-${kind}`;
      el.title = p.label;
      el.setAttribute("aria-label", `${kind}: ${p.label}`);
      markers.current.push(new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map));
    }
    const pairKey = origin && destination ? `${origin.lat},${origin.lon}|${destination.lat},${destination.lon}` : "";
    if (origin && destination && pairKey !== lastPair.current && !useStore.getState().plan.routes.length) {
      lastPair.current = pairKey;
      map.fitBounds(
        [
          [Math.min(origin.lon, destination.lon), Math.min(origin.lat, destination.lat)],
          [Math.max(origin.lon, destination.lon), Math.max(origin.lat, destination.lat)],
        ],
        { padding: fitPadding(map), duration: 600, maxZoom: 9 },
      );
    }
  }, [origin, destination, ready]);

  // ---- fit to new routes ------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !routes.length) return;
    const b = bounds(routes);
    map.fitBounds(b, { padding: fitPadding(map), duration: 900, maxZoom: 10 });
  }, [routes, ready]);

  // ---- route lines, coloured by checkpoint risk ------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const s = useStore.getState();
    const features: Feature[] = [];
    for (const r of routes) {
      const cps = intervals ? checkpointsFor({ plan: s.plan, interval }, r.id) : [];
      for (const seg of riskSegments(r, cps)) {
        features.push({
          type: "Feature",
          properties: { route: r.id, level: seg.level ?? "none", selected: r.id === selectedId ? 1 : 0 },
          geometry: { type: "LineString", coordinates: seg.coords },
        });
      }
    }
    (map.getSource("routes") as GeoJSONSource).setData({ type: "FeatureCollection", features });

    const cps = selectedCheckpoints({ plan: s.plan, selectedId, interval });
    (map.getSource("checkpoints") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: cps.map((cp, idx) => ({
        type: "Feature",
        id: idx,
        properties: { idx, level: cp.level ?? "none" },
        geometry: { type: "Point", coordinates: [cp.lon, cp.lat] },
      })),
    });

  }, [routes, intervals, selectedId, interval, ready]);

  // ---- highlighter stroke: drawn along the selected route ----------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const src = map.getSource("highlight") as GeoJSONSource | undefined;
    if (!src) return;
    const r = routes.find((x) => x.id === selectedId);
    if (!r) {
      src.setData(EMPTY);
      return;
    }
    const full = r.geometry;
    const put = (n: number) =>
      src.setData({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: full.slice(0, Math.max(2, n)) } });
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      put(full.length);
      return;
    }
    let raf = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 800);
      put(Math.ceil((1 - (1 - k) ** 3) * full.length)); // ease-out, like a marker stroke
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [routes, selectedId, ready]);

  // ---- hovered alternate (card or line): paint-only, no data rebuild -----
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !map.getLayer("route-alt")) return;
    const isHover: maplibregl.ExpressionSpecification = ["==", ["get", "route"], hoverRouteId ?? ""];
    map.setPaintProperty("route-alt", "line-opacity", ["case", isHover, 0.95, 0.55]);
    map.setPaintProperty("route-alt", "line-width", ["interpolate", ["linear"], ["zoom"], 4, ["case", isHover, 3.5, 2.2], 10, ["case", isHover, 6, 4]]);
  }, [hoverRouteId, ready]);

  // ---- route chips + HOS stop markers (only when routes/selection change) --
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    // Route letter chips at ~40% of each route
    chips.current.forEach((m) => m.remove());
    chips.current = [];
    for (const r of routes) {
      const p = positionAt(r, r.vertex_times[r.vertex_times.length - 1] * 0.42);
      const el = document.createElement("button");
      el.className = `route-chip-marker${r.id === selectedId ? " is-selected" : ""}`;
      el.textContent = r.id;
      el.setAttribute("aria-label", `Select route ${r.id}`);
      el.onclick = () => useStore.getState().select(r.id);
      chips.current.push(new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map));
    }

    // HOS stops for the selected route
    stopMarkers.current.forEach((m) => m.remove());
    stopMarkers.current = [];
    const sel = routes.find((r) => r.id === selectedId);
    for (const st of sel?.stops ?? []) {
      const el = document.createElement("div");
      el.className = `stop-marker stop-${st.kind}`;
      el.textContent = st.kind === "rest" ? "10h" : "30m";
      el.title = `${st.kind === "rest" ? "10-hour rest" : "30-minute break"} · mile ${Math.round(st.mile)} · ${clock(st.start)} → ${clock(st.end)}`;
      stopMarkers.current.push(new maplibregl.Marker({ element: el }).setLngLat([st.lon, st.lat]).addTo(map));
    }
  }, [routes, selectedId, ready]);

  // ---- fly to a checkpoint picked in the table --------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !focus) return;
    map.flyTo({ center: [focus.lon, focus.lat], zoom: Math.max(map.getZoom(), 7.5), duration: 900 });
  }, [focus, ready]);

  // ---- heatmap source (rebuilt per plan) --------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    if (map.getLayer("heat")) map.removeLayer("heat");
    if (map.getSource("heat")) map.removeSource("heat");
    heatOf.current = heatmap;
    if (!heatmap) return;
    // One pixel per lattice node is painted into `small`; the canvas the map
    // samples is an upscaled copy (browser bilinear/bicubic smoothing), so the
    // field is smooth at any zoom instead of showing lattice blocks.
    const scale = Math.max(4, Math.min(16, Math.floor(640 / Math.max(heatmap.cols, heatmap.rows))));
    const small = document.createElement("canvas");
    small.width = heatmap.cols;
    small.height = heatmap.rows;
    heatSmall.current = small;
    const canvas = document.createElement("canvas");
    canvas.width = heatmap.cols * scale;
    canvas.height = heatmap.rows * scale;
    heatCanvas.current = canvas;
    heatBuffer.current = new ImageData(heatmap.cols, heatmap.rows);
    map.addSource("heat", {
      type: "canvas",
      canvas,
      animate: false,
      coordinates: heatmap.corners as [[number, number], [number, number], [number, number], [number, number]],
    });
    const before = (map as MLMap & { __beforeHeat?: string }).__beforeHeat;
    map.addLayer(
      {
        id: "heat",
        type: "raster",
        source: "heat",
        paint: { "raster-resampling": "linear", "raster-opacity": 0, "raster-fade-duration": 0, "raster-opacity-transition": { duration: 450 } },
      },
      // under the basemap labels, so place names stay readable over the colour
      before && map.getLayer(before) ? before : "route-alt",
    );
    requestAnimationFrame(() => map.getLayer("heat") && map.setPaintProperty("heat", "raster-opacity", HEAT_OPACITY));
  }, [heatmap, ready]);

  // ---- per-frame: heat image + truck positions ---------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const h = heatOf.current;
    if (h && map.getLayer("heat")) {
      const vis = showHeatmap ? "visible" : "none";
      if (map.getLayoutProperty("heat", "visibility") !== vis) map.setLayoutProperty("heat", "visibility", vis);
    }
    if (layer !== shownLayer.current && map.getLayer("heat")) {
      // crossfade between heatmap layers: fade out, swap the field, fade in
      map.setPaintProperty("heat", "raster-opacity", 0);
      const next = layer;
      window.setTimeout(() => {
        shownLayer.current = next;
        bumpHeat((n) => n + 1); // repaint with the new layer
        if (map.getLayer("heat")) map.setPaintProperty("heat", "raster-opacity", HEAT_OPACITY);
      }, 190);
    }
    if (showHeatmap && h && heatCanvas.current && heatSmall.current && heatBuffer.current && map.getSource("heat")) {
      paintHeatmap(h, shownLayer.current, hour, heatBuffer.current.data);
      heatSmall.current.getContext("2d")!.putImageData(heatBuffer.current, 0, 0);
      const big = heatCanvas.current;
      const ctx = big.getContext("2d")!;
      ctx.clearRect(0, 0, big.width, big.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(heatSmall.current, 0, 0, big.width, big.height);
      const src = map.getSource("heat") as maplibregl.CanvasSource;
      src.play();
      map.triggerRepaint();
      if (!playing) map.once("render", () => src.pause());
    }
    const secs = hour * 3600;
    const seen = new Set<string>();
    const st = useStore.getState();
    const selCps = selectedCheckpoints({ plan: st.plan, selectedId, interval: st.interval });
    for (const r of routes) {
      seen.add(r.id);
      const p = positionAt(r, secs);
      let m = trucks.current.get(r.id);
      if (!m) {
        const el = document.createElement("div");
        el.className = "truck-marker";
        el.innerHTML = `<span class="t-body">${TRUCK_SVG}<b>${r.id}</b></span><span class="t-callout"></span>`;
        m = new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map);
        trucks.current.set(r.id, m);
      }
      m.setLngLat([p.lon, p.lat]);
      const el = m.getElement();
      (el.firstElementChild as HTMLElement).style.transform = `rotate(${p.bearing.toFixed(1)}deg)`;
      const isSel = r.id === selectedId;
      el.classList.toggle("is-selected", isSel);
      el.classList.toggle("is-hidden", hour === 0);
      el.title = `Route ${r.id} at T+${hour.toFixed(1)}h · mile ${Math.round(p.mile)}${p.arrived ? " (arrived)" : ""}`;
      if (isSel) {
        // Weather the selected truck is driving through right now: the
        // checkpoint whose stretch of road contains its position.
        let cp: CheckpointDTO | undefined;
        for (let k = 0; k < selCps.length; k++) {
          const end = k === selCps.length - 1 ? Infinity : (selCps[k].mile + selCps[k + 1].mile) / 2;
          if (p.mile <= end) {
            cp = selCps[k];
            break;
          }
        }
        const parked = !p.arrived && r.stops.some((s) => secs >= (Date.parse(s.start) - Date.parse(r.departure)) / 1000 && secs < (Date.parse(s.end) - Date.parse(r.departure)) / 1000);
        const status = p.arrived ? "Arrived" : parked ? "HOS stop" : cp?.level ? LEVEL_LABEL[cp.level] : "En route";
        const wind = cp?.conditions && !p.arrived ? ` · ${cp.conditions.wind_mph.toFixed(0)} mph` : "";
        el.style.setProperty("--c", cp?.level && !p.arrived ? LEVEL_COLOR[cp.level] : "#2dd4bf");
        el.querySelector(".t-callout")!.textContent = `mi ${Math.round(p.mile)} · ${status}${wind}`;
      }
    }
    for (const [id, m] of trucks.current) {
      if (!seen.has(id)) {
        m.remove();
        trucks.current.delete(id);
      }
    }
  }, [hour, layer, heatTick, showHeatmap, routes, selectedId, interval, playing, heatmap, ready]);

  // ---- hover: feature state + popup -------------------------------------
  const prevHover = useRef<number | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    if (prevHover.current != null && map.getSource("checkpoints")) {
      map.setFeatureState({ source: "checkpoints", id: prevHover.current }, { hover: false });
    }
    prevHover.current = hoverCp;
    if (hoverCp == null || !selectedId) {
      popup.current?.remove();
      return;
    }
    const s = useStore.getState();
    const cp = selectedCheckpoints({ plan: s.plan, selectedId, interval })[hoverCp];
    if (!cp) return;
    map.setFeatureState({ source: "checkpoints", id: hoverCp }, { hover: true });
    popup.current!.setLngLat([cp.lon, cp.lat]).setHTML(checkpointHtml(cp, selectedId)).addTo(map);
  }, [hoverCp, selectedId, interval, ready]);

  // Clear markers when the routes array is replaced by a new plan.
  useEffect(() => {
    if (routes.length) return;
    stopMarkers.current.forEach((m) => m.remove());
    stopMarkers.current = [];
    trucks.current.forEach((m) => m.remove());
    trucks.current.clear();
    chips.current.forEach((m) => m.remove());
    chips.current = [];
    const map = mapRef.current;
    if (map && ready) {
      (map.getSource("routes") as GeoJSONSource | undefined)?.setData(EMPTY);
      (map.getSource("checkpoints") as GeoJSONSource | undefined)?.setData(EMPTY);
    }
  }, [routes, ready]);

  // maplibre sets `position: relative` on its container, so size a wrapper.
  return (
    <div className="absolute inset-0">
      <div ref={container} className="h-full w-full" role="region" aria-label="Route map" data-testid="map" />
    </div>
  );
}

export type { RouteDTO };
