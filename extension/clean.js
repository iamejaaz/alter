const OLD_KEYS = ["models", "claudeModel", "grammarEverywhere", "autoReview", "autoReviewSince", "auto_reviews", "helpdeskSite", "alter_reviews", "sup_answers", "pr_active_runs", "sup_active_runs"];

const cleaned = (async () => {
  const kept = await chrome.storage.local.get([...OLD_KEYS, "panels", "notices"]);
  const notices = [
    kept.autoReview && "Auto review was removed. You can make a routine in Alter for it.",
    kept.helpdeskSite && "Set your helpdesk site in Alter, Settings, Plugins, Frappe Support.",
  ].filter(Boolean);
  if (notices.length) await chrome.storage.local.set({ notices: [...new Set([...(kept.notices || []), ...notices])] });
  const panels = kept.panels && keptPanels(kept.panels);
  const same = panels && panels.panels.length === kept.panels.panels.length;
  const gone = [...OLD_KEYS.filter((key) => key in kept), ...(kept.panels && !same ? ["panels"] : [])];
  if (gone.length) await chrome.storage.local.remove(gone);
  for (const name of ["alter-auto-review", "alter-auto-poll", "alter-auto-replies"]) void chrome.alarms.clear(name);
  await chrome.scripting.unregisterContentScripts({ ids: ["alter-helpdesk"] }).catch(() => {});
  if (same) await registerButtons(panels.panels);
})().catch(() => {});

chrome.runtime.onStartup.addListener(async () => {
  const kept = await chrome.storage.local.get(null);
  const old = Object.keys(kept).filter((key) => key.startsWith("panel:"));
  const newest = old.map((key) => kept[key]).filter((one) => one.draft).sort((a, b) => b.at - a.at)[0];
  if (newest) await chrome.storage.local.set({ panelLast: { chat: null, ...kept.panelLast, draft: newest.draft } });
  if (old.length) await chrome.storage.local.remove(old);
});
