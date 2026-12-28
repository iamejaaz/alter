import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const event = { addListener() {} };
const chrome = {
  runtime: { getPlatformInfo: async () => ({ os: "mac" }) },
  debugger: { onDetach: event, onEvent: event },
};
const context = vm.createContext({ URL, URLSearchParams, chrome, setTimeout, clearTimeout });
for (const file of ["tabs-attach.js", "tabs-input.js", "tabs-watch.js"]) {
  vm.runInContext(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"), context, { filename: file });
}
const run = (code) => vm.runInContext(code, context);

test("keys, cookies and tokens are hidden, the rest stays", () => {
  const redact = run("redact");
  const hidden = {
    "https://example.com/a?token=abc&page=2": "https://example.com/a?token=[hidden]&page=2",
    "https://sam:pw@example.com/": "https://[hidden]@example.com/",
    'failed with api_key=k123 at line 4': "failed with api_key=[hidden] at line 4",
    '{"access_token":"a\\"b","rows":2}': '{"access_token":"[hidden]","rows":2}',
    "Authorization Bearer abcdefghijk": "Authorization Bearer [hidden]",
  };
  for (const [raw, safe] of Object.entries(hidden)) assert.equal(redact(raw), safe);
  assert.equal(redact("monkey=1 keyboard&x=2"), "monkey=1 keyboard&x=2");
  const headers = run("headerLines")({ Cookie: "a=b", "X-Api-Key": "k", "content-type": "text/html" });
  assert.equal(headers, "  Cookie: [hidden]\n  X-Api-Key: [hidden]\n  content-type: text/html");
  const start = Date.now();
  redact("a.".repeat(500_000));
  assert.ok(Date.now() - start < 3000);
});

test("sent bodies show field names, never a password", () => {
  const sent = run("sentText");
  const edge = "----b";
  const bodies = [
    ['{"user":"sam","password":"SECRET","inner":"{\\"pin\\":\\"SECRET\\"}","list":[{"passphrase":"SECRET"}]}', "application/json"],
    ["user=sam&password=SECRET", "application/x-www-form-urlencoded"],
    [`--${edge}\r\nContent-Disposition: form-data; name="user"\r\n\r\nsam\r\n--${edge}\r\nContent-Disposition: form-data; name="password"\r\n\r\nSECRET\r\n--${edge}--`, `multipart/form-data; boundary=${edge}`],
  ];
  for (const [body, type] of bodies) {
    const shown = sent(body, type);
    assert.match(shown, /sam/, type);
    assert.match(shown, /password/, type);
    assert.doesNotMatch(shown, /SECRET/, type);
  }
  assert.match(sent("\u0001SECRET binary <", "application/x-protobuf"), /^\d+ characters of application\/x-protobuf/);
});

test("symbols do not carry the code of an editing key", () => {
  for (const key of [".", "'", "-", "%", "(", "&", "#"]) {
    const { keyCode } = run("keyFor")(key, false);
    assert.ok(![37, 38, 39, 40, 45, 46].includes(keyCode), `${key} ${keyCode}`);
  }
  assert.equal(run("keyFor")("a", true).key, "A");
  assert.throws(() => run("keyFor")("Bogus"), /Unknown key/);
});

test("browser errors are said in plain words", () => {
  const plain = run("plainError");
  assert.match(plain(new Error("Another debugger is already attached to the tab with id: 4.")), /Another tool is already controlling/);
  assert.match(plain(new Error("The extensions gallery cannot be scripted.")), /does not let any extension/);
  assert.match(plain(new Error('{"code":-32000,"message":"No node with given id found"}')), /Call read_page again/);
  assert.equal(plain(new Error("Say what to find.")), "Say what to find.");
});
