import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../src-tauri/src/companion.js", import.meta.url), "utf8");
const ask = { id: "run-1", details: "Write /project/notes" };
const snapshot = { title: "Task", state: "Working", text: "private", tasks: ["private task"], ask };

async function page(...responses) {
  const elements = {};
  const calls = [], confirmations = [];
  const timers = new Map();
  let now = 100000;
  const storage = new Map([["session", "paired"], ["expires", String(now + 14400000)]]);
  vm.runInNewContext(source, {
    AbortController, Date: { now: () => now },
    document: { getElementById: id => elements[id] ??= {} },
    sessionStorage: {
      getItem: key => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    confirm: message => { confirmations.push(message); return true; },
    setTimeout: (callback, delay) => { timers.set(delay, () => { timers.delete(delay); return callback(); }); return delay; },
    clearTimeout: id => timers.delete(id),
    fetch: async (path, options) => {
      calls.push([path, options.headers.Authorization]);
      const result = responses.shift();
      if (result === "hang") return new Promise((_, reject) => options.signal.addEventListener("abort", () => reject(new Error("offline"))));
      if (result instanceof Error) throw result;
      return { ok: result !== 403, status: result === 403 ? 403 : 200, json: async () => result };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  return { elements, calls, confirmations, timers, storage, expire: () => { now += 14400000; } };
}

test("revocation erases the session and chat, then permits fresh pairing", async () => {
  const { elements, timers, storage, calls } = await page(snapshot, 403, { key: "fresh" }, snapshot);
  await timers.get(2500)();
  assert.equal(storage.has("session"), false);
  assert.equal(elements.pair.hidden, false);
  assert.equal(elements.request.hidden, true);
  for (const id of ["tasks", "answer", "details"]) assert.equal(elements[id].textContent, "");
  assert.equal(timers.size, 0);
  elements.code = { value: "once" };
  await elements.pair.onsubmit({ preventDefault() {} });
  assert.deepEqual(calls.slice(-2), [["/pair", "Bearer once"], ["/status", "Bearer fresh"]]);
  assert.equal(storage.get("session"), "fresh");
  assert.equal(elements.code.value, "");
});

test("a hanging tunnel goes offline without stale content and reconnects", async () => {
  const { elements, timers } = await page(snapshot, "hang", snapshot);
  const poll = timers.get(2500)();
  timers.get(10000)();
  await poll;
  assert.match(elements.status.textContent, /Disconnected/);
  assert.equal(elements.answer.textContent, "");
  assert.equal(elements.request.hidden, true);
  await timers.get(2500)();
  assert.equal(elements.answer.textContent, "private");
});

test("changed IDs or details require another review and blank details cannot be approved", async () => {
  for (const changed of [{ ...ask, id: "run-2" }, { ...ask, details: "Different command" }, null]) {
    const { elements, calls, confirmations } = await page(snapshot, { ask: changed });
    await elements.allow.onclick();
    assert.deepEqual(calls.map(([path]) => path), ["/status", "/status"]);
    assert.ok(confirmations[0].includes(ask.details));
    assert.match(elements.status.textContent, /changed/);
  }
  const { elements } = await page({ ask: { ...ask, details: "   " } });
  assert.equal(elements.request.hidden, true);
});

test("duplicate clicks and reconnects never resubmit an uncertain answer", async () => {
  const { elements, calls, timers } = await page(snapshot, snapshot, new Error("offline"), snapshot);
  await Promise.all([elements.deny.onclick(), elements.allow.onclick()]);
  assert.match(elements.status.textContent, /unconfirmed/);
  await timers.get(2500)();
  await elements.allow.onclick();
  assert.deepEqual(calls.map(([path]) => path), ["/status", "/status", "/deny/run-1", "/status"]);
});

test("expired sessions stop retrying even when the tunnel is down", async () => {
  const { elements, timers, storage, expire, calls } = await page(snapshot, new Error("offline"));
  await timers.get(2500)();
  expire();
  await timers.get(2500)();
  assert.equal(calls.length, 2);
  assert.equal(storage.size, 0);
  assert.equal(timers.size, 0);
  assert.equal(elements.pair.hidden, false);
});

test("one confirmed, unchanged request sends a single approval", async () => {
  const { elements, calls, timers } = await page(snapshot, snapshot, { received: true }, snapshot);
  await elements.allow.onclick();
  await timers.get(2500)();
  assert.equal(elements.request.hidden, true);
  assert.deepEqual(calls.map(([path]) => path), ["/status", "/status", "/allow/run-1", "/status"]);
});
