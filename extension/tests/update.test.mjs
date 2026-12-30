import assert from "node:assert/strict";
import test from "node:test";
import { fakeAlter } from "./harness/fake-alter.mjs";
import { fakeChrome, id, startWorker, until } from "./harness/worker.mjs";

const panels = { panels: [{ key: "example/panel", sites: ["https://example.com"], path: "/{page}", start: [{ id: "read", label: "Read this" }] }], dropped: [] };
const old = {
  token: "kept", browserId: "kept", tabOrigins: ["https://example.com"], reloadedAt: 5, panels,
  models: {}, claudeModel: "x", grammarEverywhere: true, autoReview: true, autoReviewSince: 1, auto_reviews: {}, helpdeskSite: "https://help.example.com", alter_reviews: {}, sup_answers: {}, pr_active_runs: {}, sup_active_runs: {},
};

test("settings of the last version are cleaned up once", async () => {
  const local = structuredClone(old);
  const chrome = fakeChrome({ local });
  for (const name of ["alter-auto-review", "alter-auto-poll", "alter-auto-replies"]) chrome.alarms.create(name, {});
  await chrome.scripting.registerContentScripts([{ id: "alter-helpdesk", matches: [] }]);
  let { run } = startWorker({ chrome });
  chrome.runtime.onInstalled.fire({ reason: "update" });
  await run("cleaned");
  await run("tabsReady");
  assert.deepEqual(Object.keys(local).sort(), ["browserId", "notices", "panels", "reloadedAt", "tabOrigins", "token"]);
  assert.deepEqual([local.token, local.browserId, local.tabOrigins], ["kept", "kept", ["https://example.com"]]);
  const notices = ["Auto review was removed. You can make a routine in Alter for it.", "Set your helpdesk site in Alter, Settings, Plugins, Frappe Support."];
  assert.deepEqual(local.notices, notices);
  assert.deepEqual(chrome.log.filter(([name]) => name === "alarms.clear").map(([, name]) => name), ["alter-auto-review", "alter-auto-poll", "alter-auto-replies"]);
  assert.deepEqual(JSON.parse(JSON.stringify(chrome.scripts().map((s) => [s.id, s.matches, s.js, s.persistAcrossSessions]))), [["alter-panels", ["https://example.com/*"], ["base.js", "buttons.js"], true]]);
  assert.deepEqual(chrome.log.filter(([name]) => name === "menu").map(([, m]) => m.title), ["Let Alter use this tab"]);
  local.notices = [];
  ({ run } = startWorker({ chrome }));
  await run("cleaned");
  assert.deepEqual(local.notices, []);
});

test("an old list of buttons is dropped", async () => {
  for (const bad of [{ panels: [{ key: "a", sites: ["https://example.com"], path: "/", actions: [] }] }, [], { panels: [{ ...panels.panels[0], sites: ["http://example.com"] }] }]) {
    const local = { panels: bad };
    const { chrome, run } = startWorker({ chrome: fakeChrome({ local }) });
    await run("cleaned");
    assert.equal("panels" in local, false);
    assert.deepEqual(chrome.scripts(), []);
  }
});

test("buttons come back without Alter and follow its list", async (t) => {
  const app = await fakeAlter({ watchWait: 50 });
  t.after(app.close);
  app.panels = { ...panels, missing: [] };
  const local = { token: app.token };
  const chrome = fakeChrome({ local });
  chrome.addTab({ url: "https://example.com/a" });
  let { run } = startWorker({ chrome, url: app.url });
  await run("syncButtons(true)");
  const injected = () => chrome.log.filter(([name, what]) => name === "executeScript" && what.files).length;
  assert.deepEqual([chrome.scripts().length, injected(), local.panels.panels.length], [1, 1, 1]);
  await run("syncButtons(true)");
  assert.equal(injected(), 1);
  app.silent = true;
  await run("syncButtons(true)");
  assert.equal(chrome.scripts().length, 1);
  await chrome.scripting.unregisterContentScripts({ ids: ["alter-panels"] });
  ({ run } = startWorker({ chrome, url: app.url }));
  await run("cleaned");
  assert.equal(chrome.scripts().length, 1);
  app.silent = false;
  app.panels = { panels: [], missing: [], dropped: ["example/other: no site"] };
  await run("syncButtons(true)");
  assert.deepEqual([chrome.scripts().length, local.panels.dropped], [0, ["example/other: no site"]]);
});

