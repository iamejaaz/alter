import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { page } from "./dom.mjs";

const source = (file) => readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
const event = { addListener() {} };
const settle = async () => {
  for (let i = 0; i < 40; i++) await new Promise((done) => setImmediate(done));
};
const copy = (value) => JSON.parse(JSON.stringify(value));

const SITE = "https://github.com";
const pull = {
  key: "review-skill/pull",
  title: "PR review",
  sites: [SITE],
  path: "/{owner}/{repo}/pull/{num:digits}",
  ref: "{owner}/{repo}#{num}",
  connection: "prReview",
  feedback: { area: "pr", ref: "{ref}" },
  images: true,
  start: ["review"],
  auto: "auto",
  ask: [{ words: ["draft", "write a"], action: "comment" }, { words: ["verify", "run it"], action: "verify_ask" }, { action: "followup" }],
  footer: ["preview", "push", "fix", "verify", "chat"],
  actions: {
    review: { label: "Review with Alter", asked: "Review", output: "review", carry_on: "carry_on" },
    carry_on: { label: "Continue the review", output: "review", replaces: true, carry_on: "carry_on" },
    auto: { label: "Auto review", output: "review" },
    preview: { label: "Preview comments", say: "Draft comment", opens: "preview", show: ["answer"] },
    fix: { label: "Fix this PR", show: ["answer", "not-prepared", "not-ready"], prepares: "commit" },
    push: { label: "Push to PR", confirm: "Push to **{ref}**.", show: ["answer", "prepared"], pushed: "answer" },
    verify: { label: "Verify on bench", output: "review", show: ["answer"] },
    verify_ask: { label: "Verify on bench", output: "review" },
    followup: { label: "Follow-up" },
    comment: { label: "Draft comment" },
    chat: { label: "Continue in Alter", opens: "chat", show: ["answer"] },
  },
};
const ticket = {
  key: "support-skill/ticket",
  title: "Support",
  sites: ["https://support.example.com"],
  helpdesk: true,
  images: true,
  path: "/helpdesk/tickets/{ticket:digits}",
  ref: "{ticket}",
  connection: "support",
  keep: true,
  start: ["summarize", "diagnose"],
  ask: [{ words: ["reply"], action: "reply" }, { action: "followup" }],
  footer: [{ menu: "Continue in…", items: ["chat", "fix"] }, "push", "pr_reply"],
  actions: {
    summarize: { label: "Summarize", model: "fast", title: "Ticket summary", asked: "Summarize HD Ticket", context: "ticket", carry_on: true },
    diagnose: { label: "Diagnose", asked: "Diagnose HD Ticket", context: "ticket", then: "deepen", carry_on: true },
    deepen: { label: "Confirm on bench", note: "Checking on the bench…", offer: "Not checked on the bench yet.", carry_on: true },
    followup: { label: "Follow-up" },
    reply: { label: "Draft reply" },
    fix: { label: "Prepare fix", hint: "local branch", prepares: "answer" },
    push: { label: "Push & open PR", confirm: "Push and open a pull request.", show: ["prepared"], pushed: "pr-link" },
    pr_reply: { label: "Draft reply about the PR", show: ["pr-link"] },
    chat: { label: "Alter chat", opens: "chat" },
  },
};
const json = (comments, body = "") => "Verdict: NEEDS CHANGES\n\n```json\n" + JSON.stringify({ event: "COMMENT", body, comments }) + "\n```";
const NEEDS = json([{ path: "a/b.py", line: 12, body: "Should we check this?" }]);

