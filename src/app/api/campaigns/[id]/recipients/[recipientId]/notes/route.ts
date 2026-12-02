import { NextRequest, NextResponse } from "next/server";
import { campaignRecipientNoteMaxLength, type CampaignRecipientNote } from "@/lib/campaign-recipient-notes";
import { requireInsulhubAuth } from "@/lib/insulhub-auth";
import { jobSmsIdentity } from "@/lib/job-sms-access";
import { ensureOverlaySchema, overlaySql } from "@/lib/overlay-db";

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; recipientId: string }> },
) {
  try {
    const unauthorized = await requireInsulhubAuth(request);
    if (unauthorized) return unauthorized;
    const { id, recipientId } = await params;
    if (!uuid.test(id) || !uuid.test(recipientId)) {
      return NextResponse.json({ error: "Sent campaign email not found" }, { status: 404 });
    }

    const body = await request.json().catch(() => null);
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text || text.length > campaignRecipientNoteMaxLength || text.includes("\u0000")
       || typeof body.id !== "string" || !uuid.test(body.id)) {
      return NextResponse.json({
        error: `Enter a note of up to ${campaignRecipientNoteMaxLength.toLocaleString("en-NZ")} characters.`,
      }, { status: 400 });
    }

    const { me } = await jobSmsIdentity(request);
    const note: CampaignRecipientNote = {
      id: body.id.toLowerCase(),
      text,
      authorId: me._id,
      authorName: [me.firstname, me.lastname].filter(Boolean).join(" ").trim() || "CRM user",
      createdAt: new Date().toISOString(),
    };
    await ensureOverlaySchema();
    const [recipient] = await overlaySql`
      UPDATE campaign_recipients AS recipient
      SET follow_up_notes = CASE
        WHEN recipient.follow_up_notes @> ${JSON.stringify([{ id: note.id, authorId: note.authorId }])}::jsonb
          THEN recipient.follow_up_notes
        ELSE jsonb_build_array(${JSON.stringify(note)}::jsonb) || recipient.follow_up_notes
      END
      FROM campaigns AS campaign
      WHERE recipient.id = ${recipientId}::uuid AND recipient.campaign_id = ${id}::uuid
        AND recipient.status = 'sent' AND campaign.id = recipient.campaign_id AND campaign.channel = 'email'
      RETURNING recipient.follow_up_notes
    `;
    if (!recipient) return NextResponse.json({ error: "Sent campaign email not found" }, { status: 404 });

    return NextResponse.json({ followUpNotes: recipient.follow_up_notes }, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Unauthorized") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    return NextResponse.json({ error: "Could not save the note. Please try again." }, { status: 500 });
  }
}
