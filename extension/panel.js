(() => {
const { onAction, escapeHtml, humanizeErr, mini, nearBottom, stickBottom, pinToBottom, send, askQueue, floating, foldSteps, ago, confirmIn, copiedFlash, feedbackBox, ICON_COPY, ICON_WRONG, review, ticket } = globalThis.ALTER;
const byId = (id) => document.getElementById(id);
const bodyEl = () => byId("alter-panel-body");

byId("alter-actions")?.remove();
byId("alter-buttons")?.remove();

const COMMIT = /Commit:\s*`?[0-9a-f]{7,40}/i;
const PR_LINK = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;
const MODEL_BLOCKED = /usage credits|switch to another model|not available (?:on|for) your|model .*(?:unavailable|not found|not supported)/i;
const NEEDS_UPDATE = /claude update|or newer is required|update the claude|upgrade codex|codex .*out of date/i;
const CLAUDE_CHOICES = [
  ["claude-opus-5-5", "Opus 5.5"],
  ["claude-sonnet-5-5", "Sonnet 5.5"],
  ["claude-haiku-4-5-20251001", "Haiku 4.5"],
];
const CONNECTIONS = { prReview: "PR review", support: "Support agent" };
const MAX_IMAGES = 6;

let panels = [];
let missing = [];
let failed = "";
const closed = new Set();
let session = null;
let opened = null;
let running = false;
let active = null;
let askImages = [];
const pending = new Set();
const reconnected = new Set();

const queue = askQueue({
  list: () => byId("alter-queue"),
  rowClass: "alter-step alter-step-say alter-queued",
  alive: () => !!session,
  run: ask,
  interrupt: () => {
    if (session?.current && session.sessionId) session.carry = session.panel.actions[session.current]?.carry_on;
    active?.stop();
  },
});

function matchPath(pattern, path) {
  const got = path.split("/").slice(1);
  const names = {};
  const want = pattern.split("/").slice(1);
  for (const [i, part] of want.entries()) {
    const name = part.match(/^\{([a-z_]+)(:digits)?\}$/);
    if (!name) {
      if (part !== got[i]) return null;
      continue;
    }
    if (!(name[2] ? /^\d{1,15}$/ : /^(?!\.{1,2}$)[\w.-]{1,100}$/).test(got[i] ?? "")) return null;
    names[name[1]] = got[i];
  }
  return { names, path: "/" + got.slice(0, want.length).join("/") };
}

const fill = (text, names) => String(text ?? "").replace(/\{([a-z_]+)\}/g, (all, name) => names[name] ?? all);

function pageOf(panel) {
  const at = matchPath(panel.path, location.pathname);
  if (!at) return null;
  const names = { ...at.names, site: location.host, url: location.origin + at.path };
  const ref = fill(panel.ref, names);
  const pr = location.origin === "https://github.com" && at.path.match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)$/);
  return { ref, names: { ...names, ref }, key: panel.images ? ref : `${panel.key}:${ref}`, pr: pr ? { owner: pr[1], repo: pr[2], num: pr[3] } : null };
}

const pages = () => panels.map((panel) => ({ panel, page: pageOf(panel) })).filter((x) => x.page);

function pickAsk(panel, question) {
  const word = (words) => new RegExp(`(?<![\\p{L}\\p{N}_])(?:${words.map((w) => w.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|")})(?![\\p{L}\\p{N}_])`, "iu");
  return panel.ask.find((x) => !x.words?.length || word(x.words).test(question))?.action ?? panel.ask.at(-1).action;
}

const buttonText = (panel, page, id) => fill(panel.actions[id].say || panel.actions[id].label, page.names);
const askedAs = (panel, page, id) => fill(panel.actions[id].asked, page.names) || buttonText(panel, page, id);
const footerIds = (panel) => (panel.footer || []).flatMap((x) => x.items || [x]);
const isReview = (panel, id) => panel.actions[id]?.output === "review";
const aside = (panel, id, question) => !question && isReview(panel, id) && footerIds(panel).includes(id);

const SHOW = {
  answer: (s) => !!s.answer,
  prepared: (s) => !!s.prepared,
  "not-prepared": (s) => !s.prepared,
  "not-ready": (s) => !review.isReady(s.answer),
  "pr-link": (s) => !!s.prLink,
};
const shown = (s, action) => (action.show || []).every((x) => SHOW[x]?.(s)) && (action.opens !== "preview" || !!s.page.pr);

let storeChain = Promise.resolve();
function patchStore(name, change) {
  const next = storeChain.then(async () => {
    const all = (await chrome.storage.local.get(name))[name] || {};
    const out = change(all);
    await chrome.storage.local.set({ [name]: all });
    return out;
  });
  storeChain = next.catch(() => null);
  return storeChain;
}
const readStore = async (name) => {
  try {
    return (await chrome.storage.local.get(name))[name] || {};
  } catch (_) {
    return {};
  }
};
function trim(all, limit, days = Infinity) {
  Object.entries(all)
    .sort((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
    .filter(([, x], i) => i >= limit || Date.now() - Date.parse(x.at) >= days * 86400000)
    .forEach(([key]) => delete all[key]);
}
const trimAnswers = (all) => trim(all, 20, 3);

const runStore = (panel) => (panel.keep ? "sup_active_runs" : "pr_active_runs");
const answerKey = (page, id) => `${location.host}/${page.key}/${id}`;

function transcriptOf(s) {
  return [{ q: askedAs(s.panel, s.page, s.start), a: s.answer }, ...s.turns].filter((x) => x.a);
}

function fromTranscript(panel, page, start, transcript = []) {
  const [first, ...turns] = transcript;
  return first && first.q === askedAs(panel, page, start) ? { answer: first.a, turns } : { answer: "", turns: transcript };
}

function save(s = session) {
  const { panel, page, start, connectionId, model, head, answer, draft, sent } = s;
  if (isReview(panel, start)) {
    if (!answer) return;
    const posted = sent?.size ? { draft, sent: [...sent] } : null;
    return patchStore("alter_reviews", (all) => {
      all[page.key] = { at: s.doneAt, head, review: answer, connectionId, model, posted, action: start };
      trim(all, 30);
    });
  }
  const transcript = transcriptOf(s);
  if (!panel.keep || !transcript.length) return;
  return patchStore("sup_answers", (all) => {
    all[answerKey(page, start)] = { at: new Date().toISOString(), connectionId, transcript, fixPrepared: s.prepared, prUrl: s.prLink };
    trimAnswers(all);
  });
}

async function savedAnswer(panel, page, id) {
  if (isReview(panel, id)) {
    const rec = (await readStore("alter_reviews"))[page.key];
    return rec && (rec.action || panel.start[0]) === id ? rec : null;
  }
  if (!panel.keep) return null;
  return patchStore("sup_answers", (all) => {
    trimAnswers(all);
    return all[answerKey(page, id)];
  });
}

const newSession = (panel, page, start, more) => ({ panel, page, start, answer: "", turns: [], prepared: false, prLink: "", draft: null, sent: null, head: "", doneAt: null, ...more });

const fromSaved = (panel, page, start, rec) => ({
  ...(rec.review ? { answer: rec.review } : fromTranscript(panel, page, start, rec.transcript)),
  connectionId: rec.connectionId,
  model: rec.model,
  head: rec.head || "",
  prepared: !!rec.fixPrepared,
  prLink: rec.prUrl || "",
  doneAt: rec.at,
  draft: rec.posted?.draft ?? null,
  sent: rec.posted ? new Map(rec.posted.sent) : null,
});

function prAuthor() {
  const el = document.querySelector("a.author");
  if (!el) return "";
  const m = (el.getAttribute("href") || "").match(/^\/([^/?#]+)$/);
  const login = m ? m[1] : el.textContent.trim();
  return /^[a-z\d](?:[a-z\d_]|-(?=[a-z\d])){0,38}$/i.test(login) ? login : "";
}

async function headOf({ owner, repo, num }) {
  const r = await send({ type: "pr-reviewed", repo: `${owner}/${repo}`, num });
  return (r && r.ok && r.data && r.data.head) || "";
}

function openPanel(panel, page, id) {
  if (opened?.panel !== panel || opened.ref !== page.ref) byId("alter-panel")?.remove();
  session = null;
  let el = byId("alter-panel");
  if (!el) {
    askImages = [];
    el = document.createElement("div");
    el.id = "alter-panel";
    el.innerHTML = `
      <div id="alter-panel-head">
        <span id="alter-panel-title"></span>
        <div>
          <button id="alter-stop" title="Stop the agent" style="display:none">Stop</button>
          <button id="alter-copy" title="Copy the newest answer, or the comments while you preview them" aria-label="Copy">${ICON_COPY}</button>
          <button id="alter-wrong" title="Something wrong in this answer? Tell Alter" aria-label="Report a mistake">${ICON_WRONG}</button>
          <button id="alter-min" title="Minimize">–</button>
          <button id="alter-close" title="Close">×</button>
        </div>
      </div>
      <div id="alter-panel-body"></div>
      <div id="alter-panel-foot"></div>`;
    document.body.appendChild(el);
    const float = floating(el, el.querySelector("#alter-panel-head"), panel.keep ? "alter_sup_box" : "alter_panel_box");
    const on = (button, handle) => onAction(el.querySelector(button), "click", handle);
    on("#alter-copy", () => {
      const text = copyText();
      if (!text) return;
      navigator.clipboard.writeText(text);
      copiedFlash(el.querySelector("#alter-copy"));
    });
    const wrong = el.querySelector("#alter-wrong");
    if (!panel.feedback) wrong.remove();
    else on("#alter-wrong", () => feedbackBox(el, el.querySelector("#alter-panel-foot"), panel.feedback.area, () => fill(panel.feedback.ref, page.names)));
    on("#alter-min", () => {
      const min = el.classList.toggle("alter-collapsed");
      float.collapse(min);
      el.querySelector("#alter-min").textContent = min ? "▢" : "–";
      el.querySelector("#alter-min").title = min ? "Expand" : "Minimize";
    });
    on("#alter-stop", () => active?.stop());
    on("#alter-close", () => closePanel("stop"));
  }
  opened = { panel, ref: page.ref, el };
  const title = panel.actions[id]?.title || panel.title;
  el.querySelector("#alter-panel-title").textContent = "Alter — " + fill(title, page.names);
  bodyEl().textContent = "";
}

function closePanel(how) {
  queue.clear();
  active?.[how]();
  opened?.el.remove();
  session = opened = null;
}

function copyText() {
  if (!session) return "";
  if (byId("alter-cards") && session.draft) return session.draft;
  if (isReview(session.panel, session.start) && session.answer) return review.withoutJsonFence(session.answer);
  return session.turns.findLast((x) => x.a)?.a || session.answer;
}

function needModel(panel) {
  const err = document.createElement("span");
  err.className = "alter-err";
  err.textContent = `No model picked for ${CONNECTIONS[panel.connection]} yet. `;
  bodyEl().append(err, linkButton("Open extension settings", () => send({ type: "open-options" })));
  byId("alter-panel-foot").textContent = "";
}

function linkButton(label, handle) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "alter-link";
  b.textContent = label;
  onAction(b, "click", handle);
  return b;
}

function appendBlock(cls, text = "") {
  const b = document.createElement("div");
  b.className = "alter-msg alter-" + cls;
  b.textContent = text;
  bodyEl().appendChild(b);
  return b;
}

function toast(text, isErr) {
  const body = bodyEl();
  if (!body) return;
  const b = document.createElement("div");
  b.className = isErr ? "alter-banner" : "alter-step alter-step-say";
  b.textContent = text;
  body.appendChild(b);
  stickBottom(body);
  return b;
}

function showAnswer(el, text, { panel, id, old }) {
  if (isReview(panel, id)) el.innerHTML = review.render(text);
  else if (!panel.helpdesk) el.innerHTML = mini(text);
  else if (old) el.innerHTML = mini(ticket.withoutWrites(text));
  else ticket.renderAnswer(el, text);
}

function drawTranscript() {
  const { panel, start, answer, turns } = session;
  if (answer) showAnswer(appendBlock("assistant"), answer, { panel, id: start, old: true });
  turns.forEach((x) => {
    appendBlock("user", x.q);
    showAnswer(appendBlock("assistant"), x.a, { panel, old: true });
  });
}

async function busy(fn) {
  if (running) return;
  running = true;
  ensureButtons();
  try {
    await fn();
  } finally {
    running = false;
    ensureButtons();
  }
}

async function start(panel, id, fresh) {
  if (running) return;
  const page = pageOf(panel);
  if (!page || (!fresh && !active && (await reconnect(panel, id)))) return;
  await busy(() => queue.exclusive(() => startInner(panel, page, id, fresh)));
}

async function startInner(panel, page, id, fresh) {
  const { models, claudeModel } = await chrome.storage.local.get(["models", "claudeModel"]);
  const saved = fresh ? null : await savedAnswer(panel, page, id);
  if (pageOf(panel)?.ref !== page.ref) return;
  openPanel(panel, page, id);
  const model = claudeModel || undefined;
  if (saved) return showSaved(panel, page, id, { ...saved, model: saved.model || model });
  const connectionId = models && models[panel.connection];
  if (!connectionId) return needModel(panel);

  const action = panel.actions[id];
  const s = (session = newSession(panel, page, id, { connectionId, model }));
  if (action.say) appendBlock("user", fill(action.say, page.names));
  renderFooter();
  const context = panel.helpdesk && action.context ? await ticket.loadContext(bodyEl(), page.ref) : null;
  if (session !== s) return;
  const answer = await run(id, { first: true });
  if (session !== s) return;
  await finish(id, answer, { first: true });
  await next(id, answer);
  if (answer && context && session === s) ticket.renderSimilar(bodyEl(), context);
}

async function next(id, answer) {
  const { then } = session.panel.actions[id];
  if (answer && then) await act(then);
}

async function showSaved(panel, page, id, saved) {
  const s = (session = newSession(panel, page, id, fromSaved(panel, page, id, saved)));
  const reviewed = isReview(panel, id);
  const note = toast(`${reviewed ? "Reviewed" : "Answered"} ${ago(saved.at)}. `);
  note.append(linkButton("Run again", () => start(panel, id, true)));
  drawTranscript();
  offerNext();
  renderFooter();
  if (!reviewed || !page.pr || !saved.head) return;
  const now = await headOf(page.pr);
  if (now && now !== saved.head && session === s) note.firstChild.textContent = `Reviewed ${ago(saved.at)}, and the PR has new commits since. `;
}

function ask(question, images) {
  if (!session || !question.trim()) return;
  const { carry, panel } = session;
  session.carry = null;
  return act(typeof carry === "string" ? carry : pickAsk(panel, question), { question, images, interrupted: carry === true });
}

async function act(id, opts = {}) {
  const s = session;
  const action = s?.panel.actions[id];
  if (!action || (!opts.question && footerIds(s.panel).includes(id) && !shown(s, action))) return;
  if (action.confirm) {
    const yes = action.pushed ? "Push" : fill(action.label, s.page.names);
    if (!(await confirmIn(byId("alter-foot-note"), mini(fill(action.confirm, s.page.names)), yes)) || session !== s) return;
  }
  if (action.note) toast(fill(action.note, s.page.names));
  if (action.opens && action.opens !== "preview") {
    const r = await send(request(s, id, opts));
    if ((!r || !r.ok) && session === s) toast(humanizeErr(r && r.error), true);
    return;
  }
  const user = appendBlock("user", opts.question || buttonText(s.panel, s.page, id));
  (opts.images || []).forEach((src) => {
    const img = document.createElement("img");
    img.className = "alter-user-img";
    img.src = src;
    user.appendChild(img);
  });
  if (id === s.panel.actions[s.start].then) document.querySelector(".alter-offer")?.remove();
  if (action.prepares) {
    s.prepared = false;
    if (s.panel.keep) forgetFix(s.page);
    refreshFooter();
  }
  const answer = await run(id, opts);
  if (session === s) await finish(id, answer, opts);
}

const forgetFix = (page) =>
  patchStore("sup_answers", (all) => {
    Object.keys(all).filter((key) => key.startsWith(answerKey(page, ""))).forEach((key) => (all[key].fixPrepared = false));
  });

async function finish(id, answer, { first, question, doneAt }) {
  const s = session;
  const action = s.panel.actions[id];
  if (action.opens === "preview") {
    if (answer) showPreview(answer);
    return;
  }
  if (action.prepares) s.prepared = action.prepares === "commit" ? COMMIT.test(answer) : !!answer;
  if (action.pushed === "answer") s.prepared = !answer;
  const link = action.pushed === "pr-link" && answer.match(PR_LINK);
  if (link) Object.assign(s, { prLink: link[0], prepared: false });
  if (first || action.replaces) {
    if (answer) Object.assign(s, { answer, draft: null, sent: null, doneAt: doneAt || new Date().toISOString() });
  } else if (!aside(s.panel, id, question)) s.turns.push({ q: question || askedAs(s.panel, s.page, id), a: answer });
  if (answer) await save(s);
  if (session !== s) return;
  refreshFooter();
  if (!answer && id === s.panel.actions[s.start].then) offerNext();
}

function offerNext() {
  const { panel, page, start, answer, turns } = session;
  const id = panel.actions[start].then;
  const action = panel.actions[id];
  document.querySelector(".alter-offer")?.remove();
  if (!action?.offer || !answer || turns.some((x) => x.a && x.q === askedAs(panel, page, id))) return;
  const row = appendBlock("offer");
  const text = document.createElement("span");
  text.textContent = fill(action.offer, page.names);
  const button = document.createElement("button");
  button.type = "button";
  button.className = "alter-write-run";
  button.textContent = fill(action.label, page.names);
  onAction(button, "click", () => {
    row.remove();
    queue.exclusive(() => act(id));
  });
  row.append(text, button);
}

function showPreview(draft) {
  const s = session;
  s.draft = draft;
  review.preview(byId("alter-panel-foot"), s, { back: renderFooter, rerun: () => start(s.panel, s.start, true), keep: () => save(s) });
}

async function openPreview(id) {
  const s = session;
  const draft = s.draft ?? review.extractDraft(s.answer);
  if (draft || s.draft != null) return showPreview(draft);
  if (!review.reviewJson(s.answer)) return queue.exclusive(() => act(id));
  appendBlock("user", buttonText(s.panel, s.page, id));
  appendBlock("assistant", "The review has nothing to ask.");
  showPreview("");
}

const request = (s, id, { question, images, interrupted } = {}) => ({
  type: "panel-run",
  key: s.panel.key,
  action: id,
  ref: s.page.ref,
  connectionId: s.connectionId,
  model: s.model,
  start: s.start,
  answer: s.answer,
  turns: s.turns.slice(-50),
  question,
  interrupted: !!interrupted,
  images: images || [],
  resume: s.sessionId,
  author: s.page.pr ? prAuthor() : "",
  prLink: s.prLink,
});

async function run(id, opts) {
  const s = session;
  const runId = crypto.randomUUID();
  s.current = id;
  const answer = await pollRun(appendBlock("assistant"), runId, id, opts, async () => {
    if (opts.first && s.page.pr) s.head = await headOf(s.page.pr);
    if (active?.runId !== runId) return;
    const { panel, page, connectionId, model, head, prepared, prLink } = s;
    patchStore(runStore(panel), (all) => {
      all[page.key] = { panel: panel.key, action: id, start: s.start, first: !!opts.first, question: opts.question, runId, connectionId, model, head, transcript: transcriptOf(s), fixPrepared: prepared, prUrl: prLink };
    });
    return send({ ...request(s, id, opts), runId });
  });
  s.current = null;
  return answer;
}

function displayText(full) {
  return full.includes("</think>") ? full.slice(full.lastIndexOf("</think>") + 8).trim() : full;
}

function updateRow(kind) {
  const row = document.createElement("div");
  row.className = "alter-switch";
  row.append(
    linkButton(`Update ${kind === "codex" ? "Codex" : "Claude Code"}`, async () => {
      row.textContent = "Opening Terminal…";
      const r = await send({ type: "cli-update", kind });
      row.textContent = r && r.ok ? "Updating in Terminal. Run this again when it finishes." : (r && r.error) || "Couldn't start the update. Is Alter running?";
    })
  );
  return row;
}

function modelSwitch(again) {
  const row = document.createElement("div");
  row.className = "alter-switch";
  row.innerHTML = `<span>Use another Claude model:</span><button type="button" aria-label="Claude model" class="alter-choice-trigger"></button>`;
  const trigger = row.querySelector(".alter-choice-trigger");
  const options = CLAUDE_CHOICES.map(([value, label]) => ({ value, label }));
  let model = options[0].value;
  trigger.textContent = options[0].label;
  attachAlterChoice(trigger, () => ({ options, value: model }), (value) => {
    model = value;
    trigger.textContent = options.find((item) => item.value === model).label;
  });
  row.append(
    linkButton("Retry", async () => {
      await chrome.storage.local.set({ claudeModel: model });
      if (session) session.model = model;
      row.remove();
      again();
    })
  );
  return row;
}

function retryRow(again) {
  const row = document.createElement("div");
  row.className = "alter-switch";
  row.append(
    linkButton("Retry", () => {
      row.remove();
      again();
    })
  );
  return row;
}

function pollRun(el, runId, id, opts, begin) {
  const { panel, page, start: startId } = session;
  const again = opts.first ? () => start(panel, startId, true) : () => queue.exclusive(() => act(id, opts));
  return new Promise((resolve) => {
    const t0 = Date.now();
    el.innerHTML =
      '<div class="alter-steps"></div><div class="alter-working"><span class="alter-spin"></span><span class="alter-elapsed">Thinking… 0s</span></div>';
    stickBottom(bodyEl());
    const stepsEl = el.querySelector(".alter-steps");
    const workEl = el.querySelector(".alter-working");
    const elapsedEl = el.querySelector(".alter-elapsed");
    let done = false;
    let poll = null;
    let shownSteps = 0;
    let tool = false;

    const tick = setInterval(() => {
      elapsedEl.textContent = `${tool ? "Running" : "Thinking"}… ${Math.round((Date.now() - t0) / 1000)}s`;
    }, 1000);
    const end = (forget) => {
      done = true;
      clearInterval(tick);
      clearInterval(poll);
      active = null;
      showStop(false);
      if (forget) forgetRun(panel, page, runId);
      else reconnected.delete(runId);
    };

    const renderSteps = (steps) => {
      if (steps.length <= shownSteps) return;
      pinToBottom(bodyEl(), () => {
        for (const step of steps.slice(shownSteps)) {
          const d = document.createElement("div");
          tool = step.startsWith("▸ ");
          d.className = "alter-step " + (tool ? "alter-step-tool" : step.startsWith("↳ ") ? "alter-step-out" : "alter-step-say");
          d.textContent = step;
          stepsEl.appendChild(d);
        }
        shownSteps = steps.length;
      });
    };

    active = {
      runId,
      stop: () => {
        if (done) return;
        end(true);
        send({ type: "cancel", runId });
        workEl.textContent = "Stopped.";
        resolve("");
      },
      detach: () => {
        if (done) return;
        end(false);
        resolve("");
      },
    };
    showStop(true);

    const fail = (msg) => {
      if (done) return;
      end(true);
      workEl.remove();
      const b = document.createElement("div");
      b.className = "alter-banner";
      b.textContent = humanizeErr(msg);
      el.appendChild(b);
      if (NEEDS_UPDATE.test(msg || "")) el.appendChild(updateRow(/codex/i.test(msg) ? "codex" : "claude"));
      else if (id) el.appendChild(MODEL_BLOCKED.test(msg || "") && panel.actions[id].model !== "fast" ? modelSwitch(again) : retryRow(again));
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
      if (!p.done) return;
      if (p.error) return fail(p.error === "run not found" ? "Alter restarted and lost this run." : p.error);
      const text = displayText(p.text || "");
      if (!text.trim()) return fail("The model returned an empty reply. Try again.");
      end(true);
      workEl.remove();
      foldSteps(stepsEl);
      const body = bodyEl();
      const wasAtBottom = nearBottom(body);
      const ans = document.createElement("div");
      ans.className = "alter-answer";
      showAnswer(ans, text, { panel, id });
      el.appendChild(ans);
      if (wasAtBottom && body) {
        if (ans.getBoundingClientRect().height > body.clientHeight) ans.scrollIntoView({ block: "start", behavior: "smooth" });
        else stickBottom(body);
      }
      resolve(text);
    };

    const watch = () => {
      poll = setInterval(doPoll, 1200);
      doPoll();
    };
    if (!begin) return watch();
    begin().then((r) => {
      if (done) return;
      if (!r || !r.ok) return fail(r && r.error);
      watch();
    });
  });
}

const forgetRun = (panel, page, runId) =>
  patchStore(runStore(panel), (all) => {
    if (all[page.key]?.runId === runId) delete all[page.key];
  });

function actionOf(panel, rec) {
  if (rec.action) return panel.actions[rec.action] ? rec.action : undefined;
  const label = (rec.label || "").toLowerCase();
  return Object.keys(panel.actions).find((id) => [panel.actions[id].asked, panel.actions[id].label].some((x) => x?.toLowerCase() === label));
}

async function reconnect(panel, wanted) {
  const page = pageOf(panel);
  if (!page || (!wanted && byId("alter-panel"))) return false;
  const checked = reconnected.has(page.key);
  reconnected.add(page.key);
  const rec = (await readStore(runStore(panel)))[page.key];
  if (!rec || (rec.panel && rec.panel !== panel.key)) return false;
  const id = actionOf(panel, rec);
  const first = rec.first ?? (panel.start.includes(id) && !rec.question);
  if (wanted ? id !== wanted || !first : reconnected.has(rec.runId) || (checked && !rec.auto)) return false;
  reconnected.add(rec.runId);
  const r = await send({ type: "agent-poll", runId: rec.runId });
  if (!r || !r.ok || !r.data || (r.data.done && r.data.error === "run not found")) {
    forgetRun(panel, page, rec.runId);
    return false;
  }
  if (running || (!wanted && byId("alter-panel"))) return running;
  if (pageOf(panel)?.ref !== page.ref) return false;
  await busy(() => rejoin(panel, page, rec, id, first, r.data.done));
  return true;
}

async function rejoin(panel, page, rec, id, first, wasDone) {
  const startId = [first && id, rec.start, rec.verb].find((x) => panel.actions[x]) || panel.start[0];
  const reviewed = isReview(panel, startId);
  const auto = first && reviewed ? (await readStore("auto_reviews"))[page.key] : null;
  const doneAt = auto?.runId === rec.runId ? auto.doneAt : null;
  const kept = fromSaved(panel, page, startId, rec);
  const saved = !first && reviewed ? await savedAnswer(panel, page, startId) : null;
  openPanel(panel, page, startId);
  const s = (session = newSession(panel, page, startId, kept));
  if (saved && (!rec.transcript || saved.review === kept.answer)) {
    const { answer, draft, sent, head, doneAt } = fromSaved(panel, page, startId, saved);
    Object.assign(s, { answer, draft, sent, doneAt, head: s.head || head });
  }
  drawTranscript();
  const action = panel.actions[id];
  if (!first) appendBlock("user", rec.question || (action ? askedAs(panel, page, id) : rec.label || "Run"));
  toast(
    !wasDone
      ? `Reconnected to a ${first && reviewed ? "review" : "run"} in progress…`
      : first && reviewed
      ? `Review finished${doneAt ? " " + ago(doneAt) : ""}.`
      : "This run finished while you were away."
  );
  renderFooter();
  const opts = { first, question: rec.question, doneAt };
  await queue.exclusive(async () => {
    if (session !== s) return;
    s.current = id;
    const answer = await pollRun(appendBlock("assistant"), rec.runId, id, opts);
    s.current = null;
    if (session !== s || !action) return;
    await finish(id, answer, opts);
    if (first && !wasDone) await next(id, answer);
    else offerNext();
  });
}

function showStop(on) {
  const b = byId("alter-stop");
  if (b) b.style.display = on ? "" : "none";
  const x = byId("alter-close");
  if (x) x.title = on ? "Stop and close" : "Close";
}

function refreshFooter() {
  if (!byId("alter-cards")) renderFooter();
}

function footerButton(id) {
  const s = session;
  const action = s.panel.actions[id];
  const b = document.createElement("button");
  b.type = "button";
  b.dataset.act = id;
  b.textContent = fill(action.label, s.page.names);
  b.disabled = pending.has(id);
  if (action.opens === "preview") b.className = "alter-primary";
  onAction(b, "click", async () => {
    const menu = byId("alter-menu");
    if (menu) menu.hidden = true;
    if (action.opens && action.opens !== "preview") return act(id);
    pending.add(id);
    b.disabled = true;
    try {
      await (action.opens ? openPreview(id) : queue.exclusive(() => act(id)));
    } finally {
      pending.delete(id);
      document.querySelectorAll("#alter-foot-btns button").forEach((x) => x.dataset.act === id && (x.disabled = false));
    }
  });
  return b;
}

function footerMenu({ menu, items }) {
  const wrap = document.createElement("div");
  wrap.className = "alter-menu-wrap";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.textContent = `${menu} ▾`;
  const list = document.createElement("div");
  list.id = "alter-menu";
  list.hidden = true;
  items.forEach((id) => {
    const b = footerButton(id);
    const { hint } = session.panel.actions[id];
    if (hint) {
      const small = document.createElement("span");
      small.textContent = fill(hint, session.page.names);
      b.appendChild(small);
    }
    list.appendChild(b);
  });
  onAction(toggle, "click", (e) => {
    e.stopPropagation();
    list.hidden = !list.hidden;
  });
  wrap.append(toggle, list);
  return wrap;
}

function renderFooter() {
  const { panel } = session;
  const foot = byId("alter-panel-foot");
  const prev = byId("alter-ask");
  const typed = prev ? prev.value : "";
  const hadFocus = !!prev && document.activeElement === prev;
  foot.innerHTML = `
    <div id="alter-foot-btns"></div>
    <div id="alter-queue"></div>
    <div id="alter-foot-ask"><div id="alter-ask-wrap"><div id="alter-ask-images"></div><textarea id="alter-ask" rows="1" placeholder="Ask a follow-up…" title="Enter to send · Shift+Enter for a new line${panel.images ? " · paste a screenshot to attach it" : ""}"></textarea></div><button id="alter-ask-send">Send</button></div>
    <div id="alter-foot-note"></div>`;
  const visible = (id) => shown(session, panel.actions[id]);
  for (const entry of panel.footer || []) {
    if (!entry.menu) {
      if (visible(entry)) byId("alter-foot-btns").appendChild(footerButton(entry));
      continue;
    }
    const items = entry.items.filter(visible);
    if (items.length) byId("alter-foot-btns").appendChild(footerMenu({ ...entry, items }));
  }
  if (!panel.ask?.length) return byId("alter-foot-ask").remove();
  queue.render();
  renderAsk(typed);
  if (hadFocus) byId("alter-ask").focus();
}

function renderAsk(typed) {
  const input = byId("alter-ask");
  const imagesEl = byId("alter-ask-images");
  const grow = () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
  };
  const renderImages = () => {
    imagesEl.textContent = "";
    askImages.forEach((src, i) => {
      const chip = document.createElement("span");
      chip.className = "alter-ask-img";
      const img = document.createElement("img");
      img.src = src;
      const x = document.createElement("button");
      x.type = "button";
      x.textContent = "×";
      onAction(x, "click", () => {
        askImages.splice(i, 1);
        renderImages();
      });
      chip.append(img, x);
      imagesEl.appendChild(chip);
    });
    imagesEl.hidden = !askImages.length;
  };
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
  input.value = typed;
  renderImages();
  grow();
  onAction(byId("alter-ask-send"), "click", go);
  input.addEventListener("input", grow);
  onAction(input, "keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || e.shiftKey || e.altKey) return;
    e.preventDefault();
    if (!e.metaKey && !e.ctrlKey) return go();
    input.setRangeText("\n", input.selectionStart, input.selectionEnd, "end");
    grow();
  });
  if (!session.panel.images) return;
  onAction(input, "paste", (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    files.forEach((f) => {
      const r = new FileReader();
      r.onload = () => {
        if (askImages.length >= MAX_IMAGES) return;
        askImages.push(String(r.result));
        renderImages();
      };
      r.readAsDataURL(f);
    });
  });
}

onAction(document, "click", (e) => {
  const menu = byId("alter-menu");
  if (menu && !menu.hidden && !e.target.closest(".alter-menu-wrap")) menu.hidden = true;
});

function noticeText() {
  const kind = location.pathname.match(/\/(pull|issues|tickets)\/\d+/)?.[1];
  if (!kind) return "";
  const text = failed || missing.find((x) => x.name === (kind === "pull" ? "Frappe" : "Frappe Support"))?.text || "";
  return closed.has(text) ? "" : text;
}

function ensureButtons() {
  if (!chrome.runtime?.id) return;
  const before = byId("alter-actions");
  if (!before || before.children.length) {
    before?.remove();
    const hold = document.createElement("div");
    hold.id = "alter-actions";
    document.body.appendChild(hold);
  }
  const old = byId("alter-buttons");
  const here = pages();
  const notice = noticeText();
  const state = JSON.stringify([notice, here.map(({ panel, page }) => [page.key, panel.start.map((id) => panel.actions[id].label)])]);
  if (old?.dataset.state !== state) {
    old?.remove();
    const wrap = document.createElement("div");
    wrap.id = "alter-buttons";
    wrap.dataset.state = state;
    if (notice) wrap.append(noticeRow(notice));
    for (const { panel, page } of here)
      for (const id of panel.start) {
        const b = document.createElement("button");
        b.className = "alter-action-btn";
        b.textContent = fill(panel.actions[id].label, page.names);
        onAction(b, "click", () => start(panel, id));
        wrap.appendChild(b);
      }
    document.body.appendChild(wrap);
  }
  document.querySelectorAll(".alter-action-btn").forEach((b) => (b.disabled = running));
}

function noticeRow(text) {
  const row = document.createElement("div");
  row.className = "alter-notice";
  row.textContent = text;
  const x = linkButton("×", () => {
    closed.add(text);
    ensureButtons();
  });
  x.title = "Close";
  row.append(x);
  return row;
}

async function loadPanels() {
  const r = await send({ type: "panels" });
  if (r && r.ok) {
    panels = r.data;
    missing = r.missing || [];
    failed = "";
    if (panels.some((p) => p.keep)) patchStore("sup_answers", trimAnswers);
  } else if (r && !panels.length) failed = r.error || "";
  watchPage();
}

let seen = [];
function watchPage() {
  if (opened && pageOf(opened.panel)?.ref !== opened.ref) closePanel("detach");
  if (!chrome.runtime?.id) {
    if (!opened) timers.forEach(clearInterval);
    return;
  }
  const here = pages();
  const now = here.map(({ page }) => page.key);
  seen.filter((key) => !now.includes(key)).forEach((key) => reconnected.delete(key));
  seen = now;
  ensureButtons();
  here.forEach(({ panel }) => reconnect(panel));
}

const timers = [setInterval(loadPanels, 60000), setInterval(watchPage, 1500)];
loadPanels();
})();
