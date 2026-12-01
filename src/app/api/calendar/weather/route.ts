import { NextRequest, NextResponse } from "next/server";
import { requireInsulhubAuth } from "@/lib/insulhub-auth";
import {
  summariseWorkdayRain, weatherLocationIds, weatherLocations,
  type CalendarWeather, type ForecastStep, type WeatherLocation,
} from "@/lib/calendar/weather";

type CachedForecast = {
  steps: ForecastStep[];
  updatedAt: string | null;
  lastModified: string | null;
  expires: number;
};

const cached = new Map<WeatherLocation, CachedForecast>();
const pending = new Map<WeatherLocation, Promise<CachedForecast>>();

async function refresh(location: WeatherLocation, previous?: CachedForecast): Promise<CachedForecast> {
  const { lat, lon } = weatherLocations[location];
  const url = new URL("https://api.met.no/weatherapi/locationforecast/2.0/compact");
  url.search = new URLSearchParams({ lat: String(lat), lon: String(lon) }).toString();
  const headers: Record<string, string> = {
    "User-Agent": "Insulhub/1.0 (+https://insulhub-ui.vercel.app)",
    Accept: "application/json",
  };
  if (previous?.lastModified) headers["If-Modified-Since"] = previous.lastModified;

  const response = await fetch(url, { headers, cache: "no-store", signal: AbortSignal.timeout(6000) });
  const expires = Math.max(Date.now(), Date.parse(response.headers.get("expires") ?? "") || Date.now() + 15 * 60_000);
  if (response.status === 304 && previous) return { ...previous, expires };
  if (!response.ok) throw new Error("Yr forecast unavailable");

  const data = await response.json();
  const steps = data.properties?.timeseries;
  if (!Array.isArray(steps) || !steps.length) throw new Error("Yr returned no forecast");
  const updatedAt = data.properties?.meta?.updated_at;
  return {
    steps,
    expires,
    lastModified: response.headers.get("last-modified"),
    updatedAt: typeof updatedAt === "string" && Number.isFinite(Date.parse(updatedAt)) ? updatedAt : null,
  };
}

function forecastFor(location: WeatherLocation) {
  const previous = cached.get(location);
  if (previous && previous.expires > Date.now()) return Promise.resolve(previous);
  const existing = pending.get(location);
  if (existing) return existing;
  const request = refresh(location, previous).then((forecast) => {
    cached.set(location, forecast);
    return forecast;
  }).finally(() => pending.delete(location));
  pending.set(location, request);
  return request;
}

export async function GET(request: NextRequest) {
  const authError = await requireInsulhubAuth(request);
  if (authError) return authError;

  const ids = weatherLocationIds(request.nextUrl.searchParams.get("locations") ?? "");
  if (!ids.length) return NextResponse.json({ error: "Choose a forecast location" }, { status: 400 });

  const now = Date.now();
  const results = await Promise.allSettled(ids.map(forecastFor));
  const forecasts: CalendarWeather = {};
  for (const [index, result] of results.entries()) {
    forecasts[ids[index]] = result.status === "fulfilled" ? {
      updatedAt: result.value.updatedAt,
      days: summariseWorkdayRain(result.value.steps, now),
    } : null;
  }
  return NextResponse.json({ forecasts }, { headers: { "Cache-Control": "private, no-store" } });
}
