import renderMathInElement from "katex/contrib/auto-render";
import "katex/dist/katex.min.css";

export function drawMath(root: HTMLElement) {
  try {
    const textNodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = textNodes.nextNode(); node; node = textNodes.nextNode()) {
      const value = node.nodeValue;
      if (!value?.includes("$") || node.parentElement?.closest("pre, code, .katex")) continue;
      const math = value.replace(/\$\$[\s\S]*?\$\$|\$\$|\$(?![\s/,)])([^$\n]*(?![-+=.,;&@_]\$[a-z_{(])[^\s$/:])\$(?!\d)/gi,
        (match, inline) => inline ? "\\(" + inline + "\\)" : match);
      if (math !== value) node.nodeValue = math;
    }
    renderMathInElement(root, {
      delimiters: [
        { left: "$$", right: "$$", display: true },
        { left: "\\(", right: "\\)", display: false },
        { left: "\\[", right: "\\]", display: true },
      ],
      throwOnError: false,
    });
  } catch {
    /* ignore math errors */
  }
}
