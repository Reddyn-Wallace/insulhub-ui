// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import DepositPaymentBadge from "@/components/DepositPaymentBadge";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("shows part-paid and the remaining Xero balance", async () => {
  const fetcher = vi.fn(async () => Response.json({ status: "part-paid", amountDue: 75, currency: "NZD" }));
  vi.stubGlobal("fetch", fetcher);
  render(<DepositPaymentBadge jobId="job123" token="session" />);
  expect(screen.getByRole("status").textContent).toBe("Checking Xero…");
  await screen.findByText("Part-paid · $75.00 owing");
  expect(fetcher).toHaveBeenCalledWith("/api/finance/jobs/job123/deposit-payment", expect.objectContaining({
    cache: "no-store", headers: { "x-access-token": "session" },
  }));
});
it("shows a neutral fallback if the viewer cannot access the finance connection", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Restricted" }, { status: 403 })));
  render(<DepositPaymentBadge jobId="job123" token="session" />);
  await screen.findByText("Check in Xero");
});
it("does not show the previous job’s payment result during a new lookup", async () => {
  let finish: (r: Response) => void = () => {};
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce(Response.json({ status: "paid" }))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; })));
  const ui = render(<DepositPaymentBadge jobId="job1" token="session" />);
  await screen.findByText("Paid in Xero");
  ui.rerender(<DepositPaymentBadge jobId="job2" token="session" />);
  expect(screen.getByRole("status").textContent).toBe("Checking Xero…");
  finish(Response.json({ status: "not-linked" }));
  await screen.findByText("No invoice linked");
});
