const LONGEST = 200_000;
const INK = { dark: "#efefef", light: "#18181b" };
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";

const MOST_PARTS = 20_000;
const COSTLY = "feTurbulence, feConvolveMatrix, feMorphology, feDisplacementMap, feDiffuseLighting, feSpecularLighting, feImage";

function drawnParts(svg: Element) {
  const named = new Map([...svg.querySelectorAll("[id]")].map(el => [el.id, el]));
  const targets = (value: string) => [...value.matchAll(/url\(\s*["']?#([^"')]+)/g)].map(match => match[1].trim());
  const styled = [...svg.querySelectorAll("style")].flatMap(el => targets(el.textContent ?? ""));
  const seen = new Map<Element, number>();
  const count = (root: Element): number => {
    const known = seen.get(root);
    if (known !== undefined) return known;
    seen.set(root, 0);
    let parts = 0;
    for (const el of [root, ...root.querySelectorAll("*")]) {
      const refs = [...el.attributes].flatMap(({ localName, value }) => localName === "href" && value.startsWith("#") ? [value.slice(1)] : targets(value));
      parts += 1 + (refs.some(id => named.get(id)?.localName === "filter") ? 200 : 0);
      for (const id of refs) if (named.has(id) && el.localName !== "a") parts += count(named.get(id)!);
    }
    seen.set(root, parts);
    return parts;
  };
  const holders = styled.length ? [...svg.querySelectorAll("pattern, mask, clipPath, marker, symbol")] : [];
  return Math.max(count(svg), holders.reduce((all, el) => all * (1 + el.querySelectorAll("*").length), 1));
}

function tidy(svg: Element) {
  const comments = document.createTreeWalker(svg, NodeFilter.SHOW_COMMENT);
  const found: Node[] = [];
  while (comments.nextNode()) found.push(comments.currentNode);
  found.forEach(node => (node as Comment).remove());
  for (const el of [svg, ...svg.querySelectorAll("*")])
    for (const attr of [...el.attributes])
      if (!attr.namespaceURI && !/^([a-z_][\w.-]*|xmlns:[a-z_][\w.-]*)$/i.test(attr.name)) el.removeAttributeNode(attr);
}

export function readDrawing(code: string) {
  const text = code.trim();
  if (text.length > LONGEST || !/<\/svg>$/i.test(text)) return null;
  const svg = new DOMParser().parseFromString(text, "text/html").querySelector("svg");
  if (!svg || svg.querySelector(COSTLY) || /data:image\/svg/i.test(text) || drawnParts(svg) > MOST_PARTS) return null;
  tidy(svg);
  const size = (name: string) => {
    const value = svg.getAttribute(name) ?? "";
    return /^\s*[\d.]+(px)?\s*$/.test(value) ? parseFloat(value) : 0;
  };
  const box = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  const [width, height] = [size("width") || box[2], size("height") || box[3]];
  if (!(width > 0 && height > 0 && width < 20_000 && height < 20_000)) return null;
  if (box.length !== 4) svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const themed = /currentcolor/i.test(text);
  const picture = (theme: keyof typeof INK) => {
    const copy = svg.cloneNode(true) as SVGSVGElement;
    copy.style.color ||= INK[theme];
    copy.style.fontFamily ||= copy.getAttribute("font-family") || FONT;
    return new XMLSerializer().serializeToString(copy).replace(/[\p{Cs}\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/gu, "");
  };
  const pictures = (themed ? ["dark", "light"] as const : ["light"] as const).map(picture);
  if (new DOMParser().parseFromString(pictures[0], "image/svg+xml").querySelector("parsererror")) return null;
  return {
    title: svg.querySelector(":scope > title")?.textContent?.trim() || "Drawing",
    width: Math.round(width), height: Math.round(height),
    pictures: pictures.map(source => "data:image/svg+xml;charset=utf-8," + encodeURIComponent(source)),
  };
}

const drawn = new Map<string, boolean>();
export function isDrawn(code: string) {
  let known = drawn.get(code);
  if (known === undefined) {
    if (drawn.size > 200) drawn.clear();
    drawn.set(code, known = !!readDrawing(code));
  }
  return known;
}

export function showDrawing(code: HTMLElement) {
  const box = code.closest<HTMLElement>(".code-box");
  const drawing = box && !box.closest(".drawing") && readDrawing(code.textContent ?? "");
  if (!box || !drawing) return;
  const frame = document.createElement("figure");
  frame.className = "drawing";
  const pictures = drawing.pictures.map((src, i) => {
    const img = document.createElement("img");
    Object.assign(img, { src, alt: drawing.title, width: drawing.width, height: drawing.height, draggable: false });
    img.className = drawing.pictures.length > 1 ? (i ? "on-light" : "on-dark") : "on-paper";
    return img;
  });
  const toggle = document.createElement("button");
  toggle.type = "button";
  const open = (on: boolean) => {
    toggle.setAttribute("aria-expanded", String(on));
    toggle.textContent = on ? "Hide code" : "Show code";
    box.hidden = !on;
  };
  toggle.onclick = () => open(box.hidden);
  open(false);
  const large = document.createElement("button");
  large.type = "button";
  large.textContent = "Open large";
  large.className = "open-large";
  large.dataset.picture = drawing.pictures[drawing.pictures.length - 1];
  box.replaceWith(frame);
  frame.append(...pictures, toggle, large, box);
}
