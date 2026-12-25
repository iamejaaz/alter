const LONGEST = 200_000;
const INK = { dark: "#efefef", light: "#18181b" };
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif";

export function readDrawing(code: string) {
  const text = code.trim();
  if (text.length > LONGEST || !/<\/svg>$/i.test(text)) return null;
  const svg = new DOMParser().parseFromString(text, "text/html").querySelector("svg");
  if (!svg || svg.querySelector("[id] use, use use, use[id]")) return null;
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
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(copy));
  };
  return {
    title: svg.querySelector(":scope > title")?.textContent?.trim() || "Drawing",
    width: Math.round(width), height: Math.round(height),
    pictures: themed ? [picture("dark"), picture("light")] : [picture("light")],
  };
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
  box.replaceWith(frame);
  frame.append(...pictures, toggle, box);
}
