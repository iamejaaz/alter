export function mathAsSource(root: ParentNode) {
  root.querySelectorAll(".katex").forEach(el => el.replaceWith(el.querySelector("annotation")?.textContent ?? el.textContent ?? ""));
}

export function passage(selection: Selection) {
  const box = document.createElement("div");
  if (selection.rangeCount) box.append(selection.getRangeAt(0).cloneContents());
  if (!box.querySelector(".katex")) return { text: selection.toString().trim() };
  mathAsSource(box);
  box.querySelectorAll("button, .select-none").forEach(el => el.remove());
  const html = box.innerHTML;
  box.style.cssText = "position:fixed;left:-200vw;width:100vw";
  document.body.append(box);
  const text = box.innerText.trim();
  box.remove();
  return { text, html };
}
