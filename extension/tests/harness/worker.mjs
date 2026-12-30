import { readFileSync } from "node:fs";
import vm from "node:vm";

export const id = "abcdefghijklmnopabcdefghijklmnop";
export const getURL = (path) => `chrome-extension://${id}/${path}`;
export const source = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
export const wait = (ms) => new Promise((res) => setTimeout(res, ms));

export async function until(check, what = String(check), ms = 3000) {
  for (const end = Date.now() + ms; ;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error(`Not in time: ${what}`);
    await wait(10);
  }
}

export function event() {
  const all = [];
  return { addListener: (go) => all.push(go), all, fire: (...given) => all.map((go) => go(...given)) };
}

export function area(kept = {}, changed) {
  const copy = (value) => (value === undefined ? value : structuredClone(value));
  return {
    kept,
    calls: [],
    async get(keys) {
      if (keys == null) return copy(kept);
      return Object.fromEntries([keys].flat().filter((key) => key in kept).map((key) => [key, copy(kept[key])]));
    },
    async set(values) {
      Object.assign(kept, JSON.parse(JSON.stringify(values)));
      changed?.fire(values);
    },
    async remove(keys) {
      for (const key of [keys].flat()) delete kept[key];
    },
    async setAccessLevel(level) {
      this.calls.push(level);
    },
  };
}

export function fakeChrome({ local = {}, session = {}, manifest = {} } = {}) {
  const log = [];
  const tabs = new Map();
  const groups = new Map();
  const opened = new Map();
  const alarms = new Map();
  let scripts = [];
  let next = 10;
  const note = (name, result) => (...given) => {
    log.push([name, ...given]);
    return Promise.resolve(typeof result === "function" ? result(...given) : result);
  };
  const names = (list) => Object.fromEntries(list.map((name) => [name, event()]));
  const has = (map, key) => {
    if (!map.has(key)) throw new Error(`No item with id: ${key}.`);
    return map.get(key);
  };
  const chrome = {
    log,
    tabList: tabs,
    addTab: (tab) => {
      const one = { id: next++, windowId: 1, groupId: -1, active: false, status: "complete", title: "Example", ...tab };
      tabs.set(one.id, one);
      return one;
    },
    move: (tabId, change) => Object.assign(has(tabs, tabId), change),
    page: () => null,
    runtime: {
      id, getURL, lastError: null,
      getManifest: () => ({ version: "1.0.0", action: { default_title: "Alter" }, ...manifest }),
      getPlatformInfo() {},
      reload: note("reload"),
      openOptionsPage: note("options"),
      ...names(["onMessage", "onConnect", "onInstalled", "onStartup", "onUpdateAvailable"]),
    },
    storage: { onChanged: event(), session: area(session) },
    tabs: {
      get: async (tabId) => ({ ...has(tabs, tabId) }),
      query: async ({ url, groupId, active, windowId } = {}) => {
        log.push(["query", url]);
        return [...tabs.values()].filter((tab) => (groupId == null || tab.groupId === groupId) && (active == null || tab.active === active) && (windowId == null || tab.windowId === windowId) && (!url || [url].flat().some((one) => tab.url.startsWith(one.replace("*", ""))))).map((tab) => ({ ...tab }));
      },
      create: async (tab) => {
        log.push(["tabs.create", tab]);
        return { ...chrome.addTab(tab) };
      },
      remove: async (tabId) => {
        log.push(["tabs.remove", tabId]);
        tabs.delete(tabId);
        chrome.tabs.onRemoved.fire(tabId);
      },
      group: async ({ groupId, tabIds, createProperties }) => {
        const group = groupId ?? next++;
        if (groupId == null) groups.set(group, { id: group, windowId: createProperties?.windowId, title: "" });
        for (const tabId of tabIds) has(tabs, tabId).groupId = group;
        return group;
      },
      reload: note("tabs.reload"),
      goBack: note("tabs.goBack"),
      goForward: note("tabs.goForward"),
      sendMessage: note("sendMessage"),
      ...names(["onRemoved", "onReplaced", "onCreated", "onUpdated", "onActivated"]),
    },
    tabGroups: {
      query: async ({ title }) => [...groups.values()].filter((group) => group.title === title),
      update: async (group, change) => Object.assign(has(groups, group), change),
    },
    windows: {
      create: async (window) => {
        log.push(["windows.create", window]);
        const one = { id: next++ };
        opened.set(one.id, one);
        return one;
      },
      get: async (windowId) => has(opened, windowId),
      getAll: async () => [{ id: 1, incognito: false }],
      getLastFocused: async () => ({ id: 1 }),
      update: note("windows.update"),
      remove: async (windowId) => {
        log.push(["windows.remove", windowId]);
        opened.delete(windowId);
        chrome.windows.onRemoved.fire(windowId);
      },
      onRemoved: event(),
    },
    sidePanel: { open: note("sidePanel.open") },
    action: { onClicked: event(), setBadgeText: note("badge"), setBadgeBackgroundColor: note("color"), setTitle: note("title") },
    alarms: { create: (name, info) => alarms.set(name, info), clear: async (name) => (log.push(["alarms.clear", name]), alarms.delete(name)), onAlarm: event() },
    contextMenus: { create: note("menu"), removeAll: (done) => (log.push(["menus.removeAll"]), done()), onClicked: event() },
    scripting: {
      executeScript: async (what) => {
        log.push(["executeScript", what]);
        return what.func ? [{ result: chrome.page(what) }] : [];
      },
      getRegisteredContentScripts: async ({ ids }) => scripts.filter((one) => ids.includes(one.id)),
      registerContentScripts: async (list) => (log.push(["register", list]), (scripts = [...scripts, ...list])),
      updateContentScripts: async (list) => (log.push(["updateScripts", list]), (scripts = scripts.map((one) => list.find((x) => x.id === one.id) || one))),
      unregisterContentScripts: async ({ ids }) => {
        log.push(["unregister", ids]);
        if (!ids.every((one) => scripts.some((script) => script.id === one))) throw new Error("No such script");
        scripts = scripts.filter((one) => !ids.includes(one.id));
      },
    },
    debugger: {
      attach: note("debugger.attach"),
      detach: note("debugger.detach"),
      getTargets: async () => [],
      sendCommand: async (target, method, params) => {
        log.push([method, params]);
        if (method === "Page.getFrameTree") return { frameTree: { frame: { id: "main", url: has(tabs, target.tabId).url } } };
        if (method !== "Page.navigate") return {};
        chrome.move(target.tabId, { url: params.url });
        return { frameId: "main" };
      },
      ...names(["onEvent", "onDetach"]),
    },
  };
  chrome.storage.local = area(local, chrome.storage.onChanged);
  chrome.scripts = () => scripts;
  chrome.names = () => log.map(([name]) => name);
  return chrome;
}

