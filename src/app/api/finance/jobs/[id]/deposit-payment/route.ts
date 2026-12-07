import type { NextRequest } from "next/server";
import { requireFinanceOwner } from "@/lib/finance/access";
import { FinanceError, financeError, financeJson, safeFetch } from "@/lib/finance/errors";
import { withXeroAccess } from "@/lib/finance/xero-oauth";
import { classifyDeposit } from "@/lib/finance/deposit-payment-status";

export const maxDuration = 60;
type Context = { params: Promise<{ id: string }> };
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const invoiceNumber = /^[a-z\d][a-z\d ._-]{0,63}$/i;

async function readDeposit(token: string, id: string, field: "xeroInvoiceId" | "xeroInvoiceNumber") {
  const response = await safeFetch("https://api.insulhub.nz/graphql", {
    method: "POST",
    headers: { "content-type": "application/json", "x-access-token": token },
    body: JSON.stringify({
      query: `query DepositPayment($id:ObjectId!){job(_id:$id){_id depositInvoice{${field}}}}`,
      variables: { id },
    }),
  });
  if (!response.ok) throw new FinanceError(503, "Could not read the job’s deposit link.");
  const result = await response.json();
  if (result.errors?.length) {
    const missingNumber = field === "xeroInvoiceNumber" && result.data?.job?._id === id &&
      result.errors.every((e: { path?: unknown; message?: string }) =>
        JSON.stringify(e.path) === '["job","depositInvoice","xeroInvoiceNumber"]' &&
        e.message === "Cannot return null for non-nullable field InvoiceSchema.xeroInvoiceNumber.");
    if (missingNumber) return null;
    throw new FinanceError(503, "Could not read the job’s deposit link.");
  }
  if (result.data?.job?._id !== id) throw new FinanceError(404, "Job not found.");
  return result.data.job.depositInvoice as Record<string, unknown> | null;
}

export async function GET(request: NextRequest, { params }: Context) {
  try {
    const owner = await requireFinanceOwner(request);
    const { id } = await params;
    if (!/^[a-f\d]{24}$/i.test(id)) throw new FinanceError(404, "Job not found.");
    const deposit = await readDeposit(owner.token, id, "xeroInvoiceId");
    if (!deposit) return financeJson({ status: "not-linked" });
    const key = deposit.xeroInvoiceId;
    if (key && (typeof key !== "string" || !uuid.test(key)))
      return financeJson({ status: "unavailable" });
    const xeroId = typeof key === "string" && uuid.test(key) ? key : null;
    const number = xeroId ? null : (await readDeposit(owner.token, id, "xeroInvoiceNumber"))?.xeroInvoiceNumber;
    if (!xeroId && (typeof number !== "string" || !invoiceNumber.test(number)))
      return financeJson({ status: "not-linked" });

    return await withXeroAccess(owner.userId, async (accessToken, tenantId) => {
      const url = new URL("https://api.xero.com/api.xro/2.0/Invoices");
      if (xeroId) url.pathname += `/${xeroId}`;
      else url.searchParams.set("where", `Type=="ACCREC" AND InvoiceNumber=="${number}"`);
      const response = await safeFetch(url.toString(), {
        headers: { Authorization: `Bearer ${accessToken}`, "xero-tenant-id": tenantId, Accept: "application/json" },
      });
      if (response.status === 404) return financeJson({ status: "unavailable" });
      if (!response.ok) throw new FinanceError(503, "Could not verify payment in Xero.");
      const result = await response.json();
      const records = result.Invoices;
      if (!Array.isArray(records) || records.length !== 1)
        return financeJson({ status: "unavailable" });
      const invoice = records[0];
      if (invoice?.Type !== "ACCREC" || (xeroId
        ? typeof invoice.InvoiceID !== "string" || invoice.InvoiceID.toLowerCase() !== xeroId.toLowerCase()
        : invoice.InvoiceNumber !== number))
        return financeJson({ status: "unavailable" });
      return financeJson(classifyDeposit(invoice));
    });
  } catch (error) {
    return financeError(error);
  }
}
