import { marked, type Token, type TokensList } from "marked";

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
