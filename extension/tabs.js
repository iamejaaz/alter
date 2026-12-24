const TABS_ALARM = "alter-tabs";
const GROUP_TITLE = "Alter";
const CDP = "1.3";
const INTERACTIVE = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton",
  "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "listbox", "treeitem",
]);
const SKIP = new Set(["generic", "none", "presentation", "InlineTextBox", "LineBreak", "group", "paragraph", "Section"]);

const attached = new Set();
const refs = new Map();
let lastTab = null;
let tabPolling = false;

chrome.debugger.onDetach.addListener((src) => {
  attached.delete(src.tabId);
  refs.delete(src.tabId);
});
chrome.tabs.onRemoved.addListener((id) => {
  attached.delete(id);
  refs.delete(id);
  if (lastTab === id) lastTab = null;
});

const dialogs = [];
chrome.debugger.onEvent.addListener((src, method, params) => {
  if (method !== "Page.javascriptDialogOpening" || !attached.has(src.tabId)) return;
  const accept = params.type === "alert" || params.type === "beforeunload";
  dialogs.push(`The page in tab ${src.tabId} opened a ${params.type} dialog, which was ${accept ? "closed" : "cancelled"}: ${String(params.message || "").slice(0, 300)}`);
  chrome.debugger.sendCommand({ tabId: src.tabId }, "Page.handleJavaScriptDialog", { accept }).catch(() => {});
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function alterGroup() {
  const [g] = await chrome.tabGroups.query({ title: GROUP_TITLE });
  return g ? g.id : null;
}

async function alterTabs() {
  const group = await alterGroup();
  return group == null ? [] : chrome.tabs.query({ groupId: group });
}

async function addToGroup(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const group = await alterGroup();
  if (group != null && tab.windowId === (await chrome.tabGroups.get(group)).windowId) {
    await chrome.tabs.group({ groupId: group, tabIds: [tabId] });
  } else {
    const id = await chrome.tabs.group({ tabIds: [tabId] });
    await chrome.tabGroups.update(id, { title: GROUP_TITLE, color: "grey" });
  }
  lastTab = tabId;
}

const SITES = "tabOrigins";
const SITE_ASKS = "tabSiteAsks";

function siteOf(url) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.origin : null;
  } catch {
    return null;
  }
}

async function allowedSites() {
  return (await chrome.storage.local.get(SITES))[SITES] || [];
}

async function allowSite(origin) {
  const list = await allowedSites();
  if (!list.includes(origin)) await chrome.storage.local.set({ [SITES]: [...list, origin] });
}

async function siteAllowed(url) {
  const origin = siteOf(url);
  return !!origin && (await allowedSites()).includes(origin);
}

async function askSite(origin) {
  const asks = (await chrome.storage.session.get(SITE_ASKS))[SITE_ASKS] || {};
  const ask = asks[origin] || {};
  if (ask.denied && Date.now() - ask.denied < 600_000) return "deny";
  let open = ask.window != null && (await chrome.windows.get(ask.window).catch(() => null));
  if (!open) {
    open = await chrome.windows.create({ url: chrome.runtime.getURL("allow.html") + "#" + encodeURIComponent(origin), type: "popup", width: 440, height: 260, focused: true });
    asks[origin] = { window: open.id };
    await chrome.storage.session.set({ [SITE_ASKS]: asks });
  }
  for (let i = 0; i < 50; i++) {
    await sleep(500);
    if ((await allowedSites()).includes(origin)) return "allow";
    const now = ((await chrome.storage.session.get(SITE_ASKS))[SITE_ASKS] || {})[origin] || {};
    if (now.denied) return "deny";
    if (!(await chrome.windows.get(open.id).catch(() => null))) return "closed";
  }
  return "waiting";
}

