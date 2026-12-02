"use client";

import Link from "next/link";
import CampaignRecipientNotes from "@/components/CampaignRecipientNotes";
import type { CampaignRecipientNote } from "@/lib/campaign-recipient-notes";
import EmailOpenBadge from "@/components/EmailOpenBadge";
import {
  campaignOpenFilters, campaignOpenStatus, formatEmailOpenTime, selectCampaignOpenRecipients, summarizeCampaignOpens,
  type CampaignOpenFilter, type CampaignOpenRecipient, type CampaignOpenSort,
} from "@/lib/campaign-open-tracking";
import { canResumeCampaignRecipient, canRetryCampaignRecipient } from "@/lib/campaign-resume";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useAppDialog } from "@/components/AppDialog";

type Campaign = {
  id: string;
  name: string;
  channel: "email" | "sms";
  status: "draft" | "pending" | "sending" | "sent" | "failed" | "halted";
  recipientCount: number;
  senderId?: string;
  senderLabel?: string;
  messageSubject?: string;
  messageBody?: string;
  testSentAt?: string | null;
};

type CommunicationSender = {
  id: string;
  channel: "email" | "sms";
  label: string;
  senderValue: string;
  isDefault: boolean;
  isActive: boolean;
};

type CommunicationSettings = {
  campaignSendWindowEnabled: boolean;
  campaignSendWindowStartTime: string;
  campaignSendWindowEndTime: string;
  campaignSmsPerMinute: number;
  campaignEmailDailyLimit: number;
};

type SavedRecipient = CampaignOpenRecipient & {
  id: string;
  jobId: string;
  contactName: string;
  destination: string;
  status: "pending" | "sent" | "failed" | "skipped";
  renderedSubject?: string;
  renderedBody?: string;
  scheduledAt?: string | null;
  sentAt?: string | null;
  providerMessageId?: string;
  failureReason?: string;
  followUpNotes?: CampaignRecipientNote[];
};

const DEFAULT_COMMUNICATION_SETTINGS: CommunicationSettings = {
  campaignSendWindowEnabled: true,
  campaignSendWindowStartTime: "08:30",
  campaignSendWindowEndTime: "17:30",
  campaignSmsPerMinute: 30,
  campaignEmailDailyLimit: 100,
};

function getToken() {
  if (typeof window === "undefined") return "";
  return localStorage.getItem("token") || "";
}

function normalizeDestination(destination: string, channel: Campaign["channel"]) {
  const value = destination.trim().toLowerCase();
  if (channel === "email") return value;
  return value.replace(/[\s().-]/g, "");
}