async function open(url, panels, store = {}) {
  const { document, location, body } = page(url);
  const local = { models: { prReview: "c1", support: "c2" }, claudeModel: "model-1", ...copy(store) };
  const sent = [];
  const runs = {};
  const timers = [];
  const answers = { panels: () => ({ ok: true, data: copy(panels) }), "pr-reviewed": () => ({ ok: true, data: { head: "abc1234" } }), "ticket-context": () => ({ ok: true, data: { markdown: "x", ticket: {}, similar: [{ name: "9" }] } }) };
  const reply = (msg) => {
    sent.push(msg);
    if (answers[msg.type]) return answers[msg.type](msg);
    if (msg.type === "panel-run" && msg.runId) runs[msg.runId] = { done: false, steps: [], sessionId: "s1" };
    if (msg.type === "agent-poll") return { ok: true, data: runs[msg.runId] || { done: true, error: "run not found" } };
    return { ok: true };
  };
  const chrome = {
    runtime: { id: "x", sendMessage: (msg, done) => void Promise.resolve(copy(reply(copy(msg)))).then(done) },
    storage: { local: { get: async (keys) => copy(Object.fromEntries([keys].flat().filter((k) => k in local).map((k) => [k, local[k]]))), set: async (more) => void Object.assign(local, copy(more)) } },
  };
  let id = 0;
  const observer = class { observe() {} };
  const context = vm.createContext({
    chrome, document, location, URL, crypto: { randomUUID: () => `run-${++id}` }, console,
    navigator: { clipboard: { writeText: (text) => (context.copied = text) } }, localStorage: { getItem: () => null, setItem() {} },
    addEventListener() {}, removeEventListener() {}, getComputedStyle: () => ({}), ResizeObserver: observer, MutationObserver: observer,
    setInterval: (fn, ms) => timers.push({ fn, ms }), clearInterval: (n) => n && (timers[n - 1] = null), setTimeout: () => 0, attachAlterChoice() {},
    FileReader: class { readAsDataURL(file) { this.result = "data:image/png;base64," + file.name; this.onload(); } },
  });
  context.window = context;
  for (const file of ["base.js", "shared.js", "review.js", "ticket.js", "panel.js"]) vm.runInContext(source(file), context, { filename: file });
  const tick = async (ms) => {
    timers.filter((t) => t?.ms === ms).forEach((t) => t.fn());
    await settle();
  };
  const at = {
    document, location, body, local, sent, runs, answers, context, tick, chrome, timers,
    started: () => sent.filter((m) => m.type === "panel-run"),
    byId: (name) => document.getElementById(name),
    button: (label) => body.querySelectorAll("button").find((b) => b.textContent.trim() === label && !b.hidden),
    async click(label) {
      const b = at.button(label);
      assert.ok(b, `no button ${label}`);
      b.fire("click");
      await settle();
    },
    async answer(text, more = {}) {
      Object.assign(runs[at.started().filter((m) => m.runId).at(-1).runId], { done: true, text, ...more });
      await tick(1200);
    },
    async type(text) {
      at.byId("alter-ask").value = text;
      at.byId("alter-ask").fire("keydown", { key: "Enter" });
      await settle();
    },
  };
  await settle();
  return at;
}
const PR = SITE + "/o/r/pull/7";
const TICKET = "https://support.example.com/helpdesk/tickets/12";

test("a button shows only where the path fits", async () => {
  for (const path of ["/o/r.js/pull/7/files", "/o/r/pull/7"]) assert.ok((await open(SITE + path, [pull])).button("Review with Alter"), path);
  for (const path of ["/o/r/pull/new", "/o/r/pull", "/o/r/issues/7", "/x/o/r/pull/7", "/o/%20/pull/7", "/o/r/pull/1234567890123456"])
    assert.equal((await open(SITE + path, [pull])).body.querySelectorAll("button").length, 0, path);
});

test("a run sends names and the conversation, and the words choose the action", async () => {
  const at = await open(PR, [pull]);
  await at.click("Review with Alter");
  const [first] = at.started();
  assert.equal(first.key, "review-skill/pull");
  assert.deepEqual([first.action, first.ref, first.connectionId, first.model], ["review", "o/r#7", "c1", "model-1"]);
  for (const field of ["system", "prompt", "mode", "url"]) assert.equal(field in first, false);
  await at.answer(NEEDS);
  for (const [question, action] of [["is it right?", "followup"], ["please draft it", "comment"], ["write a line", "comment"], ["drafty weather", "followup"], ["Verify it", "verify_ask"], ["rerun it", "followup"]]) {
    await at.type(question);
    const run = at.started().at(-1);
    assert.deepEqual([run.action, run.question, run.answer, run.resume], [action, question, NEEDS, "s1"], question);
    await at.answer("ok");
  }
  assert.deepEqual(at.started().at(-1).turns[0], { q: "is it right?", a: "ok" });
});

