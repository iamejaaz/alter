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
const SHORT_PAGE = 4_000;
const OPEN_ROLES = new Set(["dialog", "alertdialog", "alert", "status", "menu", "listbox"]);
const FILLER = new Set(["the", "a", "an", "to", "for", "in", "of", "on", "at", "with", "and", "that", "which"]);

const refs = new Map();
const refKey = (ctx) => `${ctx.tab}:${ctx.chat}`;

function dropRefs(tabId) {
  for (const book of [refs, lastRead]) for (const key of book.keys()) if (key.startsWith(`${tabId}:`)) book.delete(key);
}

const keptRefs = () => [...refs].map(([key, book]) => [key, book.next, [...book.nodes].slice(-REFS_KEPT)]);

function loadRefs(kept) {
  for (const [key, next, nodes] of kept) refs.set(key, { next, nodes: new Map(nodes), known: new Map(nodes.map(([n, e]) => [nodeKey(e), n])) });
}

const nodeKey = (e) => `${e.frame}:${e.loader}:${e.node}`;

function refFor(ctx, frame, node, label, shown) {
  const key = refKey(ctx);
  if (!refs.has(key)) refs.set(key, { next: 1, nodes: new Map(), known: new Map() });
  const book = refs.get(key);
  const entry = { node, frame: frame.id, loader: frame.loaderId };
  const known = book.known.get(nodeKey(entry));
  if (known) {
    if (label !== undefined) book.nodes.get(known).label = label;
    book.nodes.get(known).shown = shown;
    return known;
  }
  const ref = book.next++;
  book.nodes.set(ref, { ...entry, label, shown });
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

async function frameAllowed(ctx, frames, frame) {
  for (let f = frame; f; f = frames.get(f.parentId)) {
    if (!/^(about|data|blob):/.test(f.url)) return allowedFor(ctx, ctx.tab, f.url);
  }
  return true;
}

async function elementFor(ctx, ref) {
  const entry = refs.get(refKey(ctx))?.nodes.get(Number(ref));
  if (!entry) throw new Error(`No element [${ref}] in this tab. Call read_page or find, then use a ref from its answer.`);
  const frames = await pageFrames(ctx);
  const frame = frames.get(entry.frame);
  if (!frame || frame.loaderId !== entry.loader) throw new Error(`The page changed and [${ref}] is gone. Call read_page again.`);
  if (!(await frameAllowed(ctx, frames, frame))) await requireSite(ctx, frame.url);
  return { ref: Number(ref), node: entry.node, label: entry.label, frame, frames };
}

const uncounted = (label) => label.replace(/[([]\d+\+?[)\]]/g, "").replace(/\s+/g, "");

async function requireSame(ctx, el) {
  if (!el.label) return;
  const { session, id } = el.frame;
  let { nodes } = await cdp(ctx, "Accessibility.getPartialAXTree", { backendNodeId: el.node, fetchRelatives: false }, session);
  let now = flat(nodes[0]?.name?.value).slice(0, 200);
  if (!now) {
    ({ nodes } = await cdp(ctx, "Accessibility.getFullAXTree", { frameId: id }, session));
    const own = nodes.find((n) => n.backendDOMNodeId === el.node);
    now = own ? textUnder(new Map(nodes.map((n) => [n.nodeId, n])), own) : "";
  }
  if (uncounted(now) !== uncounted(el.label)) throw new Error(`[${el.ref}] was ${quoted(el.label)} and is now ${quoted(now)}, so nothing was done. Read the page again, then use the ref you want.`);
}

function coverOver(top) {
  const at = top instanceof Element ? top : top.parentElement;
  const up = (el) => el.parentElement || el.getRootNode().host;
  const inside = (el, box) => {
    for (; el; el = up(el)) if (el === box) return true;
    return false;
  };
  if (!at || inside(at, this) || inside(this, at)) return null;
  if (at.closest("label")?.control === this) return null;
  return `${at.tagName.toLowerCase()}${at.id ? `#${at.id}` : ""} ${(at.innerText || "").replace(/\s+/g, " ").trim().slice(0, 60)}`.trim();
}

async function coverAt(ctx, el, point) {
  const hit = await nodeAt(ctx, point);
  if (!hit.node) return null;
  if (hit.frame.id === el.frame.id) return inPage(ctx, { ...el, other: hit.node }, coverOver);
  for (let f = hit.frame; f; f = hit.frames.get(f.parentId)) if (f.parentId === el.frame.id) return null;
  return `something on ${siteOf(hit.frame.url) || "the page around it"}`;
}

async function reach(ctx, el) {
  let point = await centerOf(ctx, el);
  if (await coverAt(ctx, el, point)) {
    await inPage(ctx, el, function () { this.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); });
    await sleep(ctx, 100);
    point = await centerOf(ctx, el);
    const cover = await coverAt(ctx, el, point);
    if (cover) throw new Error(`[${el.ref}] is covered by ${cover}, so nothing was done. Close or move what covers it, or take a screenshot and use coordinate to click there on purpose.`);
  }
  await requireSame(ctx, el);
  return point;
}

