// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import CampaignPage from "@/app/jobs/campaigns/[id]/page";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "campaign" }), useRouter: () => router }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

const gmailSender = { id: "sender", provider: "gmail", isActive: true, label: "Gmail", channel: "email" };
const campaign = {
  id: "campaign", name: "November quotes", channel: "email", senderId: "sender",
  senderLabel: "Gmail", messageSubject: "Your quote", messageBody: "Hello",
};

it("shows unique opens, supports both sorts and filters, and reloads tracking through GET", async () => {
  vi.stubGlobal("localStorage", { getItem: () => "token" });
  const recent = { likelyCount: 1, lastLikelyAt: "2026-11-27T02:00:00Z", ambiguousSeen: false };
  const old = { likelyCount: 3, lastLikelyAt: "2026-11-26T02:00:00Z", ambiguousSeen: true };
  const firstRecordedOpen = "2026-11-26T01:42:00Z";
  let latestOpen: typeof recent | null = null;
  const fetcher = vi.fn(async (url: string) => ({
    ok: true,
    json: async () => url.includes("communication-senders") ? { senders: [gmailSender] } :
      url.includes("communication-settings") ? {} :
      url.includes("?openHistoryRecipientId=1") ? { openTracking: old, opens: [old.lastLikelyAt, firstRecordedOpen] } : {
        campaign: { ...campaign, status: "sent" },
        recipients: [
          { id: "1", status: "sent", jobId: "aroha-job", jobNumber: 545, contactName: "Aroha", destination: "aroha@example.com", openTracking: old },
          { id: "2", status: "sent", contactName: "Blake", destination: "blake@example.com", openTracking: recent },
          { id: "3", status: "sent", contactName: "Charlie", destination: "charlie@example.com", openTracking: { likelyCount: 0, ambiguousSeen: true } },
          { id: "4", status: "sent", contactName: "Dani", destination: "dani@example.com", openTracking: latestOpen },
          { id: "5", status: "sent", contactName: "Eli", destination: "eli@example.com", openTracking: { likelyCount: 0 } },
        ],
      },
  }));
  vi.stubGlobal("fetch", fetcher);

  render(<CampaignPage />);
  expect(await screen.findByRole("heading", { name: "2 of 4 tracked recipients opened · 4 opens recorded" })).toBeTruthy();
  const table = screen.getByRole("table");
  const opensColumn = within(table).getByRole("columnheader", { name: "Opens", exact: true });
  const openCount = (recipient: string) =>
    within(within(table).getByRole("row", { name: new RegExp(recipient) })).getAllByRole("cell")[(opensColumn as HTMLTableCellElement).cellIndex].textContent?.trim();
  expect(openCount("Aroha")).toBe("3");
  expect(openCount("Charlie")).toBe("0");
  expect(openCount("Dani")).toBe("—");
  fireEvent.click(screen.getByRole("button", { name: "Opened (2)" }));
  const arohaRow = within(table).getByRole("row", { name: /Aroha/ });
  expect(within(table).getByRole("columnheader", { name: "Last opened" })).toBeTruthy();
  expect(arohaRow.querySelector("time")?.dateTime).toBe(old.lastLikelyAt);
  expect(arohaRow.querySelector("time")?.textContent).toMatch(/Thu.*26 Nov 2026.*3:00/);
  expect(within(arohaRow).getByText("Opened").classList.contains("bg-emerald-50")).toBe(true);
  expect(within(arohaRow).queryByText("3 recorded")).toBeNull();
  const jobLink = new URL(within(arohaRow).getByRole("link", { name: "Aroha" }).getAttribute("href")!, location.origin);
  expect(jobLink.pathname).toBe("/jobs/aroha-job");
  expect(jobLink.searchParams.get("returnTo")).toBe("/jobs/campaigns/campaign?opens=opened&recipient=1");
  expect(within(arohaRow).queryByText("#545")).toBeNull();
  expect(within(table).queryByText("Charlie")).toBeNull();
  expect(within(table).getAllByRole("row")[1].textContent).toContain("Blake");
  fireEvent.change(screen.getByLabelText("Sort by"), { target: { value: "count" } });
  expect(within(table).getAllByRole("row")[1].textContent).toContain("Aroha");
  fireEvent.click(screen.getByRole("button", { name: "Repeat opens (1)" }));
  expect(within(table).queryByText("Blake")).toBeNull();
  expect(fetcher.mock.calls.some(([url]) => url.includes("openHistoryRecipientId"))).toBe(false);
  fireEvent.click(within(arohaRow).getByRole("button", { name: "View" }));
  expect(screen.getByText(/3 opens recorded · Last detected/)).toBeTruthy();
  const history = await screen.findByRole("list", { name: "Recorded opens, newest first" });
  expect(Array.from(history.querySelectorAll("time"), time => time.dateTime)).toEqual([old.lastLikelyAt, firstRecordedOpen]);
  expect(history.textContent).toMatch(/Thu.*26 Nov 2026.*2:42/);
  expect(screen.getByText("1 earlier open has no saved timestamp.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  fireEvent.click(screen.getByRole("button", { name: "Likely unopened (2)" }));
  const charlieRow = within(table).getByRole("row", { name: /Charlie/ });
  expect(within(charlieRow).getByText("Likely unopened").classList.contains("bg-orange-50")).toBe(true);
  expect(charlieRow.querySelector("time")).toBeNull();
  expect(within(table).getByText("Eli")).toBeTruthy();
  expect(within(table).queryByText("Dani")).toBeNull();

  latestOpen = recent;
  fireEvent.click(screen.getByRole("button", { name: "Refresh opens" }));
  expect(await screen.findByRole("heading", { name: "3 of 5 tracked recipients opened · 5 opens recorded" })).toBeTruthy();
  expect(within(table).queryByText("Dani")).toBeNull();
});

it("queues a Gmail campaign without a tracking switch or opt-in flag", async () => {
  vi.stubGlobal("localStorage", { getItem: () => "token" });
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => url.includes("communication-senders") ? { senders: [gmailSender] } :
      url.includes("communication-settings") ? {} : {
        campaign: { ...campaign, status: init?.method === "PATCH" ? "sent" : "draft" },
        recipients: [{ id: "1", status: init?.method === "PATCH" ? "sent" : "pending", contactName: "Aroha", destination: "aroha@example.com" }],
      },
  }));
  vi.stubGlobal("fetch", fetcher);

  render(<CampaignPage />);
  const confirm = await screen.findByRole("button", { name: "Confirm Campaign" });
  await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(confirm);
  expect(screen.queryByRole("checkbox", { name: "Track email opens" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Queue Campaign" }));
  await screen.findByRole("heading", { name: "Delivery Records" });
  const patch = fetcher.mock.calls.find(([, init]) => init?.method === "PATCH");
  expect(JSON.parse(String(patch?.[1]?.body))).toEqual({ sendCampaign: true });
});

it("automatically saves the selected sender, gates confirmation while saving, and restores the saved sender on failure", async () => {
  vi.stubGlobal("localStorage", { getItem: () => "token" });
  const another = { ...gmailSender, id: "another", label: "Office Gmail", senderValue: "office@example.com" };
  const draft = { ...campaign, status: "draft" };
  let finishSave: (response: Response) => void = () => {};
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("communication-senders")) return Response.json({ senders: [gmailSender, another] });
    if (url.includes("communication-settings")) return Response.json({});
    if (init?.method === "PATCH") return new Promise<Response>(resolve => { finishSave = resolve; });
    return Response.json({ campaign: draft, recipients: [{ id: "1", status: "pending", destination: "lead@example.com" }] });
  });
  vi.stubGlobal("fetch", fetcher);
  render(<CampaignPage />);
  const sender = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Campaign sender" });
  const confirm = screen.getByRole<HTMLButtonElement>("button", { name: "Confirm Campaign" });
  await waitFor(() => expect(confirm.disabled).toBe(false));

  fireEvent.change(sender, { target: { value: "another" } });
  expect(screen.queryByRole("button", { name: "Save Sender" })).toBeNull();
  expect(confirm.disabled).toBe(true);
  expect(sender.disabled).toBe(true);
  expect(JSON.parse(String(fetcher.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1]?.body))).toEqual({ senderId: "another" });
  finishSave(Response.json({ error: "Sender could not be saved" }, { status: 503 }));
  await screen.findByText("Sender could not be saved");
  expect(sender.value).toBe(gmailSender.id);

  fireEvent.change(sender, { target: { value: "another" } });
  finishSave(Response.json({ campaign: { ...draft, senderId: another.id, senderLabel: another.label } }));
  await screen.findByText("Saved sender: Office Gmail");
  expect(sender.value).toBe(another.id);
  expect(confirm.disabled).toBe(false);
  fireEvent.click(confirm);
  expect(screen.getAllByText("Office Gmail").length).toBeGreaterThan(0);
});

