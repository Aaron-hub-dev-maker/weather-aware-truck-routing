/**
 * US road-number markers drawn the way they appear on real signs:
 * Interstate (blue shield, red crown), US route (white shield, black outline)
 * and state routes (white oval). Anything else renders as a plain plate.
 */
export function parseRoad(name: string): { kind: "interstate" | "us" | "state" | "plain"; num: string; dir: string } {
  const m = /^(I|US|[A-Z]{2}|SR)[- ]?(\d+[A-Z]?)(?:\s+([NSEW]))?$/.exec(name.trim());
  if (!m) return { kind: "plain", num: name, dir: "" };
  const [, pre, num, dir = ""] = m;
  if (pre === "I") return { kind: "interstate", num, dir };
  if (pre === "US") return { kind: "us", num, dir };
  return { kind: "state", num, dir };
}

export function RoadShield({ name, size = 22 }: { name: string; size?: number }) {
  const { kind, num, dir } = parseRoad(name);
  const w = num.length > 2 ? size * 1.25 : size;
  const fs = num.length > 2 ? 9.5 : 11;
  const label = `${kind === "interstate" ? "Interstate" : kind === "us" ? "US" : kind === "state" ? "Route" : ""} ${num}${dir ? ` ${dir}` : ""}`.trim();
  if (kind === "plain") {
    return (
      <span className="shield-plain" title={name}>
        {name}
      </span>
    );
  }
  return (
    <span className="shield" title={label} aria-label={label} role="img">
      <svg width={w} height={size} viewBox={`0 0 ${w} ${size}`} aria-hidden>
        {kind === "interstate" && (
          <>
            <path
              d={`M1 2.5 Q${w / 2} -0.5 ${w - 1} 2.5 L${w - 1} 9 Q${w - 1} ${size - 4} ${w / 2} ${size - 0.8} Q1 ${size - 4} 1 9 Z`}
              fill="#1f4aa8"
              stroke="#fff"
              strokeWidth="1.2"
            />
            <path d={`M1.6 3 Q${w / 2} 0.2 ${w - 1.6} 3 L${w - 1.6} 6.4 L1.6 6.4 Z`} fill="#c8102e" />
            <text x={w / 2} y={size - 6} textAnchor="middle" fontSize={fs} fontWeight="800" fill="#fff">
              {num}
            </text>
          </>
        )}
        {kind === "us" && (
          <>
            <path
              d={`M1.5 1.5 H${w - 1.5} V5 Q${w - 1.5} 7 ${w - 3} 8 Q${w - 1.5} 10 ${w - 1.5} 13 Q${w - 2} ${size - 2.5} ${w / 2} ${size - 1} Q2 ${size - 2.5} 1.5 13 Q1.5 10 3 8 Q1.5 7 1.5 5 Z`}
              fill="#fff"
              stroke="#13242e"
              strokeWidth="1.6"
            />
            <text x={w / 2} y={size - 7} textAnchor="middle" fontSize={fs} fontWeight="800" fill="#13242e">
              {num}
            </text>
          </>
        )}
        {kind === "state" && (
          <>
            <ellipse cx={w / 2} cy={size / 2} rx={w / 2 - 1} ry={size / 2 - 2.5} fill="#fff" stroke="#13242e" strokeWidth="1.6" />
            <text x={w / 2} y={size / 2 + 3.6} textAnchor="middle" fontSize={fs} fontWeight="800" fill="#13242e">
              {num}
            </text>
          </>
        )}
      </svg>
      {dir && <span className="shield-dir">{dir}</span>}
    </span>
  );
}

export function RoadShields({ roads, size }: { roads: string[]; size?: number }) {
  if (!roads.length) return null;
  return (
    <span className="shields">
      {roads.slice(0, 3).map((r) => (
        <RoadShield key={r} name={r} size={size} />
      ))}
    </span>
  );
}
