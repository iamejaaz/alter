// Frappe Helpdesk support agent. On a ticket page (support.frappe.io/helpdesk/
// tickets/<id>) it adds Summarize / Diagnose / Draft reply, each driving the
// read-only Claude Code agent (fr to read the ticket, grep frappe code at the
// customer's version, gh for known issues) with its steps streamed live.
// Wrapped in an IIFE so its top-level declarations don't collide with the other
// content scripts sharing this page's isolated world.
(() => {
const { onAction } = window.ALTER;
// The helpdesk this panel is on — the script only runs on helpdesk pages.
document.getElementById("sup-actions")?.remove();
const SITE = location.host;

// Prompts live in the support skill (prompts.json); the bridge renders them.

// Triage runs on Sonnet by default — plenty for reading a ticket + checking
// code, and a fraction of Opus's usage against your 5-hour session limit.
const SUPPORT_MODEL = "sonnet";

// Shared helpers + reply voice live in shared.js (window.ALTER) — loaded first.
const { escapeHtml, humanizeErr, mini, REPLY_VOICE, REPLY_INTENT, nearBottom, stickBottom, pinToBottom, send, askQueue, floating, foldSteps, ago, confirmIn } = window.ALTER;

function ticketId() {
  const m = location.pathname.match(/\/helpdesk\/tickets\/(\d+)/);
  return m ? m[1] : null;
}

let supSession = null;

let supRunning = false;
let askImages = [];
const queue = askQueue({
  list: () => document.getElementById("sup-queue"),
  rowClass: "sup-step sup-step-say sup-queued",
  alive: () => !!supSession,
  run: (q, images) => followUp(q, images),
  interrupt: () => {
    if (supSession && supRunning && supSession.sessionId) supSession.carryOn = true;
    if (activeRun) activeRun.stop();
  },
});
const { exclusive } = queue;

// Ignore re-clicks while a run is in flight: a second runVerb() would clear the
// panel body, detach the live block, and leave the first run un-stoppable.
async function loadContext(id) {
  const r = await send({ type: "ticket-context", ticket: id });
  const data = r && r.ok && r.data && r.data.markdown ? r.data : null;
  renderContextCard(id, data, r && !r.ok ? r.error : null);
  return data;
}

function renderContextCard(id, data, err) {
  const body = document.querySelector("#sup-body");
  if (!body) return;
  const card = document.createElement("div");
  card.className = "sup-msg sup-ctx";
  if (!data) {
    card.innerHTML = `<div class="sup-step">Context: ${escapeHtml(err ? humanizeErr(err) : "unavailable — the agent will read the ticket itself")}</div>`;
    body.appendChild(card);
    return;
  }
  const t = data.ticket || {};
  const apps = (data.apps || []).map((a) => `${a.app} ${a.version || a.branch}${a.commit ? " @" + a.commit : ""}`);
  card.innerHTML =
    `<div class="sup-ctx-row"><b>Site</b> ${escapeHtml(t.custom_site_name || "not set")}${t.custom_plan ? " · " + escapeHtml(t.custom_plan) : ""} · queue ${escapeHtml(t.custom_app || "?")} · ${escapeHtml(t.ticket_type || "?")}</div>` +
    `<div class="sup-ctx-row"><b>Apps</b> ${apps.length ? escapeHtml(apps.join(", ")) : "none"} <span class="sup-ctx-src">(${escapeHtml(data.apps_source || "")})</span></div>` +
    (data.hypotheses ? `<div class="sup-ctx-row"><b>Bot output</b> ${data.hypotheses} item${data.hypotheses > 1 ? "s" : ""}, treated as unverified</div>` : "") +
    (data.gaps && data.gaps.length ? `<div class="sup-ctx-row sup-ctx-gap"><b>Gaps</b> ${escapeHtml(data.gaps.join("; "))}</div>` : "");
  body.appendChild(card);
}

// Similar tickets are hints for the agent, not findings. They stay out of the
// context card and appear once the investigation has finished, under the answer.
function renderSimilar(data) {
  const body = document.querySelector("#sup-body");
  const sim = (data && data.similar) || [];
  if (!body || !sim.length) return;
  const links = sim
    .map((s) => `<a href="/helpdesk/tickets/${encodeURIComponent(s.name)}" target="_blank" title="${escapeHtml(s.subject || "")}">#${escapeHtml(String(s.name))}</a>`)
    .join(" ");
  const el = document.createElement("div");
  el.className = "sup-msg sup-ctx";
  el.innerHTML = `<div class="sup-ctx-row"><b>Similar resolved tickets</b> ${links}</div>`;
  body.appendChild(el);
}

async function runVerb(verb, fresh) {
  if (supRunning) return;
  supRunning = true;
  const btns = document.querySelectorAll("#sup-actions .sup-btn");
  btns.forEach((b) => (b.disabled = true));
  try {
    await exclusive(() => runVerbInner(verb, fresh));
  } finally {
    supRunning = false;
    btns.forEach((b) => b.isConnected && (b.disabled = false));
  }
}

function record(q, a) {
  supSession.transcript.push({ q, a });
  if (!a) return;
  supSession.last = a;
  saveAnswers();
}

const ANSWER_STORE = "sup_answers";
const ANSWER_DAYS = 3;
const ANSWER_LIMIT = 20;
const answerKey = (id, verb) => `${SITE}/${id}/${verb}`;
async function keepAnswers(key, rec) {
  try {
    const all = (await chrome.storage.local.get(ANSWER_STORE))[ANSWER_STORE] || {};
    if (rec) all[key] = rec;
    const keep = Object.entries(all)
      .filter(([, x]) => Date.now() - Date.parse(x.at) < ANSWER_DAYS * 86400000)
      .sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
      .slice(0, ANSWER_LIMIT);
    await chrome.storage.local.set({ [ANSWER_STORE]: Object.fromEntries(keep) });
    return (keep.find(([k]) => k === key) || [])[1] || null;
  } catch (_) {
    return null;
  }
}
function saveAnswers() {
  const { id, verb, connectionId, transcript, fixPrepared, prUrl } = supSession;
  return keepAnswers(answerKey(id, verb), { at: new Date().toISOString(), connectionId, transcript: transcript.filter((x) => x.a), fixPrepared, prUrl });
}
async function clearSavedFix(id) {
  try {
    const all = (await chrome.storage.local.get(ANSWER_STORE))[ANSWER_STORE] || {};
    Object.keys(all).filter((k) => k.startsWith(answerKey(id, ""))).forEach((k) => (all[k].fixPrepared = false));
    await chrome.storage.local.set({ [ANSWER_STORE]: all });
  } catch (_) {}
}

const PR_LINK = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
function setNextStep(label, a) {
  if (label === "Prepare fix") supSession.fixPrepared = !!a;
  const link = label === "Push & open PR" && (a || "").match(PR_LINK);
  if (link) Object.assign(supSession, { prUrl: link[0], fixPrepared: false });
}

function showSaved(id, verb, saved, fixModel) {
  const { transcript, fixPrepared, prUrl } = saved;
  supSession = { id, verb, connectionId: saved.connectionId, model: SUPPORT_MODEL, fixModel, transcript, fixPrepared, prUrl, last: transcript[transcript.length - 1].a };
  const note = document.createElement("div");
  note.className = "sup-step sup-step-say";
  note.innerHTML = `Answered ${escapeHtml(ago(saved.at))}. <button type="button" class="sup-link">Run again</button>`;
  onAction(note.querySelector("button"), "click", () => runVerb(verb, true));
  document.querySelector("#sup-body").appendChild(note);
  drawTranscript();
  offerBenchCheck();
  renderFooter();
}

async function runVerbInner(verb, fresh) {
  const id = ticketId();
  if (!id) return;
  const { models, claudeModel } = await chrome.storage.local.get(["models", "claudeModel"]);
  const connectionId = models && models.support;
  const saved = fresh ? null : await keepAnswers(answerKey(id, verb));
  openPanel(verb);
  if (saved) return showSaved(id, verb, saved, claudeModel ?? SUPPORT_MODEL);
  if (!connectionId)
    return setBody('<span class="sup-err">Pick a model for support in the Alter extension settings (Claude Code or Codex, it needs tools).</span>');

  // Triage (summarize/diagnose/draft/follow-ups) runs on the FAST model — it's a
  // read task and a heavy model there is pure latency (7-8 min vs ~1-2). The
  // user's chosen model (claudeModel, e.g. opus) is used where reasoning changes
  // the output: the deep confirm-on-bench pass and writing the fix in Create-PR.
  const s = supSession = {
    id,
    verb,
    connectionId,
    model: SUPPORT_MODEL,
    fixModel: claudeModel != null ? claudeModel : SUPPORT_MODEL,
    transcript: [],
  };
  // One deterministic bundle (~2s) shown as a card and handed to the agent, so it
  // spends no tool calls re-reading the thread. Falls back to the agent doing it.
  renderFooter();
  const context = await loadContext(id);
  if (supSession !== s) return;
  const block = appendBlock("assistant");
  const raw = await streamAgent(block, {
    connectionId,
    includeMemory: true,
    model: supSession.model,
    support: { ticket: id, verb, site: SITE, voice: verb === "draft" ? REPLY_VOICE : "" },
    label: VERB_LABELS[verb] || verb,
  });
  if (supSession !== s) return;
  // Seed the transcript with this result so follow-ups carry the diagnosis as
  // context — otherwise each follow-up is a fresh run that can't see what it said.
  if (raw) record(VERB_LABELS[verb] || verb, raw);
  if (verb === "diagnose") {
    // The fast read is a first take; the bench pass always verifies it in code
    // before the verdict is trusted.
    renderFooter();
    if (raw) {
      toast("Verifying in code on the bench…");
      await runDeepDiagnose();
    }
  } else {
    renderFooter();
  }
  if (raw && supSession === s) renderSimilar(context);
}

// The opt-in heavy pass: full version triage + reproduction + gh, continuing from
// the fast diagnosis. This is where the slow work happens — only when asked.
async function runDeepDiagnose() {
  if (!supSession) return;
  const s = supSession;
  appendBlock("user").textContent = "Confirm on bench";
  const t = supSession.transcript.map((x) => `\n\nUser: ${x.q}\nYou: ${x.a}`).join("");
  const block = appendBlock("assistant");
  const a = await streamAgent(block, {
    connectionId: supSession.connectionId,
    includeMemory: true,
    model: supSession.fixModel,
    support: { ticket: supSession.id, verb: "deepen", site: SITE, transcript: t, resume: supSession.sessionId },
    label: "Confirm on bench",
  });
  if (supSession !== s) return;
  record("Confirm on bench", a);
  if (!a) offerBenchCheck();
}

function offerBenchCheck() {
  const answered = (label) => supSession.transcript.some((x) => x.q === label && x.a);
  if (!answered(VERB_LABELS.diagnose) || answered("Confirm on bench")) return;
  const row = document.createElement("div");
  row.className = "sup-msg sup-offer";
  row.innerHTML = '<span>Not checked on the bench yet.</span><button type="button" class="sup-write-run">Confirm on bench</button>';
  onAction(row.querySelector("button"), "click", () => {
    row.remove();
    exclusive(runDeepDiagnose);
  });
  document.querySelector("#sup-body").appendChild(row);
}

function drawTranscript() {
  supSession.transcript.forEach((x, i) => {
    if (i || x.q !== VERB_LABELS[supSession.verb]) appendBlock("user").textContent = x.q;
    appendBlock("assistant").innerHTML = mini(x.a.replace(/```alter-write[\s\S]*?```/g, "A change was proposed here. Ask for it again to run it.").trim());
  });
}

const VERB_LABELS = {
  summarize: "Summarize HD Ticket",
  diagnose: "Diagnose HD Ticket",
  draft: "Draft a reply for HD Ticket",
};

async function runPr() {
  if (!supSession) return;
  const s = supSession;
  s.fixPrepared = false;
  clearSavedFix(s.id);
  renderFooter();
  appendBlock("user").textContent = "Prepare fix";
  const t = supSession.transcript.map((x) => `\n\nUser: ${x.q}\nYou: ${x.a}`).join("");
  const block = appendBlock("assistant");
  const a = await streamAgent(block, {
    connectionId: supSession.connectionId,
    includeMemory: true,
    model: supSession.fixModel,
    mode: "pr",
    support: { ticket: supSession.id, verb: "pr", site: SITE, transcript: t },
    label: "Prepare fix",
  });
  if (supSession !== s) return;
  setNextStep("Prepare fix", a);
  record("Prepare fix", a);
  renderFooter();
}

async function runPrPush() {
  if (!supSession) return;
  const s = supSession;
  if (!(await confirmIn(document.querySelector("#sup-foot-note"), "Push the prepared fix and open a pull request. This is public.", "Push"))) return;
  appendBlock("user").textContent = "Push & open PR";
  const t = supSession.transcript.map((x) => `\n\nUser: ${x.q}\nYou: ${x.a}`).join("");
  const block = appendBlock("assistant");
  const a = await streamAgent(block, {
    connectionId: supSession.connectionId,
    includeMemory: true,
    model: supSession.fixModel,
    mode: "pr-push",
    support: { ticket: supSession.id, verb: "pr_push", site: SITE, transcript: t },
    label: "Push & open PR",
  });
  if (supSession !== s) return;
  setNextStep("Push & open PR", a);
  record("Push & open PR", a);
  renderFooter();
}

async function runPrReply() {
  if (!supSession || !supSession.prUrl) return;
  const s = supSession;
  appendBlock("user").textContent = "Draft reply about the PR";
  const block = appendBlock("assistant");
  const a = await streamAgent(block, {
    connectionId: supSession.connectionId,
    includeMemory: true,
    model: supSession.model,
    support: { ticket: supSession.id, verb: "pr_reply", site: SITE, question: supSession.prUrl, voice: REPLY_VOICE },
    label: "Draft reply",
    question: "Draft reply about the PR",
  });
  if (supSession !== s) return;
  record("Draft reply about the PR", a);
}

function toast(text, isErr) {
  const body = document.querySelector("#sup-body");
  if (!body) return;
  const b = document.createElement("div");
  b.className = isErr ? "sup-banner" : "sup-step sup-step-say";
  b.textContent = text;
  body.appendChild(b);
  body.scrollTop = body.scrollHeight;
}

// The handoff prompt is rendered by the bridge from the skill's prompts.json,
// carrying the panel's transcript so the target continues instead of re-triaging.
async function handoffTask(id) {
  const t = (supSession && supSession.transcript.length)
    ? supSession.transcript.map((x) => `\n\n### ${x.q}\n${x.a}`).join("")
    : "";
  const r = await send({ type: "support-prompt", ticket: id, verb: "handoff", site: SITE, transcript: t });
  if (!r || !r.ok || !r.prompt) throw new Error((r && r.error) || "Couldn't build the handoff prompt.");
  return r.prompt;
}

// Full, interactive `fr assistant` in a Terminal — all sites, read+write, but it
// PROMPTS before writes, so you stay in the loop.
async function openInAssistant() {
  const id = ticketId();
  if (!id) return;
  toast("Opening fr assistant in Terminal…");
  let task;
  try {
    task = await handoffTask(id);
  } catch (e) {
    return toast(humanizeErr(e.message), true);
  }
  const r = await send({ type: "assistant", task: task + " You have full git + gh access — confirm before any write." });
  if (!r || !r.ok) toast((r && r.error) || "Couldn't launch fr assistant.", true);
}

// Full agentic Alter chat (autonomous — Alter runs bypassPermissions). Alter
// creates the chat and starts the run itself.
async function openInAlter() {
  const id = ticketId();
  if (!id) return;
  const { models, claudeModel } = await chrome.storage.local.get(["models", "claudeModel"]);
  toast("Opening a chat in Alter and running it there…");
  let prompt;
  try {
    prompt = await handoffTask(id);
  } catch (e) {
    return toast(humanizeErr(e.message), true);
  }
  const r = await send({
    type: "open-chat",
    prompt,
    title: `HD Ticket ${id}`,
    connectionId: models && models.support,
    model: claudeModel,
  });
  if (!r || !r.ok) toast((r && r.error) || "Couldn't open Alter — is the app running?", true);
}

async function followUp(q, images) {
  if (!supSession || !q.trim()) return;
  const s = supSession;
  const u = appendBlock("user");
  u.textContent = q;
  (images || []).forEach((src) => {
    const img = document.createElement("img");
    img.className = "sup-user-img";
    img.src = src;
    u.appendChild(img);
  });
  const t = supSession.transcript.map((x) => `\n\nUser: ${x.q}\nYou: ${x.a}`).join("");
  const block = appendBlock("assistant");
  const wantsReply = REPLY_INTENT.test(q);
  const carry = supSession.carryOn;
  supSession.carryOn = false;
  const question = carry
    ? `${q}\n\n(You were stopped part-way through your work on this ticket because I sent this message. Answer it first in a sentence or two, then carry on from where you stopped and finish.)`
    : q;
  const a = await streamAgent(block, {
    connectionId: supSession.connectionId,
    agent: true,
    includeMemory: true,
    model: supSession.model,
    label: wantsReply ? "Draft reply" : "Follow-up",
    question: q,
    support: { ticket: supSession.id, verb: "followup", site: SITE, transcript: t, question, resume: supSession.sessionId, images: images || [], voice: wantsReply ? "Output ONLY the message text for the customer. " + REPLY_VOICE : "" },
  });
  if (supSession !== s) return;
  record(q, a);
}

let activeRun = null; // { runId, stop, detach } while an agent run is in flight

// A run's runId is persisted per ticket so a page-tab reload can RECONNECT to
// the still-running bridge job (it lives server-side) instead of orphaning it.
const RUN_STORE = "sup_active_runs";
async function saveActiveRun(rec) {
  try {
    const s = await chrome.storage.local.get(RUN_STORE);
    const runs = s[RUN_STORE] || {};
    runs[rec.id] = rec;
    await chrome.storage.local.set({ [RUN_STORE]: runs });
  } catch (_) {}
}
async function clearActiveRun(id) {
  try {
    const s = await chrome.storage.local.get(RUN_STORE);
    const runs = s[RUN_STORE] || {};
    if (runs[id]) {
      delete runs[id];
      await chrome.storage.local.set({ [RUN_STORE]: runs });
    }
  } catch (_) {}
}
async function getActiveRun(id) {
  try {
    const s = await chrome.storage.local.get(RUN_STORE);
    return (s[RUN_STORE] || {})[id] || null;
  } catch (_) {
    return null;
  }
}

// Drive a bridge run's live feed by polling (~1.2s) — MV3 service workers buffer
// a streamed fetch, so polling is how we get Claude-Code-style activity without a
// timeout. Works for a fresh run (opts.start fires agent-start first) and for
// reconnecting to an already-running one after reload (no start).
function pollRun(el, runId, opts) {
  opts = opts || {};
  const ticket = supSession.id;
  return new Promise((resolve) => {
    const t0 = Date.now();
    el.innerHTML =
      '<div class="sup-steps"></div><div class="sup-working"><span class="sup-spin"></span><span class="sup-elapsed">Working… 0s</span></div>';
    const supBody = document.getElementById("sup-body");
    if (supBody) supBody.scrollTop = supBody.scrollHeight;
    const stepsEl = el.querySelector(".sup-steps");
    const workEl = el.querySelector(".sup-working");
    const elapsedEl = el.querySelector(".sup-elapsed");
    let done = false;
    let poll = null;
    let shown = 0;
    let lastStepAt = t0;

    const cleanup = () => {
      clearInterval(tick);
      clearInterval(poll);
      activeRun = null;
      showStop(false);
      if (ticket) clearActiveRun(ticket);
    };
    const tick = setInterval(() => {
      if (done) return;
      const quiet = shown && Date.now() - lastStepAt > 5000;
      elapsedEl.textContent = `${quiet ? "Thinking" : "Working"}… ${Math.round((Date.now() - t0) / 1000)}s`;
    }, 1000);

    const renderSteps = (steps) => {
      if (steps.length <= shown) return;
      lastStepAt = Date.now();
      // Only follow the stream to the bottom if the user is already there — if
      // they scrolled up to read, don't yank them back down on each new step.
      pinToBottom(document.getElementById("sup-body"), () => {
        for (let i = shown; i < steps.length; i++) {
          const d = document.createElement("div");
          d.className = "sup-step" + (steps[i].indexOf("▸ ") === 0 ? " sup-step-tool" : " sup-step-say");
          d.textContent = steps[i];
          stepsEl.appendChild(d);
        }
        shown = steps.length;
      });
    };

    activeRun = {
      runId,
      stop: () => {
        if (done) return;
        done = true;
        cleanup();
        send({ type: "cancel", runId });
        workEl.textContent = "Stopped.";
        resolve("");
      },
      detach: () => {
        if (done) return;
        done = true;
        clearInterval(tick);
        clearInterval(poll);
        activeRun = null;
        showStop(false);
        resolve("");
      },
    };
    showStop(true);

    const fail = (msg) => {
      if (done) return;
      done = true;
      cleanup();
      workEl.remove();
      const b = document.createElement("div");
      b.className = "sup-banner";
      b.textContent = humanizeErr(msg);
      el.appendChild(b);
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
      if (p.sessionId && supSession) supSession.sessionId = p.sessionId;
      renderSteps(p.steps || []);
      if (p.done) {
        if (p.error) return fail(p.error === "run not found" ? "Alter restarted and lost this run. Click the action again." : p.error);
        if (!(p.text || "").trim()) return fail("The model returned an empty reply. Try again.");
        done = true;
        cleanup();
        workEl.remove();
        foldSteps(stepsEl);
        const body = document.getElementById("sup-body");
        const wasAtBottom = nearBottom(body);
        const ans = document.createElement("div");
        ans.className = "sup-answer";
        renderAnswer(ans, p.text || "");
        el.appendChild(ans);
        // Only reposition if the user was following along at the bottom — if they
        // scrolled up to read, leave them where they are.
        if (wasAtBottom && body) {
          // Long answer (a full diagnosis): jump to its start so it reads top-down.
          // Short answer (a follow-up/reply): keep it in view at the bottom.
          if (ans.getBoundingClientRect().height > body.clientHeight) ans.scrollIntoView({ block: "start", behavior: "smooth" });
          else stickBottom(body);
        }
        resolve(p.text || "");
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
  saveActiveRun({
    id: supSession.id,
    verb: supSession.verb,
    transcript: supSession.transcript.filter((x) => x.a),
    runId,
    connectionId: params.connectionId,
    model: params.model,
    mode: params.mode || null,
    label: params.label || "Run",
    question: params.question,
    fixPrepared: supSession.fixPrepared,
    prUrl: supSession.prUrl,
  });
  return pollRun(el, runId, {
    start: (rid) =>
      params.support
        ? send({ type: "support-start", ...params.support, connectionId: params.connectionId, includeMemory: params.includeMemory, model: params.model, runId: rid })
        : send({
            type: "agent-start",
            runLabel: `${params.label || "Run"} · ticket ${location.pathname.split("/").filter(Boolean).pop() || ""}`,
            kind: "support",
            connectionId: params.connectionId,
            includeMemory: params.includeMemory,
            system: params.system,
            prompt: params.prompt,
            model: params.model,
            mode: params.mode,
            runId: rid,
          }),
  });
}

// After a page-tab reload the panel is gone but the run keeps going on the
// bridge — re-attach to it and resume the live feed (or show its result).
const reconnected = new Set();
async function reconnectIfActive() {
  const id = ticketId();
  if (!id || reconnected.has(id) || document.getElementById("sup-panel")) return;
  reconnected.add(id);
  const rec = await getActiveRun(id);
  if (!rec) return;
  const r = await send({ type: "agent-poll", runId: rec.runId });
  if (!r || !r.ok || !r.data || (r.data.done && r.data.error === "run not found")) {
    clearActiveRun(id);
    return;
  }
  const verb = rec.verb || (/diagn/i.test(rec.label) ? "diagnose" : /draft/i.test(rec.label) ? "draft" : "summarize");
  const { claudeModel } = await chrome.storage.local.get("claudeModel");
  if (supRunning || document.getElementById("sup-panel")) return;
  supRunning = true;
  openPanel(verb);
  const transcript = rec.transcript || [];
  supSession = { id, verb, connectionId: rec.connectionId, model: SUPPORT_MODEL, fixModel: claudeModel ?? SUPPORT_MODEL, transcript, fixPrepared: rec.fixPrepared, prUrl: rec.prUrl, last: transcript.length ? transcript[transcript.length - 1].a : "" };
  drawTranscript();
  const asked = rec.question || rec.label || "Run";
  if (asked !== VERB_LABELS[verb]) appendBlock("user").textContent = asked;
  const note = document.createElement("div");
  note.className = "sup-step sup-step-say";
  note.textContent = r.data.done ? "This run finished while you were away." : "Reconnected to a run in progress…";
  document.querySelector("#sup-body").appendChild(note);
  const block = appendBlock("assistant");
  const session = supSession;
  const btns = document.querySelectorAll("#sup-actions .sup-btn");
  btns.forEach((b) => (b.disabled = true));
  try {
    await exclusive(async () => {
      const a = await pollRun(block, rec.runId, {});
      if (supSession !== session) return;
      setNextStep(rec.label, a);
      if (a) record(asked, a);
      renderFooter();
      if (a && !r.data.done && rec.label === VERB_LABELS.diagnose) {
        toast("Verifying in code on the bench…");
        await runDeepDiagnose();
      } else offerBenchCheck();
    });
  } finally {
    supRunning = false;
    btns.forEach((b) => b.isConnected && (b.disabled = false));
  }
}

// Render the answer, pulling any ```alter-write blocks out into Approve & run
// cards so a proposed change executes on one human click.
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
  card.className = "sup-write";
  const desc = document.createElement("div");
  desc.className = "sup-write-desc";
  desc.textContent = writeSummary(w);
  const btn = document.createElement("button");
  btn.className = "sup-write-run";
  btn.textContent = "Approve & run";
  const note = document.createElement("div");
  note.className = "sup-write-note";
  onAction(btn, "click", async () => {
    btn.disabled = true;
    btn.textContent = "Running…";
    const r = await send({ type: "fr-write", write: w });
    if (r && r.ok) {
      btn.remove();
      note.className = "sup-write-note ok";
      note.textContent = "✓ Done" + (r.output ? " — " + r.output : "");
    } else {
      btn.disabled = false;
      btn.textContent = "Approve & run";
      note.className = "sup-write-note err";
      note.textContent = (r && r.error) || "Failed to run.";
    }
  });
  card.append(desc, btn, note);
  return card;
}

function showStop(on) {
  const b = document.getElementById("sup-stop");
  if (b) b.style.display = on ? "" : "none";
  const x = document.getElementById("sup-close");
  if (x) x.title = on ? "Stop and close" : "Close";
}

let pluginOff = false;
function checkPlugin() {
  send({ type: "repro-info" }).then((r) => { pluginOff = !!(r && r.ok && r.data && r.data.support === false); }).catch(() => {});
}
function ensureButtons() {
  if (!ticketId() || pluginOff) {
    const ex = document.getElementById("sup-actions");
    if (ex) ex.remove();
    return;
  }
  if (document.getElementById("sup-actions")) return;
  const wrap = document.createElement("div");
  wrap.id = "sup-actions";
  [
    ["Summarize", "summarize"],
    ["Diagnose", "diagnose"],
  ].forEach(([label, verb]) => {
    const b = document.createElement("button");
    b.className = "sup-btn";
    b.textContent = label;
    onAction(b, "click", () => runVerb(verb));
    wrap.appendChild(b);
  });
  document.body.appendChild(wrap);
}

function openPanel(verb) {
  let el = document.getElementById("sup-panel");
  if (!el) {
    el = document.createElement("div");
    el.id = "sup-panel";
    el.innerHTML = `
      <div id="sup-head">
        <span id="sup-title"></span>
        <div>
          <button id="sup-stop" title="Stop the agent" style="display:none">Stop</button>
          <button id="sup-copy" title="Copy the newest answer" aria-label="Copy">${window.ALTER.ICON_COPY}</button>
          <button id="sup-wrong" title="Something wrong in this answer? Tell Alter" aria-label="Report a mistake">${window.ALTER.ICON_WRONG}</button>
          <button id="sup-min" title="Minimize">–</button>
          <button id="sup-close" title="Close">×</button>
        </div>
      </div>
      <div id="sup-body"></div>
      <div id="sup-foot"></div>`;
    document.body.appendChild(el);
    const float = floating(el, el.querySelector("#sup-head"), "alter_sup_box");
    onAction(el.querySelector("#sup-min"), "click", () => {
      const min = el.classList.toggle("sup-collapsed");
      float.collapse(min);
      el.querySelector("#sup-min").textContent = min ? "▢" : "–";
      el.querySelector("#sup-min").title = min ? "Expand" : "Minimize";
    });
    onAction(el.querySelector("#sup-stop"), "click", () => {
      if (activeRun) activeRun.stop();
    });
    onAction(el.querySelector("#sup-close"), "click", () => {
      queue.clear();
      if (activeRun) activeRun.stop();
      el.remove();
      supSession = null;
    });
    onAction(el.querySelector("#sup-wrong"), "click", () => {
      window.ALTER.feedbackBox(el, el.querySelector("#sup-foot"), "support", () => `ticket ${ticketId()}`);
    });
    onAction(el.querySelector("#sup-copy"), "click", () => {
      const copy = el.querySelector("#sup-copy");
      if (!supSession || !supSession.last) return;
      navigator.clipboard.writeText(supSession.last);
      window.ALTER.copiedFlash(copy);
    });
  }
  const titles = { summarize: "Ticket summary", diagnose: "Diagnosis", draft: "Draft reply" };
  el.querySelector("#sup-title").textContent = "Alter — " + (titles[verb] || "Support");
  el.querySelector("#sup-body").innerHTML = "";
  el.querySelector("#sup-foot").innerHTML = "";
}

function setBody(html) {
  document.querySelector("#sup-body").innerHTML = html;
}
function appendBlock(cls) {
  const b = document.createElement("div");
  b.className = "sup-msg sup-" + cls;
  document.querySelector("#sup-body").appendChild(b);
  return b;
}

function renderFooter() {
  const foot = document.querySelector("#sup-foot");
  const prev = foot.querySelector("#sup-ask");
  const draft = prev ? prev.value : "";
  const hadFocus = !!prev && document.activeElement === prev;
  foot.innerHTML = `
    <div id="sup-foot-actions">
      <div class="sup-menu-wrap">
        <button id="sup-continue">Continue in… ▾</button>
        <div id="sup-menu" class="sup-menu" hidden>
          <button data-act="alter">Alter chat<span>autonomous, in-app</span></button>
          <button data-act="assistant">fr assistant<span>Terminal, supervised</span></button>
          <button data-act="pr">Prepare fix<span>local branch, you review</span></button>
        </div>
      </div>
      ${supSession && supSession.fixPrepared ? '<button id="sup-pr-push">Push &amp; open PR</button>' : ""}
      ${supSession && supSession.prUrl ? '<button id="sup-pr-reply">✉️ Draft reply about the PR</button>' : ""}
    </div>
    <div id="sup-queue"></div>
    <div id="sup-foot-ask"><div id="sup-ask-wrap"><div id="sup-ask-images"></div><textarea id="sup-ask" rows="1" placeholder="Ask a follow-up…" title="Enter to send · Shift+Enter for a new line · paste a screenshot to attach it"></textarea></div><button id="sup-ask-send">Send</button></div>
    <div id="sup-foot-note"></div>`;
  const menu = foot.querySelector("#sup-menu");
  onAction(foot.querySelector("#sup-continue"), "click", (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
  });
  menu.querySelectorAll("button[data-act]").forEach((b) =>
    onAction(b, "click", () => {
      menu.hidden = true;
      const act = b.dataset.act;
      if (act === "alter") openInAlter();
      else if (act === "assistant") openInAssistant();
      else if (act === "pr") exclusive(runPr);
    })
  );
  const pushBtn = foot.querySelector("#sup-pr-push");
  if (pushBtn) onAction(pushBtn, "click", (e) => { e.target.disabled = true; exclusive(runPrPush).finally(() => { if (e.target.isConnected) e.target.disabled = false; }); });
  const replyBtn = foot.querySelector("#sup-pr-reply");
  if (replyBtn) onAction(replyBtn, "click", (e) => { e.target.disabled = true; exclusive(runPrReply).finally(() => { if (e.target.isConnected) e.target.disabled = false; }); });
  const input = foot.querySelector("#sup-ask");
  const imagesEl = foot.querySelector("#sup-ask-images");
  const grow = () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
  };
  const renderImages = () => {
    imagesEl.innerHTML = "";
    askImages.forEach((src, i) => {
      const chip = document.createElement("span");
      chip.className = "sup-ask-img";
      const img = document.createElement("img");
      img.src = src;
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "×";
      onAction(x, "click", () => { askImages.splice(i, 1); renderImages(); });
      chip.append(img, x);
      imagesEl.appendChild(chip);
    });
    imagesEl.hidden = askImages.length === 0;
  };
  renderImages();
  queue.render();
  input.value = draft;
  grow();
  if (hadFocus) input.focus();
  const go = () => {
    const q = input.value.trim();
    if (!q && !askImages.length) return;
    const sent = askImages;
    askImages = [];
    input.value = "";
    renderImages();
    grow();
    queue.ask(q || "See the attached screenshot.", sent);
  };
  onAction(foot.querySelector("#sup-ask-send"), "click", go);
  input.addEventListener("input", grow);
  onAction(input, "keydown", (e) => {
    if (e.key !== "Enter") return;
    if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) {
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        const { selectionStart: a, selectionEnd: b, value } = input;
        input.value = value.slice(0, a) + "\n" + value.slice(b);
        input.selectionStart = input.selectionEnd = a + 1;
        grow();
      }
      return;
    }
    e.preventDefault();
    go();
  });
  onAction(input, "paste", (e) => {
    const files = Array.from((e.clipboardData && e.clipboardData.files) || []).filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    files.forEach((f) => {
      const r = new FileReader();
      r.onload = () => { askImages.push(String(r.result)); renderImages(); };
      r.readAsDataURL(f);
    });
  });
}

// Close the Continue menu on any outside click.
onAction(document, "click", (e) => {
  const menu = document.getElementById("sup-menu");
  if (menu && !menu.hidden && !e.target.closest(".sup-menu-wrap")) menu.hidden = true;
});

// Helpdesk is an SPA: the URL changes without reloading. If the ticket under
// an open panel changes, drop the stale panel so it can't show the wrong ticket,
// then let reconnectIfActive pick up any run for the new one.
let lastTicketId = ticketId();
setInterval(() => {
  const id = ticketId();
  if (id !== lastTicketId) {
    reconnected.delete(lastTicketId);
    lastTicketId = id;
    const panel = document.getElementById("sup-panel");
    if (panel) {
      queue.clear();
      if (activeRun) activeRun.detach();
      panel.remove();
      supSession = null;
    }
  }
  ensureButtons();
  reconnectIfActive();
}, 1500);
checkPlugin();
setInterval(checkPlugin, 60000);
ensureButtons();
reconnectIfActive();
keepAnswers();
console.log("[Alter] support agent ready");
})();
