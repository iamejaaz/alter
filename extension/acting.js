(() => {
  let host;
  let timer;
  const hide = () => {
    clearTimeout(timer);
    host?.remove();
  };
  const build = () => {
    host = document.createElement("alter-acting");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText = "all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647";
    const root = host.attachShadow({ mode: "closed" });
    const edge = document.createElement("div");
    edge.style.cssText = "position:absolute;inset:0;box-shadow:inset 0 0 0 2px rgba(120,120,120,.55)";
    const bar = document.createElement("div");
    bar.style.cssText = "position:absolute;left:50%;bottom:16px;transform:translateX(-50%);display:flex;align-items:center;gap:10px;padding:6px 6px 6px 12px;border-radius:10px;background:#1c1c1c;color:#f3f3f3;font:13px/1.4 system-ui,sans-serif;box-shadow:0 2px 12px rgba(0,0,0,.3)";
    bar.textContent = "Alter is using this tab";
    const stop = document.createElement("button");
    stop.type = "button";
    stop.textContent = "Stop";
    stop.style.cssText = "all:unset;pointer-events:auto;cursor:pointer;padding:3px 10px;border-radius:7px;background:#3a3a3a;color:#fff;font:inherit";
    stop.addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      chrome.runtime.sendMessage({ type: "tabs-stop" }).catch(() => {});
      hide();
    });
    bar.append(stop);
    root.append(edge, bar);
  };
  const painted = () => new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(done));
    setTimeout(done, 80);
  });
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || msg?.type !== "tabs-acting") return;
    if (msg.show) {
      if (!host) build();
      if (!host.isConnected) document.documentElement.append(host);
      clearTimeout(timer);
      timer = setTimeout(hide, 20000);
      return;
    }
    hide();
    painted().then(() => reply(true));
    return true;
  });
})();
