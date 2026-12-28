const INTERACTIVE = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "slider", "spinbutton",
  "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "listbox", "treeitem",
  "PopUpButton", "Date", "DateTime", "InputTime", "ColorWell", "ToggleButton", "MenuListPopup", "MenuListOption", "DisclosureTriangle",
]);
const SKIP = new Set(["generic", "none", "presentation", "InlineTextBox", "LineBreak", "group", "paragraph", "Section", "LayoutTable", "LayoutTableRow", "LayoutTableCell"]);
const FRAME_ROLES = new Set(["Iframe", "IframePresentational"]);
const READ_CHARS = 60_000;
const AFTER_CHARS = 20_000;
const REFS_KEPT = 1500;

const refs = new Map();
const refKey = (ctx) => `${ctx.tab}:${ctx.chat}`;

function dropRefs(tabId) {
  for (const key of refs.keys()) if (key.startsWith(`${tabId}:`)) refs.delete(key);
}

const keptRefs = () => [...refs].map(([key, book]) => [key, book.next, [...book.nodes].slice(-REFS_KEPT)]);

function loadRefs(kept) {
  for (const [key, next, nodes] of kept) refs.set(key, { next, nodes: new Map(nodes), known: new Map(nodes.map(([n, e]) => [nodeKey(e), n])) });
}

const nodeKey = (e) => `${e.frame}:${e.loader}:${e.node}`;

function refFor(ctx, frame, node) {
  const key = refKey(ctx);
  if (!refs.has(key)) refs.set(key, { next: 1, nodes: new Map(), known: new Map() });
  const book = refs.get(key);
  const entry = { node, frame: frame.id, loader: frame.loaderId };
  const known = book.known.get(nodeKey(entry));
  if (known) return known;
  const ref = book.next++;
  book.nodes.set(ref, entry);
  book.known.set(nodeKey(entry), ref);
  return ref;
}

async function pageFrames(ctx) {
  const frames = new Map();
  const add = (tree, session, top) => {
    const { id, loaderId, url, parentId } = tree.frame;
    frames.set(id, { id, loaderId, url, parentId, session, top });
    for (const child of tree.childFrames || []) add(child, session, top);
  };
  const { frameTree } = await cdp(ctx, "Page.getFrameTree");
  add(frameTree, undefined, null);
  for (const [id, { session }] of subFrames.get(ctx.tab) || []) {
    const sub = await cdp(ctx, "Page.getFrameTree", {}, session).catch((e) => (checkOpen(ctx), null));
    if (sub) add(sub.frameTree, session, id);
  }
  frames.main = frames.get(frameTree.frame.id);
  return frames;
}

async function frameAllowed(frames, frame) {
  for (let f = frame; f; f = frames.get(f.parentId)) {
    if (!/^(about|data|blob):/.test(f.url)) return siteAllowed(f.url);
  }
  return true;
}

async function elementFor(ctx, ref) {
  const entry = refs.get(refKey(ctx))?.nodes.get(Number(ref));
  if (!entry) throw new Error(`No element [${ref}] in this tab. Call read_page or find, then use a ref from its answer.`);
  const frames = await pageFrames(ctx);
  const frame = frames.get(entry.frame);
  if (!frame || frame.loaderId !== entry.loader) throw new Error(`The page changed and [${ref}] is gone. Call read_page again.`);
  if (!(await frameAllowed(frames, frame))) await requireSite(ctx, frame.url);
  return { ref: Number(ref), node: entry.node, frame, frames };
}

async function inPage(ctx, { frame, node }, fn, ...args) {
  const { executionContextId } = await cdp(ctx, "Page.createIsolatedWorld", { frameId: frame.id, worldName: "alter" }, frame.session);
  const call = { functionDeclaration: fn.toString(), arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true };
  if (node) call.objectId = (await cdp(ctx, "DOM.resolveNode", { backendNodeId: node, executionContextId }, frame.session)).object.objectId;
  else call.executionContextId = executionContextId;
  const { result, exceptionDetails } = await cdp(ctx, "Runtime.callFunctionOn", call, frame.session);
  if (exceptionDetails) throw new Error((exceptionDetails.exception?.description || exceptionDetails.text).split("\n")[0].replace(/^Error: /, ""));
  return result.value;
}

