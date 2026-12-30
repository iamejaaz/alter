const $ = (id) => document.getElementById(id);
const make = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children.filter((child) => child != null && child !== false));
  return el;
};
const button = (label, act, className = "") => {
  const el = make("button", { type: "button", className, textContent: label });
  ALTER.onAction(el, "click", act);
  return el;
};
const ICONS = {
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>',
  site: '<svg class="site" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18"/></svg>',
};
const iconButton = (name, label, act) => {
  const el = button("", act, "icon");
  el.innerHTML = ICONS[name];
  el.title = label;
  el.setAttribute("aria-label", label);
  return el;
};

const box = $("text");
const log = $("chat");
const extra = /^#window=(\d+)$/.exec(location.hash);
const S = {
  windowId: extra ? Number(extra[1]) : null,
  link: "looking", home: null, saved: null, browser: "",
  chat: null, known: false, view: null, gone: false, stopped: false, model: "",
  sending: null, retry: null, siteAsks: [], done: new Set(), empty: null,
  page: null, off: null, unreadable: null, agreed: false,
  flash: null, updated: false, other: false, notices: [], scroll: null,
};
const talk = createTalk({
  request: post,
  share: (what) => ALTER.send({ type: "panel-share", read: true, ...what }),
});
let port;
let turn = new AbortController();
const switched = () => {
  turn.abort();
  turn = new AbortController();
};

const seen = () => document.visibilityState === "visible" && innerWidth > 0;
const untilSeen = async () => {
  while (!seen()) await pause(200);
};

const sendingHere = () => (S.sending?.chat === S.chat ? S.sending : null);
const running = () => (sendingHere() && !S.sending.asked ? S.view?.running ?? false : S.started || S.view?.running) ?? null;
const asks = () => (S.view?.asks || []).filter((ask) => !S.done.has(ask.id));

let said = "";
function tell(always) {
  const state = { type: "state", windowId: S.windowId, visible: seen(), since: performance.timeOrigin, extra: !!extra, chat: S.chat, running: S.chat ? running() : false, asks: asks().length };
  const text = JSON.stringify(state);
  if (!port || (text === said && !always)) return;
  said = text;
  port.postMessage(state);
}

function connect() {
  port = chrome.runtime.connect({ name: "panel" });
  port.onDisconnect.addListener(() => {
    port = null;
    setTimeout(connect, 50);
  });
  port.onMessage.addListener(async (m) => {
    if (m.type === "toggle") {
      void save(true);
      return window.close();
    }
    await loaded;
    if (m.type === "sites") {
      S.siteAsks = m.asks.filter((ask) => ask.chat === S.chat);
      render();
    } else if (m.type === "working") {
      S.other = m.other;
      render();
    } else if (m.type === "updated") {
      S.updated = true;
      render();
    } else if (m.type === "unsent") {
      if (m.chat === S.chat) S.stopped = true;
      takeUnsent(m.chat, m.text);
    } else if (m.type === "start") starts = starts.then(() => startPlugin(m)).catch(() => {});
  });
  tell(true);
}
let starts = Promise.resolve();
let isLoaded = false;
let setLoaded;
const loaded = new Promise((done) => (setLoaded = done));

let saving = 0;
let savedAt = 0;
async function save(now) {
  if (!isLoaded) return;
  clearTimeout(saving);
  if (!now && Date.now() - savedAt < 300) return void (saving = setTimeout(save, 300, true));
  savedAt = Date.now();
  const chat = S.known ? S.chat : null;
  const state = { chat, draft: keptDraft(box.value, S.sending), off: S.off, scroll: nearBottom(log) ? null : log.scrollTop, sent: chat && talk.sent[chat] ? talk.sent[chat] : "", at: Date.now() };
  await chrome.storage.local.set({ [`panel:${S.windowId}`]: state, panelLast: { chat, draft: "" } });
}

function putBack(text) {
  if (!text.trim()) return render();
  box.value = joined(text, box.value);
  void save();
  render();
}

function takeUnsent(chat, texts) {
  if (texts.length) delete talk.sent[chat];
  putBack(joined(...texts));
}

function flash(text, label, act) {
  S.flash = text ? { text, label, act } : null;
  render();
}

