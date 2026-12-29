const KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  Space: { code: "Space", keyCode: 32, text: " ", key: " " },
  ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`F${i + 1}`, { code: `F${i + 1}`, keyCode: 112 + i }])),
};
const KEY_NAMES = { return: "Enter", esc: "Escape", del: "Delete", up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", ...Object.fromEntries(Object.keys(KEYS).map((k) => [k.toLowerCase(), k])) };
const SYMBOLS = { ";": ["Semicolon", 186, ":"], "=": ["Equal", 187, "+"], ",": ["Comma", 188, "<"], "-": ["Minus", 189, "_"], ".": ["Period", 190, ">"], "/": ["Slash", 191, "?"], "`": ["Backquote", 192, "~"], "[": ["BracketLeft", 219, "{"], "\\": ["Backslash", 220, "|"], "]": ["BracketRight", 221, "}"], "'": ["Quote", 222, '"'] };
const SHIFTED_DIGITS = ")!@#$%^&*(";
const MODIFIERS = { alt: 1, option: 1, ctrl: 2, control: 2, cmd: 4, command: 4, meta: 4, shift: 8 };
const MAC_COMMANDS = {
  "4a": "selectAll", "4z": "undo", "12z": "redo",
  "4ArrowLeft": "moveToBeginningOfLine", "4ArrowRight": "moveToEndOfLine", "4ArrowUp": "moveToBeginningOfDocument", "4ArrowDown": "moveToEndOfDocument",
  "12ArrowLeft": "moveToBeginningOfLineAndModifySelection", "12ArrowRight": "moveToEndOfLineAndModifySelection",
  "12ArrowUp": "moveToBeginningOfDocumentAndModifySelection", "12ArrowDown": "moveToEndOfDocumentAndModifySelection",
  "1ArrowLeft": "moveWordLeft", "1ArrowRight": "moveWordRight", "9ArrowLeft": "moveWordLeftAndModifySelection", "9ArrowRight": "moveWordRightAndModifySelection",
  "1Backspace": "deleteWordBackward", "4Backspace": "deleteToBeginningOfLine",
};

let onMac;
async function isMac() {
  onMac ??= (await chrome.runtime.getPlatformInfo()).os === "mac";
  return onMac;
}

async function modifierBits(names) {
  let bits = 0;
  for (const raw of names) {
    const name = raw.trim().toLowerCase();
    if (!name) continue;
    let bit = name === "mod" ? 4 : MODIFIERS[name];
    if (!bit) throw new Error(`Unknown modifier ${raw}. Use cmd, ctrl, alt or shift.`);
    if (bit === 4 && !(await isMac())) bit = 2;
    bits |= bit;
  }
  return bits;
}

function keyFor(name, shift) {
  const known = KEY_NAMES[name.toLowerCase()];
  if (known) return { key: KEYS[known].key || known, ...KEYS[known] };
  if ([...name].length !== 1) throw new Error(`Unknown key ${name}. Use ${Object.keys(KEYS).slice(0, 14).join(", ")}, F1 to F12, a single character, or a combination such as cmd+a.`);
  if (/[a-z]/i.test(name)) {
    const key = shift ? name.toUpperCase() : name;
    return { key, code: `Key${name.toUpperCase()}`, keyCode: name.toUpperCase().charCodeAt(0), text: key };
  }
  const digit = /\d/.test(name) ? Number(name) : SHIFTED_DIGITS.indexOf(name);
  if (digit >= 0) {
    const key = shift && /\d/.test(name) ? SHIFTED_DIGITS[digit] : name;
    return { key, code: `Digit${digit}`, keyCode: 48 + digit, text: key };
  }
  for (const [plain, [code, keyCode, upper]] of Object.entries(SYMBOLS)) {
    if (name === plain || name === upper) return { key: shift ? upper : name, code, keyCode, text: shift ? upper : name };
  }
  return { key: name, code: "", keyCode: 0, text: name };
}

async function pressCombo(ctx, combo) {
  const parts = combo === "+" ? ["+"] : combo.endsWith("++") ? [...combo.slice(0, -2).split("+"), "+"] : combo.split("+");
  const name = parts.pop();
  const modifiers = await modifierBits(parts);
  const k = keyFor(name, !!(modifiers & 8));
  const main = (await isMac()) ? 4 : 2;
  if (modifiers & main && /^[cvx]$/i.test(name)) throw new Error("Alter does not touch the user's clipboard. Read the text with read_page and write it with type.");
  const command = main === 4 && MAC_COMMANDS[`${modifiers}${KEY_NAMES[name.toLowerCase()] || name.toLowerCase()}`];
  await pressKey(ctx, k, modifiers, command);
}

async function pressKey(ctx, k, modifiers = 0, command) {
  const text = modifiers & 6 ? undefined : k.text;
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers };
  await requireFocus(ctx);
  await input(ctx, "Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, text, ...(command ? { commands: [command] } : {}) });
  await release(ctx, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function pressKeys(ctx, keys, repeat = 1) {
  const combos = keys === " " ? ["Space"] : flat(keys).split(" ").filter(Boolean);
  if (!combos.length) throw new Error("Say which key to press.");
  const times = Math.min(Math.max(Math.trunc(Number(repeat)) || 1, 1), 100);
  for (let i = 0; i < times; i++) for (const combo of combos) await pressCombo(ctx, combo);
}

async function startOnPage(ctx) {
  const { main } = await pageFrames(ctx);
  await requireSite(ctx, main.url);
  if (ctx.panel) requireApproved(ctx, main.url);
  ctx.page = { loader: main.loaderId, site: siteOf(main.url) };
}

async function samePage(ctx) {
  const { frame } = (await cdp(ctx, "Page.getFrameTree")).frameTree;
  return frame.loaderId === ctx.page.loader && siteOf(frame.url) === ctx.page.site;
}

async function input(ctx, method, params) {
  if (!(await samePage(ctx))) throw new Error("The page went to another address before Alter was done, so the rest was not done. Read the page to see where it is.");
  return cdp(ctx, method, params);
}

async function release(ctx, method, params) {
  if (await samePage(ctx)) await cdp(ctx, method, params);
}

async function requirePoint(ctx, point) {
  const { frames, frame } = await nodeAt(ctx, point);
  if (!(await frameAllowed(ctx, frames, frame))) await requireSite(ctx, frame.url);
}

async function requireFocus(ctx) {
  for (const { url, owner } of await closedFrames(ctx)) {
    if (await inPage(ctx, owner, function () { return this.getRootNode().activeElement === this; })) await requireSite(ctx, url);
  }
}

const BUTTON_BITS = { left: 1, right: 2, middle: 4 };
async function mouse(ctx, type, { x, y }, more = {}) {
  if (type === "mousePressed") await requirePoint(ctx, { x, y });
  await (type === "mouseReleased" ? release : input)(ctx, "Input.dispatchMouseEvent", { type, x, y, ...more });
}

async function clickAt(ctx, point, { button = "left", count = 1, modifiers = 0 } = {}) {
  await mouse(ctx, "mouseMoved", point, { modifiers });
  for (let clickCount = 1; clickCount <= count; clickCount++) {
    await mouse(ctx, "mousePressed", point, { button, buttons: BUTTON_BITS[button], clickCount, modifiers });
    await mouse(ctx, "mouseReleased", point, { button, buttons: 0, clickCount, modifiers });
  }
}

async function dragTo(ctx, from, to, modifiers) {
  await requirePoint(ctx, to);
  await cdp(ctx, "Input.setInterceptDrags", { enabled: true });
  try {
    await mouse(ctx, "mouseMoved", from, { modifiers });
    await mouse(ctx, "mousePressed", from, { button: "left", buttons: 1, clickCount: 1, modifiers });
    for (let i = 1; i <= 10; i++) {
      const at = { x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 };
      if (ctx.dragged) await input(ctx, "Input.dispatchDragEvent", { type: "dragOver", ...at, data: ctx.dragged, modifiers });
      else {
        await mouse(ctx, "mouseMoved", at, { button: "left", buttons: 1, modifiers });
        await sleep(ctx, 20);
        if (ctx.dragged) await input(ctx, "Input.dispatchDragEvent", { type: "dragEnter", ...at, data: ctx.dragged, modifiers });
      }
    }
    await requirePoint(ctx, to);
    if (ctx.dragged) await input(ctx, "Input.dispatchDragEvent", { type: "drop", ...to, data: ctx.dragged, modifiers });
    await mouse(ctx, "mouseReleased", to, { button: "left", buttons: 0, clickCount: 1, modifiers });
  } finally {
    ctx.dragged = null;
    if (!ctx.ended) await cdp(ctx, "Input.setInterceptDrags", { enabled: false });
  }
}

async function acting(ctx, work) {
  await during(ctx, attach(ctx.tab));
  await answerWaitingDialog(ctx);
  await startOnPage(ctx);
  ctx.since = Date.now();
  await hideSign(ctx.tab);
  await cdp(ctx, "Page.setInterceptFileChooserDialog", { enabled: true });
  try {
    await work();
    await sleep(ctx, 400);
  } finally {
    if (!ctx.ended) await cdp(ctx, "Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
  }
  if (ctx.chooser) {
    const { params, session } = ctx.chooser;
    const frame = [...(await pageFrames(ctx)).values()].find((f) => f.id === params.frameId && f.session === session);
    const ref = frame && params.backendNodeId ? refFor(ctx, frame, params.backendNodeId) : null;
    ctx.notes.push(`The page asks for a file. Use upload_file${ref ? ` with ref ${ref}` : ""} to give it one.`);
    ctx.chooser = null;
  }
  requireLeft(ctx);
}

function focusField(clear) {
  const tag = this.tagName;
  const type = (this.type || "").toLowerCase();
  if (tag === "SELECT" || (tag === "INPUT" && ["checkbox", "radio", "date", "time", "datetime-local", "month", "week", "range", "color"].includes(type))) throw new Error("Use set_value for this kind of field.");
  if (type === "file") throw new Error("Use upload_file for this field.");
  if (this.disabled || this.readOnly) throw new Error("This field cannot be changed: it is disabled or read only.");
  const inside = () => this.getRootNode().activeElement;
  if (inside() !== this) this.focus();
  let end = true;
  if (tag === "INPUT" || tag === "TEXTAREA") {
    if (clear) this.select();
    else {
      try {
        this.setSelectionRange(this.value.length, this.value.length);
      } catch {
        end = false;
      }
    }
  } else if (this.isContentEditable) {
    const range = document.createRange();
    range.selectNodeContents(this);
    if (!clear) range.collapse(false);
    const chosen = getSelection();
    chosen.removeAllRanges();
    chosen.addRange(range);
  }
  const active = inside();
  return { focused: !!active && (this === active || this.contains(active) || (this.isContentEditable && active.isContentEditable && active.contains(this))), end };
}

function textSpot() {
  const button = "button,a,input,select,textarea,label,summary,[role=button],[role=link],[role=checkbox],[contenteditable=false],[onclick]";
  const box = this.getBoundingClientRect();
  for (const y of [0.5, 0.9, 0.1, 0.7, 0.3]) for (const x of [0.5, 0.95, 0.05, 0.75, 0.25]) {
    const at = [box.x + box.width * x, box.y + box.height * y];
    const top = this.getRootNode().elementFromPoint(...at);
    if (top === this || (top && this.contains(top) && !top.closest(button))) return { x: at[0], y: at[1] };
  }
  return null;
}

function focusedField() {
  let el = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (/^(IFRAME|FRAME|OBJECT|EMBED)$/.test(el?.tagName)) return "frame";
  return el?.isContentEditable || document.designMode === "on" ? "editor" : /^(INPUT|TEXTAREA)$/.test(el?.tagName) ? "field" : null;
}

function fieldText(sent) {
  let el = this instanceof Element ? this : document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el.type === "password") return null;
  const text = typeof el.value === "string" ? el.value : el.isContentEditable ? el.innerText.trim() : null;
  const bare = (s) => s.replace(/\s+/g, "");
  return text === null ? null : { text: text.length > 200 ? `${text.slice(0, 100)} ... ${text.slice(-100)}` : text, whole: bare(text).includes(bare(sent)) };
}

async function focusOn(ctx, el, clear) {
  await requireSame(ctx, el);
  let state = await inPage(ctx, el, focusField, clear);
  if (state.focused) return state;
  await reach(ctx, el);
  const spot = await inPage(ctx, el, textSpot);
  if (!spot) throw new Error(`[${el.ref}] does not take the focus, so nothing was typed. Click it first, then use type without a ref.`);
  const from = await frameOffset(ctx, el.frame);
  await clickAt(ctx, { x: Math.round(spot.x + from.x), y: Math.round(spot.y + from.y) });
  return inPage(ctx, el, focusField, clear);
}

const TYPED_BY_KEY = 60;

async function typeText(ctx, { ref, text = "", clear }) {
  const el = ref != null ? await elementFor(ctx, ref) : null;
  const top = { frame: (await pageFrames(ctx)).main };
  const words = String(text);
  if (el) {
    const { end } = await focusOn(ctx, el, !!clear);
    if (!end) await pressCombo(ctx, (await isMac()) ? "cmd+ArrowRight" : "End");
  } else {
    if (!(await inPage(ctx, top, focusedField))) throw new Error("No field has the focus, so nothing was typed. Give the ref of the field, or click it first.");
    if (clear) await pressCombo(ctx, "mod+a");
  }
  const field = await inPage(ctx, el || top, el ? function () { return /^(INPUT|TEXTAREA)$/.test(this.tagName) ? "field" : "editor"; } : focusedField);
  if (words === "" && clear) await pressCombo(ctx, "Backspace");
  else if (field === "field" && words.length <= TYPED_BY_KEY && !/[\r\n\t]/.test(words)) {
    for (const letter of words) await pressKey(ctx, keyFor(letter));
  } else {
    await requireFocus(ctx);
    await input(ctx, "Input.insertText", { text: words });
  }
  return inPage(ctx, el || top, fieldText, words).catch(() => (checkOpen(ctx), null));
}

function changeField(value) {
  const fire = () => {
    this.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    this.dispatchEvent(new Event("change", { bubbles: true }));
  };
  if (this.disabled || this.getAttribute("aria-disabled") === "true") throw new Error("This field is disabled.");
  const type = (this.type || "").toLowerCase();
  const role = this.getAttribute("role");
  if (this.tagName === "SELECT") {
    const wanted = (Array.isArray(value) ? value : [value]).map(String);
    if (wanted.length > 1 && !this.multiple) throw new Error("This list takes one value.");
    const options = [...this.options];
    const picks = wanted.map((w) => options.find((o) => o.label.trim() === w.trim()) || options.find((o) => o.value === w) || options.find((o) => o.label.trim().toLowerCase() === w.trim().toLowerCase()));
    const missing = picks.findIndex((o) => !o || o.disabled);
    if (missing >= 0) throw new Error(`"${wanted[missing]}" is not in this list. It has: ${options.filter((o) => !o.disabled).map((o) => o.label.trim()).slice(0, 60).join(", ")}`);
    this.focus();
    if (this.multiple) for (const o of options) o.selected = picks.includes(o);
    else this.selectedIndex = options.indexOf(picks[0]);
    fire();
    return { now: [...this.selectedOptions].map((o) => o.label.trim()).join(", ") };
  }
  if (type === "file") throw new Error("Use upload_file for this field.");
  if (type === "checkbox" || type === "radio" || ["checkbox", "switch", "radio", "menuitemcheckbox", "menuitemradio"].includes(role)) {
    const want = value === true || /^(true|on|yes|checked)$/i.test(String(value));
    const checked = () => ("checked" in this ? this.checked : this.getAttribute("aria-checked") === "true");
    if (!want && (type === "radio" || role === "radio") && checked()) throw new Error("A radio button cannot be cleared. Choose another one in the group.");
    if (checked() !== want) this.click();
    return new Promise((r) => setTimeout(r, 50)).then(() => {
      if (checked() !== want) throw new Error("The page did not accept the change.");
      return { now: want ? "on" : "off" };
    });
  }
  if (this.tagName === "INPUT" || this.tagName === "TEXTAREA") {
    if (this.readOnly) throw new Error("This field is read only.");
    const before = this.value;
    this.focus();
    this.value = String(value);
    const formats = { date: "2026-01-31", time: "14:30", "datetime-local": "2026-01-31T14:30", month: "2026-01", week: "2026-W05", color: "#336699", number: "12.5", range: "50" };
    if (formats[type] && String(value) !== "" && (this.value === "" || (type === "color" && this.value !== String(value).toLowerCase()))) {
      this.value = before;
      throw new Error(`This field needs a value such as ${formats[type]}.`);
    }
    fire();
    return { now: type === "password" ? "a hidden value" : this.value.slice(0, 200) };
  }
  if (this.isContentEditable) return { edit: true };
  throw new Error("This is not a field with a value. If it is a custom list, click it and then click the option.");
}
