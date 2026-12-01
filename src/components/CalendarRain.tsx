import { weatherLocations, type CalendarWeather, type RainStatus, type WeatherLocation } from "@/lib/calendar/weather";

export type WeatherDay = {
  key: string;
  locations: WeatherLocation[];
  unknownLocation: boolean;
};

function rainHour(hour: number) {
  return `${hour % 12 || 12} ${hour < 12 ? "am" : "pm"}`;
}

const amountFormat = new Intl.NumberFormat("en-NZ", { maximumFractionDigits: 2 });

const updatedFormat = new Intl.DateTimeFormat("en-NZ", { timeZone: "Pacific/Auckland", dateStyle: "short", timeStyle: "short" });

const badgeText: Record<RainStatus, string> = {
  rain: "Rain forecast",
  possible: "Possible rain",
  dry: "No rain forecast",
};

export function CalendarRainBadge({ day, forecasts, onClick }: {
  day: WeatherDay;
  forecasts: CalendarWeather | null;
  onClick: () => void;
}) {
  if (!forecasts && !day.unknownLocation) return null;
  const statuses = day.locations.map((id) => forecasts?.[id]?.days[day.key]?.status);
  const status = statuses.includes("rain") ? "rain" : statuses.includes("possible") ? "possible" : null;
  const unavailable = day.unknownLocation || day.locations.some((id) => forecasts?.[id] === null);
  if (!status && !unavailable) return null;

  return (
    <button type="button" onClick={onClick} aria-haspopup="dialog"
      className={`mb-2 rounded-full px-2 py-1 text-left text-[11px] font-semibold ${status ? "bg-amber-100 text-amber-900" : "bg-gray-100 text-gray-700"}`}>
      {status ? badgeText[status] : "Forecast unavailable"}
    </button>
  );
}

export function CalendarRainDetails({ day, forecasts }: { day: WeatherDay; forecasts: CalendarWeather }) {
  return (
    <div className="mx-auto max-w-2xl space-y-3">
      <p className="text-sm text-gray-600">8 am–5 pm New Zealand time</p>
      {day.locations.map((id) => {
        const forecast = forecasts[id];
        const rain = forecast?.days[day.key];
        const name = weatherLocations[id].name;
        return (
          <div key={id} className="rounded-xl border border-gray-200 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <h3 className="font-semibold text-gray-900">{name}</h3>
              <a href={`https://www.yr.no/en/search?q=${encodeURIComponent(name + ", New Zealand")}`}
                target="_blank" rel="noopener noreferrer" className="text-sm text-gray-700 underline" aria-label={`Open in Yr for ${name}`}>
                Open in Yr
              </a>
            </div>
            <div className="text-sm text-gray-700">
              {rain ? (rain.status === "dry" && rain.coveredHours < 9 ? "No rain in available forecast hours" : badgeText[rain.status]) : "Forecast unavailable"}
            </div>
            {rain?.windows.map((window) => (
              <div key={window.startHour} className="text-sm text-gray-700">
                {window.partial ? "Possible rain sometime between " : window.coarse ? "Rain sometime between " : ""}
                {rainHour(window.startHour)}{window.coarse ? " and " : "–"}{rainHour(window.endHour)}
                {window.amountMm !== null && ` · ${amountFormat.format(window.amountMm)} mm`}
              </div>
            ))}
            {forecast?.updatedAt && (
              <div className="mt-1 text-xs text-gray-500">
                Updated {updatedFormat.format(new Date(forecast.updatedAt))}
              </div>
            )}
          </div>
        );
      })}
      {day.unknownLocation && <p className="text-sm text-gray-600">At least one job address couldn’t be matched to a forecast location.</p>}
      <p className="text-xs text-gray-500">
        Forecast from MET Norway via Yr. Summarised for work hours.{" "}
        <a href="https://creativecommons.org/licenses/by/4.0/" className="underline">CC BY 4.0</a>
      </p>
    </div>
  );
}
