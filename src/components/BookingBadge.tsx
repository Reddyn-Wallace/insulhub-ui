import { badges, labels, statuses, type Booking, type DisplayStatus } from "@/lib/booking";

export function BookingBadge({status, label}: {status: DisplayStatus; label?: string}) {
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-bold normal-case tracking-normal ${badges[status]}`}>
    {status === "installed" && <span aria-hidden="true" className="mr-1">✓</span>}{label || labels[status]}
  </span>;
}

export function Confirmation({booking}: {booking: Booking}) {
  if (booking.status !== "confirmed" || !booking.confirmedAt) return null;
  return <p className="text-xs text-emerald-900">Confirmed by {booking.confirmedBy} · {new Date(booking.confirmedAt).toLocaleString("en-NZ", {timeZone:"Pacific/Auckland", dateStyle:"medium", timeStyle:"short"})}</p>;
}

export function BookingFilter({value, onChange}: {value: DisplayStatus | ""; onChange: (s: DisplayStatus | "") => void}) {
  return <div role="group" aria-label="Filter by installation status" className="flex flex-wrap items-center gap-1.5 pt-2">
    {(["", ...statuses, "installed"] as const).map(s =>
      <button key={s} aria-label={s ? "Filter by " + labels[s] : "All installations"} type="button" aria-pressed={value === s} onClick={() => onChange(value === s ? "" : s)}
        className={`rounded-full text-xs font-semibold ${value === s ? "ring-2 ring-slate-700 ring-offset-1" : ""}`}>
        {s ? <BookingBadge status={s}/> : <span className="inline-block rounded-full border border-gray-300 px-2 py-0.5">All</span>}
      </button>)}
  </div>;
}
