(() => {
  let el = document.elementFromPoint(AT_X, AT_Y);
  while (el && el.shadowRoot) {
    const inner = el.shadowRoot.elementFromPoint(AT_X, AT_Y);
    if (!inner || inner === el) break;
    el = inner;
  }
  if (!el) return "";
  const box = el.getBoundingClientRect();
  const name = el.localName + (el.id ? "#" + el.id : [...el.classList].slice(0, 2).map(c => "." + c).join(""));
  const found = { name, x: box.left, y: box.top, width: box.width, height: box.height };
  if (!FULL) return JSON.stringify(found);
  const path = [];
  for (let node = el; node && node.nodeType === 1 && path.length < 8; node = node.parentElement) {
    if (node.id) {
      path.unshift("#" + CSS.escape(node.id));
      break;
    }
    const twins = node.parentElement ? [...node.parentElement.children].filter(n => n.localName === node.localName) : [];
    path.unshift(node.localName + (twins.length > 1 ? `:nth-of-type(${twins.indexOf(node) + 1})` : ""));
  }
  const copy = el.cloneNode(true);
  for (const part of [copy, ...copy.querySelectorAll("*")]) {
    if (part.matches("script, style, noscript")) part.replaceChildren();
    if (part.matches("input[type=password], input[type=hidden]")) part.removeAttribute("value");
  }
  const style = getComputedStyle(el);
  const styles = ["display", "position", "color", "background-color", "font-size", "font-weight", "margin", "padding", "border", "border-radius"]
    .map(key => `${key}: ${style.getPropertyValue(key)}`).join("; ");
  return JSON.stringify({ ...found, selector: path.join(" > "), text: (el.innerText || "").trim().slice(0, 1000), html: copy.outerHTML.slice(0, 4000), styles, url: location.href.slice(0, 2000), title: document.title.slice(0, 200) });
})()
