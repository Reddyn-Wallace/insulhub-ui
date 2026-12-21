import { toNzDateKey } from "./reports/sales-installs-types";

export const statuses = ["pencilled", "booked", "confirmed"] as const;
export type BookingStatus = typeof statuses[number];
export type Booking = {
  status: BookingStatus;
  date?: string;
  confirmedBy?: string;
  confirmedAt?: string;
};
export type Planning = { status: BookingStatus; bookings?: Record<string, Booking> };
export type DisplayStatus = BookingStatus | "installed";

export function bookingKey(visitId?: string) {
  return visitId ? "visit:" + visitId : "job";
}

export function legacyStatus(value?: string): BookingStatus {
  return value === "confirmed" || value === "booked" ? "booked" : "pencilled";
}

// Old confirmations meant a date was arranged. Only a staff confirmation
// recorded for this particular date and visit can turn the badge green.
export function bookingFor(plan: Planning, date?: string | null, visitId?: string): Booking {
  const day = toNzDateKey(date);
  if (!day) return { status: "pencilled" };
  const saved = plan.bookings?.[bookingKey(visitId)];
  if (saved) return saved.date === day ? saved : { status: "pencilled" };
  if (visitId && (visitId.includes("@") || plan.bookings?.job)) return { status: "pencilled" };
  return { status: legacyStatus(plan.status) };
}

export const labels = { pencilled: "Pencilled", booked: "Booked", confirmed: "Confirmed", installed: "Installed" };
export const cards = {
  pencilled: "border-amber-200 border-l-amber-500 bg-amber-50",
  booked: "border-blue-200 border-l-blue-500 bg-blue-50",
  confirmed: "border-emerald-200 border-l-emerald-500 bg-white",
  installed: "border-emerald-300 border-l-emerald-800 bg-emerald-100",
};
export const badges = {
  pencilled: "bg-amber-100 text-amber-900 border-amber-300",
  booked: "bg-blue-100 text-blue-900 border-blue-300",
  confirmed: "bg-emerald-600 text-white border-emerald-600",
  installed: "bg-emerald-900 text-white border-emerald-900",
};
