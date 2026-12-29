globalThis.ALTER = globalThis.ALTER || (() => {
  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function onAction(element, type, handle) {
    element.addEventListener(type, (event) => {
      if (event.isTrusted) handle(event);
    });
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

  return { escapeHtml, onAction, RELOADED, send };
})();
