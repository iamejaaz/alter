globalThis.ALTER = globalThis.ALTER || (() => {
  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function onAction(element, type, handle) {
    element.addEventListener(type, (event) => {
      if (event.isTrusted) handle(event);
    });
  }

  function humanizeErr(raw) {
    const s = String(raw || "");
    const m = s.match(/(?:session|usage|weekly)\s+limit[^\n.]*?(resets?[^\n.]*)/i);
    if (m || /hit your (?:session|usage|weekly) limit|limit reached/i.test(s)) {
      return "⏳ Claude session limit reached" + (m && m[1] ? " — " + m[1].trim() : "") +
        ". All Claude models share this cap; wait for the reset or use an HTTP model in the Alter app meanwhile.";
    }
    return s || "No response — check the Alter app is running.";
  }

  const RELOADED = "The Alter extension was updated. Refresh this page to keep using it.";
  const send = (msg) =>
    new Promise((res) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => res(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : r));
      } catch (_) {
        res({ ok: false, error: RELOADED, reloaded: true });
      }
    });

  const NO_DASH =
    "Never use a dash as punctuation: no em dash, no en dash, no spaced hyphen joining two clauses. It reads as machine-written. Start a new sentence, or use a comma or a colon instead. A hyphen inside a compound word (well-known, re-run, read-only) is fine, and dashes already in the user's own text stay as they are.";

  return { escapeHtml, onAction, humanizeErr, RELOADED, send, NO_DASH };
})();
