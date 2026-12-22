/**
 * Masthead illustration: a truck heading down a night highway toward a
 * storm cell — the product in one picture. Decorative only; the real title
 * is HTML.
 *
 * Every moving part is its own element sharing the scene's 400×96 grid, and
 * moves only by transform/opacity, so the compositor animates it without
 * repainting anything on the main thread (an animated SVG child would be
 * repainted every frame, competing with the map). All motion stops under
 * prefers-reduced-motion.
 */
const VB = "0 0 400 96";

export function HeroBand({ children }: { children: React.ReactNode }) {
  return (
    <header className="hero-band">
      <div className="hero-text">{children}</div>
      <div className="hero-scene" aria-hidden>
        <svg viewBox={VB} className="hero-layer">
          <defs>
            <radialGradient id="moon-glow">
              <stop offset="0" stopColor="#fbfbf2" stopOpacity="0.5" />
              <stop offset="1" stopColor="#fbfbf2" stopOpacity="0" />
            </radialGradient>
            <linearGradient id="beam" x1="0" x2="1">
              <stop offset="0" stopColor="#ffe9a8" stopOpacity="0.55" />
              <stop offset="1" stopColor="#ffe9a8" stopOpacity="0" />
            </linearGradient>
          </defs>
          {/* moon and stars */}
          <circle cx="42" cy="16" r="22" fill="url(#moon-glow)" />
          <circle cx="42" cy="16" r="7.5" fill="#fbfbf2" opacity="0.92" />
          <g fill="#fbfbf2">
            <circle cx="92" cy="8" r="0.9" />
            <circle cx="128" cy="20" r="0.7" />
            <circle cx="170" cy="6" r="0.8" />
            <circle cx="214" cy="16" r="0.6" />
            <circle cx="16" cy="34" r="0.6" />
          </g>
          {/* far and mid hills: depth layers fading toward the sky */}
          <path d="M0 58 C 40 42 80 52 120 45 S 205 33 252 46 S 340 40 400 50 V96 H0 Z" fill="#2b4f5e" />
          <path d="M0 66 C 55 55 95 63 152 58 S 262 53 302 62 S 372 57 400 63 V96 H0 Z" fill="#1d3a46" />
          {/* road */}
          <rect x="0" y="72" width="400" height="24" fill="#0e191f" />
          <path d="M0 72.75 H400" stroke="#47646f" strokeWidth="1.5" />
          {/* headlight beam toward the weather */}
          <path d="M205 69 L300 58 L300 86 L205 75 Z" fill="url(#beam)" />
        </svg>

        {/* storm cell: rain falls inside a clipping window, then the cloud and a flash */}
        <div className="hero-rain">
          <svg viewBox="0 0 118 57" preserveAspectRatio="none">
            <defs>
              <pattern id="rain" width="7" height="9" patternUnits="userSpaceOnUse">
                <path d="M5 0 L3.4 6" stroke="#bfe3ee" strokeWidth="1" strokeLinecap="round" opacity="0.6" />
              </pattern>
            </defs>
            <rect width="118" height="57" fill="url(#rain)" />
          </svg>
        </div>
        <svg viewBox={VB} className="hero-layer hero-bolt">
          <path d="M339 25 L331 42 L338 42 L332 58 L348 37 L341 37 L347 25 Z" fill="#ffe27a" />
        </svg>
        <svg viewBox={VB} className="hero-layer hero-cloud">
          <ellipse cx="305" cy="22" rx="28" ry="11" fill="#0d1a21" />
          <ellipse cx="336" cy="16" rx="34" ry="14" fill="#0f1e26" />
          <ellipse cx="368" cy="22" rx="30" ry="11" fill="#0d1a21" />
          <ellipse cx="334" cy="10" rx="20" ry="7" fill="#1f3a47" />
        </svg>

        {/* lane dashes: 10% wider than the scene so one dash period of travel never shows a gap */}
        <svg viewBox="0 0 440 96" className="hero-layer hero-dashes">
          <path d="M0 78 H440" stroke="#e8c547" strokeWidth="1.8" strokeDasharray="14 12" opacity="0.9" />
        </svg>

        {/* the rig: paper trailer with a route stripe, magenta cab */}
        <svg viewBox={VB} className="hero-layer hero-truck">
          <rect x="94" y="51" width="80" height="30" rx="2.5" fill="#fbfbf2" />
          <rect x="94" y="74" width="80" height="2.6" fill="#d6127e" />
          <path d="M100 60 H150" stroke="#13242e" strokeWidth="1.4" opacity="0.35" />
          <path d="M176 81 V58 Q176 54 180 54 H195 L203 64 Q206 66 206 70 V81 Z" fill="#d6127e" />
          <path d="M183 57.5 H194 L200.5 65.5 H183 Z" fill="#bfe3ee" />
          <rect x="203" y="71" width="4" height="3" rx="1" fill="#ffe9a8" />
          <rect x="170" y="76" width="8" height="4" fill="#13242e" />
          {[106, 119, 168, 195].map((x) => (
            <g key={x} transform={`translate(${x} 86)`}>
              <circle r="5.6" fill="#0a1216" />
              <circle r="3" fill="#56707b" />
              <circle r="0.9" fill="#c9d6db" />
            </g>
          ))}
        </svg>
      </div>
    </header>
  );
}
