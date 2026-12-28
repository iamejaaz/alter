import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const event = { addListener() {} };
const id = "mock-extension";
const getURL = (path) => `chrome-extension://${id}/${path}`;
const chrome = {
  runtime: { id, getURL, onStartup: event, onInstalled: event, onMessage: event },
  alarms: { onAlarm: event },
  contextMenus: { onClicked: event },
  notifications: { onClicked: event },
  storage: { onChanged: event, local: { get: async () => ({ helpdeskSite: "https://tickets.example.org", panels: { panels: [{ sites: ["https://example.org"] }] } }) } },
};
const context = vm.createContext({ URL, chrome, importScripts() {} });
for (const file of ["shared.js", "background.js"]) {
  vm.runInContext(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), context, { filename: file });
}
const allowed = (url, type, fields = {}, sender = {}) =>
  context.permitted({ type, ...fields }, { id, frameId: 0, url, ...sender });

test("ordinary pages can only request text completion", async () => {
  const url = "https://example.org/editor";
  assert.equal(await allowed(url, "run"), true);
  for (const fields of [{ agent: true }, { includeMemory: true }, { model: "override" }]) {
    assert.equal(await allowed(url, "run", fields), false);
  }
  for (const type of ["diff", "agent-start", "fr-write", "gh", "update", "runs", "ticket-context", "panels", "panel-run", "agent-poll", "feedback", "cli-update"]) {
    assert.equal(await allowed(url, type), false);
  }
});

test("review, helpdesk and extension pages have distinct privileges", async () => {
  assert.equal(await allowed("https://github.com/a/b/pull/1", "gh"), true);
  assert.equal(await allowed("https://github.com/a/b/pull/1", "fr-write"), false);
  for (const site of ["https://support.frappe.io", "https://tickets.example.org"]) {
    assert.equal(await allowed(site + "/helpdesk/tickets/12", "fr-write"), true);
  }
  assert.equal(await allowed(getURL("popup.html"), "update"), true);
  assert.equal(await allowed(getURL("options.html"), "connections"), true);
  assert.equal(await allowed("https://tickets.example.org.evil.invalid", "fr-write"), false);
  assert.equal(await allowed("https://github.com", "gh", {}, { id: "other" }), false);
  assert.equal(await allowed("https://github.com", "gh", {}, { frameId: 7 }), false);
  assert.equal(await allowed("https://github.com", "gh", {}, { origin: "null" }), false);
});

test("panel pages can run panels and no older action", async () => {
  const pages = ["https://github.com/a/b/pull/1", "https://support.frappe.io/helpdesk/tickets/12", "https://tickets.example.org/helpdesk/tickets/12"];
  for (const url of pages) {
    for (const type of ["panels", "panel-run", "agent-poll", "cancel", "open-options", "cli-update", "feedback", "feedback-remove"]) assert.equal(await allowed(url, type), true, url + type);
    for (const type of ["agent-start", "support-start", "support-prompt", "open-chat", "assistant", "repro-info", "gh-checks", "connections", "runs"]) assert.equal(await allowed(url, type), false, url + type);
  }
  assert.equal(await allowed(pages[0], "ticket-context"), false);
  assert.equal(await allowed(pages[1], "gh"), false);
});

test("panel actions ignore synthetic input", () => {
  let fired = 0;
  const button = new EventTarget();
  context.ALTER.onAction(button, "click", () => fired++);
  button.dispatchEvent(new Event("click"));
  assert.equal(fired, 0);
  const fixture = { addEventListener: (_, listener) => listener({ isTrusted: true }) };
  context.ALTER.onAction(fixture, "click", () => fired++);
  assert.equal(fired, 1);
});

test("synthetic grammar shortcuts do not read the focused field", () => {
  const listeners = {};
  const document = {
    addEventListener(type, listener) { listeners[type] = listener; },
    get activeElement() { throw new Error("unexpected field access"); },
  };
  vm.runInNewContext(readFileSync(new URL("../grammar.js", import.meta.url), "utf8"), {
    chrome, document, setInterval() {}, location: { hostname: "example.org" }, window: { ALTER: context.ALTER },
  });
  listeners.keydown({ key: "l", ctrlKey: true, shiftKey: true, isTrusted: false });
});

test("ticket attributes escape quotes from page and provider data", () => {
  assert.equal(context.ALTER.escapeHtml('"sample" <a>'), "&quot;sample&quot; &lt;a&gt;");
});
