import { badges, labels, type Booking, type DisplayStatus } from "@/lib/booking";

export function BookingBadge({status, label}: {status: DisplayStatus; label?: string}) {
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-bold normal-case tracking-normal ${badges[status]}`}>
    {status === "installed" && <span aria-hidden="true" className="mr-1">✓</span>}{label || labels[status]}
  </span>;
}

export function Confirmation({booking}: {booking: Booking}) {
  if (booking.status !== "confirmed" || !booking.confirmedAt) return null;
  return <p className="text-xs text-emerald-900">Confirmed by {booking.confirmedBy} · {new Date(booking.confirmedAt).toLocaleString("en-NZ", {timeZone:"Pacific/Auckland", dateStyle:"medium", timeStyle:"short"})}</p>;
}
