import { marked, type Token, type TokensList } from "marked";

const escapeText = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const BLOCK_MATH = /^ {0,3}(?:\$\$(?:(?!\$\$|\n[ \t]*\n)[\s\S])+\$\$|\\\[(?:(?!\\\]|\n[ \t]*\n)[\s\S])+\\\])[ \t]*(?:\n+|$)/;
const INLINE_MATH = /^(?:\$\$(?:(?!\$\$)[^`])+\$\$|\\\[(?:(?!\\\])[^`])+\\\]|\\\((?:(?!\\\))[^`])+\\\)|\$(?![\s/,)])(?:(?!\*\*[^}])[^$\n`])*[^\s$`/:]\$(?![\w{(]))/;

function math(type: string, found: RegExpExecArray | null) {
  if (!found) return;
  const raw = found[0];
  const inner = raw.trim().slice(2, -2);
  const prose = raw.trim().startsWith("\\") && !/[\\^_=+<>{}|]/.test(inner) && /[A-Za-z]{2}|^\s*\d+\s*$/.test(inner);
  return prose ? undefined : { type, raw };
}

marked.use({
  extensions: [
    {
      name: "blockMath",
      level: "block",
      start: src => src.match(/^ {0,3}(?:\$\$|\\\[)/m)?.index,
      tokenizer: src => math("blockMath", BLOCK_MATH.exec(src)),
      renderer: token => `<p>${escapeText(token.raw.trim())}</p>\n`,
    },
    {
      name: "inlineMath",
      level: "inline",
      start: src => src.match(/\$|\\[([]/)?.index,
      tokenizer: src => math("inlineMath", INLINE_MATH.exec(src)),
      renderer: token => escapeText(token.raw),
    },
  ],
});

export interface Lexed { text: string; tokens: Token[]; links: TokensList["links"] }

export function lexBlocks(text: string, before?: Lexed): Lexed {
  let kept: Token[] = [];
  let from = 0;
  if (before && !Object.keys(before.links).length && !text.includes("\r") && text.startsWith(before.text)) {
    let end = before.tokens.length;
    for (let blocks = 0; end > 0 && blocks < 3; end--) if (before.tokens[end - 1].type !== "space") blocks++;
    kept = before.tokens.slice(0, end);
    for (const token of kept) from += token.raw.length;
  }
  const lexer = new marked.Lexer();
  lexer.blockTokens(text.slice(from).replace(/\r\n|\r/g, "\n"), lexer.tokens);
  return { text, tokens: [...kept, ...lexer.tokens], links: lexer.tokens.links };
}
