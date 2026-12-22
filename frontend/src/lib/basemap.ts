import type { LayerSpecification, StyleSpecification } from "maplibre-gl";

export const BASEMAP_URL = "https://basemaps.cartocdn.com/gl/positron-gl-style/style.json";

/** The road-atlas palette the whole UI is built on. */
export const ATLAS = {
  paper: "#fbfbf2",
  land: "#f6f3e4",
  water: "#bfe3ee",
  waterInk: "#3d7d93",
  contour: "#a8551b",
  ink: "#13242e",
  route: "#d6127e",
  interstate: "#f1c46f",
  trunk: "#f7dda4",
} as const;

/**
 * Layers a dispatcher never needs at trucking zoom levels. Dropping them
 * (~40 of 95) cuts style parsing, tile layout and per-frame draw calls — the
 * map redraws on every scrubber tick, so fewer layers = smoother animation.
 */
const DROP = /^(building|housenumber|poi_|aeroway|rail|tunnel_rail|road_path|tunnel_path|bridge_path|place_hamlet|place_suburbs|roadname_minor|watername_lake_pois)|_(service|minor)_/;

type Paint = Record<string, unknown>;

/** Recolour Carto Positron into a printed road atlas: cream land, sea-blue
 * water, warm interstates, brown state lines and ink labels. */
function atlasPaint(l: LayerSpecification): Paint | null {
  const id = l.id;
  if (l.type === "background") return { "background-color": ATLAS.land };
  if (id === "water") return { "fill-color": ATLAS.water };
  if (id === "waterway") return { "line-color": "#9fd0e0" };
  if (/^(landcover|park_|landuse$)/.test(id)) return { "fill-color": "rgba(196, 218, 170, 0.35)" };
  if (id === "landuse_residential") return { "fill-color": "rgba(226, 214, 190, 0.35)" };
  if (id === "boundary_state") return { "line-color": "rgba(168, 85, 27, 0.55)" };
  if (/^boundary_country/.test(id)) return { "line-color": "rgba(168, 85, 27, 0.8)" };
  if (/^boundary_county/.test(id)) return { "line-color": "rgba(168, 85, 27, 0.22)" };
  if (/_mot_fill/.test(id)) return { "line-color": ATLAS.interstate };
  if (/_trunk_fill/.test(id)) return { "line-color": ATLAS.trunk };
  if (/_(mot|trunk)_case/.test(id)) return { "line-color": "#c9a86a" };
  if (/_(pri|sec)_case/.test(id)) return { "line-color": "#d8ceb6" };
  if (l.type === "symbol") {
    if (/^water/.test(id)) return { "text-color": ATLAS.waterInk, "text-halo-color": "rgba(191, 227, 238, 0.8)" };
    if (id === "place_state") return { "text-color": ATLAS.contour, "text-halo-color": ATLAS.land };
    if (/^place_country|place_continent/.test(id)) return { "text-color": "#6b5a45", "text-halo-color": ATLAS.land };
    if (/^roadname/.test(id)) return { "text-color": "#5b4a33", "text-halo-color": "#fff8e6" };
    if (/^place_/.test(id)) return { "text-color": ATLAS.ink, "icon-color": ATLAS.ink, "text-halo-color": "rgba(251, 251, 242, 0.9)" };
  }
  return null;
}

export function pruneStyle(style: StyleSpecification): StyleSpecification {
  return {
    ...style,
    layers: style.layers
      .filter((l) => !DROP.test(l.id))
      .map((l) => {
        const paint = atlasPaint(l);
        return paint ? ({ ...l, paint: { ...(("paint" in l && l.paint) || {}), ...paint } } as LayerSpecification) : l;
      }),
  };
}
