import assert from "node:assert/strict";
import test from "node:test";
import { fakeAlter } from "./harness/fake-alter.mjs";
import { fakeChrome, startWorker, until, wait } from "./harness/worker.mjs";

const A = "https://example.com";
const B = "https://example.org";

async function setup(t, { saved = [] } = {}) {
  const app = await fakeAlter({ watchWait: 100, echo: false });
  t.after(app.close);
  const local = { token: app.token, tabOrigins: saved };
  const chrome = fakeChrome({ local });
  const tab = chrome.addTab({ url: `${A}/a`, title: "Mine", active: true });
  chrome.page = ({ func, args }) => (func.name === "readShownPage" ? { origin: args[0], path: args[1], title: "Mine", selection: "", text: "Text", cut: false } : null);
  const worker = startWorker({ chrome, url: app.url });
  const { run, send, panel } = worker;
  run("settle = async () => {}; snapshot = async (ctx) => ({ text: `page ${ctx.tab}` }); after = async (ctx, text) => { if (ctx.panel) await keepArrival(ctx); return { text }; }; goTo = async (ctx, url) => { await chrome.debugger.sendCommand({ tabId: ctx.tab }, 'Page.navigate', { url }); return null; }");
  await run("tabsReady");
  run("pollTabs()");
  const share = (chat = "c", on = tab, origin = A) => send({ type: "panel-share", read: true, chat, tabId: on.id, origin, path: "/a" }, panel);
  const tool = (name, args = {}, more = {}) => app.command(name, args, { chat: "c", turn: "1", panel: true, limit: 3000, ...more });
  const ask = (chat = "c") => until(() => run(`openAsks().find((one) => one.chat === ${JSON.stringify(chat)})`), "a question");
  const say = async (allow, chat = "c") => send({ type: "panel-site", chat, askId: (await ask(chat)).askId, allow }, panel);
  const given = () => JSON.parse(run("JSON.stringify(given)"));
  const badge = () => chrome.log.filter(([name]) => name === "badge").at(-1)?.[1].text;
  return { ...worker, app, local, tab, share, tool, ask, say, given, badge };
}
const refused = /not open to this chat/;

test("the sent tab works for its chat only", async (t) => {
  const { share, tool, tab, local, chrome, app } = await setup(t);
  assert.equal((await share()).ok, true);
  assert.equal((await tool("read_page")).result.text, `page ${tab.id}`);
  assert.match((await tool("read_page", { tab: tab.id }, { chat: "d" })).error, refused);
  assert.deepEqual(local.tabOrigins, []);
  assert.equal(chrome.names().includes("windows.create"), false);
  assert.equal(chrome.tabList.get(tab.id).groupId, -1);
  const desk = app.command("read_page", { tab: tab.id }, { chat: "desk", limit: 3000 });
  assert.match((await desk).error, /no longer shared with Alter/);
});

test("a shared tab on a saved site is not listed and not readable without a yes", async (t) => {
  const { chrome, run, share, tool, say, ask, port } = await setup(t, { saved: [B] });
  port({ chat: "c", running: true });
  const other = chrome.addTab({ url: `${B}/mail`, title: "Private title" });
  await run(`shareTab(${other.id})`);
  await share();
  const list = (await tool("tabs_list")).result.text;
  assert.doesNotMatch(list, /Private title|example\.org/);
  assert.match(list, new RegExp(`The user shared more tabs with Alter: ${other.id}\\. This chat has to ask before it can use one\\.`));
  assert.equal((await tool("tab_site", { tab: other.id })).result.text, "");
  const read = tool("read_page", { tab: other.id });
  assert.deepEqual([(await ask()).title, (await ask()).tab], ["Private title", other.id]);
  await say(false);
  assert.match((await read).error, /did not allow/);
  const next = tool("read_page", { tab: other.id }, { turn: "2" });
  await say(true);
  assert.equal((await next).result.text, `page ${other.id}`);
  const second = chrome.addTab({ url: `${B}/mail`, title: "Second" });
  assert.match((await tool("read_page", { tab: second.id }, { turn: "2" })).error, refused);
});

test("a yes for a step counts for the site it was asked on", async (t) => {
  const { chrome, share, tool, tab } = await setup(t, { saved: [B] });
  await share();
  chrome.move(tab.id, { url: `${B}/b` });
  const r = await tool("press_key", { key: "Enter" }, { site: A });
  assert.match(r.error, /The user said yes for https:\/\/example\.com, but tab/);
  assert.equal(chrome.names().includes("Input.dispatchKeyEvent"), false);
});