async function frameOffset(ctx, frame) {
  if (!frame.top) return { x: 0, y: 0 };
  const { parent } = subFrames.get(ctx.tab).get(frame.top);
  const { backendNodeId } = await cdp(ctx, "DOM.getFrameOwner", { frameId: frame.top }, parent);
  const { model } = await cdp(ctx, "DOM.getBoxModel", { backendNodeId }, parent);
  const above = [...subFrames.get(ctx.tab)].find(([, f]) => f.session === parent);
  const up = await frameOffset(ctx, { top: above ? above[0] : null });
  return { x: up.x + model.content[0], y: up.y + model.content[1] };
}

async function centerOf(ctx, el) {
  const { session } = el.frame;
  for (let id = el.frame.top; id; ) {
    const { parent } = subFrames.get(ctx.tab).get(id);
    const { backendNodeId } = await cdp(ctx, "DOM.getFrameOwner", { frameId: id }, parent);
    await cdp(ctx, "DOM.scrollIntoViewIfNeeded", { backendNodeId }, parent);
    id = [...subFrames.get(ctx.tab)].find(([, f]) => f.session === parent)?.[0];
  }
  await cdp(ctx, "DOM.scrollIntoViewIfNeeded", { backendNodeId: el.node }, session).catch((e) => {
    checkOpen(ctx);
    if (!/layout object/i.test(e.message)) throw e;
  });
  const { quads } = await cdp(ctx, "DOM.getContentQuads", { backendNodeId: el.node }, session).catch(() => (checkOpen(ctx), { quads: [] }));
  const size = (q) => Math.abs((q[4] - q[0]) * (q[5] - q[1]));
  const quad = quads.find((q) => size(q) > 1);
  if (!quad) throw new Error(`[${el.ref}] is not visible on the page, so it cannot be clicked. For an option in a list use set_value on the list.`);
  const from = await frameOffset(ctx, el.frame);
  return { x: (quad[0] + quad[4]) / 2 + from.x, y: (quad[1] + quad[5]) / 2 + from.y };
}

async function clickableNodes(ctx, session) {
  const shot = await cdp(ctx, "DOMSnapshot.captureSnapshot", { computedStyles: [] }, session).catch(() => (checkOpen(ctx), null));
  const found = new Set();
  for (const { nodes } of shot?.documents || []) for (const i of nodes.isClickable?.index || []) found.add(nodes.backendNodeId[i]);
  return found;
}

const flat = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

