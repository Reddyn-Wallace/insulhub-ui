// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CalendarRainBadge, CalendarRainDetails, type WeatherDay } from "@/components/CalendarRain";
import type { CalendarWeather } from "./weather";

it("flags a day once and shows the different forecasts and links for its job locations", () => {
  const key = "2026-12-01";
  const day: WeatherDay = { key, locations: ["paraparaumu", "lowerHutt"], unknownLocation: false };
  const forecasts: CalendarWeather = {
    paraparaumu: { updatedAt: null, days: { [key]: { status: "rain", windows: [{ startHour: 11, endHour: 14, coarse: false, partial: false, amountMm: 2 }], coveredHours: 9 } } },
    lowerHutt: { updatedAt: null, days: { [key]: { status: "dry", windows: [], coveredHours: 9 } } },
  };
  const open = vi.fn();
  const view = render(<CalendarRainBadge day={day} forecasts={forecasts} onClick={open} />);
  fireEvent.click(screen.getByRole("button", { name: "Rain forecast" }));
  expect(open).toHaveBeenCalledOnce();

  view.rerender(<CalendarRainDetails day={day} forecasts={forecasts} />);
  expect(screen.getByText("11 am–2 pm · 2 mm")).toBeTruthy();
  expect(screen.getByText("No rain forecast")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Open in Yr for Lower Hutt" }).getAttribute("href")).toContain("Lower%20Hutt");
  view.unmount();
});

it("shows an unavailable forecast when a booked location failed to load", () => {
  const view = render(<CalendarRainBadge
    day={{ key: "2026-12-01", locations: ["masterton"], unknownLocation: false }}
    forecasts={{ masterton: null }} onClick={() => {}} />);
  expect(screen.getByRole("button", { name: "Forecast unavailable" })).toBeTruthy();
  view.unmount();
});
