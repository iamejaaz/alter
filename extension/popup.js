const $ = (id) => document.getElementById(id);
const send = (msg) => new Promise((res) => chrome.runtime.sendMessage(msg, res));

const SUMMARY_SYSTEM =
  "Summarize the page for a busy reader. Lead with a one-line what-this-is, then 3-6 tight bullets of the key points. Plain text, no preamble.";

function setStatus(text, cls) {
  const el = $("status");
  el.textContent = text;
  el.className = "status " + (cls || "");
}

async function refresh() {
  const { state } = await send({ type: "pair-state" });
  $("connect").hidden = ["connected", "closed"].includes(state);
  $("page-actions").hidden = state !== "connected";
  if (state === "connected") setStatus("Connected", "ok");
  else if (state === "closed") setStatus("Alter is not open. Open the app on this computer.");
  else setStatus("Not connected. Connect this browser so chats in Alter can use its tabs.");
}

$("connect").addEventListener("click", async () => {
  await send({ type: "welcome" });
  window.close();
});
send({ type: "tabs-working" }).then((on) => ($("working").hidden = on !== true));
$("stop-tabs").addEventListener("click", async () => {
  await send({ type: "tabs-stop" });
  $("working").hidden = true;
});
const own = chrome.runtime.getManifest();
$("update").hidden = !!(own.version_name || own.update_url);

$("settings").addEventListener("click", () => chrome.runtime.openOptionsPage());

$("share-tab").addEventListener("click", async () => {
  const r = await send({ type: "share-tab" });
  $("share-tab").textContent = r && r.ok ? "Alter can use this tab" : (r && r.error) || "Couldn't share this tab";
});

$("update").addEventListener("click", async () => {
  const btn = $("update");
  const note = $("update-note");
  btn.disabled = true;
  btn.textContent = "Updating…";
  note.textContent = "";
  const r = await send({ type: "update" });
  btn.disabled = false;
  btn.textContent = "Update";
  if (!r || !r.ok) {
    note.innerHTML = `<span class="${r && r.url ? "" : "err"}">${window.ALTER.escapeHtml((r && r.error) || "Couldn't reach Alter. Is the app running?")}</span>`;
    if (r && r.url) note.insertAdjacentHTML("beforeend", ` <a href="${window.ALTER.escapeHtml(r.url)}" target="_blank" rel="noreferrer">Download</a>`);
    return;
  }
  const u = r.data;
  const moved = u.switchedFrom ? ` Switched from the branch ${u.switchedFrom} to master, which is kept as it was.` : "";
  if (!u.updated) {
    note.textContent = `Already up to date (${u.head}).${moved}`;
    return;
  }
  const parts = [];
  if (u.backend) parts.push("the app restarts itself if you run it with npm run dev, or rebuild it");
  else if (u.frontend) parts.push("the app reloads itself in dev");
  if (u.skills) parts.push("restart Alter to install the new skills");
  const list = u.commits.slice(0, 6).map((c) => `<li>${window.ALTER.escapeHtml(c)}</li>`).join("");
  note.innerHTML =
    `Updated to ${u.head}, ${u.commits.length} new commit${u.commits.length === 1 ? "" : "s"}.${moved}` +
    (parts.length ? ` Note: ${parts.join(", ")}.` : "") +
    `<ul>${list}</ul>` +
    (u.extension ? "Reloading the extension, then refresh open GitHub and helpdesk tabs." : "");
  if (u.extension) setTimeout(() => chrome.runtime.reload(), 2500);
});

$("describe-page").addEventListener("click", async () => {
  const out = $("summary");
  const { models } = await chrome.storage.local.get("models");
  const connectionId = models && models.summarize;
  if (!connectionId) {
    out.innerHTML = '<span class="err">Pick a page-summary model in Settings first.</span>';
    return;
  }
  out.textContent = "Reading the page…";
  let text = "";
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => document.body.innerText.slice(0, 20000),
    });
    text = res.result || "";
  } catch {
    out.innerHTML = '<span class="err">Can\'t read this page (try a normal http/https tab).</span>';
    return;
  }
  if (!text.trim()) {
    out.innerHTML = '<span class="err">No readable text on this page.</span>';
    return;
  }
  out.textContent = "Summarizing…";
  const r = await send({ type: "run", connectionId, system: SUMMARY_SYSTEM, prompt: text });
  if (r && r.ok && r.data && r.data.content) {
    out.style.color = "";
    out.textContent = r.data.content;
  } else {
    out.style.color = "var(--danger)";
    out.textContent = window.ALTER.humanizeErr(r && r.error);
  }
});

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.round(s / 60)}m` : `${Math.round(s / 3600)}h`;
}

function runRow(r) {
  const row = document.createElement("div");
  row.className = "run";
  const mark = document.createElement("span");
  mark.className = "run-mark" + (r.error ? " run-fail" : "");
  if (!r.done) mark.innerHTML = '<span class="run-dot"></span>';
  else mark.textContent = r.error ? "✕" : "✓";
  const main = document.createElement("div");
  main.className = "run-main";
  const label = document.createElement(r.url ? "a" : "span");
  label.className = "run-label";
  label.textContent = r.label;
  if (r.url) {
    label.href = r.url;
    label.addEventListener("click", (e) => {
      e.preventDefault();
      chrome.tabs.create({ url: r.url });
    });
  }
  const sub = document.createElement("div");
  sub.className = "run-sub" + (r.error ? " run-fail" : "");
  sub.textContent = r.done
    ? `${r.error || "Finished"} · started ${ago(r.startedAt)} ago`
    : `${r.step || "Starting"} · ${ago(r.startedAt)}`;
  main.append(label, sub);
  row.append(mark, main);
  if (!r.done) {
    const stop = document.createElement("button");
    stop.className = "run-stop";
    stop.textContent = "Stop";
    stop.addEventListener("click", async () => {
      stop.disabled = true;
      await send({ type: "cancel", runId: r.runId });
      loadRuns();
    });
    row.append(stop);
  } else {
    const x = document.createElement("button");
    x.className = "run-stop run-x";
    x.textContent = "×";
    x.title = "Remove";
    x.addEventListener("click", async () => {
      row.remove();
      await send({ type: "dismiss", runId: r.runId });
      loadRuns();
    });
    row.append(x);
  }
  return row;
}

async function loadRuns() {
  const box = $("runs");
  const r = await send({ type: "runs" });
  const list = r && r.ok ? r.data : [];
  box.innerHTML = "";
  const running = list.filter((x) => !x.done);
  const done = list.filter((x) => x.done).slice(0, 4);
  const section = (title, items, clear) => {
    if (!items.length) return;
    const h = document.createElement("div");
    h.className = "runs-h";
    h.textContent = title;
    if (clear) {
      const c = document.createElement("button");
      c.className = "runs-clear";
      c.textContent = "Clear";
      c.addEventListener("click", async () => {
        await send({ type: "dismiss" });
        loadRuns();
      });
      h.append(c);
    }
    box.append(h, ...items.map(runRow));
  };
  section(running.length ? `Running now · ${running.length}` : "", running);
  section("Recently finished", done, true);
  if (running.length) setTimeout(loadRuns, 3000);
}

refresh();
loadRuns();
