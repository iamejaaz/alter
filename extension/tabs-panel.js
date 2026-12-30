const CHAT_IDLE = 10 * 60_000;
const PAGE_CHARS = 40_000;
const SELECTION_CHARS = 5_000;

const onceFor = (ctx) => (turns[ctx.chat]?.turn === ctx.turn ? turns[ctx.chat].yes : []);
const panelTarget = (ctx, url) => (ctx.panel && ctx.target && ctx.target === siteOf(url) ? ctx.target : null);
const ownTab = (ctx, tabId) => given[tabId]?.chat === ctx.chat;
const openAsks = () => Object.values(turns).flatMap((turn) => turn.asks);

function asksChanged(chat) {
  tellSites(chat);
  showBadge();
  void saveTabState();
}

function turnOver(chat) {
  if (!turns[chat]) return;
  delete turns[chat];
  asksChanged(chat);
}

function dropAsksOf(tabId) {
  for (const [chat, turn] of Object.entries(turns)) {
    if (!turn.asks.some((ask) => ask.on === tabId)) continue;
    turn.asks = turn.asks.filter((ask) => ask.on !== tabId);
    asksChanged(chat);
  }
}

async function askInPanel(ctx, origin, tabId, title) {
  const tab = tabId == null || ownTab(ctx, tabId) ? null : tabId;
  const same = (one) => one.origin === origin && one.tab === tab;
  const turn = turns[ctx.chat];
  if (turn?.turn !== ctx.turn) throw new Error("This answer is over, so nothing was done.");
  if (turn.no.some(same)) return "deny";
  if (!turn.asks.some(same)) {
    turn.asks.push({ askId: crypto.randomUUID(), chat: ctx.chat, origin, tab, on: tabId ?? null, title: tab == null ? "" : flat(title || (await chrome.tabs.get(tab)).title).slice(0, 200) });
    asksChanged(ctx.chat);
  }
  const until = Math.min(Date.now() + 25_000, ctx.deadline - 1000);
  do {
    await sleep(ctx, 250);
    if (turns[ctx.chat] !== turn) throw new Error("This answer is over, so nothing was done.");
    if (turn.yes.some(same)) return "allow";
    if (turn.no.some(same)) return "deny";
  } while (Date.now() < until);
  return chatShown(ctx.chat) ? "waiting" : "unseen";
}

function answerSite({ chat, askId, allow }) {
  const turn = turns[chat];
  const ask = turn?.asks.find((one) => one.askId === askId);
  if (!ask || !chatShown(chat)) return { ok: false };
  turn.asks = turn.asks.filter((one) => one !== ask);
  (allow === true ? turn.yes : turn.no).push({ origin: ask.origin, tab: ask.tab });
  asksChanged(chat);
  return { ok: true };
}

const notOpen = (id) => new Error(`Tab ${id} is not open to this chat. Use the tab the user sent, or tab_open.`);

async function panelTabs(ctx) {
  const ids = Object.keys(given).map(Number).filter((id) => ownTab(ctx, id));
  return (await Promise.all(ids.map((id) => chrome.tabs.get(id).catch(() => null)))).filter(Boolean);
}

async function sharedTabs(ctx) {
  return (await alterTabs()).filter((tab) => !ownTab(ctx, tab.id) && opened[tab.id] === undefined);
}

async function pickPanelTab(ctx, act) {
  const { args } = ctx;
  const mine = await panelTabs(ctx);
  const last = chatOf(ctx).last;
  const want = args.tab != null ? Number(args.tab) : last;
  const tab = mine.find((t) => t.id === want);
  if (tab) return tab;
  if (args.tab != null) {
    const other = (await sharedTabs(ctx)).find((t) => t.id === want);
    if (!other) throw notOpen(args.tab);
    await requireSite(ctx, other.url, other.id, other.title);
    return other;
  }
  if (act && mine.length) throw new Error("Say which tab to use. Call tabs_list, read the page you want, then try again with its tab id.");
  const first = mine.find((t) => t.active) || mine[0];
  if (!first) throw new Error("No tab is open to this chat yet. Use tab_open with a URL, or ask the user to send the page from the panel.");
  return first;
}

