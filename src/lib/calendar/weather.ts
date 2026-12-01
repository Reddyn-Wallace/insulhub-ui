import { calendarDay } from "./dates";

const HOUR = 60 * 60 * 1000;
const localHour = new Intl.DateTimeFormat("en-NZ", {
  timeZone: "Pacific/Auckland",
  hour: "2-digit",
  hourCycle: "h23",
});

export const weatherLocations = {
  wellington: { name: "Wellington", lat: -41.29, lon: 174.78, aliases: ["wellington", "karori", "highbury", "brooklyn", "miramar", "kilbirnie", "newtown", "johnsonville", "tawa", "island bay", "khandallah", "ngaio"] },
  porirua: { name: "Porirua", lat: -41.13, lon: 174.84, aliases: ["porirua", "titahi bay", "whitby", "plimmerton", "paremata", "pāuatahanui"] },
  lowerHutt: { name: "Lower Hutt", lat: -41.21, lon: 174.91, aliases: ["lower hutt", "hutt", "petone", "woburn", "naenae", "waiwhetu", "taita", "stokes valley", "wainuiomata", "eastbourne", "belmont"] },
  upperHutt: { name: "Upper Hutt", lat: -41.13, lon: 175.05, aliases: ["upper hutt", "silverstream", "trentham", "heretaunga", "totara park", "te mārua"] },
  paraparaumu: { name: "Paraparaumu", lat: -40.92, lon: 175.01, aliases: ["kāpiti", "kapiti coast", "kāpiti coast district", "paraparaumu", "paraparaumu beach", "raumati beach", "raumati south", "paekākāriki", "waikanae", "waikanae beach", "pēka peka", "te horo"] },
  otaki: { name: "Ōtaki", lat: -40.75, lon: 175.15, aliases: ["ōtaki", "ōtaki beach"] },
  masterton: { name: "Masterton", lat: -40.95, lon: 175.66, aliases: ["masterton", "wairarapa", "solway", "kuripuni", "lansdowne", "mauriceville", "castlepoint", "tinui"] },
  carterton: { name: "Carterton", lat: -41.02, lon: 175.53, aliases: ["carterton", "dalefield", "gladstone", "pōnātahi"] },
  featherston: { name: "Featherston", lat: -41.12, lon: 175.33, aliases: ["featherston", "greytown", "south wairarapa", "tauherenikau"] },
  martinborough: { name: "Martinborough", lat: -41.22, lon: 175.46, aliases: ["martinborough", "pirinoa", "cape palliser", "lake ferry"] },
};

export type WeatherLocation = keyof typeof weatherLocations;

function normalisePlace(value?: string | null) {
  return (value ?? "").normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase()
    .replace(/\b(?:new zealand|nz|city|district|\d{4})\b/g, " ").replace(/[^a-z]+/g, " ").trim();
}

const locationsByPlace = new Map(
  (Object.keys(weatherLocations) as WeatherLocation[]).flatMap((id) =>
    weatherLocations[id].aliases.map((alias) => [normalisePlace(alias), id] as const),
  ),
);

export function weatherLocationForAddress(address?: { suburb?: string | null; city?: string | null } | null) {
  return locationsByPlace.get(normalisePlace(address?.suburb)) ?? locationsByPlace.get(normalisePlace(address?.city));
}

export function weatherLocationIds(value: string) {
  const requested = new Set(value.split(","));
  return (Object.keys(weatherLocations) as WeatherLocation[]).filter((id) => requested.has(id));
}

export type RainStatus = "rain" | "possible" | "dry";
export type RainWindow = { startHour: number; endHour: number; coarse: boolean; partial: boolean; amountMm: number | null };
export type DailyRain = { status: RainStatus; windows: RainWindow[]; coveredHours: number };
export type LocationForecast = { updatedAt: string | null; days: Record<string, DailyRain> };
export type CalendarWeather = Partial<Record<WeatherLocation, LocationForecast | null>>;

type Precipitation = { details?: { precipitation_amount?: number } };

export type ForecastStep = {
  time: string;
  data?: { next_1_hours?: Precipitation; next_6_hours?: Precipitation };
};

export function summariseWorkdayRain(steps: ForecastStep[], from: number): Record<string, DailyRain> {
  const daily = new Map<string, { hours: Set<number>; windows: RainWindow[] }>();

  for (const step of steps) {
    const start = Date.parse(step.time);
    const hourly = step.data?.next_1_hours?.details?.precipitation_amount;
    const amount = hourly ?? step.data?.next_6_hours?.details?.precipitation_amount;
    if (!Number.isFinite(start) || typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) continue;

    const duration = hourly == null ? 6 : 1;
    const end = start + duration * HOUR;
    if (end <= from) continue;

    const workHours: number[] = [];
    let key = "";
    for (let time = start; time < end; time += HOUR) {
      const hour = Number(localHour.format(time));
      if (hour < 8 || hour >= 17) continue;
      key = calendarDay(new Date(time).toISOString());
      if (time + HOUR > from) workHours.push(hour);
    }
    if (!workHours.length) continue;

    const day = daily.get(key) ?? { hours: new Set<number>(), windows: [] };
    workHours.forEach((hour) => day.hours.add(hour));
    if (amount > 0) {
      day.windows.push({
        startHour: workHours[0],
        endHour: workHours[workHours.length - 1] + 1,
        coarse: duration === 6,
        partial: workHours.length !== duration,
        amountMm: duration === 1 ? amount : null,
      });
    }
    daily.set(key, day);
  }

  return Object.fromEntries(Array.from(daily, ([key, day]) => {
    const windows: RainWindow[] = [];
    for (const current of day.windows.sort((a, b) => a.startHour - b.startHour)) {
      const previous = windows.at(-1);
      if (previous && !previous.coarse && !current.coarse && previous.endHour === current.startHour) {
        previous.endHour = current.endHour;
        previous.amountMm = (previous.amountMm ?? 0) + (current.amountMm ?? 0);
      } else {
        windows.push(current);
      }
    }
    const status = windows.some((window) => !window.partial) ? "rain" : windows.length ? "possible" : "dry";
    return [key, { status, windows, coveredHours: day.hours.size }];
  }));
}
