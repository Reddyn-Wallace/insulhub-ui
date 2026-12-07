"use client";

import React, { useEffect, useState } from "react";
import type { DepositPaymentStatus } from "@/lib/finance/deposit-payment-status";

type Props = { jobId: string; token: string };

function DepositLookup({ jobId, token }: Props) {
  const [payment, setPayment] = useState<DepositPaymentStatus | null>(null);
  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    fetch(`/api/finance/jobs/${encodeURIComponent(jobId)}/deposit-payment`, {
      headers: { "x-access-token": token },
      cache: "no-store",
      signal: controller.signal,
    }).then(async (response) => {
      const value = response.ok ? await response.json() : { status: "unavailable" };
      if (!controller.signal.aborted) setPayment(value ?? { status: "unavailable" });
    }).catch(() => {
      if (!controller.signal.aborted) setPayment({ status: "unavailable" });
    });
    return () => controller.abort();
  }, [jobId, token]);

  let label = payment || !token ? "Check in Xero" : "Checking Xero…";
  let tone = "bg-gray-100 text-gray-700";
  switch (payment?.status) {
    case "paid":
      label = "Paid in Xero";
      tone = "bg-emerald-100 text-emerald-700";
      break;
    case "settled":
      label = "No balance owing";
      break;
    case "unpaid":
    case "part-paid":
      if (Number.isFinite(payment.amountDue) && /^[A-Z]{3}$/.test(payment.currency)) {
        const balance = new Intl.NumberFormat("en-NZ", { style: "currency", currency: payment.currency }).format(payment.amountDue);
        label = `${payment.status === "unpaid" ? "Unpaid" : "Part-paid"} · ${balance} owing`;
        tone = "bg-amber-100 text-amber-800";
      }
      break;
    case "not-linked":
      label = "No invoice linked";
      break;
    case "voided":
      label = "Voided or deleted in Xero";
      tone = "bg-amber-100 text-amber-800";
      break;
    case "not-approved":
      label = "Not approved in Xero";
      break;
  }

  return <span role="status" className={`text-xs font-semibold px-3 py-1 rounded-full ${tone}`}>{label}</span>;
}

export default function DepositPaymentBadge(props: Props) {
  return <DepositLookup key={`${props.jobId}:${props.token}`} {...props} />;
}
