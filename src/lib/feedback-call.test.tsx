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
    if (!variables?.input) return { job: { stage: "COMPLETED", notes } };
    notes = (variables.input as {notes: string}).notes;
    return { updateJob: { notes } };
  });
  const original = notes;
  notes += "\nAnother staff note";
  const result = await recordCall("1", original, "Very happy - tidy\ncrew");
  expect(result.startsWith(original + "\nAnother staff note\n")).toBe(true);
  await expect(recordCall("1", original, "")).rejects.toThrow("Another call");
  expect(lastCall(result + "\nOther note")).toMatchObject({ caller: "Olivia O’Neill", feedback: "Very happy - tidy crew" });
});

it("preserves feedback on failure and closes on success", async () => {
  const save = vi.fn().mockRejectedValueOnce(Error("Offline")).mockResolvedValueOnce(undefined);
  render(<FeedbackCall phone="021 123" saving={false} onSave={save} />);
  fireEvent.click(screen.getByText("Log call"));
  expect(screen.queryByRole("radio")).toBeNull();
  expect(screen.getByRole("link").getAttribute("href")).toBe("tel:021123");
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Loved it" } });
  fireEvent.click(screen.getByText("Mark as called"));
  await screen.findByText("Offline");
  expect(screen.getByDisplayValue("Loved it")).toBeTruthy();
  fireEvent.click(screen.getByText("Mark as called"));
  await screen.findByText("Log call");
  expect(save).toHaveBeenLastCalledWith("Loved it");
});
