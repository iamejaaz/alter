// Grammar-fix on any page. Select text in an editable field → a "Fix grammar"
// pill appears → click replaces it in place, using the model you picked for
// grammar in the popup. Works in <textarea>, text <input>, and contenteditable
// (Gmail, Froala/Quill editors, the Frappe support portal, etc).
// IIFE-wrapped so its top-level names don't collide with sibling content scripts.
(() => {
const GRAMMAR_SYSTEM = [
  "You are a precise copy editor.",
  "Fix spelling, grammar, and punctuation in the user's text.",
  "Preserve the original meaning, tone, and formatting.",
  "Do not add, remove, or rephrase content beyond correcting errors.",
  "Reply with ONLY the corrected text — no quotes, no commentary, no explanation.",
].join(" ");

const { send, RELOADED } = window.ALTER;

let pill = null;
let target = null; // { kind, el, start?, end?, text, rect }
let warnedReasoning = false;

function isEditableInput(el) {
  if (!el) return false;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName === "INPUT") {
    const t = (el.type || "text").toLowerCase();
    return ["text", "search", "email", "url", ""].includes(t);
  }
  return false;
}

function contentEditableHost(node) {
  let el = node && node.nodeType === 3 ? node.parentElement : node;
  while (el) {
    if (el.isContentEditable) return el;
    el = el.parentElement;
  }
  return null;
}

// Pierce shadow roots — GitHub's composer and many editors put the real
// <textarea>/contenteditable inside a shadow tree, so document.activeElement
// only gives the outer host.
function deepActive() {
  let a = document.activeElement;
  while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
  return a;
}

function currentTarget() {
  const active = deepActive();
  // input / textarea: selection lives on the element, not window.getSelection().
  if (isEditableInput(active)) {
    const { selectionStart: s, selectionEnd: e, value } = active;
    if (s != null && e != null && e > s) {
      return { kind: "input", el: active, start: s, end: e, text: value.slice(s, e), rect: active.getBoundingClientRect() };
    }
    return null;
  }
  // contenteditable / rich editors.
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed && sel.rangeCount) {
    const host = contentEditableHost(sel.anchorNode);
    const text = sel.toString();
    if (host && text.trim()) {
      const range = sel.getRangeAt(0).cloneRange();
      return { kind: "ce", el: host, text, range, rangeText: range.toString(), rect: range.getBoundingClientRect() };
    }
  }
  return null;
}

function removePill() {
  if (pill) {
    pill.remove();
    pill = null;
  }
}

function showPill(t) {
  removePill();
  pill = document.createElement("button");
  pill.id = "alter-grammar-pill";
  pill.textContent = "Fix grammar";
  const top = Math.min(window.innerHeight - 40, Math.max(8, t.rect.bottom + 6));
  const left = Math.min(window.innerWidth - 120, Math.max(8, t.rect.left));
  pill.style.top = top + "px";
  pill.style.left = left + "px";
  // Click handling is done by the document-capture interceptors below, not here
  // — that's the only way to beat a site's capture-phase / pointerdown
  // click-away (e.g. Frappe Helpdesk's reply box) that would otherwise close
  // before our bubbling handler runs.
  document.body.appendChild(pill);
}

function quoteAround(text) {
  const s = text.trim().replace(/[“”]/g, "\"").replace(/[‘’]/g, "'");
  return s.length > 1 && /["']/.test(s[0]) && s.endsWith(s[0]) ? s[0] : "";
}

function cleanGrammar(raw, original) {
  if (!raw) return "";
  let s = String(raw)
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/<\/?think>/gi, "")
    .trim();
  const wrapped = s.match(/^"([\s\S]+)"$/) || s.match(/^'([\s\S]+)'$/);
  const own = String(original || "").trim();
  const quote = quoteAround(own);
  const extraPair = wrapped && quoteAround(wrapped[1]) === quote && quoteAround(own.slice(1, -1)) !== quote;
  if (wrapped && (!quote || extraPair)) s = wrapped[1].trim();
  return s;
}

let fixing = false;
async function fix(t) {
  if (fixing) {
    if (pill) pill.textContent = "Still fixing the last selection";
    return;
  }
  fixing = true;
  const p = pill;
  try {
    await fixOnce(t);
  } finally {
    fixing = false;
    if (pill && pill !== p) pill.textContent = "Fix grammar";
  }
}

async function fixOnce(t) {
  // Hold a local ref — a scroll during the await calls removePill() and nulls
  // the global `pill`, which would make the post-await mutations throw.
  const p = pill;
  if (!p) return;
  const dropAfter = (ms) => {
    held = p;
    setTimeout(() => pill === p && removePill(), ms);
  };
  let models;
  try {
    ({ models } = await chrome.storage.local.get("models"));
  } catch {
    p.textContent = RELOADED;
    dropAfter(4500);
    return;
  }
  const connectionId = models && models.grammar;
  if (!connectionId) {
    p.textContent = "Pick a grammar model in the extension's settings";
    return;
  }
  p.textContent = "Fixing…";
  p.disabled = true;
  const r = await send({ type: "run", connectionId, system: GRAMMAR_SYSTEM, prompt: t.text });
  const raw = r && r.data && r.data.content;
  const corrected = cleanGrammar(raw, t.text);
  if (!r || !r.ok || !corrected) {
    const failed = !r || !r.ok;
    p.textContent = failed ? window.ALTER.humanizeErr(r && r.error) : "No change";
    p.disabled = false;
    dropAfter(failed ? 4500 : 1500);
    return;
  }
  const changed = replace(t, corrected);
  p.disabled = true;
  // A <think> block means this is a reasoning model — slow for a trivial fix.
  // Warn once so the user can pick a faster grammar model in Alter.
  if (/<think[\s>]/i.test(String(raw)) && !warnedReasoning) {
    warnedReasoning = true;
    p.textContent = "✓ Fixed — slow reasoning model; set a faster grammar model in Alter";
    dropAfter(4500);
  } else {
    p.textContent = changed ? "✓ Fixed" : "✓ Copied";
    dropAfter(1000);
  }
}