export function startWorker({ chrome = fakeChrome(), url = "http://127.0.0.1:9", clock = Date } = {}) {
  const context = vm.createContext({
    chrome, URL, URLSearchParams, TextEncoder, TextDecoder, AbortSignal, crypto, structuredClone, console, clearTimeout, setInterval, clearInterval, btoa, atob, performance,
    Date: clock,
    setTimeout: (go, ms, ...given) => {
      const timer = setTimeout(go, ms, ...given);
      if (ms > 5000) timer.unref?.();
      return timer;
    },
    navigator: { userAgent: "Test", userAgentData: { brands: [{ brand: "Chromium" }] } },
    fetch: (address, options = {}) => fetch(address, { ...options, headers: { ...options.headers, Origin: `chrome-extension://${id}` } }),
  });
  context.importScripts = (...files) => {
    for (const file of files) vm.runInContext(source(file).replace("http://127.0.0.1:8765", url), context, { filename: file });
  };
  context.importScripts("background.js");
  const run = (code) => vm.runInContext(code, context);
  const send = (msg, sender) =>
    new Promise((res) => {
      const taken = [];
      const reply = (answer) => {
        taken.push(answer);
        res(answer);
      };
      const waits = chrome.runtime.onMessage.fire(msg, sender, reply).filter((x) => x === true).length;
      if (!waits && !taken.length) res(undefined);
    });
  const port = (state = {}, sender = {}) => {
    const one = { name: "panel", sender: { id, url: getURL("panel.html"), ...sender }, onMessage: event(), onDisconnect: event(), got: [], closed: false };
    one.postMessage = (m) => {
      if (one.closed) throw new Error("closed");
      one.got.push(m);
    };
    one.disconnect = () => {
      if (one.closed) return;
      one.closed = true;
      one.onDisconnect.fire(one);
    };
    one.state = (more) => one.onMessage.fire(Object.assign(state, { type: "state", ...more }), one);
    chrome.runtime.onConnect.fire(one);
    if (!one.closed) one.state({ windowId: 1, visible: true, since: Date.now(), extra: false, chat: null, running: false, asks: 0, ...state });
    return one;
  };
  const panel = { id, url: getURL("panel.html") };
  return { chrome, context, run, send, port, panel };
}