async function collect(ctx, { under } = {}) {
  const frames = under?.frames || (await pageFrames(ctx));
  const clickable = new Map();
  const out = [];
  const readFrame = async (frame, depth, from) => {
    if (!clickable.has(frame.session)) clickable.set(frame.session, await clickableNodes(ctx, frame.session));
    const clicks = clickable.get(frame.session);
    const { nodes } = await cdp(ctx, "Accessibility.getFullAXTree", { frameId: frame.id }, frame.session);
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const textOf = (n, room = 160) => {
      if (n.role?.value === "StaticText") return flat(n.name?.value);
      let text = "";
      for (const id of n.childIds || []) {
        const child = byId.get(id);
        if (child) text += " " + textOf(child, room);
        if (text.length > room) break;
      }
      return flat(text);
    };
    const walk = async (n, depth, parentName, inControl) => {
      const role = n.role?.value || "";
      const name = flat(n.name?.value).slice(0, 200);
      if (role === "InlineTextBox" || (role === "StaticText" && (!name || name === parentName))) return;
      const states = (n.properties || []).filter((p) => ["checked", "selected", "expanded", "disabled", "focused", "required", "invalid"].includes(p.name) && p.value?.value && p.value.value !== "false").map((p) => p.name);
      let kind = "text";
      let label = name;
      let next = depth;
      const node = n.backendDOMNodeId;
      if (!n.ignored && INTERACTIVE.has(role)) kind = "control";
      else if (node && !inControl && !FRAME_ROLES.has(role) && role !== "RootWebArea" && role !== "StaticText" && role !== "LabelText" && (clicks.has(node) || n.properties?.some((p) => p.name === "focusable" && p.value?.value))) {
        const text = textOf(n);
        if (text && text.length <= 120) {
          kind = "clickable";
          label = name || text;
        }
      }
      const isFrame = FRAME_ROLES.has(role) && node;
      const show = kind !== "text" || isFrame || (!n.ignored && role !== "RootWebArea" && !(SKIP.has(role) && !name));
      if (show) {
        out.push({ depth, role: isFrame ? "iframe" : kind === "clickable" && (SKIP.has(role) || n.ignored) ? "clickable" : role, name: label, kind, node, frame, states,
          value: n.value?.value != null ? flat(n.value.value).slice(0, 200) : "", hint: flat(n.description?.value).slice(0, 200) });
        next = depth + 1;
      }
      if (isFrame) {
        const { node: owner } = await cdp(ctx, "DOM.describeNode", { backendNodeId: node }, frame.session);
        const child = frames.get(owner.frameId);
        if (child && (await frameAllowed(frames, child))) await readFrame(child, next);
        else if (child) out.at(-1).name += `${out.at(-1).name ? " " : ""}on ${siteOf(child.url) || "another site"}, which the user has not allowed. Call read_page with this ref to ask them`;
        return;
      }
      for (const id of n.childIds || []) {
        const child = byId.get(id);
        if (child) await walk(child, next, (kind === "control" && flat(n.value?.value)) || name || (kind === "clickable" ? label : parentName), inControl || kind !== "text");
      }
    };
    const root = from ? nodes.find((n) => n.backendDOMNodeId === from) : nodes.find((n) => !n.parentId) || nodes[0];
    if (from && !root) throw new Error("There is nothing to read below that element. Call read_page without a ref.");
    if (root) await walk(root, depth, "", false);
  };
  await readFrame(under?.frame || frames.main, 0, under?.node);
  return out;
}

function lineOf(ctx, item) {
  const states = item.states.length ? ` (${item.states.join(", ")})` : "";
  const value = item.value ? ` value="${item.value}"` : "";
  if (item.kind === "text" && item.role === "StaticText") return item.name + states;
  const label = `${item.role}${item.name ? ` "${item.name}"` : ""}${value}${states}`;
  return item.kind === "text" && item.role !== "iframe" ? label : `[${refFor(ctx, item.frame, item.node)}] ${label}`;
}

async function snapshot(ctx, { filter, ref, max = READ_CHARS } = {}) {
  const before = await movedAway(ctx);
  if (before) return before;
  let under;
  if (ref != null) {
    under = await elementFor(ctx, ref);
    const { node: owner } = await cdp(ctx, "DOM.describeNode", { backendNodeId: under.node }, under.frame.session);
    const child = under.frames.get(owner.frameId);
    if (child && /^i?frame$/i.test(owner.nodeName)) {
      if (!(await frameAllowed(under.frames, child))) await requireSite(ctx, child.url);
      under = { frames: under.frames, frame: child };
    }
  }
  const items = await collect(ctx, { under });
  const moved = await movedAway(ctx);
  if (moved) return moved;
  const out = [];
  let chars = 0;
  for (const item of items) {
    if (filter === "interactive" && item.kind === "text" && item.role !== "iframe") continue;
    const text = "  ".repeat(filter === "interactive" ? 0 : Math.min(item.depth, 12)) + lineOf(ctx, item);
    chars += text.length + 1;
    if (chars > max) {
      out.push(`(cut at ${max} characters. Use find, or read_page with filter "interactive", a ref to read below, or a larger max_chars)`);
      break;
    }
    out.push(text);
  }
  const tab = await chrome.tabs.get(ctx.tab);
  return { text: `Tab ${ctx.tab}: ${tab.title}\n${tab.url}\n\n${out.join("\n")}` };
}

