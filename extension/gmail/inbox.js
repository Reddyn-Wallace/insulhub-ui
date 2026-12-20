(() => {
  const hex = (v) => (/^[a-f0-9]{6,32}$/i.test(v || "") ? v : "");
  function mailbox() {
    // Only trust account controls in Google's header, never email body markup.
    const header = document.querySelector('header[role="banner"],#gb');
    const node = header?.querySelector(
      'a[href*="accounts.google.com/SignOutOptions"],[aria-label*="Google Account"]',
    );
    return (
      node
        ?.getAttribute("aria-label")
        ?.match(/[\w.%+'-]+@[\w.-]+\.[a-z]{2,}/i)?.[0]
        .toLowerCase() || ""
    );
  }
  function current() {
    const main = document.querySelector('[role="main"]');
    const msg = [...(main?.querySelectorAll("[data-legacy-message-id]") || [])].find(
      (el) => !el.closest("tr,.a3s,[aria-hidden=true]") && el.getClientRects().length,
    );
    const subject = main?.querySelector("h2[data-legacy-thread-id],h2 [data-legacy-thread-id]");
    return {
      mailbox: mailbox(),
      thread:
        hex(subject?.dataset.legacyThreadId) ||
        hex(msg?.closest("[data-legacy-thread-id]")?.dataset.legacyThreadId),
      message: hex(msg?.dataset.legacyMessageId),
    };
  }
  let selected = null,
    cache = new Map(),
    busy = false,
    lastAccount = "";
  function label(c) {
    if (c.status === "Quoted" && c.total != null)
      return (
        "Quoted · " +
        Number(c.total).toLocaleString("en-NZ", {
          style: "currency",
          currency: "NZD",
          maximumFractionDigits: 0,
        })
      );
    if (c.date && Number.isFinite(Date.parse(c.date)))
      return (
        c.status +
        " · " +
        new Date(c.date).toLocaleDateString("en-NZ", {
          day: "numeric",
          month: "short",
          timeZone: "Pacific/Auckland",
        })
      );
    return c.status;
  }
  function paint(row, id, c) {
    let badge = row.querySelector(".ih-badge");
    if (!c) {
      badge?.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement("button");
      badge.type = "button";
      badge.className = "ih-badge";
      badge.style.cssText =
        "border:none;border-radius:6px;padding:3px 7px;margin-right:7px;cursor:pointer;white-space:nowrap;font:600 11px system-ui;line-height:16px;vertical-align:middle";
      badge.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!e.isTrusted) return;
        selected = { thread: badge.dataset.thread, mailbox: mailbox(), hash: location.hash };
        chrome.runtime.sendMessage({ type: "show" });
      });
      (
        row.querySelector(".y6") ||
        row.querySelector("[data-legacy-thread-id]")?.parentElement ||
        row.lastElementChild
      ).prepend(badge);
    }
    badge.dataset.thread = id;
    if (badge.textContent !== label(c)) badge.textContent = label(c);
    const [bg, fg] = {
      Quoted: ["#fff0d9", "#8d4706"],
      Booked: ["#def5e8", "#135c46"],
      Dead: ["#fde6e4", "#962c25"],
      Lead: ["#e0edff", "#224e8d"],
    }[c.status] || ["#edf2f4", "#2b4955"];
    badge.style.backgroundColor = bg;
    badge.style.color = fg;
    badge.title = "Show job in InsulHub";
  }
  async function scan() {
    if (busy || document.hidden || !chrome.runtime.id) return;
    const box = mailbox();
    if (box !== lastAccount) {
      cache.clear();
      selected = null;
      lastAccount = box;
      document.querySelectorAll(".ih-badge").forEach((b) => b.remove());
    }
    if (!box) return;
    const rows = [...document.querySelectorAll('[role="main"] tr')]
      .filter((r) => !r.closest(".a3s") && r.getClientRects().length)
      .map((row) => [
        row,
        hex(
          row.dataset.legacyThreadId || row.querySelector("[data-legacy-thread-id]")?.dataset.legacyThreadId,
        ),
      ]);
    const ids = [
      ...new Set(
        rows.map(([, id]) => id).filter((id) => id && (!cache.has(id) || cache.get(id).expires < Date.now())),
      ),
    ].slice(0, 50);
    if (ids.length) {
      busy = true;
      try {
        const data = await chrome.runtime.sendMessage({
          type: "api",
          payload: { action: "badges", ids, mailbox: box },
        });
        if (box !== mailbox()) return;
        for (const id of ids)
          cache.set(id, { value: data?.badges?.[id], expires: Date.now() + (data?.error ? 15000 : 60000) });
        if (cache.size > 500) cache = new Map([...cache].slice(-300));
      } finally {
        busy = false;
      }
    }
    for (const [row, id] of rows) if (row.isConnected) paint(row, id, cache.get(id)?.value);
  }
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (msg.type === "context") {
      const c = current();
      respond(selected?.hash === location.hash && selected.mailbox === c.mailbox ? selected : c);
    }
    if (msg.type === "refresh") {
      cache.clear();
      scan();
      respond(true);
    }
  });
  let timer;
  const schedule = () => {
    if (!timer)
      timer = setTimeout(() => {
        timer = null;
        scan();
      }, 300);
  };
  addEventListener("hashchange", () => {
    selected = null;
    schedule();
  });
  addEventListener("focus", schedule);
  new MutationObserver(schedule).observe(document.body, { subtree: true, childList: true });
  setInterval(scan, 30000);
  schedule();
})();
