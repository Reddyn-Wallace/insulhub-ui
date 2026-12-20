const crm = "https://insulhub-ui.vercel.app";
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  const inbox = sender.origin === "https://mail.google.com";
  const panel = sender.url === chrome.runtime.getURL("panel.html");
  if (inbox && message.type === "show") {
    chrome.sidePanel.open({ windowId: sender.tab.windowId }).catch(() => {});
    return;
  }
  if (message.type !== "api" || (!panel && !(inbox && message.payload?.action === "badges"))) return;
  async function request() {
    const tabs = await chrome.tabs.query({ url: crm + "/*" });
    for (const tab of tabs) {
      try {
        const data = await chrome.tabs.sendMessage(tab.id, {
          type: "insulhub-api",
          payload: message.payload,
        });
        if (data) return data;
      } catch {
        /* Page may predate extension installation. */
      }
    }
    return { error: "Open InsulHub and sign in. If it’s already open, refresh that tab." };
  }
  request()
    .then(respond)
    .catch(() => respond({ error: "Could not reach InsulHub." }));
  return true;
});
