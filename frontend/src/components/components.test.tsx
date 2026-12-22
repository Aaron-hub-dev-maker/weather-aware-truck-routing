import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useStore } from "../store";
import { TripForm } from "./TripForm";
import { PlaceInput } from "./PlaceInput";
import { CheckpointList, RecommendationBanner, RouteCards } from "./Results";
import { TimeScrubber } from "./TimeScrubber";
import { ndjsonResponse, planEvents, route } from "../test/fixtures";

const initial = useStore.getState();

beforeEach(() => {
  useStore.setState(initial, true);
  window.history.replaceState(null, "", "/");
});
afterEach(() => vi.restoreAllMocks());

async function planWithFixture() {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(ndjsonResponse(planEvents()));
  useStore.setState({
    origin: { label: "Denver", lat: 39.7, lon: -105 },
    destination: { label: "SLC", lat: 40.7, lon: -111.9 },
  });
  await act(() => useStore.getState().run());
}

describe("store.run (streaming)", () => {
  it("applies every event and selects the recommended route", async () => {
    await planWithFixture();
    const s = useStore.getState();
    expect(s.status).toBe("ready");
    expect(s.plan.routes.map((r) => r.id)).toEqual(["A", "B"]);
    expect(s.selectedId).toBe("B");
    expect(s.stagesDone).toEqual(["routing", "weather", "analysis", "advisor", "heatmap"]);
    expect(s.plan.heatmap?.cols).toBe(2);
    expect(window.location.search).toContain("from=");
  });

  it("sends the trip as JSON with an ISO departure", async () => {
    await planWithFixture();
    const [url, init] = vi.mocked(fetch).mock.calls[0];
    expect(String(url)).toMatch(/\/api\/plan$/);
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.load_weight_lb).toBe(42000);
    expect(body.departure).toMatch(/Z$/);
    expect(body.hos).toBe(true);
  });

  it("surfaces validation errors from the API", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "invalid_request", fields: { departure: ["Departure must be now or in the future."] } }), { status: 400 }),
    );
    useStore.setState({ origin: { label: "a", lat: 1, lon: 1 }, destination: { label: "b", lat: 2, lon: 2 } });
    await act(() => useStore.getState().run());
    expect(useStore.getState().status).toBe("error");
    expect(useStore.getState().error).toMatch(/^Departure must be now/); // no repeated field name
  });

  it("surfaces a mid-stream error event", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      ndjsonResponse([planEvents()[1], { type: "error", code: "weather_unavailable", message: "Open-Meteo unavailable" }]),
    );
    useStore.setState({ origin: { label: "a", lat: 1, lon: 1 }, destination: { label: "b", lat: 2, lon: 2 } });
    await act(() => useStore.getState().run());
    const s = useStore.getState();
    expect(s.status).toBe("error");
    expect(s.error).toBe("Open-Meteo unavailable");
    expect(s.plan.routes).toHaveLength(2); // routes already shown stay visible
  });

  it("reports a network failure clearly", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
    useStore.setState({ origin: { label: "a", lat: 1, lon: 1 }, destination: { label: "b", lat: 2, lon: 2 } });
    await act(() => useStore.getState().run());
    expect(useStore.getState().error).toMatch(/Can't reach the routing server/);
  });

  it("refuses to plan without both places", async () => {
    const f = vi.spyOn(globalThis, "fetch");
    await act(() => useStore.getState().run());
    expect(f).not.toHaveBeenCalled();
    expect(useStore.getState().error).toMatch(/origin and a destination/);
  });
});

describe("TripForm", () => {
  it("disables planning until both places are set, then enables it", () => {
    render(<TripForm />);
    const btn = screen.getByRole("button", { name: /find safest route/i });
    expect(btn).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Denver → Salt Lake City" }));
    expect(btn).toBeEnabled();
    expect(screen.getByRole("combobox", { name: /origin/i })).toHaveValue("Denver, Colorado");
  });

  it("load presets and swap work", () => {
    useStore.setState({ origin: { label: "X", lat: 1, lon: 1 }, destination: { label: "Y", lat: 2, lon: 2 } });
    render(<TripForm />);
    fireEvent.click(screen.getByRole("button", { name: "Empty" }));
    expect(useStore.getState().loadLb).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: /swap/i }));
    expect(useStore.getState().origin?.label).toBe("Y");
  });
});

describe("PlaceInput", () => {
  it("debounces search and supports keyboard selection", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ results: [{ label: "Denver, CO", lat: 39.7, lon: -105 }, { label: "Denver, NC", lat: 35.5, lon: -81 }] })),
    );
    const onChange = vi.fn();
    render(<PlaceInput label="Origin" dot="origin" value={null} onChange={onChange} />);
    const input = screen.getByRole("combobox");
    await userEvent.type(input, "Denv");
    const list = await screen.findByRole("listbox", {}, { timeout: 4000 });
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(1); // debounced, not one call per key
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenLastCalledWith({ label: "Denver, NC", lat: 35.5, lon: -81 });
  });
});

describe("PlaceInput: Enter before results arrive", () => {
  it("selects the top result once it loads", async () => {
    let resolve!: (r: Response) => void;
    vi.spyOn(globalThis, "fetch").mockReturnValue(new Promise<Response>((r) => (resolve = r)));
    const onChange = vi.fn();
    render(<PlaceInput label="Origin" dot="origin" value={null} onChange={onChange} />);
    await userEvent.type(screen.getByRole("combobox"), "Seattle{Enter}");
    await waitFor(() => expect(fetch).toHaveBeenCalled(), { timeout: 4000 });
    resolve(new Response(JSON.stringify({ results: [{ label: "Seattle, WA", lat: 47.6, lon: -122.3 }] })));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ label: "Seattle, WA", lat: 47.6, lon: -122.3 }), { timeout: 4000 });
  });
});