test("fix and push follow the show rules, and a push needs the confirm", async () => {
  const at = await open(PR, [pull]);
  await at.click("Review with Alter");
  assert.equal(at.button("Fix this PR"), undefined);
  await at.answer(NEEDS);
  assert.equal(at.button("Push to PR"), undefined);
  await at.click("Fix this PR");
  await at.answer("Commit: none");
  assert.equal(at.button("Push to PR"), undefined);
  await at.click("Fix this PR");
  await at.answer("Done.\nCommit: abc1234");
  assert.equal(at.button("Fix this PR"), undefined);
  const before = at.started().length;
  await at.click("Push to PR");
  assert.equal(at.started().length, before);
  await at.click("Cancel");
  assert.equal(at.started().length, before);
  await at.click("Push to PR");
  await at.click("Push");
  assert.equal(at.started().at(-1).action, "push");
  await at.answer("pushed");
  assert.equal(at.button("Push to PR"), undefined);
  const ready = await open(PR, [pull]);
  await ready.click("Review with Alter");
  await ready.answer("Verdict: READY");
  assert.equal(ready.button("Fix this PR"), undefined);
});

test("a push that opens a pull request keeps its link", async () => {
  const at = await open(TICKET, [ticket]);
  await at.click("Summarize");
  await at.answer("short");
  await at.click("Prepare fixlocal branch");
  await at.answer("ready");
  await at.click("Push & open PR");
  await at.click("Push");
  await at.answer("no permission");
  assert.ok(at.button("Push & open PR"));
  await at.click("Push & open PR");
  await at.click("Push");
  await at.answer("https://github.com/o/r/pull/3");
  assert.equal(at.button("Push & open PR"), undefined);
  await at.click("Draft reply about the PR");
  assert.equal(at.started().at(-1).prLink, "https://github.com/o/r/pull/3");
  const [saved] = Object.values(at.local.sup_answers);
  assert.equal(saved.prUrl, "https://github.com/o/r/pull/3");
  assert.equal(saved.fixPrepared, false);
});

test("text from a panel stays text", async () => {
  const bad = "<img src=x onerror=alert(1)>";
  const odd = copy(pull);
  odd.title = bad;
  odd.footer = [{ menu: bad, items: ["push", "chat"] }, "fix", "then"];
  odd.actions.review = { ...odd.actions.review, label: bad, asked: bad, say: bad, title: bad, output: undefined, then: "then" };
  odd.actions.then = { label: bad, note: bad, offer: bad, hint: bad };
  odd.actions.push = { label: bad, hint: bad, confirm: `**${bad}**`, show: [] };
  odd.actions.chat = { label: bad, hint: bad, note: bad, opens: "chat" };
  const at = await open(PR, [odd]);
  await at.click(bad);
  await at.answer("first");
  at.runs[at.started().at(-1).runId] = { done: true, error: "it broke" };
  await at.tick(1200);
  assert.ok(at.body.querySelector(".alter-offer"));
  at.byId("alter-menu").querySelectorAll("button").forEach((b) => b.fire("click"));
  await settle();
  assert.ok(at.body.querySelector(".alter-confirm-yes"));
  assert.equal(at.body.querySelector(".alter-confirm-yes").textContent, bad);
  assert.equal(at.body.querySelector("img"), null);
  assert.ok(at.byId("alter-panel").textContent.split(bad).length > 9);
  const unset = await open(PR, [odd], { models: {} });
  await unset.click(bad);
  assert.equal(unset.body.querySelector("img"), null);
  assert.ok(unset.byId("alter-panel-title").textContent.includes(bad));
});

test("a typed question names its turn, also after Stop", async () => {
  const at = await open(TICKET, [ticket]);
  await at.click("Summarize");
  await at.answer("short");
  await at.type("is it fixed?");
  await at.click("Stop");
  await at.type("and now?");
  assert.deepEqual(at.started().at(-1).turns, [{ q: "is it fixed?", a: "" }]);
  await at.answer("yes");
  assert.deepEqual(Object.values(at.local.sup_answers)[0].transcript, [{ q: "Summarize HD Ticket", a: "short" }, { q: "and now?", a: "yes" }]);
});

