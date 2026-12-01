import { describe, expect, it } from "vitest";
import { summariseWorkdayRain, weatherLocationForAddress, type ForecastStep } from "./weather";

function step(time: string, hours: 1 | 6, amount: number): ForecastStep {
  return { time, data: { [`next_${hours}_hours`]: { details: { precipitation_amount: amount } } } };
}

describe("installation calendar rain forecast", () => {
  it("includes 8 am and excludes 5 pm and overnight in NZ daylight time", () => {
    const result = summariseWorkdayRain([
      step("2026-11-30T18:00Z", 1, 2),
      step("2026-11-30T19:00Z", 1, 0.2),
      step("2026-11-30T20:00Z", 1, 0.5),
      step("2026-12-01T04:00Z", 1, 2),
      step("2026-12-01T13:00Z", 1, 3),
    ], Date.parse("2026-11-30T00:00Z"));
    expect(result).toEqual({
      "2026-12-01": { status: "rain", coveredHours: 2, windows: [{ startHour: 8, endHour: 10, coarse: false, partial: false, amountMm: 0.7 }] },
    });
  });

  it("handles the winter offset and labels partial six-hour blocks as possible rain", () => {
    const result = summariseWorkdayRain([
      step("2026-06-30T18:00Z", 6, 2),
      step("2026-07-01T00:00Z", 6, 0),
      step("2026-07-01T06:00Z", 6, 2),
    ], Date.parse("2026-06-30T00:00Z"));
    expect(result["2026-07-01"]).toEqual({
      status: "possible", coveredHours: 9, windows: [{ startHour: 8, endHour: 12, coarse: true, partial: true, amountMm: null }],
    });
    expect(result["2026-07-02"]).toBeUndefined();
  });

  it("reports rain somewhere in a coarse block entirely inside work hours", () => {
    const aligned = summariseWorkdayRain([step("2026-07-01T21:00Z", 6, 2)], Date.parse("2026-06-30T00:00Z"));
    expect(aligned["2026-07-02"]).toMatchObject({
      status: "rain", windows: [{ startHour: 9, endHour: 15, coarse: true, partial: false, amountMm: null }],
    });
  });

  it("prefers the hourly amount and ignores elapsed forecast hours", () => {
    const result = summariseWorkdayRain([
      step("2026-11-30T19:00Z", 1, 2),
      {
        time: "2026-11-30T20:00Z",
        data: { next_1_hours: { details: { precipitation_amount: 0 } }, next_6_hours: { details: { precipitation_amount: 2 } } },
      },
    ], Date.parse("2026-11-30T20:00Z"));
    expect(result["2026-12-01"]).toEqual({ status: "dry", coveredHours: 1, windows: [] });
  });

  it("chooses the job locality first and leaves unrecognised addresses unmatched", () => {
    expect(weatherLocationForAddress({ suburb: "Paraparaumu Beach", city: "Wellington" })).toBe("paraparaumu");
    expect(weatherLocationForAddress({ city: "Upper Hutt City 5018" })).toBe("upperHutt");
    expect(weatherLocationForAddress({ city: "Ōtaki" })).toBe("otaki");
    expect(weatherLocationForAddress({ suburb: "Kuripuni", city: "Wairarapa" })).toBe("masterton");
    expect(weatherLocationForAddress({ city: "Dunedin" })).toBeUndefined();
  });
});
