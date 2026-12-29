(() => {
  const at = AT;
  const inside = el => el?.shadowRoot || (el?.tagName === "IFRAME" && el.contentDocument) || null;
  let [root, left, top] = [document, 0, 0];
  const look = () => at ? root.elementFromPoint(at[0] - left, at[1] - top) : root.activeElement;
  let el = look();
  for (let next = inside(el); next && next !== root; next = inside(el)) {
    if (el.tagName === "IFRAME") {
      const box = el.getBoundingClientRect();
      left += box.left + el.clientLeft;
      top += box.top + el.clientTop;
    }
    root = next;
    el = look();
  }
  if (el?.tagName !== "SELECT" || el.matches(":disabled") || !el.options.length) return "";
  const chosen = CHOSEN;
  if (chosen) {
    const option = el.options[chosen[0]];
    if (option?.label.slice(0, 200) !== chosen[1]) return "";
    el.selectedIndex = chosen[0];
    el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return "done";
  }
  if (el.multiple || el.size > 1 || getComputedStyle(el).appearance === "base-select") return "";
  el.focus();
  const options = [];
  let group = null;
  for (const option of [...el.options].slice(0, 2000)) {
    if (option.hidden) continue;
    const own = option.parentElement.tagName === "OPTGROUP" ? option.parentElement : null;
    if (own && own !== group) options.push({ value: "", label: own.label.slice(0, 200), disabled: true, heading: true });
    group = own;
    options.push({ value: String(option.index), label: option.label.slice(0, 200), disabled: option.disabled || !!own?.disabled });
  }
  const box = el.getBoundingClientRect();
  return JSON.stringify({ x: left + box.left, y: top + box.top, width: box.width, height: box.height, value: String(el.selectedIndex), options });
})()