test("a page that goes to another site asks again", async (t) => {
  const { chrome, share, tool, tab, say, ask, port } = await setup(t, { saved: [B] });
  port({ chat: "c", running: true });
  await share();
  chrome.move(tab.id, { url: `${B}/b` });
  const read = tool("read_page");
  assert.deepEqual([(await ask()).origin, (await ask()).title], [B, ""]);
  await say(true);
  assert.equal((await read).ok, true);
  assert.equal((await tool("read_page")).ok, true);
});

test("a new Send moves the tab, and x, New chat and closing the tab end it", async (t) => {
  const { chrome, share, tool, tab, given, send, panel } = await setup(t);
  await share();
  const two = chrome.addTab({ url: `${A}/a`, title: "Two" });
  await share("c", two);
  assert.deepEqual(Object.keys(given()), [String(two.id)]);
  assert.match((await tool("read_page", { tab: tab.id })).error, refused);
  await send({ type: "panel-share", chat: "c", read: false }, panel);
  assert.deepEqual(given(), {});
  await share("c", two);
  await chrome.tabs.remove(two.id);
  await until(() => !Object.keys(given()).length);
});

test("a sent tab goes when the panel closes and nothing runs", async (t) => {
  const { share, port, given } = await setup(t);
  await share();
  const one = port({ chat: "c", running: true });
  one.disconnect();
  await wait(30);
  assert.equal(Object.keys(given()).length, 1);
  const two = port({ chat: "c", running: true });
  two.state({ running: false });
  await wait(30);
  assert.equal(Object.keys(given()).length, 1);
  two.disconnect();
  await until(() => !Object.keys(given()).length);
});

test("the chat cannot close the tab that the user sent", async (t) => {
  const { share, tool, tab, chrome } = await setup(t);
  await share();
  assert.match((await tool("tab_close", { tab: tab.id })).error, /only closes tabs that this chat opened/);
  assert.equal(chrome.tabList.has(tab.id), true);
});

test("a yes for a site opens it in own tabs only", async (t) => {
  const { chrome, tool, say, port, given } = await setup(t);
  port({ chat: "c", running: true });
  const other = chrome.addTab({ url: `${B}/mail`, title: "Not shared" });
  const open = tool("tab_open", { url: `${B}/x` });
  await say(true);
  const mine = Number((await open).result.text.match(/\d+/)[0]);
  assert.equal(given()[mine].by, "open");
  assert.equal((await tool("read_page", { tab: mine })).ok, true);
  assert.match((await tool("read_page", { tab: other.id })).error, refused);
  assert.match((await tool("navigate", { tab: other.id, url: `${B}/y` })).error, refused);
  assert.equal(chrome.tabList.get(other.id).url, `${B}/mail`);
});

test("an address the user allowed for this call needs no second question", async (t) => {
  const { tool, given, chrome, share, tab, run } = await setup(t);
  const mine = Number((await tool("tab_open", { url: `${B}/x` }, { target: B })).result.text.match(/\d+/)[0]);
  assert.equal(given()[mine].origin, B);
  await share();
  assert.equal((await tool("navigate", { tab: tab.id, url: `${B}/y` }, { target: B, site: A })).ok, true);
  assert.equal(given()[tab.id].origin, B);
  chrome.move(tab.id, { url: `${A}/a` });
  void tool("navigate", { tab: tab.id, url: `${A}/z` }, { target: B });
  await until(() => run("openAsks().length") === 1);
});

test("a tab that the page opened asks before its first use", async (t) => {
  const { chrome, run, tool, given, ask } = await setup(t);
  const popup = chrome.addTab({ url: `${A}/popup` });
  const own = chrome.addTab({ url: `${A}/own` });
  const blank = chrome.addTab({ url: "chrome://newtab/", openerTabId: 77 });
  const moved = chrome.addTab({ url: `${B}/signin`, openerTabId: 77 });
  const claim = (tab) => run(`claimTab({ chat: "c", panel: true, tab: 77, notes: [], opens: [{ url: "${A}/popup", until: Date.now() + 2000 }] }, { id: ${tab.id}, openerTabId: ${tab.openerTabId} }, false)`);
  await claim(own);
  await claim(blank);
  assert.equal(given()[own.id], undefined);
  assert.equal(given()[blank.id], undefined);
  await claim(moved);
  assert.equal(given()[moved.id].origin, null);
  await claim(popup);
  assert.equal(given()[popup.id].origin, null);
  void tool("read_page", { tab: popup.id });
  assert.equal((await ask()).origin, A);
});

