import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ owner: vi.fn(), xero: vi.fn() }));
vi.mock("./access", () => ({ requireFinanceOwner: mocks.owner }));
vi.mock("./xero-oauth", () => ({ withXeroAccess: mocks.xero }));
import { GET } from "../../app/api/finance/jobs/[id]/deposit-payment/route";
import { FinanceError } from "./errors";
const jobId = "a".repeat(24);
const invoiceId = "af8764c1-2fe7-46f8-8447-09a01e679122";
const invoice = { InvoiceID: invoiceId, InvoiceNumber: "TEST-DEPOSIT-100", Type: "ACCREC", Status: "AUTHORISED", AmountPaid: 0, AmountDue: 1250.00, AmountCredited: 0, CurrencyCode: "NZD" };
const fetcher = vi.fn<typeof fetch>();
const job = (depositInvoice: object | null) => Response.json({ data: { job: { _id: jobId, depositInvoice } } });
const get = () => GET(new NextRequest("https://insulhub-ui.vercel.app/api/finance/jobs/" + jobId + "/deposit-payment"), { params: Promise.resolve({ id: jobId }) });
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetcher);
  mocks.owner.mockResolvedValue({ userId: "owner", token: "crm-token" });
  mocks.xero.mockImplementation((_owner, op) => op("xero-token", "wellington"));
});
it("reads the canonical Xero ID and returns only an unpaid amount, uncached", async () => {
  fetcher.mockResolvedValueOnce(job({ xeroInvoiceId: invoiceId })).mockResolvedValueOnce(Response.json({ Invoices: [invoice] }));
  const res = await get();
  expect(await res.json()).toEqual({ status: "unpaid", amountDue: 1250.00, currency: "NZD" });
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(mocks.xero.mock.calls[0][0]).toBe("owner");
  expect(fetcher.mock.calls[1][0]).toBe("https://api.xero.com/api.xro/2.0/Invoices/" + invoiceId);
  expect(fetcher.mock.calls[1][1]?.method).toBeUndefined();
});
it.each([
  ["paid", { Status: "PAID", AmountDue: 0, AmountPaid: 525.00 }, { status: "paid" }],
  ["part-paid", { AmountDue: 75, AmountPaid: 25 }, { status: "part-paid", amountDue: 75, currency: "NZD" }],
  ["credited", { Status: "PAID", AmountDue: 0, AmountPaid: 0, AmountCredited: 100 }, { status: "settled" }],
  ["voided", { Status: "VOIDED", AmountDue: 0 }, { status: "voided" }],
  ["draft", { Status: "DRAFT", AmountDue: 20 }, { status: "not-approved" }],
  ["inconsistent", { Status: "PAID", AmountDue: 20, AmountPaid: 5 }, { status: "part-paid", amountDue: 20, currency: "NZD" }],
  ["invalid amount", { AmountDue: null }, { status: "unavailable" }],
])("reports %s without equating a link or credit with payment", async (_name, fields, expected) => {
  fetcher.mockResolvedValueOnce(job({ xeroInvoiceId: invoiceId })).mockResolvedValueOnce(Response.json({ Invoices: [{ ...invoice, ...fields }] }));
  expect(await (await get()).json()).toEqual(expected);
});
it("falls back to exactly the CRM invoice number if no Xero ID exists", async () => {
  fetcher.mockResolvedValueOnce(job({ xeroInvoiceId: null })).mockResolvedValueOnce(job({ xeroInvoiceNumber: "TEST-DEPOSIT-100" })).mockResolvedValueOnce(Response.json({ Invoices: [invoice] }));
  expect((await (await get()).json()).status).toBe("unpaid");
  expect(new URL(String(fetcher.mock.calls[2][0])).searchParams.get("where")).toBe('Type=="ACCREC" AND InvoiceNumber=="TEST-DEPOSIT-100"');
});
it("does not read Xero without a link", async () => {
  fetcher.mockResolvedValueOnce(job(null));
  expect(await (await get()).json()).toEqual({ status: "not-linked" });
  expect(mocks.xero).not.toHaveBeenCalled();
});
it("does not accept a different invoice returned by Xero", async () => {
  fetcher.mockResolvedValueOnce(job({ xeroInvoiceId: invoiceId })).mockResolvedValueOnce(Response.json({ Invoices: [{ ...invoice, InvoiceID: "unexpected" }] }));
  expect(await (await get()).json()).toEqual({ status: "unavailable" });
});
it("denies a non-owner before accessing the job or Xero", async () => {
  mocks.owner.mockRejectedValue(new FinanceError(403, "Restricted"));
  expect((await get()).status).toBe(403);
  expect(fetcher).not.toHaveBeenCalled();
  expect(mocks.xero).not.toHaveBeenCalled();
});
it("never returns paid if the finance connection is unavailable", async () => {
  fetcher.mockResolvedValueOnce(job({ xeroInvoiceId: invoiceId }));
  mocks.xero.mockRejectedValue(new Error("Connection failed"));
  expect((await get()).status).toBe(503);
});
