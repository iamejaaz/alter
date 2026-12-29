import assert from "node:assert/strict";
import test from "node:test";
import { fakeChrome, getURL, startWorker, wait } from "./harness/worker.mjs";

const setup = (change) => {
  const chrome = fakeChrome();
  change?.(chrome);
  const worker = startWorker({ chrome });
  const click = () => chrome.action.onClicked.fire({ id: 1, windowId: 1 });
  const count = (name) => chrome.names().filter((one) => one === name).length;
  const toggles = (port) => port.got.filter((m) => m.type === "toggle").length;
  return { chrome, click, count, toggles, ...worker };
};

test("one click opens, the next one closes, and closing opens no window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { click, count, toggles, port } = setup();
  click();
  assert.equal(count("sidePanel.open"), 1);
  await Promise.resolve();
  const panel = port();
  t.mock.timers.tick(5000);
  assert.equal(toggles(panel), 0);
  click();
  assert.equal(toggles(panel), 1);
  panel.disconnect();
  t.mock.timers.tick(5000);
  await Promise.resolve();
  assert.equal(count("sidePanel.open"), 1);
  assert.equal(count("windows.create"), 0);
  click();
  assert.equal(count("sidePanel.open"), 2);
});

test("ten fast clicks leave one panel and no window", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { click, count, port } = setup();
  let panel = null;
  for (let i = 0; i < 10; i++) {
    const before = count("sidePanel.open");
    click();
    await Promise.resolve();
    if (count("sidePanel.open") > before) panel = port();
    if (panel?.got.some((m) => m.type === "toggle")) {
      panel.disconnect();
      panel = null;
    }
    t.mock.timers.tick(60);
  }
  t.mock.timers.tick(5000);
  assert.equal(count("windows.create"), 0);
});

test("a click closes a panel that the worker had forgotten", () => {
  const { click, toggles, port } = setup();
  click();
  assert.equal(toggles(port({ since: Date.now() - 60_000 })), 1);
});

test("a panel that does not report gives one window, and a late report closes it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const { chrome, click, count, port, toggles } = setup();
  const flush = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  click();
  await flush();
  t.mock.timers.tick(2900);
  await flush();
  assert.equal(count("windows.create"), 0);
  t.mock.timers.tick(200);
  await flush();
  assert.equal(count("windows.create"), 1);
  const [, window] = chrome.log.find(([name]) => name === "windows.create");
  assert.deepEqual([window.url, window.type, window.width, window.height], [getURL("panel.html#window=1"), "popup", 420, 720]);
  const panel = port();
  await flush();
  assert.equal(count("windows.remove"), 1);
  assert.equal(toggles(panel), 0);
  click();
  assert.equal(toggles(panel), 1);
});

test("a second click closes the extra window", async () => {
  const { chrome, click, count, port } = setup((chrome) => (chrome.sidePanel.open = async () => { throw new Error("no panel here"); }));
  click();
  await wait(20);
  assert.equal(count("windows.create"), 1);
  const made = 10;
  const extra = port({ extra: true }, { url: getURL("panel.html#window=1"), tab: { id: 50, windowId: made } });
  assert.equal(extra.got.some((m) => m.type === "toggle"), false);
  click();
  assert.deepEqual(chrome.log.findLast(([name]) => name === "windows.remove"), ["windows.remove", made]);
});

test("a click after the worker forgot the extra window closes it", async () => {
  const { chrome, click, count, port } = setup();
  click();
  port({ extra: true, since: Date.now() - 60_000 }, { url: getURL("panel.html#window=1"), tab: { id: 50, windowId: 44 } });
  await wait(20);
  assert.deepEqual(chrome.log.findLast(([name]) => name === "windows.remove"), ["windows.remove", 44]);
  assert.equal(count("windows.create"), 0);
});

test("orders wait for the panel and are given once", async () => {
  const { run, port } = setup();
  await run('order(1, { type: "unsent", chat: "c", text: ["one"] })');
  const panel = port();
  await wait(20);
  assert.equal(panel.got.filter((m) => m.type === "unsent").length, 1);
  panel.disconnect();
  const next = port();
  await wait(20);
  assert.equal(next.got.filter((m) => m.type === "unsent").length, 0);
});