test("an interrupted review carries on with its own action and replaces the answer", async () => {
  const at = await open(PR, [pull]);
  await at.click("Review with Alter");
  await at.tick(1200);
  await at.type("draft it for me");
  await at.click("Send now");
  const run = at.started().at(-1);
  assert.deepEqual([run.action, run.question, run.interrupted, run.resume], ["carry_on", "draft it for me", false, "s1"]);
  await at.answer(NEEDS);
  await at.type("why?");
  assert.equal(at.started().at(-1).answer, NEEDS);
  assert.deepEqual(at.started().at(-1).turns, []);
  assert.equal(at.local.alter_reviews["o/r#7"].review, NEEDS);
});

test("an interrupted ticket run keeps the action of the words", async () => {
  const at = await open(TICKET, [ticket]);
  await at.click("Diagnose");
  await at.tick(1200);
  await at.type("reply to him");
  await at.click("Send now");
  const run = at.started().at(-1);
  assert.deepEqual([run.action, run.question, run.interrupted], ["reply", "reply to him", true]);
  await at.answer("ok");
  await at.type("thanks");
  assert.equal(at.started().at(-1).interrupted, false);
});

test("Diagnose goes on to the bench and offers it again when it did not run", async () => {
  const at = await open(TICKET, [ticket]);
  await at.click("Diagnose");
  await at.answer("a bug");
  assert.equal(at.started().at(-1).action, "deepen");
  await at.click("Stop");
  assert.ok(at.byId("alter-panel-body").textContent.includes("Not checked on the bench yet."));
  await at.click("Confirm on bench");
  await at.answer("confirmed");
  assert.equal(at.body.querySelector(".alter-offer"), null);
  assert.equal(at.started().length, 3);
});

test("a good Retry of the bench check takes the offer away", async () => {
  const at = await open(TICKET, [ticket]);
  await at.click("Diagnose");
  await at.answer("a bug");
  at.runs[at.started().at(-1).runId] = { done: true, error: "it broke" };
  await at.tick(1200);
  assert.ok(at.body.querySelector(".alter-offer"));
  await at.click("Retry");
  assert.equal(at.body.querySelector(".alter-offer"), null);
  await at.answer("confirmed");
  assert.equal(at.body.querySelector(".alter-offer"), null);
  assert.equal(at.started().length, 3);
});

test("another model is offered only where the choice counts", async () => {
  for (const [label, choice] of [["Summarize", false], ["Diagnose", true]]) {
    const at = await open(TICKET, [ticket]);
    await at.click(label);
    at.runs[at.started().at(-1).runId] = { done: true, error: "You are out of usage credits." };
    await at.tick(1200);
    assert.ok(at.button("Retry"), label);
    assert.equal(at.byId("alter-panel-body").textContent.includes("Use another Claude model:"), choice, label);
  }
});

test("a missing model is named as in the settings", async () => {
  const at = await open(PR, [{ ...copy(pull), title: "Fix issue" }], { models: {} });
  await at.click("Review with Alter");
  assert.ok(at.byId("alter-panel-body").textContent.includes("No model picked for PR review yet."));
});

test("a mistake is saved for the page the panel shows", async () => {
  const at = await open(PR, [pull]);
  await at.click("Review with Alter");
  await at.answer(NEEDS);
  at.location.pathname = "/o/r/pull/8";
  await at.click("Review with Alter");
  await at.answer(NEEDS);
  at.byId("alter-wrong").fire("click");
  at.body.querySelector(".alter-fb").querySelector("textarea").value = "wrong";
  at.body.querySelector(".alter-fb-save").fire("click");
  await settle();
  assert.equal(at.sent.find((m) => m.type === "feedback").ref, "o/r#8");
});

test("a copy whose extension is gone leaves the page to the new copy", async () => {
  const at = await open(PR, [pull]);
  await at.click("Review with Alter");
  await at.answer(NEEDS);
  at.chrome.runtime.id = undefined;
  at.byId("alter-buttons").dataset.state = "new copy";
  const bar = at.byId("alter-buttons");
  await at.tick(1500);
  await at.tick(60000);
  assert.equal(at.byId("alter-buttons"), bar);
  assert.ok(at.byId("alter-panel"));
  at.location.pathname = "/o/r/pull/8";
  await at.tick(1500);
  assert.equal(at.byId("alter-panel"), null);
  assert.equal(at.byId("alter-buttons"), bar);
  assert.equal(at.timers.filter((t) => t && [1500, 60000].includes(t.ms)).length, 0);
});