// Returns true if the text was replaced in place; false if it fell back to the
// clipboard (so the caller can say "✓ Copied" — paste to use it).
function replace(t, corrected) {
  try {
    const same = t.kind === "input" ? t.el.value.slice(t.start, t.end) === t.text : t.range.toString() === t.rangeText;
    if (!t.el.isConnected || !same) throw new Error("changed");
    if (t.kind === "input") {
      t.el.focus();
      try {
        t.el.setSelectionRange(t.start, t.end);
      } catch {}
      if (document.execCommand("insertText", false, corrected)) return true;
      if (typeof t.el.setRangeText === "function") {
        t.el.setRangeText(corrected, t.start, t.end, "end");
      } else {
        t.el.value = t.el.value.slice(0, t.start) + corrected + t.el.value.slice(t.end);
      }
      t.el.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    }
    t.el.focus();
    const live = window.getSelection();
    live.removeAllRanges();
    live.addRange(t.range);
    // execCommand keeps the site's own undo stack and framework bindings happy.
    let ok = document.execCommand && document.execCommand("insertText", false, corrected);
    if (!ok) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const range = sel.getRangeAt(0);
        range.deleteContents();
        range.insertNode(document.createTextNode(corrected));
        ok = true;
      }
    }
    t.el.dispatchEvent(new InputEvent("input", { bubbles: true }));
    if (ok) return true;
  } catch {}
  // Couldn't write it back (editor closed, moved or edited meanwhile) — put it on the clipboard.
  navigator.clipboard.writeText(corrected).catch(() => {});
  return false;
}

// Poll the focused editable for a selection. This does NOT depend on any event
// firing, so it survives shadow DOM, custom editors, and stopped-propagation —
// whatever GitHub or a site does, reading selectionStart/End still works.
let lastKey = "";
let held = null;
const keepPill = () => fixing || (pill && pill === held);
// The pill can be limited to GitHub + the helpdesk (options page); the right-click
// menu still works everywhere.
let pillEnabled = true;
const pillSites = /(^|\.)github\.com$|(^|\.)frappe\.io$/;
chrome.storage.local.get("grammarEverywhere").then((v) => {
  pillEnabled = v.grammarEverywhere !== false || pillSites.test(location.hostname);
});
chrome.storage.onChanged.addListener((c) => {
  if (c.grammarEverywhere) pillEnabled = c.grammarEverywhere.newValue !== false || pillSites.test(location.hostname);
});
setInterval(() => {
  if (!pillEnabled) return;
  if (keepPill()) return;
  if (pill && pill.matches(":hover")) return; // don't yank it while aiming at it
  const t = currentTarget();
  if (t) {
    const key = t.kind + "|" + t.text;
    if (key !== lastKey) {
      lastKey = key;
      target = t;
      showPill(t);
    }
  } else if (lastKey) {
    lastKey = "";
    removePill();
  }
}, 400);
document.addEventListener(
  "scroll",
  () => {
    if (keepPill()) return;
    removePill();
    lastKey = "";
  },
  true
);

// Intercept pointer/click on the pill at the DOCUMENT CAPTURE phase — earlier
// than a site's own click-away handler — so editors like Frappe Helpdesk's
// reply box don't close when the pill is clicked. Registered on load, before
// the reply box adds its handler, so ours fires first and stops the event.
function onPillEvent(e) {
  if (!pill) return false;
  if (e.target === pill || pill.contains(e.target)) {
    e.stopImmediatePropagation();
    e.preventDefault();
    return true;
  }
  return false;
}
["pointerdown", "mousedown", "mouseup"].forEach((ev) => document.addEventListener(ev, onPillEvent, true));
document.addEventListener(
  "click",
  (e) => {
    if (e.isTrusted && onPillEvent(e) && target) fix(target);
  },
  true
);

// ⌘⇧L / Ctrl+⇧L fixes the whole focused field even without a selection.
document.addEventListener("keydown", (e) => {
  if (!e.isTrusted) return;
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "l") {
    if (fixing) {
      e.preventDefault();
      return;
    }
    const active = deepActive();
    let t = currentTarget();
    if (!t && isEditableInput(active) && active.value.trim()) {
      t = { kind: "input", el: active, start: 0, end: active.value.length, text: active.value, rect: active.getBoundingClientRect() };
    } else if (!t && active && active.isContentEditable && active.textContent.trim()) {
      const range = document.createRange();
      range.selectNodeContents(active);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      t = { kind: "ce", el: active, text: active.textContent, range, rangeText: range.toString(), rect: active.getBoundingClientRect() };
    }
    if (t) {
      e.preventDefault();
      showPill(t);
      fix(t);
    }
  }
});

console.log("[Alter] grammar-fix ready");
})();
