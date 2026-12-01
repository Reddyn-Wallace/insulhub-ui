import { NextRequest, NextResponse } from "next/server";
import { afterEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/calendar/weather/route";
import { requireInsulhubAuth } from "@/lib/insulhub-auth";

vi.mock("@/lib/insulhub-auth", () => ({ requireInsulhubAuth: vi.fn() }));
const auth = vi.mocked(requireInsulhubAuth);
const request = (locations: string) => new NextRequest(`http://localhost/api/calendar/weather?locations=${locations}`);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("requires CRM auth and requests only configured weather points", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  auth.mockResolvedValueOnce(NextResponse.json(null, { status: 401 }));
  expect((await GET(request("wellington"))).status).toBe(401);
  auth.mockResolvedValue(null);
  expect((await GET(request("https://example.org"))).status).toBe(400);
  expect(fetch).not.toHaveBeenCalled();
});

it("caches a valid location independently and revalidates it after its expiry", async () => {
  auth.mockResolvedValue(null);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T18:00Z"));
  const fetch = vi.fn(async (url: URL) => {
    if (url.searchParams.get("lat") === "-40.95") return new Response(null, { status: 503 });
    return new Response(JSON.stringify({ properties: { timeseries: [
      { time: "2026-11-30T19:00Z", data: { next_1_hours: { details: { precipitation_amount: 1.5 } } } },
    ] } }), { headers: {
      Expires: "Mon, 30 Nov 2026 18:15:00 GMT",
      "Last-Modified": "Mon, 30 Nov 2026 17:45:00 GMT",
    } });
  });
  vi.stubGlobal("fetch", fetch);

  const first = await GET(request("paraparaumu,masterton,paraparaumu"));
  expect(await first.json()).toMatchObject({
    forecasts: { masterton: null, paraparaumu: { days: { "2026-12-01": { status: "rain" } } } },
  });
  await GET(request("paraparaumu"));
  expect(fetch).toHaveBeenCalledTimes(2);

  vi.setSystemTime(new Date("2026-11-30T18:16Z"));
  fetch.mockResolvedValueOnce(new Response(null, { status: 304 }));
  const revalidated = await GET(request("paraparaumu"));
  expect(fetch).toHaveBeenLastCalledWith(expect.any(URL), expect.objectContaining({
    headers: expect.objectContaining({ "If-Modified-Since": "Mon, 30 Nov 2026 17:45:00 GMT" }),
  }));
  expect(await revalidated.json()).toMatchObject({
    forecasts: { paraparaumu: { days: { "2026-12-01": { status: "rain" } } } },
  });
});
