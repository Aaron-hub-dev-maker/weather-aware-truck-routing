"""Heatmap lattice along the trip corridor.

The lattice is regular in *Web Mercator* space (not lat/lon) so that the
frontend can paint it as an image overlay whose pixels line up exactly with
the map — the GPU then does bilinear smoothing for free. Only nodes within a
buffer of some route are fetched; the rest are transparent.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

from .geo import LatLon, distance_to_polyline_m, from_mercator, simplify_indices, to_mercator

MAX_NODES = 220
MIN_BUFFER_M = 30_000
MAX_BUFFER_M = 90_000


@dataclass(frozen=True)
class Lattice:
    x0: float  # mercator meters, west edge (cell centre of column 0)
    y0: float  # mercator meters, north edge (cell centre of row 0)
    step: float  # mercator meters between nodes
    cols: int
    rows: int
    nodes: tuple[tuple[int, int, LatLon], ...]  # (row, col, (lat, lon)) inside the corridor

    def bounds(self) -> tuple[LatLon, LatLon]:
        """(north-west, south-east) corners of the *pixel area* covered."""
        half = self.step / 2
        nw = from_mercator(self.x0 - half, self.y0 + half)
        se = from_mercator(self.x0 + (self.cols - 1) * self.step + half, self.y0 - (self.rows - 1) * self.step - half)
        return nw, se


def build_lattice(routes_coords: list[list[LatLon]], trip_length_m: float) -> Lattice:
    buffer_m = max(MIN_BUFFER_M, min(MAX_BUFFER_M, 0.07 * trip_length_m))
    lines = []
    for coords in routes_coords:
        keep = simplify_indices(coords, 0.05)  # ~5 km, far below the buffer
        lines.append([coords[i] for i in keep])

    merc = [to_mercator(p) for line in lines for p in line]
    xs, ys = [m[0] for m in merc], [m[1] for m in merc]
    # Mercator stretches distance by 1/cos(lat); convert the buffer accordingly.
    mid_lat = (max(p[0] for line in lines for p in line) + min(p[0] for line in lines for p in line)) / 2
    stretch = 1 / math.cos(math.radians(mid_lat))
    pad = buffer_m * stretch
    min_x, max_x = min(xs) - pad, max(xs) + pad
    min_y, max_y = min(ys) - pad, max(ys) + pad

    # Start with a step that would give ~MAX_NODES nodes in the corridor band
    # and grow until we fit.
    corridor_area = (trip_length_m * stretch) * (2 * pad) * 1.2
    step = max(8_000 * stretch, math.sqrt(corridor_area / MAX_NODES))
    while True:
        lattice = _make(lines, min_x, max_x, min_y, max_y, step, buffer_m)
        if len(lattice.nodes) <= MAX_NODES:
            return lattice
        step *= 1.15


def _make(lines, min_x, max_x, min_y, max_y, step, buffer_m) -> Lattice:
    cols = int(math.ceil((max_x - min_x) / step)) + 1
    rows = int(math.ceil((max_y - min_y) / step)) + 1
    nodes = []
    for r in range(rows):
        y = max_y - r * step
        for c in range(cols):
            x = min_x + c * step
            p = from_mercator(x, y)
            if any(distance_to_polyline_m(p, line) <= buffer_m for line in lines):
                nodes.append((r, c, (round(p[0], 4), round(p[1], 4))))
    return Lattice(x0=min_x, y0=max_y, step=step, cols=cols, rows=rows, nodes=tuple(nodes))