async function requireSite(url) {
  const origin = siteOf(url);
  if (!origin) throw new Error(`Alter can only use http and https pages, not ${String(url).slice(0, 80)}.`);
  if ((await allowedSites()).includes(origin)) return;
  const answer = await askSite(origin);
  if (answer === "allow") return;
  if (answer === "deny") throw new Error(`The user did not allow Alter to use ${origin}. Do not try this site again unless the user asks for it.`);
  throw new Error(`The user has not allowed ${origin} yet. A window in their browser asks them to allow it. Ask the user to answer it, then try again.`);
}

async function shareTab(tabId) {
  const origin = siteOf((await chrome.tabs.get(tabId)).url);
  if (origin) await allowSite(origin);
  await addToGroup(tabId);
  pollTabs();
}

async function pickTab(args, { anySite, act } = {}) {
  const tabs = await alterTabs();
  const want = args.tab != null ? Number(args.tab) : lastTab;
  let tab = tabs.find((t) => t.id === want);
  if (!tab && args.tab != null) throw new Error(`Tab ${args.tab} is closed or no longer shared with Alter. Call tabs_list.`);
  if (!tab && act && tabs.length) throw new Error("The tab you used last is closed or no longer shared with Alter. Call tabs_list, read the page you want, then try again with its tab id.");
  tab = tab || tabs.find((t) => t.active) || tabs[0];
  if (!tab) throw new Error("No tab is shared with Alter yet. Use tab_open with a URL, or ask the user to click the Alter extension button on a tab and choose \"Let Alter use this tab\".");
  if (!anySite) await requireSite(tab.url);
  lastTab = tab.id;
  return tab.id;
}

async function cdp(tabId, method, params = {}) {
  if (!attached.has(tabId)) {
    await chrome.debugger.attach({ tabId }, CDP);
    attached.add(tabId);
    await chrome.debugger.sendCommand({ tabId }, "Page.enable").catch(() => {});
  }
  return chrome.debugger.sendCommand({ tabId }, method, params);
}

async function settle(tabId) {
  for (let i = 0; i < 40; i++) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") break;
    await sleep(250);
  }
  await sleep(300);
}

function line(n) {
  const role = n.role?.value || "";
  const name = (n.name?.value || "").replace(/\s+/g, " ").trim().slice(0, 200);
  const value = n.value?.value != null ? String(n.value.value).replace(/\s+/g, " ").slice(0, 200) : "";
  return { role, name, value };
}

async function snapshot(tabId) {
  await cdp(tabId, "Accessibility.enable");
  const { nodes } = await cdp(tabId, "Accessibility.getFullAXTree");
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const map = new Map();
async function movedAway(tabId) {
  const { url } = await chrome.tabs.get(tabId);
  if (await siteAllowed(url)) return null;
  return { text: `Tab ${tabId} is now on ${siteOf(url) || String(url).slice(0, 80)}, which the user has not allowed Alter to use. The next command on this tab asks them.` };
}

  const out = [];
  const before = await movedAway(tabId);
  if (before) return before;
  let count = 0;
  let chars = 0;
  const moved = await movedAway(tabId);
  if (moved) return moved;
  const walk = (id, depth, parentName = "") => {
    const n = byId.get(id);
    if (!n || chars > 60000) return;
    const { role, name, value } = line(n);
    if (role === "InlineTextBox" || (role === "StaticText" && name === parentName)) return;
    let next = depth;
    const states = (n.properties || []).filter((p) => ["checked", "selected", "expanded", "disabled", "focused"].includes(p.name) && p.value?.value).map((p) => p.name);
    if (!n.ignored && !(SKIP.has(role) && !name) && role !== "RootWebArea" && !(role === "StaticText" && !name)) {
      let text;
      if (INTERACTIVE.has(role) && n.backendDOMNodeId) {
        count += 1;
        map.set(count, n.backendDOMNodeId);
        text = `[${count}] ${role}${name ? ` "${name}"` : ""}${value ? ` value="${value}"` : ""}`;
      } else {
        text = role === "StaticText" ? name : `${role}${name ? ` "${name}"` : ""}`;
      }
      if (states.length) text += ` (${states.join(", ")})`;
      out.push("  ".repeat(Math.min(depth, 12)) + text);
      chars += text.length + depth * 2;
      next = depth + 1;
    }
    for (const c of n.childIds || []) walk(c, next, name || parentName);
  };
  const root = nodes.find((n) => !n.parentId) || nodes[0];
  if (root) walk(root.nodeId, 0);
  refs.set(tabId, map);
  const tab = await chrome.tabs.get(tabId);
  const cut = chars > 60000 ? "\n(snapshot cut at 60000 characters)" : "";
  return { text: `Tab ${tabId}: ${tab.title}\n${tab.url}\n\n${out.join("\n")}${cut}` };
}

