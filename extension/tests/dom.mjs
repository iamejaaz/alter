const VOID = new Set(["br", "img", "input"]);
const decode = (s) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, x) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[x]);

class Text {
  constructor(data) {
    this.data = data;
  }
  get textContent() {
    return this.data;
  }
  set textContent(value) {
    this.data = String(value);
  }
}

class Element {
  constructor(tag) {
    Object.assign(this, { tag, childNodes: [], parent: null, attrs: {}, style: {}, dataset: {}, listeners: {}, id: "", className: "", value: "", hidden: false, disabled: false, scrollHeight: 0, scrollTop: 0, clientHeight: 0 });
  }
  get classList() {
    const all = () => this.className.split(/\s+/).filter(Boolean);
    return {
      contains: (name) => all().includes(name),
      toggle: (name, on = !all().includes(name)) => {
        this.className = [...all().filter((x) => x !== name), ...(on ? [name] : [])].join(" ");
        return on;
      },
      remove: (name) => (this.className = all().filter((x) => x !== name).join(" ")),
    };
  }
  get children() {
    return this.childNodes.filter((x) => x instanceof Element);
  }
  get firstChild() {
    return this.childNodes[0] || null;
  }
  get isConnected() {
    return this.tag === "body" || !!this.parent?.isConnected;
  }
  get textContent() {
    return this.childNodes.map((x) => x.textContent).join("");
  }
  set textContent(value) {
    this.childNodes.forEach((x) => (x.parent = null));
    this.childNodes = String(value) ? [new Text(String(value))] : [];
  }
  set innerHTML(html) {
    this.textContent = "";
    let at = this;
    for (const [all, close, tag, attrs] of html.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|[^<]+|</gi)) {
      if (!tag) at.append(decode(all));
      else if (close) {
        while (at !== this && at.tag !== tag) at = at.parent;
        if (at !== this) at = at.parent;
      } else {
        const el = new Element(tag);
        for (const [, name, a, b] of attrs.matchAll(/([\w-]+)(?:="([^"]*)"|='([^']*)')?/g)) el.setAttribute(name, decode(a ?? b ?? ""));
        at.append(el);
        if (!VOID.has(tag) && !attrs.endsWith("/")) at = el;
      }
    }
  }
  setAttribute(name, value) {
    this.attrs[name] = value;
    if (name === "class") this.className = value;
    else if (name === "id") this.id = value;
    else if (name === "hidden" || name === "disabled") this[name] = true;
    else if (name.startsWith("data-")) this.dataset[name.slice(5)] = value;
  }
  getAttribute(name) {
    return this.attrs[name] ?? null;
  }
  append(...items) {
    for (const item of items) {
      const node = typeof item === "string" ? new Text(item) : item;
      node.parent?.childNodes.splice(node.parent.childNodes.indexOf(node), 1);
      node.parent = this;
      this.childNodes.push(node);
    }
  }
  appendChild(node) {
    this.append(node);
    return node;
  }
  insertBefore(node, before) {
    this.append(node);
    this.childNodes.splice(this.childNodes.indexOf(before), 0, this.childNodes.pop());
  }
  replaceWith(node) {
    const { parent } = this;
    parent.insertBefore(node, this);
    this.remove();
  }
  remove() {
    this.parent?.childNodes.splice(this.parent.childNodes.indexOf(this), 1);
    this.parent = null;
  }
  matches(selector) {
    return selector.match(/^[a-z]+|[#.][\w-]+|\[[^\]]+\]/g).every((part) => {
      if (part[0] === "#") return this.id === part.slice(1);
      if (part[0] === ".") return this.classList.contains(part.slice(1));
      if (part[0] !== "[") return this.tag === part;
      const [, name, value] = part.match(/^\[data-([\w-]+)="([^"]*)"\]$/);
      return this.dataset[name] === value;
    });
  }
  closest(selector) {
    return this.matches(selector) ? this : this.parent?.closest?.(selector) || null;
  }
  querySelectorAll(selector) {
    return selector.split(/\s+/).reduce((from, part) => [...new Set(from.flatMap((el) => el.all()))].filter((el) => el.matches(part)), [this]);
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
  all() {
    return this.children.flatMap((x) => [x, ...x.all()]);
  }
  addEventListener(type, handle) {
    (this.listeners[type] ||= []).push(handle);
  }
  fire(type, more = {}) {
    if (type === "click" && this.disabled) return;
    for (const handle of this.listeners[type] || []) handle({ isTrusted: true, target: this, currentTarget: this, preventDefault() {}, stopPropagation() {}, ...more });
  }
  focus() {}
  scrollIntoView() {}
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
}

export function page(url) {
  const body = new Element("body");
  const documentElement = new Element("html");
  const at = new URL(url);
  const location = { host: at.host, origin: at.origin, pathname: at.pathname };
  const document = {
    body,
    documentElement,
    activeElement: null,
    createElement: (tag) => new Element(tag),
    getElementById: (id) => body.all().find((el) => el.id === id) || null,
    querySelector: (selector) => body.querySelector(selector),
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    addEventListener() {},
  };
  return { document, location, body };
}
