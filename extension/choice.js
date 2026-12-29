globalThis.attachAlterChoice = function (trigger, read, pick) {
  const editable = trigger instanceof HTMLInputElement;
  const menu = document.createElement("div");
  menu.className = "alter-choice-menu";
  menu.id = "alter-choice-" + crypto.randomUUID();
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-label", trigger.getAttribute("aria-label"));
  menu.setAttribute("popover", "manual");
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-expanded", "false");
  if (editable) trigger.setAttribute("aria-autocomplete", "list");
  let anchor;
  let rows = [];
  let index = -1;
  let prefix = "";
  let lastTyped = 0;

  function close() {
    menu.remove();
    trigger.setAttribute("aria-expanded", "false");
    trigger.removeAttribute("aria-controls");
    trigger.removeAttribute("aria-activedescendant");
    window.removeEventListener("resize", close);
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("pointerdown", outside, true);
    window.removeEventListener("blur", close);
    prefix = "";
  }
  function onScroll(event) {
    if (menu.contains(event.target)) return;
    const current = trigger.getBoundingClientRect();
    if (current.top !== anchor.top || current.left !== anchor.left) close();
  }
  function outside(event) {
    if (!trigger.contains(event.target) && !menu.contains(event.target)) close();
  }
  function highlight(next, scroll = true) {
    rows[index]?.el.removeAttribute("data-active");
    index = next;
    const row = rows[index]?.el;
    if (!row) {
      trigger.removeAttribute("aria-activedescendant");
      return;
    }
    row.dataset.active = "";
    trigger.setAttribute("aria-activedescendant", row.id);
    if (scroll) {
      if (row.offsetTop < menu.scrollTop) menu.scrollTop = row.offsetTop - 5;
      if (row.offsetTop + row.offsetHeight > menu.scrollTop + menu.clientHeight)
        menu.scrollTop = row.offsetTop + row.offsetHeight - menu.clientHeight + 5;
    }
  }
  function choose(i) {
    const item = rows[i];
    if (!item || item.disabled) return;
    close();
    if (item.value !== read().value) pick(item.value);
  }
  function open(event) {
    const { options, value, showAllOnOpen } = read();
    const filter = editable && document.activeElement === trigger && (!showAllOnOpen || event?.type === "input");
    const query = filter ? trigger.value.toLowerCase() : "";
    const visible = options.filter(o => o.label.toLowerCase().includes(query));
    if (!visible.length) return close();
    menu.replaceChildren();
    rows = visible.map((option, i) => {
      const el = document.createElement("div");
      el.id = menu.id + "-" + i;
      el.setAttribute("role", "option");
      el.setAttribute("aria-selected", String(option.value === value));
      if (option.disabled) el.setAttribute("aria-disabled", "true");
      if (option.action) el.dataset.action = "";
      if (option.heading) {
        el.setAttribute("role", "presentation");
        el.removeAttribute("aria-selected");
        el.dataset.heading = "";
      }
      if (option.description) {
        const text = document.createElement("span");
        const label = document.createElement("span");
        const note = document.createElement("small");
        label.textContent = option.label;
        note.textContent = option.description;
        text.append(label, note);
        el.append(text);
        el.setAttribute("aria-label", option.label);
        el.setAttribute("aria-description", option.description);
      } else if (option.aside) {
        const label = document.createElement("span");
        const aside = document.createElement("small");
        label.textContent = option.label;
        aside.textContent = option.aside;
        el.dataset.aside = "";
        if (option.running) aside.dataset.running = "";
        el.append(label, aside);
      } else el.textContent = option.label;
      el.onpointermove = () => { if (!option.disabled) highlight(i, false); };
      el.onclick = event => {
        event.preventDefault();
        event.stopPropagation();
        choose(i);
      };
      menu.append(el);
      return { ...option, el };
    });
    if (read().note) {
      const note = document.createElement("small");
      note.className = "alter-choice-note";
      note.textContent = read().note;
      menu.append(note);
    }
    const rect = trigger.getBoundingClientRect();
    anchor = rect;
    const below = innerHeight - rect.bottom - 14;
    const above = rect.top - 14;
    menu.style.minWidth = Math.min(innerWidth - 16, Math.max(rect.width, 172)) + "px";
    menu.style.maxHeight = "min(20rem, " + Math.max(above, below) + "px)";
    if (!menu.isConnected) {
      trigger.after(menu);
      menu.showPopover?.();
      trigger.setAttribute("aria-expanded", "true");
      trigger.setAttribute("aria-controls", menu.id);
      window.addEventListener("resize", close);
      window.addEventListener("scroll", onScroll, true);
      window.addEventListener("pointerdown", outside, true);
      window.addEventListener("blur", close);
    }
    const up = menu.offsetHeight > below && above > below;
    const left = rect.left + menu.offsetWidth > innerWidth - 8 ? rect.right - menu.offsetWidth : rect.left;
    menu.style.left = Math.max(8, Math.min(left, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = (up ? rect.top - menu.offsetHeight - 5 : rect.bottom + 5) + "px";
    const current = rows.findIndex(row => !row.disabled && row.value === value);
    highlight(editable ? -1 : current >= 0 ? current : rows.findIndex(row => !row.disabled));
  }
  function toggle() {
    trigger.focus({ preventScroll: true });
    if (menu.isConnected && !editable) close();
    else open();
  }
  function keydown(event) {
    if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key;
    if (key === "Tab") return close();
    const expanded = menu.isConnected;
    const arrows = key === "ArrowDown" || key === "ArrowUp";
    const typing = !editable && key.length === 1 && key !== " ";
    if (editable && !arrows && !(expanded && (key === "Escape" || (key === "Enter" && index >= 0)))) return;
    if (!arrows && !typing && !["Home", "End", "Enter", " "].includes(key) && !(expanded && key === "Escape")) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "Escape") return close();
    if (key === "Enter" || key === " ") {
      if (expanded) choose(index);
      else open();
      return;
    }
    if (!expanded) open();
    if (!menu.isConnected) return;
    if (typing) {
      const now = Date.now();
      prefix = (now - lastTyped < 650 ? prefix : "") + key.toLowerCase();
      lastTyped = now;
      const match = rows.findIndex(row => !row.disabled && row.label.toLowerCase().startsWith(prefix));
      if (match >= 0) highlight(match);
      return;
    }
    const step = key === "ArrowUp" || key === "End" ? -1 : 1;
    let next = index;
    if (index < 0 || !arrows) next = step > 0 ? -1 : rows.length;
    do { next += step; } while (rows[next]?.disabled);
    if (rows[next]) highlight(next);
  }

  function keepFocus(event) {
    if (event.button === 0 && menu.isConnected) event.preventDefault();
  }

  menu.onmousedown = event => event.preventDefault();
  if (!editable) trigger.addEventListener("mousedown", keepFocus);
  trigger.addEventListener("click", toggle);
  trigger.addEventListener("keydown", keydown);
  trigger.addEventListener("blur", close);
  if (editable) trigger.addEventListener("input", open);
  return () => {
    close();
    trigger.removeEventListener("mousedown", keepFocus);
    trigger.removeEventListener("click", toggle);
    trigger.removeEventListener("keydown", keydown);
    trigger.removeEventListener("blur", close);
    trigger.removeEventListener("input", open);
  };
};
