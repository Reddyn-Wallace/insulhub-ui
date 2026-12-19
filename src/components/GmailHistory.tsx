"use client";
import { useState, useEffect } from "react";
import { conversationText } from "@/lib/gmail/messages";
type Mail = {
  thread_id: string;
  message_id: string;
  subject: string;
  sent_at: string;
  body: string;
  author: string;
  outgoing: boolean;
};
export default function GmailHistory({ job }: { job: string }) {
  const [rows, setRows] = useState<Mail[]>([]);
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const r = await fetch("/api/gmail", {
          method: "POST",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            "x-access-token": localStorage.getItem("token") || "",
          },
          body: JSON.stringify({ action: "history", job }),
        });
        if (!r.ok) throw Error();
        const data = await r.json();
        if (!controller.signal.aborted) {
          setRows(data.messages || []);
          setError(false);
        }
      } catch {
        if (!controller.signal.aborted) setError(true);
      }
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.removeEventListener("focus", refresh);
    };
  }, [job, attempt]);
  if (error)
    return (
      <button className="text-xs text-amber-800" onClick={() => retry((a) => a + 1)}>
        Gmail history unavailable · Retry
      </button>
    );
  if (!rows.length) return null;
  const groups = new Map<string, Mail[]>();
  for (const row of rows) groups.set(row.thread_id, [...(groups.get(row.thread_id) || []), row]);
  return (
    <section className="my-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-800">
      <h3 className="mb-2 font-semibold">Gmail conversations · {groups.size}</h3>
      {[...groups].map(([id, list]) => (
        <details key={id} className="border-t border-slate-100 py-2">
          <summary className="cursor-pointer break-words font-medium">
            {list[0].subject || "No subject"} ({list.length})
            <div className="truncate text-xs font-normal text-slate-500">
              {list[0].author} · {conversationText(list[0].body)}
            </div>
          </summary>
          {list.map((m) => (
            <article
              key={m.message_id}
              className={"mt-2 rounded-lg p-3 " + (m.outgoing ? "bg-slate-50" : "bg-teal-50")}
            >
              <div className="mb-2 break-all text-xs font-semibold">
                {m.author} ·{" "}
                {new Date(m.sent_at).toLocaleString("en-NZ", {
                  timeZone: "Pacific/Auckland",
                  dateStyle: "medium",
                  timeStyle: "short",
                })}
              </div>
              <p className="whitespace-pre-wrap break-words">
                {conversationText(m.body) || "No text content"}
              </p>
              {conversationText(m.body) !== m.body && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs">Show original text</summary>
                  <p className="whitespace-pre-wrap break-words">{m.body}</p>
                </details>
              )}
            </article>
          ))}
        </details>
      ))}
    </section>
  );
}
