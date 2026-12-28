const SCRIPT_CHARS = 20_000;

async function after(ctx, note) {
  await settle(ctx);
  requireLeft(ctx);
  await Promise.all(ctx.popups);
  if (ctx.inBatch) return { text: note };
  const page = await snapshot(ctx, { max: AFTER_CHARS });
  return { text: `${note}\n\n${page.text}` };
}

async function targetPoint(ctx, { ref, coordinate }, name = "Give") {
  if (ref != null) return centerOf(ctx, await elementFor(ctx, ref));
  if (coordinate != null) return pointFor(ctx, coordinate);
  throw new Error(`${name} a ref from read_page or find, or a coordinate from the last screenshot.`);
}

const targetName = ({ ref, coordinate }) => (ref != null ? `[${ref}]` : `at ${coordinate.join(", ")}`);
const modifiersOf = (args) => modifierBits(Array.isArray(args.modifiers) ? args.modifiers : String(args.modifiers || "").split(/[+\s,]+/));

function coveredBy() {
  const box = [...this.getClientRects()].find((r) => r.width * r.height > 1);
  const top = box && this.getRootNode().elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  if (!top || top === this || this.contains(top) || top.contains(this) || top.shadowRoot?.contains(this)) return null;
  const label = top.closest("label");
  if (label && label.control === this) return null;
  return `${top.tagName.toLowerCase()}${top.id ? `#${top.id}` : ""} ${(top.innerText || "").trim().slice(0, 60)}`.trim();
}

async function stopNativePopups(ctx, el) {
  if (!el) return;
  const { node } = await cdp(ctx, "DOM.describeNode", { backendNodeId: el.node }, el.frame.session);
  if (node.nodeName === "SELECT") throw new Error(`[${el.ref}] is a list. Use set_value with the option you want.`);
  const attributes = node.attributes || [];
  const type = attributes[attributes.indexOf("type") + 1];
  if (node.nodeName === "INPUT" && attributes.includes("type") && ["date", "time", "datetime-local", "month", "week", "color"].includes(String(type).toLowerCase())) throw new Error(`[${el.ref}] opens a picker outside the page. Use set_value for it.`);
}

async function keepMenuInPage(ctx) {
  const frames = await pageFrames(ctx);
  for (const frame of frames.values()) {
    if (await frameAllowed(frames, frame)) {
      await inPage(ctx, { frame }, () => {
        const stop = (event) => event.preventDefault();
        addEventListener("contextmenu", stop, { once: true });
        setTimeout(() => removeEventListener("contextmenu", stop), 1000);
      }).catch(() => checkOpen(ctx));
    }
  }
}

function putFiles(files) {
  const input = (() => {
    if (!(this instanceof Element)) return null;
    if (this.matches("input[type=file]")) return this;
    if (this.control?.type === "file") return this.control;
    for (let el = this, i = 0; el && i < 4; el = el.parentElement, i++) {
      const inside = el.querySelectorAll("input[type=file]");
      if (inside.length === 1) return inside[0];
    }
    return null;
  })() || (() => {
    if (this instanceof Element) return null;
    const all = [];
    const look = (root) => {
      for (const el of root.querySelectorAll("*")) {
        if (el.matches("input[type=file]")) all.push(el);
        if (el.shadowRoot) look(el.shadowRoot);
      }
    };
    look(document);
    if (all.length > 1) throw new Error(`The page has ${all.length} file fields. Pass the ref of the one to use.`);
    return all[0];
  })();
  if (!input) return null;
  if (input.disabled) throw new Error("This file field is disabled.");
  if (files.length > 1 && !input.multiple) throw new Error("This field takes one file.");
  const box = new DataTransfer();
  for (const { name, type, data } of files) box.items.add(new File([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], name, { type }));
  input.files = box.files;
  input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
  return [...input.files].map((f) => `${f.name} (${f.size} bytes)`);
}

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

