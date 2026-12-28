const $ = (id) => document.getElementById(id);
const ACTIONS = ["prReview", "grammar", "support", "summarize"];

const send = (msg) => new Promise((res) => chrome.runtime.sendMessage(msg, res));

function setStatus(text, cls) {
  const el = $("helpdesk-status");
  el.textContent = text;
  el.className = "status " + (cls || "");
  el.scrollIntoView({ block: "nearest" });
}

const LINK = {
  connected: ["Connected to Alter", "Chats in Alter can now use tabs in this browser. They ask you before they use a new site. You can close this page."],
  waiting: ["Allow this browser in Alter", "Alter shows a code. If it is the same as this one, click Allow there. Then come back to this page."],
  check: ["Is this the code Alter showed?", "Click Connect only if Alter showed this same code when you clicked Allow."],
  different: ["This browser is not connected", "The codes were not the same, so nothing was connected. Another program may have answered. Close it, open Alter, then try again."],
  closed: ["Alter is not open", "Open the Alter app on this computer, then click Connect."],
  unpaired: ["Not connected", "Connect this browser, so chats in Alter can use its tabs."],
  mismatch: ["This browser is no longer connected", "Connect it to Alter again."],
  denied: ["Alter did not allow this browser", "If you want to connect it, click Connect and then Allow in Alter."],
  expired: ["The request ran out of time", "Click Connect, then click Allow in Alter within two minutes."],
  old: ["This Alter app is too old", "Update Alter in its Settings, then connect."],
  refused: ["Alter could not connect"],
};
let watching;

function showLink({ state, code, error }) {
  const [title, text] = LINK[state];
  $("link-title").textContent = title;
  $("link-text").textContent = error || text;
  $("code").hidden = !code;
  $("code").textContent = code || "";
  $("connect").hidden = ["connected", "waiting"].includes(state);
  $("different").hidden = state !== "check";
  $("connect").dataset.end = state === "check" ? "yes" : "";
  $("by-hand").hidden = ["connected", "closed", "check"].includes(state);
}

async function link(type, more) {
  clearTimeout(watching);
  const now = await send({ type, ...more });
  showLink(now);
  if (now.state === "connected") return loadSettings();
  if (now.state === "waiting") watching = setTimeout(link, 1000, "pair-state");
  if (now.state === "closed" && (await chrome.storage.local.get("token")).token) watching = setTimeout(link, 2000, "pair-state");
}

const modelOptions = [
  { value: "", label: "Same as Alter's Claude Code model" },
  { value: "claude-fable-5-1", label: "Fable 5.1" },
  { value: "claude-opus-5-5", label: "Opus 5.5" },
  { value: "claude-sonnet-5-5", label: "Sonnet 5.5" },
  { value: "claude-haiku-4-5-20251001", label: "Haiku 4.5" },
];

function setChoices(button, options, preferred, save) {
  button.detachChoice?.();
  button.disabled = !options.length;
  const select = value => {
    const option = options.find(item => item.value === value) || options[0];
    button.value = option?.value ?? "";
    button.textContent = option?.label ?? "—";
  };
  select(preferred);
  button.detachChoice = attachAlterChoice(button, () => ({ options, value: button.value }), value => {
    select(value);
    save();
  });
}

