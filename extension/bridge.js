const BRIDGE = "http://127.0.0.1:8765";
const TOO_OLD = "This Alter app is too old. Update Alter in its Settings.";

const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function sign(token, parts) {
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", text.encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, text.encode(parts.join("\n"))));
}

async function bridge(path, opts = {}) {
  const { token } = await chrome.storage.local.get("token");
  if (!token) return { ok: false, status: 401, unpaired: true, proof: false, body: {} };
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const time = String(Date.now());
  const res = await fetch(BRIDGE + path, {
    ...opts,
    redirect: "error",
    signal: opts.signal || AbortSignal.timeout(180_000),
    headers: {
      ...(opts.headers || {}),
      "X-Alter-Nonce": nonce,
      "X-Alter-Time": time,
      "X-Alter-Sign": await sign(token, [opts.method || "GET", path, nonce, time, opts.body || ""]),
    },
  });
  const text = await res.text();
  if (res.headers.get("X-Alter-Proof") !== (await sign(token, [nonce, String(res.status), text]))) return { ok: false, status: 401, proof: false, body: {} };
  let body = {};
  try {
    body = JSON.parse(text);
  } catch {}
  if (res.status === 404 && body.error === "not found") body.error = TOO_OLD;
  return { ok: res.ok, status: res.status, proof: true, body };
}

const post = (path, body, limit = 30_000, stop) => {
  const late = AbortSignal.timeout(limit);
  return bridge(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: stop ? AbortSignal.any([late, stop]) : late });
};