it("restores the filtered table and recipient, then records a note and updates the no-note view", async () => {
  window.history.replaceState(null, "", "/jobs/campaigns/campaign?opens=repeat&sort=count&noNote=1&recipient=1");
  vi.stubGlobal("localStorage", { getItem: () => "token" });
  const scrollIntoView = vi.fn();
  const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
  Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
  const tracking = { likelyCount: 2, lastLikelyAt: "2026-11-26T02:00:00Z" };
  const prior = { id: "previous", authorId: "sales", authorName: "Andrew", text: "Previous follow-up", createdAt: tracking.lastLikelyAt };
  const recipients = [
    { id: "1", jobId: "aroha-job", contactName: "Aroha", destination: "aroha@example.com", status: "sent", openTracking: tracking },
    { id: "2", contactName: "Blake", destination: "blake@example.com", status: "sent", openTracking: tracking, followUpNotes: [prior] },
  ];
  let attempts = 0;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes("communication-senders")) return Response.json({ senders: [gmailSender] });
    if (url.includes("communication-settings")) return Response.json({});
    if (url.includes("openHistoryRecipientId")) return Response.json({ openTracking: tracking, opens: [] });
    if (init?.method === "POST") {
      if (++attempts === 1) return Response.json({ error: "Could not save the note. Please try again." }, { status: 500 });
      return Response.json({ followUpNotes: [{ ...prior, ...JSON.parse(String(init.body)) }] });
    }
    return Response.json({ campaign: { ...campaign, status: "sent" }, recipients });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    render(<CampaignPage />);
    const table = await screen.findByRole("table");
    expect(screen.getByRole("button", { name: "Repeat opens (2)" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort by" }).value).toBe("count");
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "No note yet" }).checked).toBe(true);
    expect(within(table).queryByText("Blake")).toBeNull();
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollIntoView.mock.contexts[0].id).toBe("campaign-recipient-1");

    const resumeUrl = window.location.href;
    fireEvent.click(screen.getByRole("button", { name: "All recipients" }));
    expect(screen.getByRole("button", { name: "All recipients" }).getAttribute("aria-pressed")).toBe("true");
    window.history.replaceState(null, "", resumeUrl);
    fireEvent(window, new PopStateEvent("popstate"));
    expect(screen.getByRole("button", { name: "Repeat opens (2)" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(within(table).getByRole("button", { name: "Add note" }));
    const dialog = screen.getByRole("dialog", { name: "Add follow-up note" });
    const note = within(dialog).getByRole<HTMLTextAreaElement>("textbox", { name: "What happened?" });
    const save = within(dialog).getByRole("button", { name: "Save note" });
    fireEvent.change(note, { target: { value: "Called and left a voicemail" } });
    fireEvent.click(save);
    await within(dialog).findByRole("alert");
    expect(note.value).toBe("Called and left a voicemail");
    fireEvent.click(save);
    await within(dialog).findByText("Note saved.");
    const writes = fetcher.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes[0][0]).toBe("/api/campaigns/campaign/recipients/1/notes");
    expect(writes[0][1]?.body).toBe(writes[1][1]?.body);
    expect(within(table).queryByText("Aroha")).toBeNull();
    expect(within(dialog).getByText("Andrew")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "No note yet" }));
    const row = within(table).getByRole("row", { name: /Aroha/ });
    expect(within(row).getByText("Called and left a voicemail")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "View" }));
    expect(within(screen.getByRole("dialog")).getByRole("list", { name: "Note history, newest first" }).textContent)
      .toContain("Called and left a voicemail");
  } finally {
    if (originalScroll) Object.defineProperty(Element.prototype, "scrollIntoView", originalScroll);
    else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  }
});
