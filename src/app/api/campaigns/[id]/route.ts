import { randomUUID } from "node:crypto";
import { campaignOpenTrackingOrigin, campaignTrackedEmailHtml } from "@/lib/campaign-open-tracking-server";
import { serializeCampaignOpenTracking } from "@/lib/campaign-open-tracking";
import { buildCampaignExclusionIndex, isExcludedFromCampaign, validExcludedCampaignIds } from "@/lib/campaign-exclusions";
import { loadCampaignExclusions, UnknownExclusionCampaignError } from "@/lib/campaign-exclusion-data";
import { NextRequest, NextResponse } from "next/server";
import { jobSmsIdentity } from "@/lib/job-sms-access";
import { requireInsulhubAuth } from "@/lib/insulhub-auth";
import {
  campaignRecipientScheduleAt,
  loadCommunicationSettings,
} from "@/lib/communication-settings";
import {
  loadCampaignQueueState,
  loadQueuedRecipients,
  processCampaignQueue,
} from "@/lib/campaign-queue";
import { canResumeCampaignRecipient, canRetryCampaignRecipient, CAMPAIGN_HALTED_REASON, CAMPAIGN_CONNECTION_HALTED_REASON } from "@/lib/campaign-resume";
import { activateCampaignScheduler } from "@/lib/campaign-scheduler";
import { deliverCommunication } from "@/lib/communication-delivery";
import { firstNameForMerge, formatNameForMerge } from "@/lib/communication-merge-fields";
import { ensureOverlaySchema, overlaySql } from "@/lib/overlay-db";

type RecipientInput = {
  jobId?: string;
  jobNumber?: number | string | null;
  contactName?: string | null;
  destination?: string | null;
  address?: string | null;
  salespersonName?: string | null;
  jobStage?: string | null;
  quoteDate?: string | null;
};

type AudienceInput = {
  name?: string;
  excludedCampaignIds?: string[];
  recipients?: RecipientInput[];
  mode?: "replace" | "add";
  senderId?: string | null;
  senderLabel?: string | null;
  templateId?: string | null;
  messageSubject?: string | null;
  messageBody?: string | null;
  test?: boolean;
  testDestination?: string | null;
  testRecipientId?: string | null;
  sendCampaign?: boolean;
  sendStub?: boolean;
  haltCampaign?: boolean;
  resumeCampaign?: boolean;
  retryFailed?: boolean;
  recipientIds?: string[];
  archiveCampaign?: boolean;
  unarchiveCampaign?: boolean;
};

type SenderRow = {
  id: string;
  channel: "email" | "sms";
  label: string;
  sender_value: string;
  provider: "stub" | "gmail" | "smsgate";
  provider_config?: Record<string, string>;
  provider_access_token?: string;
  provider_refresh_token?: string;
  provider_token_expires_at?: string | null;
  connection_status?: string;
};

type DeleteInput = {
  recipientIds?: string[];
};

function stringValue(value: unknown) {
  return typeof value === "string" ? value : "";
}

function numberValue(value: unknown) {
  return typeof value === "number" ? value : Number(value || 0);
}