async function closedFrames(ctx) {
  const frames = await pageFrames(ctx);
  const closed = [];
  for (const frame of frames.values()) {
    const parent = frames.get(frame.parentId);
    if (!parent || (await frameAllowed(ctx, frames, frame)) || !(await frameAllowed(ctx, frames, parent))) continue;
    const owner = await cdp(ctx, "DOM.getFrameOwner", { frameId: frame.id }, parent.session).catch(() => (checkOpen(ctx), null));
    if (owner) closed.push({ url: frame.url, owner: { frame: parent, node: owner.backendNodeId } });
  }
  return closed;
}

async function nodeAt(ctx, { x, y }) {
  const frames = await pageFrames(ctx);
  for (let root = frames.main; ; ) {
    const [left, top] = await inPage(ctx, { frame: root }, () => [scrollX, scrollY]);
    const hit = await cdp(ctx, "DOM.getNodeForLocation", { x: Math.round(x + left), y: Math.round(y + top) }, root.session).catch(() => (checkOpen(ctx), null));
    if (!hit) return { frames, frame: root };
    const { node } = await cdp(ctx, "DOM.describeNode", { backendNodeId: hit.backendNodeId }, root.session);
    const inner = frames.get(node.frameId);
    if (!inner?.session || inner.session === root.session) return { frames, frame: frames.get(hit.frameId) || root, node: hit.backendNodeId };
    const { model } = await cdp(ctx, "DOM.getBoxModel", { backendNodeId: hit.backendNodeId }, root.session);
    [root, x, y] = [inner, x - model.content[0], y - model.content[1]];
  }
}

async function inPage(ctx, { frame, node, other }, work, ...args) {
  const site = siteOf(frame.url);
  const fn = `function(...args) { if (${JSON.stringify(site)} && location.origin !== ${JSON.stringify(site)}) throw new Error("The page changed while Alter worked on it. Read the page, then try again."); return (${work}).apply(this, args); }`;
  const { executionContextId } = await cdp(ctx, "Page.createIsolatedWorld", { frameId: frame.id, worldName: "alter" }, frame.session);
  const call = { functionDeclaration: fn, arguments: args.map((value) => ({ value })), returnByValue: true, awaitPromise: true };
  const objectOf = async (backendNodeId) => (await cdp(ctx, "DOM.resolveNode", { backendNodeId, executionContextId }, frame.session)).object.objectId;
  if (other) call.arguments.unshift({ objectId: await objectOf(other) });
  if (node) call.objectId = await objectOf(node);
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
  return { x: Math.round((quad[0] + quad[4]) / 2 + from.x), y: Math.round((quad[1] + quad[5]) / 2 + from.y) };
}

async function clickableNodes(ctx, session) {
  const shot = await cdp(ctx, "DOMSnapshot.captureSnapshot", { computedStyles: [] }, session).catch(() => (checkOpen(ctx), null));
  const found = new Set();
  const attributes = new Map();
  for (const { nodes } of shot?.documents || []) {
    for (const i of nodes.isClickable?.index || []) found.add(nodes.backendNodeId[i]);
    nodes.backendNodeId.forEach((node, i) => nodes.attributes[i]?.length && attributes.set(node, nodes.attributes[i]));
  }
  const attribute = (node, names) => {
    const list = attributes.get(node) || [];
    for (const name of names) for (let i = 0; i < list.length; i += 2) if (shot.strings[list[i]] === name && flat(shot.strings[list[i + 1]])) return flat(shot.strings[list[i + 1]]).slice(0, 80);
    return "";
  };
  const emptyValue = (node) => (attributes.get(node) || []).some((name, i, list) => i % 2 === 0 && shot.strings[name] === "value" && !flat(shot.strings[list[i + 1]]));
  return { has: (node) => found.has(node), attribute, emptyValue };
}

