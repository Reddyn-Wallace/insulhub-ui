// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, expect, it, vi } from "vitest";
const file = (name: string) => readFileSync("extension/gmail/" + name, "utf8");
afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it("only requests CRM, Gmail and side panel access", () => {
  const manifest = JSON.parse(file("manifest.json"));
  expect(manifest.permissions).toEqual(["sidePanel"]);
  expect(manifest.host_permissions).toEqual([
    "https://mail.google.com/*",
    "https://insulhub-ui.vercel.app/*",
  ]);
  for (const name of ["inbox", "background", "panel", "crm"])
    expect(() => new Function(file(name + ".js"))).not.toThrow();
});
it("batches Gmail rows, formats NZ quotes and clears badges when switching accounts", async () => {
  vi.useFakeTimers();
  document.body.innerHTML =
    '<header role="banner"><a aria-label="Google Account (staff@example.test)"></a></header><main role="main"><table><tbody><tr><td><span class="y6" data-legacy-thread-id="abcdef123">Question</span></td></tr></tbody></table></main>';
  const sendMessage = vi
    .fn()
    .mockResolvedValueOnce({ badges: { abcdef123: { status: "Quoted", total: 8450 } } })
    .mockResolvedValue({ error: "No access" });
  vi.stubGlobal("chrome", { runtime: { id: "id", onMessage: { addListener: vi.fn() }, sendMessage } });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
  new Function(file("inbox.js"))();
  await vi.advanceTimersByTimeAsync(350);
  expect(document.querySelector(".ih-badge")?.textContent).toBe("Quoted · $8,450");
  document.querySelector("a")!.setAttribute("aria-label", "Google Account (someone@example.test)");
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(400);
  expect(document.querySelector(".ih-badge")).toBeNull();
  vi.restoreAllMocks();
});
it("renders job data as text and exposes existing job workflows", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<button id="reload"></button><main></main>';
  const sendMessage = vi
    .fn()
    .mockResolvedValue({
      thread: "abcdef123",
      source: "Campaign",
      card: {
        name: "<img src=x>",
        id: "abcd",
        address: "Karori",
        status: "Quoted",
        quote: "Q123",
        total: 1234,
      },
    });
  vi.stubGlobal("chrome", {
    runtime: { sendMessage },
    tabs: {
      query: vi.fn().mockResolvedValue([{ id: 1, url: "https://mail.google.com/mail/u/0" }]),
      sendMessage: vi.fn().mockResolvedValue({ thread: "abcdef123", mailbox: "staff@example.test" }),
    },
  });
  new Function(file("panel.js"))();
  await vi.advanceTimersByTimeAsync(10);
  expect(document.querySelector("img")).toBeNull();
  expect(document.querySelector("h1")?.textContent).toBe("<img src=x>");
  expect(document.querySelector('a[href$="gmailAction=archive"]')).toBeTruthy();
  expect(document.querySelector('a[href$="gmailAction=dead"]')).toBeTruthy();
  expect(document.querySelector("main")?.textContent).toContain("$1,234.00");
});
