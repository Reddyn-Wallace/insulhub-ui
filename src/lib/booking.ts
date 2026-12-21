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
  pencilled: "border-yellow-300 border-l-[#E4B300] bg-[#FFF9DC]",
  booked: "border-orange-200 border-l-[#E85D04] bg-[#FFE8D6]",
  confirmed: "border-[#B6D3BC] border-l-[#448157] bg-[#EDF5EF]",
  installed: "border-[#A3C3AD] border-l-[#24543B] bg-[#D2E4D8]",
};
export const badges = {
  pencilled: "bg-[#FFEF9F] text-[#654900] border-[#E4B300]",
  booked: "bg-[#E85D04] text-[#271000] border-[#CE5000]",
  confirmed: "bg-white text-[#285F39] border-[#448157]",
  installed: "bg-[#24543B] text-white border-[#24543B]",
};