test("a preview uses the comments of the review and never joins the conversation", async () => {
  const at = await open(PR, [pull]);
  await at.click("Review with Alter");
  await at.answer(json([]));
  await at.click("Preview comments");
  assert.equal(at.started().length, 1);
  assert.ok(at.byId("alter-cards"));
  assert.ok(at.byId("alter-panel-body").textContent.includes("The review has nothing to ask."));
  await at.click("Back");

  const prose = await open(PR, [pull]);
  await prose.click("Review with Alter");
  await prose.answer("Looks fine.");
  await prose.click("Preview comments");
  assert.equal(prose.started().at(-1).action, "preview");
  await prose.answer("📍 a.py:3\nShould we keep this?");
  const box = prose.byId("alter-cards").querySelector("textarea");
  assert.equal(box.value, "Should we keep this?");
  box.value = "Could we keep this?";
  box.fire("input");
  await prose.click("Back");
  await prose.click("Preview comments");
  assert.equal(prose.byId("alter-cards").querySelector("textarea").value, "Could we keep this?");
  await prose.click("Back");
  await prose.type("ok?");
  assert.deepEqual(prose.started().at(-1).turns, []);
});

test("a run that ends leaves an open preview alone", async () => {
  const at = await open(PR, [pull]);
  await at.click("Review with Alter");
  await at.answer(NEEDS);
  await at.click("Verify on bench");
  await at.click("Preview comments");
  const cards = at.byId("alter-cards");
  await at.answer("Verdict: READY");
  assert.equal(at.byId("alter-cards"), cards);
  await at.click("Comment");
  const post = at.sent.find((m) => m.type === "gh");
  assert.deepEqual([post.repo, post.num, post.event, post.head, post.comments], ["o/r", "7", "comment", "abc1234", [{ path: "a/b.py", line: 12, body: "Should we check this?" }]]);
  await at.click("Back");
  await at.type("next");
  assert.deepEqual(at.started().at(-1).turns, []);
});

test("an auto review is joined, saved and retried as a review", async () => {
  const at = await open(PR, [pull], { pr_active_runs: { "o/r#7": { panel: pull.key, action: "review", runId: "gone", connectionId: "c1", auto: true } } });
  at.runs.auto1 = { done: false, steps: [] };
  at.local.pr_active_runs = { "o/r#7": { panel: pull.key, action: "review", start: "review", runId: "auto1", connectionId: "c1", head: "abc", auto: true } };
  await at.tick(1500);
  assert.ok(at.byId("alter-panel-body").textContent.includes("Reconnected to a review in progress"));
  at.runs.auto1 = { done: true, error: "it broke" };
  await at.tick(1200);
  await at.click("Retry");
  assert.equal(at.started().at(-1).action, "review");
  assert.equal(at.started().at(-1).answer, "");
});

test("runs and answers from the version before are found again", async () => {
  const old = (label, runId = "r1") => ({ pr_active_runs: { "o/r#7": { key: "o/r#7", runId, connectionId: "c1", label } }, alter_reviews: { "o/r#7": { at: new Date().toISOString(), review: "old review", connectionId: "c1" } } });
  const rejoin = async (store) => {
    const at = await open(SITE + "/", [pull], store);
    at.runs.r1 = { done: true, text: "new text" };
    at.location.pathname = "/o/r/pull/7";
    await at.tick(1500);
    return at;
  };
  const review = await rejoin(old("review"));
  assert.equal(review.local.alter_reviews["o/r#7"].review, "new text");
  const unknown = await rejoin(old("Fix PR"));
  assert.ok(unknown.byId("alter-panel-body").textContent.includes("new text"));
  assert.equal(unknown.local.alter_reviews["o/r#7"].review, "old review");
  assert.deepEqual(unknown.local.pr_active_runs, {});

  const at = await open(TICKET, [ticket], { sup_answers: { "support.example.com/12/diagnose": { at: new Date().toISOString(), connectionId: "c2", transcript: [{ q: "Diagnose HD Ticket", a: "a bug" }, { q: "sure?", a: "```alter-write\n{}\n``` yes" }] } } });
  await at.click("Diagnose");
  assert.equal(at.started().length, 0);
  assert.ok(at.byId("alter-panel-body").textContent.includes("A change was proposed here."));
  await at.type("more");
  assert.deepEqual([at.started()[0].answer, at.started()[0].turns.length], ["a bug", 1]);
});

