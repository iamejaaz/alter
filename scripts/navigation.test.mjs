import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

function load(name, globals = {}) {
  const source = readFileSync(new URL("../src/lib/" + name + ".ts", import.meta.url), "utf8");
  const result = {};
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  new Function("exports", ...Object.keys(globals), outputText)(result, ...Object.values(globals));
  return result;
}

const { chatContext, sidebarProject, sidebarShowsFolder } = load("chatProject");
const erp = { id: "erp", folder: "/erp" };
const other = { id: "other", folder: "/other" };

test("an unassigned destination never inherits the project filter or its folder", () => {
  assert.deepEqual(chatContext({}, null, erp.id, erp.folder), { projectId: undefined, folder: undefined });
  assert.deepEqual(chatContext({ folder: other.folder }, erp.id, erp.id, erp.folder), { projectId: undefined, folder: other.folder });
});

test("a handoff keeps its parent's project and a new chat uses its draft", () => {
  const parent = { projectId: erp.id, folder: erp.folder };
  assert.deepEqual(chatContext(parent, null, other.id, other.folder), parent);
  assert.deepEqual(chatContext(undefined, erp.id, null, erp.folder), parent);
});

test("folder groups and filters agree, explicit membership wins", () => {
  assert.equal(sidebarProject({ folder: erp.folder }, [erp, other]), erp);
  const detached = { projectId: null, folder: erp.folder };
  assert.equal(sidebarProject(detached, [erp, other]), undefined);
  assert.deepEqual(chatContext(detached, erp.id, erp.id, other.folder), detached);
  assert.equal(sidebarProject({ projectId: other.id, folder: erp.folder }, [erp, other]), other);
});

test("only suppress a folder already represented by the project or folder group", () => {
  const chat = { projectId: erp.id, folder: erp.folder };
  const shown = (c, filter = null) => sidebarShowsFolder(c, [erp, other], filter, c.folder);
  assert.equal(shown(chat), true);
  assert.equal(shown({ folder: "/unlisted" }), true);
  assert.equal(shown({ ...chat, folder: "/different" }), false);
  assert.equal(shown({ ...chat, pinned: true }), false);
  assert.equal(shown({ ...chat, routineId: "daily" }), false);
  assert.equal(shown({ ...chat, pinned: true }, erp.id), true);
});

test("text size restores on launch, respects limits and resets", () => {
  let saved = "18";
  const document = { documentElement: { style: {} } };
  const localStorage = { getItem: () => saved, setItem: (_, value) => { saved = value; } };
  const { textSize, sizeShortcut } = load("textSize", { document, localStorage });
  assert.equal(textSize(), 18);
  const press = (key) => sizeShortcut({ key, metaKey: true, preventDefault() {} });
  press("+");
  press("=");
  assert.equal(saved, "20");
  assert.equal(document.documentElement.style.fontSize, "20px");
  for (let i = 0; i < 5; i++) press("-");
  assert.equal(textSize(), 14);
  press("0");
  assert.equal(saved, "16");
  assert.equal(sizeShortcut({ key: "+" }), false);
});

const bridgeStore = load("store", { require: () => ({}), window: { addEventListener() {} } });
const { bridgeChats } = load("agentBridge", { require: () => bridgeStore });
const localConnections = [
  { id: "api", baseUrl: "claude-code://local", apiKey: "fixture" },
  { id: "cc", baseUrl: "claude-code://local", model: "claude-code" },
  { id: "cx", baseUrl: "codex://local", model: "codex" },
];

test("bridge pairs local connections with one task and a separate room per pair", () => {
  const settings = { connections: localConnections, mode: "ask" };
  const task = "Review ListView. ".repeat(12);
  const [lead, reviewer] = bridgeChats(settings, task, "/project", "proj");
  assert.equal(lead.connectionId, "cx");
  assert.equal(reviewer.connectionId, "cc");
  assert.equal(lead.bridge.other, reviewer.id);
  assert.equal(reviewer.bridge.other, lead.id);
  assert.equal(lead.bridge.room, reviewer.bridge.room);
  assert.notEqual(lead.bridge.room, bridgeChats(settings, task)[0].bridge.room);
  for (const chat of [lead, reviewer]) {
    assert.equal(chat.folder, "/project");
    assert.equal(chat.projectId, "proj");
    assert.equal(chat.queue[0].display, task);
    assert.ok(chat.queue[0].text.endsWith(task));
  }
});

test("bridge rejects missing local accounts and tool-free modes", () => {
  for (const mode of ["plan", "chat"]) assert.throws(() => bridgeChats({ connections: localConnections, mode }, "review"));
  assert.throws(() => bridgeChats({ connections: localConnections.filter(c => c.id !== "cc") }, "review"));
});