const KIND_WORDS = { button: /button/i, link: /link/i, field: /textbox|searchbox|combobox|spinbutton/i, input: /textbox|searchbox|combobox|spinbutton/i, box: /textbox|searchbox|combobox|checkbox|listbox/i, dropdown: /combobox|listbox/i, heading: /heading/i, image: /image|img/i };

async function findOnPage(ctx, query) {
  const words = flat(query).toLowerCase().split(" ").filter(Boolean);
  if (!words.length) throw new Error("Say what to find: some text, a label or a role.");
  const phrase = words.join(" ");
  const before = await movedAway(ctx);
  if (before) return before;
  const found = [];
  for (const item of await collect(ctx)) {
    if (!item.node) continue;
    const text = `${item.role} ${item.name} ${item.value} ${item.hint}`.toLowerCase();
    if (!text.includes(phrase) && !words.every((word) => text.includes(word) || KIND_WORDS[word]?.test(item.role))) continue;
    found.push({ item, score: (item.kind === "text" ? 0 : 4) + (item.name.toLowerCase() === phrase ? 2 : 0) + (text.includes(phrase) ? 1 : 0) });
  }
  const moved = await movedAway(ctx);
  if (moved) return moved;
  found.sort((a, b) => b.score - a.score);
  if (!found.length) return { text: `Nothing on the page matches "${phrase}". Try other words, scroll to load more, or call read_page.` };
  const shown = found.slice(0, 20).map(({ item }) => `[${refFor(ctx, item.frame, item.node)}] ${item.role === "StaticText" ? "text" : item.role} "${item.name}"${item.value ? ` value="${item.value}"` : ""}${item.states.length ? ` (${item.states.join(", ")})` : ""}`);
  return { text: `${shown.join("\n")}${found.length > 20 ? `\n(20 of ${found.length} matches)` : ""}` };
}

function articleText() {
  const pick = (selector) => {
    const all = [...document.querySelectorAll(selector)].filter((el) => el.innerText.trim().length > 200);
    return all.length === 1 ? all[0] : null;
  };
  const from = pick("article") || pick("main, [role=main]") || document.body;
  return from ? from.innerText.replace(/\n{3,}/g, "\n\n").trim() : "";
}

function fitImage(width, height) {
  const scale = Math.min(1, 1568 / Math.max(width, height), Math.sqrt(1_150_000 / (width * height)));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

async function drawImage(bitmap, [x, y, width, height], size) {
  const canvas = new OffscreenCanvas(size.width, size.height);
  const pen = canvas.getContext("2d");
  pen.imageSmoothingQuality = "high";
  pen.drawImage(bitmap, x, y, width, height, 0, 0, size.width, size.height);
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.8 })).arrayBuffer());
  let raw = "";
  for (let i = 0; i < bytes.length; i += 32768) raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(raw);
}

async function capture(ctx, params = {}) {
  await hideSign(ctx.tab);
  const { data } = await cdp(ctx, "Page.captureScreenshot", { format: "png", ...params });
  return during(ctx, createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob()));
}

async function viewSize(ctx) {
  const frames = await pageFrames(ctx);
  const [width, height] = await inPage(ctx, { frame: frames.main }, () => [innerWidth, innerHeight]);
  return { width, height };
}