test("a panel from another plugin keeps its own stored runs", async () => {
  const other = { ...copy(pull), key: "other/pull", images: undefined, feedback: undefined };
  const at = await open(PR, [pull, other]);
  assert.equal(at.body.querySelectorAll(".alter-action-btn").length, 2);
  at.body.querySelectorAll(".alter-action-btn")[1].fire("click");
  await settle();
  assert.deepEqual(Object.keys(at.local.pr_active_runs), ["other/pull:o/r#7"]);
  assert.equal(at.byId("alter-wrong"), null);
});

test("pasted screenshots go with the question, six at most, only in a panel that takes them", async () => {
  const files = Array.from({ length: 7 }, (_, i) => ({ type: "image/png", name: String(i) }));
  const at = await open(PR, [pull]);
  await at.click("Review with Alter");
  await at.answer(NEEDS);
  at.byId("alter-ask").fire("paste", { clipboardData: { files } });
  await at.click("Send");
  assert.equal(at.started().at(-1).images.length, 6);
  assert.equal(at.started().at(-1).question, "See the attached screenshot.");
  await at.answer("ok");
  await at.type("next");
  assert.deepEqual(at.started().at(-1).images, []);
  const other = await open(PR, [{ ...copy(pull), images: undefined }]);
  await other.click("Review with Alter");
  other.byId("alter-ask").fire("paste", { clipboardData: { files } });
  assert.equal(other.body.querySelector("img"), null);
});

test("another page lets go of the run and a removed plugin loses its button", async () => {
  const at = await open(PR, [pull]);
  await at.click("Review with Alter");
  at.location.pathname = "/o/r/pull/8";
  await at.tick(1500);
  assert.equal(at.byId("alter-panel"), null);
  assert.equal(at.sent.some((m) => m.type === "cancel"), false);
  at.location.pathname = "/o/r/pull/7";
  await at.tick(1500);
  assert.ok(at.byId("alter-panel"));
  await at.answer(NEEDS);
  assert.equal(at.local.alter_reviews["o/r#7"].review, NEEDS);
  at.answers.panels = () => ({ ok: true, data: [] });
  await at.tick(60000);
  assert.equal(at.byId("alter-buttons").children.length, 0);
  at.answers.panels = () => ({ ok: false, error: "Alter is older.", old: true });
  await at.tick(60000);
  assert.ok(at.byId("alter-buttons").textContent.includes("Alter is older."));
  at.byId("alter-buttons").querySelector("button").fire("click");
  await at.tick(60000);
  assert.equal(at.byId("alter-buttons").children.length, 0);
});