function toCampaign(row: Record<string, unknown>) {
  return {
    id: stringValue(row.id),
    name: stringValue(row.name),
    channel: stringValue(row.channel),
    status: stringValue(row.status),
    senderLabel: stringValue(row.sender_label),
    senderId: stringValue(row.sender_id),
    templateId: stringValue(row.template_id),
    messageSubject: stringValue(row.message_subject),
    messageBody: stringValue(row.message_body),
    testSentAt: row.test_sent_at,
    recipientCount: numberValue(row.recipient_count),
    createdBy: stringValue(row.created_by),
    sentBy: stringValue(row.sent_by),
    sentAt: row.sent_at,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRecipient(row: Record<string, unknown>) {
  return {
    id: stringValue(row.id),
    campaignId: stringValue(row.campaign_id),
    jobId: stringValue(row.insulhub_job_id),
    jobNumber: numberValue(row.job_number),
    contactName: stringValue(row.contact_name),
    destination: stringValue(row.destination),
    address: stringValue(row.address),
    salespersonName: stringValue(row.salesperson_name),
    jobStage: stringValue(row.job_stage),
    quoteDate: row.quote_date,
    selected: Boolean(row.selected),
    status: stringValue(row.status),
    renderedSubject: stringValue(row.rendered_subject),
    renderedBody: stringValue(row.rendered_body),
    scheduledAt: row.scheduled_at,
    sentAt: row.sent_at,
    providerMessageId: stringValue(row.provider_message_id),
    failureReason: stringValue(row.failure_reason),
    openTracking: serializeCampaignOpenTracking(row),
    followUpNotes: row.follow_up_notes ?? [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function loadCampaign(id: string) {
  const rows = await overlaySql`
    SELECT *
    FROM campaigns
    WHERE id = ${id}
    LIMIT 1
  `;
  return rows[0] || null;
}

async function loadSender(id: string, ownerUserId: string) {
  const rows = await overlaySql`
    SELECT *
    FROM communication_senders
    WHERE id = ${id} AND owner_user_id = ${ownerUserId}
      AND is_active = true
    LIMIT 1
  `;
  return rows[0] || null;
}

function formatNzDate(value: unknown) {
  if (typeof value !== "string" && !(value instanceof Date)) return "No quote date";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "No quote date";
  return date.toLocaleDateString("en-NZ", {
    timeZone: "Pacific/Auckland",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function renderMergeFields(text: string, row: Record<string, unknown>) {
  const contactName = formatNameForMerge(stringValue(row.contact_name));
  const salespersonName = stringValue(row.salesperson_name);
  const values: Record<string, string> = {
    "customer name": contactName,
    "first name": firstNameForMerge(contactName),
    "job number": String(row.job_number || ""),
    address: stringValue(row.address),
    salesperson: salespersonName,
    "salesperson name": salespersonName,
    "sales rep": salespersonName,
    "sales rep name": salespersonName,
    "sales consultant": salespersonName,
    "sales consultant name": salespersonName,
    "salesperson first name": firstNameForMerge(salespersonName),
    "salesperson first": firstNameForMerge(salespersonName),
    "sales rep first name": firstNameForMerge(salespersonName),
    "sales consultant first name": firstNameForMerge(salespersonName),
    "quote date": formatNzDate(row.quote_date),
  };
  return text.replace(/\{([^}]+)\}/g, (match, key: string) => {
    const value = values[key.trim().toLowerCase()];
    return value === undefined ? match : value;
  });
}

function normalizedDestination(destination: string, channel: string) {
  const value = destination.trim().toLowerCase();
  if (channel === "email") return value;
  return value.replace(/[\s().-]/g, "");
}

function normalizeNzSmsDestination(destination: string) {
  const compact = destination.replace(/[^\d+]/g, "");
  if (compact.startsWith("+64")) return compact;
  const digits = compact.replace(/\D/g, "");
  if (digits.startsWith("0")) return `+64${digits.slice(1)}`;
  if (digits.startsWith("64")) return `+${digits}`;
  return compact;
}

function normalizeTestDestination(destination: string, channel: string) {
  return channel === "sms" ? normalizeNzSmsDestination(destination) : destination.trim();
}

function campaignIsLocked(campaign: Record<string, unknown>) {
  const status = stringValue(campaign.status);
  return status === "pending" || status === "sending" || status === "sent" || status === "failed" || status === "halted";
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const unauthorized = await requireInsulhubAuth(request);
    if (unauthorized) return unauthorized;

    await ensureOverlaySchema();
    const { id } = await params;
    const campaign = await loadCampaign(id);
    if (!campaign) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });

    const historyRecipientId = request.nextUrl.searchParams.get("openHistoryRecipientId");
    if (historyRecipientId !== null) {
      if (campaign.channel !== "email" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(historyRecipientId)) {
        return NextResponse.json({ error: "Recipient not found" }, { status: 404 });
      }

      const [recipient] = await overlaySql`
        SELECT cr.status, cr.open_tracking_token, cr.likely_open_count,
               cr.last_likely_open_at, cr.ambiguous_open_seen,
               ARRAY(
                 SELECT events.opened_at
                 FROM campaign_recipient_open_events events
                 WHERE events.recipient_id = cr.id AND events.open_tracking_token = cr.open_tracking_token
                 ORDER BY events.opened_at DESC
               ) AS opens
        FROM campaign_recipients cr
        WHERE cr.campaign_id = ${id} AND cr.id = ${historyRecipientId}::uuid AND cr.status = 'sent'
      `;
      if (!recipient) return NextResponse.json({ error: "Recipient not found" }, { status: 404 });

      return NextResponse.json({
        openTracking: serializeCampaignOpenTracking(recipient),
        opens: recipient.opens,
      }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const recipientRows = await overlaySql`
      SELECT *
      FROM campaign_recipients
      WHERE campaign_id = ${id}
      ORDER BY contact_name ASC, job_number ASC
    `;

    return NextResponse.json({
      campaign: toCampaign(campaign),
      recipients: recipientRows.map(toRecipient),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to load campaign" },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const unauthorized = await requireInsulhubAuth(request);
    if (unauthorized) return unauthorized;
    const { me } = await jobSmsIdentity(request);

    await ensureOverlaySchema();
    const { id } = await params;
    const campaign = await loadCampaign(id);
    if (!campaign) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });

    const input = (await request.json()) as AudienceInput;
    if (input.name !== undefined) {
      const name = stringValue(input.name).trim();
      if (!name) return NextResponse.json({ error: "Campaign name is required" }, { status: 400 });
      const rows = await overlaySql`
        UPDATE campaigns SET name = ${name}, updated_at = now() WHERE id = ${id} RETURNING *
      `;
      return NextResponse.json({ campaign: toCampaign(rows[0]) });
    }
    if (input.archiveCampaign || input.unarchiveCampaign) {
      const status = stringValue(campaign.status);
      if (input.archiveCampaign && status === "draft") {
        return NextResponse.json({ error: "Draft campaigns can be deleted instead of archived" }, { status: 400 });
      }

      const campaignRows = await overlaySql`
        UPDATE campaigns
        SET archived_at = ${input.archiveCampaign ? new Date().toISOString() : null}, updated_at = now()
        WHERE id = ${id}
        RETURNING *
      `;
      const recipientRows = await overlaySql`
        SELECT *
        FROM campaign_recipients
        WHERE campaign_id = ${id}
        ORDER BY contact_name ASC, job_number ASC
      `;

      return NextResponse.json({
        campaign: toCampaign(campaignRows[0]),
        recipients: recipientRows.map(toRecipient),
      });
    }

    if (input.resumeCampaign || input.retryFailed) {
      const retrying = input.retryFailed === true;
      if (retrying && (input.resumeCampaign || !["pending", "sending", "sent", "failed", "halted"].includes(stringValue(campaign.status)))) {
        return NextResponse.json({ error: "Only attempted campaigns can have failed deliveries retried" }, { status: 400 });
      }
      if (!retrying && campaign.status !== "halted") {
        return NextResponse.json({ error: "Only halted campaigns can be resumed" }, { status: 400 });
      }
      const sender = await loadSender(stringValue(campaign.sender_id), me._id) as SenderRow | null;
      if (!sender) {
        return NextResponse.json({ error: "Only the owner of the campaign's active sending connection can resume or retry it" }, { status: 403 });
      }
      if (sender.channel !== campaign.channel || (sender.provider !== "stub" && sender.connection_status !== "connected")) {
        return NextResponse.json({ error: "Reconnect the campaign's sending connection before resuming or retrying" }, { status: 400 });
      }
      const trackOpens = sender.provider === "gmail" && sender.channel === "email";
      if (trackOpens && !campaignOpenTrackingOrigin()) {
        return NextResponse.json({ error: "The public email tracking URL is unavailable." }, { status: 400 });
      }
      const recipients = await loadQueuedRecipients(id);
      if (retrying && input.recipientIds !== undefined && (!Array.isArray(input.recipientIds)
        || !input.recipientIds.length || input.recipientIds.some(id => typeof id !== "string" || !id))) {
        return NextResponse.json({ error: "Select at least one failed recipient to retry" }, { status: 400 });
      }
      const requestedIds = retrying && input.recipientIds ? new Set(input.recipientIds) : null;
      const eligible = retrying ? canRetryCampaignRecipient : canResumeCampaignRecipient;
      const resumable = recipients.filter(row => (!requestedIds || requestedIds.has(stringValue(row.id))) && row.selected === true && eligible({
        status: stringValue(row.status),
        failureReason: stringValue(row.failure_reason),
        sentAt: row.sent_at,
        providerMessageId: stringValue(row.provider_message_id),
      }));
      if (requestedIds && resumable.length !== requestedIds.size) {
        return NextResponse.json({ error: "Some selected recipients are no longer eligible failed deliveries. Refresh and try again." }, { status: 400 });
      }
      if (!resumable.length) {
        return NextResponse.json({ error: retrying ? "No failed recipients are eligible for retry" : "No recipients remain to resume" }, { status: 400 });
      }
      const settings = await loadCommunicationSettings();
      const now = new Date();
      const latestPendingAt = retrying ? Math.max(0, ...recipients
        .filter(row => row.selected === true && row.status === "pending")
        .map(row => row.scheduled_at instanceof Date ? row.scheduled_at.getTime() : row.scheduled_at ? new Date(String(row.scheduled_at)).getTime() || 0 : 0)) : 0;
      const scheduleStart = new Date(Math.max(now.getTime(), latestPendingAt));
      const schedules = resumable.map((row, index) => ({
        id: stringValue(row.id),
        scheduled_at: campaignRecipientScheduleAt(settings, sender.channel, index + (latestPendingAt > 0 ? 1 : 0), scheduleStart).toISOString(),
      }));
      // One atomic transition prevents concurrent resume requests from resetting delivery.
      // Preserve original rendered messages and every delivery record already completed.
      const campaignRows = await overlaySql`
        WITH incoming AS (
          SELECT * FROM jsonb_to_recordset(${JSON.stringify(schedules)}::jsonb)
          AS x(id uuid, scheduled_at timestamptz)
        ), resumed AS (
          UPDATE campaigns
          SET status = ${campaign.status === 'sending' ? 'sending' : 'pending'}, send_authorized_user_id = ${me._id},
              sent_at = NULL, updated_at = now()
          WHERE id = ${id} AND status = ${stringValue(campaign.status)}
          RETURNING *
        ), requeued AS (
          UPDATE campaign_recipients cr
          SET status = 'pending', failure_reason = '',
              open_tracking_token = CASE WHEN ${trackOpens}::boolean THEN gen_random_uuid() END,
              likely_open_count = 0, last_likely_open_at = NULL, ambiguous_open_seen = false,
              scheduled_at = incoming.scheduled_at, updated_at = now()
          FROM incoming, resumed
          WHERE cr.campaign_id = resumed.id AND cr.id = incoming.id
            AND cr.selected = true AND cr.status = ${retrying ? 'failed' : 'skipped'}
            AND cr.sent_at IS NULL AND COALESCE(cr.provider_message_id, '') = ''
            AND (${retrying}::boolean OR cr.failure_reason IN (${CAMPAIGN_HALTED_REASON}, ${CAMPAIGN_CONNECTION_HALTED_REASON}))
          RETURNING cr.id
        )
        SELECT resumed.*, (SELECT COUNT(*)::int FROM requeued) AS requeued_count FROM resumed
      `;
      if (!campaignRows.length || campaignRows[0].requeued_count === 0) {
        return NextResponse.json({ error: "Campaign status changed. Refresh before trying again." }, { status: 409 });
      }
      const updatedRecipients = await loadQueuedRecipients(id);
      const queue = await loadCampaignQueueState();
      const scheduler = await activateCampaignScheduler(queue.nextRunAt);
      return NextResponse.json({
        campaign: toCampaign(campaignRows[0]),
        recipients: updatedRecipients.map(toRecipient),
        sendResult: `${retrying ? "Retry queued." : "Campaign resumed."} ${numberValue(campaignRows[0].requeued_count)} recipient${numberValue(campaignRows[0].requeued_count) === 1 ? "" : "s"} queued for delivery.`
          + (scheduler.activated ? "" : " Automatic delivery could not be scheduled; use Process Due until the scheduler is configured."),
        scheduler,
      });
    }

    if (input.haltCampaign) {
      const status = stringValue(campaign.status);
      if (status !== "pending" && status !== "sending") {
        return NextResponse.json({ error: "Only pending or sending campaigns can be halted" }, { status: 400 });
      }

      await overlaySql`
        UPDATE campaign_recipients
        SET
          status = 'skipped',
          failure_reason = 'Campaign halted before delivery.',
          updated_at = now()
        WHERE campaign_id = ${id}
          AND selected = true
          AND status = 'pending'
          AND COALESCE(provider_message_id, '') = ''
      `;

      const campaignRows = await overlaySql`
        UPDATE campaigns
        SET status = 'halted', updated_at = now()
        WHERE id = ${id}
        RETURNING *
      `;

      const recipientRows = await overlaySql`
        SELECT *
        FROM campaign_recipients
        WHERE campaign_id = ${id}
        ORDER BY contact_name ASC, job_number ASC
      `;

      return NextResponse.json({
        campaign: toCampaign(campaignRows[0]),
        recipients: recipientRows.map(toRecipient),
        sendResult: "Campaign halted. Unsubmitted recipients were skipped. Messages already queued with SMSGate may still send; their status will continue to be checked.",
      });
    }

    if (input.sendCampaign || input.sendStub) {
      if (campaignIsLocked(campaign)) {
        return NextResponse.json({ error: "Campaign has already been sent" }, { status: 400 });
      }

      const channel = stringValue(campaign.channel);
      const senderLabel = stringValue(campaign.sender_label);
      const senderId = stringValue(campaign.sender_id);
      const subject = stringValue(campaign.message_subject);
      const body = stringValue(campaign.message_body);

      if (!senderLabel) return NextResponse.json({ error: "Sender is required before sending" }, { status: 400 });
      if (!senderId) return NextResponse.json({ error: "Sender record is required before sending" }, { status: 400 });
      if (channel === "email" && !subject.trim()) return NextResponse.json({ error: "Email subject is required before sending" }, { status: 400 });
      if (!body.trim()) return NextResponse.json({ error: "Message body is required before sending" }, { status: 400 });

      const sender = await loadSender(senderId, me._id) as SenderRow | null;
      if (!sender) return NextResponse.json({ error: "Choose an active sending connection belonging to your account" }, { status: 400 });
      if (sender.channel !== channel) return NextResponse.json({ error: "Sender channel does not match campaign channel" }, { status: 400 });
      if (sender.provider !== "stub" && stringValue(sender.connection_status) !== "connected") {
        return NextResponse.json({ error: "Test and connect the selected sender before sending this campaign" }, { status: 400 });
      }
      const trackOpens = channel === "email" && sender.provider === "gmail";
      const trackingOrigin = trackOpens ? campaignOpenTrackingOrigin() : null;
      if (trackOpens && !trackingOrigin) {
        return NextResponse.json({ error: "The public email tracking URL is unavailable." }, { status: 400 });
      }
      const communicationSettings = await loadCommunicationSettings();

      const recipientRows = await overlaySql`
        SELECT *
        FROM campaign_recipients
        WHERE campaign_id = ${id} AND selected = true
        ORDER BY contact_name ASC, job_number ASC
      `;
      if (recipientRows.length === 0) return NextResponse.json({ error: "At least one recipient is required before sending" }, { status: 400 });

      const counts = new Map<string, number>();
      for (const row of recipientRows) {
        const key = normalizedDestination(stringValue(row.destination), channel);
        if (!key) continue;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      const hasDuplicates = [...counts.values()].some((count) => count > 1);
      if (hasDuplicates) return NextResponse.json({ error: "Duplicate recipients must be resolved before sending" }, { status: 400 });

      const snapshots = [];
      for (const [index, row] of recipientRows.entries()) {
        const renderedSubject = renderMergeFields(subject, row);
        const renderedBody = renderMergeFields(body, row);
        const trackingToken = trackingOrigin ? randomUUID() : null;
        if (trackingOrigin && trackingToken) {
          try {
            campaignTrackedEmailHtml(renderedBody, trackingOrigin, trackingToken);
          } catch {
            return NextResponse.json({ error: "A personalised message is too long or contains invalid text for open tracking." }, { status: 400 });
          }
        }
        snapshots.push({
          open_tracking_token: trackingToken,
          id: stringValue(row.id),
          status: "pending",
          rendered_subject: renderedSubject,
          rendered_body: renderedBody,
          scheduled_at: campaignRecipientScheduleAt(communicationSettings, channel === "sms" ? "sms" : "email", index).toISOString(),
        });
      }

      const campaignRows = await overlaySql`
        WITH incoming AS (
          SELECT *
          FROM jsonb_to_recordset(${JSON.stringify(snapshots)}::jsonb) AS x(
            id uuid,
            status text,
            rendered_subject text,
            rendered_body text,
            open_tracking_token uuid,
            scheduled_at timestamptz
          )
        ), queued AS (
          UPDATE campaigns
          SET status = 'pending', send_authorized_user_id = ${me._id},
              sent_by = ${[me.firstname, me.lastname].filter(Boolean).join(' ') || me._id},
              sent_at = NULL, updated_at = now()
          WHERE id = ${id} AND status = 'draft' AND sender_id = ${senderId}
          RETURNING *
        ), prepared AS (
          UPDATE campaign_recipients cr
          SET status = incoming.status, rendered_subject = incoming.rendered_subject,
              rendered_body = incoming.rendered_body, provider_message_id = '',
              open_tracking_token = incoming.open_tracking_token,
              likely_open_count = 0, last_likely_open_at = NULL, ambiguous_open_seen = false,
              scheduled_at = incoming.scheduled_at, sent_at = NULL, failure_reason = '', updated_at = now()
          FROM incoming, queued
          WHERE cr.campaign_id = queued.id AND cr.id = incoming.id
        )
        SELECT * FROM queued
      `;
      if (!campaignRows.length) {
        return NextResponse.json({ error: "Campaign status changed. Refresh before trying again." }, { status: 409 });
      }

      const processResult = await processCampaignQueue(id, me._id);
      const updatedRecipients = await loadQueuedRecipients(id);
      const queue = await loadCampaignQueueState();
      const scheduler = queue.pendingCount > 0
        ? await activateCampaignScheduler(queue.nextRunAt)
        : { activated: true };
      const remainingQueued = snapshots.length - processResult.processedCount;
      const schedulerWarning = scheduler.activated
        ? ""
        : " Automatic delivery could not be scheduled; use Process Due until the scheduler is configured.";

      return NextResponse.json({
        campaign: toCampaign(processResult.campaign || campaignRows[0]),
        recipients: updatedRecipients.map(toRecipient),
        sendResult: (processResult.processedCount
          ? remainingQueued > 0
            ? `${processResult.processResult} ${remainingQueued} recipient${remainingQueued === 1 ? "" : "s"} remain queued.`
            : processResult.processResult
          : `${snapshots.length} recipient${snapshots.length === 1 ? "" : "s"} queued for delivery.`) + schedulerWarning,
        scheduler,
      });
    }

    if (campaignIsLocked(campaign)) {
      return NextResponse.json({ error: "Sent campaigns cannot be edited" }, { status: 400 });
    }

    if (input.senderId !== undefined || input.senderLabel !== undefined) {
      const senderId = input.senderId?.trim() || null;
      const selectedSender = senderId ? await loadSender(senderId, me._id) : null;
      if (senderId && (!selectedSender || selectedSender.channel !== campaign.channel)) {
        return NextResponse.json({ error: "Choose a sending connection belonging to your account for this channel" }, { status: 403 });
      }
      const senderLabel = selectedSender ? stringValue(selectedSender.label) : "";
      const campaignRows = await overlaySql`
        UPDATE campaigns
        SET sender_id = ${senderId}, sender_label = ${senderLabel}, test_sent_at = NULL, send_authorized_user_id = NULL, updated_at = now()
        WHERE id = ${id} AND status = 'draft'
        RETURNING *
      `;
      if (!campaignRows.length) {
        return NextResponse.json({ error: "Campaign status changed. Refresh before changing the sender." }, { status: 409 });
      }
      const recipientRows = await overlaySql`
        SELECT *
        FROM campaign_recipients
        WHERE campaign_id = ${id}
        ORDER BY contact_name ASC, job_number ASC
      `;
      return NextResponse.json({
        campaign: toCampaign(campaignRows[0]),
        recipients: recipientRows.map(toRecipient),
      });
    }

    if (
      input.templateId !== undefined ||
      input.messageSubject !== undefined ||
      input.messageBody !== undefined ||
      input.test !== undefined
    ) {
      const current = campaign;
      const templateId = input.templateId === undefined ? current.template_id : input.templateId?.trim() || null;
      const subject = input.messageSubject === undefined ? stringValue(current.message_subject) : input.messageSubject?.trim() || "";
      const body = input.messageBody === undefined ? stringValue(current.message_body) : input.messageBody?.trim() || "";
      let testResultMessage: string | undefined;

      if (input.test) {
        const channel = stringValue(current.channel);
        const senderId = stringValue(current.sender_id);
        const testDestination = normalizeTestDestination(input.testDestination?.trim() || "", channel);
        if (!testDestination) return NextResponse.json({ error: "Test destination is required" }, { status: 400 });
        if (!senderId) return NextResponse.json({ error: "Select a sender before sending a test" }, { status: 400 });
        if (channel === "email" && !subject.trim()) return NextResponse.json({ error: "Email subject is required before sending a test" }, { status: 400 });
        if (!body.trim()) return NextResponse.json({ error: "Message body is required before sending a test" }, { status: 400 });

        const sender = await loadSender(senderId, me._id) as SenderRow | null;
        if (!sender) return NextResponse.json({ error: "Choose an active sending connection belonging to your account" }, { status: 400 });
        if (sender.channel !== channel) return NextResponse.json({ error: "Sender channel does not match campaign channel" }, { status: 400 });
        let testSubject = subject;
        let testBody = body;
        const testRecipientId = input.testRecipientId?.trim();
        if (testRecipientId) {
          const recipientRows = await overlaySql`
            SELECT *
            FROM campaign_recipients
            WHERE campaign_id = ${id} AND id = ${testRecipientId}
            LIMIT 1
          `;
          if (recipientRows[0]) {
            testSubject = renderMergeFields(subject, recipientRows[0]);
            testBody = renderMergeFields(body, recipientRows[0]);
          }
        }

        const result = await deliverCommunication({
          channel: channel === "sms" ? "sms" : "email",
          provider: sender.provider,
          strictGmailConnection: sender.provider === "gmail",
          strictSmsgateConnection: sender.provider === "smsgate",
          from: stringValue(sender.sender_value),
          fromName: stringValue(sender.label),
          to: testDestination,
          subject: testSubject,
          body: testBody,
          providerConfig: sender.provider_config || {},
          accessToken: stringValue(sender.provider_access_token),
          refreshToken: stringValue(sender.provider_refresh_token),
          tokenExpiresAt: sender.provider_token_expires_at || null,
        });
        if (result.accessToken) {
          await overlaySql`
            UPDATE communication_senders
            SET
              provider_access_token = ${result.accessToken},
              provider_refresh_token = ${result.refreshToken || stringValue(sender.provider_refresh_token)},
              provider_token_expires_at = ${result.tokenExpiresAt || sender.provider_token_expires_at || null},
              connection_status = 'connected',
              updated_at = now()
            WHERE id = ${sender.id} AND owner_user_id = ${me._id}
          `;
        }
        if (!result.ok) return NextResponse.json({ error: result.failureReason || "Test send failed" }, { status: 400 });
        testResultMessage = sender.provider === "smsgate"
          ? `Test submitted to SMSGate for ${testDestination}. Check the receiving phone to confirm it arrived.`
          : `Test sent to ${testDestination}.`;
      }

      const campaignRows = await overlaySql`
        UPDATE campaigns
        SET
          template_id = ${templateId},
          message_subject = ${subject},
          message_body = ${body},
          test_sent_at = ${input.test ? new Date().toISOString() : current.test_sent_at},
          updated_at = now()
        WHERE id = ${id}
        RETURNING *
      `;
      const recipientRows = await overlaySql`
        SELECT *
        FROM campaign_recipients
        WHERE campaign_id = ${id}
        ORDER BY contact_name ASC, job_number ASC
      `;
      return NextResponse.json({
        campaign: toCampaign(campaignRows[0]),
        recipients: recipientRows.map(toRecipient),
        testResult: testResultMessage,
      });
    }

    const recipients = input.recipients || [];

    const mode = input.mode || "replace";

    if (input.excludedCampaignIds !== undefined && (!validExcludedCampaignIds(input.excludedCampaignIds)
      || input.excludedCampaignIds.some(campaignId => campaignId.toLowerCase() === id.toLowerCase()))) {
      return NextResponse.json({ error: "Choose valid other campaigns to exclude" }, { status: 400 });
    }
    const exclusionIndex = buildCampaignExclusionIndex(await loadCampaignExclusions(input.excludedCampaignIds || []));
    if (mode === "replace") {
      await overlaySql`
        DELETE FROM campaign_recipients
        WHERE campaign_id = ${id}
      `;
    }

    let excludedCount = 0;
    const rows = [];
    for (const recipient of recipients) {
      const jobId = recipient.jobId?.trim();
      const destination = recipient.destination?.trim();
      if (!jobId || !destination) continue;
      if (isExcludedFromCampaign(exclusionIndex, jobId, destination, campaign.channel === "sms" ? "sms" : "email")) {
        excludedCount += 1;
        continue;
      }

      rows.push({
        job_id: jobId,
        job_number: recipient.jobNumber ? Number(recipient.jobNumber) : null,
        contact_name: recipient.contactName?.trim() || "",
        destination,
        address: recipient.address?.trim() || "",
        salesperson_name: recipient.salespersonName?.trim() || "",
        job_stage: recipient.jobStage?.trim() || "",
        quote_date: typeof recipient.quoteDate === "string" ? recipient.quoteDate : null,
      });
    }

    if (rows.length > 0) {
      await overlaySql`
        WITH incoming AS (
          SELECT *
          FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS x(
            job_id text,
            job_number integer,
            contact_name text,
            destination text,
            address text,
            salesperson_name text,
            job_stage text,
            quote_date timestamptz
          )
        )
        INSERT INTO campaign_recipients (
          campaign_id,
          insulhub_job_id,
          job_number,
          contact_name,
          destination,
          address,
          salesperson_name,
          job_stage,
          quote_date,
          selected
        )
        SELECT
          ${id}::uuid,
          job_id,
          job_number,
          contact_name,
          destination,
          address,
          salesperson_name,
          job_stage,
          quote_date,
          true
        FROM incoming
        ON CONFLICT (campaign_id, insulhub_job_id)
        DO UPDATE SET
          job_number = EXCLUDED.job_number,
          contact_name = EXCLUDED.contact_name,
          destination = EXCLUDED.destination,
          address = EXCLUDED.address,
          salesperson_name = EXCLUDED.salesperson_name,
          job_stage = EXCLUDED.job_stage,
          quote_date = EXCLUDED.quote_date,
          selected = true,
          updated_at = now()
      `;
    }

    const countRows = await overlaySql`
      SELECT COUNT(*)::int AS count
      FROM campaign_recipients
      WHERE campaign_id = ${id} AND selected = true
    `;
    const recipientCount = Number(countRows[0]?.count || 0);

    const campaignRows = await overlaySql`
      UPDATE campaigns
      SET recipient_count = ${recipientCount}, updated_at = now()
      WHERE id = ${id}
      RETURNING *
    `;

    const recipientRows = await overlaySql`
      SELECT *
      FROM campaign_recipients
      WHERE campaign_id = ${id}
      ORDER BY contact_name ASC, job_number ASC
    `;

    return NextResponse.json({
      campaign: toCampaign(campaignRows[0]),
      recipients: recipientRows.map(toRecipient),
      excludedCount,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to save campaign audience" },
      { status: error instanceof UnknownExclusionCampaignError ? 400 : 500 }
    );
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const unauthorized = await requireInsulhubAuth(request);
    if (unauthorized) return unauthorized;

    await ensureOverlaySchema();
    const { id } = await params;
    const campaign = await loadCampaign(id);
    if (!campaign) return NextResponse.json({ error: "Campaign not found" }, { status: 404 });
    if (campaignIsLocked(campaign)) {
      return NextResponse.json({ error: "Sent campaign audiences cannot be edited" }, { status: 400 });
    }

    const { searchParams } = new URL(request.url);
    const recipientId = searchParams.get("recipientId");
    let recipientIds = recipientId ? [recipientId] : [];

    if (!recipientIds.length) {
      try {
        const input = (await request.json()) as DeleteInput;
        recipientIds = (input.recipientIds || []).filter(Boolean);
      } catch {}
    }

    if (!recipientIds.length) {
      if (stringValue(campaign.status) !== "draft") {
        return NextResponse.json({ error: "Only draft campaigns can be deleted" }, { status: 400 });
      }

      await overlaySql`
        DELETE FROM campaigns
        WHERE id = ${id}
      `;

      return NextResponse.json({ ok: true, deletedCampaign: true });
    }

    await overlaySql`
      DELETE FROM campaign_recipients
      WHERE campaign_id = ${id}
        AND id IN (
          SELECT value::uuid
          FROM jsonb_array_elements_text(${JSON.stringify(recipientIds)}::jsonb)
        )
    `;

    const countRows = await overlaySql`
      SELECT COUNT(*)::int AS count
      FROM campaign_recipients
      WHERE campaign_id = ${id} AND selected = true
    `;
    const recipientCount = Number(countRows[0]?.count || 0);

    const campaignRows = await overlaySql`
      UPDATE campaigns
      SET recipient_count = ${recipientCount}, updated_at = now()
      WHERE id = ${id}
      RETURNING *
    `;

    const recipientRows = await overlaySql`
      SELECT *
      FROM campaign_recipients
      WHERE campaign_id = ${id}
      ORDER BY contact_name ASC, job_number ASC
    `;

    return NextResponse.json({
      campaign: toCampaign(campaignRows[0]),
      recipients: recipientRows.map(toRecipient),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to remove audience recipient" },
      { status: 500 }
    );
  }
}
