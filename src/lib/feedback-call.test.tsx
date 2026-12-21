// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import FeedbackCall from "@/components/FeedbackCall";
import { lastCall, recordCall } from "./feedback-call";
import { gql } from "./graphql";

vi.mock("./graphql", () => ({ gql: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

it("appends the caller and feedback to fresh notes", async () => {
  vi.stubGlobal("localStorage", { getItem: () => JSON.stringify({ firstname: "Olivia", lastname: "O’Neill" }) });
  let notes = "Office note\n[INSTALL_META]\nstatus: confirmed\n[/INSTALL_META]";
  vi.mocked(gql).mockImplementation(async (_, variables) => {
    if (!variables?.input) return { job: { installation: { installStatus: "INSTALLED_AS_QUOTED" }, notes } };
    notes = (variables.input as {notes: string}).notes;
    return { updateJob: { notes } };
  });
  const original = notes;
  notes += "\nAnother staff note";
  const result = await recordCall("1", original, "Very happy - tidy\ncrew");
  expect(result.startsWith(original + "\nAnother staff note\n")).toBe(true);
  await expect(recordCall("1", original, "Another note")).rejects.toThrow("Another call");
  expect(lastCall(result + "\nOther note")).toMatchObject({ caller: "Olivia O’Neill", feedback: "Very happy - tidy crew" });
});

it("preserves feedback on failure and closes on success", async () => {
  const save = vi.fn().mockRejectedValueOnce(Error("Offline")).mockResolvedValueOnce(undefined);
  render(<FeedbackCall installed saving={false} onSave={save} />);
  fireEvent.click(screen.getByText("Record call"));
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  const submit = screen.getByText("Save feedback");
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "   " } });
  expect(submit).toHaveProperty("disabled", true);
  fireEvent.submit(submit.closest("form")!);
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Loved it" } });
  fireEvent.click(screen.getByText("Save feedback"));
  await screen.findByText("Offline");
  expect(screen.getByDisplayValue("Loved it")).toBeTruthy();
  fireEvent.click(screen.getByText("Save feedback"));
  await screen.findByText("Record call");
  expect(save).toHaveBeenLastCalledWith("Loved it");
});

it("checks fresh install status even if a job has been completed", async () => {
  vi.stubGlobal("localStorage", { getItem: () => '{"firstname":"Olivia"}' });
  vi.mocked(gql).mockReset().mockResolvedValueOnce({ job: { stage: "COMPLETED", installation: null } });
  await expect(recordCall("1", undefined, "Customer happy")).rejects.toThrow("Mark the job as installed");
  expect(gql).toHaveBeenCalledTimes(1);
});

it("rejects blank feedback before accessing job data", async () => {
  vi.mocked(gql).mockClear();
  await expect(recordCall("1", undefined, " \n  ")).rejects.toThrow("Add a note");
  expect(gql).not.toHaveBeenCalled();
});