describe("results", () => {
  it("shows the recommendation and ranks the recommended route first", async () => {
    await planWithFixture();
    render(
      <>
        <RecommendationBanner />
        <RouteCards />
      </>,
    );
    expect(screen.getByRole("status")).toHaveTextContent("Route B: fewer High-risk miles.");
    const cards = screen.getAllByRole("listitem");
    expect(cards[0]).toHaveTextContent("Recommended");
    expect(cards[0]).toHaveTextContent("B");
    expect(cards[1]).toHaveTextContent("40 mi High");
    expect(cards[1]).toHaveTextContent(/Not chosen/);
  });

  it("selecting a card selects the route and lists its checkpoints", async () => {
    await planWithFixture();
    render(
      <>
        <RouteCards />
        <CheckpointList />
      </>,
    );
    fireEvent.click(within(screen.getAllByRole("listitem")[1]).getByRole("button"));
    expect(useStore.getState().selectedId).toBe("A");
    await waitFor(() => expect(screen.getByRole("table", { name: /route a checkpoints/i })).toBeInTheDocument(), { timeout: 4000 });
    expect(screen.getAllByRole("row")).toHaveLength(4); // header + 3
    expect(screen.getByText((_, el) => el?.tagName === "LI" && /High miles 25–75/.test(el.textContent ?? ""))).toBeInTheDocument();
  });

  it("interval toggle keeps following the recommendation", async () => {
    await planWithFixture();
    act(() => useStore.getState().setInterval(10));
    expect(useStore.getState().selectedId).toBe("B");
  });
});

describe("TimeScrubber", () => {
  it("scrubs hours and switches heatmap layers", async () => {
    await planWithFixture();
    render(<TimeScrubber />);
    const slider = screen.getByRole("slider", { name: /forecast hour/i });
    fireEvent.change(slider, { target: { value: "1.5" } });
    expect(useStore.getState().hour).toBe(1.5);
    fireEvent.click(screen.getByRole("button", { name: "Wind" }));
    expect(useStore.getState().layer).toBe("wind");
    fireEvent.click(screen.getByRole("button", { name: "Off" }));
    expect(useStore.getState().showHeatmap).toBe(false);
  });
});

describe("notChosen sentences", () => {
  it("reads naturally for every criterion", async () => {
    const { notChosen } = await import("./Results");
    expect(notChosen("B", { criterion: "travel_time", text: "" }, 3600 * 12 + 45 * 60)).toBe("just as safe, but 12h 45m slower than Route B.");
    expect(notChosen("B", { criterion: "no_travel_miles", text: "avoids No Travel conditions (0 mi vs 4 mi on Route A)" }, 0)).toMatch(/^Route B avoids/);
    expect(notChosen("B", { criterion: "severe_miles", text: "fewer Severe miles than Route A (0 vs 34)" }, 0)).toBe("Route B has fewer Severe miles than Route A (0 vs 34).");
  });
});

describe("review regressions", () => {
  it("typing into a chosen place edits it instead of wiping it", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ results: [] })));
    function Harness() {
      const [v, setV] = React.useState<import("../lib/types").Place | null>({ label: "Denver, CO", lat: 39.7, lon: -105 });
      return <PlaceInput label="Origin" dot="origin" value={v} onChange={setV} />;
    }
    render(<Harness />);
    const input = screen.getByRole("combobox");
    await userEvent.type(input, "x");
    expect(input).toHaveValue("Denver, COx");
  });

  it("cancelling before the analysis drops the partial plan", async () => {
    useStore.setState({
      status: "loading",
      plan: { ...useStore.getState().plan, routes: [route("A")], intervals: null },
    });
    act(() => useStore.getState().cancel());
    expect(useStore.getState().status).toBe("idle");
    expect(useStore.getState().plan.routes).toHaveLength(0);
  });

  it("a stream that ends without 'done' is reported, not shown as ready", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(ndjsonResponse(planEvents().slice(0, 3)));
    useStore.setState({ origin: { label: "a", lat: 1, lon: 1 }, destination: { label: "b", lat: 2, lon: 2 } });
    await act(() => useStore.getState().run());
    expect(useStore.getState().status).toBe("error");
    expect(useStore.getState().error).toMatch(/interrupted/);
  });
});

describe("PlaceInput: Enter then Tab away before results", () => {
  it("still selects the top result, and unresolved text shows a hint", async () => {
    let resolve!: (r: Response) => void;
    vi.spyOn(globalThis, "fetch").mockReturnValue(new Promise<Response>((r) => (resolve = r)));
    const onChange = vi.fn();
    render(
      <>
        <PlaceInput label="Origin" dot="origin" value={null} onChange={onChange} />
        <button>next</button>
      </>,
    );
    await userEvent.type(screen.getByRole("combobox"), "Salt Lake City{Enter}");
    await userEvent.tab(); // move on before the search answers
    await waitFor(() => expect(fetch).toHaveBeenCalled(), { timeout: 4000 });
    resolve(new Response(JSON.stringify({ results: [{ label: "Salt Lake City, UT", lat: 40.76, lon: -111.89 }] })));
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith({ label: "Salt Lake City, UT", lat: 40.76, lon: -111.89 }), { timeout: 4000 });
  });

  it("flags text that was never turned into a place", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ results: [] })));
    render(
      <>
        <PlaceInput label="Origin" dot="origin" value={null} onChange={vi.fn()} />
        <button>next</button>
      </>,
    );
    await userEvent.type(screen.getByRole("combobox"), "Nowhereville");
    await userEvent.tab();
    expect(await screen.findByText("Choose a place from the suggestions.", {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole("combobox")).toHaveAttribute("aria-invalid", "true");
  });
});