test("the state of the link comes from hello", async (t) => {
  const app = await fakeAlter({ watchWait: 50 });
  t.after(app.close);
  const local = { token: app.token };
  const { run } = startWorker({ chrome: fakeChrome({ local }), url: app.url });
  const state = async () => (await run("pairState()")).state;
  assert.equal(await state(), "connected");
  assert.equal(app.requests.some((x) => x.path === "/connections"), false);
  app.badProof = true;
  assert.equal(await state(), "mismatch");
  app.badProof = false;
  app.old = true;
  assert.equal(await state(), "old");
  app.old = false;
  app.silent = true;
  assert.equal(await state(), "closed");
  delete local.token;
  assert.equal(await state(), "unpaired");
});

test("an app that does not know the store copy yet asks for an update", async (t) => {
  const app = await fakeAlter({ watchWait: 50 });
  t.after(app.close);
  app.pair = { refuse: "Add it from Settings." };
  const asked = async (manifest) => (await startWorker({ chrome: fakeChrome({ manifest }), url: app.url }).run("askPair()")).error;
  assert.match(await asked({ update_url: "https://example.com/crx" }), /too old\. Update Alter/);
  assert.equal(await asked({}), "Add it from Settings.");
});

test("nothing reloads while a panel is open", async () => {
  const chrome = fakeChrome({ manifest: { version_name: "one" } });
  const { port, context } = startWorker({ chrome });
  const plain = context.fetch;
  context.fetch = (address, options) => (String(address).startsWith("chrome-extension:") ? Promise.resolve({ json: async () => ({ version_name: "two" }) }) : plain(address, options));
  const alarm = () => chrome.alarms.onAlarm.fire({ name: "alter-tabs" });
  const panel = port();
  alarm();
  await until(() => panel.got.some((m) => m.type === "updated"));
  assert.equal(chrome.names().includes("reload"), false);
  panel.disconnect();
  alarm();
  await until(() => chrome.names().includes("reload"));
});

test("a store copy reloads for a new store version, not for a new app", async (t) => {
  const app = await fakeAlter({ watchWait: 50 });
  t.after(app.close);
  const chrome = fakeChrome({ local: { token: app.token }, session: { loadedVersion: "0" }, manifest: { update_url: "https://example.com/crx" } });
  const { port, run } = startWorker({ chrome, url: app.url });
  const alarm = () => chrome.alarms.onAlarm.fire({ name: "alter-tabs" });
  assert.equal(await run("stale()"), false);
  chrome.runtime.onUpdateAvailable.fire({ version: "2.0.0" });
  const panel = port();
  alarm();
  await until(() => panel.got.some((m) => m.type === "updated"));
  assert.equal(chrome.names().includes("reload"), false);
  panel.disconnect();
  alarm();
  await until(() => chrome.names().includes("reload"));
});

test("a browser start keeps the newest draft and forgets old windows", async () => {
  const local = { "panel:1": { chat: "a", draft: "older", at: 1 }, "panel:2": { chat: "b", draft: "newer", at: 2 }, "panel:3": { chat: "c", draft: "", at: 3 }, panelLast: { chat: "c" } };
  const { chrome } = startWorker({ chrome: fakeChrome({ local }) });
  await Promise.all(chrome.runtime.onStartup.fire());
  assert.deepEqual(Object.keys(local).filter((key) => key.startsWith("panel:")), []);
  assert.deepEqual(local.panelLast, { chat: "c", draft: "newer" });
});
