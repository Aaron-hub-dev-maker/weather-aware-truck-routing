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
import { LEVEL_COLOR, LEVEL_LABEL } from "../lib/palette";
import { clock, weatherText } from "../lib/format";
import type { CheckpointDTO, Heatmap, RouteDTO } from "../lib/types";

const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";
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

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export function checkpointHtml(cp: CheckpointDTO, routeId: string): string {
  const lvl = cp.level;
  const c = cp.conditions;
  const head = `<div class="pop-head"><span class="pill" style="--c:${lvl ? LEVEL_COLOR[lvl] : "#94a3b8"}">${lvl ? LEVEL_LABEL[lvl] : "No forecast"}</span><span>Route ${esc(routeId)} · mile ${Math.round(cp.mile)}</span></div>`;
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
  const why =
    lvl && lvl !== "low"
      ? `<div class="pop-why">${cp.drivers
          .filter((d) => d.level === lvl)
          .map((d) => esc(d.detail))
          .join("<br/>")}</div>`
      : "";
  return head + eta + rows + why;
}

export function MapView() {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MLMap | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const trucks = useRef<Map<string, maplibregl.Marker>>(new Map());
  const stopMarkers = useRef<maplibregl.Marker[]>([]);
  const chips = useRef<maplibregl.Marker[]>([]);
  const popup = useRef<maplibregl.Popup | null>(null);
  const heatCanvas = useRef<HTMLCanvasElement | null>(null);
  const heatSmall = useRef<HTMLCanvasElement | null>(null);
  const heatBuffer = useRef<ImageData | null>(null);
  const heatOf = useRef<Heatmap | null>(null);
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
  const playing = useStore((s) => s.playing);
  const origin = useStore((s) => s.origin);
  const destination = useStore((s) => s.destination);

  // ---- init -------------------------------------------------------------
  useEffect(() => {
    if (!container.current) return;
    const map = new maplibregl.Map({
      container: container.current,
      style: STYLE,
      center: [-98.5, 39.3],
      zoom: 3.4,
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
      map.addLayer(
        {
          id: "route-casing",
          type: "line",
          source: "routes",
          layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "selected"] },
          paint: {
            "line-color": "#020617",
            "line-width": ["interpolate", ["linear"], ["zoom"], 4, ["case", ["==", ["get", "selected"], 1], 7, 4], 10, ["case", ["==", ["get", "selected"], 1], 13, 8]],
            "line-opacity": ["case", ["==", ["get", "selected"], 1], 0.9, 0.55],
          },
        },
      );
      map.addLayer({
        id: "route-line",
        type: "line",
        source: "routes",
        layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "selected"] },
        paint: {
          "line-color": levelColorExpr,
          "line-width": ["interpolate", ["linear"], ["zoom"], 4, ["case", ["==", ["get", "selected"], 1], 4, 2], 10, ["case", ["==", ["get", "selected"], 1], 8, 4]],
          "line-opacity": ["case", ["==", ["get", "selected"], 1], 1, 0.4],
        },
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
          "circle-stroke-color": ["case", ["boolean", ["feature-state", "hover"], false], "#ffffff", "#020617"],
          "circle-stroke-width": ["case", ["boolean", ["feature-state", "hover"], false], 2.5, 1.5],
        },
      });
      // keep heat under labels
      (map as MLMap & { __beforeHeat?: string }).__beforeHeat = firstSymbol;

      map.on("mouseenter", "route-hit", () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", "route-hit", () => (map.getCanvas().style.cursor = ""));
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
    if (!routes.length && origin && destination) {
      map.fitBounds(
        [
          [Math.min(origin.lon, destination.lon), Math.min(origin.lat, destination.lat)],
          [Math.max(origin.lon, destination.lon), Math.max(origin.lat, destination.lat)],
        ],
        { padding: 80, duration: 600, maxZoom: 9 },
      );
    }
  }, [origin, destination, ready, routes.length]);

  // ---- fit to new routes ------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !routes.length) return;
    const b = bounds(routes);
    map.fitBounds(b, { padding: { top: 70, bottom: 150, left: 60, right: 60 }, duration: 900, maxZoom: 10 });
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
  }, [routes, intervals, selectedId, interval, ready]);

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
        paint: { "raster-resampling": "linear", "raster-opacity": 0, "raster-fade-duration": 0, "raster-opacity-transition": { duration: 600 } },
      },
      before && map.getLayer(before) ? before : "route-casing",
    );
    requestAnimationFrame(() => map.getLayer("heat") && map.setPaintProperty("heat", "raster-opacity", 0.9));
  }, [heatmap, ready]);

  // ---- per-frame: heat image + truck positions ---------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    const h = heatOf.current;
    if (h && heatCanvas.current && heatSmall.current && heatBuffer.current && map.getSource("heat")) {
      paintHeatmap(h, layer, hour, heatBuffer.current.data);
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
      map.setLayoutProperty("heat", "visibility", showHeatmap ? "visible" : "none");
    }
    const secs = hour * 3600;
    const seen = new Set<string>();
    for (const r of routes) {
      seen.add(r.id);
      const p = positionAt(r, secs);
      let m = trucks.current.get(r.id);
      if (!m) {
        const el = document.createElement("div");
        el.className = "truck-marker";
        el.innerHTML = `<span>${r.id}</span>`;
        m = new maplibregl.Marker({ element: el }).setLngLat([p.lon, p.lat]).addTo(map);
        trucks.current.set(r.id, m);
      }
      m.setLngLat([p.lon, p.lat]);
      const el = m.getElement();
      el.classList.toggle("is-selected", r.id === selectedId);
      el.classList.toggle("is-hidden", hour === 0);
      el.title = `Route ${r.id} at T+${hour.toFixed(1)}h · mile ${Math.round(p.mile)}${p.arrived ? " (arrived)" : ""}`;
    }
    for (const [id, m] of trucks.current) {
      if (!seen.has(id)) {
        m.remove();
        trucks.current.delete(id);
      }
    }
  }, [hour, layer, showHeatmap, routes, selectedId, playing, heatmap, ready]);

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
