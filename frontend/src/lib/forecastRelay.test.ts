import { describe, expect, it } from "vitest";
import { buildUpstreamUrl, UPSTREAM } from "../../api/_forecast";

describe("forecast relay (Vercel function)", () => {
  it("forwards whitelisted forecast parameters to Open-Meteo only", () => {
    const r = buildUpstreamUrl(new URLSearchParams("latitude=39.7,40.1&longitude=-105,-104.5&hourly=wind_speed_10m&timezone=GMT"));
    expect("url" in r && r.url.startsWith(`${UPSTREAM}?`)).toBe(true);
  });

  it("rejects unknown parameters, bad coordinates and oversized batches", () => {
    expect(buildUpstreamUrl(new URLSearchParams("latitude=1&longitude=1&url=http://evil"))).toEqual({ error: "parameter not allowed: url" });
    expect("error" in buildUpstreamUrl(new URLSearchParams("latitude=abc&longitude=1"))).toBe(true);
    expect("error" in buildUpstreamUrl(new URLSearchParams("latitude=1,2&longitude=1"))).toBe(true);
    const many = Array(101).fill("1").join(",");
    expect("error" in buildUpstreamUrl(new URLSearchParams(`latitude=${many}&longitude=${many}`))).toBe(true);
  });
});
