import type { StyleSpecification } from "maplibre-gl";

export const BASEMAP_URL = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

/**
 * Layers a dispatcher never needs at trucking zoom levels. Dropping them
 * (~40 of 95) cuts style parsing, tile layout and per-frame draw calls — the
 * map redraws on every scrubber tick, so fewer layers = smoother animation.
 * Kept: water, land cover, borders, motorway/trunk/primary/secondary roads,
 * place and major road labels.
 */
const DROP = /^(building|housenumber|poi_|aeroway|rail|tunnel_rail|road_path|tunnel_path|bridge_path|place_hamlet|place_suburbs|roadname_minor|watername_lake_pois)|_(service|minor)_/;

export function pruneStyle(style: StyleSpecification): StyleSpecification {
  return { ...style, layers: style.layers.filter((l) => !DROP.test(l.id)) };
}
