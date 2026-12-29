const SCRIPT_CHARS = 20_000;
const NOT_OPENED = "Alter only closes tabs that this chat opened. Ask the user to close this one.";

async function after(ctx, note) {
  await settle(ctx);
  requireLeft(ctx);
  if (ctx.panel) await keepArrival(ctx);
  await Promise.all(ctx.popups);
  if (ctx.inBatch) return { text: note };
  const page = await snapshot(ctx, { max: AFTER_CHARS, acted: true });
  return { text: `${note}\n\n${page.text}` };
}

async function targetPoint(ctx, { ref, coordinate }, name = "Give") {
  if (ref != null) return reach(ctx, await elementFor(ctx, ref));
  if (coordinate != null) return pointFor(ctx, coordinate);
  throw new Error(`${name} a ref from read_page or find, or a coordinate from the last screenshot.`);
}

const targetName = ({ ref, coordinate }, el) => (ref != null ? `[${ref}]${el?.label ? ` ${quoted(el.label)}` : ""}` : `at ${coordinate.join(", ")}`);
const modifiersOf = (args) => modifierBits(Array.isArray(args.modifiers) ? args.modifiers : String(args.modifiers || "").split(/[+\s,]+/));

async function requireClickable(ctx, el, button) {
  const { node } = await cdp(ctx, "DOM.describeNode", { backendNodeId: el.node }, el.frame.session);
  if (button === "left") {
    if (node.nodeName === "SELECT") throw new Error(`[${el.ref}] is a list. Use set_value with the option you want.`);
    const attributes = node.attributes || [];
    const type = attributes[attributes.indexOf("type") + 1];
    if (node.nodeName === "INPUT" && attributes.includes("type") && ["date", "time", "datetime-local", "month", "week", "color"].includes(String(type).toLowerCase())) throw new Error(`[${el.ref}] opens a picker outside the page. Use set_value for it.`);
  }
  if (await inPage(ctx, el, function () { const own = this instanceof Element ? this : this.parentElement; return own.matches(":disabled") || !!own.closest("[aria-disabled=true]"); })) throw new Error(`[${el.ref}] is disabled, so nothing was clicked.`);
}