function duplicateDestinationKeys(recipients: SavedRecipient[], channel: Campaign["channel"]) {
  const counts = new Map<string, number>();
  for (const recipient of recipients) {
    const key = normalizeDestination(recipient.destination, channel);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return new Set([...counts.entries()].filter(([, count]) => count > 1).map(([key]) => key));
}

function statusTone(ok: boolean, blocked = false) {
  if (blocked) return "border-rose-200 bg-rose-50 text-rose-800";
  if (ok) return "border-emerald-200 bg-emerald-50 text-emerald-800";
  return "border-amber-200 bg-amber-50 text-amber-800";
}

function senderDisplayLabel(sender: CommunicationSender) {
  return sender.senderValue && sender.senderValue !== sender.label
    ? `${sender.label} (${sender.senderValue})`
    : sender.label;
}

function fmtDateTime(value?: string | null) {
  if (!value) return "Not sent";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Not sent";
  return date.toLocaleString("en-NZ", {
    timeZone: "Pacific/Auckland",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function minutesFromTime(value: string) {
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

function nzMinuteOfDay() {
  const parts = new Intl.DateTimeFormat("en-NZ", {
    timeZone: "Pacific/Auckland",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const hour = Number(parts.find((part) => part.type === "hour")?.value || 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value || 0);
  return hour * 60 + minute;
}

function formatDuration(ms: number) {
  if (ms < 60_000) return "under 1 min";
  const totalMinutes = Math.max(1, Math.ceil(ms / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${minutes} min`;
  if (minutes === 0) return `${hours} hr`;
  return `${hours} hr ${minutes} min`;
}

function aboutDuration(ms: number) {
  const duration = formatDuration(ms);
  return duration === "under 1 min" ? "Under 1 min" : `About ${duration}`;
}

function estimateDelivery(
  channel: Campaign["channel"],
  recipientCount: number,
  settings: CommunicationSettings
) {
  const sendWindow = settings.campaignSendWindowEnabled
    ? `${settings.campaignSendWindowStartTime}-${settings.campaignSendWindowEndTime} NZ time`
    : "No send-hour window";

  if (recipientCount <= 0) {
    return {
      limits: channel === "sms"
        ? `${settings.campaignSmsPerMinute} texts/min, ${sendWindow}`
        : `${settings.campaignEmailDailyLimit} emails/day per sender, ${sendWindow}`,
      estimate: "No recipients selected.",
      note: "",
    };
  }

  if (channel === "sms") {
    const durationMs = Math.max(0, recipientCount - 1) * Math.ceil(60_000 / settings.campaignSmsPerMinute);
    return {
      limits: `${settings.campaignSmsPerMinute} texts/min, ${sendWindow}`,
      estimate: `${aboutDuration(durationMs)} once delivery starts.`,
      note: settings.campaignSendWindowEnabled ? "Messages outside send hours wait until the next allowed window." : "",
    };
  }

  const sendingDays = Math.max(1, Math.ceil(recipientCount / settings.campaignEmailDailyLimit));
  const startMinute = minutesFromTime(settings.campaignSendWindowStartTime);
  const endMinute = minutesFromTime(settings.campaignSendWindowEndTime);
  const windowMs = Math.max(60_000, (endMinute - startMinute) * 60_000);
  const finalDayCount = ((recipientCount - 1) % settings.campaignEmailDailyLimit) + 1;
  const finalDayMs = Math.max(0, finalDayCount - 1) * Math.ceil(windowMs / settings.campaignEmailDailyLimit);
  const currentMinute = nzMinuteOfDay();
  const startsLater = settings.campaignSendWindowEnabled && (currentMinute < startMinute || currentMinute >= endMinute);

  return {
    limits: `${settings.campaignEmailDailyLimit} emails/day per sender, ${sendWindow}`,
    estimate: recipientCount === 1
      ? "Under 1 min once delivery starts."
      : sendingDays === 1
        ? `${aboutDuration(finalDayMs)} once delivery starts.`
        : `About ${sendingDays} sending days once delivery starts.`,
    note: `${startsLater ? "Delivery will wait for the next allowed send window. " : ""}After the first email, remaining emails are spaced through the send window with random jitter.`,
  };
}

type RecipientOpenHistory = {
  opens: string[];
  openTracking: CampaignOpenRecipient["openTracking"];
};

function CampaignRecipientOpenHistory({ campaignId, recipient }: { campaignId: string; recipient: SavedRecipient }) {
  const [history, setHistory] = useState<RecipientOpenHistory | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const recipientId = recipient.id;
  const hasTracking = Boolean(recipient.openTracking);

  useEffect(() => {
    if (!hasTracking) return;
    const controller = new AbortController();
    const token = getToken();

    async function loadHistory() {
      try {
        const query = new URLSearchParams({ openHistoryRecipientId: recipientId });
        const response = await fetch(`/api/campaigns/${campaignId}?${query}`, {
          headers: { "x-access-token": token },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Failed to load open history");
        const result = await response.json() as RecipientOpenHistory;
        if (!controller.signal.aborted && getToken() === token) setHistory(result);
      } catch {
        if (!controller.signal.aborted) setLoadFailed(true);
      }
    }

    void loadHistory();
    return () => controller.abort();
  }, [campaignId, hasTracking, recipientId]);

  const tracking = history ? history.openTracking : recipient.openTracking;
  const earlierOpens = history && tracking ? tracking.likelyCount - history.opens.length : 0;

  return (
    <section aria-label="Open tracking" className="mb-4 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Open tracking</h3>
      {tracking ? (
        <>
          <p className="mt-1 text-gray-900">
            {tracking.likelyCount} {tracking.likelyCount === 1 ? "open" : "opens"} recorded
            {tracking.lastLikelyAt && ` · Last detected ${formatEmailOpenTime(tracking.lastLikelyAt)}`}
          </p>
          {loadFailed && <p role="status" className="mt-2 text-gray-600">Couldn&apos;t load open history. Reopen this view to try again.</p>}
          {!loadFailed && !history && <p role="status" className="mt-2 text-gray-600">Loading open history…</p>}
          {history && history.opens.length > 0 && (
            <ol aria-label="Recorded opens, newest first" className="mt-2 list-decimal space-y-1 border-t border-gray-200 pt-2 pl-5 text-gray-700">
              {history.opens.map(openedAt => (
                <li key={openedAt}><time dateTime={openedAt}>{formatEmailOpenTime(openedAt)}</time></li>
              ))}
            </ol>
          )}
          {earlierOpens > 0 && (
            <p className="mt-2 text-gray-600">
              {earlierOpens} earlier {earlierOpens === 1 ? "open has no saved timestamp" : "opens have no saved timestamps"}.
            </p>
          )}
        </>
      ) : <p className="mt-1 text-gray-600">Unavailable for this email</p>}
    </section>
  );
}

type RecipientListView = {
  filter: CampaignOpenFilter;
  sort: CampaignOpenSort | null;
  noNote: boolean;
  recipientId: string | null;
};

const defaultListView: RecipientListView = { filter: "all", sort: null, noNote: false, recipientId: null };

function readRecipientListView(): RecipientListView {
  const params = new URLSearchParams(window.location.search);
  const filter = params.get("opens");
  const sort = params.get("sort");
  return {
    filter: filter === "opened" || filter === "repeat" || filter === "unopened" ? filter : "all",
    sort: sort === "recipient" || sort === "recent" || sort === "count" ? sort : null,
    noNote: params.get("noNote") === "1",
    recipientId: params.get("recipient"),
  };
}

function recipientListHref(path: string, view: RecipientListView) {
  const params = new URLSearchParams();
  if (view.filter !== "all") params.set("opens", view.filter);
  if (view.sort) params.set("sort", view.sort);
  if (view.noNote) params.set("noNote", "1");
  if (view.recipientId) params.set("recipient", view.recipientId);
  const query = params.toString();
  return query ? `${path}?${query}` : path;
}

function recipientRowId(recipientId: string) {
  return `campaign-recipient-${recipientId}`;
}

export default function CampaignBuilderPage() {
  const router = useRouter();
  const { confirm, dialog } = useAppDialog();
  const params = useParams<{ id: string }>();
  const campaignId = params.id;

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [recipients, setRecipients] = useState<SavedRecipient[]>([]);
  const [senders, setSenders] = useState<CommunicationSender[]>([]);
  const [loading, setLoading] = useState(true);
  const [sendersLoading, setSendersLoading] = useState(false);
  const [savingSenderId, setSavingSenderId] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [retrySelection, setRetrySelection] = useState<string[]>([]);
  const [resuming, setResuming] = useState(false);
  const [sending, setSending] = useState(false);
  const campaignPath = `/jobs/campaigns/${campaignId}`;
  const [listView, setListView] = useState<RecipientListView>(defaultListView);
  const { filter: openFilter, sort: openSort, noNote, recipientId: returnRecipientId } = listView;
  const [recipientView, setRecipientView] = useState<{ id: string; mode: "message" | "note" } | null>(null);
  const viewingRecipient = recipients.find(recipient => recipient.id === recipientView?.id);

  useEffect(() => {
    function restoreListView() {
      if (window.location.pathname === campaignPath) setListView(readRecipientListView());
    }
    restoreListView();
    window.addEventListener("popstate", restoreListView);
    return () => window.removeEventListener("popstate", restoreListView);
  }, [campaignPath]);

  useEffect(() => {
    if (loading || !returnRecipientId) return;
    const frame = requestAnimationFrame(() => {
      document.getElementById(recipientRowId(returnRecipientId))?.scrollIntoView?.({ block: "center", inline: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [loading, returnRecipientId]);

  function updateListView(changes: Partial<RecipientListView>) {
    const next = { ...listView, recipientId: null, ...changes };
    window.history.replaceState(window.history.state, "", recipientListHref(campaignPath, next));
    setListView(next);
  }

  function saveRecipientNotes(recipientId: string, notes: CampaignRecipientNote[]) {
    setRecipients(current => current.map(recipient => recipient.id === recipientId
      && notes.length >= (recipient.followUpNotes?.length ?? 0) ? { ...recipient, followUpNotes: notes } : recipient));
  }
  const [communicationSettings, setCommunicationSettings] = useState<CommunicationSettings>(DEFAULT_COMMUNICATION_SETTINGS);
  const [message, setMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const replaceRecipients = useCallback((next: SavedRecipient[]) => {
    setRecipients(current => {
      const currentNotes = new Map(current.map(row => [row.id, row.followUpNotes ?? []]));
      return next.map(row => {
        const notes = currentNotes.get(row.id);
        return notes && notes.length > (row.followUpNotes?.length ?? 0) ? { ...row, followUpNotes: notes } : row;
      });
    });
  }, []);

  const loadCampaign = useCallback(async (backgroundSignal?: AbortSignal) => {
    const token = getToken();
    if (!token) {
      router.replace("/login");
      return;
    }

    if (!backgroundSignal) {
      setLoading(true);
      setMessage(null);
    }
    try {
      const res = await fetch(`/api/campaigns/${campaignId}`, {
        headers: { "x-access-token": token },
        signal: backgroundSignal,
      });
      const json = await res.json();
      if (backgroundSignal?.aborted || getToken() !== token) return;
      if (!res.ok) throw new Error(json?.error || "Failed to load campaign");
      setCampaign(json.campaign);
      replaceRecipients(json.recipients || []);
    } catch (err) {
      if (!backgroundSignal) setMessage({ type: "error", text: err instanceof Error ? err.message : "Failed to load campaign" });
    } finally {
      if (!backgroundSignal) setLoading(false);
    }
  }, [campaignId, replaceRecipients, router]);

  const loadSenders = useCallback(async (channel: Campaign["channel"]) => {
    const token = getToken();
    if (!token) {
      router.replace("/login");
      return;
    }

    setSendersLoading(true);
    try {
      const res = await fetch(`/api/communication-senders?channel=${channel}`, {
        headers: { "x-access-token": token },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to load senders");
      const activeSenders = (json.senders || []).filter((sender: CommunicationSender) => sender.isActive);
      setSenders(activeSenders);
    } catch (err) {
      setMessage({ type: "error", text: err instanceof Error ? err.message : "Failed to load senders" });
    } finally {
      setSendersLoading(false);
    }
  }, [router]);

  const loadCommunicationSettings = useCallback(async () => {
    const token = getToken();
    if (!token) return;

    try {
      const res = await fetch("/api/communication-settings", {
        headers: { "x-access-token": token },
      });
      const json = await res.json();
      if (res.ok && json.settings) setCommunicationSettings(json.settings);
    } catch {
      setCommunicationSettings(DEFAULT_COMMUNICATION_SETTINGS);
    }
  }, []);

  useEffect(() => {
    loadCampaign();
    loadCommunicationSettings();
  }, [loadCampaign, loadCommunicationSettings]);

  useEffect(() => {
    if (campaign?.channel) loadSenders(campaign.channel);
  }, [campaign?.channel, loadSenders]);

  const duplicateKeys = useMemo(() => (
    campaign ? duplicateDestinationKeys(recipients, campaign.channel) : new Set<string>()
  ), [campaign, recipients]);

  const duplicateRecipientCount = useMemo(() => (
    campaign
      ? recipients.filter((recipient) => duplicateKeys.has(normalizeDestination(recipient.destination, campaign.channel))).length
      : 0
  ), [campaign, duplicateKeys, recipients]);

  const audienceReady = recipients.length > 0 && duplicateRecipientCount === 0;
  const senderReady = !savingSenderId && Boolean(campaign?.senderLabel && senders.some(sender => sender.id === campaign.senderId));
  const messageReady = Boolean(campaign?.messageBody?.trim()) && (campaign?.channel === "sms" || Boolean(campaign?.messageSubject?.trim()));
  const canConfirm = audienceReady && senderReady && messageReady;
  const isQueued = campaign?.status === "pending" || campaign?.status === "sending";
  const isTerminal = campaign?.status === "sent" || campaign?.status === "failed" || campaign?.status === "halted";
  const isSetupLocked = Boolean(isQueued || isTerminal);
  const deliveryRecipients = isSetupLocked ? recipients : recipients.filter((recipient) => recipient.status !== "pending");
  const showOpenTracking = campaign?.channel === "email";
  const openCounts = summarizeCampaignOpens(deliveryRecipients);
  const deliveryOpenSort = openSort ?? (openFilter === "opened" || openFilter === "repeat" ? "recent" : "recipient");
  const visibleDeliveryRecipients = showOpenTracking
    ? selectCampaignOpenRecipients(deliveryRecipients, openFilter, deliveryOpenSort).filter(recipient =>
        !noNote || (recipient.status === "sent" && !recipient.followUpNotes?.length))
    : deliveryRecipients;
  const retryableRecipients = recipients.filter(canRetryCampaignRecipient);
  const selectedRetryIds = retryableRecipients.filter(row => retrySelection.includes(row.id)).map(row => row.id);
  const resumableRecipientCount = recipients.filter(canResumeCampaignRecipient).length;
  const pendingRecipientCount = recipients.filter((recipient) => recipient.status === "pending").length;
  const sentRecipientCount = recipients.filter((recipient) => recipient.status === "sent").length;
  const failedRecipientCount = recipients.filter((recipient) => recipient.status === "failed").length;
  const skippedRecipientCount = recipients.filter((recipient) => recipient.status === "skipped").length;
  const deliveryEstimate = campaign
    ? estimateDelivery(campaign.channel, recipients.length, communicationSettings)
    : null;

  async function saveSender(senderId: string) {
    if (!campaign || campaign.status !== "draft" || savingSenderId || !senderId || senderId === campaign.senderId) return;
    const token = getToken();
    if (!token) {
      router.replace("/login");
      return;
    }

    setSavingSenderId(senderId);
    setMessage(null);
    try {
      const res = await fetch(`/api/campaigns/${campaign.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-access-token": token,
        },
        body: JSON.stringify({ senderId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to save sender");
      setCampaign(json.campaign);
    } catch (err) {
      setMessage({ type: "error", text: err instanceof Error ? err.message : "Failed to save sender" });
    } finally {
      setSavingSenderId(null);
    }
  }

  async function sendCampaign() {
    if (!campaign || !canConfirm) return;
    const token = getToken();
    if (!token) {
      router.replace("/login");
      return;
    }

    setSending(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/campaigns/${campaign.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-access-token": token,
        },
        body: JSON.stringify({ sendCampaign: true }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to send campaign");
      setCampaign(json.campaign);
      replaceRecipients(json.recipients || []);
      setConfirmOpen(false);
      setMessage({ type: "success", text: json.sendResult || "Campaign queued for delivery." });
    } catch (err) {
      setMessage({ type: "error", text: err instanceof Error ? err.message : "Failed to send campaign" });
    } finally {
      setSending(false);
    }
  }

  const ownsCampaignSender = Boolean(campaign?.senderId && senders.some(sender => sender.id === campaign.senderId));

  const processQueue = useCallback(async (showResult = false) => {
    if (!campaign || (campaign.status !== "pending" && campaign.status !== "sending" && !(campaign.status === "halted" && recipients.some(r => r.status === "pending" && r.providerMessageId)))) return;
    const token = getToken();
    if (!token) {
      router.replace("/login");
      return;
    }

    try {
      const res = await fetch(`/api/campaigns/${campaign.id}${ownsCampaignSender ? "/process" : ""}`, {
        method: ownsCampaignSender ? "POST" : "GET",
        headers: { "x-access-token": token },
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to process campaign queue");
      setCampaign(json.campaign);
      replaceRecipients(json.recipients || []);
      if (showResult && json.processResult) {
        setMessage({ type: "success", text: json.processResult });
      }
    } catch (err) {
      if (showResult) {
        setMessage({ type: "error", text: err instanceof Error ? err.message : "Failed to process campaign queue" });
      }
    }
  }, [campaign, ownsCampaignSender, recipients, replaceRecipients, router]);

  async function saveCampaignName() {
    if (!campaign || !nameDraft.trim() || savingName) return;
    const token = getToken();
    if (!token) { router.replace("/login"); return; }
    setSavingName(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/campaigns/${campaign.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-access-token": token },
        body: JSON.stringify({ name: nameDraft.trim() }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to rename campaign");
      setCampaign(current => current ? { ...current, name: json.campaign.name } : json.campaign);
      setEditingName(false);
      setMessage({ type: "success", text: "Campaign name saved." });
    } catch (err) {
      setMessage({ type: "error", text: err instanceof Error ? err.message : "Failed to rename campaign" });
    } finally { setSavingName(false); }
  }

  async function retryFailedRecipients(recipientIds: string[]) {
    if (!campaign || retrying || !recipientIds.length) return;
    const confirmed = await confirm({
      title: "Retry failed deliveries?",
      description: `${recipientIds.length} failed recipient${recipientIds.length === 1 ? "" : "s"} will be queued again. Messages already sent will not be resent. Check the failure reasons before retrying. Sending hours and limits still apply.`,
      confirmLabel: "Retry Failed",
    });
    if (!confirmed) return;
    const token = getToken();
    if (!token) {
      router.replace("/login");
      return;
    }
    setRetrying(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/campaigns/${campaign.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-access-token": token },
        body: JSON.stringify({ retryFailed: true, recipientIds }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to retry deliveries");
      setCampaign(json.campaign);
      replaceRecipients(json.recipients || []);
      setRetrySelection([]);
      setMessage({ type: "success", text: json.sendResult || "Failed deliveries queued for retry." });
    } catch (err) {
      setMessage({ type: "error", text: err instanceof Error ? err.message : "Failed to retry deliveries" });
    } finally {
      setRetrying(false);
    }
  }

  async function resumeCampaign() {
    if (!campaign || campaign.status !== "halted" || resuming) return;
    const confirmed = await confirm({
      title: "Resume campaign?",
      description: `${resumableRecipientCount} recipient${resumableRecipientCount === 1 ? "" : "s"} skipped when the campaign halted will be queued again. Messages already sent will not be resent. Sending hours and limits still apply.`,
      confirmLabel: "Resume Campaign",
    });
    if (!confirmed) return;
    const token = getToken();
    if (!token) {
      router.replace("/login");
      return;
    }
    setResuming(true);
    setMessage(null);
    try {
      const res = await fetch(`/api/campaigns/${campaign.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-access-token": token },
        body: JSON.stringify({ resumeCampaign: true }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to resume campaign");
      setCampaign(json.campaign);
      replaceRecipients(json.recipients || []);
      setMessage({ type: "success", text: json.sendResult || "Campaign resumed." });
    } catch (err) {
      setMessage({ type: "error", text: err instanceof Error ? err.message : "Failed to resume campaign" });
    } finally {
      setResuming(false);
    }
  }

  async function haltCampaign() {
    if (!campaign || !isQueued) return;
    const confirmed = await confirm({
      title: "Halt campaign?",
      description: "Recipients not yet submitted will be skipped. SMS messages already queued on the phone may still send.",
      confirmLabel: "Halt Campaign",
      tone: "danger",
    });
    if (!confirmed) return;

    const token = getToken();
    if (!token) {
      router.replace("/login");
      return;
    }

    setMessage(null);
    try {
      const res = await fetch(`/api/campaigns/${campaign.id}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-access-token": token,
        },
        body: JSON.stringify({ haltCampaign: true }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || "Failed to halt campaign");
      setCampaign(json.campaign);
      replaceRecipients(json.recipients || []);
      setMessage({ type: "success", text: json.sendResult || "Campaign halted." });
    } catch (err) {
      setMessage({ type: "error", text: err instanceof Error ? err.message : "Failed to halt campaign" });
    }
  }

  useEffect(() => {
    if (!isQueued && !(campaign?.status === "halted" && pendingRecipientCount > 0)) return;
    const controller = new AbortController();
    let refreshing = false;
    // A short poll can keep Neon awake between every scheduled send.
    const timer = window.setInterval(async () => {
      if (refreshing || document.hidden || navigator.onLine === false) return;
      refreshing = true;
      try {
        await loadCampaign(controller.signal);
      } finally {
        refreshing = false;
      }
    }, 6 * 60_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [campaign, isQueued, loadCampaign, pendingRecipientCount]);

  if (loading && !campaign) {
    return (
      <main className="min-h-screen bg-gray-50" style={{ paddingTop: "var(--nav-height, 80px)" }}>
        <div className="px-4 py-10 text-center text-sm text-gray-500">Loading campaign...</div>
      </main>
    );
  }

  if (!campaign) {
    return (
      <main className="min-h-screen bg-gray-50" style={{ paddingTop: "var(--nav-height, 80px)" }}>
        <div className="mx-auto max-w-3xl px-4 py-5">
          <Link href="/jobs/campaigns" className="text-sm font-semibold text-[#c2410c]">Back to Campaigns</Link>
          <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {message?.text || "Campaign could not be loaded."}
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-gray-50" style={{ paddingTop: "var(--nav-height, 80px)" }}>
      {dialog}
      <div className="mx-auto max-w-5xl px-4 py-5">
        <div className="mb-5">
          <Link href="/jobs/campaigns" className="text-sm font-semibold text-[#c2410c]">
            Back to Campaigns
          </Link>
          <div className="mt-2 flex flex-wrap items-start justify-between gap-3">
            <div>
              {editingName ? (
                <form onSubmit={event => { event.preventDefault(); saveCampaignName(); }} className="flex flex-wrap items-end gap-2">
                  <label className="text-sm font-semibold text-gray-800">Campaign name (required)
                    <input required autoFocus value={nameDraft} onChange={event => setNameDraft(event.target.value)}
                      disabled={savingName} className="mt-1 block rounded-lg border border-gray-300 px-3 py-2 text-base" />
                  </label>
                  <button type="submit" disabled={savingName || !nameDraft.trim()} className="rounded-lg bg-[#1a3a4a] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">{savingName ? "Saving…" : "Save Name"}</button>
                  <button type="button" disabled={savingName} onClick={() => setEditingName(false)} className="rounded-lg bg-gray-100 px-3 py-2 text-sm">Cancel</button>
                </form>
              ) : (
                <div className="flex flex-wrap items-center gap-3">
                  <h1 className="text-2xl font-bold text-gray-900">{campaign.name}</h1>
                  <button type="button" onClick={() => { setNameDraft(campaign.name); setEditingName(true); }} className="rounded-lg bg-gray-100 px-3 py-2 text-sm font-semibold text-gray-700">Edit Name</button>
                </div>
              )}
              <p className="mt-1 text-sm text-gray-600">
                {campaign.channel === "sms" ? "SMS" : "Email"} {isSetupLocked ? "campaign delivery records" : "campaign builder"}
              </p>
            </div>
            <span className={`rounded-lg border px-3 py-2 text-sm font-semibold ${isSetupLocked ? "border-emerald-200 bg-emerald-50 text-emerald-800" : statusTone(canConfirm)}`}>
              {campaign.status === "sending"
                ? "Sending"
                : campaign.status === "pending"
                  ? "Pending"
                  : campaign.status === "halted"
                    ? "Halted"
                    : campaign.status === "failed"
                      ? "Failed"
                      : campaign.status === "sent"
                        ? "Sent"
                        : canConfirm ? "Ready to confirm" : "Draft setup"}
            </span>
          </div>
        </div>

        {message && (
          <div className={`mb-4 rounded-lg border px-4 py-3 text-sm ${message.type === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-amber-200 bg-amber-50 text-amber-800"}`}>
            {message.text}
          </div>
        )}

        <div className="space-y-4">
          {isSetupLocked && deliveryRecipients.length > 0 && (
            <section className="rounded-lg border border-gray-200 bg-white p-4 text-gray-900">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-gray-900">Delivery Records</h2>
                  <p className="mt-1 text-sm text-gray-600">
                    {sentRecipientCount} sent, {pendingRecipientCount} pending, {failedRecipientCount} failed, {skippedRecipientCount} skipped.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {isQueued && (
                    <>
                      <button
                        type="button"
                        onClick={() => void loadCampaign()}
                        className="rounded-lg bg-[#1a3a4a] px-3 py-2 text-sm font-semibold text-white"
                      >
                        Refresh
                      </button>
                      {ownsCampaignSender && <button
                        type="button"
                        onClick={() => void processQueue(true)}
                        className="rounded-lg border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-700"
                      >
                        Process Due
                      </button>}
                      <button
                        type="button"
                        onClick={haltCampaign}
                        className="rounded-lg bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700 ring-1 ring-rose-200"
                      >
                        Halt Campaign
                      </button>
                    </>
                  )}
                  {campaign.status === "halted" && resumableRecipientCount > 0 && (
                    <button
                      type="button"
                      onClick={resumeCampaign}
                      disabled={resuming || retrying || !ownsCampaignSender}
                      title={!ownsCampaignSender ? "The sending connection's owner must resume this campaign" : undefined}
                      className="rounded-lg bg-[#1a3a4a] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
                    >
                      {resuming ? "Resuming…" : "Resume Campaign"}
                    </button>
                  )}
                  {retryableRecipients.length > 0 && (
                    <>
                      {selectedRetryIds.length > 0 && (
                        <button type="button" onClick={() => retryFailedRecipients(selectedRetryIds)}
                          disabled={retrying || resuming || !ownsCampaignSender}
                          className="rounded-lg bg-[#1a3a4a] px-3 py-2 text-sm font-semibold text-white disabled:opacity-50">
                          Retry Selected ({selectedRetryIds.length})
                        </button>
                      )}
                      <button type="button" onClick={() => retryFailedRecipients(retryableRecipients.map(row => row.id))}
                        disabled={retrying || resuming || !ownsCampaignSender}
                        title={!ownsCampaignSender ? "The sending connection's owner must retry deliveries" : undefined}
                        className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800 ring-1 ring-amber-200 disabled:opacity-50">
                        {retrying ? "Queuing retries…" : `Retry All Failed (${retryableRecipients.length})`}
                      </button>
                    </>
                  )}
                  {!isQueued && (
                    <span className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">
                      Audit ready
                    </span>
                  )}
                </div>
              </div>
              {showOpenTracking && (
                <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold">{openCounts.opened} of {openCounts.tracked} tracked recipients opened <span className="font-normal text-gray-600">· {openCounts.totalOpens} opens recorded</span></h3>
                      <p className="mt-1 text-xs text-gray-600">Opens are estimated from image loads. Blocked images and caching can hide activity.</p>
                    </div>
                    <button type="button" onClick={() => void loadCampaign()} disabled={loading}
                      className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold disabled:opacity-50">
                      {loading ? "Refreshing…" : "Refresh opens"}
                    </button>
                  </div>
                  <div className="mt-3 flex flex-wrap items-end justify-between gap-2">
                    <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by opens">
                      {(["all", "opened", "repeat", "unopened"] as const).map(filter => (
                        <button key={filter} type="button" aria-pressed={openFilter === filter} onClick={() => updateListView({ filter })}
                          className={`rounded-lg px-3 py-2 text-xs font-semibold ring-1 ${openFilter === filter ? "bg-[#1a3a4a] text-white ring-[#1a3a4a]" : "bg-white text-gray-700 ring-gray-300"}`}>
                          {campaignOpenFilters[filter]}{filter !== "all" && ` (${openCounts[filter]})`}
                        </button>
                      ))}
                    </div>
                    <label className="flex items-center gap-2 text-xs font-semibold text-gray-700">
                      <input type="checkbox" checked={noNote} onChange={event => updateListView({ noNote: event.target.checked })} />
                      No note yet
                    </label>
                    <label className="flex items-center gap-2 text-xs font-semibold text-gray-700">
                      Sort by
                      <select value={deliveryOpenSort} onChange={event => updateListView({ sort: event.target.value as CampaignOpenSort })}
                        className="rounded-lg border border-gray-300 bg-white px-2 py-2 text-sm">
                        <option value="recipient">Recipient</option>
                        <option value="recent">Most recent likely open</option>
                        <option value="count">Most recorded opens</option>
                      </select>
                    </label>
                  </div>
                </div>
              )}
              <div className="mt-4 overflow-hidden rounded-lg border border-gray-200">
                <div className="max-h-[420px] overflow-auto">
                  <table className="min-w-full divide-y divide-gray-200 text-sm">
                    <thead className="sticky top-0 bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
                      <tr>
                        {retryableRecipients.length > 0 && <th className="px-3 py-2">
                          <input type="checkbox" aria-label="Select all failed recipients"
                            disabled={retrying || resuming || !ownsCampaignSender || (showOpenTracking && (openFilter !== "all" || noNote))}
                            checked={selectedRetryIds.length === retryableRecipients.length}
                            onChange={event => setRetrySelection(event.target.checked ? retryableRecipients.map(row => row.id) : [])} />
                        </th>}
                        <th className="px-3 py-2">Recipient</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2">Timing</th>
                        {showOpenTracking && <>
                          <th className="px-3 py-2 whitespace-nowrap">Last opened</th>
                          <th className="px-3 py-2 text-right">Opens</th>
                        </>}
                        {showOpenTracking && <th className="px-3 py-2">Follow-up</th>}
                        <th className="px-3 py-2 text-right">Message</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100 bg-white">
                      {visibleDeliveryRecipients.map((recipient) => {
                        const openStatus = campaignOpenStatus(recipient);
                        const lastOpen = openStatus === "opened" ? recipient.openTracking?.lastLikelyAt : null;
                        const lastOpenLabel = formatEmailOpenTime(lastOpen);
                        const latestNote = recipient.followUpNotes?.[0];
                        const returnHref = recipientListHref(campaignPath, { ...listView, recipientId: recipient.id });
                        return (
                          <tr key={recipient.id} id={recipientRowId(recipient.id)}
                            className={returnRecipientId === recipient.id ? "bg-orange-50" : undefined}>
                            {retryableRecipients.length > 0 && <td className="px-3 py-2">
                              {canRetryCampaignRecipient(recipient) && <input type="checkbox"
                                aria-label={`Select ${recipient.contactName || recipient.destination} for retry`}
                                disabled={retrying || resuming || !ownsCampaignSender}
                                checked={selectedRetryIds.includes(recipient.id)}
                                onChange={event => setRetrySelection(current => event.target.checked
                                  ? [...current, recipient.id] : current.filter(id => id !== recipient.id))} />}
                            </td>}
                            <td className="px-3 py-2">
                              <Link href={`/jobs/${recipient.jobId}?${new URLSearchParams({ returnTo: returnHref })}`}
                                onNavigate={() => window.history.replaceState(window.history.state, "", returnHref)}
                                className="font-semibold text-[#c2410c] underline underline-offset-2">
                                {recipient.contactName || "Unknown"}
                              </Link>
                              <div className="text-xs text-gray-500">{recipient.destination}</div>
                            </td>
                            <td className="px-3 py-2">
                              <span className={`rounded-full px-2 py-1 text-xs font-semibold ${
                                recipient.status === "sent"
                                  ? "bg-emerald-50 text-emerald-700"
                                  : recipient.status === "failed"
                                    ? "bg-rose-50 text-rose-700"
                                    : recipient.status === "skipped"
                                      ? "bg-gray-100 text-gray-700"
                                      : "bg-amber-50 text-amber-700"
                              }`}>
                                {recipient.status === "pending" && recipient.providerMessageId ? "Awaiting phone confirmation" : recipient.status}
                              </span>
                              {(recipient.status === "failed" || recipient.status === "pending") && recipient.failureReason && (
                                <p className="mt-1 max-w-xs text-xs text-rose-700">{recipient.failureReason}</p>
                              )}
                            </td>
                            <td className="px-3 py-2 text-gray-600">
                              {recipient.status === "pending" ? fmtDateTime(recipient.scheduledAt) : fmtDateTime(recipient.sentAt)}
                            </td>
                            {showOpenTracking && <td className="px-3 py-2 text-gray-600">
                              {openStatus ? <EmailOpenBadge status={openStatus} /> : "—"}
                              {lastOpen && lastOpenLabel && (
                                <time dateTime={lastOpen} className="mt-1 block whitespace-nowrap text-xs">{lastOpenLabel}</time>
                              )}
                            </td>}
                            {showOpenTracking && <td className="px-3 py-2 text-right tabular-nums text-gray-600">
                              {openStatus ? recipient.openTracking?.likelyCount ?? "—" : "—"}
                            </td>}
                            {showOpenTracking && (
                              <td className="min-w-36 max-w-60 px-3 py-2">
                                {latestNote && (
                                  <p className="line-clamp-2 break-words text-xs text-slate-700" title={latestNote.text}>{latestNote.text}</p>
                                )}
                                {recipient.status === "sent" && (
                                  <button type="button" onClick={() => setRecipientView({ id: recipient.id, mode: "note" })}
                                    className="mt-1 rounded-md px-2 py-1 text-xs font-semibold text-[#c2410c] ring-1 ring-orange-200 hover:bg-orange-50">
                                    Add note
                                  </button>
                                )}
                              </td>
                            )}
                            <td className="px-3 py-2 text-right">
                              {canRetryCampaignRecipient(recipient) && (
                                <button type="button" aria-label={`Retry ${recipient.contactName || recipient.destination}`}
                                  disabled={retrying || resuming || !ownsCampaignSender}
                                  onClick={() => retryFailedRecipients([recipient.id])}
                                  className="mr-2 rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800 disabled:opacity-50">
                                  Retry
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setRecipientView({ id: recipient.id, mode: "message" })}
                                className="rounded-lg bg-gray-100 px-3 py-2 text-xs font-semibold text-gray-700"
                              >
                                View
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                      {visibleDeliveryRecipients.length === 0 && (
                        <tr><td colSpan={4 + (showOpenTracking ? 3 : 0) + Number(retryableRecipients.length > 0)}
                          className="px-4 py-5 text-center text-gray-600">No recipients match this filter.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          )}

          {isSetupLocked ? (
            <section className="rounded-lg border border-gray-200 bg-white p-4 text-gray-900">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-gray-900">Campaign Snapshot</h2>
                  <p className="mt-1 text-sm text-gray-600">Setup is locked because this campaign has been queued or attempted.</p>
                </div>
                <span className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm font-semibold text-gray-700">
                  Read only
                </span>
              </div>
              <div className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
                <div className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Sender</div>
                  <div className="mt-1 font-semibold text-gray-900">{campaign.senderLabel || "Not recorded"}</div>
                </div>
                <div className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Audience</div>
                  <div className="mt-1 font-semibold text-gray-900">{recipients.length} recipient{recipients.length === 1 ? "" : "s"}</div>
                </div>
                {campaign.channel === "email" && (
                  <div className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2 sm:col-span-2">
                    <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Subject</div>
                    <div className="mt-1 font-semibold text-gray-900">{campaign.messageSubject || "No subject recorded"}</div>
                  </div>
                )}
                <div className="rounded-lg border border-gray-100 bg-gray-50 px-3 py-2 sm:col-span-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Message</div>
                  <div className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap text-gray-800">{campaign.messageBody || "No message recorded"}</div>
                </div>
              </div>
            </section>
          ) : (
            <>
              <section className={`rounded-lg border bg-white p-4 ${statusTone(senderReady)}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-gray-900">1. Sender</h2>
                    <p className="mt-1 text-sm text-gray-700" aria-live="polite">
                      {savingSenderId ? "Saving sender…" : senderReady
                        ? `Saved sender: ${campaign.senderLabel}`
                        : `Select a ${campaign.channel === "sms" ? "SMS" : "email"} sender.`}
                    </p>
                    {sendersLoading && <p className="mt-2 text-sm font-semibold text-gray-500">Loading senders...</p>}
                    {!sendersLoading && senders.length === 0 && <p className="mt-2 text-sm font-semibold text-rose-700">No active sender is available for this channel.</p>}
                  </div>
                  <Link href={`/jobs/settings?section=senders&channel=${campaign.channel}`} className="rounded-lg bg-white px-3 py-2 text-sm font-semibold text-gray-700 ring-1 ring-gray-200">
                    Sender Settings
                  </Link>
                </div>
                <div className="mt-4 flex flex-wrap gap-3">
                  <select
                    aria-label="Campaign sender"
                    value={savingSenderId ?? campaign.senderId ?? ""}
                    onChange={(event) => void saveSender(event.target.value)}
                    disabled={Boolean(savingSenderId) || sendersLoading || senders.length === 0}
                    className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 disabled:bg-gray-100 sm:max-w-md"
                  >
                    <option value="" disabled>Select sender</option>
                    {senders.map((sender) => (
                      <option key={sender.id} value={sender.id}>
                        {senderDisplayLabel(sender)}
                      </option>
                    ))}
                  </select>
                </div>
              </section>

              <section className={`rounded-lg border bg-white p-4 ${statusTone(audienceReady, duplicateRecipientCount > 0)}`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-gray-900">2. Audience</h2>
                    <p className="mt-1 text-sm text-gray-700">
                      {recipients.length} recipient{recipients.length === 1 ? "" : "s"} saved.
                      {duplicateRecipientCount > 0 ? ` ${duplicateRecipientCount} duplicate recipient rows need attention.` : ""}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Link href={`/jobs/campaigns/${campaign.id}/audience-builder`} className="rounded-lg bg-[#1a3a4a] px-4 py-2.5 text-sm font-semibold text-white">
                      Build Audience
                    </Link>
                    <Link href={`/jobs/campaigns/${campaign.id}/audience`} className={`rounded-lg px-4 py-2.5 text-sm font-semibold text-white ${duplicateRecipientCount > 0 ? "bg-rose-600" : "bg-gray-700"}`}>
                      {duplicateRecipientCount > 0 ? "Resolve Duplicates" : "Review Audience"}
                    </Link>
                  </div>
                </div>
              </section>

              <section className={`rounded-lg border bg-white p-4 ${statusTone(messageReady)}`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-gray-900">3. Message</h2>
                    <p className="mt-1 text-sm text-gray-700">
                      {messageReady ? "Message content is saved." : "Select a template, edit the message, preview it, and send a test."}
                    </p>
                  </div>
                  <Link href={`/jobs/campaigns/${campaign.id}/message`} className="rounded-lg bg-[#1a3a4a] px-4 py-2.5 text-sm font-semibold text-white">
                    Edit Message
                  </Link>
                </div>
              </section>

              <section className={`rounded-lg border bg-white p-4 ${statusTone(canConfirm)}`}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-gray-900">4. Confirm</h2>
                    <p className="mt-1 text-sm text-gray-700">
                      {canConfirm ? "Ready for the confirm/send step." : "Complete sender, audience, and message before confirming."}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(true)}
                    disabled={!canConfirm}
                    className="rounded-lg bg-[#e85d04] px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-gray-300"
                  >
                    Confirm Campaign
                  </button>
                </div>
              </section>
            </>
          )}
        </div>
      </div>

      {confirmOpen && !isSetupLocked && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-4 sm:items-center">
          <div className="w-full max-w-md rounded-lg bg-white shadow-xl">
            <div className="border-b border-gray-100 px-4 py-3">
              <h2 className="text-base font-bold text-gray-900">Send campaign?</h2>
            </div>
            <div className="space-y-3 p-4 text-sm">
              <div className="flex justify-between gap-4">
                <span className="text-gray-500">Channel</span>
                <span className="font-semibold text-gray-900">{campaign.channel === "sms" ? "SMS" : "Email"}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-gray-500">Recipients</span>
                <span className="font-semibold text-gray-900">{recipients.length}</span>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-gray-500">Sender</span>
                <span className="text-right font-semibold text-gray-900">{campaign.senderLabel}</span>
              </div>
              {deliveryEstimate && (
                <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                  <div className="flex justify-between gap-4">
                    <span className="text-gray-500">Limits</span>
                    <span className="text-right font-semibold text-gray-900">{deliveryEstimate.limits}</span>
                  </div>
                  <div className="mt-2 flex justify-between gap-4">
                    <span className="text-gray-500">Delivery estimate</span>
                    <span className="text-right font-semibold text-gray-900">{deliveryEstimate.estimate}</span>
                  </div>
                  {deliveryEstimate.note && (
                    <p className="mt-2 text-xs leading-5 text-gray-600">{deliveryEstimate.note}</p>
                  )}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-3 border-t border-gray-100 px-4 py-3">
              <button
                type="button"
                onClick={() => setConfirmOpen(false)}
                disabled={sending}
                className="rounded-lg bg-gray-100 px-4 py-2.5 text-sm font-semibold text-gray-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={sendCampaign}
                disabled={sending}
                className="rounded-lg bg-[#e85d04] px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:bg-gray-300"
              >
                {sending ? "Queuing..." : "Queue Campaign"}
              </button>
            </div>
          </div>
        </div>
      )}

      {viewingRecipient && recipientView && (
        <div className="fixed inset-0 z-[80] flex items-end justify-center bg-black/40 p-4 sm:items-center">
          <div role="dialog" aria-modal="true" aria-labelledby="campaign-recipient-dialog-title"
            onKeyDown={event => { if (event.key === "Escape") setRecipientView(null); }}
            className="w-full max-w-2xl rounded-lg bg-white shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-gray-100 px-4 py-3">
              <div>
                <h2 id="campaign-recipient-dialog-title" className="text-base font-bold text-gray-900">
                  {recipientView.mode === "note" ? "Add follow-up note" : "Sent message"}
                </h2>
                <p className="mt-0.5 text-xs text-gray-500">{viewingRecipient.contactName || "Unknown"} • {viewingRecipient.destination}</p>
              </div>
              <button
                type="button"
                onClick={() => setRecipientView(null)}
                autoFocus={recipientView.mode === "message"}
                className="rounded-lg bg-gray-100 px-3 py-2 text-sm font-semibold text-gray-700"
              >
                Close
              </button>
            </div>
            <div className="max-h-[70vh] overflow-auto p-4 text-sm">
              {campaign.channel === "email" && recipientView.mode === "message" && (
                <div className="mb-4 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Subject</div>
                  <div className="mt-1 font-semibold text-gray-900">{viewingRecipient.renderedSubject || "(No subject)"}</div>
                </div>
              )}
              {campaign.channel === "email" && viewingRecipient.status === "sent" && (
                <CampaignRecipientOpenHistory
                  key={`${campaignId}:${viewingRecipient.id}`}
                  campaignId={campaignId}
                  recipient={viewingRecipient}
                />
              )}
              {campaign.channel === "email" && viewingRecipient.status === "sent" && (
                <CampaignRecipientNotes
                  key={`${campaignId}:${viewingRecipient.id}:${recipientView.mode}`}
                  campaignId={campaignId}
                  recipientId={viewingRecipient.id}
                  notes={viewingRecipient.followUpNotes ?? []}
                  onSave={notes => saveRecipientNotes(viewingRecipient.id, notes)}
                  autoFocus={recipientView.mode === "note"}
                />
              )}
              {recipientView.mode === "message" && <div className="rounded-lg border border-gray-200 bg-white px-3 py-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Body</div>
                <div className="mt-2 whitespace-pre-wrap text-gray-800">{viewingRecipient.renderedBody || "(No body captured)"}</div>
              </div>}
              {recipientView.mode === "message" && viewingRecipient.providerMessageId && (
                <div className="mt-4 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
                  <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Provider message ID</div>
                  <div className="mt-1 break-all font-mono text-xs text-gray-700">{viewingRecipient.providerMessageId}</div>
                </div>
              )}
              {recipientView.mode === "message" && viewingRecipient.failureReason && (
                <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">
                  {viewingRecipient.failureReason}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