test("late bridge messages wake each side once per sequence within a bounded exchange", () => {
  const { bridgePair, bridgeFollowUp, startBridgeRound } = load("agentBridge", { require: () => bridgeStore });
  const settings = { connections: localConnections, mode: "ask" };
  const chats = bridgeChats(settings, "Review the change").map(c => ({ ...c, queue: undefined }));
  const room = chats[0].bridge.room;
  const pair = bridgePair(chats, settings, room);
  const round = startBridgeRound(undefined, 10);
  assert.equal(startBridgeRound(round, 11), round);
  assert.equal(bridgeFollowUp(pair, round, [null, null]), undefined);
  const review = bridgeFollowUp(pair, round, [3, null]);
  assert.equal(review.targetConvId, chats[1].id);
  assert.equal(review.hidden, true);
  assert.match(review.text, /after 2 /);
  round.resumed.set(review.targetConvId, review.seq);
  round.remaining--;
  assert.equal(bridgeFollowUp(pair, round, [3, null]), undefined);
  const lead = bridgeFollowUp(pair, round, [3, 4]);
  assert.equal(lead.targetConvId, chats[0].id);
  assert.match(lead.text, /after 3 /);
  round.resumed.set(lead.targetConvId, lead.seq);
  round.remaining--;
  assert.equal(bridgeFollowUp(pair, round, [3, 4]), undefined);
  const secondReview = bridgeFollowUp(pair, round, [5, 6]);
  assert.equal(secondReview.targetConvId, chats[1].id);
  assert.match(secondReview.text, /after 4 /);
  round.resumed.set(secondReview.targetConvId, secondReview.seq);
  round.remaining--;
  const secondLead = bridgeFollowUp(pair, round, [5, 6]);
  assert.equal(secondLead.targetConvId, chats[0].id);
  assert.match(secondLead.text, /after 5 /);
  round.resumed.set(secondLead.targetConvId, secondLead.seq);
  round.remaining--;
  assert.equal(bridgeFollowUp(pair, round, [7, 8]), undefined);
  const queued = startBridgeRound(round, 20);
  assert.equal(queued.since, 20);
  assert.equal(bridgeFollowUp(pair, queued, [null, 6]).targetConvId, chats[0].id);
  assert.equal(bridgePair(chats.map(c => ({ ...c, mode: "plan" })), settings, room), undefined);
  assert.equal(bridgePair(chats.slice(1), settings, room), undefined);
  assert.equal(bridgePair([{...chats[0], connectionId: "api"}, chats[1]], settings, room), undefined);
  assert.equal(bridgePair([{...chats[0], queue: [{ text: "waiting" }]}, chats[1]], settings, room), undefined);
});

test("a slash command is found by any part of its name, closest first", () => {
  const { matchCommands } = load("slashMatch");
  const find = (typed, anywhere) => matchCommands(["/code-review", "/frappe-support-diagnosis", "/support-ticket", "/web-fetch", "/ask", "/ask-more"].map(cmd => ({ cmd })), typed, anywhere).map(c => c.cmd);
  assert.deepEqual(find("/su"), ["/support-ticket", "/frappe-support-diagnosis"]);
  assert.deepEqual(find("/Support-D"), ["/frappe-support-diagnosis"]);
  assert.deepEqual(find("/ask"), ["/ask", "/ask-more"]);
  assert.deepEqual(find("/port"), ["/frappe-support-diagnosis", "/support-ticket"]);
  assert.deepEqual(find("/etc"), ["/web-fetch"]);
  assert.deepEqual(find("/etc", false), []);
  assert.deepEqual(find("/su", false), ["/support-ticket", "/frappe-support-diagnosis"]);
  assert.equal(find("/").length, 6);
});

test("a handoff name finds one model, and an unclear one finds none or several", () => {
  const { handoffModels, findHandoff, handoffQuery } = load("handoffModel", { require: () => bridgeStore });
  const connections = [
    { id: "a", name: "Claude Code", baseUrl: "claude-code://local", model: "claude-code" },
    { id: "b", name: "Codex", baseUrl: "codex://local", model: "codex" },
    { id: "c", name: "My API", baseUrl: "https://api.example.com/v1", model: "sample/large" },
    { id: "d", name: "my-api", baseUrl: "https://api.example.com/v2", model: "small" },
  ];
  const options = { a: [["claude-code", "Default"], ["claude-opus-5-5", "Opus 5.5"]], b: [["codex", "Default"], ["gpt-sample", "Sample"]], c: [["sample/large", "Large"]], d: [["small", "small"]] };
  const models = handoffModels(connections, new Map(connections.map(c => [c.id, c.name])), c => options[c.id].map(([value, label]) => ({ value, label })));
  assert.equal(new Set(models.map(m => m.name)).size, models.length);
  for (const m of models) assert.equal(findHandoff(models, m.name), m);
  assert.equal(findHandoff(models, "codex").model, "codex");
  assert.equal(findHandoff(models, "opus").model, "claude-opus-5-5");
  assert.deepEqual([findHandoff(models, "my-api").connection.id, findHandoff(models, "my-api-2").connection.id], ["c", "d"]);
  assert.equal(findHandoff(models, "c").length, 2);
  assert.equal(findHandoff(models, "src/app.ts").length, 0);
  assert.equal(handoffQuery("/handoff @co", 12), "co");
  assert.equal(handoffQuery("/handoff fix @co", 16), undefined);
});