async function keepMenuInPage(ctx) {
  const frames = await pageFrames(ctx);
  for (const frame of frames.values()) {
    if (await frameAllowed(ctx, frames, frame)) {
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
    if (ctx.panel) return listPanelTabs(ctx);
    const tabs = await alterTabs();
    const { last } = chatOf(ctx);
    if (!tabs.length) return { text: "No tabs are shared with Alter. Use tab_open with a URL to open one in the user's browser." };
    const sites = await allowedSites();
    const line = (t) => {
      if (othersTab(ctx, t.id)) return `${t.id}: opened by another chat, so this chat cannot use it`;
      const site = siteOf(t.url);
      const mark = t.id === last ? " (last used)" : "";
      return sites.includes(site) ? `${t.id}${mark}: ${flat(t.title)}\n  ${redact(t.url)}` : `${t.id}${mark}: on ${site || "a page that is not a website"}, not allowed yet`;
    };
    return { text: `These tabs are in ${browserName() || "the user's browser"}.\n${tabs.map(line).join("\n")}` };
  },
  async tab_site(ctx) {
    if (ctx.panel) return { text: await siteForPanel(ctx) };
    const want = ctx.args.tab != null ? Number(ctx.args.tab) : chatOf(ctx).last;
    const tab = (await alterTabs()).find((t) => t.id === want && !othersTab(ctx, t.id));
    return { text: siteOf(tab?.url) || "" };
  },
  async tab_open(ctx) {
    const url = webAddress(ctx.args.url);
    if (!panelTarget(ctx, url)) await requireSite(ctx, url, null);
    const [group] = await alterGroups();
    const tab = await chrome.tabs.create({ url: "about:blank", active: false, ...(group ? { windowId: group.windowId } : {}) });
    ctx.tab = tab.id;
    opened[tab.id] = ctx.chat;
    if (ctx.panel) given[tab.id] = { chat: ctx.chat, origin: panelTarget(ctx, url), by: "open" };
    chatOf(ctx).last = tab.id;
    await addToGroup(tab.id);
    await during(ctx, attach(tab.id));
    const stopped = await goTo(ctx, url);
    if (stopped && !siteOf((await chrome.tabs.get(tab.id)).url)) {
      ctx.closing = true;
      await sleep(ctx, 300);
      await chrome.tabs.remove(tab.id).catch(() => {});
      return { text: ctx.notes.length ? "There is no page to read at this address, so the new tab was closed." : "The browser did not open a page at this address, so the new tab was closed." };
    }
    showSign(tab.id);
    return after(ctx, `Opened tab ${tab.id}.`);
  },
  async tab_close(ctx) {
    if (ctx.args.tab == null) throw new Error("Say which tab to close.");
    if (ctx.panel && opened[Number(ctx.args.tab)] !== ctx.chat) throw new Error(NOT_OPENED);
    const tab = await useTab(ctx, { anySite: true });
    if (opened[tab.id] !== ctx.chat) throw new Error(NOT_OPENED);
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
    const step = ["back", "forward", "reload"].includes(ctx.args.url);
    const url = step ? ctx.args.url : webAddress(ctx.args.url);
    if (!step && !ctx.panel) await requireSite(ctx, url);
    const tab = await useTab(ctx, { anySite: !step || crashed.has(Number(ctx.args.tab ?? chatOf(ctx).last)), act: true });
    if (!step && ctx.panel) {
      if (!panelTarget(ctx, url)) await requireSite(ctx, url);
      ctx.arriving = panelTarget(ctx, url);
    }
    if (siteOf(tab.url) && !crashed.has(tab.id)) {
      await during(ctx, attach(tab.id));
      await answerWaitingDialog(ctx);
    }
    ctx.since = Date.now();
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
    if (el) await requireClickable(ctx, el, button);
    await acting(ctx, async () => {
      if (button === "right") await keepMenuInPage(ctx);
      await clickAt(ctx, await targetPoint(ctx, args), { button, count, modifiers });
    });
    return after(ctx, `${button === "right" ? "Right clicked" : count === 3 ? "Triple clicked" : count === 2 ? "Double clicked" : "Clicked"} ${targetName(args, el)}.`);
  },
  async hover(ctx) {
    await useTab(ctx, { act: true });
    await acting(ctx, async () => {
      const point = await targetPoint(ctx, ctx.args);
      await requirePoint(ctx, point);
      await mouse(ctx, "mouseMoved", point);
    });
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
    const said = now == null ? "Typed." : now.whole ? `Typed. The field now has: ${now.text}` : `Typed, but the field does not hold all of it. It now has: ${now.text}. The page may have changed it or put it in more than one field, so read the page.`;
    return (await movedAway(ctx)) || { text: said };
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
      await requireSame(ctx, el);
      const done = await inPage(ctx, el, changeField, value ?? "");
      now = done.edit ? (await typeText(ctx, { ref, text: value, clear: true }))?.text : done.now;
    });
    return after(ctx, `[${ref}] is now: ${now}`);
  },
  async upload_file(ctx) {
    const { ref } = ctx.args;
    if (!ctx.files?.length) throw new Error("Alter did not get the files to upload.");
    await useTab(ctx, { act: true });
    let done = null;
    await acting(ctx, async () => {
      const el = ref != null ? await elementFor(ctx, ref) : null;
      const frames = el ? el.frames : await pageFrames(ctx);
      requireApproved(ctx, frames.main.url);
      if (el) done = await inPage(ctx, el, putFiles, ctx.files);
      else {
        for (const frame of frames.values()) if (!done && (await frameAllowed(ctx, frames, frame))) done = await inPage(ctx, { frame }, putFiles, ctx.files);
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
    const { ref, coordinate } = ctx.args;
    const at = ref != null ? await centerOf(ctx, await elementFor(ctx, ref)) : coordinate ? await pointFor(ctx, coordinate) : await viewSize(ctx).then((v) => ({ x: v.width / 2, y: v.height / 2 }));
    const by = within(amount, 6, 100) * 100;
    await hideSign(ctx.tab);
    await startOnPage(ctx);
    if (coordinate) await requirePoint(ctx, at);
    const hit = await nodeAt(ctx, at);
    const box = hit.node && (await frameAllowed(ctx, hit.frames, hit.frame)) ? hit : { frame: hit.frames.main };
    const before = await inPage(ctx, box, scrolledTo, way);
    await mouse(ctx, "mouseWheel", at, { deltaX: way[0] * by, deltaY: way[1] * by });
    await sleep(ctx, 500);
    const away = await movedAway(ctx);
    if (away) return away;
    const now = await inPage(ctx, box, scrolledTo, way, before.up);
    const place = `The ${now.page ? "page" : "panel"} is at ${now.at} of ${now.most} ${way[1] ? "down" : "across"}.`;
    return { text: now.at === before.at ? `Nothing moved. ${before.up < 0 ? "Nothing here scrolls that way, or it is already at the end." : ""} ${place}`.replace("  ", " ") : `Scrolled ${direction}. ${place}` };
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
    await cdp(ctx, "Emulation.setDeviceMetricsOverride", sizeOf([w, h]));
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
    const parts = (ctx.steps = []);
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
        ctx.steps = [];
        throw new Error([...parts.filter((p) => p.text).map((p) => p.text), `Step ${i + 1}, ${tool}, failed: ${text}`, i + 1 < actions.length ? "The steps after it did not run." : ""].filter(Boolean).join("\n"));
      }
    }
    ctx.args = whole;
    if (!read && ctx.tab != null) parts.push(await snapshot(ctx, { max: AFTER_CHARS, acted: true }));
    return { text: "", parts };
  },
};

function scrolledTo(way, up) {
  const down = way[1] !== 0;
  const root = document.scrollingElement || document.documentElement;
  const chain = [];
  for (let el = this instanceof Node ? (this instanceof Element ? this : this.parentElement) : null; el; el = el.parentElement || el.getRootNode().host) {
    if (el !== root && el !== document.body && /auto|scroll|overlay/.test(getComputedStyle(el)[down ? "overflowY" : "overflowX"])) chain.push(el);
  }
  chain.push(root);
  const read = (el) => {
    const [at, all, seen] = down ? [el.scrollTop, el.scrollHeight, el.clientHeight] : [el.scrollLeft, el.scrollWidth, el.clientWidth];
    return { at: Math.round(at), most: Math.max(0, Math.round(all - seen)), page: el === root };
  };
  const list = chain.map(read);
  const i = up ?? list.findIndex(({ at, most }) => (way[0] + way[1] > 0 ? at < most - 1 : at > 0));
  const shown = i >= 0 ? i : Math.max(0, list.findIndex(({ most }) => most > 0));
  return { ...(list[shown] || list.at(-1)), up: i };
}

async function goTo(ctx, url) {
  ctx.since = Date.now();
  if (!attached.has(ctx.tab)) await chrome.tabs.update(ctx.tab, { url });
  else {
    const { errorText } = await cdp(ctx, "Page.navigate", { url });
    requireLeft(ctx);
    if (errorText === "net::ERR_ABORTED") return true;
    if (errorText) throw new Error(`The page did not load: ${errorText.replace("net::", "")}.`);
  }
}
