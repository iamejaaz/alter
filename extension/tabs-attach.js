const CDP = "1.3";

const attached = new Map();
const subFrames = new Map();
const crashed = new Set();
const viewports = new Map();
const lastUse = new Map();
const loads = new Map();
const mainFrames = new Map();

function forgetTab(tabId) {
  attached.delete(tabId);
  subFrames.delete(tabId);
  crashed.delete(tabId);
  viewports.delete(tabId);
  lastUse.delete(tabId);
  loads.delete(tabId);
  mainFrames.delete(tabId);
  waitingDialogs.delete(tabId);
  recorded.delete(tabId);
  dropRefs(tabId);
}

async function releaseLeftTabs() {
  const targets = await chrome.debugger.getTargets().catch(() => []);
  await Promise.all(targets.filter((t) => t.attached && t.tabId).map((t) => chrome.debugger.detach({ tabId: t.tabId }).catch(() => {})));
}

function releaseTab(tabId) {
  attached.delete(tabId);
  subFrames.delete(tabId);
  recorded.delete(tabId);
  return chrome.debugger.detach({ tabId }).catch(() => {});
}

function releaseIdleTabs() {
  for (const tabId of attached.keys()) {
    if ([...running.values()].some((ctx) => ctx.tab === tabId)) continue;
    if (Date.now() - (lastUse.get(tabId) || 0) > TAB_IDLE) void releaseTab(tabId);
  }
}

async function openDebugger(tabId) {
  await chrome.debugger.attach({ tabId }, CDP);
  subFrames.set(tabId, new Map());
  startRecording(tabId);
  mainFrames.set(tabId, (await chrome.debugger.sendCommand({ tabId }, "Page.getFrameTree")).frameTree.frame.id);
  const send = (method, params) => chrome.debugger.sendCommand({ tabId }, method, params).catch(() => {});
  await Promise.all([
    send("Page.enable"),
    send("Inspector.enable"),
    send("Network.enable", { maxTotalBufferSize: 20_000_000, maxResourceBufferSize: 5_000_000 }),
    send("Emulation.setFocusEmulationEnabled", { enabled: true }),
    send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }),
    ...(viewports.has(tabId) ? [send("Emulation.setDeviceMetricsOverride", sizeOf(viewports.get(tabId)))] : []),
  ]);
}

const sizeOf = ([width, height]) => ({ width: Math.round(width), height: Math.round(height), deviceScaleFactor: 0, mobile: false });

function trackLoad(src, method, params) {
  const { tabId } = src;
  if (src.sessionId) return;
  const started = (frameId) => {
    if (frameId === mainFrames.get(tabId)) loads.set(tabId, { at: Date.now(), ready: false, done: false });
  };
  const load = loads.get(tabId);
  if (method === "Page.frameStartedNavigating" && !/samedocument/i.test(params.navigationType)) started(params.frameId);
  else if (method === "Page.frameNavigated" && !params.frame.parentId) {
    mainFrames.set(tabId, params.frame.id);
    if (!load || load.done) started(params.frame.id);
    if (params.type === "BackForwardCacheRestore") Object.assign(loads.get(tabId), { ready: true, done: true });
  } else if (load && method === "Page.domContentEventFired") load.ready = true;
  else if (load && (method === "Page.loadEventFired" || method === "Page.downloadWillBegin" || (method === "Page.frameStoppedLoading" && params.frameId === mainFrames.get(tabId)))) Object.assign(load, { ready: true, done: true });
}

function attach(tabId) {
  if (!attached.has(tabId)) {
    const work = openDebugger(tabId);
    attached.set(tabId, work);
    work.catch(() => attached.delete(tabId));
  }
  return attached.get(tabId);
}

async function cdp(ctx, method, params = {}, sessionId) {
  checkOpen(ctx);
  await during(ctx, attach(ctx.tab));
  checkOpen(ctx);
  return during(ctx, chrome.debugger.sendCommand(sessionId ? { tabId: ctx.tab, sessionId } : { tabId: ctx.tab }, method, params));
}

