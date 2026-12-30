import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const read = (file) => readFileSync(new URL("../src/" + file, import.meta.url), "utf8");
const compile = (file) => ts.transpileModule(file, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText;
const loadPeers = new Function("exports", "require", compile(read("lib/peerMessages.ts")));
const storedAttachment = new Function(compile(read("lib/store.ts").match(/export const storedAttachment = .*/)[0].replace("export const storedAttachment =", "return")))();
const app = ts.createSourceFile("App.tsx", read("App.tsx"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const auto = app.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === "App")
  .body.statements.find((node) => ts.isVariableStatement(node) && node.declarationList.declarations[0].name.getText() === "autoReply");
const makeAuto = new Function("dependencies", `
  const { send, sendToPeer, streamChat, convsRef, settings, updateConversation, setConvInfo, lastPeerInput, withFileNames } = dependencies;
  const AUTO_TURNS = 20, isLocalAgentUrl = url => url.startsWith("codex://"), errText = String;
  ${compile(auto.getText())}
  return autoReply;
`);
const peer = { pid: 44, name: "Catalog", auto: true, left: 4 };
const chat = () => ({ id: "chat", peer, title: "Changes", messages: [], connectionId: "main", model: "chat-model" });
const event = { fromPid: peer.pid, fromName: peer.name, msgId: "in-1", content: "What passed?" };

function setup(invoke = () => assert.fail("Unexpected IPC")) {
  const lib = {};
  loadPeers(lib, () => ({ invoke, storedAttachment }));
  return lib;
}

test("incoming peer replies route by PID and latest send, deduplicate, and protect the live response", () => {
  const { receivePeer } = setup();
  const tail = { role: "assistant", content: "Live response" };
  const chats = [{ ...chat(), id: "older" }, { ...chat(), messages: [tail], peer: { ...peer, sentAt: 10 } }];
  const attachments = [{ id: "a", kind: "text", name: "log", text: "Passed" }];
  const next = receivePeer(chats, { ...event, attachments }, "new", "chat", new Set(["chat"]));
  assert.equal(next[0], chats[0]);
  assert.equal(next[1].unread, false);
  assert.equal(next[1].messages.at(-1), tail);
  assert.deepEqual(next[1].messages[0].attachments, attachments);
  assert.equal(receivePeer(next, event, "dup", null, new Set()), next);
  const unknown = receivePeer(next, { ...event, fromPid: null }, "unknown", null, new Set());
  assert.equal(unknown[0].id, "unknown");
  assert.equal(unknown[0].peer.auto, undefined);
});

for (const relay of [false, true]) {
  test(`${relay ? "relay" : "direct send"} keeps a delivery receipt arriving before IPC returns`, async () => {
    const previous = { role: "assistant", content: "Same words" };
    const source = { ...previous };
    let state = { ...chat(), messages: [previous, source] };
    const lib = setup(async (name, args) => {
      assert.equal(name, "peer_send");
      assert.equal(args.msgId, "m1");
      assert.equal(args.pid, peer.pid);
      assert.equal(args.fromName, "Alter · Changes");
      assert.equal(lib.peerStatus(state, args.msgId, "read", false, 88), state);
      state = lib.peerStatus(state, args.msgId, "delivered", false, peer.pid);
      return args.msgId;
    });
    const ok = await lib.deliverPeer((fn) => { state = fn(state); }, peer, state.title, "m1", source.content, [], false, relay ? source : undefined);
    assert.ok(ok);
    assert.equal(state.messages[0], previous);
    assert.equal(state.messages.length, relay ? 2 : 3);
    const tag = state.messages.at(-1)[relay ? "sentTo" : "peer"];
    assert.equal(tag.status, "delivered");
    assert.equal(tag.msgId, "m1");
  });
}

test("restores stored images and surfaces send failure without discarding the message", async () => {
  let state = chat();
  const calls = [];
  const lib = setup(async (cmd, args) => {
    calls.push(cmd);
    if (cmd === "load_attachment") return "data:image/png;base64,AA==";
    assert.equal(args.files[0].dataUrl, "data:image/png;base64,AA==");
    assert.equal(args.files[1].text, "Hello");
    throw new Error("Session is gone");
  });
  const files = [{ id: "a", kind: "image", stored: true, name: "a.png" }, { kind: "text", text: "Hello", name: "log" }];
  assert.equal(await lib.deliverPeer((fn) => { state = fn(state); }, peer, "Changes", "m", "Draft", files, false), false);
  assert.deepEqual(calls, ["load_attachment", "peer_send"]);
  assert.match(state.messages[0].peer.status, /failed.*Session is gone/);
  assert.equal(state.messages[0].content, "Draft");
});

function fixture({ local = false, send, streamChat } = {}) {
  const { lastPeerInput, receivePeer, withFileNames } = setup();
  const convsRef = { current: receivePeer([{ ...chat(), messages: [{ role: "assistant", content: "Prior private result" }] }], event, "new", null, new Set()) };
  const delivered = [];
  const settings = { activeConnectionId: "other", connections: [{ id: "main", model: "default", baseUrl: local ? "codex://local" : "https://provider.invalid" }] };
  const updateConversation = (_, fn) => { convsRef.current = [fn(convsRef.current[0])]; };
  const autoReply = makeAuto({
    lastPeerInput, withFileNames, convsRef, settings, updateConversation, setConvInfo: () => {},
    send, streamChat, sendToPeer: async (...args) => { delivered.push(args); return true; },
  });
  const run = () => autoReply(convsRef.current[0], lastPeerInput(convsRef.current[0]), new AbortController());
  return { convsRef, delivered, run };
}

test("no previous assistant message is relayed after an interrupted or empty local response", async () => {
  const f = fixture({ local: true, send: async () => {} });
  await f.run();
  assert.deepEqual(f.delivered, []);
  assert.equal(f.convsRef.current[0].peer.auto, false);
});

test("only the explicit local turn result is relayed and counted", async () => {
  const response = { role: "assistant", content: "Current result" };
  const f = fixture({ local: true, send: async (opts) => opts.onPeerReply(response) });
  await f.run();
  assert.equal(f.delivered[0][4], response);
  assert.equal(f.delivered[0][2], response.content);
  assert.equal(f.convsRef.current[0].peer.left, 3);
});

test("HTTP uses the chat model without tools or unrelated history", async () => {
  let call;
  const f = fixture({ streamChat: async (...args) => { call = args; return { content: "Passed" }; } });
  await f.run();
  assert.equal(call[0].model, "chat-model");
  assert.equal(call[0].activeConnectionId, "main");
  assert.equal(call[4], false);
  assert.deepEqual(call[1].slice(1), [{ role: "user", content: event.content }]);
  assert.equal(f.delivered[0][2], "Passed");
});

for (const change of ["unpair", "disable", "rebind", "supersede"]) {
  test(`skip stale auto reply after ${change}`, async () => {
    const f = fixture({ streamChat: async () => ({ content: "Too late" }) });
    const pending = f.run();
    const c = f.convsRef.current[0];
    if (change === "supersede") c.messages.push({ role: "assistant", content: "Another", peer: { ...c.messages.at(-1).peer, msgId: "new" } });
    else c.peer = change === "unpair" ? undefined : change === "disable" ? { ...peer, auto: false } : { ...peer, pid: 55 };
    await pending;
    assert.deepEqual(f.delivered, []);
  });
}

test("Windows replies and receipts stay with the selected session after a PID is reused", async () => {
  const selected = { ...peer, routeId: "original" };
  let state = { ...chat(), peer: selected };
  const lib = setup(async (_, args) => {
    assert.equal(args.routeId, selected.routeId);
    assert.equal(args.pid, selected.pid);
  });
  await lib.deliverPeer(fn => { state = fn(state); }, selected, state.title, "m", "Status?", [], false);
  assert.equal(state.messages.at(-1).peer.status, "sent");
  for (const route of ["replacement", undefined]) {
    assert.equal(lib.peerStatus(state, "m", "delivered", false, selected.pid, route), state);
    const chats = lib.receivePeer([state], { ...event, routeId: route }, "new", null, new Set());
    assert.equal(chats[0].id, "new");
    assert.equal(chats[1], state);
  }
  state = lib.peerStatus(state, "m", "delivered", false, selected.pid, "original");
  assert.equal(state.messages.at(-1).peer.status, "delivered");
  const [chatWithReply] = lib.receivePeer([state], { ...event, routeId: "original" }, "new", null, new Set());
  assert.equal(chatWithReply.id, state.id);
  assert.equal(lib.lastPeerInput(chatWithReply).content, event.content);
});
