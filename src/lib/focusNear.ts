export function focusNear(button: Element) {
  const places: (Element | null)[] = [button];
  for (let el: Element | null = button; el; el = el.parentElement) places.push(el.nextElementSibling, el.previousElementSibling);
  const find = (place: Element, selector: string) => place.matches(selector)
    ? place : [...place.querySelectorAll<HTMLElement>(selector)].find(el => el.offsetParent);
  return () => requestAnimationFrame(() => {
    if (document.activeElement !== document.body) return;
    for (const place of places) {
      if (!place?.isConnected) continue;
      const next = find(place, "button:enabled") ?? find(place, "input:enabled, textarea:enabled");
      if (next) return (next as HTMLElement).focus();
    }
  });
}
