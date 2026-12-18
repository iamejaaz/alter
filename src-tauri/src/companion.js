const el = id => document.getElementById(id);
let key = sessionStorage.getItem("session");
let expires = Number(sessionStorage.getItem("expires"));
let pending, timer, busy = false, answered = "";

async function post(path, token = key) {
  if (path !== "/pair" && !(Date.now() < expires)) throw new Error("403");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(path, {
      method: "POST", headers: { Authorization: "Bearer " + token },
      redirect: "error", credentials: "omit", signal: controller.signal,
    });
    if (!response.ok) throw new Error(String(response.status));
    const data = await response.json();
    if (path !== "/pair" && !(Date.now() < expires)) throw new Error("403");
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

function display(data) {
  el("title").textContent = data.title || "Follow a chat";
  el("status").textContent = data.state || "Waiting for the chat";
  el("tasks").textContent = (data.tasks || []).join("\n");
  el("answer").textContent = data.text || "";
  const ask = data.ask;
  pending = ask && typeof ask.id === "string" && /^[a-zA-Z0-9_-]+$/.test(ask.id) &&
    ask.id !== answered && typeof ask.details === "string" && ask.details.trim() ? ask : null;
  el("details").textContent = pending?.details || "";
  el("request").hidden = !pending;
}

function disconnected(error) {
  display({});
  if (error.message === "403") {
    key = null;
    answered = "";
    sessionStorage.removeItem("session");
    sessionStorage.removeItem("expires");
    el("pair").hidden = false;
    el("status").textContent = "Pairing expired or revoked. Start a new pairing in Alter.";
  } else {
    el("status").textContent = "Disconnected. Check your tunnel. Retrying…";
  }
}

function schedule() {
  busy = false;
  if (key) timer = setTimeout(poll, 2500);
}

el("pair").onsubmit = async event => {
  event.preventDefault();
  if (busy || key) return;
  busy = true;
  const code = el("code").value.trim();
  el("code").value = "";
  try {
    const started = Date.now();
    const data = await post("/pair", code);
    expires = started + 4 * 60 * 60 * 1000;
    sessionStorage.setItem("expires", String(expires));
    sessionStorage.setItem("session", data.key);
    key = data.key;
  } catch {
    el("status").textContent = "Check the code or start a new pairing in Alter.";
  } finally {
    busy = false;
    if (key) void poll();
  }
};

async function poll() {
  if (busy || !key) return;
  busy = true;
  el("pair").hidden = true;
  try {
    display(await post("/status"));
  } catch (error) {
    disconnected(error);
  } finally {
    schedule();
  }
}

for (const verb of ["allow", "deny"]) el(verb).onclick = async () => {
  if (!pending || busy || !key) return;
  const { id, details } = pending;
  const action = verb === "allow" ? "Allow once" : "Deny";
  if (el("details").textContent !== details || !confirm(action + " on your computer?\n\n" + details)) return;
  clearTimeout(timer);
  busy = true;
  try {
    display(await post("/status"));
    if (pending?.id !== id || pending.details !== details) {
      el("status").textContent = "The request changed. Review it again.";
      return;
    }
    answered = id;
    pending = null;
    el("request").hidden = true;
    el("details").textContent = "";
    await post("/" + verb + "/" + id);
    el("status").textContent = "Response sent. Waiting for Alter.";
  } catch (error) {
    disconnected(error);
    if (key && answered === id) el("status").textContent = "Response unconfirmed. Check Alter before continuing.";
  } finally {
    schedule();
  }
};

if (key) void poll();