const openAlter = async (chat) => {
  const r = await talk.act({ do: "show", ...(chat && { chat }) });
  if (!r.ok) flash(r.error);
};

function setChat(chat, known) {
  if (S.sending?.done) S.sending = null;
  Object.assign(S, { chat, known, view: null, gone: false, stopped: false, started: false, model: "", siteAsks: [], empty: null, flash: null, scroll: null });
  switched();
  tell();
  void save();
  render();
}

function newChat() {
  const old = S.chat;
  if (old) void ALTER.send({ type: "panel-share", chat: old, read: false });
  setChat(null, false);
  box.focus();
}

async function stop() {
  const chat = S.chat;
  if (!chat || !running()) return;
  void chrome.runtime.sendMessage({ type: "tabs-stop", chat }).catch(() => {});
  const r = await talk.act({ do: "stop", chat });
  if (!r.ok) return flash(r.error);
  if (S.chat === chat) Object.assign(S, { stopped: true, started: false });
  takeUnsent(chat, r.body.unsent || []);
}

const choice = () => {
  if (S.known) return { connection: S.view?.connection || "", model: S.model || S.view?.model || "" };
  return firstChoice(S.home, S.saved);
};

function lost(r) {
  S.link = r.state === "old" ? "old" : "closed";
  switched();
  render();
}

function whyNot(r, page, plugin) {
  if (r.why === "moved" || r.why === "closed") {
    return void lookAtPage().then(() => flash(!plugin ? MOVED : r.why === "closed" ? "The page was closed." : "The page changed. Click the button on the page again."));
  }
  if (r.why === "unreadable") {
    S.unreadable = page?.url;
    return renderPage();
  }
  if (r.state !== "connected") return lost(r);
  if (r.code === "no_connection" || r.code === "unknown_chat") return flash(r.error, "New chat", newChat);
  if (r.code === "has_folder") return flash(r.error, "Open in Alter", () => openAlter(S.chat));
  flash(r.error);
}

async function send({ text, fromBox, page, withPage, plugin, label }) {
  if (S.sending) return;
  const isNew = !S.known;
  if (isNew && !S.chat) S.chat = uuid();
  const chat = S.chat;
  const id = S.retry?.chat === chat && S.retry.text === text ? S.retry.id : uuid();
  const at = S.view?.count || 0;
  if (S.view?.error || S.view?.notice || S.stopped) delete talk.sent[chat];
  S.sending = { chat, text, label: label || text, fromBox, page: page && { title: page.title, site: page.site }, at };
  Object.assign(S, { flash: null, empty: null, stopped: false, gone: false });
  if (fromBox) box.value = "";
  tell();
  render();
  stickBottom(log);
  const { connection, model } = choice() || {};
  const r = await talk.send({ id, chat, isNew, browser: S.browser, text, page, withPage, connection, model, plugin, onBoot: loadHome });
  const mine = S.chat === chat;
  if (r.ok) {
    Object.assign(S, { retry: null });
    S.sending.done = true;
    if (mine) {
      S.sending.asked = true;
      S.known = true;
      S.started = r.body.how === "started";
      if (isNew) switched();
    }
    if (!mine || S.sending.arrived) S.sending = null;
    void loadHome();
  } else {
    S.sending = null;
    S.retry = r.asked && (r.state === "closed" || r.code === "no_answer") ? { chat, text, id } : null;
    if (mine && isNew && !S.retry) S.chat = null;
    if (fromBox) box.value = joined(text, box.value);
    if (r.why === "empty") S.empty = { text, fromBox };
    else whyNot(r, page, plugin);
  }
  void save(true);
  tell();
  render();
}

const pageToSend = () => (S.page?.readable && S.page.full !== S.off && S.page.url !== S.unreadable ? S.page : null);

async function submit(withoutPage, withPage) {
  if (!box.value.trim() || S.sending || blocked()) return;
  const shown = S.page?.url;
  if (S.link !== "connected") {
    const r = await talk.hello();
    if (!r.ok) return lost(r);
    S.link = "connected";
    if (!S.home) await loadHome();
  }
  if (!choice()) return render();
  await lookAtPage();
  if (!withoutPage && shown && S.page?.url !== shown) return flash(MOVED);
  const text = box.value.trim();
  if (!text) return;
  if (text.length > LIMITS.text) return flash(SAID.too_big);
  await send({ text, fromBox: true, page: withoutPage ? null : pageToSend(), withPage });
}