function nodeFor(tabId, ref) {
  const id = refs.get(tabId)?.get(Number(ref));
  if (!id) throw new Error(`No element [${ref}] in the latest snapshot. Call read_page again.`);
  return id;
}

async function center(tabId, backendNodeId) {
  await cdp(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {});
  const { model } = await cdp(tabId, "DOM.getBoxModel", { backendNodeId });
  const q = model.border;
  return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
}

async function mouseClick(tabId, x, y) {
  for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
    await cdp(tabId, "Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: type === "mouseMoved" ? 0 : 1 });
  }
}

const KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  Space: { code: "Space", keyCode: 32, text: " ", key: " " },
};

async function pressKey(tabId, name) {
  const k = KEYS[name] || (name.length === 1 ? { code: "", keyCode: name.toUpperCase().charCodeAt(0), text: name } : null);
  if (!k) throw new Error(`Unknown key ${name}. Use one of ${Object.keys(KEYS).join(", ")} or a single character.`);
  const base = { key: k.key || name, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode };
  await cdp(tabId, "Input.dispatchKeyEvent", { type: k.text ? "keyDown" : "rawKeyDown", ...base, text: k.text });
  await cdp(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function clearField(tabId, backendNodeId) {
  const { object } = await cdp(tabId, "DOM.resolveNode", { backendNodeId });
  await cdp(tabId, "Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: "function(){this.focus();if('value' in this){this.value='';this.dispatchEvent(new Event('input',{bubbles:true}))}else if(this.isContentEditable){document.execCommand('selectAll');document.execCommand('delete')}}",
  });
}

async function after(tabId, note) {
  await settle(tabId);
  const { url } = await chrome.tabs.get(tabId);
  if (!(await siteAllowed(url))) return { text: `${note}\n\nTab ${tabId} is now on ${siteOf(url) || String(url).slice(0, 80)}, which the user has not allowed Alter to use. The next command on this tab asks them.` };
  const snap = await snapshot(tabId);
  return { text: `${note}\n\n${snap.text}` };
}

const TOOLS = {
  async tabs_list() {
    const tabs = await alterTabs();
    if (!tabs.length) return { text: "No tabs are shared with Alter. Use tab_open with a URL to open one in the user's browser." };
    return { text: tabs.map((t) => `${t.id}${t.id === lastTab ? " (last used)" : ""}: ${t.title}\n  ${t.url}`).join("\n") };
  },
  async tab_open({ url }) {
    await requireSite(url);
    const group = await alterGroup();
    let windowId;
    if (group != null) windowId = (await chrome.tabGroups.get(group)).windowId;
    const tab = await chrome.tabs.create({ url, active: false, ...(windowId ? { windowId } : {}) });
    await addToGroup(tab.id);
    return after(tab.id, `Opened tab ${tab.id}.`);
  },
  async navigate(args) {
    const step = args.url === "back" || args.url === "forward";
    if (!step) await requireSite(args.url);
    const tabId = await pickTab(args, { anySite: !step, act: true });
    if (args.url === "back") await chrome.tabs.goBack(tabId);
    else if (args.url === "forward") await chrome.tabs.goForward(tabId);
    else await chrome.tabs.update(tabId, { url: args.url });
    await sleep(400);
    return after(tabId, `Went to ${args.url}.`);
  },
  async read_page(args) {
    return snapshot(await pickTab(args));
  },
  async click(args) {
    const tabId = await pickTab(args, { act: true });
    const p = await center(tabId, nodeFor(tabId, args.ref));
    await mouseClick(tabId, p.x, p.y);
    await sleep(500);
    return after(tabId, `Clicked [${args.ref}].`);
  },
  async type(args) {
    const tabId = await pickTab(args, { act: true });
    if (args.ref != null) {
      const id = nodeFor(tabId, args.ref);
      if (args.clear) await clearField(tabId, id);
      else {
        const p = await center(tabId, id);
        await mouseClick(tabId, p.x, p.y);
      }
    }
    await cdp(tabId, "Input.insertText", { text: String(args.text ?? "") });
    if (args.submit) {
      await pressKey(tabId, "Enter");
      await sleep(800);
      return after(tabId, "Typed and pressed Enter.");
    }
    return { text: "Typed." };
  },
  async press_key(args) {
    const tabId = await pickTab(args, { act: true });
    await pressKey(tabId, String(args.key || ""));
    await sleep(400);
    return after(tabId, `Pressed ${args.key}.`);
  },
  async scroll(args) {
    const tabId = await pickTab(args);
    const dy = args.direction === "up" ? -600 : 600;
    await cdp(tabId, "Input.dispatchMouseEvent", { type: "mouseWheel", x: 400, y: 300, deltaX: 0, deltaY: dy });
    await sleep(400);
    return { text: `Scrolled ${args.direction === "up" ? "up" : "down"}.` };
  },
  async screenshot(args) {
    const tabId = await pickTab(args);
    const { data } = await cdp(tabId, "Page.captureScreenshot", { format: "jpeg", quality: 70 });
    return (await movedAway(tabId)) || { text: `Screenshot of tab ${tabId}.`, image: data };
  },
  async wait(args) {
    const tabId = await pickTab(args);
    const before = await movedAway(tabId);
    if (before) return before;
    await sleep(Math.min(Math.max(Number(args.seconds) || 2, 0), 10) * 1000);
    return snapshot(tabId);
  },
};

async function runTabCommand(cmd) {
  const fn = TOOLS[cmd.tool];
  if (!fn) throw new Error(`Unknown browser tool ${cmd.tool}.`);
  dialogs.length = 0;
  const out = await fn(cmd.args || {});
  return dialogs.length ? { ...out, text: `${dialogs.splice(0).join("\n")}\n\n${out.text || ""}` } : out;
}

function withLimit(work, ms) {
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Error("The browser did not finish this in time. A dialog or a question from Alter may be open in the user's browser. Ask the user to look, then try again.")), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

async function pollTabs() {
  if (tabPolling) return;
  tabPolling = true;
  const keep = setInterval(() => chrome.runtime.getPlatformInfo(() => {}), 20000);
  try {
    for (;;) {
      const r = await bridge("/browser/next", { signal: AbortSignal.timeout(30000) }).catch(() => null);
      if (!r || !r.ok) break;
      const cmd = r.body;
      if (!cmd || !cmd.id) continue;
      const out = await withLimit(runTabCommand(cmd), cmd.tool === "wait" ? 14000 : 40000).then(
        (result) => ({ id: cmd.id, ok: true, result }),
        (e) => ({ id: cmd.id, ok: false, error: String((e && e.message) || e) }),
      );
      await bridge("/browser/result", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(out) }).catch(() => {});
    }
  } finally {
    clearInterval(keep);
    tabPolling = false;
  }
}

chrome.alarms.create(TABS_ALARM, { periodInMinutes: 0.5, delayInMinutes: 0.1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === TABS_ALARM) pollTabs();
});
chrome.runtime.onStartup.addListener(() => pollTabs());
chrome.runtime.onInstalled.addListener(() => pollTabs());