const TOOLS = {
  async tabs_list(ctx) {
    const tabs = await alterTabs();
    const { last } = chatOf(ctx);
    if (!tabs.length) return { text: "No tabs are shared with Alter. Use tab_open with a URL to open one in the user's browser." };
    const mark = (t) => (t.id === last ? " (last used)" : opened[t.id] && opened[t.id] !== ctx.chat ? " (opened by another chat)" : "");
    return { text: tabs.map((t) => `${t.id}${mark(t)}: ${t.title}\n  ${t.url}`).join("\n") };
  },
  async tab_open(ctx) {
    const { url } = ctx.args;
    await requireSite(ctx, url);
    const [group] = await alterGroups();
    const tab = await chrome.tabs.create({ url: "about:blank", active: false, ...(group ? { windowId: group.windowId } : {}) });
    ctx.tab = tab.id;
    opened[tab.id] = ctx.chat;
    chatOf(ctx).last = tab.id;
    await addToGroup(tab.id);
    await during(ctx, attach(tab.id));
    await goTo(ctx, url);
    showSign(tab.id);
    return after(ctx, `Opened tab ${tab.id}.`);
  },
  async tab_close(ctx) {
    if (ctx.args.tab == null) throw new Error("Say which tab to close.");
    const tab = await useTab(ctx, { anySite: true });
    if (opened[tab.id] !== ctx.chat) throw new Error("Alter only closes tabs that this chat opened. Ask the user to close this one.");
    ctx.closing = true;
    if (ctx.args.force !== true && siteOf(tab.url) && !crashed.has(tab.id)) {
      await cdp(ctx, "Page.close").catch(() => checkOpen(ctx));
      for (let i = 0; i < 10 && !ctx.kept && (await chrome.tabs.get(tab.id).catch(() => null)); i++) await sleep(ctx, 100);
      requireLeft(ctx);
    }
    await chrome.tabs.remove(tab.id).catch(() => {});
    return { text: `Closed tab ${tab.id}.` };
  },
  async navigate(ctx) {
    const { url } = ctx.args;
    const step = ["back", "forward", "reload"].includes(url);
    if (!step) await requireSite(ctx, url);
    const tab = await useTab(ctx, { anySite: !step || crashed.has(Number(ctx.args.tab ?? chatOf(ctx).last)), act: true });
    if (siteOf(tab.url) && !crashed.has(tab.id)) {
      await during(ctx, attach(tab.id));
      await answerWaitingDialog(ctx);
    }
    if (url === "back") await chrome.tabs.goBack(tab.id);
    else if (url === "forward") await chrome.tabs.goForward(tab.id);
    else if (url === "reload") await chrome.tabs.reload(tab.id);
    else await goTo(ctx, url);
    crashed.delete(tab.id);
    await sleep(ctx, 400);
    return after(ctx, step ? `Went ${url === "reload" ? "through a reload" : url}.` : `Went to ${url}.`);
  },
  async read_page(ctx) {
    const { filter, ref, max_chars } = ctx.args;
    await useTab(ctx);
    return snapshot(ctx, { filter, ref, max: within(max_chars, READ_CHARS, READ_CHARS) });
  },
  async page_text(ctx) {
    const tab = await useTab(ctx);
    const most = within(ctx.args.max_chars, 50_000, 60_000);
    const text = await inPage(ctx, { frame: (await pageFrames(ctx)).main }, articleText);
    return (await movedAway(ctx)) || { text: `${tab.title}\n${tab.url}\n\n${text.slice(0, most)}${text.length > most ? `\n(cut at ${most} of ${text.length} characters)` : ""}` };
  },
  async find(ctx) {
    await useTab(ctx);
    return findOnPage(ctx, ctx.args.query);
  },
  async click(ctx) {
    const { args } = ctx;
    await useTab(ctx, { act: true });
    const button = args.button || "left";
    if (!BUTTON_BITS[button]) throw new Error("button is left, right or middle.");
    const count = within(args.count, 1, 3);
    const modifiers = await modifiersOf(args);
    const el = args.ref != null ? await elementFor(ctx, args.ref) : null;
    if (button === "left") await stopNativePopups(ctx, el);
    await acting(ctx, async () => {
      if (button === "right") await keepMenuInPage(ctx);
      const point = await targetPoint(ctx, args);
      if (el) {
        const cover = await inPage(ctx, el, coveredBy).catch(() => (checkOpen(ctx), null));
        if (cover) ctx.notes.push(`Something covers [${args.ref}], so the click may have landed on it: ${cover}`);
      }
      await clickAt(ctx, point, { button, count, modifiers });
    });
    return after(ctx, `${button === "right" ? "Right clicked" : count === 3 ? "Triple clicked" : count === 2 ? "Double clicked" : "Clicked"} ${targetName(args)}.`);
  },
  async hover(ctx) {
    await useTab(ctx, { act: true });
    await acting(ctx, async () => mouse(ctx, "mouseMoved", await targetPoint(ctx, ctx.args)));
    return after(ctx, `Moved the pointer over ${targetName(ctx.args)}.`);
  },
  async drag(ctx) {
    const { from_ref, from, to_ref, to } = ctx.args;
    await useTab(ctx, { act: true });
    await acting(ctx, async () => {
      const end = await targetPoint(ctx, { ref: to_ref, coordinate: to }, "For the end, give");
      const start = await targetPoint(ctx, { ref: from_ref, coordinate: from }, "For the start, give");
      await dragTo(ctx, start, to_ref != null ? await targetPoint(ctx, { ref: to_ref }) : end, await modifiersOf(ctx.args));
    });
    return after(ctx, "Dragged it.");
  },
  async type(ctx) {
    const { submit } = ctx.args;
    await useTab(ctx, { act: true });
    let now;
    await acting(ctx, async () => {
      now = await typeText(ctx, ctx.args);
      if (submit) await pressCombo(ctx, "Enter");
    });
    if (submit) return after(ctx, "Typed and pressed Enter.");
    return (await movedAway(ctx)) || { text: `Typed.${now != null ? ` The field now has: ${now}` : ""}` };
  },
  async press_key(ctx) {
    const { key, repeat } = ctx.args;
    await useTab(ctx, { act: true });
    await acting(ctx, () => pressKeys(ctx, String(key ?? ""), repeat));
    return after(ctx, `Pressed ${key}${repeat > 1 ? ` ${repeat} times` : ""}.`);
  },
  async set_value(ctx) {
    const { ref, value } = ctx.args;
    await useTab(ctx, { act: true });
    const el = await elementFor(ctx, ref);
    let now;
    await acting(ctx, async () => {
      const done = await inPage(ctx, el, changeField, value ?? "");
      now = done.edit ? await typeText(ctx, { ref, text: value, clear: true }) : done.now;
    });
    return after(ctx, `[${ref}] is now: ${now}`);
  },
  async upload_file(ctx) {
    const { ref } = ctx.args;
    if (!ctx.files?.length) throw new Error("Alter did not get the files to upload.");
    await useTab(ctx, { act: true });
    let done = null;
    await acting(ctx, async () => {
      if (ref != null) done = await inPage(ctx, await elementFor(ctx, ref), putFiles, ctx.files);
      else {
        const frames = await pageFrames(ctx);
        for (const frame of frames.values()) if (!done && (await frameAllowed(frames, frame))) done = await inPage(ctx, { frame }, putFiles, ctx.files);
      }
    });
    if (!done) throw new Error("There is no file field there. Click the page's own upload button first, then call upload_file again.");
    return after(ctx, `Added ${done.join(", ")}.`);
  },
  async scroll(ctx) {
    const { direction, amount } = ctx.args;
    const way = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[direction];
    if (!way) throw new Error("direction is up, down, left or right.");
    await useTab(ctx);
    const { main } = await pageFrames(ctx);
    const where = () => inPage(ctx, { frame: main }, () => [scrollX, scrollY, document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight].map(Math.round));
    const at = ctx.args.ref != null || ctx.args.coordinate ? await targetPoint(ctx, ctx.args) : await viewSize(ctx).then((v) => ({ x: v.width / 2, y: v.height / 2 }));
    const by = within(amount, 6, 100) * 100;
    await hideSign(ctx.tab);
    await mouse(ctx, "mouseWheel", at, { deltaX: way[0] * by, deltaY: way[1] * by });
    await sleep(ctx, 500);
    const [x, y, right, bottom] = await where();
    return (await movedAway(ctx)) || { text: `Scrolled ${direction}. The page is at ${y} of ${Math.max(bottom, 0)} down${right > 0 ? ` and ${x} of ${right} across` : ""}.` };
  },
  async scroll_to(ctx) {
    await useTab(ctx);
    await centerOf(ctx, await elementFor(ctx, ctx.args.ref));
    await sleep(ctx, 300);
    return { text: `[${ctx.args.ref}] is on the screen now.` };
  },
  async screenshot(ctx) {
    await useTab(ctx);
    return takeScreenshot(ctx);
  },
  async run_script(ctx) {
    const { code } = ctx.args;
    if (!String(code || "").trim()) throw new Error("Give the JavaScript to run in code.");
    await useTab(ctx, { act: true });
    const before = await movedAway(ctx);
    if (before) return before;
    const { result, exceptionDetails } = await cdp(ctx, "Runtime.evaluate", { expression: String(code), awaitPromise: true, replMode: true, userGesture: true, timeout: Math.max(ctx.deadline - Date.now() - 2000, 1000) }).catch((e) => {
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
  async console_messages(ctx) {
    await useTab(ctx);
    return consoleMessages(ctx);
  },
  async network_requests(ctx) {
    await useTab(ctx);
    return networkRequests(ctx);
  },
  async resize(ctx) {
    const { width, height } = ctx.args;
    await useTab(ctx);
    if (width == null && height == null) {
      await cdp(ctx, "Emulation.clearDeviceMetricsOverride");
      viewports.delete(ctx.tab);
      return after(ctx, "The page is back to its normal size.");
    }
    const [w, h] = [Number(width), Number(height)];
    if (!(w >= 200 && w <= 4000 && h >= 200 && h <= 4000)) throw new Error("width and height are pixels from 200 to 4000. Leave both out to go back to the normal size.");
    await cdp(ctx, "Emulation.setDeviceMetricsOverride", { width: Math.round(w), height: Math.round(h), deviceScaleFactor: 0, mobile: false });
    viewports.set(ctx.tab, [w, h]);
    return after(ctx, `The page is now ${w} x ${h}. Call resize without a size when you are done.`);
  },
  async wait(ctx) {
    await useTab(ctx);
    await sleep(ctx, Math.min(Math.max(Number(ctx.args.seconds) || 2, 0), 10) * 1000);
    return ctx.inBatch ? { text: "Waited." } : snapshot(ctx);
  },
  async batch(ctx) {
    const { actions } = ctx.args;
    if (!Array.isArray(actions) || !actions.length || actions.length > 20) throw new Error("actions is a list of 1 to 20 steps, each with tool and args.");
    const bad = actions.find((a) => !a || !Object.hasOwn(TOOLS, a.tool) || ["batch", "run_script", "upload_file"].includes(a.tool));
    if (bad) throw new Error(`${bad?.tool || "A step without a tool"} cannot be used in batch. Call it on its own.`);
    const whole = ctx.args;
    const parts = [];
    let read = false;
    ctx.inBatch = true;
    for (const [i, { tool, args = {} }] of actions.entries()) {
      if (ctx.deadline - Date.now() < 6000) {
        parts.push({ text: `Step ${i + 1} and later did not run, because time was up. Go on from step ${i + 1}.` });
        break;
      }
      ctx.args = { ...(whole.tab != null && tool !== "tab_open" ? { tab: whole.tab } : {}), ...args };
      try {
        const out = await TOOLS[tool](ctx);
        const text = withNotes(ctx, out.text);
        ctx.notes.length = 0;
        parts.push({ text: `Step ${i + 1}, ${tool}: ${text}` }, ...(out.parts || (out.image ? [{ image: out.image }] : [])));
        read = ["read_page", "find", "page_text", "screenshot", "tabs_list", "tab_close"].includes(tool);
      } catch (e) {
        const text = withNotes(ctx, plainError(e));
        ctx.notes.length = 0;
        checkOpen(ctx);
        throw new Error([...parts.filter((p) => p.text).map((p) => p.text), `Step ${i + 1}, ${tool}, failed: ${text}`, i + 1 < actions.length ? "The steps after it did not run." : ""].filter(Boolean).join("\n"));
      }
    }
    ctx.args = whole;
    if (!read && ctx.tab != null) parts.push(await snapshot(ctx, { max: AFTER_CHARS }));
    return { text: "", parts };
  },
};

async function goTo(ctx, url) {
  if (!attached.has(ctx.tab)) await chrome.tabs.update(ctx.tab, { url });
  else {
    const { errorText } = await cdp(ctx, "Page.navigate", { url });
    requireLeft(ctx);
    if (errorText && errorText !== "net::ERR_ABORTED") throw new Error(`The page did not load: ${errorText.replace("net::", "")}.`);
  }
}