async function again() {
  const last = [...(S.view?.messages.values() || [])].filter((m) => m.role === "user").pop();
  if (!last) return;
  if (!last.page) return send({ text: last.text, page: null });
  await lookAtPage();
  const now = S.page && { title: safeText(S.page.title).slice(0, LIMITS.title), site: S.page.site };
  if (!samePage(now, { ...last.page, site: last.page.site?.replace(/^www\./, "") })) {
    if (!box.value.includes(last.text)) putBack(last.text);
    return flash(MOVED);
  }
  await send({ text: last.text, page: pageToSend() });
}

async function startPlugin({ key, action, tabId, origin, path }) {
  while (S.sending) await pause(100);
  newChat();
  if (!S.home) await loadHome();
  const { panels } = await chrome.storage.local.get("panels");
  const label = panels?.panels.find((panel) => panel.key === key)?.start.find((one) => one.id === action)?.label || "Alter";
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  const page = { ...pageOf(tab), tabId, origin, path, url: origin + path };
  await send({ text: "", label, page, withPage: "any", plugin: { key, action } });
}

async function loadHome() {
  const r = await talk.act({ do: "home" });
  if (r.ok) {
    Object.assign(S, { home: r.body, agreed: true });
    renderPage();
  }
  S.starting = r.code === "starting";
  render();
  return r;
}

function chatGone() {
  if (S.sending?.done) S.sending = null;
  Object.assign(S, { gone: true, known: false, view: null, stopped: false });
}

async function openChat() {
  const chat = S.chat;
  const r = await talk.act({ do: "open", chat });
  if (S.chat === chat && r.code === "unknown_chat") chatGone();
  render();
  return r;
}

function takeView(got) {
  const before = S.view;
  const now = mergeView(before, got);
  if (before && now.rev === before.rev) return;
  S.view = now;
  S.started = false;
  if (now.running && !before?.running) S.stopped = false;
  if (S.model && S.model === now.model) S.model = "";
  const sending = sendingHere();
  if (sending) {
    const there = [...now.messages.values()].some((m) => m.role === "user" && m.i >= sending.at && (m.text === sending.text || sending.plugin)) || now.queued?.includes(sending.text);
    if (sending.done) S.sending = null;
    else if (there) sending.arrived = true;
  }
  if (before?.running && !now.running) {
    const last = [...now.messages.values()].sort((a, b) => a.i - b.i).pop();
    const words = make("div", { innerHTML: mini(last?.role === "assistant" ? last.text : "") }).textContent;
    $("live").textContent = now.error || words.slice(0, 2000) || "Stopped.";
    void loadHome();
  }
}

async function follow() {
  while (S.link === "connected") {
    await untilSeen();
    const { signal } = turn;
    const chat = S.known ? S.chat : null;
    if (!chat) {
      await Promise.race([pause(usable() ? 5000 : 2500), new Promise((done) => signal.addEventListener("abort", done))]);
      if (signal.aborted) continue;
      const r = await talk.hello();
      if (!r.ok) return r;
      if (r.moved || !usable()) await loadHome();
      continue;
    }
    const same = S.view?.chat === chat && S.view.boot === talk.boot;
    const r = await talk.watch({ chat, boot: talk.boot, after: same ? S.view.rev : 0 }, signal);
    if (signal.aborted || S.chat !== chat) continue;
    if (r.state !== "connected") return r;
    if (r.code === "unknown_chat") chatGone();
    else if (!r.ok) await pause(1000);
    else if (r.body.gone) {
      await talk.hello();
      const back = await openChat();
      if (back.state !== "connected") return back;
      if (!back.ok) await pause(500);
      S.view = null;
    } else takeView(r.body);
    tell();
    render();
    if (S.view?.running) await pause(60);
  }
}

