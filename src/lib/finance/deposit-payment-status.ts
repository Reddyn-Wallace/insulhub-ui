export type DepositPaymentStatus =
  | { status: "unpaid" | "part-paid"; amountDue: number; currency: string }
  | { status: "paid" | "settled" | "voided" | "not-approved" | "not-linked" | "unavailable" };

function amount(value: unknown): number | null {
  if (typeof value !== "number" && (typeof value !== "string" || !/^\d+(?:\.\d+)?$/.test(value))) return null;
  const result = Number(value);
  return Number.isFinite(result) && result >= 0 ? result : null;
}

export function classifyDeposit(invoice: Record<string, unknown>): DepositPaymentStatus {
  const status = invoice.Status;
  if (status === "DELETED" || status === "VOIDED") return { status: "voided" };
  if (status === "DRAFT" || status === "SUBMITTED") return { status: "not-approved" };
  if (status !== "AUTHORISED" && status !== "PAID") return { status: "unavailable" };

  const due = amount(invoice.AmountDue);
  const paid = amount(invoice.AmountPaid);
  const currency = invoice.CurrencyCode;
  if (due === null || paid === null || typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency))
    return { status: "unavailable" };

  if (due > 0) return { status: paid > 0 ? "part-paid" : "unpaid", amountDue: due, currency };
  if (status !== "PAID") return { status: "unavailable" };
  const credited = amount(invoice.AmountCredited);
  if (credited === null) return { status: "unavailable" };
  return { status: paid > 0 && credited === 0 ? "paid" : "settled" };
}
