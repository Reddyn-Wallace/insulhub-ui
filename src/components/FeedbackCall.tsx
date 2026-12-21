import { useState } from "react";
import { lastCall } from "@/lib/feedback-call";

type Props = {
  children?: React.ReactNode;
  installed: boolean;
  notes?: string;
  saving: boolean;
  onSave: (feedback: string) => Promise<void>;
};

export default function FeedbackCall({ children, installed, notes, saving, onSave }: Props) {
  const call = lastCall(notes);
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  function close() {
    setOpen(false);
    setFeedback("");
    setError("");
  }

  return (
    <div className="flex items-start gap-2 rounded-lg border border-gray-100 px-2.5 py-2">
      <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full ${call ? "bg-emerald-100 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
        <svg aria-hidden="true" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
          <path d="M4 3h16a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H9l-6 4V5a2 2 0 0 1 1-2Z" />
          <path d="M7 8h11M7 13h7" />
        </svg>
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-gray-900">Feedback call</span>
          {call ? (
            <span className="ml-auto rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">✓ Done</span>
          ) : !installed ? (
            <span className="ml-auto text-xs text-gray-500">Available after installation</span>
          ) : !open && (
            <button type="button" disabled={saving} onClick={() => setOpen(true)}
              className="rounded-lg bg-[#1a3a4a] px-2.5 py-1.5 text-xs font-semibold text-white disabled:opacity-40">Record call</button>
          )}
        </div>
        {call ? (
          <>
            {call.feedback && <p className="mt-1 break-words text-sm text-gray-800">{call.feedback}</p>}
            <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3 text-xs text-gray-500">
              <span>{call.caller} · {call.date}</span>
              {installed && children}
            </div>
          </>
        ) : installed && open && (
          <form className="mt-2 space-y-1 text-xs" onSubmit={async event => {
            event.preventDefault();
            if (saving || !feedback.trim()) return;
            setError("");
            try {
              await onSave(feedback.trim());
              close();
            } catch (err) {
              setError(err instanceof Error ? err.message : "Couldn’t save feedback. Try again.");
            }
          }}>
            <textarea autoFocus required rows={2} disabled={saving} aria-label="Customer feedback" placeholder="What did the customer say?"
              className="w-full rounded-lg border border-gray-200 p-2 text-sm" value={feedback} onChange={e => setFeedback(e.target.value)} />
            {error && <p role="alert" className="text-red-700">{error}</p>}
            <div className="flex gap-3 font-semibold">
              <button disabled={saving || !feedback.trim()} className="rounded-lg bg-[#1a3a4a] px-3 py-2 text-white disabled:opacity-40">{saving ? "Saving…" : "Save feedback"}</button>
              <button type="button" disabled={saving} onClick={close}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
