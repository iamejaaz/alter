import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/ConnectorsPage.tsx", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  fileName: "ConnectorsPage.tsx",
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021, jsx: ts.JsxEmit.ReactJSX },
});
const load = new Function("exports", "require", outputText);
const lib = name => {
  const exports = {};
  new Function("exports", "require", ts.transpileModule(readFileSync(new URL(`../src/lib/${name}.ts`, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
  }).outputText)(exports, () => ({ connectorKey: name => name.toLowerCase(), connectorLine: { headers: /^([^:]+):(.*)$/, env: /^([^=]+)=(.*)$/ } }));
  return exports;
};
const element = (type, props) => ({ type, props });
function findDelete(node) {
  if (!node || typeof node !== "object") return;
  if (node.type === "button" && node.props.children === "Delete") return node;
  const children = node.props?.children;
  const branches = Array.isArray(children) ? children : [children];
  return [...branches, node.props?.control].map(findDelete).find(Boolean);
}

for (const confirmed of [false, true]) {
  test(`Delete uses the saved connector name after an unsaved rename (${confirmed ? "confirm" : "cancel"})`, async () => {
    const saved = { id: "translation", name: "Translation", kind: "url", url: "https://example.test", enabled: true };
    const other = { ...saved, id: "archive", name: "Archive" };
    const connectors = [saved, other];
    const prompts = [];
    const changes = [];
    const exits = [];
    const exports = {};
    const modules = {
      react: { useState: initial => initial === null ? [{ ...saved, name: "Billing" }, value => exits.push(value)] : [initial], useEffect() {} },
      "react/jsx-runtime": { jsx: element, jsxs: element },
      "./SettingsRow": { segment: () => "" },
      "../lib/store": { connectorKey: name => name.toLowerCase() },
      "../lib/apps": { APPS: [], localLogins: () => [] },
      "../lib/connectorScope": lib("connectorScope"),
      "../lib/systemKeys": lib("systemKeys"),
      "../lib/escape": { useEscapeHold() {} },
      "../lib/settingsForm": { heldForm() {}, useHeldForm() {}, useReturnFocus() {} },
      "./NeedsNode": { useNodeMissing: () => false, NeedsNode() {} },
      "../lib/confirm": { confirmDialog: async message => { prompts.push(message); return confirmed; } },
    };
    load(exports, name => modules[name] ?? {});
    const tree = exports.default({ active: true, connectors, projects: [], persist: next => { changes.push(next); return true; } });
    await findDelete(tree).props.onClick();
    assert.deepEqual(prompts, ['Delete the connector "Translation"?']);
    assert.deepEqual(changes, confirmed ? [[other]] : []);
    assert.deepEqual(exits, confirmed ? [null] : []);
  });
}