const GROUPS = new Set(["row", "listitem", "article", "treeitem"]);
const FIELDS = /^(textbox|searchbox|combobox|spinbutton|slider|listbox|Date|DateTime|InputTime|ColorWell|PopUpButton|MenuListPopup)$/;
const SECRET = /\b(cc-|one-time-code|(current|new)-password)/i;
const quoted = (text) => `"${text.replace(/["\\]/g, "\\$&")}"`;

function linkOf(address, page) {
  const site = siteOf(address);
  if (!site) return "";
  const text = redact(address);
  return (site === siteOf(page) ? text.slice(site.length) : text).slice(0, 200);
}

const flat = (text) => String(text ?? "").replace(/\s+/g, " ").trim();

function textUnder(byId, n, room = 160) {
  if (n.role?.value === "StaticText") return flat(n.name?.value);
  let text = "";
  for (const id of n.childIds || []) {
    const child = byId.get(id);
    if (child) text += " " + textUnder(byId, child, room);
    if (text.length > room) break;
  }
  return flat(text);
}

async function collect(ctx, { under } = {}) {
  const frames = under?.frames || (await pageFrames(ctx));
  const clickable = new Map();
  const out = [];
  const readFrame = async (frame, depth, from) => {
    if (!clickable.has(frame.session)) clickable.set(frame.session, await clickableNodes(ctx, frame.session));
    const clicks = clickable.get(frame.session);
    const { nodes } = await cdp(ctx, "Accessibility.getFullAXTree", { frameId: frame.id }, frame.session);
    const byId = new Map(nodes.map((n) => [n.nodeId, n]));
    const optionsOf = (n) => (n.childIds || []).map((id) => byId.get(id)).filter(Boolean).flatMap((child) => (child.role?.value === "option" ? [child] : optionsOf(child)));
    const picked = (p) => p.name === "selected" && p.value?.value;
    for (const n of nodes) {
      if (!FIELDS.test(n.role?.value) || !SECRET.test(clicks.attribute(n.backendDOMNodeId, ["autocomplete"]))) continue;
      const options = optionsOf(n);
      const chosen = options.find((o) => o.properties?.some(picked));
      if (chosen ? clicks.emptyValue(chosen.backendDOMNodeId) : !flat(n.value?.value)) continue;
      n.value = { value: "hidden" };
      n.childIds = (n.childIds || []).filter((id) => options.includes(byId.get(id)) || (byId.has(id) && optionsOf(byId.get(id)).length));
      for (const option of options) option.properties = option.properties?.filter((p) => !picked(p) && p.name !== "focused");
    }
    const textOf = (n, room) => textUnder(byId, n, room);
    const holdsControl = (n) => (n.childIds || []).some((id) => {
      const child = byId.get(id);
      return child && (INTERACTIVE.has(child.role?.value) || FRAME_ROLES.has(child.role?.value) || holdsControl(child));
    });
    const walk = async (n, depth, parentName, { inControl = false, inEditor = false, group = null } = {}) => {
      const role = n.role?.value || "";
      const name = flat(n.name?.value).slice(0, 200);
      if (role === "InlineTextBox" || (role === "StaticText" && (!name || name === parentName))) return;
      const states = (n.properties || []).filter((p) => ["checked", "selected", "expanded", "disabled", "focused", "required", "invalid"].includes(p.name) && p.value?.value && p.value.value !== "false").map((p) => p.name);
      let kind = "text";
      let label = name;
      let next = depth;
      let named = true;
      const node = n.backendDOMNodeId;
      const editable = n.properties?.some((p) => p.name === "editable" && p.value?.value === "richtext");
      const editor = editable && !inEditor && !!node && role !== "RootWebArea" && role !== "StaticText";
      if (GROUPS.has(role)) group = { role, text: textOf(n, 100).slice(0, 100) };
      if (editor) {
        kind = "control";
        label = name || clicks.attribute(node, ["aria-placeholder", "data-placeholder", "placeholder"]) || (textOf(n) ? "" : "empty editor");
      } else if (!n.ignored && INTERACTIVE.has(role)) kind = "control";
      else if (node && !inControl && !FRAME_ROLES.has(role) && role !== "RootWebArea" && role !== "StaticText" && role !== "LabelText" && (clicks.has(node) || n.properties?.some((p) => p.name === "focusable" && p.value?.value))) {
        const text = textOf(n);
        if (text && text.length <= 120) {
          kind = "clickable";
          label = name || text;
        } else if (!text && !holdsControl(n) && !n.ignoredReasons?.some((r) => /^ariaHidden/.test(r.name))) {
          kind = "clickable";
          label = name || clicks.attribute(node, ["title", "aria-label", "alt", "data-original-title", "id", "class"]) || "unnamed";
          named = !!name;
        }
      }
      const isFrame = FRAME_ROLES.has(role) && node;
      const show = kind !== "text" || isFrame || (!n.ignored && role !== "RootWebArea" && !(SKIP.has(role) && !name));
      if (show) {
        out.push({ depth, role: isFrame ? "iframe" : editor ? "textbox" : kind === "clickable" && (SKIP.has(role) || n.ignored) ? "clickable" : role, name: label, kind, node, frame, states, group, same: named && !editor && !isFrame && !FIELDS.test(role) ? label : null,
          url: role === "link" ? linkOf(n.properties?.find((p) => p.name === "url")?.value?.value, frame.url) : "",
          value: n.value?.value != null && !(editor && flat(n.value.value).length > 200) ? flat(n.value.value).slice(0, 200) : "", hint: flat(n.description?.value).slice(0, 200) });
        next = depth + 1;
      }
      if (isFrame) {
        const { node: owner } = await cdp(ctx, "DOM.describeNode", { backendNodeId: node }, frame.session);
        const child = frames.get(owner.frameId);
        if (child && (await frameAllowed(ctx, frames, child))) await readFrame(child, next);
        else if (child) out.at(-1).name += `${out.at(-1).name ? " " : ""}on ${siteOf(child.url) || "another site"}, which the user has not allowed. Call read_page with this ref to ask them`;
        return;
      }
      for (const id of n.childIds || []) {
        const child = byId.get(id);
        if (child) await walk(child, next, (kind === "control" && flat(n.value?.value)) || name || (kind === "clickable" ? label : parentName), { inControl: inControl || kind !== "text", inEditor: inEditor || editor, group });
      }
    };
    const root = from ? nodes.find((n) => n.backendDOMNodeId === from) : nodes.find((n) => !n.parentId) || nodes[0];
    if (from && !root) throw new Error("There is nothing to read below that element. Call read_page without a ref.");
    if (root) await walk(root, depth, "");
  };
  await readFrame(under?.frame || frames.main, 0, under?.node);
  return out;
}

