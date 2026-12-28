(() => {
const { onAction, escapeHtml, mini, send } = globalThis.ALTER;

function reviewJson(review) {
  for (const re of [/```json\s*([\s\S]*)```/i, /```json\s*([\s\S]*?)```/i]) {
    const m = (review || "").match(re);
    if (!m) continue;
    try {
      const j = JSON.parse(m[1]);
      if (j && Array.isArray(j.comments)) return j;
    } catch {}
  }
  return null;
}

function parseDraft(text) {
  const out = { body: [], comments: [] };
  let cur = out.body;
  for (const raw of (text || "").split("\n")) {
    const line = raw.trim();
    const a = line.match(/^📍\s*([^\s:]+):(\d+)\s*$/);
    if (a) {
      cur = [];
      out.comments.push({ path: a[1], line: Number(a[2]), lines: cur });
      continue;
    }
    if (/^💬\s*$/.test(line)) {
      cur = out.body;
      continue;
    }
    cur.push(raw);
  }
  return {
    body: out.body.join("\n").trim(),
    comments: out.comments.map((c) => ({ path: c.path, line: c.line, body: c.lines.join("\n").trim() })).filter((c) => c.body),
  };
}

function draftFromJson(j) {
  const parts = j.comments.map((c) => `📍 ${c.path}:${c.line}\n${(c.body || "").trim()}`);
  if ((j.body || "").trim()) parts.push(`💬\n${j.body.trim()}`);
  return parts.join("\n\n");
}

function extractDraft(review) {
  const j = reviewJson(review);
  if (j) return draftFromJson(j);
  const m = (review || "").match(/\*\*Draft comment[^\n]*?:\**[ \t]*\n?([\s\S]*?)(?=\n\s*(?:---\s*\n)?\s*(?:\*\*)?Review event|$)/i);
  if (!m) return "";
  return m[1].split("\n").map((l) => l.replace(/^>\s?/, "")).join("\n").replace(/^\s*---\s*$/gm, "").trim();
}

function extractEvent(review) {
  const m = (review || "").match(/Review event:?\**\s*\**\s*(APPROVE|REQUEST_CHANGES|COMMENT)/i);
  return m ? m[1].toLowerCase() : "comment";
}

function isReady(text) {
  return /Verdict:\s*\**\s*READY\b/i.test(text || "");
}

function reviewHeader(text) {
  const v = (text || "").match(/Verdict:\s*\**\s*(READY|NEEDS CHANGES|NEEDS HUMAN JUDGMENT)/i);
  if (!v) return "";
  const verdict = v[1].toUpperCase();
  const cls = verdict === "READY" ? "ok" : verdict === "NEEDS CHANGES" ? "warn" : "hold";
  const blocking = (text.match(/severity:\s*blocking|^\s*\d+\.\s+\**Blocking\b/gim) || []).length;
  const nits = (text.match(/severity:\s*nit|^\s*\d+\.\s+\**Nit\b/gim) || []).length;
  const repro = (text.match(/Reproduced:\s*\**\s*(yes|no|skipped)/i) || [])[1];
  const bits = [];
  if (blocking) bits.push(`${blocking} blocking`);
  if (nits) bits.push(`${nits} nit${nits > 1 ? "s" : ""}`);
  if (!blocking && !nits) bits.push("nothing to ask");
  if (repro) bits.push(`reproduced: ${repro.toLowerCase()}`);
  return `<div class="alter-verdict"><span class="alter-verdict-pill alter-verdict-${cls}">${escapeHtml(verdict.toLowerCase())}</span><span>${escapeHtml(bits.join(" · "))}</span></div>`;
}

function findingCard(item) {
  const lines = item.split("\n").map((l) => l.trim());
  const head = lines.shift() || "";
  const m = head.match(/^\**\s*(Blocking|Nit)\s*\**\s*:\s*\**\s*([\s\S]*?)\**$/i);
  const sev = m ? m[1].toLowerCase() : "";
  const raw = (m ? m[2] : head).replace(/\*\*/g, "").trim();
  const ask = raw.charAt(0).toUpperCase() + raw.slice(1);
  const at = lines.findIndex((l) => /^`[^`]+`$/.test(l));
  const anchor = at >= 0 ? lines.splice(at, 1)[0].slice(1, -1) : "";
  const why = lines.join("\n").trim();
  return (
    `<div class="alter-card"><div class="alter-card-head">` +
    (sev ? `<span class="alter-verdict-pill alter-verdict-${sev === "blocking" ? "warn" : "hold"}">${sev}</span>` : "") +
    `<span class="alter-card-anchor" title="${escapeHtml(anchor)}">${escapeHtml(anchor.split("/").slice(-2).join("/") || "whole PR")}</span></div>` +
    `<div class="alter-finding">${mini(ask)}${why ? `<div class="alter-finding-why">${mini(why)}</div>` : ""}</div></div>`
  );
}

function renderReview(text) {
  const body = withoutJsonFence(text);
  const parts = body.split(/^#{2,4}\s*(Changes needed|Checked)\s*$/im);
  const section = (name) => {
    const i = parts.findIndex((p, k) => k % 2 === 1 && p.toLowerCase() === name);
    return i < 0 ? null : parts[i + 1].trim();
  };
  const changes = section("changes needed");
  if (changes === null) return reviewHeader(body) + mini(body);
  const summary = parts[0].replace(/^.*(Verdict|Reproduced):.*$/gim, "").trim();
  const items = changes.split(/^\s*\d+\.\s+/m).map((x) => x.trim()).filter(Boolean);
  const numbered = /^\s*\d+\.\s+/m.test(changes);
  const checked = section("checked");
  return (
    reviewHeader(body) +
    (summary ? `<div class="alter-summary">${mini(summary)}</div>` : "") +
    `<b class="md-h">Changes needed</b>` +
    (numbered ? items.map(findingCard).join("") : mini(changes)) +
    (checked ? `<details class="alter-checked"><summary>What was checked</summary><div class="det-body">${mini(checked)}</div></details>` : "")
  );
}

function withoutJsonFence(text) {
  return (text || "").replace(/\n*```json[\s\S]*```\s*$/i, "").trim();
}

function fit(ta) {
  ta.style.height = "auto";
  ta.style.height = ta.scrollHeight + "px";
}

function showPostResult(note, r, rerun) {
  if (!note) return;
  if (r && r.ok) note.innerHTML = `<span class="alter-ok">${r.note ? `✓ Posted. ${escapeHtml(r.note)}` : "✓ Posted to the PR."}</span>`;
  else if (r && r.stale) {
    note.innerHTML = `<span class="alter-err">${escapeHtml(r.error)}</span> <button id="alter-rerun" class="alter-link">Re-run review</button>`;
    onAction(note.querySelector("#alter-rerun"), "click", rerun);
  } else note.innerHTML = `<span class="alter-err">${escapeHtml((r && r.error) || "Failed to post.")}</span>`;
  note.scrollIntoView({ block: "nearest" });
}

const EVENTS = { approve: "Approve", request_changes: "Request changes", comment: "Comment" };

function preview(foot, session, { back, rerun, keep }) {
  const d = parseDraft(session.draft);
  const { pr } = session.page;
  const dest = `${pr.owner}/${pr.repo}#${pr.num}`;
  const event = extractEvent(session.answer);
  const sent = (session.sent ||= new Map());
  foot.innerHTML = `
    <div id="alter-cards"></div>
    <div id="alter-foot-btns">
      ${Object.entries(EVENTS).map(([ev, label]) => `<button data-ev="${ev}" class="${ev === event ? "alter-primary" : ""}">${label}</button>`).join("")}
    </div>
    <div id="alter-foot-btns2">
      <button id="alter-back" class="alter-ghost">Back</button>
    </div>
    <div id="alter-foot-note"></div>`;
  const cards = foot.querySelector("#alter-cards");
  const noteEl = foot.querySelector("#alter-foot-note");
  const btn = (ev) => foot.querySelector(`#alter-foot-btns button[data-ev="${ev}"]`);
  const current = () => draftFromJson(d);
  const syncEvents = () => {
    if (!cards.isConnected) return;
    const body = (d.body || "").trim();
    const empty = !body && !d.comments.length;
    const asks = !empty && (d.comments.length > 0 || !/^no changes requested\.?/i.test(body));
    btn("approve").hidden = asks;
    btn("request_changes").hidden = !asks;
    const sentBy = empty ? "" : sent.get(current());
    for (const [key, label] of Object.entries(EVENTS)) {
      btn(key).disabled = !!sentBy || (key === "comment" && empty);
      btn(key).textContent = sentBy === key ? "Posted" : label;
    }
    btn("approve").classList.toggle("alter-primary", !asks && !empty && !sentBy);
    btn("request_changes").classList.toggle("alter-primary", asks && !sentBy);
    btn("comment").classList.remove("alter-primary");
    session.draft = current();
    const n = d.comments.length;
    noteEl.textContent = sentBy
      ? `Posted to ${dest}. Edit the text to post again.`
      : empty
      ? "Nothing to post yet. Write the review body above, or ask for a draft comment."
      : `Goes to ${dest} as a public review${n ? ` with ${n} inline comment${n > 1 ? "s" : ""}` : ""}. The text above is exactly what posts.`;
  };
  const draw = () => {
    cards.innerHTML = "";
    d.comments.forEach((c, i) => {
      const card = document.createElement("div");
      card.className = "alter-card";
      const file = c.path.split("/").pop();
      card.innerHTML = `<div class="alter-card-head"><span class="alter-card-anchor" title="${escapeHtml(c.path)}:${c.line}">${escapeHtml(file)}:${c.line}</span><span class="alter-card-hint">inline</span><button class="alter-card-x" title="Drop this comment">×</button></div><textarea class="alter-post-text" rows="1"></textarea>`;
      const ta = card.querySelector("textarea");
      ta.value = c.body || "";
      ta.addEventListener("input", () => {
        c.body = ta.value;
        fit(ta);
        syncEvents();
      });
      onAction(card.querySelector(".alter-card-x"), "click", () => {
        d.comments.splice(i, 1);
        draw();
      });
      cards.appendChild(card);
    });
    if (d.comments.length && !(d.body || "").trim() && !d.showBody) {
      const add = document.createElement("button");
      add.className = "alter-link alter-add-body";
      add.textContent = "+ Add a review body";
      onAction(add, "click", () => {
        d.showBody = true;
        draw();
        cards.querySelector(".alter-card-body textarea").focus();
      });
      cards.appendChild(add);
    } else {
      const bodyCard = document.createElement("div");
      bodyCard.className = "alter-card alter-card-body";
      bodyCard.innerHTML = `<div class="alter-card-head"><span class="alter-card-anchor">Review body</span><span class="alter-card-hint">${d.comments.length ? "posted with the inline comments" : "the whole review"}</span></div><textarea class="alter-post-text" rows="2"></textarea>`;
      const bta = bodyCard.querySelector("textarea");
      bta.value = d.body || "";
      bta.addEventListener("input", () => {
        d.body = bta.value;
        fit(bta);
        syncEvents();
      });
      cards.appendChild(bodyCard);
    }
    cards.querySelectorAll("textarea").forEach(fit);
    syncEvents();
  };
  const post = async (event) => {
    const text = current();
    const { body, comments } = parseDraft(text);
    if (!body && !comments.length) {
      noteEl.innerHTML = '<span class="alter-err">Nothing to post, the comment is empty.</span>';
      return;
    }
    const b = btn(event);
    b.disabled = true;
    b.textContent = "Posting…";
    const r = await send({ type: "gh", repo: `${pr.owner}/${pr.repo}`, num: pr.num, body, event, comments, head: session.head });
    b.disabled = false;
    b.textContent = EVENTS[event];
    if (r && r.ok) {
      sent.set(text, event);
      syncEvents();
      keep();
    }
    showPostResult(noteEl, r, rerun);
  };
  draw();
  onAction(foot.querySelector("#alter-back"), "click", back);
  Object.keys(EVENTS).forEach((ev) => onAction(btn(ev), "click", () => post(ev)));
}

globalThis.ALTER.review = { reviewJson, draftFromJson, parseDraft, extractDraft, isReady, render: renderReview, withoutJsonFence, preview };
})();