function plainError(e) {
  let text = String((e && e.message) || e);
  try {
    text = JSON.parse(text).message || text;
  } catch {}
  if (/Another debugger is already attached/i.test(text)) return "Another tool is already controlling this tab, such as a second debugging extension. Ask the user to close it, then try again.";
  if (/extensions gallery|Cannot access (a|contents)|Cannot attach to this target/i.test(text)) return "The browser does not let any extension control this page, such as its own settings pages and the extension store. Use another page.";
  if (/No node with given id|Could not find node|No node found|does not belong to the document|Node is detached/i.test(text)) return "The page changed and that element is gone. Call read_page again.";
  if (/No tab with (given )?id/i.test(text)) return "That tab is closed. Call tabs_list.";
  if (/Debugger is not attached|Detached while handling|Target closed|Inspected target navigated/i.test(text)) return "The page changed while Alter worked on it. Read the page, then try again.";
  return text;
}

chrome.debugger.onDetach.addListener(({ tabId }, reason) => {
  if (tabId == null) return;
  attached.delete(tabId);
  subFrames.delete(tabId);
  recorded.delete(tabId);
  if (reason === "canceled_by_user") {
    viewports.delete(tabId);
    stopChats({ tab: tabId });
  }
});

async function answerDialog(src, params) {
  const ctxs = [...running.values()].filter((ctx) => ctx.tab === src.tabId);
  if (!ctxs.length) return;
  const leaving = params.type === "beforeunload";
  const accept = params.type === "alert" || (leaving ? ctxs.some((ctx) => ctx.args.force === true) : ctxs.some((ctx) => ctx.args.accept_dialog === true));
  for (const ctx of ctxs) {
    if (leaving && !accept) ctx.kept = true;
    else if (!leaving) ctx.notes.push(`The page in tab ${src.tabId} opened a ${params.type} dialog, which was ${params.type === "alert" ? "closed" : accept ? "accepted" : "cancelled"}: ${String(params.message || "").slice(0, 300)}${params.type === "alert" || accept ? "" : "\nTo answer OK, do the same action again with accept_dialog: true."}`);
  }
  await chrome.debugger.sendCommand(src, "Page.handleJavaScriptDialog", { accept }).catch(() => {});
}

const waitingDialogs = new Map();
async function answerWaitingDialog(ctx) {
  const waiting = waitingDialogs.get(ctx.tab);
  if (waiting) await answerDialog(waiting.src, waiting.params);
}

function requireLeft(ctx) {
  if (ctx.kept) throw new Error("The page holds typed text or changes that are not saved, so Alter stayed on it. Save them first, or call the same tool with force: true to throw them away.");
}

chrome.debugger.onEvent.addListener((src, method, params) => {
  const { tabId } = src;
  trackLoad(src, method, params);
  if (method === "Page.javascriptDialogOpening") {
    waitingDialogs.set(tabId, { src, params });
    void answerDialog(src, params);
  } else if (method === "Page.javascriptDialogClosed") waitingDialogs.delete(tabId);
  else if (method === "Inspector.targetCrashed") {
    crashed.add(tabId);
    endOnTab(tabId, `The page in tab ${tabId} crashed. Use navigate to load it again.`);
    void releaseTab(tabId);
  } else if (method === "Target.attachedToTarget" && params.targetInfo.type === "iframe") {
    subFrames.get(tabId)?.set(params.targetInfo.targetId, { session: params.sessionId, parent: src.sessionId });
    const child = { tabId, sessionId: params.sessionId };
    chrome.debugger.sendCommand(child, "Page.enable").catch(() => {});
    chrome.debugger.sendCommand(child, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }).catch(() => {});
  } else if (method === "Target.detachedFromTarget") {
    for (const [id, frame] of subFrames.get(tabId) || []) if (frame.session === params.sessionId) subFrames.get(tabId).delete(id);
  } else if (method === "Page.windowOpen") {
    for (const ctx of running.values()) if (ctx.tab === tabId) ctx.opens = [...liveOpens(ctx), { url: fullUrl(params.url), until: Date.now() + 2000 }].slice(-20);
  } else if (method === "Page.fileChooserOpened") {
    for (const ctx of running.values()) if (ctx.tab === tabId) ctx.chooser = { params, session: src.sessionId };
  } else if (method === "Input.dragIntercepted") {
    for (const ctx of running.values()) if (ctx.tab === tabId) ctx.dragged = params.data;
  } else if (method === "Page.downloadWillBegin") {
    for (const ctx of running.values()) if (ctx.tab === tabId) ctx.notes.push(`The page started a download: ${params.suggestedFilename}`);
  } else recordEvent(src, method, params);
});
