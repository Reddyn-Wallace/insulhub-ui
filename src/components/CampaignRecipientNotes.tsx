"use client";

import { useRef, useState, type FormEvent } from "react";
import { campaignRecipientNoteMaxLength, type CampaignRecipientNote } from "@/lib/campaign-recipient-notes";
import { formatEmailOpenTime } from "@/lib/campaign-open-tracking";

export default function CampaignRecipientNotes({ campaignId, recipientId, notes, onSave, autoFocus }: {
  campaignId: string;
  recipientId: string;
  notes: CampaignRecipientNote[];
  onSave: (notes: CampaignRecipientNote[]) => void;
  autoFocus: boolean;
}) {
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null);
  const request = useRef<{ id: string; text: string } | null>(null);

  async function saveNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || saving) return;
    setSaving(true);
    setFeedback(null);
    if (request.current?.text !== text) request.current = { id: crypto.randomUUID(), text };
    try {
      const token = localStorage.getItem("token") || "";
      const response = await fetch(`/api/campaigns/${campaignId}/recipients/${recipientId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-access-token": token },
        body: JSON.stringify(request.current),
      });
      const result = await response.json();
      if (!response.ok) {
        throw new Error(response.status === 401 ? "Your session expired. Sign in again to save this note." : result.error);
      }
      if (localStorage.getItem("token") !== token) return;
      onSave(result.followUpNotes);
      request.current = null;
      setDraft("");
      setFeedback({ text: "Note saved." });
    } catch (error) {
      setFeedback({ text: error instanceof Error && error.message ? error.message : "Could not save the note. Please try again.", error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3 sm:p-4" aria-label="Follow-up notes">
      <h3 className="font-semibold text-[#1a3a4a]">Follow-up notes</h3>
      <form onSubmit={saveNote} className="mt-3">
        <label htmlFor="campaign-follow-up-note" className="text-sm font-medium text-slate-700">What happened?</label>
        <textarea
          id="campaign-follow-up-note"
          rows={3}
          maxLength={campaignRecipientNoteMaxLength}
          value={draft}
          onChange={event => setDraft(event.target.value)}
          disabled={saving}
          autoFocus={autoFocus}
          placeholder="Called and left a voicemail"
          className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2.5 text-sm text-slate-900 focus:border-[#1a3a4a] focus:outline-none focus:ring-1 focus:ring-[#1a3a4a]"
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-slate-600">Internal note for this email.</p>
          <button type="submit" disabled={saving || !draft.trim()}
            className="rounded-lg bg-[#1a3a4a] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {saving ? "Saving…" : "Save note"}
          </button>
        </div>
        {feedback && <p role={feedback.error ? "alert" : "status"} className={feedback.error ? "mt-2 text-rose-700" : "mt-2 text-emerald-800"}>{feedback.text}</p>}
      </form>
      {notes.length > 0 && (
        <ol className="mt-3 divide-y divide-slate-200 border-t border-slate-200" aria-label="Note history, newest first">
          {notes.map(note => (
            <li key={`${note.authorId}:${note.id}`} className="py-3 last:pb-0">
              <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-slate-600">
                <span className="font-semibold text-slate-800">{note.authorName}</span>
                <time dateTime={note.createdAt}>{formatEmailOpenTime(note.createdAt)}</time>
              </div>
              <p className="mt-1 whitespace-pre-wrap break-words text-slate-900">{note.text}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