const wordFor = (role) => (role === "StaticText" ? "text" : role);

function labelOf(item) {
  const states = item.states.length ? ` (${item.states.join(", ")})` : "";
  return `${wordFor(item.role)}${item.name ? ` ${quoted(item.name)}` : ""}${item.value ? ` value=${quoted(item.value)}` : ""}${item.url ? ` to ${item.url}` : ""}${states}`;
}

const refOfItem = (ctx, item) => refFor(ctx, item.frame, item.node, item.same, `${wordFor(item.role)}${item.name ? ` ${quoted(item.name.slice(0, 80))}` : ""}`);

function lineOf(ctx, item) {
  return item.kind === "text" && item.role !== "iframe" ? labelOf(item) : `[${refOfItem(ctx, item)}] ${labelOf(item)}`;
}

const lastRead = new Map();
const readKey = (item) => `${item.frame.id}:${item.node}:${labelOf({ ...item, states: item.states.filter((s) => s !== "focused") })}`;

function changesSince(ctx, items, loader) {
  const before = lastRead.get(refKey(ctx));
  const now = new Set(items.map(readKey));
  lastRead.set(refKey(ctx), { loader, now });
  if (before?.loader !== loader) return null;
  return { items: items.filter((item) => !before.now.has(readKey(item))), gone: [...before.now].filter((key) => !now.has(key)).length };
}