async function pairing(type, more) {
  const now = await ALTER.send({ type, ...more });
  if (!LINK[now?.state]) return;
  if (now.state === "connected") return again_();
  if (now.state === "closed") S.link = "closed";
  else {
    S.link = "pair";
    showLink(now);
  }
  render();
}
let again_ = () => {};

async function live() {
  for (;;) {
    await untilSeen();
    const r = await talk.hello();
    if (r.ok) {
      const first = await loadHome();
      if (first.state === "connected") {
        S.link = "connected";
        if (S.known) await openChat();
        render();
        if (S.starting) {
          await pause(1000);
          continue;
        }
        await follow();
        if (seen()) {
          await pause(500);
          continue;
        }
      }
    } else if (r.state === "closed") {
      S.link = "closed";
      render();
    } else if (S.link !== "pair" || PAIRING.includes(linkState)) await pairing("pair-state");
    else if (r.state === "old") {
      S.link = "pair";
      showLink({ state: "old" });
      render();
    }
    await Promise.race([pause(PAIRING.includes(linkState) && S.link === "pair" ? 1000 : 2000), new Promise((done) => (again_ = done))]);
  }
}

const usable = () => (S.home?.connections || []).some((c) => !c.off);
const blocked = () => !!S.view?.blocked || S.gone;

async function lookAtPage() {
  const [tab] = await chrome.tabs.query({ active: true, windowId: S.windowId }).catch(() => []);
  const page = pageOf(tab);
  if (page && S.off && S.off !== page.full) {
    S.off = null;
    void save();
  }
  if (S.unreadable !== page?.url) S.unreadable = null;
  if (S.page?.url !== page?.url && S.flash?.text === MOVED) S.flash = null;
  S.page = page;
  renderPage();
}

function noticeNow() {
  if (S.link === "closed") return { text: CLOSED };
  if (S.link !== "connected") return null;
  if (S.starting) return { text: SAID.starting };
  if (S.gone) return { text: SAID.deleted, label: "New chat", act: newChat };
  if (S.view?.blocked === "no_connection") return { text: SAID.no_connection, label: "New chat", act: newChat };
  if (S.view?.blocked === "has_folder") return { text: SAID.has_folder, label: "Open in Alter", act: () => openAlter(S.chat) };
  if (S.flash) return S.flash;
  if (S.updated && !S.other && !running()) return { text: "Alter was updated.", label: "Reload", act: () => save(true).then(() => chrome.runtime.reload()) };
  if (S.other) return { text: "A chat is using your browser.", label: "Stop", act: () => void chrome.runtime.sendMessage({ type: "tabs-stop" }).catch(() => {}) };
  if (S.notices.length) return { text: S.notices[0], x: dropNotice };
  return null;
}

async function dropNotice() {
  S.notices = S.notices.slice(1);
  await chrome.storage.local.set({ notices: S.notices });
  render();
}

function renderNotice() {
  const now = noticeNow();
  const bar = $("notice");
  const key = now ? `${now.text} ${now.label || ""}` : "";
  if (bar.dataset.key === key) return;
  bar.dataset.key = key;
  bar.hidden = !now;
  bar.replaceChildren();
  if (!now) return;
  bar.append(make("span", { textContent: now.text }));
  if (now.label) bar.append(button(now.label, now.act, "ghost"));
  if (now.x) bar.append(iconButton("x", "Dismiss", now.x));
}

const drawn = new Map();
const samePage = (a, b) => !!a && !!b && a.title === b.title && a.site === b.site;
function drawMessage(m, before) {
  if (m.role === "assistant") return make("div", { className: "answer", innerHTML: mini(m.text) });
  const { page } = m;
  const notes = [
    page && !samePage(page, before) && [page.title, page.site?.replace(/^www\./, "")].filter(Boolean).join(" · "),
    page?.selection && "Selected text included",
    page?.cut && "Only the first part of this page was sent.",
    m.note,
  ].filter(Boolean);
  return make("div", { className: "user" }, make("div", { className: "bubble", innerHTML: linked(m.text) }), ...notes.map((note) => make("small", { textContent: note })));
}

