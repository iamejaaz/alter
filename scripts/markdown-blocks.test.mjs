import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import * as marked from "marked";
import ts from "typescript";

const source = fs.readFileSync(new URL("../src/lib/markdownBlocks.ts", import.meta.url), "utf8");
const blocks = {};
new Function("exports", "require", ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2021 },
}).outputText)(blocks, () => marked);
marked.marked.setOptions({ breaks: true, gfm: true });

const shape = ({ tokens, links }) => JSON.stringify([tokens.map(t => [t.type, t.raw]), links]);
const tricky = [
  "- a\n\n- b\n\n  c\n\n1. d\n2. e\n\ntext\n===\n\n    code\n\nmore\n",
  "| a | b |\n| - | - |\n| 1 | 2 |\n\nafter\n---\n\n```ts\nconst a = 1;\n\n\n```\n~~~\nopen",
  "<details>\n<summary>x</summary>\n\n- a\n\n</details>\n\n<div>\ntext\n\n**b**\n</div>\n",
  "See [one].\n\nText.\n\nMore.\n\n[one]: https://example.com\n\nEnd [one].\n\n> quote\nlazy\n\n> next\n\n* * *\n",
  "para\n\n    indented\n\n    again\n\nx\r\ny\r\n\r\nz\n",
];

test("a growing reply splits into the same blocks as the whole text", () => {
  const docs = ["README.md", "docs/chat.md", "docs/setup.md"].map(name => fs.readFileSync(new URL("../" + name, import.meta.url), "utf8").slice(0, 12000));
  for (const [step, texts] of [[1, tricky], [2, tricky], [7, tricky], [173, docs]]) for (const text of texts) {
    let before;
    for (let end = step; end < text.length + step; end += step) {
      const part = text.slice(0, end);
      before = blocks.lexBlocks(part, before);
      const whole = marked.marked.lexer(part);
      assert.equal(shape(before), shape({ tokens: whole, links: whole.links }), JSON.stringify(part.slice(-60)));
    }
  }
});
