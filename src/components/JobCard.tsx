import { BookingBadge } from "./BookingBadge";
import { cards, type DisplayStatus } from "@/lib/booking";
import { lastCall } from "@/lib/feedback-call";
import { latestJobNote } from "@/lib/job-note-preview";
import { isAwaitingCompletion, isInstalled } from "@/lib/awaiting-completion";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { warmJobDetail } from "@/lib/crm-read/detail";
import { useRouter, useSearchParams } from "next/navigation";

interface Job {
  splitVisit?: {id:string;percent:number;state:"planned"|"completed";count?:number};
  _id: string;
  jobNumber: number;
  notes?: string | null;
  stage: string;
  createdAt?: string;
  updatedAt: string;
  installation?: {
    installDate?: string;
    installStatus?: string;
  };
  ebaForm?: {
    complete?: boolean;
    clientApproved?: boolean;
  };
  ebaLastSentAt?: string;
  council?: {
    files_Other?: string[];
    files_CouncilApprovalLetters?: string[];
  };
  finalInvoice?: {
    _id?: string;
  } | null;
  certificateSentAt?: string;
  lead?: {
    leadStatus?: string;
    allocatedTo?: { _id: string; firstname: string; lastname: string };
    callbackDate?: string;
    quoteBookingDate?: string;
  };
  quote?: {
    quoteNumber?: string;
    date?: string;
    status?: string;
    deferralDate?: string;
    c_total?: number;
    wall?: {SQM?:number|null};
    ceiling?: {SQM?:number|null};
  };
  quoteLastSentAt?: string;
  client?: {
    contactDetails?: {
      name?: string;
      email?: string;
      phoneMobile?: string;
      streetAddress?: string;
      suburb?: string;
      city?: string;
      postCode?: string;
    };
  };
}