async function listPanelTabs(ctx) {
  const { last } = chatOf(ctx);
  const mine = await panelTabs(ctx);
  const others = (await sharedTabs(ctx)).map((tab) => tab.id);
  const lines = await Promise.all(mine.map(async (t) => {
    const mark = t.id === last ? " (last used)" : "";
    return (await allowedFor(ctx, t.id, t.url)) ? `${t.id}${mark}: ${flat(t.title)}\n  ${redact(t.url)}` : `${t.id}${mark}: on ${siteOf(t.url) || "a page that is not a website"}, not allowed yet`;
  }));
  return { text: [
    mine.length ? `These tabs are in ${browserName() || "the user's browser"}.\n${lines.join("\n")}` : "No tab is open to this chat. Use tab_open with a URL, or ask the user to send the page from the panel.",
    others.length && `The user shared more tabs with Alter: ${others.join(", ")}. This chat has to ask before it can use one.`,
  ].filter(Boolean).join("\n") };
}

async function siteForPanel(ctx) {
  const want = ctx.args.tab != null ? Number(ctx.args.tab) : chatOf(ctx).last;
  const tab = want != null && (await chrome.tabs.get(want).catch(() => null));
  if (!tab || !(await allowedFor(ctx, tab.id, tab.url))) return { text: "" };
  const { nodes } = refs.get(`${tab.id}:${ctx.chat}`) || {};
  return { text: siteOf(tab.url), names: Object.fromEntries((ctx.args.refs || []).map((ref) => [ref, nodes?.get(Number(ref))?.shown]).filter(([, name]) => name)) };
}

async function keepArrival(ctx) {
  const origin = ctx.arriving;
  ctx.arriving = null;
  if (origin && ownTab(ctx, ctx.tab) && siteOf((await chrome.tabs.get(ctx.tab)).url) === origin) given[ctx.tab].origin = origin;
}

function takeBack(chat) {
  for (const [id, tab] of Object.entries(given)) {
    if (tab.chat !== chat || tab.by !== "send") continue;
    delete given[id];
    for (const ctx of running.values()) if (ctx.chat === chat && ctx.tab === Number(id)) endCommand(ctx, "The user took this tab away from the chat.");
  }
  void saveTabState();
}

function chatEnded(chat) {
  turnOver(chat);
  if (!chatShown(chat)) takeBack(chat);
}

function dropIdleChats() {
  for (const chat of new Set([...Object.keys(turns), ...Object.values(given).filter((one) => one.by === "send").map((one) => one.chat)])) {
    const busy = [...running.values()].some((ctx) => ctx.chat === chat);
    if (!busy && !chatShown(chat) && Date.now() - (chats[chat]?.at || 0) > CHAT_IDLE) chatEnded(chat);
  }
}

async function stopInAlter(chat) {
  const r = await postBridge("/chat/do", { do: "stop", id: crypto.randomUUID(), chat });
  const id = windowOf(chat);
  if (r?.ok && id != null) void order(id, { type: "unsent", chat, text: r.body.unsent || [] });
}

