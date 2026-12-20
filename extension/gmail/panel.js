const root = document.querySelector("main"),
  base = "https://insulhub-ui.vercel.app/jobs/";
let ctx = {},
  key = "",
  generation = 0,
  tabId,
  busy = false;
function add(parent, tag, text, cls) {
  const el = document.createElement(tag);
  el.textContent = text || "";
  if (cls) el.className = cls;
  parent.append(el);
  return el;
}
function btn(parent, label, fn, cls) {
  const el = add(parent, "button", label, cls);
  el.onclick = fn;
  return el;
}
function link(parent, label, url, cls) {
  const a = add(parent, "a", label, cls);
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener";
  return a;
}
function show(text) {
  root.replaceChildren();
  add(root, "p", text);
}
function money(n) {
  return Number(n).toLocaleString("en-NZ", { style: "currency", currency: "NZD", maximumFractionDigits: 2 });
}
function drawJob(c, source) {
  const url = base + encodeURIComponent(c.id);
  add(root, "small", "Linked by " + source + " · Job #" + c.number);
  const card = add(root, "section");
  add(card, "b", c.status);
  add(card, "h1", c.name || "Job #" + c.number);
  add(card, "p", c.address);
  if (c.phone) add(card, "p", c.phone);
  add(card, "small", c.agent || "Unassigned");
  if (c.quote || c.total != null) {
    const summary = add(root, "section");
    add(summary, "small", c.quote ? "Quote #" + c.quote : "Quote");
    if (c.total != null) add(summary, "h1", money(c.total));
    if (c.date)
      add(
        summary,
        "p",
        c.status +
          " · " +
          new Date(c.date).toLocaleDateString("en-NZ", { dateStyle: "long", timeZone: "Pacific/Auckland" }),
      );
  }
  if (c.note) {
    const note = add(root, "section");
    add(note, "h2", "Latest note");
    add(note, "p", c.note);
  }
  link(root, "Open job ↗", url, "primary");
  const nav = add(root, "nav");
  if (c.quote) link(nav, "View quote", url + "?gmailAction=quote");
  link(nav, "Add note", url + "?gmailAction=note");
  if (["Lead", "Quoted"].includes(c.status)) link(nav, "Mark dead", url + "?gmailAction=dead");
  if (c.status !== "Archived") link(nav, "Archive job", url + "?gmailAction=archive", "warning");
  btn(root, "Change or unlink conversation", () => load("choose"), "quiet");
}
function options(parent, cards, contact) {
  parent.replaceChildren();
  for (const c of cards) {
    const option = btn(
      parent,
      c.address || c.name || "Job #" + c.number,
      () => {
        if (
          c.email === contact ||
          confirm("Share this conversation with staff on job #" + c.number + "? The contact email differs.")
        )
          load("link", { job: c.id });
      },
      "option",
    );
    add(
      option,
      "small",
      [c.name, c.status, c.total != null ? money(c.total) : null, "#" + c.number].filter(Boolean).join(" · "),
    );
  }
  if (!cards.length) add(parent, "small", "No matching jobs. Search by address, name or job number.");
}
async function api(action, extra = {}) {
  try {
    return await chrome.runtime.sendMessage({ type: "api", payload: { ...ctx, action, ...extra } });
  } catch {
    return { error: "Refresh Gmail and InsulHub to reconnect." };
  }
}
async function load(action = "open", extra = {}) {
  const sequence = ++generation;
  show("Checking conversation…");
  const data = await api(action, extra);
  if (sequence !== generation) return;
  if (!data || data.error) {
    show(data?.error || "InsulHub is unavailable.");
    btn(root, "Retry", () => load());
    return;
  }
  ctx.thread = data.thread;
  if (["link", "ignore", "open"].includes(action))
    chrome.tabs.sendMessage(tabId, { type: "refresh" }).catch(() => {});
  root.replaceChildren();
  if (data.ignored) {
    show("Conversation unlinked. Future replies will be ignored.");
    btn(root, "Link to a job", () => load("choose"));
    return;
  }
  if (data.card) {
    drawJob(data.card, data.source);
    return;
  }
  add(root, "h1", "Link to a job");
  add(root, "p", data.contact);
  add(root, "small", "Selecting a job shares this conversation and future replies with its team.");
  const input = add(root, "input");
  input.type = "search";
  input.placeholder = "Search jobs";
  input.maxLength = 100;
  const list = add(root, "div");
  options(list, data.cards, data.contact);
  let timer;
  input.oninput = () => {
    const query = input.value.trim();
    clearTimeout(timer);
    if (query.length < 2) {
      options(list, data.cards, data.contact);
      return;
    }
    timer = setTimeout(async () => {
      const result = await api("search", { query });
      if (sequence !== generation || input.value.trim() !== query) return;
      if (result?.cards) options(list, result.cards, data.contact);
      else list.textContent = result?.error || "Search unavailable.";
    }, 225);
  };
  btn(
    root,
    "Ignore conversation",
    () => {
      if (confirm("Remove this thread from job history and ignore future replies?")) load("ignore");
    },
    "quiet",
  );
}
async function update(force = false) {
  if (busy) return;
  busy = true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const next = tab?.url?.startsWith("https://mail.google.com/")
      ? await chrome.tabs.sendMessage(tab.id, { type: "context" }).catch(() => null)
      : null;
    const nextKey = JSON.stringify([tab?.id, next]);
    if (!force && nextKey === key) return;
    generation++;
    key = nextKey;
    tabId = tab?.id;
    ctx = next || {};
    if (!next) return show("Open Gmail in this window. Refresh Gmail if you just installed InsulHub.");
    if (!ctx.mailbox) return show("Could not identify the active Google account. Refresh Gmail.");
    if (!ctx.thread && !ctx.message) return show("Open an email or select an InsulHub badge to see the job.");
    void load();
  } finally {
    busy = false;
  }
}
document.getElementById("reload").onclick = () => update(true);
setInterval(() => update(), 650);
update();
