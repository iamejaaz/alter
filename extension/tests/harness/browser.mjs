import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const wait = (ms) => new Promise((res) => setTimeout(res, ms));

export async function until(check, what = "", ms = 8000) {
  const end = Date.now() + ms;
  let last;
  for (;;) {
    try {
      const got = await check();
      if (got) return got;
      last = null;
    } catch (e) {
      last = e;
    }
    if (Date.now() > end) throw new Error(`Not in time: ${what || check}${last ? ` (${last.message})` : ""}`);
    await wait(40);
  }
}

export function copyOf(from, bridge, change) {
  const to = mkdtempSync(join(tmpdir(), "alter-ext-"));
  cpSync(from, to, { recursive: true, filter: (path) => !/\/(tests|node_modules)$/.test(path) });
  const file = join(to, "bridge.js");
  writeFileSync(file, readFileSync(file, "utf8").replace("http://127.0.0.1:8765", bridge));
  change?.(to);
  return to;
}

export async function pages(answer) {
  const home = mkdtempSync(join(tmpdir(), "alter-pages-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=example.com", "-keyout", join(home, "key"), "-out", join(home, "cert")], { stdio: "ignore" });
  const server = createServer({ key: readFileSync(join(home, "key")), cert: readFileSync(join(home, "cert")) }, (req, res) => {
    const out = answer(req, res);
    if (typeof out === "string") res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(out);
  });
  await new Promise((res) => server.listen(0, "127.0.0.1", res));
  return {
    args: [`--host-resolver-rules=MAP *.example.com 127.0.0.1:${server.address().port}, MAP example.com 127.0.0.1:${server.address().port}, MAP example.org 127.0.0.1:${server.address().port}`, "--ignore-certificate-errors"],
    close: () => {
      server.closeAllConnections();
      server.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}

export async function browser({ chrome = process.env.CHROME, extension, args = [], profile } = {}) {
  const home = profile || mkdtempSync(join(tmpdir(), "alter-profile-"));
  const child = spawn(chrome, ["--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", `--user-data-dir=${home}`, "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", "--password-store=basic", "--window-size=1200,800", ...args, "about:blank"], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  const [, , , input, output] = child.stdio;
  const calls = new Map();
  const events = [];
  let n = 0;
  let rest = "";
  output.setEncoding("utf8");
  output.on("data", (part) => {
    rest += part;
    for (let at; (at = rest.indexOf("\0")) >= 0;) {
      const m = JSON.parse(rest.slice(0, at));
      rest = rest.slice(at + 1);
      if (!m.id) events.forEach((go) => go(m));
      else if (calls.has(m.id)) {
        const [ok, no] = calls.get(m.id);
        calls.delete(m.id);
        if (m.error) no(new Error(m.error.message));
        else ok(m.result);
      }
    }
  });
  input.on("error", () => {});
  output.on("error", () => {});
  const send = (method, params = {}, sessionId) => new Promise((ok, no) => {
    const id = ++n;
    calls.set(id, [ok, no]);
    setTimeout(() => calls.delete(id) && no(new Error(`No answer: ${method}`)), 30_000).unref();
    input.write(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }) + "\0");
  });
  const targets = async () => (await send("Target.getTargets", { filter: [{}] })).targetInfos;
  const find = (check, ms) => until(async () => (await targets()).find(check), `target ${check}`, ms);

  async function attach(targetId) {
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    const run = (method, params) => send(method, params, sessionId);
    const evaluate = async (code, ...given) => {
      const expression = typeof code === "function" ? `(${code})(${given.map((x) => JSON.stringify(x)).join()})` : code;
      const r = await run("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: false });
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    };
    const key = async (name, modifiers = 0) => {
      const codes = { Enter: 13, Escape: 27, Tab: 9, ArrowDown: 40, ArrowUp: 38 };
      const base = { key: name, code: name, windowsVirtualKeyCode: codes[name], modifiers };
      await run("Input.dispatchKeyEvent", { ...base, type: name === "Enter" ? "keyDown" : "rawKeyDown", ...(name === "Enter" && { text: "\r" }) });
      await run("Input.dispatchKeyEvent", { ...base, type: "keyUp" });
    };
    const clickAt = async (x, y) => {
      for (const type of ["mousePressed", "mouseReleased"]) await run("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
    };
    const click = async (selector) => {
      const [x, y] = await until(() => evaluate((s) => {
        const [css, words] = s.split(" >> ");
        const el = [...document.querySelectorAll(css)].find((one) => one.checkVisibility() && (!words || one.textContent.trim() === words));
        if (!el || el.disabled) return null;
        el.scrollIntoView({ block: "nearest" });
        const r = el.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      }, selector), selector);
      await clickAt(x, y);
    };
    const go = async (url) => {
      await run("Page.navigate", { url });
      await until(() => evaluate("document.readyState === 'complete' && location.href !== 'about:blank'"), url);
    };
    const shot = async (file) => writeFileSync(file, Buffer.from((await run("Page.captureScreenshot", { format: "png" })).data, "base64"));
    const type = (text) => run("Input.insertText", { text });
    const text = (selector) => evaluate((s) => [...document.querySelectorAll(s)].filter((el) => el.checkVisibility()).map((el) => el.innerText.trim()).join("\n"), selector);
    return { targetId, sessionId, run, evaluate, key, click, clickAt, go, shot, type, text };
  }

  async function page(url, options = {}) {
    const { targetId } = await send("Target.createTarget", { url: "about:blank", ...options });
    const one = await attach(targetId);
    await one.run("Page.enable");
    if (url) await one.go(url);
    return one;
  }

  if (extension) {
    const settings = await page("chrome://extensions");
    await settings.evaluate("chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true })");
    await send("Target.closeTarget", { targetId: settings.targetId });
  }
  const id = extension && (await send("Extensions.loadUnpacked", { path: extension })).id;
  const worker = async () => attach((await find((t) => t.type === "service_worker" && t.url.includes(id))).targetId);
  const press = async (tabUrl) => {
    const tab = (await targets()).filter((t) => t.type === "tab" && t.url.startsWith(tabUrl)).pop();
    await send("Extensions.triggerAction", { id, targetId: tab.targetId });
  };
  const close = async () => {
    const gone = new Promise((res) => child.on("exit", res));
    await send("Browser.close").catch(() => {});
    await Promise.race([gone, wait(4000)]);
    if (child.exitCode === null) child.kill("SIGKILL");
    if (!profile) rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  };
  return { id, send, targets, find, attach, page, worker, press, close, events, home };
}