function readShownPage(origin, path, most, selected) {
  if (location.origin !== origin || location.pathname !== path) return { moved: true };
  const clean = (text) => String(text || "").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").replace(/\n{3,}/g, "\n\n").trim();
  const only = (selector) => {
    const all = [...document.querySelectorAll(selector)].filter((el) => el.checkVisibility()).map((el) => clean(el.innerText)).filter((text) => text.length > 200);
    return all.length === 1 ? all[0] : "";
  };
  const whole = only("main, [role=main]") || clean(document.body?.innerText);
  const article = only("article");
  const visible = (el) => el.checkVisibility() || getComputedStyle(el).display === "contents";
  const seen = (frame) => {
    let { right, bottom } = frame.getBoundingClientRect();
    for (let at = frame; at; at = at.parentElement || at.getRootNode().host) {
      right += at.scrollLeft;
      bottom += at.scrollTop;
    }
    return frame.clientWidth > 4 && frame.clientHeight > 4 && right > 0 && bottom > 0 && frame.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  };
  const wordsIn = (root) => (root.body ? root.body.innerText : [...root.children].filter((el) => !/^(STYLE|SCRIPT|TEMPLATE)$/.test(el.tagName) && visible(el)).map((el) => el.innerText).join("\n"));
  const inner = [];
  const words = [];
  let room = most;
  const dig = (root) => {
    for (const el of root.querySelectorAll("*")) {
      const deep = el.shadowRoot || (/^I?FRAME$/.test(el.tagName) && el.contentDocument);
      if (!deep || room < 0 || !(el.shadowRoot ? visible(el) : seen(el))) continue;
      const text = clean(wordsIn(deep));
      inner.push(deep);
      words.push(text);
      room -= text.length;
      dig(deep);
    }
  };
  dig(document);
  const typed = [document, ...inner].flatMap((root) => [...root.querySelectorAll("textarea, input:is([type=text], [type=search], [type=email], [type=tel], [type=url], [type=number], [type=date], :not([type]))")])
    .filter((el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && el.value.trim() && !/\b(cc-|one-time-code|(current|new)-password)/.test(el.autocomplete))
    .map((el) => `${clean(el.labels?.[0]?.innerText || el.getAttribute("aria-label") || el.placeholder || el.name).split("\n")[0].slice(0, 100) || "Field"}: ${clean(el.value)}`);
  const text = [article.length * 2 > whole.length ? article : whole, ...words].filter(Boolean).join("\n\n");
  const fields = typed.length ? `\n\nTyped in the fields of the page:\n${typed.join("\n")}` : "";
  let field = document.activeElement;
  let selection = clean(getSelection());
  for (let deep; (deep = field?.shadowRoot || (inner.includes(field?.contentDocument) && field.contentDocument)); field = deep.activeElement) selection = clean(deep.getSelection?.()) || selection;
  if (field?.type === "password") selection = "";
  return { origin: location.origin, path: location.pathname, title: clean(document.title), selection: selection.slice(0, selected), text: (text.slice(0, Math.max(0, most - fields.length)) + fields).trim().slice(0, most), cut: text.length + fields.length > most };
}

const inTime = (work, ms) => Promise.race([work.catch(() => null), new Promise((done) => setTimeout(done, ms, null))]);

async function sharePage({ chat, tabId, origin, path, emptyOk }) {
  const now = () => chrome.tabs.get(tabId).catch(() => null);
  let tab = await now();
  for (let i = 0; i < 12 && tab && tab.status !== "complete"; i++) {
    await new Promise((done) => setTimeout(done, 250));
    tab = await now();
  }
  const no = (why) => ({ ok: false, why, tab: tab ? { url: tab.url, title: tab.title } : null });
  if (!tab) return no("closed");
  if (!siteOf(tab.url)) return no("unreadable");
  const got = await inTime(chrome.scripting.executeScript({ target: { tabId }, func: readShownPage, args: [origin, path, PAGE_CHARS, SELECTION_CHARS], injectImmediately: true }), 5000);
  const page = got?.[0]?.result;
  tab = await now();
  if (!tab) return no("closed");
  if (!page) return no("unreadable");
  if (page.moved || page.origin !== origin || page.path !== path) return no("moved");
  if (!page.text && !page.selection && emptyOk !== true) return no("empty");
  for (const [id, one] of Object.entries(given)) if (one.chat === chat && one.by === "send" && Number(id) !== tabId) delete given[id];
  given[tabId] = { chat, origin, by: ownTab({ chat }, tabId) ? given[tabId].by : "send" };
  Object.assign((chats[chat] ||= {}), { last: tabId, at: Date.now() });
  await saveTabState();
  return { ok: true, page: { tab: tabId, url: (origin + path).slice(0, 500), title: page.title.slice(0, 200), selection: page.selection, text: page.text, cut: page.cut } };
}