function openFirst(items) {
  const front = new Set();
  items.forEach((item, i) => {
    if (item.states.includes("focused") && item.kind !== "text") front.add(item);
    if (!OPEN_ROLES.has(item.role)) return;
    front.add(item);
    for (let k = i + 1; k < items.length && items[k].depth > item.depth; k++) front.add(items[k]);
  });
  return [...front, ...items.filter((item) => !front.has(item))];
}

async function snapshot(ctx, { filter, ref, max = READ_CHARS, acted = false } = {}) {
  const before = await movedAway(ctx);
  if (before) return before;
  let under;
  if (ref != null) {
    under = await elementFor(ctx, ref);
    const { node: owner } = await cdp(ctx, "DOM.describeNode", { backendNodeId: under.node }, under.frame.session);
    const child = under.frames.get(owner.frameId);
    if (child && /^i?frame$/i.test(owner.nodeName)) {
      if (!(await frameAllowed(ctx, under.frames, child))) await requireSite(ctx, child.url);
      under = { frames: under.frames, frame: child };
    }
  }
  let items = await collect(ctx, { under });
  const moved = await movedAway(ctx);
  if (moved) return moved;
  const tab = await chrome.tabs.get(ctx.tab);
  const head = `Tab ${ctx.tab}: ${flat(tab.title)}\n${redact(tab.url)}\n\n`;
  const changes = under ? null : changesSince(ctx, items, (await pageFrames(ctx)).main.loaderId);
  const plain = items.map((item) => labelOf(item).length + 6 + Math.min(item.depth, 12) * 2).reduce((a, b) => a + b, 0);
  let note = "";
  if (acted && changes) {
    if (!changes.items.length && !changes.gone) note = "Nothing on the page changed. Use screenshot if you expected a change.";
    if (plain > SHORT_PAGE) {
      if (note) return { text: head + note };
      items = changes.items;
      note = `Only what is new or changed since you last read the page${changes.gone ? `, ${changes.gone} ${changes.gone === 1 ? "line is" : "lines are"} gone` : ""}. Use read_page for the rest.`;
    }
  }
  if (acted && plain > max) items = openFirst(items);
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
  return { text: head + [note, out.join("\n")].filter(Boolean).join("\n\n") };
}

const KIND_WORDS = { button: /button/i, link: /link/i, field: /textbox|searchbox|combobox|spinbutton/i, input: /textbox|searchbox|combobox|spinbutton/i, box: /textbox|searchbox|combobox|checkbox|listbox/i, dropdown: /combobox|listbox/i, heading: /heading/i, image: /image|img/i };

