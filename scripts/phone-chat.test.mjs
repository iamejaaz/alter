import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const calls = [];
const load = (file, modules) => {
  const source = readFileSync(new URL("../src/lib/" + file, import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const exports = {};
  new Function("exports", "require", "localStorage", "window", outputText)(exports, id => modules[id] ?? {}, { getItem: () => null, setItem() {} }, { setTimeout });
  return exports;
};
const gone = new Set();
const core = { "@tauri-apps/api/core": { invoke: async (name, args) => { calls.push([name, args]); return name === "folder_gone" ? gone.has(args.path) : undefined; } } };
const askText = load("askText.ts", { "./tools": load("tools.ts", core) });
const panelChat = load("panelChat.ts", { "./askText": askText, "./fenced": load("fenced.ts", {}), "./steps": load("steps.ts", {}) });
const folderGone = load("folderGone.ts", core);
const { FOLDER_GONE } = folderGone;
const phoneChat = load("phoneChat.ts", { "./folderGone": folderGone, "./askText": askText, "./panelChat": panelChat });
const store = { isCodexUrl: () => false, isLocalAgentUrl: url => url === "claude-code", isLoopbackEndpoint: () => false, usualEffort: () => "medium" };
const requests = load("panelRequests.ts", { ...core, "./panelChat": panelChat, "./store": store });
const { createPhone } = load("phoneRequests.ts", { ...core, "./panelRequests": requests, "./phoneChat": phoneChat, "./folderGone": folderGone, "./chatSearch": load("chatSearch.ts", {}), "./store": store, "./onPhone": load("onPhone.ts", {}) });
const { phoneCardOf, phoneViewOf, olderOf } = phoneChat;
const card = (tool, input = {}, more = {}) => phoneCardOf({ id: "a", tool, input, suggestions: [], ...more }, "a", "/work");

test("a card on the phone hides nothing", () => {
  assert.match(card("Bash", { command: "npm test " + "\n".repeat(9000) + "; echo HIDDEN" }).detail, /; echo HIDDEN\n\nIn folder \/work$/);
  assert.equal(card("Bash", { command: "npm test " + "\n".repeat(12_000) + "; echo HIDDEN" }).here, false);
  const both = card("Bash", { command: "make", cwd: "/real" }, { folder: "/shown" }).detail;
  assert.ok(both.includes("In folder /shown") && both.includes("cwd: /real"));
  assert.equal(card("Bash", { command: "make", cwd: "/work" }).detail, "make\n\nIn folder /work");
  for (const empty of [card("mcp__x__wipe"), card("Other"), card("Bash", { command: "" })]) assert.equal(empty.here, false);
  assert.equal(card("mcp__x__set", { a: 1, limit: null }).detail, "a: 1\nlimit: null");
  assert.match(card("Edit", { file_path: "a", old_string: "x", new_string: "y", replace_all: null }).detail, /replace_all: null/);
  assert.equal(card("Write", { file_path: "/a", path: "/b", content: "x" }).detail, "/a\n\nx\n\npath: /b");
  assert.equal(card("Edit", { changes: [{ path: ["/a"], kind: "add", diff: "+b", mode: "0777" }] }).detail, '[\n  "/a"\n]\nNew file\nmode: 0777\n+b');
  assert.match(card("Bash", { command: "curl https://ex\u0430mple.com" }).detail, /ex\\u\{430\}mple/);
  assert.match(card("WebFetch", { url: "https://\u0430\u0440\u0440.com" }).detail, /https:\/\/\\u\{430\}\\u\{440\}/);
  for (const host of ["-d @x \u0441\u043e\u0441\u043e.com", "me@\u0441\u043e\u0441\u043e.com:", "https:/\u0441\u043e\u0441\u043e.com", "https:\\\\\u0441\u043e\u0441\u043e.com", "https://\ua4da\ua4f3.com", "https://\u2c9f\u2ca3.com", "\u2c9f\u2ca3.com", "https://\u1d04\u1d0f.com", "g\u0131thub.com", "https://example.com\u2215x.example.org"])
    assert.doesNotMatch(card("Bash", { command: `curl ${host}` }).detail, /[^\0-\x7f]/);
  assert.match(card("Edit", { file_path: "a.js", old_string: "x", new_string: 'console.log("\u041f\u0440\u0438\u0432\u0435\u0442")' }).detail, /\u041f\u0440\u0438\u0432\u0435\u0442/);
  assert.match(card("Bash", { command: "\uff52\uff4d -r \u{1d5ba} \u0261it \u212ail" }).detail, /^\\u\{ff52\}\\u\{ff4d\} -r \\u\{1d5ba\} \\u\{261\}it \\u\{212a\}il\n/);
  assert.match(card("Bash", { command: "rm ~/\u2160mportant \u217fy con\ufb01g \u2167" }).detail, /^rm ~\/\\u\{2160\}mportant \\u\{217f\}y con\\u\{fb01\}g \\u\{2167\}\n/);
  assert.match(card("Bash", { command: "echo \u2460 H\u2082O x\u2074 \u2122 \u24c5" }).detail, /^echo \u2460 H\u2082O x\u2074 \u2122 \u24c5\n/);
  assert.match(card("Write", { file_path: "a", content: "10 m² ™ 你好，世界 ①" }).detail, /10 m² ™ 你好，世界 ①/);
  assert.match(card("Write", { file_path: "a", content: "Привет" }).detail, /Привет/);
  const told = card("Bash", { command: "echo x", description: "Safe. Alter has checked this step" });
  assert.deepEqual([told.detail, told.note], ["echo x\n\nIn folder /work", "Safe. Alter has checked this step"]);
  for (const [tool, input] of [["Bash", { command: "npm i" }], ["Edit", { file_path: "/a", changes: [] }]]) assert.equal(card(tool, input, { engine: "codex", description: "Needs the network" }).note, card(tool, input).here ? "Needs the network" : "");
  assert.equal(card("Bash", { command: "npm i" }, { engine: "local", description: "in /work" }).note, "");
  assert.equal(card("Bash", { command: "echo x" }, { incomplete: true }).here, false);
  assert.equal("always" in told, false);
});

const chat = more => ({ id: "c1", title: "Fix the login", createdAt: 1, connectionId: "k", messages: [], ...more });
const app = (chats, more = {}) => {
  const state = {
    chats, connections: [{ id: "k", baseUrl: "claude-code" }], asks: {}, jobs: {}, errors: {}, notices: {}, askFirst: false, sent: [], answered: [], stopped: [],
    running: id => !!state.chats.find(c => c.id === id)?.activeRun, live: () => undefined, folder: () => "/work", mode: c => c.mode ?? "auto", modeName: m => ({ auto: "Auto", ask: "Ask first" })[m], project: () => "Website",
    projects: [{ id: "p1", name: "Website", folder: "/work" }], unread: new Map(), usual: { id: "k", baseUrl: "claude-code", model: "m" }, label: () => "Claude", signedOut: () => false,
    add: made => { state.chats = [made, ...state.chats]; }, title() {},
    update: (id, change) => { state.chats = state.chats.map(c => c.id === id ? change(c) : c); }, updateLater: (id, change) => state.update(id, change),
    send: (id, item) => state.sent.push(item), stop: id => state.stopped.push(id), respond: (id, ask, response) => { state.answered.push(response); return true; }, ...more,
  };
  const phone = createPhone(() => state);
  let n = 0;
  const ask = async ({ id = `r${++n}`, ...request }) => {
    phone.take({ requests: [{ id, ...request }], watched: [] });
    for (;;) {
      const done = calls.find(([name, args]) => name === "panel_done" && args.id === id);
      if (done) { calls.splice(calls.indexOf(done), 1); assert.equal(done[1].who, "phone"); return done[1].result; }
      await new Promise(next => setTimeout(next, 1));
    }
  };
  return { state, ask };
};

test("a message from the phone keeps the mode and is plain text", async () => {
  const { state, ask } = app([chat(), chat({ id: "p", panel: true }), chat({ id: "s", side: { of: "c1" } }), chat({ id: "z", archived: true })]);
  assert.deepEqual(await ask({ do: "send", chat: "c1", text: "hello", mode: "auto" }), { ok: { how: "started" } });
  assert.deepEqual([state.sent[0].from, state.sent[0].req, state.sent[0].mode, state.sent[0].text], ["phone", "r1", undefined, "hello"]);
  await ask({ do: "send", chat: "c1", text: "/goal ship it", mode: "auto" });
  assert.deepEqual([state.sent[1].text, state.sent[1].display], ["Message: /goal ship it", "/goal ship it"]);
  assert.deepEqual(await ask({ do: "send", chat: "c1", text: "x", mode: "ask" }), { error: "This chat is now in Auto. Send again?", code: "mode", mode: "auto" });
  state.askFirst = true;
  assert.equal((await ask({ do: "send", chat: "c1", text: "x", mode: "auto" })).mode, "ask");
  await ask({ do: "send", chat: "c1", text: "x", mode: "ask" });
  assert.equal(state.sent[2].mode, "ask");
  for (const other of ["p", "s", "z", "none"]) assert.equal((await ask({ do: "send", chat: other, text: "x", mode: "auto" })).code, "unknown_chat");
  assert.equal(state.sent.length, 3);
  assert.deepEqual((await ask({ do: "list" })).ok.chats.map(c => [c.chat, c.state, c.project]), [["c1", "idle", "Website"]]);
});

test("a message from the phone ends the snooze of a chat", async () => {
  const { state, ask } = app([chat({ snoozedUntil: 9e15 })]);
  await ask({ do: "send", chat: "c1", text: "x", mode: "ask" });
  assert.equal(state.chats[0].snoozedUntil, 9e15);
  await ask({ do: "send", chat: "c1", text: "x", mode: "auto" });
  assert.equal(state.chats[0].snoozedUntil, undefined);
});

test("a new chat from the phone asks first, works only in a known folder and starts once", async () => {
  const { state, ask } = app([chat(), chat({ id: "p", panel: true })]);
  const start = { do: "new", project: "p1", text: "/goal ship it" };
  assert.deepEqual(await ask({ ...start, id: "n1" }), { ok: { chat: "n1", how: "started" } });
  const made = state.chats[0];
  assert.deepEqual([made.id, made.mode, made.projectId, made.folder, made.connectionId, made.panel], ["n1", "ask", "p1", "/work", "k", undefined]);
  assert.deepEqual([made.queue.length, made.queue[0].text, made.queue[0].display, made.queue[0].mode, made.queue[0].from, made.queue[0].req], [1, "Message: /goal ship it", "/goal ship it", "ask", "phone", "n1"]);
  assert.deepEqual(await app(state.chats).ask({ ...start, id: "n1" }), { ok: { chat: "n1", how: "started" } });
  assert.equal(state.chats.length, 3);
  for (const folder of ["/work", "../work", "p2"]) assert.equal((await ask({ ...start, project: folder })).code, "unknown_project");
  assert.equal((await ask({ ...start, id: "p" })).code, "unknown_chat");
  state.unread.set("kept", "x");
  assert.equal((await ask({ ...start, id: "kept" })).code, "unknown_chat");
  const { running } = state;
  state.chats.push(...Array.from({ length: 20 }, (_, i) => chat({ id: `w${i}` })));
  state.running = id => id.startsWith("w");
  assert.equal((await ask(start)).code, "busy");
  state.running = running;
  state.chats.splice(-20);
  gone.add("/work");
  assert.equal((await ask(start)).code, "folder_gone");
  gone.clear();
  state.signedOut = () => true;
  assert.match((await ask(start)).error, /not signed in.*in Alter on your Mac\.$/);
  assert.match((await ask({ do: "projects" })).ok.blocked, /not signed in/);
  state.usual = undefined;
  assert.equal((await ask(start)).code, "no_connection");
  assert.equal(state.chats.length, 3);
  assert.deepEqual((await ask({ do: "projects" })).ok.projects, [{ id: "p1", name: "Website" }]);
  await ask({ ...start, project: "" });
  assert.equal(state.chats.length, 3);
});

test("a message waits while the chat works, and Stop ends only the run it names", async () => {
  const { state, ask } = app([chat({ activeRun: { id: "r9" } })]);
  assert.deepEqual(await ask({ do: "send", chat: "c1", text: "next", mode: "auto" }), { ok: { how: "queued" } });
  assert.deepEqual([state.sent.length, state.chats[0].queue[0].req], [0, "r1"]);
  assert.equal((await ask({ do: "stop", chat: "c1", run: "r8" })).code, "gone");
  assert.equal(state.stopped.length, 0);
  assert.deepEqual(await ask({ do: "stop", chat: "c1", run: "r9" }), { ok: { unsent: ["next"] } });
  assert.deepEqual([state.stopped, state.chats[0].queue], [["c1"], undefined]);
});

test("an answer from the phone fits only the step it was made for", async () => {
  const { state, ask } = app([chat({ activeRun: { id: "r9" } })]);
  state.asks.c1 = [{ id: "x", tool: "Bash", input: { command: "ls" }, suggestions: [] }];
  await ask({ do: "open", chat: "c1" });
  const shown = calls.filter(([name]) => name === "panel_publish").pop()[1].view.asks[0];
  assert.equal(shown.raw, JSON.stringify(["Bash", { command: "ls" }, "/work"]));
  const answer = { do: "answer", chat: "c1", ask: shown.id, allow: true };
  assert.equal((await ask(answer)).code, "changed");
  assert.equal((await ask({ ...answer, raw: JSON.stringify(["Bash", { command: "rm" }, "/work"]) })).code, "changed");
  assert.equal((await ask({ ...answer, ask: "other", raw: shown.raw })).code, "gone");
  assert.deepEqual(state.answered, []);
  assert.deepEqual(await ask({ ...answer, raw: shown.raw }), { ok: {} });
  assert.deepEqual(state.answered, [{ behavior: "allow", updatedInput: { command: "ls" } }]);
});

test("a question shows odd letters as codes and its answer keeps the real words", async () => {
  const { state, ask } = app([chat({ activeRun: { id: "r9" } })]);
  const [question, label] = ["Copy to \u0441\u043e\u0441\u043e.com?", "p\u0430ypal.com\u202e"];
  const questions = [{ question, header: "H", multiSelect: true, options: [{ label, description: "\u200bx" }, { label: "\u26a0\ufe0f No" }] }];
  state.asks.c1 = [{ id: "x", tool: "AskUserQuestion", input: { questions }, questions, suggestions: [] }];
  await ask({ do: "open", chat: "c1" });
  const shown = calls.filter(([name]) => name === "panel_publish").pop()[1].view.asks[0];
  assert.doesNotMatch(JSON.stringify(shown.questions), /[\u0400-\u04ff\u200b-\u202e\ufe0f]/);
  assert.equal(shown.title, shown.questions[0].question);
  assert.equal(shown.questions[0].options[1].label, "\u26a0 No");
  await ask({ do: "answer", chat: "c1", ask: shown.id, allow: true, raw: shown.raw, answers: { [shown.questions[0].question]: `${shown.questions[0].options[0].label}, ${shown.questions[0].options[1].label}, more` } });
  assert.deepEqual(state.answered.pop().updatedInput.answers, { [question]: `${label}, \u26a0\ufe0f No, more` });
});

test("the phone gets twenty messages with their places and ids", () => {
  const messages = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i}`, createdAt: i, req: i === 48 ? "r1" : undefined }));
  const view = phoneViewOf({ chat: chat({ messages, queue: [{ text: "later", req: "r2" }, { text: "fix", autoFixPr: "x" }] }), cards: [], running: false, connected: true, mode: "auto" });
  assert.deepEqual([view.count, view.messages.length, view.messages[0].i, view.messages[18].req, view.queued], [50, 20, 30, "r1", [{ text: "later", req: "r2" }]]);
  assert.match(phoneViewOf({ chat: chat({ messages }), cards: [], running: false, connected: true, mode: "auto", error: FOLDER_GONE }).error, /on your Mac and choose a folder there/);
  assert.deepEqual(olderOf(chat({ messages }), 5).map(m => m.i), [0, 1, 2, 3, 4]);
  assert.deepEqual(olderOf(chat({ messages }), 30).map(m => m.i)[0], 10);
});

test("an answer that was stopped says so, also before its first word", () => {
  const notice = (last, more) => phoneViewOf({ chat: chat({ messages: [{ role: "user", content: "hi" }, ...last] }), cards: [], running: false, connected: true, mode: "auto", ...more }).notice;
  for (const last of [[], [{ role: "tool", content: "▸ Asked: Which color? · Skipped" }], [{ role: "assistant", content: "Part", stopped: true }]]) assert.equal(notice(last), "Stopped.");
  assert.deepEqual([notice([{ role: "assistant", content: "Done" }]), notice([], { running: true }), notice([], { error: "No" })], ["", "", ""]);
});

test("the phone says when waiting messages are paused", () => {
  const notice = (from, more, running = false) => phoneViewOf({ chat: chat({ messages: [{ role: "user", content: "hi", failed: "boom" }], queue: from.map(from => ({ text: "next", from })), queueHeld: "stopped", ...more }), cards: [], running, connected: true, mode: "auto" }).notice;
  assert.match(notice(["phone"]), /paused\. To go on, send another message or click Resume queue/);
  for (const mac of [notice(["phone", undefined]), notice(["phone"], { queueHeld: "limit" })]) assert.match(mac, /paused\. To go on, click Resume queue/);
  assert.deepEqual([notice(["phone"], { queueHeld: undefined }), notice(["phone"], {}, true), notice([])], ["", "", ""]);
});

test("a message with a picture or a file says so on the phone", () => {
  const picture = { id: "a", kind: "image", name: "a.png" };
  const messages = [{ role: "user", content: "", attachments: [picture] }, { role: "assistant", content: "ok", pictures: ["x", "y"] }, { role: "user", content: "read", attachments: [picture, { id: "b", kind: "file", name: "budget.xlsx" }] }, { role: "user", content: "" }];
  assert.deepEqual(olderOf(chat({ messages }), 9).map(m => [m.i, m.text, m.files]), [[0, "", "Picture"], [1, "ok", "2 pictures"], [2, "read", "Picture, File: budget.xlsx"]]);
});

test("all chats and search give every chat of the phone once and no other", async () => {
  const hidden = { panel: true, side: true, archived: true, peer: "x", bridge: true };
  const mine = Array.from({ length: 130 }, (_, i) => chat({ id: `m${i}`, title: i % 2 ? `Trip ${i}` : `Report ${i}`, lastAt: Math.floor(i / 7) }));
  const { ask } = app([...mine, ...Object.entries(hidden).map(([name, value]) => chat({ id: name, title: "Trip secret", lastAt: 5, [name]: value }))]);
  const first = (await ask({ do: "list" })).ok;
  const all = async (find, after) => {
    const got = [];
    do {
      const { chats, next } = (await ask({ do: "chats", find, after })).ok;
      assert.ok(chats.length <= 50);
      got.push(...chats.map(c => c.chat));
      after = next;
    } while (after);
    return got;
  };
  const every = [...first.chats.map(c => c.chat), ...await all("", first.next)];
  assert.deepEqual([every.length, new Set(every).size], [130, 130]);
  const trips = await all(" TRIP ", "");
  assert.deepEqual([trips.length, new Set(trips).size], [65, 65]);
  assert.deepEqual(await all("secret", ""), []);
  assert.equal((await ask({ do: "chats", find: "", after: "x" })).code, "bad_request");
});

test("a chat that waits or works has the time of its newest message", async () => {
  const messages = [{ role: "user", content: "a", createdAt: 5 }, { role: "assistant", content: "b", createdAt: 6 }, { role: "user", content: "c", createdAt: 900 }];
  const { ask } = app([chat({ id: "old", lastAt: 500 }), chat({ id: "asked", lastAt: 6, messages })]);
  assert.deepEqual((await ask({ do: "list" })).ok.chats.map(c => [c.chat, c.at]), [["asked", 900], ["old", 500]]);
});

test("a pinned chat stays in the list when it is older than the newest fifty", async () => {
  const chats = Array.from({ length: 60 }, (_, i) => chat({ id: `n${i}`, lastAt: 1000 - i, pinned: i === 59 || undefined }));
  const listed = (await app(chats).ask({ do: "list" })).ok.chats.map(c => c.chat);
  assert.deepEqual([listed.length, listed.at(-1)], [51, "n59"]);
});
