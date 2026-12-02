// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AudienceBuilder from "@/app/jobs/campaigns/[id]/audience-builder/page";

const { jobs, router } = vi.hoisted(() => {
  function job(id: number, name: string, installDate?: string, stage = "COMPLETED") {
    return {
      _id: String(id),
      jobNumber: id,
      stage,
      installation: { installDate },
      client: { contactDetails: { name, email: `job${id}@example.com` } },
    };
  }
  return {
    router: { replace: vi.fn() },
    jobs: [
      job(1, "Before the range", "2026-09-26T11:59:59.999Z"),
      job(2, "Start of the range", "2026-09-26T12:00:00Z"),
      job(3, "End of the range", "2026-09-27T10:59:59.999Z"),
      job(4, "After the range", "2026-09-27T11:00:00Z"),
      job(5, "Date only", "2026-09-27"),
      job(6, "Undated"),
      job(7, "Invalid date", "not a date"),
      job(8, "Scheduled job", "2026-09-27", "SCHEDULED"),
    ],
  };
});

vi.mock("next/navigation", () => ({ useParams: () => ({ id: "campaign" }), useRouter: () => router }));
vi.mock("@/lib/graphql", () => ({
  gql: vi.fn(async (query: string, variables?: { stages: string[] }) => {
    if (!variables) return { users: { results: [] } };
    // Return installation dates only when the job query actually requests them.
    return { jobs: {
      results: jobs.filter((job) => variables.stages.includes(job.stage)).map((job) => ({
        ...job, installation: /installation\s*\{[^}]*\binstallDate\b/.test(query) ? job.installation : undefined,
      })),
    } };
  }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function openAudience(channel: "email" | "sms" = "email") {
  vi.stubGlobal("localStorage", { getItem: () => "test-token" });
  const campaign = { id: "campaign", name: "Test", channel, status: "draft", recipientCount: 0 };
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => ({
    ok: true,
    json: async () => {
      const recipients = init?.method === "PATCH" ? JSON.parse(String(init.body)).recipients : [];
      return { campaign: { ...campaign, recipientCount: recipients.length }, recipients };
    },
  }));
  vi.stubGlobal("fetch", fetcher);
  render(<AudienceBuilder />);
  await screen.findByText("1 jobs match the current filters.");
  return fetcher;
}

function chooseStatus(value: string) {
  fireEvent.change(screen.getByRole("combobox", { name: "Status" }), { target: { value } });
}

function dateBound(boundary: "from" | "to", value: string) {
  fireEvent.change(screen.getByLabelText(`Installation date ${boundary}`), { target: { value } });
}

function apply() {
  fireEvent.click(screen.getByRole("button", { name: "Apply Filters" }));
}

it("uses inclusive New Zealand days for the count, preview and saved recipient list on the spring clock change", async () => {
  const fetcher = await openAudience();
  expect(screen.queryByLabelText("Installation date from")).toBeNull();
  chooseStatus("COMPLETED");
  dateBound("from", "2026-09-27");
  dateBound("to", "2026-09-27");
  expect(screen.getByText("3 jobs match the current filters.")).toBeTruthy();
  apply();
  for (const name of ["Start of the range", "End of the range", "Date only"]) {
    expect(screen.getByText(name)).toBeTruthy();
  }
  for (const name of ["Before the range", "After the range", "Undated", "Invalid date", "Scheduled job"]) {
    expect(screen.queryByText(name)).toBeNull();
  }
  fireEvent.click(screen.getByRole("button", { name: "Add Selected to Audience" }));
  await screen.findByText("3 new recipients added to the audience.");
  const patch = fetcher.mock.calls.find(([, init]) => init?.method === "PATCH")?.[1];
  const body = JSON.parse(String(patch?.body));
  expect(body.mode).toBe("add");
  expect(body.recipients.map((row: { jobId: string }) => row.jobId).sort()).toEqual(["2", "3", "5"]);
});

it("supports either bound alone, clears stale selections on date edits, and includes undated jobs when blank", async () => {
  await openAudience();
  chooseStatus("COMPLETED");
  expect(screen.getByText("7 jobs match the current filters.")).toBeTruthy();
  apply();
  expect(screen.getByText("Undated")).toBeTruthy();

  dateBound("from", "2026-09-27");
  expect((screen.getByRole("button", { name: "Add Selected to Audience" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("4 jobs match the current filters.")).toBeTruthy();
  apply();
  expect(screen.getByText("After the range")).toBeTruthy();
  expect(screen.queryByText("Undated")).toBeNull();

  dateBound("from", "");
  dateBound("to", "2026-09-27");
  expect(screen.getByText("4 jobs match the current filters.")).toBeTruthy();
  apply();
  expect(screen.getByText("Before the range")).toBeTruthy();
  expect(screen.queryByText("After the range")).toBeNull();

  dateBound("from", "2026-09-28");
  expect(screen.getByRole("alert").textContent).toMatch(/from date must be on or before/i);
  expect((screen.getByRole("button", { name: "Apply Filters" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "Add Selected to Audience" }) as HTMLButtonElement).disabled).toBe(true);

  chooseStatus("SCHEDULED");
  expect(screen.queryByLabelText("Installation date from")).toBeNull();
  expect(screen.getByText("1 jobs match the current filters.")).toBeTruthy();
  expect((screen.getByRole("button", { name: "Apply Filters" }) as HTMLButtonElement).disabled).toBe(false);
});

it("does not expose completed jobs or their date filters for SMS", async () => {
  await openAudience("sms");
  expect(screen.queryByRole("option", { name: "Completed" })).toBeNull();
  expect(screen.queryByLabelText("Installation date from")).toBeNull();
  expect(screen.queryByLabelText("Installation date to")).toBeNull();
});