async function findOnPage(ctx, query) {
  const phrase = flat(query).toLowerCase();
  const all = phrase.split(" ").filter(Boolean);
  if (!all.length) throw new Error("Say what to find: some text, a label or a role.");
  const words = all.some((word) => !FILLER.has(word)) ? all.filter((word) => !FILLER.has(word)) : all;
  const nouns = words.filter((word) => !KIND_WORDS[word]);
  const before = await movedAway(ctx);
  if (before) return before;
  const found = [];
  for (const item of await collect(ctx)) {
    if (!item.node) continue;
    const own = `${item.role} ${item.name} ${item.value} ${item.hint} ${item.url}`.toLowerCase();
    const near = item.group?.text.toLowerCase() || "";
    const inOwn = (word) => own.includes(word) || KIND_WORDS[word]?.test(item.role);
    const whole = own.includes(phrase);
    const mine = words.filter(inOwn).length;
    const hits = words.filter((word) => inOwn(word) || near.includes(word)).length;
    if (!whole && (!mine || (nouns.length && !nouns.some((word) => own.includes(word) || near.includes(word))))) continue;
    found.push({ item, hits: whole ? words.length : hits, score: mine + (item.kind === "text" ? 0 : 4) + (item.name.toLowerCase() === phrase ? 2 : 0) + (whole ? 1 : 0) });
  }
  const moved = await movedAway(ctx);
  if (moved) return moved;
  const best = Math.max(0, ...found.map((f) => f.hits));
  const close = found.filter((f) => f.hits === best).sort((a, b) => b.score - a.score);
  if (!close.length) return { text: `Nothing on the page matches "${phrase}". Try other words, scroll to load more, or call read_page.` };
  const placeOf = ({ group, role, name }) => (group?.text && group.role !== role && group.text !== name ? ` in ${group.role} ${quoted(group.text)}` : "");
  const shown = close.slice(0, 20).map(({ item }) => `[${refOfItem(ctx, item)}] ${labelOf(item)}${placeOf(item)}`);
  const notes = [best < words.length && "No element matches every word. These match some of them:", close.length > 20 && `(20 of ${close.length} matches)`];
  return { text: [notes[0], ...shown, notes[1]].filter(Boolean).join("\n") };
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

function hideFrame() {
  const was = ["visibility", "transition"].map((name) => [name, this.style.getPropertyValue(name), this.style.getPropertyPriority(name)]);
  this.style.setProperty("transition", "none", "important");
  this.style.setProperty("visibility", "hidden", "important");
  const { width, height } = this.getBoundingClientRect();
  return { was, seen: width * height > 100 };
}

async function moving(ctx, skip) {
  const frames = await pageFrames(ctx);
  let found = false;
  for (const frame of frames.values()) {
    if (await frameAllowed(ctx, frames, frame)) found = (await inPage(ctx, { frame }, (skip) => {
      if (skip) document.activeViewTransition?.skipTransition();
      return document.getAnimations().some((a) => a.effect?.pseudoElement?.startsWith("::view-transition")) || !!document.querySelector(":active-view-transition");
    }, skip)) || found;
  }
  return found;
}

async function capture(ctx, params = {}) {
  await hideSign(ctx.tab);
  const closed = await closedFrames(ctx);
  const hidden = [];
  try {
    for (const { url, owner } of closed) hidden.push({ url, owner, ...(await inPage(ctx, owner, hideFrame)) });
    if (hidden.length) await moving(ctx, true);
    if (hidden.length) await inPage(ctx, { frame: (await pageFrames(ctx)).main }, () => new Promise((done) => (requestAnimationFrame(() => requestAnimationFrame(done)), setTimeout(done, 100))));
    const still = !hidden.length || !(await moving(ctx));
    const { data } = await cdp(ctx, "Page.captureScreenshot", { format: "png", ...params });
    if (!still || (hidden.length && (await moving(ctx)))) throw new Error("The page is in the middle of an animation, so no picture was taken. Try again.");
    for (const { owner } of await closedFrames(ctx)) {
      if (!(await inPage(ctx, owner, function () { return getComputedStyle(this).visibility === "hidden"; }))) throw new Error("The page changed while Alter took the picture. Try again.");
    }
    const sites = [...new Set(hidden.filter((h) => h.seen).map((h) => siteOf(h.url) || "another site"))];
    if (sites.length) ctx.notes.push(`Left out of the picture: ${sites.join(", ")}, which the user has not allowed. Call read_page with the ref of the frame to ask them.`);
    return await during(ctx, createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob()));
  } finally {
    if (!ctx.ended) for (const { owner, was } of hidden) {
      await inPage(ctx, owner, function (was) { for (const [name, value, priority] of was) this.style.setProperty(name, value, priority); }, was).catch(() => {});
    }
  }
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
      chatOf(ctx).shot = { tab: ctx.tab, loader: (await pageFrames(ctx)).main.loaderId, ...size, scale: view.width / size.width, view: [view.width, view.height] };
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
  if ((await pageFrames(ctx)).main.loaderId !== shot.loader) throw new Error("The page changed since the last screenshot. Take a new one, then use its coordinates.");
  const view = await viewSize(ctx);
  if (Math.abs(view.width - shot.view[0]) > 2 || Math.abs(view.height - shot.view[1]) > 2) throw new Error("The size of the page changed since the last screenshot. Take a new one, then use its coordinates.");
  return { x: Math.round(x * shot.scale), y: Math.round(y * shot.scale) };
}

const askSign = (tabId, show) => chrome.tabs.sendMessage(tabId, { type: "tabs-acting", show }, { frameId: 0 });
const soon = (work) => Promise.race([work.catch(() => {}), new Promise((r) => setTimeout(r, 300))]);
const addSign = (tabId) => chrome.scripting.executeScript({ target: { tabId }, files: ["acting.js"], injectImmediately: true });
const signed = new Set();
const showSign = (tabId) => {
  signed.add(tabId);
  return soon(askSign(tabId, true).catch(() => addSign(tabId).then(() => signed.has(tabId) && askSign(tabId, true))));
};
const hideSign = (tabId) => {
  signed.delete(tabId);
  return soon(askSign(tabId, false));
};
