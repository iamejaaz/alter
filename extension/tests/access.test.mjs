import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { fakeChrome, getURL, id, source, startWorker } from "./harness/worker.mjs";

const panels = { panels: [{ key: "example/panel", sites: ["https://www.example.com"], path: "/{page}", start: [{ id: "read", label: "Read this" }] }], dropped: [] };
const page = (more = {}) => ({ id, frameId: 0, url: "https://www.example.com/a", tab: { id: 3, windowId: 1 }, ...more });
const start = () => startWorker({ chrome: fakeChrome({ local: { panels } }) });

test("the worker limits storage before anything else", () => {
  const { chrome } = start();
  assert.deepEqual(chrome.storage.local.calls.map((x) => x.accessLevel), ["TRUSTED_CONTEXTS"]);
  assert.match(source("background.js").split("\n")[0], /storage\.local\.setAccessLevel\(\{ accessLevel: "TRUSTED_CONTEXTS" \}\)/);
});

test("a page may only ask for its buttons and press one", async () => {
  const { send, context, panel } = start();
  const types = ["panel-share", "panel-site", "pair", "pair-state", "pair-end", "update", "run", "open-options"];
  for (const type of types) assert.equal((await send({ type, chat: "c", read: true }, page())).ok, false, type);
  assert.equal((await send({ type: "buttons" }, page())).panels.length, 1);
  assert.equal((await send({ type: "buttons" }, page({ frameId: 4 }))).ok, false);
  assert.equal((await send({ type: "buttons" }, page({ url: "https://example.org/a" }))).ok, false);
  assert.equal((await send({ type: "buttons" }, page({ origin: "null" }))).ok, false);
  assert.equal((await send({ type: "buttons" }, page({ id: "other" }))).ok, false);
  assert.equal(await context.permitted({ type: "panel-share" }, panel), true);
  assert.equal(await context.permitted({ type: "update" }, { id, url: getURL("options.html#welcome") }), true);
  assert.equal(await context.permitted({ type: "buttons" }, panel), false);
});

test("the extra window counts as the panel, not as a page", async () => {
  const { context, send, run } = start();
  const extra = { id, url: getURL("panel.html#window=1"), frameId: 0, tab: { id: 9, windowId: 5 } };
  assert.equal(await context.permitted({ type: "panel-share" }, extra), true);
  await run("tabsReady");
  run("chats.one = {}");
  await send({ type: "tabs-stop", chat: "one" }, extra);
  await run("tabsReady");
  assert.equal(run("chats.one.stopped != null"), true);
});

test("Stop from a page names no chat", async () => {
  const { send, run } = start();
  await run("tabsReady");
  run('chats.other = { last: 77 }; chats.mine = { last: 3 }');
  await send({ type: "tabs-stop", chat: "other" }, page());
  await run("tabsReady");
  assert.equal(run("chats.other.stopped"), undefined);
  assert.ok(run("chats.mine.stopped"));
});

test("only the panel page gets a port", () => {
  const { port, run } = start();
  for (const sender of [{ url: getURL("options.html") }, { url: "https://www.example.com/panel.html" }, { id: "other" }]) assert.equal(port({}, sender).closed, true);
  assert.equal(run("views.size"), 0);
  assert.equal(port().closed, false);
  assert.equal(port({ extra: true }, { url: getURL("panel.html#window=1"), tab: { id: 9, windowId: 5 } }).closed, false);
});

test("pages cannot reach the panel", () => {
  const files = ["panel.js", "talk.js", "link.js", "bridge.js", "base.js", "choice.js"];
  for (const file of files) assert.doesNotMatch(source(file), /runtime\.onMessage/, file);
  const manifest = JSON.parse(source("manifest.json"));
  assert.doesNotMatch(JSON.stringify(manifest.web_accessible_resources || []), /panel/);
  assert.deepEqual(manifest.content_scripts.map((one) => one.js), [["acting.js"]]);
  for (const file of ["acting.js", "base.js", "buttons.js"]) assert.doesNotMatch(source(file), /storage\./, file);
});

test("a button gets one answer and opens the panel with the page's own address", async () => {
  const { chrome, send, run, port } = start();
  const panel = port();
  assert.equal(await send({ type: "button", key: "example/panel", action: "read", origin: "https://example.org" }, page({ tab: { id: 3, windowId: 1, url: "https://www.example.com/b?x=1#y" } })), undefined);
  await new Promise((res) => setTimeout(res, 50));
  const starts = panel.got.filter((m) => m.type === "start");
  assert.deepEqual({ ...starts[0] }, { type: "start", key: "example/panel", action: "read", tabId: 3, origin: "https://www.example.com", path: "/b" });
  assert.equal(starts.length, 1);
  await send({ type: "button", key: "example/panel", action: "read" }, page({ url: "https://example.org/a" }));
  await send({ type: "button", key: "example/panel", action: "read" }, page({ tab: { id: 3, windowId: 1, url: "https://example.org/a" } }));
  await send({ type: "button", key: "example/panel", action: "other" }, page());
  await send({ type: "button", key: "example/panel", action: "read" }, page({ frameId: 2 }));
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(panel.got.filter((m) => m.type === "start").length, 1);
  assert.equal(run("panelOpen()"), true);
  assert.equal(chrome.names().includes("windows.create"), false);
});

test("actions ignore clicks that a script made", () => {
  let fired = 0;
  const context = vm.createContext({});
  vm.runInContext(source("base.js"), context);
  const button = new EventTarget();
  context.ALTER.onAction(button, "click", () => fired++);
  button.dispatchEvent(new Event("click"));
  assert.equal(fired, 0);
  let handler;
  context.ALTER.onAction({ addEventListener: (_, go) => (handler = go) }, "click", () => fired++);
  handler({ isTrusted: true });
  assert.equal(fired, 1);
});
