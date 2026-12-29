import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { errors, fakeAlter } from "./harness/fake-alter.mjs";
import { area, id, source, until } from "./harness/worker.mjs";

function load(app) {
  const local = area({ token: app?.token });
  const context = vm.createContext({
    URL, TextEncoder, AbortSignal, crypto, setTimeout, clearTimeout, console,
    chrome: { storage: { local } },
    fetch: (address, options) => fetch(address, { ...options, headers: { ...options.headers, Origin: `chrome-extension://${id}` } }),
  });
  for (const file of ["base.js", "bridge.js", "talk.js"]) vm.runInContext(source(file).replace("http://127.0.0.1:8765", app?.url || "http://127.0.0.1:9"), context, { filename: file });
  const get = (name) => vm.runInContext(name, context);
  const shared = [];
  const page = { tab: 5, url: "https://example.com/a", title: "Example", selection: "", text: "Page text", cut: false };
  const talk = (share = async (what) => (shared.push(what), { ok: true, page: { ...page } })) => context.createTalk({ request: get("post"), share });
  return { context, get, talk, shared, page, local };
}
const shown = { tabId: 5, origin: "https://example.com", path: "/a" };
const { context: pure, get } = load();
const plain = (value) => JSON.parse(JSON.stringify(value));

test("answers are drawn as text, never as page code", () => {
  const { mini } = pure;
  assert.equal(mini('<img src=x onerror="a()">'), "<p>&lt;img src=x onerror=&quot;a()&quot;&gt;</p>");
  assert.equal(mini("<details><summary>x</summary></details>").includes("<details"), false);
  for (const text of ["[x](javascript:alert)", "[x](data:text/html,1)", "[x](vbscript:1)", "![x](file:///a)"]) assert.doesNotMatch(mini(text), /<a |<img/);
  const odd = mini('[a](https://example.com/"onclick="x) https://example.com/?a=1&b="2 `<b>`');
  assert.doesNotMatch(odd, /onclick="|<b>/);
  assert.equal(mini("[Setup](https://example.com/a_b_c)"), '<p><a href="https://example.com/a_b_c" target="_blank" rel="noreferrer">Setup</a></p>');
  assert.equal(mini("See https://example.com/a. Next"), '<p>See <a href="https://example.com/a" target="_blank" rel="noreferrer">https://example.com/a</a>. Next</p>');
  assert.match(mini("![A picture](https://example.com/a.png)"), /<a href[^>]*>A picture<\/a>/);
});

test("the end of a sentence is not part of an address, and long lines are drawn at once", () => {
  assert.equal(get("mini")("(see https://example.com/a_(b)).").includes('href="https://example.com/a_(b)"'), true);
  assert.equal(get("mini")("See https://example.com/a).").includes('href="https://example.com/a"'), true);
  const from = performance.now();
  get("mini")(`https://example.com/${".".repeat(100_000)}b`);
  assert.ok(performance.now() - from < 2000);
});

test("lists, tables, code and quotes", () => {
  const { mini } = pure;
  assert.equal(mini("1. One\n2. Two\n   - Inner"), "<ol><li>One</li><li>Two<ul><li>Inner</li></ul></li></ol>");
  assert.equal(mini("3. Three\n\n4. Four"), '<ol start="3"><li>Three</li><li>Four</li></ol>');
  assert.equal(mini("| A | B |\n| --- | --- |\n| 1 | **2** |"), '<div class="table"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td><strong>2</strong></td></tr></tbody></table></div>');
  assert.equal(mini("```js\nif (a < b) {\n```"), "<pre><code>if (a &lt; b) {</code></pre>");
  assert.equal(mini("```\nnot closed"), "<pre><code>not closed</code></pre>");
  assert.equal(mini("> quoted\n\n# Title\ntext"), "<blockquote><p>quoted</p></blockquote><h3>Title</h3><p>text</p>");
  assert.equal(mini("a `**b**` *c* snake_case_name 2 * 3 * 4"), "<p>a <code>**b**</code> <em>c</em> snake_case_name 2 * 3 * 4</p>");
  assert.equal(mini(""), "");
  const start = Date.now();
  mini(`${"> ".repeat(500)}x\n${"[".repeat(20_000)}\n${"*a ".repeat(20_000)}\n${"`".repeat(20_000)}`);
  assert.ok(Date.now() - start < 1500, `slow: ${Date.now() - start}`);
});

test("a watch answer is joined with what is shown", () => {
  const { mergeView } = pure;
  const say = (i, text) => ({ i, role: "assistant", text });
  const one = mergeView(null, { boot: "b", chat: "c", rev: 1, count: 2, messages: [say(0, "a"), say(1, "b")] });
  const two = mergeView(one, { boot: "b", chat: "c", rev: 2, count: 3, messages: [say(1, "B"), say(2, "c")] });
  assert.deepEqual([...two.messages.values()].map((m) => m.text), ["a", "B", "c"]);
  assert.equal(mergeView(two, { boot: "b", chat: "c", rev: 1, count: 1, messages: [] }), two);
  assert.deepEqual([...mergeView(two, { boot: "b", chat: "c", rev: 3, count: 1, messages: [] }).messages.keys()], [0]);
  assert.equal(mergeView(two, { boot: "new", chat: "c", rev: 1, count: 1, messages: [say(0, "z")] }).messages.size, 1);
  const many = mergeView(null, { boot: "b", chat: "c", rev: 1, count: 100, messages: Array.from({ length: 100 }, (_, i) => say(i, "x")) });
  assert.deepEqual([many.messages.size, Math.min(...many.messages.keys())], [60, 40]);
});

test("a watch gives a gone view back after a restart", async (t) => {
  const app = await fakeAlter({ echo: false });
  t.after(app.close);
  const talk = load(app).talk();
  await talk.send({ chat: "c", isNew: true, browser: "b", text: "hello" });
  const { boot } = talk;
  assert.equal((await talk.watch({ chat: "c", boot, after: 0 })).body.count, 1);
  app.restart();
  assert.equal((await talk.watch({ chat: "c", boot, after: 1 })).body.gone, true);
  assert.equal((await talk.watch({ chat: "other", boot: app.boot, after: 0 })).code, "unknown_chat");
});

test("a send asks hello first, then reads the page", async (t) => {
  const app = await fakeAlter();
  t.after(app.close);
  const { talk, shared } = load(app);
  const one = talk();
  const r = await one.send({ chat: "c", isNew: true, browser: "b", text: "review this", page: shown, connection: "one", model: "large" });
  assert.equal(r.ok, true);
  assert.deepEqual(app.requests.map((x) => x.body.do), ["hello", "send"]);
  assert.deepEqual(plain(shared[0]), { chat: "c", ...shown, emptyOk: false });
  const [sent] = app.sent("send");
  assert.deepEqual([sent.text, sent.connection, sent.model, sent.browser, sent.page.same, sent.page.text], ["review this", "one", "large", "b", false, "Page text"]);
  await one.send({ chat: "c", browser: "b", text: "again", page: shown, connection: "one" });
  const next = app.sent("send")[1];
  assert.deepEqual([next.page.same, "text" in next.page, "selection" in next.page, "connection" in next], [true, false, false, false]);
});

test("a lost answer is asked for once more with the same id", async (t) => {
  const app = await fakeAlter({ echo: false });
  t.after(app.close);
  app.lose = 1;
  const r = await load(app).talk().send({ chat: "c", isNew: true, browser: "b", text: "once" });
  assert.equal(r.ok, true);
  const ids = app.sent("send").map((x) => x.id);
  assert.equal(ids.length, 2);
  assert.equal(ids[0], ids[1]);
  assert.equal(app.chats.get("c").messages.length, 1);
});

test("no body leaves after a bad proof until a good hello", async (t) => {
  const app = await fakeAlter();
  t.after(app.close);
  const { talk, shared } = load(app);
  const one = talk();
  await one.send({ chat: "c", isNew: true, browser: "b", text: "first", page: shown });
  app.badProof = true;
  const before = app.requests.length;
  for (const go of [() => one.send({ chat: "c", browser: "b", text: "second", page: shown }), () => one.act({ do: "stop", chat: "c" }), () => one.watch({ chat: "c", boot: "x", after: 0 })]) assert.equal((await go()).ok, false);
  const after = app.requests.slice(before).map((x) => Object.keys(x.body).sort().join());
  assert.deepEqual([...new Set(after)], ["do,id"]);
  assert.equal(app.requests.slice(before).every((x) => x.body.do === "hello"), true);
  assert.equal(shared.length, 1);
  app.badProof = false;
  assert.equal((await one.send({ chat: "c", browser: "b", text: "second", page: shown })).ok, true);
});

test("no page text leaves when the proof goes bad while the page is read", async (t) => {
  const app = await fakeAlter();
  t.after(app.close);
  const { talk, page } = load(app);
  const one = talk(async () => {
    app.badProof = true;
    await one.watch({ chat: "c", boot: "x", after: 0 });
    return { ok: true, page };
  });
  assert.equal((await one.send({ chat: "c", isNew: true, browser: "b", text: "first", page: shown })).ok, false);
  assert.equal(app.sent("send").length, 0);
});

test("a request that is too big stays in the panel", async (t) => {
  const app = await fakeAlter();
  t.after(app.close);
  const r = await load(app).talk().act({ do: "answer", chat: "c", ask: "a", allow: true, answers: { Which: "\u0001".repeat(50_000) } });
  assert.deepEqual([r.code, r.error, app.requests.length], ["too_big", "This message is too long.", 0]);
});

test("after a restart the chat is opened again and then sent", async (t) => {
  const app = await fakeAlter();
  t.after(app.close);
  const one = load(app).talk();
  await one.send({ chat: "c", isNew: true, browser: "b", text: "first" });
  await until(() => !app.chats.get("c").running);
  app.restart();
  const from = app.requests.length;
  const r = await one.send({ chat: "c", browser: "b", text: "second", onBoot: () => one.act({ do: "home" }) });
  assert.equal(r.ok, true);
  assert.deepEqual(app.requests.slice(from).map((x) => x.body.do), ["hello", "home", "open", "send"]);
});

test("with Alter closed nothing is read and nothing is sent", async (t) => {
  const app = await fakeAlter();
  t.after(app.close);
  const { talk, shared } = load(app);
  app.silent = true;
  const r = await talk().send({ chat: "c", isNew: true, browser: "b", text: "keep me", page: shown });
  assert.deepEqual([r.ok, r.state, r.error, shared.length], [false, "closed", "Alter is not open. Open it on this computer.", 0]);
  assert.equal(app.unsigned.some((x) => x.body.text), false);
});

test("a page that moved or has no text is not sent", async (t) => {
  const app = await fakeAlter();
  t.after(app.close);
  for (const why of ["moved", "empty", "closed", "unreadable"]) {
    const r = await load(app).talk(async () => ({ ok: false, why })).send({ chat: "c", isNew: true, browser: "b", text: "x", page: shown });
    assert.equal(r.why, why);
  }
  assert.equal(app.sent("send").length, 0);
});

test("the draft stays until a message is taken", () => {
  const { keptDraft } = pure;
  assert.equal(keptDraft("typed", null), "typed");
  assert.equal(keptDraft("typed next", { text: "on its way", fromBox: true }), "on its way\ntyped next");
  assert.equal(keptDraft("typed next", { text: "on its way", fromBox: true, done: true }), "typed next");
  assert.equal(keptDraft("typed", { text: "Read this", fromBox: false }), "typed");
});

test("Enter sends, but not while composing or with Shift", () => {
  const sends = get("sends");
  const key = (more) => sends({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 13, ...more });
  assert.equal(key(), true);
  for (const more of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { key: "a" }]) assert.equal(key(more), false);
});

test("each code shows its sentence", async (t) => {
  const app = await fakeAlter();
  t.after(app.close);
  const one = load(app).talk();
  for (const code of Object.keys(errors)) {
    app.fail.send = code;
    const r = await one.send({ chat: "c", isNew: true, browser: "b", text: "x" });
    assert.equal(r.code, code);
    assert.equal(r.error, errors[code][1], code);
  }
  app.old = true;
  assert.deepEqual(plain(await one.hello()), { ok: false, state: "old", error: "This Alter app is too old. Update Alter in its Settings." });
});

test("bodies stay under their limits", () => {
  const { fitBody } = pure;
  const sizeOf = get("sizeOf");
  const page = { tab: 1, url: "https://example.com/a", title: "T\u0000\u0007".repeat(200), selection: "s\u0001".repeat(9000), text: "\u20ac\u0002\n\t\"".repeat(30_000), cut: false, same: false };
  const body = fitBody({ do: "send", id: "1", chat: "c", browser: "b", text: "hi\u0003", page });
  assert.ok(sizeOf(body) <= 250_000);
  assert.equal(body.page.cut, true);
  assert.equal(body.text, "hi");
  assert.doesNotMatch(body.page.text + body.page.title + body.page.selection, /[\u0000-\u0008\u000b-\u001f]/);
  assert.ok(body.page.title.length <= 200 && body.page.selection.length <= 5000 && body.page.text.length <= 40_000);
  const cut = fitBody({ page: { title: "", text: "a".repeat(39_999) + "\u{1f600}" } });
  assert.equal(cut.page.text.isWellFormed(), true);
  const same = fitBody({ text: "x", page: { tab: 1, url: "u", title: "t", cut: true, same: true } });
  assert.deepEqual(plain(same.page), { tab: 1, url: "u", title: "t", cut: true, same: true });
});

test("the model menu and the first choice", () => {
  const { modelRows, firstChoice, pageOf } = pure;
  const connections = [{ id: "a", label: "A", off: "A is off.", models: [] }, { id: "b", label: "B", off: "", models: [{ id: "x", label: "X" }, { id: "y", label: "Y" }] }, { id: "c", label: "C", off: "", models: [] }];
  assert.deepEqual(plain(modelRows(connections)).map((r) => [r.label, !!r.heading, !!r.disabled]), [["A", false, true], ["B", true, true], ["X", false, false], ["Y", false, false], ["C", false, false]]);
  assert.deepEqual(plain(modelRows(connections, "b")).map((r) => r.label), ["X", "Y"]);
  assert.deepEqual(plain(firstChoice({ connections, usual: { connection: "b", model: "y" } })), { connection: "b", model: "y" });
  assert.deepEqual(plain(firstChoice({ connections, usual: { connection: "a", model: "" } }, { connection: "b", model: "gone" })), { connection: "b", model: "x" });
  assert.equal(firstChoice({ connections: [connections[0]] }), null);
  assert.equal(pageOf({ id: 1, url: "chrome://version" }).readable, false);
  assert.equal(pageOf({ id: 1, url: "https://chromewebstore.google.com/detail/a" }).readable, false);
  assert.deepEqual(plain(pageOf({ id: 1, url: "https://www.example.com/a?b=1#c", title: "T" })), { tabId: 1, url: "https://www.example.com/a", full: "https://www.example.com/a?b=1", origin: "https://www.example.com", path: "/a", site: "example.com", title: "T", icon: "", readable: true });
});
