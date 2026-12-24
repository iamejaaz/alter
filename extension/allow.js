const origin = decodeURIComponent(location.hash.slice(1));
document.getElementById("site").textContent = origin;

document.getElementById("allow").addEventListener("click", async (e) => {
  if (!e.isTrusted) return;
  const { tabOrigins = [] } = await chrome.storage.local.get("tabOrigins");
  if (!tabOrigins.includes(origin)) await chrome.storage.local.set({ tabOrigins: [...tabOrigins, origin] });
  window.close();
});

document.getElementById("deny").addEventListener("click", async (e) => {
  if (!e.isTrusted) return;
  const { tabSiteAsks = {} } = await chrome.storage.session.get("tabSiteAsks");
  tabSiteAsks[origin] = { denied: Date.now() };
  await chrome.storage.session.set({ tabSiteAsks });
  window.close();
});
