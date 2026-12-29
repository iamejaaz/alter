import assert from "node:assert/strict";
import test from "node:test";
import { fakeChrome, startWorker } from "./harness/worker.mjs";

const part = (innerText, seen = true) => ({ innerText, checkVisibility: () => seen });
function dom({ body = "", main = [], article = [], selection = "", active = null, origin = "https://example.com", pathname = "/a", title = "Example" }) {
  return { location: { origin, pathname }, getSelection: () => selection, document: { title, body: part(body), activeElement: active, querySelectorAll: (css) => ({ article, "main, [role=main]": main }[css] || []) } };
}
function setup(page, change) {
  const chrome = fakeChrome();
  const tab = chrome.addTab({ url: "https://example.com/a", active: true, ...change });
  const worker = startWorker({ chrome });
  chrome.page = ({ func, args }) => {
    if (func.name !== "readShownPage") return null;
    Object.assign(worker.context, dom(page));
    return worker.run(`readShownPage(${JSON.stringify(args).slice(1, -1)})`);
  };
  const share = (more) => worker.run(`tabsReady.then(() => sharePage(${JSON.stringify({ chat: "c", tabId: tab.id, origin: "https://example.com", path: "/a", ...more })}))`);
  return { ...worker, chrome, tab, share };
}

test("the shown page is read once and given to the chat", async () => {
  const { share, run, tab, chrome } = setup({ body: "Hello there", selection: "Hello" });
  const r = await share();
  assert.deepEqual({ ...r.page }, { tab: tab.id, url: "https://example.com/a", title: "Example", selection: "Hello", text: "Hello there", cut: false });
  assert.deepEqual({ ...run(`given[${tab.id}]`) }, { chat: "c", origin: "https://example.com", by: "send" });
  assert.equal(chrome.names().filter((name) => name === "executeScript").length, 1);
  assert.equal(chrome.names().some((name) => name.startsWith("debugger")), false);
});

test("another site or another path gives no text", async () => {
  for (const page of [{ origin: "https://example.org" }, { pathname: "/b" }]) {
    const { share, run } = setup({ body: "Private words", ...page });
    const r = await share();
    assert.deepEqual([r.ok, r.why], [false, "moved"]);
    assert.doesNotMatch(JSON.stringify(r), /Private/);
    assert.equal(run("Object.keys(given).length"), 0);
  }
});

test("a page without text is not given, except to a button", async () => {
  const { share, run } = setup({ body: "  \n " });
  assert.equal((await share()).why, "empty");
  assert.equal(run("Object.keys(given).length"), 0);
  const r = await share({ emptyOk: true });
  assert.deepEqual([r.ok, r.page.text], [true, ""]);
});

test("one long post and many short ones are all sent", async () => {
  const long = "Long post. ".repeat(60);
  const short = Array.from({ length: 80 }, (_, i) => `Short post ${i}, with some words.`);
  const whole = [long, ...short].join("\n");
  const feed = await setup({ body: `Menu\n${whole}`, main: [part(whole)], article: [part(long), ...short.map((x) => part(x))] }).share();
  for (const text of [long.trim(), short[0], short[79]]) assert.ok(feed.page.text.includes(text));
  assert.equal(feed.page.text.includes("Menu"), false);
  const story = "Story. ".repeat(200);
  const one = await setup({ body: `Menu ${story} foot`, article: [part(story)] }).share();
  assert.equal(one.page.text, story.trim());
});

test("control characters go and a long page is cut", async () => {
  const { page } = await setup({ body: "a\u0000b\u0007c\td\n" + "x".repeat(50_000), title: "T\u0001itle", selection: "s\u0002".repeat(9000) }).share();
  assert.ok(page.text.startsWith("abc\td\nxxx"));
  assert.deepEqual([page.text.length, page.selection.length, page.title, page.cut], [40_000, 5000, "Title", true]);
});

test("a password that is selected stays out", async () => {
  const { page } = await setup({ body: "Sign in", selection: "typed", active: { type: "password" } }).share();
  assert.equal(page.selection, "");
});

test("closed tabs and pages of the browser", async () => {
  const { share, chrome, tab } = setup({ body: "x" });
  chrome.move(tab.id, { url: "chrome://version" });
  assert.equal((await share()).why, "unreadable");
  chrome.tabList.delete(tab.id);
  assert.equal((await share()).why, "closed");
});