const fold = make("details", { className: "steps" }, make("summary"), make("ol"));
function drawSteps(top, steps, list) {
  if (!steps.length) {
    fold.open = false;
    return fold.remove();
  }
  const key = JSON.stringify(steps);
  if (fold.dataset.key !== key) {
    fold.dataset.key = key;
    fold.firstChild.textContent = `${steps.length} step${steps.length === 1 ? "" : "s"}`;
    fold.lastChild.replaceChildren(...steps.map((step) => make("li", { textContent: step })));
  }
  const answer = list[list.findLastIndex((m) => m.role === "user") + 1];
  const before = answer ? drawn.get(answer.i).el : null;
  if (fold.parentNode !== top || fold.nextSibling !== before) top.insertBefore(fold, before);
}

function renderLog() {
  const { view } = S;
  const list = view ? [...view.messages.values()].sort((a, b) => a.i - b.i) : [];
  const last = list.at(-1);
  const top = $("log");
  for (const [i, one] of drawn) {
    if (view?.messages.get(i) === one.m) continue;
    if (!view?.messages.has(i)) {
      one.el.remove();
      drawn.delete(i);
    }
  }
  let next = top.firstChild;
  list.forEach((m) => {
    const one = drawn.get(m.i);
    if (one?.m !== m) {
      const el = drawMessage(m, list.findLast((one) => one.i < m.i && one.role === "user")?.page);
      if (next && next === one?.el) next = el;
      if (one) one.el.replaceWith(el);
      drawn.set(m.i, { m, el });
    }
    const { el } = drawn.get(m.i);
    if (next === fold) next = fold.nextSibling;
    if (next === el) next = el.nextSibling;
    else top.insertBefore(el, next);
  });
  drawSteps(top, view?.steps || [], list);

  const tail = [];
  const sending = sendingHere()?.arrived ? null : sendingHere();
  for (const text of view?.queued || []) if (!sending || text !== sending.text) tail.push(drawMessage({ role: "user", text, note: "Waiting" }));
  if (sending) tail.push(drawMessage({ role: "user", text: sending.label, page: sending.page }, list.findLast((one) => one.role === "user")?.page));
  const waits = !blocked() && (asks().length || S.siteAsks.length);
  if (running() || sending) {
    if (!waits) tail.push(make("div", { className: "step" }, make("span", { textContent: view?.running && view.step ? view.step : "Working" })));
  } else if (view?.error) tail.push(make("div", { className: "failed" }, make("span", { textContent: view.error }), last && button("Try again", again, "ghost")));
  else if (view?.notice || S.stopped) tail.push(make("div", { className: "quiet-line", textContent: view?.notice || "Stopped." }));
  const key = JSON.stringify(tail.map((el) => el.outerHTML));
  const under = $("tail");
  if (under.dataset.key !== key) {
    under.dataset.key = key;
    under.replaceChildren(...tail);
  }

  const rest = $("rest");
  if (!!view?.earlier !== !!rest) {
    if (rest) rest.remove();
    else {
      const link = button("Open in Alter for the rest.", () => openAlter(S.chat), "text");
      top.before(Object.assign(make("div", { id: "rest", className: "quiet-line" }, link)));
    }
  }
  const bare = !list.length && !tail.length;
  const empty = $("empty");
  empty.hidden = !bare || S.gone || (S.known && !view);
  if (!empty.hidden) renderEmpty(empty);
}

function renderEmpty(empty) {
  const all = S.home?.connections;
  const none = S.link === "connected" && all && !usable();
  const words = S.link === "looking" ? (S.slow ? "Looking for Alter…" : "") : none ? (all.length ? all[0].off : "Add a connection in Alter to start chatting.") : "Ask about this page or anything else.";
  if (empty.dataset.key === words) return;
  empty.dataset.key = words;
  empty.replaceChildren(make("div", { textContent: words }));
  if (none) empty.append(button("Open Alter", () => openAlter()));
}