test("a yes ends with the answer", async (t) => {
  const { tool, say, port, run } = await setup(t);
  const panel = port({ chat: "c", running: true });
  const open = tool("tab_open", { url: `${B}/x` });
  await say(true);
  const mine = Number((await open).result.text.match(/\d+/)[0]);
  run(`given[${mine}].origin = null`);
  assert.equal((await tool("read_page", { tab: mine })).ok, true);
  void tool("read_page", { tab: mine }, { turn: "2" });
  await until(() => run("openAsks().length") === 1, "asked in the next turn");
  await say(true);
  panel.state({ running: false });
  await until(() => run("openAsks().length + Object.keys(turns).length") === 0, "dropped at the end");
});

test("with no panel the agent is told where to answer and the button shows it", async (t) => {
  const { run, tool, ask, badge, port, send, panel } = await setup(t);
  const open = tool("tab_open", { url: `${B}/x` }, { limit: 2500 });
  const one = await ask();
  assert.equal(badge(), "!");
  assert.equal((await send({ type: "panel-site", chat: "c", askId: one.askId, allow: true }, panel)).ok, false);
  assert.match((await open).error, /Ask them to open this chat in the Alter panel of the browser and answer there/);
  const shown = port({ chat: "c", running: true });
  await until(() => shown.got.some((m) => m.type === "sites" && m.asks.length === 1));
  await until(() => badge() !== "!");
  assert.equal((await send({ type: "panel-site", chat: "c", askId: one.askId, allow: true }, panel)).ok, true);
  assert.equal((await tool("tab_open", { url: `${B}/x` })).ok, true);
  assert.equal(run("openAsks().length"), 0);
});

test("a chat that did nothing for ten minutes and is not shown gives its tab and question back", async (t) => {
  const { run, share, tool, ask, given } = await setup(t);
  await share();
  void tool("tab_open", { url: `${B}/x` }, { limit: 1500 });
  await ask();
  await until(() => !run("running.size"));
  run("dropIdleChats()");
  assert.deepEqual([Object.keys(given()).length, run("openAsks().length")], [1, 1]);
  run("chats.c.at -= 11 * 60_000; dropIdleChats()");
  assert.deepEqual([Object.keys(given()).length, run("openAsks().length")], [0, 0]);
});

test("a no counts for one chat", async (t) => {
  const { tool, say, port } = await setup(t);
  port({ chat: "c", running: true });
  port({ chat: "d", running: true, windowId: 2 });
  const first = tool("tab_open", { url: `${B}/x` });
  await say(false);
  assert.match((await first).error, /did not allow/);
  assert.match((await tool("tab_open", { url: `${B}/x` })).error, /did not allow/);
  const second = tool("tab_open", { url: `${B}/x` }, { chat: "d" });
  await say(true, "d");
  assert.equal((await second).ok, true);
});

test("frames of another site stay hidden, the page's own stay open", async (t) => {
  const { run, share, tab } = await setup(t, { saved: [B] });
  await share();
  const allowed = (url, chat = "c") => run(`allowedFor({ chat: ${JSON.stringify(chat)}, turn: "1", panel: true }, ${tab.id}, ${JSON.stringify(url)})`);
  assert.deepEqual([await allowed(`${A}/frame`), await allowed(`${B}/frame`), await allowed(`${A}/frame`, "d")], [true, false, false]);
});

test("Stop on the page stops the chat in Alter and gives the text back", async (t) => {
  const { share, app, port, send, tab } = await setup(t);
  await share();
  app.publish("c", { running: true, queued: ["one more thing"], messages: [{ role: "user", text: "x" }] });
  const panel = port({ chat: "c", running: true });
  await send({ type: "tabs-stop", chat: "other" }, { id: panel.sender.id, url: `${A}/a`, frameId: 0, tab: { id: tab.id, windowId: 1 } });
  await until(() => panel.got.some((m) => m.type === "unsent"));
  assert.deepEqual(app.sent("stop").map((x) => x.chat), ["c"]);
  assert.deepEqual([...panel.got.find((m) => m.type === "unsent").text], ["one more thing"]);
});

test("a chat of the app works as before", async (t) => {
  const { chrome, run, app, tab } = await setup(t, { saved: [B] });
  const other = chrome.addTab({ url: `${B}/mail`, title: "Shared" });
  await run(`shareTab(${other.id})`);
  const desk = (name, args) => app.command(name, args, { chat: "desk", limit: 3000 });
  assert.match((await desk("tabs_list", {})).result.text, /Shared\n {2}https:\/\/example\.org\/mail/);
  assert.equal((await desk("read_page", { tab: other.id })).ok, true);
  assert.equal((await desk("tab_open", { url: `${B}/x` })).ok, true);
  assert.match((await desk("read_page", { tab: tab.id })).error, /no longer shared with Alter/);
  void desk("tab_open", { url: `${A}/x` });
  await until(() => chrome.names().includes("windows.create"), "the question of the app");
});
