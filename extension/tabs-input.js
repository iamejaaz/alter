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
  const text = modifiers & 6 ? undefined : k.text;
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, nativeVirtualKeyCode: k.keyCode, modifiers };
  const command = main === 4 && MAC_COMMANDS[`${modifiers}${KEY_NAMES[name.toLowerCase()] || name.toLowerCase()}`];
  await cdp(ctx, "Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", ...base, text, ...(command ? { commands: [command] } : {}) });
  await cdp(ctx, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
}

async function pressKeys(ctx, keys, repeat = 1) {
  const combos = keys === " " ? ["Space"] : flat(keys).split(" ").filter(Boolean);
  if (!combos.length) throw new Error("Say which key to press.");
  const times = Math.min(Math.max(Math.trunc(Number(repeat)) || 1, 1), 100);
  for (let i = 0; i < times; i++) for (const combo of combos) await pressCombo(ctx, combo);
}

const BUTTON_BITS = { left: 1, right: 2, middle: 4 };
const mouse = (ctx, type, { x, y }, more = {}) => cdp(ctx, "Input.dispatchMouseEvent", { type, x, y, ...more });

async function clickAt(ctx, point, { button = "left", count = 1, modifiers = 0 } = {}) {
  await mouse(ctx, "mouseMoved", point, { modifiers });
  for (let clickCount = 1; clickCount <= count; clickCount++) {
    await mouse(ctx, "mousePressed", point, { button, buttons: BUTTON_BITS[button], clickCount, modifiers });
    await mouse(ctx, "mouseReleased", point, { button, buttons: 0, clickCount, modifiers });
  }
}

async function dragTo(ctx, from, to, modifiers) {
  await cdp(ctx, "Input.setInterceptDrags", { enabled: true });
  try {
    await mouse(ctx, "mouseMoved", from, { modifiers });
    await mouse(ctx, "mousePressed", from, { button: "left", buttons: 1, clickCount: 1, modifiers });
    for (let i = 1; i <= 10; i++) {
      const at = { x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10 };
      if (ctx.dragged) await cdp(ctx, "Input.dispatchDragEvent", { type: "dragOver", ...at, data: ctx.dragged, modifiers });
      else {
        await mouse(ctx, "mouseMoved", at, { button: "left", buttons: 1, modifiers });
        await sleep(ctx, 20);
        if (ctx.dragged) await cdp(ctx, "Input.dispatchDragEvent", { type: "dragEnter", ...at, data: ctx.dragged, modifiers });
      }
    }
    if (ctx.dragged) await cdp(ctx, "Input.dispatchDragEvent", { type: "drop", ...to, data: ctx.dragged, modifiers });
    await mouse(ctx, "mouseReleased", to, { button: "left", buttons: 0, clickCount: 1, modifiers });
  } finally {
    ctx.dragged = null;
    if (!ctx.ended) await cdp(ctx, "Input.setInterceptDrags", { enabled: false });
  }
}

async function acting(ctx, work) {
  await during(ctx, attach(ctx.tab));
  await answerWaitingDialog(ctx);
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
  this.focus();
  if (tag === "INPUT" || tag === "TEXTAREA") {
    if (clear) this.select();
    else {
      try {
        this.setSelectionRange(this.value.length, this.value.length);
      } catch {}
    }
  } else if (this.isContentEditable) {
    const range = document.createRange();
    range.selectNodeContents(this);
    if (!clear) range.collapse(false);
    const chosen = getSelection();
    chosen.removeAllRanges();
    chosen.addRange(range);
  }
}

function fieldText() {
  let el = this instanceof Element ? this : document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  if (!el || el.type === "password") return null;
  if (typeof el.value === "string") return el.value.slice(0, 200);
  return el.isContentEditable ? el.innerText.trim().slice(0, 200) : null;
}

async function typeText(ctx, { ref, text = "", clear }) {
  const el = ref != null ? await elementFor(ctx, ref) : null;
  if (el) {
    await inPage(ctx, el, focusField, false);
    await clickAt(ctx, await centerOf(ctx, el));
    await inPage(ctx, el, focusField, !!clear);
  } else if (clear) await pressCombo(ctx, "mod+a");
  if (text === "" && clear) await pressCombo(ctx, "Backspace");
  else await cdp(ctx, "Input.insertText", { text: String(text) });
  return inPage(ctx, el || { frame: (await pageFrames(ctx)).main }, fieldText).catch(() => (checkOpen(ctx), null));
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
