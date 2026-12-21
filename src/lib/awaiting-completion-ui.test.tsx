// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import JobsPage from "@/app/jobs/page";
import JobsLayout from "@/app/jobs/layout";
const mocks = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), prefetch: vi.fn(), requests: [] as Record<string, unknown>[], params: new URLSearchParams("stage=JOBS") }));
vi.mock("@/lib/installation-splits/client", () => ({loadSplits:async()=>({}),loadPendingSplits:async()=>({}),getSplitRevision:()=>0}));
vi.mock("next/navigation", () => ({ useRouter: () => mocks, usePathname: () => "/jobs", useSearchParams: () => mocks.params }));
vi.mock("@/lib/graphql", () => ({ gql: async (query: string, variables: Record<string, unknown> = {}) => {
  if (query.includes("query Users")) return { users: { results: [] } };
  if (query.includes("query EmailLogs")) return { listEmailLogs: { results: [] } };
  if (query.includes("query Jobs(")) mocks.requests.push(variables);
  return { jobs: { total: 3, results: [
    { _id: "installed", jobNumber: 26487, notes: "Booked job note", stage: "INVOICE", updatedAt: "2026-08-03", installation: { installStatus: "INSTALLED_AS_QUOTED", installDate: "2026-07-23" }, client: { contactDetails: { name: "Installed customer" } } },
    { _id: "completed", jobNumber: 1, stage: "COMPLETED", updatedAt: "2026-08-03", installation: { installStatus: "INSTALLED_AS_QUOTED" }, client: { contactDetails: { name: "Completed customer" } } },
    { _id: "pending", jobNumber: 2, notes: "Old status\n07/12/26 - Waiting for customer to confirm access\nCall on Friday - Olivia\n[INSTALL_META]\nstatus: pencilled\n[/INSTALL_META]", stage: "INSTALLATION", updatedAt: "2026-08-03", client: { contactDetails: { name: "Pending customer" } } },
  ] } };
} }));
beforeEach(() => {
  mocks.requests = [];
  for (const name of ["localStorage", "sessionStorage"]) {
    const values = new Map<string, string>();
    vi.stubGlobal(name, { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), clear: () => values.clear(), removeItem: (key: string) => values.delete(key) });
  }
});
afterEach(() => { cleanup(); localStorage.clear(); sessionStorage.clear(); mocks.params = new URLSearchParams("stage=JOBS"); vi.clearAllMocks(); });
it("keeps installed and upcoming jobs together until completed", async () => {
  localStorage.setItem("token", "test");
  render(<JobsPage />);
  expect(await screen.findByText("Installed customer")).toBeTruthy();
  expect(screen.queryByText("Completed customer")).toBeNull();
  expect(screen.getByText("Installed customer").closest("a")?.textContent).toContain("To call");
  expect(screen.getByText("Pending customer").closest("a")?.textContent).toContain("After install");
  expect(screen.getByText("Pending customer")).toBeTruthy();
  expect(screen.getByText("Installed customer").closest("a")?.firstElementChild?.className).toContain("bg-[#D2E4D8]");
  expect(screen.getByText("Pending customer").closest("a")?.firstElementChild?.className).toContain("bg-red-50/40");
  expect(screen.queryByRole("group", {name:"Filter by installation status"})).toBeNull();
  expect(screen.getByRole("button", {name:"Filters"})).toBeTruthy();
  expect(screen.getByRole("button", { name: /Sort: Install date Earliest first/ })).toBeTruthy();
  expect(screen.getByText("Installed customer").closest("a")?.getAttribute("href")).toContain("returnTo=%2Fjobs%3Fstage%3DJOBS");
});
it("removes the separate queue from navigation", () => {
  render(<JobsLayout><div /></JobsLayout>);
  fireEvent.click(screen.getByRole("button", { name: "More" }));
  expect(screen.queryByRole("button", { name: "Awaiting completion" })).toBeNull();
  expect(screen.getByRole("button", { name: "Completion" })).toBeTruthy();
});
it("redirects old queue links to Jobs", async () => {
  mocks.params = new URLSearchParams("stage=AWAITING_COMPLETION");
  localStorage.setItem("token", "test");
  render(<JobsPage />);
  await screen.findByText("Pending customer");
  expect(mocks.replace).toHaveBeenCalledWith("/jobs?stage=JOBS");
});

it("loads only active job stages instead of scanning the entire history", async () => {
  localStorage.setItem("token", "test");
  render(<JobsPage />);
  await screen.findByText("Pending customer");
  await waitFor(() => expect(mocks.requests.length).toBeGreaterThan(0));
  expect(mocks.requests.every((request) => Array.isArray(request.stages))).toBe(true);
  expect(mocks.requests).toContainEqual({ stages: ["SCHEDULED", "INSTALLATION", "INVOICE"], includeNotes: true, skip: 0, limit: 5000 });
});

it("shows the latest note on undated jobs", async () => {
  localStorage.setItem("token", "test");
  render(<JobsPage />);
  await screen.findByText("Pending customer");
  expect(screen.getByTitle("07/12/26 - Waiting for customer to confirm access Call on Friday - Olivia")).toBeTruthy();
  expect(screen.queryByText(/Old status|Booked job note|pencilled/)).toBeNull();
  expect(screen.getAllByText("Latest note")).toHaveLength(1);
});

it("loads feedback status for completed jobs", async () => {
  mocks.params = new URLSearchParams("stage=COMPLETED");
  localStorage.setItem("token", "test");
  render(<JobsPage />);
  const card = (await screen.findByText("Completed customer")).closest("a");
  expect(card?.textContent).toContain("Feedback callTo call");
  expect(mocks.requests).toContainEqual(expect.objectContaining({ stages: ["COMPLETED"], includeNotes: true }));
});
