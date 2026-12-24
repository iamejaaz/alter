// Injected on GitHub PR pages. Adds a "Review with Alter" button that pulls the
// PR diff and runs it through the model you picked for PR review in the extension settings.
// IIFE-wrapped so its top-level names don't collide with sibling content scripts.
(() => {
const { onAction } = window.ALTER;

// Shared helpers + reply voice live in shared.js (window.ALTER) — loaded first.
const { escapeHtml, humanizeErr, mini, REVIEW_SYSTEM, COMMENT_VOICE, reviewJson, followupParams, FOLLOWUP_SYSTEM, REPLY_INTENT, nearBottom, stickBottom, pinToBottom, send, askQueue, floating, foldSteps, ago, confirmIn } = window.ALTER;

function prParts() {
  const m = location.pathname.match(/^\/([A-Za-z0-9_-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)/);
  return m ? { owner: m[1], repo: m[2], num: m[3] } : null;
}

function issueParts() {
  const m = location.pathname.match(/^\/([A-Za-z0-9_-]+)\/([A-Za-z0-9._-]+)\/issues\/(\d+)/);
  return m ? { owner: m[1], repo: m[2], num: m[3] } : null;
}

document.getElementById("alter-actions")?.remove();

const pageParts = () => prParts() || issueParts();

function prAuthor() {
  const el = document.querySelector("a.author");
  if (!el) return "";
  const href = el.getAttribute("href") || "";
  const m = href.match(/^\/([^/?#]+)$/);
  const login = m ? m[1] : el.textContent.trim();
  return /^[a-z\d](?:[a-z\d_]|-(?=[a-z\d])){0,38}$/i.test(login) ? login : "";
}

async function getChecks(parts) {
  const r = await send({ type: "gh-checks", repo: `${parts.owner}/${parts.repo}`, num: parts.num });
  return r && r.ok ? r.text || "" : "";
}

let session = null;
let running = false;
const queue = askQueue({
  list: () => document.getElementById("alter-queue"),
  rowClass: "alter-step alter-step-say alter-queued",
  alive: () => !!session,
  run: (q) => followUp(q),
  interrupt: () => {
    if (session && session.reviewing && session.sessionId) session.resumeReview = true;
    stopAllRuns();
  },
});

const CONTINUE_REVIEW =
  "You were stopped part-way through this review because the user sent a message. First answer that message in a sentence or two, above the result. Then carry on with the review from where you stopped, without redoing the steps you already ran, and finish with the full output.";

let botLogin = "";

const REVIEW_STORE = "alter_reviews";
async function savedReview(key) {
  try {
    return ((await chrome.storage.local.get(REVIEW_STORE))[REVIEW_STORE] || {})[key] || null;
  } catch (_) {
    return null;
  }
}
async function saveReview(key, rec) {
  try {
    const all = (await chrome.storage.local.get(REVIEW_STORE))[REVIEW_STORE] || {};
    all[key] = rec;
    const keep = Object.entries(all).sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at)).slice(0, 30);
    await chrome.storage.local.set({ [REVIEW_STORE]: Object.fromEntries(keep) });
  } catch (_) {}
}

// Ignore re-clicks while a review is in flight: a second run() would clear the
// panel and detach the live block.
const MODEL_BLOCKED = /usage credits|switch to another model|not available (?:on|for) your|model .*(?:unavailable|not found|not supported)/i;
const CLAUDE_CHOICES = [
  ["claude-opus-5-5", "Opus 5.5"],
  ["claude-sonnet-5-5", "Sonnet 5.5"],
  ["claude-haiku-4-5-20251001", "Haiku 4.5"],
];

const NEEDS_UPDATE = /claude update|or newer is required|update the claude|upgrade codex|codex .*out of date/i;

function updateRow(kind) {
  const row = document.createElement("div");
  row.className = "alter-switch";
  row.innerHTML = `<button class="alter-link">Update ${kind === "codex" ? "Codex" : "Claude Code"}</button>`;
  onAction(row.querySelector("button"), "click", async () => {
    row.textContent = "Opening Terminal…";
    const r = await send({ type: "cli-update", kind });
    row.textContent = r && r.ok ? "Updating in Terminal. Run this again when it finishes." : (r && r.error) || "Couldn't start the update. Is Alter running?";
  });
  return row;
}

function retryFor(label) {
  if (label === "review") return () => run(true);
  if (!session) return null;
  const q = session.lastQ;
  const map = {
    verify: () => queue.exclusive(verifyOnBench),
    "Fix PR": () => queue.exclusive(fixPr),
    "Push to PR": () => queue.exclusive(pushPrFix),
    draft: () => queue.exclusive(draftComment),
    "Prepare fix": () => runIssueFix(),
    "Push & open PR": () => queue.exclusive(pushIssueFix),
    "Follow-up": q && (() => followUp(q)),
    "Draft comment": q && (() => followUp(q)),
  };
  return map[label] || null;
}

function modelSwitch(label) {
  const row = document.createElement("div");
  row.className = "alter-switch";
  row.innerHTML = `<span>Use another Claude model:</span><button type="button" aria-label="Claude model" class="alter-choice-trigger"></button><button class="alter-link">${label === "review" ? "Retry review" : "Save"}</button>`;
  const trigger = row.querySelector(".alter-choice-trigger");
  const options = CLAUDE_CHOICES.map(([value, label]) => ({ value, label }));
  let model = options[0].value;
  trigger.textContent = options[0].label;
  attachAlterChoice(trigger, () => ({ options, value: model }), value => {
    model = value;
    trigger.textContent = options.find(item => item.value === model).label;
  });
  onAction(row.querySelector(".alter-link"), "click", async () => {
    await chrome.storage.local.set({ claudeModel: model });
    if (session) session.model = model;
    if (label === "review") return run(true);
    row.innerHTML = `<span>Saved. Click the action again to run it on ${escapeHtml(CLAUDE_CHOICES.find(([v]) => v === model)[1])}.</span>`;
  });
  return row;
}

async function run(fresh) {
  if (running) return;
  const parts = prParts();
  if (!fresh && parts) {
    if (!activeRuns.size && (await reconnectIfActive(true))) return;
    const saved = await savedReview(prKey(parts));
    if (saved) return showSaved(parts, saved);
  }
  running = true;
  const btn = document.querySelector("#alter-actions button");
  if (btn) btn.disabled = true;
  try {
    await queue.exclusive(runInner);
  } finally {
    running = false;
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

async function runInner() {
  const parts = prParts();
  if (!parts) return;
  const { models, claudeModel } = await chrome.storage.local.get(["models", "claudeModel"]);
  const connectionId = models && models.prReview;
  openPanel();
  if (!connectionId) return needModel();

  setStatus("Reading CI…");
  const checks = await getChecks(parts).catch(() => "");
  const author = prAuthor();
  const authorBlock = author ? `PR author GitHub handle: @${author}\n\n` : "";
  const ciBlock = checks.trim() ? `CI checks:\n${checks.slice(0, 4000)}\n\n` : "";
  const prompt = `Review ${parts.owner}/${parts.repo}#${parts.num} with the frappe-pr-review skill.\n\n${authorBlock}${ciBlock}`;

  const state = await send({ type: "pr-reviewed", repo: `${parts.owner}/${parts.repo}`, num: parts.num });
  const head = state && state.ok && state.data ? state.data.head || "" : "";
  session = { parts, author, head, connectionId, model: claudeModel || undefined, review: "", draft: null, transcript: [] };
  clearBody();
  renderFooter();
  const block = appendBlock("assistant");
  session.reviewing = true;
  const raw = await streamAgent(block, {
    connectionId,
    includeMemory: true,
    model: session.model,
    system: REVIEW_SYSTEM,
    prompt,
    label: "review",
  });
  if (!session) return;
  session.reviewing = false;
  await reviewDone(raw);
}

async function autoRecord(key, runId) {
  try {
    const rec = ((await chrome.storage.local.get("auto_reviews")).auto_reviews || {})[key];
    return rec && rec.runId === runId ? rec : {};
  } catch (_) {
    return {};
  }
}

function markSent() {
  const d = parseDraft(extractDraft(session.review));
  const { replies, resolve } = threadsOf(session.review);
  session.sent ||= new Map();
  [serializeDraft(d), ...replies, ...resolve].map(threadKey).forEach((k) => k && session.sent.set(k, "bot"));
}

const sentNote = (sent) => (sent ? ` Sent to ${sent.by} ${ago(sent.at)}.` : "");

chrome.storage.onChanged.addListener(async (c) => {
  if (!c.auto_reviews || !session || !session.review || !session.autoRunId || session.autoSent) return;
  const s = session;
  const { sent } = await autoRecord(prKey(s.parts), s.autoRunId);
  if (!sent || session !== s || s.autoSent) return;
  s.autoSent = sent;
  markSent();
  const note = appendBlock("assistant");
  note.textContent = sentNote(sent).trim();
  if (s.syncPreview) s.syncPreview();
  await keepReview();
});

function keepReview(s = session) {
  const { parts, head, review, connectionId, model, autoSent, draft, replies, resolve, sent } = s;
  s.doneAt ||= new Date().toISOString();
  const posted = sent && sent.size ? { draft, replies, resolve, sent: [...sent] } : null;
  return saveReview(prKey(parts), { at: s.doneAt, head, review, connectionId, model, sent: autoSent, posted });
}

function restorePosted(saved) {
  if (saved && saved.posted) Object.assign(session, saved.posted, { sent: new Map(saved.posted.sent) });
  if (session.review && session.autoSent) markSent();
}

function loadThreads(s = session) {
  const { replies, resolve } = threadsOf(s.review);
  if (s.loadingThreads || !(replies.length || resolve.length)) return;
  s.loadingThreads = send({ type: "pr-threads", repo: `${s.parts.owner}/${s.parts.repo}`, num: s.parts.num }).then((r) => {
    if (!r || !r.ok || !Array.isArray(r.data)) return (s.loadingThreads = null);
    s.threads = r.data;
    if (session === s && s.showThreads) s.showThreads();
  });
}

async function reviewDone(raw) {
  Object.assign(session, { review: raw, draft: null, replies: null, resolve: null, sent: null, threads: null, loadingThreads: null });
  loadThreads();
  if (raw && session.autoRunId && !session.autoSent) {
    const s = session;
    const { sent } = await autoRecord(prKey(s.parts), s.autoRunId);
    if (session !== s) return;
    s.autoSent = sent;
  }
  if (raw && session.autoSent) markSent();
  if (raw) await keepReview();
  renderFooter();
  loadBot();
}

async function continueReview(q) {
  session.autoRunId = session.autoSent = session.doneAt = null;
  session.resumeReview = false;
  const p = session.parts;
  const block = appendBlock("assistant");
  session.reviewing = true;
  const raw = await streamAgent(block, {
    connectionId: session.connectionId,
    includeMemory: true,
    model: session.model,
    system: `${REVIEW_SYSTEM} ${CONTINUE_REVIEW}`,
    prompt: `Continue the review of ${p.owner}/${p.repo}#${p.num}.\n\nUser message: ${q}`,
    label: "review",
    resume: session.sessionId,
  });
  if (!session) return;
  session.reviewing = false;
  await reviewDone(raw);
}

async function showSaved(parts, saved) {
  openPanel();
  session = { parts, author: prAuthor(), head: saved.head, connectionId: saved.connectionId, model: saved.model, review: saved.review, draft: null, transcript: [], autoSent: saved.sent, doneAt: saved.at };
  restorePosted(saved);
  loadThreads();
  clearBody();
  const note = document.createElement("div");
  note.className = "alter-step alter-step-say";
  note.innerHTML = `Reviewed ${escapeHtml(ago(saved.at) + "." + sentNote(saved.sent))} <button class="alter-link">Run again</button>`;
  onAction(note.querySelector("button"), "click", () => run(true));
  document.querySelector("#alter-panel-body").appendChild(note);
  const ans = appendBlock("assistant");
  ans.innerHTML = renderReview(saved.review);
  renderFooter();
  const state = await send({ type: "pr-reviewed", repo: `${parts.owner}/${parts.repo}`, num: parts.num });
  const now = state && state.ok && state.data ? state.data.head : "";
  if (now && saved.head && now !== saved.head && note.isConnected) note.firstChild.textContent = `Reviewed ${ago(saved.at)}, and the PR has new commits since.${sentNote(saved.sent)} `;
}

const RUN_INTENT = /\b(verify|reproduce|repro|bench|console|run (?:it|this|that|the tests?|tests)|try it|execute)\b/i;

function sessionTranscript() {
  return `\n\nReview:\n${withoutJsonFence(session.review)}` + session.transcript.map((x) => `\n\nUser: ${x.q}\nYou: ${x.a}`).join("");
}

async function continueInAlter() {
  if (!session) return;
  const p = session.parts;
  const ref = session.kind === "issue" ? session.issue : `${p.owner}/${p.repo}#${p.num}`;
  const prompt = `Continue working on GitHub ${session.kind === "issue" ? "issue" : "PR"} ${ref}. Here is what was done so far in the browser panel, so pick up from it instead of starting over:${sessionTranscript()}\n\nAsk me what to do next if it is not clear from the last message.`;
  const r = await send({ type: "open-chat", prompt, title: ref, connectionId: session.connectionId, model: session.model });
  if (!r || !r.ok) appendBlock("assistant").innerHTML = `<span class="alter-err">${escapeHtml((r && r.error) || "Couldn't open Alter. Is the app running?")}</span>`;
}

async function runFollowUp(q) {
  const p = session.parts;
  const info = await send({ type: "repro-info" });
  const block = appendBlock("assistant");
  if (!(info && info.ok && info.data && info.data.configured)) {
    block.innerHTML = "No repro bench is set yet. In Alter, open <b>Settings, Support agent, Repro benches</b> and choose your bench folder. Then ask again.";
    return;
  }
  const a = await streamAgent(block, {
    connectionId: session.connectionId,
    includeMemory: true,
    model: session.model,
    mode: "verify",
    system: VERIFY_SYSTEM,
    prompt: `PR ${p.owner}/${p.repo}#${p.num}.${sessionTranscript()}\n\nUser: ${q}\n\nDo what the user asks by running it on the matching repro bench, then report.`,
    label: "verify",
    question: q,
  });
  session.transcript.push({ q, a });
}

async function followUp(q) {
  if (!session || !q.trim()) return;
  session.lastQ = q;
  appendBlock("user").textContent = q;
  if (session.resumeReview) return continueReview(q);
  if (session.kind !== "issue" && RUN_INTENT.test(q) && !REPLY_INTENT.test(q)) return runFollowUp(q);
  const t = session.transcript.map((x) => `\n\nUser: ${x.q}\nYou: ${x.a}`).join("");
  // Normal CHAT about the PR you already reviewed — not a fresh review each time.
  // A request for a comment to POST is a PR review comment (code refs welcome, in
  // your own review voice), NOT a customer reply — so bypass the customer voice.
  const isIssue = session.kind === "issue";
  const domain = isIssue
    ? "The work here is a fix you prepared on a local branch for a GitHub issue; you may read the branch with git and cite file:line."
    : `The work here is your review of GitHub PR ${session.parts.owner}/${session.parts.repo}#${session.parts.num}. Every question is about that PR: read it with \`gh pr view\` and \`gh pr diff\` when you need a fact, and never answer from the state of the local checkout. Cite file:line when the question is about the code. You cannot edit, commit or push from here: when asked to change the PR, say exactly what to change, and say that the "Fix this PR" button below prepares it. Never say a command is blocked or that you cannot run things: asking to run or verify something here runs it on the repro bench.`;
  const wantsReply = REPLY_INTENT.test(q);
  const system = wantsReply
    ? `${domain} ${FOLLOWUP_SYSTEM} You are drafting a PR REVIEW COMMENT to post on GitHub, in your OWN terse review voice from memory (not a customer reply): plain, direct, your exact phrasing. ${COMMENT_VOICE} ${ANCHOR_FORMAT} Output ONLY the comment.`
    : followupParams(q, domain).system;
  const label = wantsReply ? "Draft comment" : "Follow-up";
  const prompt =
    (isIssue ? `GitHub issue ${session.issue}.\n\n` : `GitHub PR ${session.parts.owner}/${session.parts.repo}#${session.parts.num}.\n\n`) +
    `Your review:\n${session.review || "(the review was stopped before it finished)"}${t}\n\nUser: ${q}\nYou:`;
  const block = appendBlock("assistant");
  const a = await streamAgent(block, {
    connectionId: session.connectionId,
    includeMemory: true,
    model: session.model,
    system,
    prompt,
    label,
    question: q,
    resume: session.sessionId,
  });
  session.transcript.push({ q, a });
}

const ANCHOR_FORMAT =
  "FORMAT, strictly: every ask that points at a line in the diff starts on its own line with `📍 <path>:<line>` (new-file side, a line that is IN the diff), followed by one to three short sentences and, when the fix is a one-liner, a ```suggestion block. Asks with no diff line (tests, title, rebase, screenshots, description) go together under one line containing only `💬`, at the end. Nothing before the first marker. Each 📍 block is posted as an inline comment on that line; the 💬 block is the review body.";

const DRAFT_SYSTEM =
  "You are the reviewer writing the comment to post on this PR, in your OWN standing voice from memory: terse, plain, direct, your exact phrasing — not a cleaned-up polished version. " + COMMENT_VOICE + " " + ANCHOR_FORMAT + " Output ONLY the comment, ready to paste.";

// Verify a PR by actually running it on a throwaway repro bench (SWE-agent-style
// reproducer). Uses the per-version repro benches; never touches the user's own
// checkout (works via `git -C <bench>/apps/<repo>`), and always restores the branch.
const VERIFY_SYSTEM = [
  "You verify a GitHub PR by RUNNING its code on a bench, not by reading the diff. Follow section 5b, \"Run the PR's own code\", of the frappe-pr-review skill (its SKILL.md is in your skills; read it first), and its where.sh to find the app and site.",
  "Repro benches (literal paths, use them exactly as written): {benches}. Pick the one whose version matches the PR's base branch. NEVER put $ALTER_REPRO_* or any $-variable in a command: the sandbox denies shell expansion. Run `bench` bare from that bench folder (`cd <bench> && bench --site …`), never by absolute path, never wrapped in `timeout`. If testing is disabled on the site, run `bench --site <site> set-config allow_tests true` once. A script goes through `{skill}/scripts/repro.sh develop -` on stdin, never `env/bin/python` or `bench console` directly.",
  "Output in exactly this shape and nothing else. Line 1: `Verdict: READY` (safe to approve), `Verdict: NEEDS CHANGES` or `Verdict: NEEDS HUMAN JUDGMENT`. Line 2: `Reproduced: yes` when you ran the PR's code, else `Reproduced: no`. Then two or three plain sentences: what the PR does for a user and whether it works. Then a line `### Changes needed` followed by a numbered list, one item per change the author must make, each item exactly: `1. **Blocking**: <the change, one sentence>` (or **Nit**), next line the anchor in backticks like `path/to/file.py:123`, next line why, as a plain user example (a user does X, gets Y, should get Z). Count the review's findings that still hold and anything your run exposed. If nothing needs changing, the single line `None.` under the heading. Then a line `### Checked` and under it everything about how you ran it: commands, test results, the before and after comparison, environment problems, what the bench was left with. Nothing about the run goes above `### Checked`. NEVER say READY or Reproduced: yes without actually running the PR's code.",
].join(" ");

async function fixPr() {
  if (!session) return;
  appendBlock("user").textContent = "Fix this PR";
  const p = session.parts;
  const t = sessionTranscript();
  const block = appendBlock("assistant");
  const a = await streamAgent(block, {
    connectionId: session.connectionId,
    includeMemory: true,
    model: session.model,
    mode: "pr",
    support: { ticket: p.num, verb: "prfix", site: "github.com", issue: `${p.owner}/${p.repo}#${p.num}`, transcript: t },
    label: "Fix PR",
  });
  session.transcript.push({ q: "Fix this PR", a });
  session.fixPrepared = /Commit:\s*`?[0-9a-f]{7,40}/i.test(a || "");
  if (!document.getElementById("alter-cards")) renderFooter();
}

async function pushPrFix() {
  if (!session || !session.fixPrepared) return;
  const p = session.parts;
  const dest = `${p.owner}/${p.repo}#${p.num}`;
  if (!(await panelConfirm(`Push the prepared commit onto the branch of <b>${escapeHtml(dest)}</b>. This is public.`, "Push"))) return;
  appendBlock("user").textContent = "Push to PR";
  const t = session.transcript.slice(-1).map((x) => `\n\nUser: ${x.q}\nYou: ${x.a}`).join("");
  const block = appendBlock("assistant");
  const a = await streamAgent(block, {
    connectionId: session.connectionId,
    includeMemory: true,
    model: session.model,
    mode: "pr-push",
    support: { ticket: p.num, verb: "prfix_push", site: "github.com", issue: dest, transcript: t },
    label: "Push to PR",
  });
  session.transcript.push({ q: "Push to PR", a });
  session.fixPrepared = !a;
  if (!document.getElementById("alter-cards")) renderFooter();
}

async function verifyOnBench() {
  if (!session) return;
  appendBlock("user").textContent = "Verify on bench";
  const p = session.parts;
  const block = appendBlock("assistant");
  const a = await streamAgent(block, {
    connectionId: session.connectionId,
    includeMemory: true,
    model: session.model,
    mode: "verify",
    system: VERIFY_SYSTEM,
    prompt: `Verify PR ${p.owner}/${p.repo}#${p.num}. Check its base branch with gh, pick the matching repro bench, run it, and report.${session.review ? `\n\nThe review you are verifying against:\n${withoutJsonFence(session.review)}` : ""}`,
    label: "verify",
  });
  session.verify = a;
}

async function draftComment() {
  if (!session) return;
  appendBlock("user").textContent = "Draft comment";
  // The skill already wrote the comments as JSON; render those instead of
  // asking the model for a second, prose version that would lose its anchors.
  const fromSkill = reviewJson(session.review);
  if (fromSkill) {
    session.draft = draftFromJson(fromSkill);
    appendBlock("assistant").textContent = session.draft || "The review has nothing to ask.";
    renderPostPreview(session.draft);
    return;
  }
  const block = appendBlock("assistant");
  const draft = await streamAgent(block, {
    connectionId: session.connectionId,
    includeMemory: true,
    model: session.model,
    system: DRAFT_SYSTEM,
    prompt: `PR ${session.parts.owner}/${session.parts.repo}#${session.parts.num}.${session.author ? ` PR author GitHub handle: @${session.author}.` : ""}\n\nYour review:\n${session.review}\n\nWrite the comment to post.`,
    label: "draft",
  });
  if (draft) {
    session.draft = draft;
    renderPostPreview(draft);
  }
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

async function postToGh(event, text, btn, onSent) {
  if (!session) return;
  const note = document.querySelector("#alter-foot-note");
  const { body, comments } = parseDraft(text);
  if (!body && !comments.length) {
    if (note) note.innerHTML = `<span class="alter-err">Nothing to post — the comment is empty.</span>`;
    return;
  }
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Posting…";
  const r = await send({
    type: "gh",
    repo: `${session.parts.owner}/${session.parts.repo}`,
    num: session.parts.num,
    body,
    event,
    comments,
    head: session.head,
  });
  btn.disabled = false;
  btn.textContent = label;
  if (r && r.ok) onSent([text]);
  showPostResult(r, r && r.ok ? (r.note ? `✓ Posted. ${escapeHtml(r.note)}` : "✓ Posted to the PR.") : "");
}

function showPostResult(r, okHtml) {
  const note = document.querySelector("#alter-foot-note");
  if (!note) return;
  if (r && r.ok) note.innerHTML = `<span class="alter-ok">${okHtml}</span>`;
  else if (r && r.stale) {
    note.innerHTML = `<span class="alter-err">${escapeHtml(r.error)}</span> <button id="alter-rerun" class="alter-link">Re-run review</button>`;
    onAction(note.querySelector("#alter-rerun"), "click", () => run(true));
  } else note.innerHTML = `<span class="alter-err">${escapeHtml((r && r.error) || "Failed to post.")}</span>`;
  note.scrollIntoView({ block: "nearest" });
}

// Hide the reasoning-model <think> block while it streams; show the answer that
// follows the closing tag.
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

function displayText(full) {
  if (full.includes("</think>")) return full.slice(full.lastIndexOf("</think>") + 8).trim();
  if (full.includes("<think>")) return null; // still thinking
  return full;
}

// The verdict is one line somewhere in a long review, and the JSON fence at the
// end is for the poster, not the reader. Pull the verdict up into a header and
// keep the fence out of the rendered text.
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

// Every in-flight run, not just the newest. A second follow-up sent before the
// first finished used to overwrite a single slot, leaving the first one running
// with nothing able to reach it, so Stop only killed the last one.
const activeRuns = new Set(); // { runId, stop, detach }
const stopAllRuns = () => [...activeRuns].forEach((r) => r.stop());
const detachAllRuns = () => [...activeRuns].forEach((r) => r.detach());

// Persist a run's runId per PR so a page-tab reload can RECONNECT to the
// still-running bridge job instead of orphaning it.
const RUN_STORE = "pr_active_runs";
function prKey(parts) {
  return `${parts.owner}/${parts.repo}#${parts.num}`;
}
async function saveActiveRun(rec) {
  try {
    const s = await chrome.storage.local.get(RUN_STORE);
    const runs = s[RUN_STORE] || {};
    runs[rec.key] = rec;
    await chrome.storage.local.set({ [RUN_STORE]: runs });
  } catch (_) {}
}
async function clearActiveRun(key) {
  try {
    const s = await chrome.storage.local.get(RUN_STORE);
    const runs = s[RUN_STORE] || {};
    if (runs[key]) {
      delete runs[key];
      await chrome.storage.local.set({ [RUN_STORE]: runs });
    }
  } catch (_) {}
}
async function getActiveRun(key) {
  try {
    const s = await chrome.storage.local.get(RUN_STORE);
    return (s[RUN_STORE] || {})[key] || null;
  } catch (_) {
    return null;
  }
}

// Drive a bridge run's live feed by polling (~1.2s). Works for a fresh run
// (opts.start fires agent-start) and for reconnecting to an already-running one
// after reload (no start — it already exists server-side).
function pollRun(el, runId, opts) {
  opts = opts || {};
  const parts = pageParts();
  const key = parts ? prKey(parts) : null;
  return new Promise((resolve) => {
    const t0 = Date.now();
    el.innerHTML =
      '<div class="alter-steps"></div><div class="alter-working"><span class="alter-spin"></span><span class="alter-elapsed">Thinking… 0s</span></div>';
    const panelBody = document.getElementById("alter-panel-body");
    if (panelBody) panelBody.scrollTop = panelBody.scrollHeight;
    const stepsEl = el.querySelector(".alter-steps");
    const workEl = el.querySelector(".alter-working");
    const elapsedEl = el.querySelector(".alter-elapsed");
    let done = false;
    let poll = null;
    let shown = 0;
    // A tool call with no result yet means the agent is waiting on execution,
    // not on the model, and the label should say so.
    let running = false;

    const cleanup = () => {
      clearInterval(tick);
      clearInterval(poll);
      activeRuns.delete(run);
      showStop(activeRuns.size > 0);
      if (key) clearActiveRun(key);
    };
    const tick = setInterval(() => {
      if (!done) elapsedEl.textContent = `${running ? "Running" : "Thinking"}… ${Math.round((Date.now() - t0) / 1000)}s`;
    }, 1000);

    const renderSteps = (steps) => {
      if (steps.length <= shown) return;
      // Only follow the stream to the bottom if the user is already there.
      pinToBottom(document.getElementById("alter-panel-body"), () => {
        for (let i = shown; i < steps.length; i++) {
          const d = document.createElement("div");
          const tool = steps[i].indexOf("▸ ") === 0;
          const out = steps[i].indexOf("↳ ") === 0;
          d.className = "alter-step" + (tool ? " alter-step-tool" : out ? " alter-step-out" : " alter-step-say");
          d.textContent = steps[i];
          stepsEl.appendChild(d);
          running = tool;
        }
        shown = steps.length;
      });
    };

    const run = {
      runId,
      stop: () => {
        if (done) return;
        done = true;
        cleanup();
        send({ type: "cancel", runId });
        workEl.textContent = "Stopped.";
        resolve("");
      },
      // Let go of the run without cancelling it: stop polling and leave the
      // stored runId alone, so the bridge keeps working and opening the PR again
      // reconnects. Closing a tab already behaves this way; leaving the page
      // should not be the one thing that throws a review away.
      detach: () => {
        if (done) return;
        done = true;
        clearInterval(tick);
        clearInterval(poll);
        activeRuns.delete(run);
        reconnected.delete(runId);
        showStop(activeRuns.size > 0);
        resolve("");
      },
    };
    activeRuns.add(run);
    showStop(true);

    const fail = (msg) => {
      if (done) return;
      done = true;
      cleanup();
      workEl.remove();
      const b = document.createElement("div");
      b.className = "alter-banner";
      b.textContent = humanizeErr(msg);
      el.appendChild(b);
      if (NEEDS_UPDATE.test(msg || "")) el.appendChild(updateRow(/codex/i.test(msg) ? "codex" : "claude"));
      else if (MODEL_BLOCKED.test(msg || "")) el.appendChild(modelSwitch(opts.label));
      else {
        const again = retryFor(opts.label);
        if (again) {
          const row = document.createElement("div");
          row.className = "alter-switch";
          row.innerHTML = '<button class="alter-link">Retry</button>';
          onAction(row.querySelector("button"), "click", () => {
            row.remove();
            again();
          });
          el.appendChild(row);
        }
      }
      resolve("");
    };

    let misses = 0;
    const doPoll = async () => {
      if (done) return;
      const r = await send({ type: "agent-poll", runId });
      if (done) return;
      if (r && r.reloaded) return fail(r.error);
      if (!r || !r.ok || !r.data) {
        if (++misses >= 15) fail("Lost contact with Alter. Check the app is running, then run this again.");
        return;
      }
      misses = 0;
      const p = r.data;
      if (p.sessionId && session) session.sessionId = p.sessionId;
      renderSteps(p.steps || []);
      if (p.done) {
        if (p.error) return fail(p.error === "run not found" ? "Alter restarted and lost this run." : p.error);
        if (!(p.text || "").trim()) return fail("The model returned an empty reply. Try again.");
        done = true;
        cleanup();
        workEl.remove();
        foldSteps(stepsEl, "alter-checked");
        const ans = document.createElement("div");
        ans.className = "alter-answer";
        const clean = displayText(p.text || "") ?? (p.text || "");
        const body = document.getElementById("alter-panel-body");
        const wasAtBottom = nearBottom(body);
        ans.innerHTML = opts.label === "review" || opts.label === "verify" ? renderReview(clean) : mini(clean);
        el.appendChild(ans);
        // Only reposition if the user was following along at the bottom.
        if (wasAtBottom && body) {
          if (ans.getBoundingClientRect().height > body.clientHeight) ans.scrollIntoView({ block: "start", behavior: "smooth" });
          else stickBottom(body);
        }
        resolve(clean);
      }
    };

    const begin = () => {
      poll = setInterval(doPoll, 1200);
      doPoll();
    };
    if (opts.start) {
      opts.start(runId).then((r) => {
        if (done) return;
        if (!r || !r.ok) return fail(r && r.error);
        begin();
      });
    } else {
      begin();
    }
  });
}

function streamAgent(el, params) {
  const runId =
    (self.crypto && crypto.randomUUID && crypto.randomUUID()) || "r" + Date.now() + Math.random();
  const parts = pageParts();
  if (parts)
    saveActiveRun({
      key: prKey(parts),
      runId,
      connectionId: params.connectionId,
      model: params.model,
      label: params.label || "review",
      question: params.question,
      head: (session && session.head) || "",
      fixPrepared: !!(session && session.fixPrepared),
    });
  return pollRun(el, runId, {
    label: params.label,
    start: (rid) =>
      params.support
        ? send({ type: "support-start", ...params.support, connectionId: params.connectionId, includeMemory: params.includeMemory, model: params.model, runId: rid })
        : send({
            type: "agent-start",
            runLabel: parts ? `${{ review: "Review", verify: "Verify on bench", draft: "Draft" }[params.label] || "Review"} ${prKey(parts)}` : "",
            kind: "review",
            connectionId: params.connectionId,
            includeMemory: params.includeMemory,
            system: params.system,
            prompt: params.prompt,
            model: params.model,
            mode: params.mode,
            resume: params.resume,
            runId: rid,
          }),
  });
}

// After a page-tab reload, re-attach to a review still running on the bridge.
const reconnected = new Set();
async function reconnectIfActive(asked) {
  const parts = pageParts();
  if (!parts || (!asked && document.getElementById("alter-panel"))) return false;
  const key = prKey(parts);
  const checked = reconnected.has(key);
  reconnected.add(key);
  const rec = await getActiveRun(key);
  if (!rec) return false;
  if (asked ? (rec.label || "review") !== "review" : reconnected.has(rec.runId) || (checked && !rec.auto)) return false;
  reconnected.add(rec.runId);
  const r = await send({ type: "agent-poll", runId: rec.runId });
  if (!r || !r.ok || !r.data || (r.data.done && r.data.error === "run not found")) {
    clearActiveRun(key);
    return false;
  }
  if (running || (!asked && document.getElementById("alter-panel"))) return running;
  running = true;
  const btn = document.querySelector("#alter-actions button");
  if (btn) btn.disabled = true;
  openPanel();
  const isIssue = !!issueParts();
  const isReview = !rec.label || rec.label === "review";
  const saved = isIssue || isReview ? null : await savedReview(key);
  session = { parts, head: rec.head || (saved && saved.head) || "", connectionId: rec.connectionId, model: rec.model, diff: "", note: "", review: saved ? saved.review : "", draft: null, transcript: [], kind: isIssue ? "issue" : "pr", issue: isIssue ? `${location.origin}/${parts.owner}/${parts.repo}/issues/${parts.num}` : "", fixPrepared: !!rec.fixPrepared && !/^Push/.test(rec.label) };
  if (isIssue) document.querySelector("#alter-panel-title").textContent = "Alter — Fix issue";
  clearBody();
  const auto = isReview ? await autoRecord(key, rec.runId) : {};
  Object.assign(session, { autoRunId: rec.auto && rec.runId, autoSent: auto.sent || (saved && saved.sent), doneAt: auto.doneAt || (saved && saved.at) });
  restorePosted(saved);
  loadThreads();
  if (rec.question) appendBlock("user").textContent = rec.question;
  const note = document.createElement("div");
  note.className = "alter-step alter-step-say";
  note.textContent = r.data.done
    ? `${isReview ? "Review" : "This run"} finished${auto.doneAt ? " " + ago(auto.doneAt) : ""}.${sentNote(auto.sent)}`
    : `Reconnected to a ${isReview ? "review" : "run"} in progress…`;
  document.querySelector("#alter-panel-body").appendChild(note);
  renderFooter();
  const block = appendBlock("assistant");
  let a = "";
  try {
    a = await queue.exclusive(() => pollRun(block, rec.runId, { label: rec.label }));
  } finally {
    running = false;
    if (btn && btn.isConnected) btn.disabled = false;
  }
  if (!session) return true;
  if (rec.label === "draft") {
    if (a) {
      session.draft = a;
      renderPostPreview(a);
    }
  } else if (session.kind === "issue") {
    session.review = a;
    session.transcript.push({ q: rec.question || rec.label || "Prepare fix", a });
    if (rec.label === "Prepare fix") session.fixPrepared = !!a;
    if (rec.label === "Push & open PR") session.fixPrepared = !PR_LINK.test(a || "");
    renderFooter();
  } else if (isReview) {
    await reviewDone(a);
  } else {
    session.transcript.push({ q: rec.question || rec.label, a });
    if (rec.label === "Fix PR") session.fixPrepared = /Commit:\s*`?[0-9a-f]{7,40}/i.test(a || "");
    if (rec.label === "Push to PR") session.fixPrepared = !a;
    if (!document.getElementById("alter-cards")) renderFooter();
  }
  return true;
}

function showStop(on) {
  const b = document.getElementById("alter-stop");
  if (b) b.style.display = on ? "" : "none";
  const x = document.getElementById("alter-close");
  if (x) x.title = on ? "Stop and close" : "Close";
}

// The button answers the first question a reviewer has: has this PR been
// reviewed already, and when. Asked once per PR page, and again after a run.
async function loadBot() {
  const parts = prParts();
  if (!parts) return;
  const r = await send({ type: "pr-reviewed", repo: `${parts.owner}/${parts.repo}`, num: parts.num });
  if (r && r.ok && r.data) botLogin = r.data.bot || "";
}

let reviewOff = false;
let fixOff = false;
function checkPlugin() {
  send({ type: "repro-info" }).then((r) => {
    reviewOff = !!(r && r.ok && r.data && r.data.review === false);
    fixOff = !!(r && r.ok && r.data && r.data.support === false);
  }).catch(() => {});
}
checkPlugin();
setInterval(checkPlugin, 60000);
function ensureButton() {
  const isIssue = !!issueParts();
  const existing = document.getElementById("alter-actions");
  if ((isIssue ? fixOff : reviewOff) || (!prParts() && !isIssue)) return existing && existing.remove();
  if (existing) return;
  const wrap = document.createElement("div");
  wrap.id = "alter-actions";
  const b = document.createElement("button");
  b.className = "alter-action-btn";
  b.textContent = isIssue ? "Fix with Alter" : "Review with Alter";
  onAction(b, "click", () => (isIssue ? runIssueFix() : run()));
  wrap.appendChild(b);
  document.body.appendChild(wrap);
  loadBot();
}

async function runIssueFix() {
  if (running) return;
  running = true;
  const btn = document.querySelector("#alter-actions button");
  if (btn) btn.disabled = true;
  try {
    const parts = issueParts();
    const { models, claudeModel } = await chrome.storage.local.get(["models", "claudeModel"]);
    const connectionId = models && models.prReview;
    openPanel();
    document.querySelector("#alter-panel-title").textContent = "Alter — Fix issue";
    clearBody();
    if (!connectionId) return needModel();
    const issue = `${location.origin}/${parts.owner}/${parts.repo}/issues/${parts.num}`;
    session = { parts, issue, connectionId, model: claudeModel || undefined, review: "", draft: null, transcript: [], kind: "issue" };
    appendBlock("user").textContent = `Fix ${parts.owner}/${parts.repo}#${parts.num}`;
    renderFooter();
    const block = appendBlock("assistant");
    const a = await queue.exclusive(() =>
      streamAgent(block, {
        connectionId,
        includeMemory: true,
        model: session.model,
        mode: "pr",
        support: { ticket: parts.num, verb: "issue", site: "github.com", issue },
        label: "Prepare fix",
      })
    );
    session.review = a;
    session.transcript.push({ q: "Prepare fix", a });
    session.fixPrepared = !!a;
    renderFooter();
  } finally {
    running = false;
    if (btn && btn.isConnected) btn.disabled = false;
  }
}

const PR_LINK = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
async function pushIssueFix() {
  if (!session || session.kind !== "issue") return;
  const s = session;
  if (!(await panelConfirm(`Push the prepared fix for <b>${escapeHtml(prKey(s.parts))}</b> and open a pull request. This is public.`, "Push"))) return;
  appendBlock("user").textContent = "Push & open PR";
  const t = session.transcript.map((x) => `\n\nUser: ${x.q}\nYou: ${x.a}`).join("");
  const block = appendBlock("assistant");
  const a = await streamAgent(block, {
    connectionId: session.connectionId,
    includeMemory: true,
    model: session.model,
    mode: "pr-push",
    support: { ticket: session.parts.num, verb: "issue_push", site: "github.com", issue: session.issue, transcript: t },
    label: "Push & open PR",
  });
  if (session !== s) return;
  session.transcript.push({ q: "Push & open PR", a });
  session.fixPrepared = !PR_LINK.test(a || "");
  renderFooter();
}

function openPanel() {
  let el = document.getElementById("alter-panel");
  if (el) return el;
  el = document.createElement("div");
  el.id = "alter-panel";
  el.innerHTML = `
    <div id="alter-panel-head">
      <span id="alter-panel-title">Alter — PR review</span>
      <div>
        <button id="alter-copy" title="Copy the review, or the comments while you preview them" aria-label="Copy">${window.ALTER.ICON_COPY}</button>
        <button id="alter-wrong" title="Something wrong in this review? Tell Alter" aria-label="Report a mistake">${window.ALTER.ICON_WRONG}</button>
        <button id="alter-stop" title="Stop the review" style="display:none">Stop</button>
        <button id="alter-min" title="Minimize">–</button>
        <button id="alter-close" title="Close">×</button>
      </div>
    </div>
    <div id="alter-panel-body"></div>
    <div id="alter-panel-foot"></div>`;
  document.body.appendChild(el);
  const float = floating(el, el.querySelector("#alter-panel-head"), "alter_panel_box");

  onAction(el.querySelector("#alter-copy"), "click", () => {
    const b = el.querySelector("#alter-copy");
    const previewing = !!document.getElementById("alter-cards");
    const text = !session ? "" : previewing && session.draft ? session.draft : withoutJsonFence(session.review || "");
    if (!text) return;
    navigator.clipboard.writeText(text);
    window.ALTER.copiedFlash(b);
  });
  onAction(el.querySelector("#alter-wrong"), "click", () => {
    const parts = pageParts();
    window.ALTER.feedbackBox(el, el.querySelector("#alter-panel-foot"), "pr", () => (parts ? `${parts.owner}/${parts.repo}#${parts.num}` : location.href));
  });
  onAction(el.querySelector("#alter-min"), "click", () => {
    const min = el.classList.toggle("alter-collapsed");
    float.collapse(min);
    el.querySelector("#alter-min").textContent = min ? "▢" : "–";
    el.querySelector("#alter-min").title = min ? "Expand" : "Minimize";
  });
  onAction(el.querySelector("#alter-stop"), "click", () => {
    stopAllRuns();
  });
  onAction(el.querySelector("#alter-close"), "click", () => {
    queue.clear();
    stopAllRuns();
    el.remove();
    session = null;
  });
  return el;
}

function clearBody() {
  document.querySelector("#alter-panel-body").innerHTML = "";
}
function setStatus(text, isError) {
  document.querySelector("#alter-panel-body").innerHTML = isError
    ? `<span class="alter-err">${escapeHtml(text)}</span>`
    : escapeHtml(text);
}

// The one irreversible step gets its confirm inside the panel, showing what
// posts, where, and as whom, instead of a browser dialog.
function panelConfirm(summary, yes = "Post") {
  return confirmIn(document.querySelector("#alter-foot-note"), summary, yes);
}

// A missing model is a settings problem, so the message carries the way there.
function needModel() {
  const body = document.querySelector("#alter-panel-body");
  body.innerHTML = `<span class="alter-err">No model picked for PR review yet.</span> <button id="alter-open-options" class="alter-link">Open extension settings</button>`;
  onAction(body.querySelector("#alter-open-options"), "click", () => send({ type: "open-options" }));
}
function appendBlock(cls) {
  const b = document.createElement("div");
  b.className = "alter-msg alter-" + cls;
  document.querySelector("#alter-panel-body").appendChild(b);
  return b;
}

function renderFooter() {
  const foot = document.querySelector("#alter-panel-foot");
  const prev = foot.querySelector("#alter-ask");
  const typed = prev ? prev.value : "";
  const hadFocus = !!prev && document.activeElement === prev;
  const isIssue = session && session.kind === "issue";
  const btns = isIssue
    ? session.fixPrepared
      ? '<button id="alter-push">Push &amp; open PR</button>'
      : ""
    : session && session.review
      ? `<button id="alter-post-review" class="alter-primary">Preview comments</button>${
          session.fixPrepared ? '<button id="alter-pr-push">Push to PR</button>' : isReady(session.review) ? "" : '<button id="alter-pr-fix">Fix this PR</button>'
        }<button id="alter-verify">Verify on bench</button><button id="alter-continue">Continue in Alter</button>`
      : "";
  foot.innerHTML = `
    <div id="alter-foot-btns">${btns}</div>
    <div id="alter-queue"></div>
    <div id="alter-foot-ask">
      <input id="alter-ask" placeholder="Ask a follow-up…" />
      <button id="alter-ask-send">Send</button>
    </div>
    <div id="alter-foot-note"></div>`;
  const busyRun = (id, fn) => {
    const b = foot.querySelector(id);
    if (b)
      onAction(b, "click", () => {
        b.disabled = true;
        queue.exclusive(fn).finally(() => b.isConnected && (b.disabled = false));
      });
  };
  busyRun("#alter-pr-fix", fixPr);
  busyRun("#alter-pr-push", pushPrFix);
  const contBtn = foot.querySelector("#alter-continue");
  if (contBtn) onAction(contBtn, "click", continueInAlter);
  busyRun("#alter-push", pushIssueFix);
  const verifyBtn = foot.querySelector("#alter-verify");
  if (verifyBtn) {
    onAction(verifyBtn, "click", async (e) => {
      const btn = e.target;
      btn.disabled = true;
      const info = await send({ type: "repro-info" });
      if (!(info && info.ok && info.data && info.data.configured)) {
        appendBlock("user").textContent = "Verify on bench";
        appendBlock("assistant").innerHTML = info && info.ok
          ? "No repro bench is set yet. In Alter, open <b>Settings, Support agent, Repro benches</b> and choose your bench folder for develop (and v16 or v15 if you have them). Then click Verify on bench again."
          : `<span class="alter-err">${escapeHtml((info && info.error) || "Couldn't reach Alter. Is the app running?")}</span>`;
        if (btn.isConnected) btn.disabled = false;
        return;
      }
      verifyOnBench().finally(() => {
        if (btn.isConnected) btn.disabled = false;
      });
    });
  }
  const postBtn = foot.querySelector("#alter-post-review");
  if (postBtn)
    onAction(postBtn, "click", (e) => {
      const ready = session.draft ?? extractDraft(session.review);
      if (ready || session.draft != null) return renderPostPreview(ready, extractEvent(session.review));
      e.target.disabled = true;
      draftComment().finally(() => {
        if (e.target.isConnected) e.target.disabled = false;
      });
    });
  queue.render();
  const input = foot.querySelector("#alter-ask");
  input.value = typed;
  if (hadFocus) input.focus();
  const go = () => {
    const q = input.value.trim();
    if (!q) return;
    input.value = "";
    queue.ask(q);
  };
  onAction(foot.querySelector("#alter-ask-send"), "click", go);
  onAction(input, "keydown", (e) => {
    if (e.key === "Enter") go();
  });
}

// Show the exact text that will be posted, editable, with the post actions — so
// clicking Post/Request always shows what goes to the PR first.
// The 📍/💬 markup stays internal: the preview is one card per inline comment,
// headed by its path:line, plus one card for the review body. Posting serialises
// the cards back into the markup the poster already understands.
function serializeDraft(d) {
  const parts = d.comments.map((c) => `📍 ${c.path}:${c.line}\n${(c.body || "").trim()}`);
  if ((d.body || "").trim()) parts.push(`💬\n${d.body.trim()}`);
  return parts.join("\n\n");
}

function fit(ta) {
  ta.style.height = "auto";
  ta.style.height = ta.scrollHeight + "px";
}

function threadsOf(review) {
  const j = reviewJson(review);
  return {
    replies: (j && Array.isArray(j.replies) ? j.replies : []).filter((x) => x && typeof x.in_reply_to === "number" && (x.body || "").trim()).map((x) => ({ in_reply_to: x.in_reply_to, body: x.body })),
    resolve: window.ALTER.resolveIds(j),
  };
}

function renderPostPreview(text, suggested) {
  const foot = document.querySelector("#alter-panel-foot");
  const ev = suggested || (session && extractEvent(session.review)) || "comment";
  const d = parseDraft(text);
  if (botLogin && session && !session.replies) {
    Object.assign(session, threadsOf(session.review));
  }
  d.replies = (session && session.replies) || [];
  d.resolve = (session && session.resolve) || [];
  const sent = (session.sent ||= new Map());
  foot.innerHTML = `
    <div id="alter-cards"></div>
    <div id="alter-foot-btns">
      <button data-ev="approve" class="${ev === "approve" ? "alter-primary" : ""}">Approve</button>
      <button data-ev="request_changes" class="${ev === "request_changes" ? "alter-primary" : ""}">Request changes</button>
      <button data-ev="comment" class="${ev === "comment" ? "alter-primary" : ""}">Comment</button>
    </div>
    <div id="alter-foot-btns2">
      ${botLogin ? `<button id="alter-post-bot">Post as ${escapeHtml(botLogin)}</button>` : ""}
      <button id="alter-back" class="alter-ghost">Back</button>
    </div>
    <div id="alter-foot-note"></div>`;
  const cards = foot.querySelector("#alter-cards");
  const noteEl = foot.querySelector("#alter-foot-note");
  const btn = (ev) => foot.querySelector(`#alter-foot-btns button[data-ev="${ev}"]`);
  const current = () => serializeDraft(d);
  // Only the events that match the draft are offered: approving while it carries
  // asks contradicts itself, and requesting changes with nothing to ask is empty.
  // Comment stays in both, because "No changes requested" is posted as a comment.
  const syncEvents = () => {
    if (!cards.isConnected || !session) return;
    const body = (d.body || "").trim();
    const empty = !body && !d.comments.length;
    const asks = !empty && (d.comments.length > 0 || !/^no changes requested\.?/i.test(body));
    btn("approve").hidden = asks;
    btn("request_changes").hidden = !asks;
    const sentBy = empty ? "" : sent.get(current());
    for (const [key, label] of Object.entries({ approve: "Approve", request_changes: "Request changes", comment: "Comment" })) {
      btn(key).disabled = !!sentBy || (key === "comment" && empty);
      btn(key).textContent = sentBy === key ? "Posted" : label;
    }
    const unsent = unsentThreads(d, sent);
    const threads = unsent.replies.length + unsent.resolve.length;
    const bot = foot.querySelector("#alter-post-bot");
    if (bot) {
      bot.disabled = !threads && (!!sentBy || (empty && sent.size > 0));
      const byBot = sentBy === "bot" || [...d.replies, ...d.resolve].some((x) => sent.has(threadKey(x)));
      bot.textContent = bot.disabled && byBot ? `Sent to ${botLogin}` : `Post as ${botLogin}`;
    }
    btn("approve").classList.toggle("alter-primary", !asks && !empty && !sentBy);
    btn("request_changes").classList.toggle("alter-primary", asks && !sentBy);
    btn("comment").classList.remove("alter-primary");
    session.draft = current();
    const dest = `${session.parts.owner}/${session.parts.repo}#${session.parts.num}`;
    const n = d.comments.length;
    noteEl.textContent = sentBy
      ? `${sentBy === "bot" ? `Sent to ${botLogin}` : `Posted to ${dest}`}. ${threads ? `Post as ${botLogin} sends only the thread replies and resolves.` : "Edit the text to post again."}`
      : empty && threads
      ? `Nothing to post as you. Post as ${botLogin} sends the thread replies and resolves shown above to ${dest}.`
      : empty
      ? "Nothing to post yet. Write the review body below, or ask for a draft comment."
      : `Goes to ${dest} as a public review${n ? ` with ${n} inline comment${n > 1 ? "s" : ""}` : ""}. The text above is exactly what posts.`;
  };
  const threadOf = (id) => (session.threads || []).find((x) => x.id === id || x.comment === id);
  const threadHead = (verb, id) => {
    const t = threadOf(id);
    const comment = t ? t.comment : typeof id === "number" ? id : null;
    const at = t && t.path ? `${t.path.split("/").pop()}${t.line ? ":" + t.line : ""}` : `thread ${String(id).slice(-8)}`;
    const text = escapeHtml(`${verb}: ${at}`);
    const { owner, repo, num } = session.parts;
    return comment
      ? `<a class="alter-card-anchor" href="/${owner}/${repo}/pull/${num}#discussion_r${Number(comment)}" target="_blank" title="${escapeHtml((t && t.path) || "")}">${text}</a>`
      : `<span class="alter-card-anchor">${text}</span>`;
  };
  const threadQuote = (id) => {
    const text = escapeHtml((threadOf(id) || {}).text || "");
    return text || !session.threads ? `<div class="alter-card-quote" title="${text}">${text || "&nbsp;"}</div>` : "";
  };
  session.showThreads = () => {
    cards.querySelectorAll("[data-thread]").forEach((el) => {
      const id = el.dataset.verb === "Reply" ? Number(el.dataset.thread) : el.dataset.thread;
      el.querySelector(".alter-card-anchor").outerHTML = threadHead(el.dataset.verb, id);
      const quote = el.querySelector(".alter-card-quote");
      if (quote) quote.title = quote.textContent = (threadOf(id) || {}).text || "\u00a0";
    });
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
    d.replies.forEach((r, i) => {
      const card = document.createElement("div");
      card.className = "alter-card";
      Object.assign(card.dataset, { verb: "Reply", thread: r.in_reply_to });
      card.innerHTML = `<div class="alter-card-head">${threadHead("Reply", r.in_reply_to)}<span class="alter-card-hint">only with Post as ${escapeHtml(botLogin)}</span><button class="alter-card-x" title="Drop this reply">×</button></div>${threadQuote(r.in_reply_to)}<textarea class="alter-post-text" rows="1"></textarea>`;
      const ta = card.querySelector("textarea");
      ta.value = r.body || "";
      ta.addEventListener("input", () => {
        r.body = ta.value;
        fit(ta);
        syncEvents();
      });
      onAction(card.querySelector(".alter-card-x"), "click", () => {
        d.replies.splice(i, 1);
        draw();
      });
      cards.appendChild(card);
    });
    d.resolve.forEach((id, i) => {
      const card = document.createElement("div");
      card.className = "alter-card";
      Object.assign(card.dataset, { verb: "Resolve", thread: id });
      card.innerHTML = `<div class="alter-card-head">${threadHead("Resolve", id)}<span class="alter-card-hint">only with Post as ${escapeHtml(botLogin)}</span><button class="alter-card-x" title="Keep this thread open">×</button></div>${threadQuote(id)}`;
      onAction(card.querySelector(".alter-card-x"), "click", () => {
        d.resolve.splice(i, 1);
        draw();
      });
      cards.appendChild(card);
    });
    cards.querySelectorAll("textarea").forEach(fit);
    syncEvents();
  };
  session.syncPreview = syncEvents;
  loadThreads();
  const s = session;
  const onSent = (by) => (keys) => {
    keys.forEach((k) => sent.set(k, by));
    syncEvents();
    if (s.review) keepReview(s);
  };
  draw();
  onAction(foot.querySelector("#alter-back"), "click", renderFooter);
  foot.querySelectorAll("#alter-foot-btns button[data-ev]").forEach((b) =>
    onAction(b, "click", () => postToGh(b.dataset.ev, current(), b, onSent(b.dataset.ev)))
  );
  const bot = foot.querySelector("#alter-post-bot");
  if (bot) onAction(bot, "click", () => postAsBot(current(), bot, d, onSent("bot")));
}

// Same text, posted by the bot: the bridge dispatches the repo's post-review
// workflow, which posts a COMMENT review under the bot account. Never as you.
const threadKey = (x) => (typeof x === "string" ? x : JSON.stringify([x.in_reply_to, x.body]));
const unsentThreads = (d, sent) => ({
  replies: d.replies.filter((x) => (x.body || "").trim() && !sent.has(threadKey(x))),
  resolve: d.resolve.filter((x) => !sent.has(x)),
});

async function postAsBot(text, btn, shown, onSent) {
  if (!session || !botLogin) return;
  const note = document.querySelector("#alter-foot-note");
  const { sent } = session;
  const { body, comments } = parseDraft(sent.has(text) ? "" : text);
  const { replies, resolve } = unsentThreads(shown, sent);
  const keys = [text, ...replies, ...resolve].map(threadKey);
  const asks = comments.length > 0 || (!!body && !/^no changes requested\.?/i.test(body));
  if (!body && !comments.length && !replies.length && !resolve.length) {
    if (note) note.innerHTML = `<span class="alter-err">Nothing to post — the comment is empty.</span>`;
    return;
  }
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Dispatching…";
  const r = await send({
    type: "gh-bot",
    repo: `${session.parts.owner}/${session.parts.repo}`,
    num: session.parts.num,
    review: { event: asks ? window.ALTER.botEvent(reviewJson(session.review || "")) : "COMMENT", body, comments: comments.map((c) => ({ path: c.path, line: c.line, side: "RIGHT", body: c.body })), replies, resolve },
    head: session.head,
  });
  btn.disabled = false;
  btn.textContent = label;
  if (r && r.ok) onSent(keys.filter((k) => k && !sent.has(k)));
  showPostResult(r, `✓ Dispatched. The bot posts within a minute.${r && r.note ? " " + escapeHtml(r.note) : ""}`);
}

// GitHub is an SPA: the URL changes without reloading. If the PR under an open
// panel changes, drop the stale panel so it can't show the wrong PR's review,
// then let reconnectIfActive pick up any run for the new one.
let lastPrKey = pageParts() ? prKey(pageParts()) : null;
setInterval(() => {
  const parts = pageParts();
  const key = parts ? prKey(parts) : null;
  if (key !== lastPrKey) {
    const left = lastPrKey;
    lastPrKey = key;
    const panel = document.getElementById("alter-panel");
    if (panel) {
      queue.clear();
      detachAllRuns();
      panel.remove();
      session = null;
    }
    // Coming back to the PR we just left should re-attach to its run.
    if (left) reconnected.delete(left);
    const actions = document.getElementById("alter-actions");
    if (actions) actions.remove();
  }
  ensureButton();
  reconnectIfActive();
}, 1500);
ensureButton();
reconnectIfActive();
})();
