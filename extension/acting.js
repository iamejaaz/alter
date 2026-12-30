(() => {
  if (globalThis.alterSign) return;
  globalThis.alterSign = true;
  let host;
  let sign;
  let timer;
  let removed = 0;
  let shown = false;
  const hide = () => {
    clearTimeout(timer);
    shown = false;
    if (sign) sign.style.display = "none";
  };
  const build = () => {
    for (const old of document.querySelectorAll("alter-acting")) old.remove();
    host = document.createElement("alter-acting");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;display:block!important;pointer-events:none!important;z-index:2147483647!important";
    sign = document.createElement("div");
    sign.style.cssText = "position:absolute;inset:0;box-shadow:inset 0 0 0 2px rgba(120,120,120,.55)";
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
    sign.append(bar);
    host.attachShadow({ mode: "closed" }).append(sign);
    new MutationObserver(() => {
      if (!shown || host.isConnected) return;
      if (++removed < 5) document.documentElement.append(host);
      else if (removed === 5) chrome.runtime.sendMessage({ type: "tabs-sign-removed" }).catch(() => {});
    }).observe(document, { childList: true, subtree: true });
  };
  const painted = () => new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(done));
    setTimeout(done, 80);
  });
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (sender.id !== chrome.runtime.id || msg?.type !== "tabs-acting") return;
    if (msg.show) {
      if (!host) build();
      if (!host.isConnected && removed < 5) document.documentElement.append(host);
      sign.style.display = "block";
      shown = true;
      clearTimeout(timer);
      timer = setTimeout(hide, 20000);
      return;
    }
    hide();
    painted().then(() => reply(true));
    return true;
  });
})();
