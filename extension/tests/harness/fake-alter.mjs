import { createHmac, randomUUID } from "node:crypto";
import { createServer } from "node:http";

const TOKEN = "test-pairing-value";
const LIMITS = { "/chat/do": 256 * 1024, "/chat/watch": 4096, "/browser/next": 4096, "/browser/result": 32 * 1024 * 1024 };
export const errors = {
  bad_request: [400, "This request is not valid."],
  starting: [409, "Alter is still starting. Try again in a moment."],
  no_answer: [409, "Alter did not answer in time. Try again."],
  unknown_chat: [409, "This chat is not in Alter any more."],
  no_connection: [409, "This chat's connection was removed. Start a new chat."],
  not_here_model: [409, "This connection cannot be used in the panel."],
  has_folder: [409, "This chat now works in a folder. Go on in Alter."],
  not_new: [409, "A plugin button needs a new chat."],
  not_for_page: [409, "This button does not belong to this page."],
  not_installed: [409, "This plugin is not installed in Alter any more."],
  gone: [409, "This question was already answered."],
  not_here: [409, "This is too long to show here. Open it in Alter."],
  not_for_chat: [409, "This can only be allowed once."],
  too_big: [413, "This message is too long."],
  too_many: [429, "Three panel chats are already working. Wait for one to finish."],
};
const REPEATED = ["send", "stop", "answer", "show"];

export const connections = [
  { id: "one", label: "Example AI", off: "", models: [{ id: "small", label: "Small" }, { id: "large", label: "Large" }] },
  { id: "two", label: "Second AI", off: "", models: [{ id: "other", label: "Other" }] },
];

const sign = (token, parts) => createHmac("sha256", token).update(parts.join("\n")).digest("hex");

