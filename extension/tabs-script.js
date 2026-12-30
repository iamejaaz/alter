const SCRIPT_CHARS = 20_000;

function resultText() {
  if (typeof this === "function") return String(this);
  if (this instanceof Element) return this.outerHTML;
  if (this instanceof Error) return this.stack || String(this);
  if (this instanceof Map || this instanceof Set) return JSON.stringify([...this], null, 1);
  const seen = new WeakSet();
  const text = JSON.stringify(this, (key, value) => {
    if (typeof value === "bigint") return `${value}n`;
    if (value instanceof Element) return `<${value.tagName.toLowerCase()}>`;
    if (value && typeof value === "object") {
      if (seen.has(value)) return "[seen above]";
      seen.add(value);
    }
    return value;
  }, 1);
  return text === undefined ? String(this) : text;
}

const SCRIPT_TOOLS = {
  async run_script(ctx) {
    const { code } = ctx.args;
    if (!String(code || "").trim()) throw new Error("Give the JavaScript to run in code.");
    const { url } = await useTab(ctx, { act: true });
    const before = await movedAway(ctx);
    if (before) return before;
    const stay = `if (location.origin !== ${JSON.stringify(ctx.site || siteOf(url))}) throw new Error("The page moved to another site, so nothing was run."); `;
    const { result, exceptionDetails } = await cdp(ctx, "Runtime.evaluate", { expression: stay + code, awaitPromise: true, replMode: true, userGesture: true, timeout: Math.max(ctx.deadline - Date.now() - 2000, 1000) }).catch((e) => {
      checkOpen(ctx);
      throw /internal error/i.test(plainError(e)) ? new Error("The script failed: it ran too long and was stopped.") : e;
    });
    const moved = await movedAway(ctx);
    if (moved) return moved;
    if (exceptionDetails) throw new Error(`The script failed: ${(exceptionDetails.exception?.description || String(exceptionDetails.exception?.value ?? exceptionDetails.text)).slice(0, 2000)}`);
    let text;
    if (result.objectId && result.subtype !== "null") {
      const read = await cdp(ctx, "Runtime.callFunctionOn", { objectId: result.objectId, functionDeclaration: resultText.toString(), returnByValue: true });
      text = read.exceptionDetails ? result.description : read.result.value;
    } else text = result.type === "undefined" ? "undefined" : argText(result);
    text = String(text);
    return { text: text.length > SCRIPT_CHARS ? `${text.slice(0, SCRIPT_CHARS)}\n(cut at ${SCRIPT_CHARS} of ${text.length} characters)` : text };
  },
};
