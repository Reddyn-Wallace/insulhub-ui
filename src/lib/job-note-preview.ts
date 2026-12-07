import { displayFollowupNotes } from "@/lib/dead-followups/note-display";

export const INSTALL_META_START = "[INSTALL_META]";
export const INSTALL_META_END = "[/INSTALL_META]";

export function stripInstallMeta(notes?: string | null) {
  const text = notes || "";
  const block = new RegExp(`\n?${INSTALL_META_START.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([\\s\\S]*?)${INSTALL_META_END.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\n?`, "m");
  return text
    .replace(block, "\n")
    .replace(/^status:\s*.*$/gim, "")
    .replace(/^note:\s*.*$/gim, "")
    .replace(/^council_approval_na:\s*.*$/gim, "")
    .replace(/^install_scope:\s*.*$/gim, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function latestJobNote(notes?: string | null) {
  const visibleNotes = stripInstallMeta(notes);
  // Notes are appended in storage order. Stamps mark the start of multiline entries.
  const entries = visibleNotes.split(/\r?\n(?=\d{1,2}\/\d{1,2}\/\d{2,4} - |\[Dead quote follow-up [a-f\d-]{36}\])/i);
  return displayFollowupNotes(entries.at(-1)).trim().replace(/\s+/g, " ");
}
