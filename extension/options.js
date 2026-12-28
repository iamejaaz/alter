const $ = (id) => document.getElementById(id);
const ACTIONS = ["prReview", "grammar", "support", "summarize"];

const send = (msg) => new Promise((res) => chrome.runtime.sendMessage(msg, res));

function setStatus(text, cls, id = "status") {
  const el = $(id);
  el.textContent = text;
  el.className = "status " + (cls || "");
  if (id !== "status") el.scrollIntoView({ block: "nearest" });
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

async function loadConnections() {
  const stored = await chrome.storage.local.get(["token", "models", "claudeModel", "helpdeskSite", "grammarEverywhere", "autoReview"]);
  $("token").value = stored.token || "";
  $("auto-review").checked = !!stored.autoReview;
  $("helpdesk-site").value = stored.helpdeskSite || "";
  $("grammar-everywhere").checked = stored.grammarEverywhere !== false;
  const alias = { fable: "claude-fable-5-1", opus: "claude-opus-5-5", sonnet: "claude-sonnet-5-5", haiku: "claude-haiku-4-5-20251001" };
  const cm = stored.claudeModel != null ? stored.claudeModel : "sonnet";
  setChoices($("claude-model"), modelOptions, alias[cm] || cm, saveClaudeModel);

  const r = await send({ type: "connections" });
  if (!r || !r.ok) {
    setStatus(r?.error || "Not paired. Add your token in the Alter extension settings.", "err");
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
  setStatus(`Connected · ${conns.length} models`, "ok");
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
  setStatus("Saved. Checking…");
  loadConnections();
  drawPanels();
});

loadConnections();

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
    setStatus("Helpdesk reset to support.frappe.io", "ok", "helpdesk-status");
    return;
  }
  let origin;
  try {
    origin = new URL(raw.includes("://") ? raw : "https://" + raw).origin;
  } catch {
    setStatus("That doesn't look like a URL.", "err", "helpdesk-status");
    return;
  }
  const ok = await chrome.permissions.request({ origins: [origin + "/*"] });
  if (!ok) {
    setStatus("Permission for " + origin + " was declined.", "err", "helpdesk-status");
    return;
  }
  await chrome.storage.local.set({ helpdeskSite: origin });
  setStatus("Support panel enabled on " + origin + ". Reload that tab.", "ok", "helpdesk-status");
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
drawPanels();
chrome.storage.onChanged.addListener((c) => {
  if (c.tabOrigins) drawTabSites();
});
