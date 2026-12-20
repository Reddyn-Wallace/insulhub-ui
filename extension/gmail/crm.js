// The CRM session stays in its own origin. No credentials enter Gmail or extension storage.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message.type !== "insulhub-api") return;
  const token = localStorage.getItem("token");
  if (!token) {
    respond({ error: "Sign in to InsulHub first." });
    return;
  }
  fetch("/api/gmail", {
    method: "POST",
    headers: { "content-type": "application/json", "x-access-token": token },
    redirect: "error",
    cache: "no-store",
    body: JSON.stringify(message.payload),
  })
    .then((r) => r.json())
    .then(respond)
    .catch(() => respond({ error: "InsulHub is unavailable. Refresh your CRM tab." }));
  return true;
});