export async function fakeAlter({ port = 0, token = TOKEN, watchWait = 20_000, echo = true } = {}) {
  const app = {
    token, boot: randomUUID(), tabs: true, old: false, silent: false, delay: 0, badProof: false, fail: {}, lose: 0,
    home: { recent: [], connections, usual: { connection: "one", model: "small" } },
    panels: { panels: [], missing: [], dropped: [] },
    chats: new Map(), held: new Set(), asks: 0, commands: [], results: [], requests: [], unsigned: [], waiting: new Set(), pair: null, unsent: [],
  };
  const nonces = new Set();
  const seen = new Map();

  app.wake = () => {
    for (const go of [...app.waiting]) go();
  };
  app.publish = (chat, change) => {
    const now = app.chats.get(chat) || { rev: 0, chat, title: "", running: false, step: "", steps: [], notice: "", error: "", blocked: "", connection: "one", model: "small", queued: [], earlier: false, messages: [], asks: [] };
    const next = { ...now, ...change, rev: now.rev + 1 };
    next.messages = next.messages.map((message, i) => {
      const old = now.messages[i];
      const same = old && JSON.stringify({ ...message, rev: 0, i }) === JSON.stringify({ ...old, rev: 0 });
      return same ? old : { at: Date.now(), ...message, i, rev: next.rev };
    });
    app.chats.set(chat, next);
    app.held.add(chat);
    app.asks = [...app.chats.values()].reduce((all, one) => all + one.asks.length, 0);
    app.wake();
    return next;
  };
  app.say = (chat, text, change = {}) => app.publish(chat, { messages: [...app.chats.get(chat).messages, { role: "assistant", text }], ...change });
  app.restart = () => {
    app.boot = randomUUID();
    app.held.clear();
    seen.clear();
    app.wake();
  };
  app.deleteChat = (chat) => {
    app.chats.delete(chat);
    app.held.delete(chat);
    app.wake();
  };
  app.command = (tool, args = {}, more = {}) => {
    const id = randomUUID();
    const done = new Promise((res) => app.results.push({ id, res }));
    app.commands.push({ id, tool, args, turn: "turn", wrote: 0, files: null, limit: 40_000, site: null, target: null, ...more });
    app.wake();
    return done;
  };
  app.onSend = ({ chat }) => echo && setTimeout(() => app.chats.has(chat) && app.say(chat, "Done.", { running: false }), 50);

  const until = async (ready, ms) => {
    const end = Date.now() + ms;
    while (!ready() && Date.now() < end) {
      await new Promise((res) => {
        const go = () => {
          clearTimeout(timer);
          app.waiting.delete(go);
          res();
        };
        const timer = setTimeout(go, end - Date.now());
        app.waiting.add(go);
      });
    }
  };
  const no = (code) => ({ status: errors[code][0], body: { error: errors[code][1], code } });

  const actions = {
    hello: () => ({ boot: app.boot, tabs: app.tabs }),
    home: () => ({ boot: app.boot, tabs: app.tabs, ...app.home }),
    open: ({ chat }) => {
      if (!app.chats.has(chat)) return no("unknown_chat");
      app.held.add(chat);
      return { ok: true };
    },
    send: (body) => {
      const { chat, text, page, plugin } = body;
      const now = app.chats.get(chat);
      if (now?.blocked) return no(now.blocked);
      if (plugin && now) return no("not_new");
      if ((text || "").length > 20_000 || (page?.text || "").length > 40_000) return no("too_big");
      const shown = plugin ? app.panels.panels.find((one) => one.key === plugin.key)?.start.find((one) => one.id === plugin.action)?.label : text;
      if (plugin && !shown) return no("not_installed");
      if (now?.running) {
        app.publish(chat, { queued: [...now.queued, text] });
        return { chat, how: "queued" };
      }
      const model = { connection: now?.connection || body.connection || "one", model: body.model || now?.model || "small" };
      const site = page && { title: page.title, site: new URL(page.url).host, cut: !!page.cut, selection: !!page.selection };
      app.publish(chat, { ...model, running: true, step: "Reading the page", steps: [], error: "", notice: "", title: now?.title || shown.slice(0, 40), messages: [...(now?.messages || []), { role: "user", text: shown, ...(site && { page: site }) }] });
      app.onSend(body);
      return { chat, how: now ? "followed" : "started" };
    },
    stop: ({ chat }) => {
      const now = app.chats.get(chat);
      if (!now) return no("unknown_chat");
      const unsent = now.queued;
      app.publish(chat, { running: false, step: "", queued: [], asks: [], notice: "Stopped." });
      return { ok: true, unsent };
    },
    answer: ({ chat, ask, allow, forChat }) => {
      const now = app.chats.get(chat);
      if (!now) return no("unknown_chat");
      const one = now.asks.find((x) => x.id === ask);
      if (!one) return no("gone");
      if (allow && !one.here) return no("not_here");
      if (forChat && !one.always) return no("not_for_chat");
      app.publish(chat, { asks: now.asks.filter((x) => x !== one) });
      return { ok: true };
    },
    show: () => ({ ok: true }),
  };

  const routes = {
    "POST /chat/do": async (body) => {
      if (typeof body.id !== "string" || !Object.hasOwn(actions, body.do) || "mode" in body) return no("bad_request");
      if (app.fail[body.do]) {
        const code = app.fail[body.do];
        delete app.fail[body.do];
        return typeof code === "string" ? no(code) : code;
      }
      if (!REPEATED.includes(body.do)) return actions[body.do](body);
      if (!seen.has(body.id)) seen.set(body.id, actions[body.do](body));
      return seen.get(body.id);
    },
    "POST /chat/watch": async ({ chat, boot, after }) => {
      if (boot === app.boot && !app.chats.has(chat)) return no("unknown_chat");
      if (boot !== app.boot || !app.held.has(chat)) return { gone: true };
      const started = app.boot;
      await until(() => app.boot !== started || !app.held.has(chat) || app.chats.get(chat).rev > after, watchWait);
      if (app.boot !== started) return { gone: true };
      const view = app.chats.get(chat);
      if (!view) return no("unknown_chat");
      return { boot: app.boot, ...view, count: view.messages.length, messages: view.messages.filter((m) => m.rev > after).map(({ rev, ...m }) => m) };
    },
    "POST /browser/next": async ({ asks = 0 }, left) => {
      await until(() => left() || app.commands.length || app.asks !== asks, watchWait);
      if (left()) return {};
      return app.commands.shift() || { id: null, asks: app.asks };
    },
    "POST /browser/result": async (body) => {
      if (body.started) return { ok: true };
      const at = app.results.findIndex((one) => one.id === body.id);
      if (at >= 0) app.results.splice(at, 1)[0].res(body);
      return { ok: true };
    },
    "GET /panels": async () => app.panels,
    "GET /connections": async () => [],
    "GET /ext-version": async () => ({ version: "1" }),
    "POST /update": async () => ({ ok: true, updated: false, head: "abc1234", commits: [] }),
  };
  const open = {
    "/pair": () => {
      if (app.pair?.refuse) return { status: 403, body: { error: app.pair.refuse } };
      app.pair = { id: randomUUID(), state: "waiting" };
      return { id: app.pair.id, code: "123 456", seconds: 120 };
    },
    "/pair/status": () => ({ state: app.pair?.state || "expired", ...(app.pair?.state === "allowed" && { token }) }),
  };

  const server = createServer(async (req, res) => {
    let text = "";
    req.setEncoding("utf8");
    for await (const part of req) text += part;
    const answer = (status, body, headers = {}) => {
      if (!res.writableEnded) res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
    };
    const { pathname } = new URL(req.url, "http://127.0.0.1");
    let body = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {}
    if (app.silent) {
      app.unsigned.push({ path: pathname, body });
      return req.socket.destroy();
    }
    if (app.delay) await new Promise((go) => setTimeout(go, app.delay));
    if (open[pathname]) {
      const out = open[pathname](body);
      return answer(out.status || 200, out.status ? out.body : out);
    }
    const { "x-alter-nonce": nonce = "", "x-alter-time": time = "", "x-alter-sign": mark = "", origin = "" } = req.headers;
    const good = nonce.length >= 16 && nonce.length <= 64 && !nonces.has(nonce) && Math.abs(Date.now() - Number(time)) < 60_000 && mark === sign(app.token, [req.method, req.url, nonce, time, text]);
    if (!good || (pathname.startsWith("/chat/") && !origin.startsWith("chrome-extension://"))) return answer(401, { error: "unauthorized" });
    nonces.add(nonce);
    app.requests.push({ path: pathname, body, bad: app.badProof });
    if (Buffer.byteLength(text) > (LIMITS[pathname] || 64 * 1024)) return answer(413, no("too_big").body);
    const route = app.old && pathname.startsWith("/chat/") ? null : routes[`${req.method} ${pathname}`];
    res.on("close", app.wake);
    const out = route ? await route(body, () => res.destroyed) : { status: 404, body: { error: "not found" } };
    if (app.lose && body.do === "send") {
      app.lose--;
      return req.socket.destroy();
    }
    const status = out.status || 200;
    const said = JSON.stringify(out.status ? out.body : out);
    if (!res.writableEnded) res.writeHead(status, { "Content-Type": "application/json", "X-Alter-Proof": app.badProof ? "0".repeat(64) : sign(app.token, [nonce, String(status), said]) }).end(said);
  });
  await new Promise((res) => server.listen(port, "127.0.0.1", res));
  app.port = server.address().port;
  app.url = `http://127.0.0.1:${app.port}`;
  app.sent = (what) => app.requests.map((r) => r.body).filter((body) => body.do === what);
  app.close = () => {
    server.closeAllConnections();
    return new Promise((res) => server.close(res));
  };
  return app;
}

if (process.argv[1] === import.meta.filename) {
  const app = await fakeAlter({ port: Number(process.argv[2]) || 0 });
  console.log(`${app.url}\nToken for the settings page: ${app.token}`);
}
