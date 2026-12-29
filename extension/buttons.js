(() => {
  if (globalThis.alterButtons) return;
  globalThis.alterButtons = true;
  const { onAction, send } = globalThis.ALTER;
  const TAG = "alter-buttons";
  const LOOK = `
    div { position: fixed; right: 16px; bottom: 16px; z-index: 2147483646; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; }
    button { all: unset; box-sizing: border-box; max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; padding: 8px 14px; border: 1px solid #424242; border-radius: 8px; background: #242424; color: #efefef; box-shadow: 0 2px 10px rgb(0 0 0 / 20%); font: 500 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    button:hover { background: #303030; }
    button:focus-visible { outline: 2px solid #a1a1a3; outline-offset: 2px; }
    @media (prefers-color-scheme: light) {
      button { background: #fff; border-color: #dcdce0; color: #18181b; }
      button:hover { background: #f1f1f3; }
    }
    @media print { div { display: none; } }
  `;
  let panels = [];
  let drawn = "";
  let host;
  let timer;
  let pressed = 0;

  function matchPath(pattern, path) {
    const got = path.split("/").slice(1);
    return pattern.split("/").slice(1).every((part, i) => {
      const name = part.match(/^\{([a-z_]+)(:digits)?\}$/);
      if (!name) return part === got[i];
      return (name[2] ? /^\d{1,15}$/ : /^(?!\.{1,2}$)[\w.-]{1,100}$/).test(got[i] ?? "");
    });
  }

  function leave() {
    clearInterval(timer);
    host?.remove();
  }

  function draw() {
    if (!chrome.runtime?.id) return leave();
    const here = panels.filter((panel) => matchPath(panel.path, location.pathname));
    const now = JSON.stringify(here);
    if (now === drawn && (!here.length || host?.isConnected)) return;
    drawn = now;
    host?.remove();
    if (!here.length) return;
    host = document.createElement(TAG);
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = LOOK;
    const box = document.createElement("div");
    for (const { key, start } of here) {
      for (const { id, label } of start.slice(0, 3)) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        onAction(button, "click", () => {
          if (Date.now() - pressed < 1500) return;
          pressed = Date.now();
          void send({ type: "button", key, action: id });
        });
        box.append(button);
      }
    }
    root.append(style, box);
    document.documentElement.append(host);
  }

  async function ask() {
    const r = await send({ type: "buttons" });
    if (r?.reloaded) return leave();
    panels = r?.ok ? r.panels : [];
    draw();
  }

  for (const old of document.querySelectorAll(TAG)) old.remove();
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && ask());
  timer = setInterval(() => document.visibilityState === "visible" && draw(), 1000);
  void ask();
})();
