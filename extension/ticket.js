(() => {
const { onAction, escapeHtml, humanizeErr, mini, send } = globalThis.ALTER;

async function loadContext(body, id) {
  const r = await send({ type: "ticket-context", ticket: id });
  const data = r && r.ok && r.data && r.data.markdown ? r.data : null;
  renderContextCard(body, data, r && !r.ok ? r.error : null);
  return data;
}

function renderContextCard(body, data, err) {
  const card = document.createElement("div");
  card.className = "alter-msg alter-ctx";
  if (!data) {
    card.innerHTML = `<div class="alter-step">Context: ${escapeHtml(err ? humanizeErr(err) : "unavailable. The agent will read the ticket itself.")}</div>`;
    body.appendChild(card);
    return;
  }
  const t = data.ticket || {};
  const apps = (data.apps || []).map((a) => `${a.app} ${a.version || a.branch}${a.commit ? " @" + a.commit : ""}`);
  card.innerHTML =
    `<div class="alter-ctx-row"><b>Site</b> ${escapeHtml(t.custom_site_name || "not set")}${t.custom_plan ? " · " + escapeHtml(t.custom_plan) : ""} · queue ${escapeHtml(t.custom_app || "?")} · ${escapeHtml(t.ticket_type || "?")}</div>` +
    `<div class="alter-ctx-row"><b>Apps</b> ${apps.length ? escapeHtml(apps.join(", ")) : "none"} <span class="alter-ctx-src">(${escapeHtml(data.apps_source || "")})</span></div>` +
    (data.hypotheses ? `<div class="alter-ctx-row"><b>Bot output</b> ${data.hypotheses} item${data.hypotheses > 1 ? "s" : ""}, treated as unverified</div>` : "") +
    (data.gaps && data.gaps.length ? `<div class="alter-ctx-row alter-ctx-gap"><b>Gaps</b> ${escapeHtml(data.gaps.join("; "))}</div>` : "");
  body.appendChild(card);
}

function renderSimilar(body, data) {
  const sim = (data && data.similar) || [];
  if (!sim.length) return;
  const links = sim
    .map((s) => `<a href="/helpdesk/tickets/${encodeURIComponent(s.name)}" target="_blank" title="${escapeHtml(s.subject || "")}">#${escapeHtml(String(s.name))}</a>`)
    .join(" ");
  const el = document.createElement("div");
  el.className = "alter-msg alter-ctx";
  el.innerHTML = `<div class="alter-ctx-row"><b>Similar resolved tickets</b> ${links}</div>`;
  body.appendChild(el);
}

function renderAnswer(el, content) {
  const writes = [];
  const stripped = content.replace(/```alter-write\s*([\s\S]*?)```/g, (_, json) => {
    try {
      const w = JSON.parse(json.trim());
      if (w && w.verb && w.doctype && w.name) writes.push(w);
    } catch (_) {}
    return "";
  });
  el.innerHTML = mini(stripped.trim());
  writes.forEach((w) => el.appendChild(buildWriteCard(w)));
}

const withoutWrites = (content) =>
  content.replace(/```alter-write[\s\S]*?```/g, "A change was proposed here. Ask for it again to run it.").trim();

function writeSummary(w) {
  const target = `${w.doctype} ${w.name}`;
  if (w.verb === "update") {
    const sets = (w.sets || []).map((s) => `${s.field} → ${s.value}`).join(", ");
    return `Update ${target}: ${sets}`;
  }
  return `${w.verb[0].toUpperCase() + w.verb.slice(1)} ${target}`;
}

function buildWriteCard(w) {
  const card = document.createElement("div");
  card.className = "alter-write";
  const desc = document.createElement("div");
  desc.className = "alter-write-desc";
  desc.textContent = writeSummary(w);
  const btn = document.createElement("button");
  btn.className = "alter-write-run";
  btn.textContent = "Approve & run";
  const note = document.createElement("div");
  note.className = "alter-write-note";
  onAction(btn, "click", async () => {
    btn.disabled = true;
    btn.textContent = "Running…";
    const r = await send({ type: "fr-write", write: w });
    if (r && r.ok) {
      btn.remove();
      note.className = "alter-write-note ok";
      note.textContent = "✓ Done" + (r.output ? ": " + r.output : "");
    } else {
      btn.disabled = false;
      btn.textContent = "Approve & run";
      note.className = "alter-write-note err";
      note.textContent = (r && r.error) || "Failed to run.";
    }
  });
  card.append(desc, btn, note);
  return card;
}
globalThis.ALTER.ticket = { loadContext, renderSimilar, renderAnswer, withoutWrites };
})();