async function takeScreenshot(ctx) {
  const { region, full_page } = ctx.args;
  const before = await movedAway(ctx);
  if (before) return before;
  let out;
  if (full_page) {
    const { cssContentSize } = await cdp(ctx, "Page.getLayoutMetrics");
    const width = Math.max(1, Math.ceil(cssContentSize.width));
    const height = Math.max(1, Math.ceil(cssContentSize.height));
    const step = Math.ceil(width * 1.2);
    const shown = Math.min(height, step * 5);
    const bitmap = await capture(ctx, { captureBeyondViewport: true, clip: { x: 0, y: 0, width, height: shown, scale: 1 } });
    const k = bitmap.width / width;
    const parts = [];
    for (let top = 0; top < shown; top += step) {
      const tall = Math.min(step, shown - top);
      parts.push({ image: await drawImage(bitmap, [0, top * k, bitmap.width, tall * k], fitImage(width, tall)) });
    }
    out = { text: `The whole page in ${parts.length} ${parts.length === 1 ? "picture" : "pictures"}, top to bottom.${shown < height ? ` It shows the first ${shown} of ${height} pixels. Scroll down for the rest.` : ""} To click by coordinate, take a normal screenshot first.`, parts };
  } else {
    const bitmap = await capture(ctx);
    const shot = chatOf(ctx).shot;
    if (region) {
      if (shot?.tab !== ctx.tab) throw new Error("Take a normal screenshot first. region uses its coordinates.");
      const [x0, y0, x1, y1] = region.map(Number);
      if (!(x1 > x0 && y1 > y0)) throw new Error("region is [left, top, right, bottom] in the coordinates of the last screenshot.");
      const k = bitmap.width / shot.width;
      const box = [x0 * k, y0 * k, (x1 - x0) * k, (y1 - y0) * k];
      const grow = Math.min(4, 1568 / Math.max(box[2], box[3]));
      const size = fitImage(Math.round(box[2] * Math.max(1, grow)), Math.round(box[3] * Math.max(1, grow)));
      out = { text: `Zoomed into ${region.join(", ")} of tab ${ctx.tab}. Coordinates for click still follow the last normal screenshot.`, image: await drawImage(bitmap, box, size) };
    } else {
      const view = await viewSize(ctx);
      const size = fitImage(view.width, view.height);
      chatOf(ctx).shot = { tab: ctx.tab, ...size, scale: view.width / size.width, view: [view.width, view.height] };
      out = { text: `Screenshot of tab ${ctx.tab}, ${size.width} x ${size.height}. Coordinates for click, hover, drag and scroll are pixels in this picture.`, image: await drawImage(bitmap, [0, 0, bitmap.width, bitmap.height], size) };
    }
  }
  return (await movedAway(ctx)) || out;
}

async function pointFor(ctx, coordinate) {
  const shot = chatOf(ctx).shot;
  if (shot?.tab !== ctx.tab) throw new Error("Take a screenshot of this tab first. Coordinates are pixels in that picture.");
  const [x, y] = (Array.isArray(coordinate) ? coordinate : []).map(Number);
  if (!(x >= 0 && y >= 0 && x <= shot.width && y <= shot.height)) throw new Error(`coordinate is [x, y] inside the last screenshot, which is ${shot.width} x ${shot.height}.`);
  const view = await viewSize(ctx);
  if (Math.abs(view.width - shot.view[0]) > 2 || Math.abs(view.height - shot.view[1]) > 2) throw new Error("The size of the page changed since the last screenshot. Take a new one, then use its coordinates.");
  return { x: x * shot.scale, y: y * shot.scale };
}

const showSign = (tabId) => chrome.tabs.sendMessage(tabId, { type: "tabs-acting", show: true }, { frameId: 0 }).catch(() => {});
const hideSign = (tabId) => Promise.race([
  chrome.tabs.sendMessage(tabId, { type: "tabs-acting", show: false }, { frameId: 0 }).catch(() => {}),
  new Promise((r) => setTimeout(r, 300)),
]);
