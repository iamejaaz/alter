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