function cardNow() {
  if (S.empty) {
    const { empty } = S;
    return { key: "empty", title: "No text found on this page. Alter can still look at it.", buttons: [["Send page anyway", () => (empty.fromBox ? submit(false, "any") : send({ text: empty.text, page: pageToSend(), withPage: "any" }))], ["Send without page", () => (empty.fromBox ? submit(true) : send({ text: empty.text }))], ["Cancel", () => (S.empty = null)]] };
  }
  const site = S.siteAsks[0];
  if (site) {
    const host = site.origin.replace(/^https?:\/\//, "");
    const reply = (allow) => async () => {
      const r = await ALTER.send({ type: "panel-site", chat: site.chat, askId: site.askId, allow });
      S.siteAsks = S.siteAsks.filter((one) => one !== site);
      if (!r?.ok) flash(SAID.gone);
    };
    return { key: `site ${site.askId}`, title: site.title ? `Let Alter use your tab "${site.title}" on ${host}?` : `Let Alter use ${host} in your browser?`, note: "Until this answer ends.", buttons: [["Allow this time", reply(true)], ["Don't allow", reply(false)]] };
  }
  const ask = asks()[0];
  if (!ask) return null;
  const key = JSON.stringify([ask.id, ask.kind, ask.title, ask.detail, ask.here, ask.always, ask.questions]);
  if (ask.kind === "question" && ask.here !== false && ask.questions?.length) return { key, ask, question: true };
  const reply = (allow, forChat) => () => answerAsk(ask, { allow, ...(forChat && { forChat }) });
  if (ask.here === false) return { key, title: ask.title, note: ask.detail || "Alter cannot show all of this here.", buttons: [["Open in Alter", () => openAlter(S.chat)], ["Don't allow", reply(false)]] };
  return { key, title: ask.title, detail: ask.detail, buttons: [[ask.always ? "Allow" : "Allow once", reply(true)], ...(ask.always ? [["Allow in this chat", reply(true, true)]] : []), ["Don't allow", reply(false)]] };
}

async function answerAsk(ask, more) {
  const { chat } = S;
  const body = { do: "answer", id: uuid(), chat, ask: ask.id, ...more };
  let r = await talk.act(body);
  if (r.state === "closed") r = await talk.act(body);
  if (r.ok || r.code === "gone") {
    S.done.add(ask.id);
    if (!r.ok) flash(r.error);
    return;
  }
  if (r.code === "not_here") return flash(r.error, "Open in Alter", () => openAlter(chat));
  throw new Error(r.error);
}

let cardKey = "";
let cardAt = 0;
function renderCard() {
  const now = blocked() && !S.siteAsks.length ? null : cardNow();
  const key = now?.key || "";
  if (key === cardKey) return;
  cardKey = key;
  cardAt = performance.now();
  const card = $("card");
  const held = card.contains(document.activeElement);
  card.hidden = !now;
  card.replaceChildren();
  if (held) box.focus();
  if (!now) return;
  if (now.question) return drawQuestion(now.ask, 0, {});
  $("live").textContent = now.title;
  card.append(make("h2", { id: "card-title", textContent: now.title }));
  if (now.detail || now.note) card.append(make("div", { className: "more" }, now.note && make("p", { textContent: now.note }), now.detail && make("div", { className: "detail", textContent: now.detail })));
  card.append(cardButtons(now.buttons));
}

function cardButtons(list) {
  const row = make("div", { className: "buttons" });
  for (const [at, [label, act]] of list.entries()) {
    row.append(button(label, async () => {
      if (performance.now() - cardAt < 500 || row.dataset.busy) return;
      row.dataset.busy = "yes";
      const failed = await Promise.resolve(act()).then(() => "", (e) => e.message);
      delete row.dataset.busy;
      if (failed) {
        row.parentElement?.querySelector(".err")?.remove();
        row.before(make("p", { className: "err", role: "alert", textContent: failed }));
      }
      tell();
      render();
    }, at ? "ghost" : ""));
  }
  return row;
}

function drawQuestion(ask, at, answers) {
  const card = $("card");
  const one = ask.questions[at];
  const many = !!one.multiSelect;
  const other = make("input", { type: "text", placeholder: "Other answer" });
  other.setAttribute("aria-label", "Other answer");
  const picked = () => [...card.querySelectorAll("fieldset input:checked")].map((el) => el.value);
  const value = () => (many ? [...picked(), other.value.trim()] : [other.value.trim() || picked()[0]]).filter(Boolean).join(", ");
  const choices = one.options.map((option) => {
    const input = make("input", { type: many ? "checkbox" : "radio", name: "answer", value: option.label });
    input.addEventListener("change", () => {
      if (!many) other.value = "";
      check();
    });
    return make("label", {}, input, make("span", {}, option.label, option.description && make("small", { textContent: option.description })));
  });
  const next = async () => {
    const said = { ...answers, [one.question]: value() };
    if (at + 1 === ask.questions.length) return answerAsk(ask, { allow: true, answers: said });
    cardAt = performance.now();
    drawQuestion(ask, at + 1, said);
  };
  const buttons = cardButtons([["Send", next], ["Skip", () => answerAsk(ask, { allow: false })]]);
  const [go] = buttons.children;
  const check = () => (go.disabled = !value());
  other.addEventListener("input", () => {
    if (!many && other.value.trim()) for (const el of card.querySelectorAll("fieldset input:checked")) el.checked = false;
    check();
  });
  other.addEventListener("keydown", (event) => {
    if (sends(event) && event.isTrusted && !go.disabled) go.click();
  });
  check();
  const count = ask.questions.length > 1 ? ` (${at + 1} of ${ask.questions.length})` : "";
  const title = make("h2", { id: "card-title", textContent: one.question + count });
  const list = make("fieldset", {}, ...choices);
  list.setAttribute("aria-labelledby", "card-title");
  card.replaceChildren(title, make("div", { className: "more" }, list, other), buttons);
  $("live").textContent = one.question;
}

function renderPage() {
  if (!S.agreed) return;
  const line = $("page");
  const { page } = S;
  const off = page?.readable && page.full === S.off;
  const state = !page ? "none" : !page.readable || page.url === S.unreadable ? "unreadable" : off ? "off" : "on";
  const key = JSON.stringify([state, page?.full, page?.title, page?.icon]);
  if (line.dataset.key === key) return;
  line.dataset.key = key;
  line.replaceChildren();
  if (state === "none") return;
  if (state === "unreadable") return line.append("Alter cannot read this page. You can still chat.");
  if (state === "off") {
    line.append(make("span", { textContent: "Page not included" }), button("Include", () => {
      S.off = null;
      void save();
      renderPage();
      box.focus();
    }, "text"));
    return;
  }
  const blank = () => {
    const el = document.createElement("template");
    el.innerHTML = ICONS.site;
    return el.content.firstChild;
  };
  const icon = /^(https?|data):/.test(page.icon) ? make("img", { alt: "", src: page.icon, referrerPolicy: "no-referrer" }) : blank();
  icon.addEventListener("error", () => icon.replaceWith(blank()));
  const name = make("span", { className: "name", title: `${page.title} ${page.url}` }, make("strong", { textContent: page.title }), make("span", { textContent: page.site }));
  line.append(icon, name, make("span", { className: "gap" }), iconButton("x", "Do not send this page", () => {
    S.off = page.full;
    if (S.chat) void ALTER.send({ type: "panel-share", chat: S.chat, read: false });
    void save();
    renderPage();
    box.focus();
  }));
}

function renderBox() {
  const now = choice();
  const c = S.home?.connections.find((one) => one.id === now?.connection);
  const model = c?.models.find((one) => one.id === now.model);
  const name = (model?.label !== "Default" && (model?.label || now?.model)) || c?.label || "";
  const pick = $("model");
  if (pick.textContent !== name) pick.textContent = name;
  pick.disabled = !name;
  pick.title = name ? `Model: ${name}` : "";
  const off = blocked();
  box.disabled = off;
  $("box").classList.toggle("off", off);
  box.placeholder = S.view?.count || sendingHere() ? "Reply" : "Ask Alter";
  const busy = !!running() && !off;
  const text = !!box.value.trim();
  $("stop").hidden = !busy;
  $("send").hidden = busy && !text;
  $("send").disabled = off || !text || !!S.sending || (S.link === "connected" && !!S.home && !choice());
}

let drawing = false;
function render() {
  if (drawing) return;
  drawing = true;
  queueMicrotask(() => {
    drawing = false;
    const linking = S.link === "pair" || S.link === "old";
    if (S.link === "old") showLink({ state: "old" });
    $("link").hidden = !linking;
    for (const id of ["chat", "foot"]) $(id).hidden = linking;
    const title = S.view?.title || "Alter";
    $("title").textContent = title;
    $("title").title = title;
    $("show").hidden = !S.known;
    $("recent").disabled = S.link !== "connected";
    renderNotice();
    pinToBottom(log, () => {
      renderLog();
      if (linking) $("card").hidden = true;
      else renderCard();
      renderBox();
    });
    if (S.scroll != null && S.view) {
      log.scrollTop = S.scroll;
      S.scroll = null;
    }
  });
}

attachLink(pairing);
ALTER.onAction($("new"), "click", newChat);
ALTER.onAction($("close"), "click", () => {
  void save(true);
  window.close();
});
ALTER.onAction($("show"), "click", () => openAlter(S.chat));
ALTER.onAction($("stop"), "click", stop);
ALTER.onAction($("send"), "click", () => submit());

attachAlterChoice($("recent"), () => {
  const recent = S.home?.recent || [];
  return { value: S.known ? S.chat : "", options: [
    ...(recent.length ? recent.map((one) => ({ value: one.chat, label: one.title || "Alter", aside: one.running ? "working" : ago(one.at), running: one.running })) : [{ value: "none", label: "No chats yet.", disabled: true }]),
    { value: "settings", label: "Settings", action: true },
  ] };
}, (value) => {
  if (value === "settings") return chrome.runtime.openOptionsPage();
  setChat(value, true);
  void openChat();
  box.focus();
});
const fresh = () => S.link === "connected" && void loadHome();
$("recent").addEventListener("pointerenter", fresh);
$("recent").addEventListener("focus", fresh);

attachAlterChoice($("model"), () => {
  const now = choice();
  return { value: now ? JSON.stringify([now.connection, now.model]) : "", options: modelRows(S.home?.connections || [], S.known ? S.view?.connection : "") };
}, (value) => {
  const [connection, model] = JSON.parse(value);
  S.saved = { connection, model };
  if (S.known) S.model = model;
  void chrome.storage.local.set({ panelModel: S.saved });
  render();
  box.focus();
});

box.addEventListener("input", () => {
  if (S.empty) S.empty = null;
  void save();
  render();
});
box.addEventListener("keydown", (event) => {
  if (!sends(event) || !event.isTrusted) return;
  event.preventDefault();
  void submit();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !event.defaultPrevented && event.isTrusted && !event.isComposing) void stop();
});
log.addEventListener("scroll", () => void save(), { passive: true });
document.addEventListener("visibilitychange", () => {
  tell(true);
  if (seen()) void lookAtPage();
});
addEventListener("resize", () => tell());
addEventListener("pagehide", () => void save(true));
addEventListener("focus", () => document.activeElement === document.body && box.focus());
const look = (windowId) => (windowId == null || windowId === S.windowId) && void lookAtPage();
chrome.tabs.onActivated.addListener((info) => look(info.windowId));
chrome.tabs.onUpdated.addListener((id, change, tab) => tab.active && (change.url || change.title || change.favIconUrl || change.status) && look(tab.windowId));
chrome.tabs.onReplaced.addListener(() => look());

(async () => {
  setTimeout(() => {
    S.slow = true;
    render();
  }, 300);
  S.windowId ??= (await chrome.windows.getCurrent()).id;
  connect();
  await untilSeen();
  const key = `panel:${S.windowId}`;
  const kept = await chrome.storage.local.get([key, "panelLast", "panelModel", "browserId", "notices", "token"]);
  const mine = kept[key] || kept.panelLast || {};
  Object.assign(S, { agreed: !!kept.token, saved: kept.panelModel || null, browser: kept.browserId || "", notices: kept.notices || [], off: mine.off || null, scroll: mine.scroll ?? null });
  if (mine.chat) {
    Object.assign(S, { chat: mine.chat, known: true });
    if (mine.sent) talk.sent[mine.chat] = mine.sent;
  }
  box.value = joined(mine.draft, box.value);
  isLoaded = true;
  setLoaded();
  box.focus();
  tell();
  await lookAtPage();
  render();
  void live();
})();
