const $ = (id) => document.getElementById(id);
const { send, escapeHtml } = window.ALTER;
const own = chrome.runtime.getManifest();
let watching;

async function link(type, more) {
  clearTimeout(watching);
  const now = await send({ type, ...more });
  if (!LINK[now?.state]) return;
  showLink(now);
  $("by-hand").hidden = ["connected", "closed", "check", "old"].includes(now.state);
  void showSettings();
  if (now.state === "waiting") watching = setTimeout(link, 1000, "pair-state");
  if (now.state === "closed" && (await chrome.storage.local.get("token")).token) watching = setTimeout(link, 2000, "pair-state");
}
attachLink(link);

$("save").addEventListener("click", async () => {
  await chrome.storage.local.set({ token: $("token").value.trim() });
  $("token").value = "";
  void link("pair-state");
});

async function showSettings() {
  const { token, panels } = await chrome.storage.local.get(["token", "panels"]);
  $("settings-cards").hidden = !token;
  $("update-card").hidden = !!(own.version_name || own.update_url);
  const dropped = panels?.dropped || [];
  const card = $("panels");
  card.querySelectorAll("p").forEach((p) => p.remove());
  card.hidden = !dropped.length;
  for (const what of dropped) {
    const p = document.createElement("p");
    p.textContent = `Left out: ${what}`;
    card.append(p);
  }
}

async function drawTabSites() {
  const { tabOrigins = [] } = await chrome.storage.local.get("tabOrigins");
  const box = $("tab-sites");
  box.textContent = tabOrigins.length ? "" : "No sites yet.";
  for (const origin of tabOrigins) {
    const row = document.createElement("div");
    row.className = "site";
    const name = document.createElement("span");
    name.textContent = origin;
    const remove = document.createElement("button");
    remove.className = "ghost";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${origin}`);
    remove.addEventListener("click", async () => {
      const now = (await chrome.storage.local.get("tabOrigins")).tabOrigins || [];
      await chrome.storage.local.set({ tabOrigins: now.filter((o) => o !== origin) });
    });
    row.append(name, remove);
    box.append(row);
  }
}

$("update").addEventListener("click", async () => {
  const button = $("update");
  const note = $("update-note");
  button.disabled = true;
  button.textContent = "Updating…";
  note.textContent = "";
  const r = await send({ type: "update" });
  button.disabled = false;
  button.textContent = "Update";
  if (!r?.ok) {
    note.textContent = r?.error || "Alter is not open. Open it on this computer.";
    if (/^https:/.test(r?.url)) note.insertAdjacentHTML("beforeend", ` <a href="${escapeHtml(r.url)}" target="_blank" rel="noreferrer">Download</a>`);
    return;
  }
  const u = r.data;
  const moved = u.switchedFrom ? ` Switched from the branch ${u.switchedFrom} to master, which is kept as it was.` : "";
  if (!u.updated) {
    note.textContent = `Already up to date (${u.head}).${moved}`;
    return;
  }
  const parts = [
    u.backend ? "the app restarts itself if you run it with npm run dev, or rebuild it" : u.frontend && "the app reloads itself in dev",
    u.skills && "restart Alter to install the new skills",
  ].filter(Boolean);
  note.textContent = `Updated to ${u.head}, ${u.commits.length} new commit${u.commits.length === 1 ? "" : "s"}.${moved}${parts.length ? ` Note: ${parts.join(", ")}.` : ""}${u.extension ? " Reloading the extension, then refresh open tabs." : ""}`;
  const list = document.createElement("ul");
  for (const commit of u.commits.slice(0, 6)) list.append(Object.assign(document.createElement("li"), { textContent: commit }));
  note.append(list);
  if (u.extension) setTimeout(() => chrome.runtime.reload(), 2500);
});

chrome.storage.onChanged.addListener((changed) => {
  if (changed.tabOrigins) void drawTabSites();
  if (changed.panels) void showSettings();
  if (changed.token) void link("pair-state");
});

const first = location.hash === "#welcome";
if (first) history.replaceState(null, "", location.pathname);
void drawTabSites();
void link(first ? "pair" : "pair-state");
