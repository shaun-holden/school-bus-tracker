/**
 * Q431: unit tests for client helpers no test imported before:
 * client/src/lib/authUtils.ts, distanceUtils.ts and utils.ts.
 * Pure imports, no DB, no network (fetch is stubbed for the geocoder).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { isUnauthorizedError } from "../client/src/lib/authUtils";
import {
  calculateRouteDuration,
  calculateRouteFromStops,
  formatDuration,
  geocodeAddress,
  type Coordinates,
} from "../client/src/lib/distanceUtils";
import { cn } from "../client/src/lib/utils";

describe("Q431 authUtils.isUnauthorizedError", () => {
  it("true for the query client's 401 message", () => {
    expect(isUnauthorizedError(new Error("401: Unauthorized"))).toBe(true);
    expect(isUnauthorizedError(new Error('401: {"message":"Unauthorized"}'))).toBe(true);
  });

  it("false for other statuses, a bare word, or a 401 not at the start", () => {
    expect(isUnauthorizedError(new Error("403: Unauthorized"))).toBe(false);
    expect(isUnauthorizedError(new Error("500: Internal error"))).toBe(false);
    expect(isUnauthorizedError(new Error("Unauthorized"))).toBe(false);
    expect(isUnauthorizedError(new Error(" 401: Unauthorized"))).toBe(false);
    expect(isUnauthorizedError(new Error("401: Forbidden"))).toBe(false);
    expect(isUnauthorizedError(new Error(""))).toBe(false);
  });
});

// One degree along the equator: 6371 km * π / 180 = 111.19 km → 222.39 min at 30 km/h.
const EQ0: Coordinates = { lat: 0, lng: 0 };
const EQ1: Coordinates = { lat: 0, lng: 1 };
const EQ2: Coordinates = { lat: 0, lng: 2 };
// Known pair: Paris to London, about 343.5 km great-circle (R = 6371 km) → ~687 min.
const PARIS: Coordinates = { lat: 48.8566, lng: 2.3522 };
const LONDON: Coordinates = { lat: 51.5074, lng: -0.1278 };

describe("Q431 distanceUtils.calculateRouteDuration", () => {
  it("0 for no points or one point", () => {
    expect(calculateRouteDuration([])).toBe(0);
    expect(calculateRouteDuration([EQ0])).toBe(0);
  });

  it("0 for two identical points (no distance, no middle stop)", () => {
    expect(calculateRouteDuration([PARIS, PARIS])).toBe(0);
  });

  it("one degree on the equator at 30 km/h → 222 min (rounded)", () => {
    expect(calculateRouteDuration([EQ0, EQ1])).toBe(222);
  });

  it("adds 2 min per middle stop: two degrees with one middle stop → 447", () => {
    // 2 × 222.39 = 444.78, + 2 = 446.78 → 447
    expect(calculateRouteDuration([EQ0, EQ1, EQ2])).toBe(447);
  });

  it("known pair Paris → London within ±1 min of 687 (about 343.5 km)", () => {
    const d = calculateRouteDuration([PARIS, LONDON]);
    expect(Math.abs(d - 687)).toBeLessThanOrEqual(1);
  });

  it("is symmetric and sums the legs in order", () => {
    expect(calculateRouteDuration([LONDON, PARIS])).toBe(calculateRouteDuration([PARIS, LONDON]));
    // Out and back = two legs + 2 min for the middle stop.
    const oneWay = (343.5 / 30) * 60;
    expect(Math.abs(calculateRouteDuration([PARIS, LONDON, PARIS]) - (2 * oneWay + 2))).toBeLessThanOrEqual(2);
  });

  it("very long distances stay finite (antipodes, half the Earth)", () => {
    // π × 6371 = 20015 km → 40030 min.
    const d = calculateRouteDuration([{ lat: 0, lng: 0 }, { lat: 0, lng: 180 }]);
    expect(Number.isFinite(d)).toBe(true);
    expect(Math.abs(d - 40030)).toBeLessThanOrEqual(1);
  });
});

describe("Q431 distanceUtils.formatDuration", () => {
  it('0 or negative → "0 min"', () => {
    expect(formatDuration(0)).toBe("0 min");
    expect(formatDuration(-5)).toBe("0 min");
  });

  it("under an hour → minutes", () => {
    expect(formatDuration(1)).toBe("1 min");
    expect(formatDuration(59)).toBe("59 min");
  });

  it("whole hours → hours only; hours and minutes → both", () => {
    expect(formatDuration(60)).toBe("1h");
    expect(formatDuration(61)).toBe("1h 1m");
    expect(formatDuration(90)).toBe("1h 30m");
    expect(formatDuration(125)).toBe("2h 5m");
    expect(formatDuration(6000)).toBe("100h");
  });
});

describe("Q431 distanceUtils.geocodeAddress (fetch stubbed)", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const reply = (body: unknown) => ({ json: async () => body });

  it("cleans the address, calls Nominatim once with a User-Agent, and parses lat/lon", async () => {
    fetchMock.mockResolvedValue(reply([{ lat: "33.95", lon: "-84.14" }]));
    const coords = await geocodeAddress("1 Main St\nDuluthGA30096");
    expect(coords).toEqual({ lat: 33.95, lng: -84.14 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toContain("https://nominatim.openstreetmap.org/search?format=json&q=");
    expect(url).toContain("&limit=1");
    expect(decodeURIComponent(String(url))).toContain("q=1 Main St, Duluth, GA 30096&");
    expect(init.headers["User-Agent"]).toBe("SchoolBusTracker/1.0");
  });

  it("splits a zip glued to a state (30096GA) and strips carriage returns", async () => {
    fetchMock.mockResolvedValue(reply([{ lat: "1", lon: "2" }]));
    await geocodeAddress("Duluth 30096GA\r\n");
    expect(decodeURIComponent(String(fetchMock.mock.calls[0][0]))).toContain("q=Duluth 30096, GA,&");
  });

  it("null when there are no results", async () => {
    fetchMock.mockResolvedValue(reply([]));
    expect(await geocodeAddress("Nowhere")).toBeNull();
  });

  it("null when fetch fails or the body isn't JSON", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(await geocodeAddress("Anywhere")).toBeNull();
    fetchMock.mockResolvedValueOnce({ json: async () => { throw new Error("bad json"); } });
    expect(await geocodeAddress("Anywhere")).toBeNull();
  });
});

describe("Q431 distanceUtils.calculateRouteFromStops", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses stored coordinates without any fetch, sorted by order", async () => {
    const d = await calculateRouteFromStops([
      { address: "b", order: 2, latitude: 0.5, longitude: 2 },
      { address: "a", order: 1, latitude: 0.5, longitude: 1 },
      { address: "c", order: 3, latitude: 0.5, longitude: 3 },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(d).toBe(calculateRouteDuration([
      { lat: 0.5, lng: 1 }, { lat: 0.5, lng: 2 }, { lat: 0.5, lng: 3 },
    ]));
  });

  it("0 with fewer than 2 usable points (empty list; one stop; a stop that doesn't geocode)", async () => {
    expect(await calculateRouteFromStops([])).toBe(0);
    expect(await calculateRouteFromStops([{ address: "a", latitude: 1, longitude: 1 }])).toBe(0);
    fetchMock.mockResolvedValue({ json: async () => [] });
    expect(await calculateRouteFromStops([{ address: "x", order: 0 }, { address: "a", order: 1, latitude: 1, longitude: 1 }])).toBe(0);
  });

  it("geocodes a stop without coordinates (the first needs no wait)", async () => {
    fetchMock.mockResolvedValue({ json: async () => [{ lat: "0", lon: "0" }] });
    const d = await calculateRouteFromStops([
      { address: "has coords", order: 1, latitude: 1e-9, longitude: 1 },
      { address: "first stop", order: 0 },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(d).toBe(calculateRouteDuration([{ lat: 0, lng: 0 }, { lat: 1e-9, lng: 1 }]));
  });

  it("waits 1.1 s before each later geocode (Nominatim's 1 request a second)", async () => {
    vi.useFakeTimers();
    fetchMock
      .mockResolvedValueOnce({ json: async () => [{ lat: "0", lon: "0" }] })
      .mockResolvedValueOnce({ json: async () => [{ lat: "0", lon: "1" }] });
    const done = calculateRouteFromStops([{ address: "one", order: 0 }, { address: "two", order: 1 }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1099);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await done).toBe(222);
  });

  // Q438 (was the Q431 todo): 0 is a real coordinate.
  it("calculateRouteFromStops: a stop stored at latitude 0 / longitude 0 uses those coordinates, no geocode (red if the truthiness check comes back)", async () => {
    const d = await calculateRouteFromStops([
      { address: "origin", order: 0, latitude: 0, longitude: 0 },
      { address: "east", order: 1, latitude: 0, longitude: 1 },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(d).toBe(222);
  });

  it('Q438: a coordinate of "0" (a decimal column as a string) is used, no geocode', async () => {
    const d = await calculateRouteFromStops([
      { address: "origin", order: 0, latitude: "0", longitude: "0" },
      { address: "east", order: 1, latitude: "0", longitude: "1" },
    ]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(d).toBe(222);
  });

  it("Q438: a null coordinate is missing: the stop is geocoded", async () => {
    fetchMock.mockResolvedValue({ json: async () => [{ lat: "0", lon: "0" }] });
    const d = await calculateRouteFromStops([
      { address: "first stop", order: 0, latitude: null, longitude: 5 },
      { address: "has coords", order: 1, latitude: 0, longitude: 1 },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(d).toBe(222);
  });

  it('Q438: an empty-string coordinate is missing: the stop is geocoded (red if "" counts as 0)', async () => {
    fetchMock.mockResolvedValue({ json: async () => [{ lat: "0", lon: "0" }] });
    const d = await calculateRouteFromStops([
      { address: "first stop", order: 0, latitude: "", longitude: "" },
      { address: "has coords", order: 1, latitude: 0, longitude: 1 },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(d).toBe(222);
  });
});

describe("Q431 utils.cn", () => {
  it("joins classes and drops falsy values", () => {
    expect(cn("a", false && "b", undefined, null, "c")).toBe("a c");
    expect(cn({ x: true, y: false }, ["z"])).toBe("x z");
    expect(cn()).toBe("");
  });

  it("the later Tailwind class wins a conflict (tailwind-merge)", () => {
    expect(cn("p-2", "p-4")).toBe("p-4");
    expect(cn("text-sm text-gray-500", "text-lg")).toBe("text-gray-500 text-lg");
    expect(cn("flex", "flex-wrap")).toBe("flex flex-wrap");
  });
});