test("a page without its buttons says which plugin brings them back", async () => {
  const missing = [{ name: "Frappe", text: "Update Frappe." }, { name: "Frappe Support", text: "Install Frappe Support." }];
  for (const [url, text] of [[PR, "Update Frappe."], [SITE + "/o/r/issues/5", "Install Frappe Support."], [TICKET, "Install Frappe Support."], [SITE + "/o/r", ""]]) {
    const at = await open(url, []);
    at.answers.panels = () => ({ ok: true, data: [], missing });
    await at.tick(60000);
    assert.equal(at.byId("alter-buttons").textContent.replace("×", ""), text, url);
  }
  const at = await open(PR, []);
  at.answers.panels = () => ({ ok: false, error: "Can't reach Alter. Is the app running?" });
  await at.tick(60000);
  assert.match(at.byId("alter-buttons").textContent, /Can't reach Alter/);
  at.answers.panels = () => ({ ok: true, data: [pull], missing: [] });
  await at.tick(60000);
  assert.equal(at.byId("alter-buttons").textContent, "Review with Alter");
  at.answers.panels = () => ({ ok: false, error: "Can't reach Alter. Is the app running?" });
  await at.tick(60000);
  assert.equal(at.byId("alter-buttons").textContent, "Review with Alter");
});

test("a closed notice stays closed on every page", async () => {
  const at = await open(PR, []);
  at.answers.panels = () => ({ ok: true, data: [], missing: [{ name: "Frappe", text: "Update Frappe." }, { name: "Frappe Support", text: "Install Frappe Support." }] });
  await at.tick(60000);
  for (const path of ["/o/r/pull/7", "/o/r/issues/5"]) {
    at.location.pathname = path;
    await at.tick(1500);
    at.byId("alter-buttons").querySelector("button").fire("click");
  }
  at.location.pathname = "/o/r/pull/8";
  await at.tick(1500);
  assert.equal(at.byId("alter-buttons").textContent, "");
});

test("a script from before the update leaves the buttons alone", async () => {
  const at = await open(PR, [pull]);
  const bar = at.byId("alter-buttons");
  at.byId("alter-actions").remove();
  await at.tick(1500);
  assert.equal(at.byId("alter-buttons"), bar);
  assert.equal(at.byId("alter-actions").children.length, 0);
});

test("a draft survives a round trip", () => {
  const context = vm.createContext({});
  for (const file of ["base.js", "shared.js", "review.js"]) vm.runInContext(source(file), context, { filename: file });
  const { extractDraft, parseDraft, draftFromJson } = context.ALTER.review;
  const draft = copy(parseDraft(extractDraft(json([{ path: "a.py", line: 3, body: "One\n\n```suggestion\nx = 1\n```" }], "Body"))));
  assert.deepEqual(draft, { body: "Body", comments: [{ path: "a.py", line: 3, body: "One\n\n```suggestion\nx = 1\n```" }] });
  assert.deepEqual(copy(parseDraft(draftFromJson(draft))), draft);
  assert.equal(extractDraft("**Draft comment:**\n> Please rename it.\n\nReview event: COMMENT"), "Please rename it.");
});

test("auto review loads the panels itself and runs the panel's action", async () => {
  const local = { models: { prReview: "c1" }, claudeModel: "" };
  const told = [];
  const session = {};
  const chrome = {
    runtime: { id: "x", getURL: (p) => p, onStartup: event, onInstalled: event, onMessage: event },
    alarms: { onAlarm: event, create() {} }, contextMenus: { onClicked: event }, notifications: { onClicked: event, create: (id, note) => told.push(note.message) },
    storage: { onChanged: event, session: { get: async (key) => ({ [key]: session[key] }), set: async (more) => void Object.assign(session, more) }, local: { get: async (keys) => Object.fromEntries([keys].flat().map((k) => [k, local[k]])), set: async (more) => void Object.assign(local, more) } },
  };
  const context = vm.createContext({ URL, chrome, importScripts() {}, crypto: { randomUUID: () => "run-1" } });
  for (const file of ["base.js", "background.js"]) vm.runInContext(source(file), context, { filename: file });
  const calls = [];
  const replies = {
    "/panels": { panels: [pull], missing: [], dropped: [] },
    "/review-requests": [{ owner: "o", repo: "r", num: 7, title: "t", url: PR, updated: new Date().toISOString() }],
    "/pr-reviewed": { open: true, head: "abc" },
    "/panel-run": { ok: true, runId: "run-1" },
  };
  context.bridge = async (path, opts = {}) => {
    calls.push([path, opts.body && JSON.parse(opts.body)]);
    return { ok: true, status: 200, body: replies[path] };
  };
  await context.autoReviewTick();
  assert.equal(local.panels.panels.length, 1);
  const [, run] = calls.find(([path]) => path === "/panel-run");
  assert.deepEqual(run, { key: pull.key, action: "auto", ref: "o/r#7", url: PR, connectionId: "c1", runId: "run-1" });
  assert.deepEqual([local.pr_active_runs["o/r#7"].action, local.pr_active_runs["o/r#7"].auto], ["review", true]);
  told.length = 0;
  replies["/panels"] = { panels: [] };
  local.pr_active_runs = {};
  local.auto_reviews = {};
  await context.autoReviewTick();
  await context.autoReviewTick();
  assert.deepEqual(local.pr_active_runs, {});
  assert.deepEqual(told, ["Install Frappe in Alter, Settings, Plugins to use auto review."]);
  context.bridge = async () => ({ ok: false, status: 404, body: { error: "not found" } });
  assert.equal((await context.loadPanels()).list.panels.length, 0);
});
