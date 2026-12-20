import { useState } from "react";
import { lastCall } from "@/lib/feedback-call";

type Props = {
  children?: React.ReactNode;
  installed: boolean;
  notes?: string;
  phone?: string;
  saving: boolean;
  onSave: (feedback: string) => Promise<void>;
};

export default function FeedbackCall({ children, installed, notes, phone, saving, onSave }: Props) {
  const call = lastCall(notes);
  const [open, setOpen] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [error, setError] = useState("");

  function close() {
    setOpen(false);
    setFeedback("");
    setError("");
  }

  if (call) {
    const summary = <>
      <span className="font-semibold text-emerald-700">✓ Called</span>
      <span className="ml-2">{call.caller} · {call.date}</span>
    </>;
    return <div className="flex flex-wrap items-center justify-between gap-x-2 px-2.5 text-xs">
      {call.feedback ? (
      <details className="min-w-0 py-1.5 text-gray-600">
        <summary className="cursor-pointer">{summary} · <span className="underline">Feedback</span></summary>
        <p className="mt-1 break-words text-gray-800">{call.feedback}</p>
      </details>
    ) : <p className="min-w-0 py-1.5 text-gray-600">{summary}</p>}
      {installed && children}
    </div>;
  }

  return (
    <div className="px-2.5 py-1 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium text-gray-700">Feedback call</span>
        {!installed ? (
          <span className="py-1 text-gray-500">Available after installation</span>
        ) : !open ? (
          <button type="button" disabled={saving} onClick={() => setOpen(true)}
            className="py-1 font-semibold text-teal-700">Log call</button>
        ) : phone && (
          <a className="py-1 font-semibold text-teal-700 underline" href={`tel:${phone.replace(/[^\d+]/g, "")}`}>Call {phone}</a>
        )}
      </div>
      {installed && open && <form className="mt-1 space-y-1" onSubmit={async event => {
        event.preventDefault();
        if (saving) return;
        setError("");
        try {
          await onSave(feedback);
          close();
        } catch (err) {
          setError(err instanceof Error ? err.message : "Couldn’t save the call. Try again.");
        }
      }}>
        <textarea rows={2} disabled={saving} aria-label="Customer feedback" placeholder="Customer feedback (optional)"
          className="w-full rounded-lg border border-gray-200 p-2 text-sm" value={feedback} onChange={e => setFeedback(e.target.value)} />
        {error && <p role="alert" className="text-red-700">{error}</p>}
        <div className="flex gap-3 font-semibold">
          <button disabled={saving} className="rounded-lg bg-[#1a3a4a] px-3 py-2 text-white disabled:opacity-40">{saving ? "Saving…" : "Mark as called"}</button>
          <button type="button" disabled={saving} onClick={close}>Cancel</button>
        </div>
      </form>}
    </div>
  );
}
