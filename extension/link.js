const LINK = {
  connected: ["Connected to Alter", "Click the puzzle button at the top right of this browser. Click the pin next to Alter to keep it in the toolbar, and click Alter to chat beside any page. Chats can use tabs in this browser, and ask you before they use a new site. You can close this page."],
  waiting: ["Allow this browser in Alter", "Alter shows a code. If it is the same as this one, click Allow there. Then come back here."],
  check: ["Is this the code Alter showed?", "Click Connect only if Alter showed this same code when you clicked Allow."],
  different: ["This browser is not connected", "The codes were not the same, so nothing was connected. Another program may have answered. Close it, open Alter, then try again."],
  closed: ["Alter is not open", "Open the Alter app on this computer, then click Connect."],
  unpaired: ["Connect to Alter", "Connect this browser, so you can chat with Alter beside any page."],
  mismatch: ["This browser is no longer connected", "Connect it to Alter again."],
  denied: ["Alter did not allow this browser", "To connect it after all, open Settings, Browser extension in Alter. Click Set up, or Go to your browser if you see that button. Then click Connect here."],
  expired: ["The request ran out of time", "Click Connect, then click Allow in Alter within two minutes."],
  old: ["This Alter app is too old", "Update Alter in its Settings."],
  refused: ["Alter could not connect"],
};
const PAIRING = ["waiting", "check"];
let linkState = "";

function showLink({ state, code, error }) {
  const [title, text] = LINK[state];
  const at = (id) => document.getElementById(id);
  linkState = state;
  at("link-title").textContent = title;
  at("link-text").textContent = error || text || "";
  at("code").hidden = !code;
  at("code").textContent = code || "";
  const first = state === "unpaired";
  at("terms").hidden = !first;
  at("connect").textContent = first ? "Agree and connect" : "Connect";
  at("connect").hidden = ["connected", "waiting", "old"].includes(state);
  at("different").hidden = state !== "check";
  at("get").hidden = !["closed", "unpaired"].includes(state);
}

function attachLink(ask) {
  document.getElementById("connect").addEventListener("click", (e) => {
    if (e.isTrusted) ask(...(linkState === "check" ? ["pair-end", { same: true }] : ["pair"]));
  });
  document.getElementById("different").addEventListener("click", (e) => {
    if (e.isTrusted) ask("pair-end", { same: false });
  });
}