async function loadSettings() {
  const stored = await chrome.storage.local.get(["token", "models", "claudeModel", "helpdeskSite", "grammarEverywhere", "autoReview"]);
  $("settings-cards").hidden = !stored.token;
  $("auto-review").checked = !!stored.autoReview;
  $("helpdesk-site").value = stored.helpdeskSite || "";
  $("grammar-everywhere").checked = stored.grammarEverywhere !== false;
  const alias = { fable: "claude-fable-5-1", opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-4-5-20251001" };
  const cm = stored.claudeModel != null ? stored.claudeModel : "sonnet";
  setChoices($("claude-model"), modelOptions, alias[cm] || cm, saveClaudeModel);

  const r = await send({ type: "connections" });
  if (!r?.ok) {
    ACTIONS.forEach(a => setChoices($("m-" + a), []));
    return;
  }
  const conns = r.data || [];
  const models = stored.models || {};
  const claude = conns.find((c) => c.isClaudeCode);
  ACTIONS.forEach((a) => {
    const sel = $("m-" + a);
    const needsAgent = a === "prReview" || a === "support";
    const eligible = needsAgent ? conns.filter((c) => c.isAgent || c.isClaudeCode) : conns;
    const saved = eligible.some((c) => c.id === models[a]) ? models[a] : null;
    const fallback = needsAgent && claude && (models[a] || a === "support") ? claude.id : null;
    const unset = Object.hasOwn(models, a) && models[a] === "";
    const preferred = unset ? "" : saved || fallback || (eligible.length === 1 ? eligible[0].id : null);
    setChoices(sel, [
      { value: "", label: "Not set" },
      ...eligible.map(c => ({ value: c.id, label: c.name })),
    ], preferred, saveModels);
  });
  await saveModels();
  await saveClaudeModel();
  drawPanels();
}

async function saveModels() {
  const models = {};
  ACTIONS.forEach((a) => (models[a] = $("m-" + a).value));
  await chrome.storage.local.set({ models });
}

async function saveClaudeModel() {
  await chrome.storage.local.set({ claudeModel: $("claude-model").value });
}

$("save").addEventListener("click", async () => {
  await chrome.storage.local.set({ token: $("token").value.trim() });
  $("token").value = "";
  link("pair-state");
});
$("connect").addEventListener("click", (e) => {
  if (e.isTrusted) link(...($("connect").dataset.end ? ["pair-end", { same: true }] : ["pair"]));
});
$("different").addEventListener("click", () => link("pair-end", { same: false }));

const first = location.hash === "#welcome";
if (first) history.replaceState(null, "", location.pathname);
loadSettings();
link(first ? "pair" : "pair-state");

$("auto-review").addEventListener("change", async () => {
  await chrome.storage.local.set({ autoReview: $("auto-review").checked, autoReviewSince: Date.now() - 3600 * 1000 });
  drawPanels();
});

$("grammar-everywhere").addEventListener("change", async () => {
  await chrome.storage.local.set({ grammarEverywhere: $("grammar-everywhere").checked });
});

$("helpdesk-save").addEventListener("click", async () => {
  const raw = $("helpdesk-site").value.trim();
  if (!raw) {
    await chrome.storage.local.set({ helpdeskSite: "" });
    setStatus("Helpdesk reset to support.frappe.io", "ok");
    return;
  }
  let origin;
  try {
    origin = new URL(raw.includes("://") ? raw : "https://" + raw).origin;
  } catch {
    setStatus("That doesn't look like a URL.", "err");
    return;
  }
  const ok = await chrome.permissions.request({ origins: [origin + "/*"] });
  if (!ok) {
    setStatus("Permission for " + origin + " was declined.", "err");
    return;
  }
  await chrome.storage.local.set({ helpdeskSite: origin });
  setStatus("Support panel enabled on " + origin + ". Reload that tab.", "ok");
});

async function drawPanels() {
  const r = await send({ type: "panels" });
  const { panels, autoReview } = await chrome.storage.local.get(["panels", "autoReview"]);
  const { dropped = [] } = panels || {};
  const missing = new Set([...(r?.missing || []).map((x) => x.text), autoReview && r?.auto].filter(Boolean));
  const lines = [
    ...(r?.old ? [[r.error, "err"]] : []),
    ...[...missing].map((text) => [text, ""]),
    ...dropped.map((x) => [`Left out: ${x}`, "hint"]),
  ];
  const card = $("panels");
  card.querySelectorAll("p").forEach((p) => p.remove());
  card.hidden = !lines.length;
  for (const [text, cls] of lines) {
    const p = document.createElement("p");
    p.textContent = text;
    p.className = cls;
    card.append(p);
  }
}

async function drawTabSites() {
  const { tabOrigins = [] } = await chrome.storage.local.get("tabOrigins");
  const box = $("tab-sites");
  box.textContent = "";
  if (!tabOrigins.length) {
    const none = document.createElement("div");
    none.className = "hint";
    none.textContent = "No sites yet.";
    box.appendChild(none);
  }
  for (const origin of tabOrigins) {
    const row = document.createElement("div");
    row.className = "site";
    const name = document.createElement("span");
    name.textContent = origin;
    const remove = document.createElement("button");
    remove.className = "ghost";
    remove.textContent = "Remove";
    remove.addEventListener("click", async () => {
      const now = (await chrome.storage.local.get("tabOrigins")).tabOrigins || [];
      await chrome.storage.local.set({ tabOrigins: now.filter((o) => o !== origin) });
    });
    row.append(name, remove);
    box.appendChild(row);
  }
}
drawTabSites();
chrome.storage.onChanged.addListener((c) => {
  if (c.tabOrigins) drawTabSites();
});