function formatDate(iso?: string, includeWeekday = false) {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-NZ", {
    timeZone: "Pacific/Auckland",
    weekday: includeWeekday ? "short" : undefined,
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

function formatDateTimeShort(iso?: string, includeWeekday = false) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-NZ", {
    timeZone: "Pacific/Auckland",
    weekday: includeWeekday ? "short" : undefined,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatCurrency(n?: number) {
  if (!n) return "";
  return `$${n.toLocaleString("en-NZ")}`;
}

function formatDateTime(iso?: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("en-NZ", {
    timeZone: "Pacific/Auckland",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

const STAGE_BADGE: Record<string, string> = {
  LEAD: "bg-orange-100 text-orange-700",
  QUOTE: "bg-blue-100 text-blue-700",
  SCHEDULED: "bg-green-100 text-green-700",
  INSTALLATION: "bg-purple-100 text-purple-700",
  INVOICE: "bg-yellow-100 text-yellow-700",
  COMPLETED: "bg-gray-100 text-gray-600",
};

const STAGE_LABEL: Record<string, string> = {
  LEAD: "Lead",
  QUOTE: "Quote",
  SCHEDULED: "Accepted",
  INSTALLATION: "Installation",
  INVOICE: "Invoice",
  COMPLETED: "Completed",
};

const STATUS_STYLE: Record<string, { pill: string; border: string; label: string }> = {
  NEW: { pill: "bg-sky-50 text-sky-700 border border-sky-100", border: "border-l-sky-300", label: "New" },
  CALLBACK: { pill: "bg-amber-50 text-amber-700 border border-amber-100", border: "border-l-amber-300", label: "Callback" },
  QUOTE_BOOKED: { pill: "bg-indigo-50 text-indigo-700 border border-indigo-100", border: "border-l-indigo-300", label: "Quote booked" },
  OPEN: { pill: "bg-sky-50 text-sky-700 border border-sky-100", border: "border-l-sky-300", label: "Open" },
  DEAD: { pill: "bg-rose-50 text-rose-700 border border-rose-100", border: "border-l-rose-300", label: "Dead" },
};

export default function JobCard({ job, bookingStatus }: { job: Job; bookingStatus?: DisplayStatus }) {
  const c = job.client?.contactDetails;
  const addressParts = [c?.streetAddress, c?.suburb, c?.city].filter(Boolean).join(", ");
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnTo = `/jobs${searchParams.toString() ? `?${searchParams.toString()}` : ""}`;
  const href = `/jobs/${job._id}?${new URLSearchParams({ returnTo })}`;
  const stageParam = searchParams.get("stage");
  const isInstallWorkflowTab = stageParam === "JOBS" || stageParam === "COMPLETED" || stageParam === "AWAITING_COMPLETION";
  const missingInstallDate = isInstallWorkflowTab && !job.installation?.installDate;
  const notePreview = missingInstallDate && (stageParam === "JOBS" || stageParam === "AWAITING_COMPLETION")
    ? latestJobNote(job.notes)
    : "";

  const [now] = useState(() => Date.now());
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopPrefetch = () => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
  };
  useEffect(() => () => { if (hoverTimer.current) clearTimeout(hoverTimer.current); }, [job._id]);
  const prefetchDetail = () => { void warmJobDetail(job._id).catch(() => {}); };
  const prefetchOnIntent = () => {
    router.prefetch?.(href);
    prefetchDetail();
  };
  const sentAt = job.quoteLastSentAt || null;

  const leadStatusRaw = (job.lead?.leadStatus || "NEW").toUpperCase();
  const leadStatus = leadStatusRaw === "ON_HOLD" ? "CALLBACK" : leadStatusRaw;
  const quoteStatus = (job.quote?.status || "UNSET").toUpperCase();
  const hasQuoteBooked = Boolean(job.lead?.quoteBookingDate);

  const quoteState = quoteStatus === "DEFERRED" || leadStatus === "CALLBACK" || !!job.lead?.callbackDate
    ? "CALLBACK"
    : leadStatus === "DEAD" || quoteStatus === "DECLINED"
      ? "DEAD"
      : "OPEN";

  const cardState = isInstallWorkflowTab
    ? "OPEN"
    : job.stage === "QUOTE"
      ? quoteState
      : hasQuoteBooked
        ? "QUOTE_BOOKED"
        : leadStatus;

  const cardStyle = STATUS_STYLE[cardState] || STATUS_STYLE.NEW;
  const revisit = job.splitVisit?.count === 1 ? undefined : job.splitVisit;
  const awaitingCompletion = !revisit && isInstallWorkflowTab && isAwaitingCompletion(job);
  const cardBorder = bookingStatus ? cards[bookingStatus] : missingInstallDate ? "border-l-red-500" : awaitingCompletion ? "border-l-amber-500" : cardStyle.border;
  const ebaStatus = job.ebaForm?.clientApproved
    ? "Signed"
    : job.ebaLastSentAt
      ? "Sent"
      : job.ebaForm?.complete
        ? "Assessed"
        : "Not started";
  const councilStatus = job.certificateSentAt
    ? "Sent to customer"
    : job.council?.files_CouncilApprovalLetters?.length
      ? "Approved"
      : job.council?.files_Other?.length
        ? "Submitted"
        : "Not started";
  const showFeedback = isInstallWorkflowTab && ["SCHEDULED", "INSTALLATION", "INVOICE", "COMPLETED"].includes(job.stage);
  const call = showFeedback ? lastCall(job.notes) : null;
  const finalInvoiceStatus = job.finalInvoice?._id ? "Sent" : "Not sent";
  const completionPaperworkStatus = job.certificateSentAt ? "Sent" : "Not sent";

  const workflowTone = {
    eba: job.ebaForm?.clientApproved
      ? "bg-emerald-100 text-emerald-700"
      : job.ebaLastSentAt
        ? "bg-blue-100 text-blue-700"
        : job.ebaForm?.complete
          ? "bg-amber-100 text-amber-700"
          : "bg-slate-100 text-slate-600",
    council: job.certificateSentAt
      ? "bg-emerald-100 text-emerald-700"
      : job.council?.files_CouncilApprovalLetters?.length
        ? "bg-emerald-100 text-emerald-700"
        : job.council?.files_Other?.length
          ? "bg-amber-100 text-amber-700"
          : "bg-slate-100 text-slate-600",
    invoice: job.finalInvoice?._id
      ? "bg-emerald-100 text-emerald-700"
      : "bg-slate-100 text-slate-600",
    completionPaperwork: job.certificateSentAt
      ? "bg-emerald-100 text-emerald-700"
      : "bg-slate-100 text-slate-600",
  };

  const callbackIso = (leadStatus === "CALLBACK" || quoteState === "CALLBACK")
    ? (job.stage === "QUOTE" ? (job.quote?.deferralDate || job.lead?.callbackDate) : job.lead?.callbackDate)
    : null;
  const callbackTime = callbackIso ? new Date(callbackIso).getTime() : null;
  const isCallbackOverdue = (leadStatus === "CALLBACK" || quoteState === "CALLBACK") && Boolean(callbackTime && callbackTime < now);
  const quoteBookingTime = job.lead?.quoteBookingDate ? new Date(job.lead.quoteBookingDate).getTime() : null;
  const isQuoteBookingOverdue = Boolean(quoteBookingTime && quoteBookingTime < now);

  return (
    <Link prefetch={false} href={href}
      onPointerEnter={() => { stopPrefetch(); hoverTimer.current = setTimeout(prefetchOnIntent, 100); }}
      onPointerLeave={stopPrefetch}
      onFocus={prefetchOnIntent}
      onClick={prefetchDetail}
    >
      <div className={`rounded-xl shadow-sm border border-gray-100 border-l-4 ${cardBorder} ${bookingStatus ? "" : missingInstallDate ? "bg-red-50/40" : awaitingCompletion ? "bg-amber-50" : "bg-white"} px-3 py-2.5 mb-2 active:bg-gray-50 transition-colors cursor-pointer`}>
        <div className="flex items-start justify-between gap-3 mb-1">
          <div className="min-w-0">
            <p className="font-semibold text-gray-900 text-[15px] leading-tight truncate">{c?.name || "Unknown"}</p>
            {addressParts && <p className="text-xs text-gray-500 mt-0.5 truncate">{addressParts}</p>}
          </div>
          {bookingStatus && <BookingBadge status={bookingStatus}/>}
          {missingInstallDate && (
            <span className="shrink-0 rounded-full border border-red-200 bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700">
              {revisit ? "Revisit needs scheduling" : "Install date missing"}
            </span>
          )}
        </div>

        {revisit && <p className="mb-1 text-xs font-semibold text-blue-800">Revisit · {revisit.percent}% remaining · {((job.quote?.wall?.SQM || 0)+(job.quote?.ceiling?.SQM || 0)).toLocaleString("en-NZ",{maximumFractionDigits:1})} m² · {formatCurrency(job.quote?.c_total)}</p>}
        <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
          <span className="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded">Job #{job.jobNumber}</span>
          {job.quote?.quoteNumber && <span className="text-xs bg-blue-50 text-blue-600 px-2 py-0.5 rounded font-medium">#{job.quote.quoteNumber} {job.quote.c_total ? formatCurrency(job.quote.c_total) : ""}</span>}
          {job.stage === "QUOTE" && sentAt && (
            <span className="text-xs px-2 py-0.5 rounded bg-emerald-50 text-emerald-700">Sent at {formatDateTime(sentAt)}</span>
          )}
          {(c?.phoneMobile || c?.email) && (
            <span className="min-w-0 truncate text-xs text-gray-400">{[c?.phoneMobile, c?.email].filter(Boolean).join(" | ")}</span>
          )}
        </div>

        <div className="flex items-center justify-between text-xs text-gray-400">
          <span>{job.lead?.allocatedTo ? `${job.lead.allocatedTo.firstname} ${job.lead.allocatedTo.lastname}` : "Unallocated"}</span>
          <span className={missingInstallDate ? "text-red-700 font-semibold" : cardState === "CALLBACK" && isCallbackOverdue ? "text-rose-600 font-semibold" : ""}>
            {isInstallWorkflowTab
              ? `Installation: ${formatDate(job.installation?.installDate) || "Undated"}`
              : cardState === "CALLBACK"
                ? `Callback: ${formatDate(callbackIso || undefined) || "Undated"}${isCallbackOverdue ? " (Overdue)" : ""}`
                : cardState === "QUOTE_BOOKED"
                  ? `Quote booked: ${formatDateTimeShort(job.lead?.quoteBookingDate, true) || "Undated"}`
                  : job.stage === "QUOTE"
                    ? `Quote: ${formatDate(job.quote?.date) || "Undated"}`
                    : `Created: ${formatDate(job.createdAt || job.updatedAt)}`}
          </span>
        </div>

        {notePreview && (
          <p className="mt-1.5 truncate text-xs text-gray-700" title={notePreview}>
            <span className="font-semibold">Latest note</span> · {notePreview}
          </p>
        )}

        {isInstallWorkflowTab && (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs text-gray-600 rounded-lg bg-white/70 px-2.5 py-1.5">
            <div className="flex items-center gap-2">
              <span className="font-medium text-gray-500">EBA status</span>
              <span className={`font-semibold px-2 py-0.5 rounded-full ${workflowTone.eba}`}>{ebaStatus}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-medium text-gray-500">Council paperwork status</span>
              <span className={`font-semibold px-2 py-0.5 rounded-full ${workflowTone.council}`}>{councilStatus}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-medium text-gray-500">Final invoice</span>
              <span className={`font-semibold px-2 py-0.5 rounded-full ${workflowTone.invoice}`}>{finalInvoiceStatus}</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="font-medium text-gray-500">Completion paperwork</span>
              <span className={`font-semibold px-2 py-0.5 rounded-full ${workflowTone.completionPaperwork}`}>{completionPaperworkStatus}</span>
            </div>
            {showFeedback && (
              <div className="flex items-center gap-2">
                <span className="font-medium text-gray-500">Feedback call</span>
                <span className={`rounded-full px-2 py-0.5 font-semibold ${call ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
                  {call ? "Called" : isInstalled(job) ? "To call" : "After install"}
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </Link>
  );
}
