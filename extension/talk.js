const LIMITS = { text: 20_000, page: 40_000, selection: 5_000, title: 200, body: 250_000, messages: 60 };
const CLOSED = "Alter is not open. Open it on this computer.";
const MOVED = "The page changed. Press Send again to send this one.";
const SAID = {
  deleted: "This chat was deleted in Alter.",
  starting: "Alter is still starting. Try again in a moment.",
  no_connection: "This chat's connection was removed. Start a new chat.",
  has_folder: "This chat now works in a folder. Go on in Alter.",
  gone: "This question was already answered.",
  too_big: "This message is too long.",
};

const uuid = () => crypto.randomUUID();
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
const safeText = (text) => String(text ?? "").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").toWellFormed();

const anchor = (url, name) => `<a href="${url}" target="_blank" rel="noreferrer">${name}</a>`;
const addresses = (html, link) => html.replace(/https?:\/\/(?:(?!&(?:quot|lt|gt|#39);)[^\s\u0000])+/g, (url) => {
  let at = url.length;
  let extra = url.split(")").length - url.split("(").length;
  while (".,:;!?*_~]".includes(url[at - 1]) || (url[at - 1] === ")" && extra-- > 0)) at--;
  const address = url.slice(0, at);
  return link(address, address) + url.slice(at);
});
const linked = (text) => addresses(ALTER.escapeHtml(String(text ?? "")), anchor);

function inline(text) {
  const kept = [];
  const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
  const link = (url, name) => keep(anchor(url, name));
  const words = (s) => s
    .replace(/\*\*(?=\S)([^\n]{0,2000}?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/~~(?=\S)([^\n]{0,2000}?\S)~~/g, "<s>$1</s>")
    .replace(/(^|[^\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])/g, "$1<em>$2</em>")
    .replace(/(^|[^\w_])_(?=[^\s_])([^_\n]*[^\s_])_(?![\w_])/g, "$1<em>$2</em>");
  let out = text.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_, __, code) => keep(`<code>${ALTER.escapeHtml(code)}</code>`));
  out = ALTER.escapeHtml(out)
    .replace(/!?\[([^\]\n]{1,1000})\]\((https?:\/\/[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)(?:\s+&quot;[^\n]*?&quot;)?\)/g, (_, name, url) => link(url, words(name)));
  out = words(addresses(out, link));
  while (/\u0000\d+\u0000/.test(out)) out = out.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i]);
  return out;
}

function mini(md) {
  const lines = String(md ?? "").replace(/\u0000/g, "").replace(/\r\n?/g, "\n").split("\n");
  const cells = (line) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
  const isItem = (line) => /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
  const isTable = (list, i) => list[i].includes("|") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(list[i + 1] ?? "") && list[i + 1].includes("-") && cells(list[i]).length === cells(list[i + 1]).length;
  const starts = (list, i) => /^\s*(```|~~~|#{1,6}\s|>)/.test(list[i]) || isItem(list[i]) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(list[i]) || isTable(list, i);

  function blocks(list, depth = 0) {
    let html = "";
    for (let i = 0; i < list.length;) {
      const line = list[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      const fence = /^(\s*)(`{3,}|~{3,})/.exec(line);
      if (fence) {
        const code = [];
        const end = new RegExp(`^\\s*${fence[2][0]}{${fence[2].length},}\\s*$`);
        for (i++; i < list.length && !end.test(list[i]); i++) code.push(list[i].startsWith(fence[1]) ? list[i].slice(fence[1].length) : list[i]);
        i++;
        html += `<pre><code>${ALTER.escapeHtml(code.join("\n"))}</code></pre>`;
        continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        html += "<hr>";
        i++;
        continue;
      }
      const heading = /^\s*(#{1,6})\s+(.*?)\s*#*$/.exec(line);
      if (heading) {
        const tag = heading[1].length < 3 ? "h3" : "h4";
        html += `<${tag}>${inline(heading[2])}</${tag}>`;
        i++;
        continue;
      }
      if (/^\s*>/.test(line) && depth < 6) {
        const inner = [];
        for (; i < list.length && /^\s*>/.test(list[i]); i++) inner.push(list[i].replace(/^\s*> ?/, ""));
        html += `<blockquote>${blocks(inner, depth + 1)}</blockquote>`;
        continue;
      }
      if (isTable(list, i)) {
        const row = (tag, text) => `<tr>${cells(text).map((cell) => `<${tag}>${inline(cell)}</${tag}>`).join("")}</tr>`;
        html += `<div class="table"><table><thead>${row("th", line)}</thead><tbody>`;
        for (i += 2; i < list.length && list[i].includes("|") && list[i].trim(); i++) html += row("td", list[i]);
        html += "</tbody></table></div>";
        continue;
      }
      const item = isItem(line);
      if (item && depth < 6) {
        const numbered = /\d/.test(item[2]);
        const indent = item[1].length;
        const tag = numbered ? "ol" : "ul";
        const from = numbered ? parseInt(item[2], 10) : 1;
        html += `<${tag}${from !== 1 ? ` start="${from}"` : ""}>`;
        while (i < list.length) {
          const next = isItem(list[i]);
          if (!next || next[1].length > indent + 1 || next[1].length < indent || /\d/.test(next[2]) !== numbered) break;
          const inner = [next[3]];
          for (i++; i < list.length; i++) {
            const deeper = /^(\s*)\S/.exec(list[i]);
            if (!deeper) {
              const after = list.slice(i).find((one) => one.trim());
              if (!after || !(/^\s*/.exec(after)[0].length > indent + 1)) break;
              inner.push("");
            } else if (deeper[1].length > indent + 1 || (!starts(list, i) && list[i - 1].trim())) inner.push(list[i].slice(Math.min(deeper[1].length, indent + 2)));
            else break;
          }
          const body = inner.slice(1).some((one, at) => starts(inner, at + 1) || !one.trim());
          html += `<li>${body ? blocks(inner, depth + 1).replace(/^<p>([\s\S]*?)<\/p>/, "$1") : inner.map(inline).join("<br>")}</li>`;
          let ahead = i;
          while (ahead < list.length && !list[ahead].trim()) ahead++;
          const more = list[ahead] !== undefined && isItem(list[ahead]);
          if (more && more[1].length <= indent + 1 && more[1].length >= indent) i = ahead;
        }
        html += `</${tag}>`;
        continue;
      }
      const para = [line];
      for (i++; i < list.length && list[i].trim() && !starts(list, i); i++) para.push(list[i]);
      html += `<p>${para.map((one) => inline(one.trimStart())).join("<br>")}</p>`;
    }
    return html;
  }
  return blocks(lines);
}

const nearBottom = (el, room = 60) => el.scrollHeight - el.scrollTop - el.clientHeight <= room;
const stickBottom = (el) => (el.scrollTop = el.scrollHeight);
function pinToBottom(el, change) {
  const was = nearBottom(el);
  change();
  if (was) stickBottom(el);
}

const sizeOf = (body) => new TextEncoder().encode(JSON.stringify(body)).length;

function fitBody(body) {
  const out = { ...body, text: safeText(body.text) };
  if (!body.page) return out;
  const page = { ...body.page, title: safeText(body.page.title).slice(0, LIMITS.title).toWellFormed() };
  for (const [name, most] of [["text", LIMITS.page], ["selection", LIMITS.selection]]) {
    if (page[name] === undefined) continue;
    const whole = safeText(page[name]);
    page[name] = whole.slice(0, most).toWellFormed();
    if (whole.length > most) page.cut = true;
  }
  out.page = page;
  while (sizeOf(out) > LIMITS.body && page.text) {
    page.text = page.text.slice(0, Math.floor(page.text.length * 0.8)).toWellFormed();
    page.cut = true;
  }
  return out;
}

function mergeView(old, got) {
  const going = old && old.boot === got.boot && old.chat === got.chat ? old : null;
  if (going && got.rev < going.rev) return going;
  const messages = new Map(going?.messages);
  for (const message of got.messages || []) messages.set(message.i, message);
  for (const i of messages.keys()) if (i >= got.count || i < got.count - LIMITS.messages) messages.delete(i);
  return { ...got, messages };
}

function createTalk({ request, share }) {
  const talk = { boot: null, trusted: false, sent: {} };

  async function call(path, body, limit, stop) {
    const r = await request(path, body, limit, stop).catch(() => null);
    if (!r) {
      if (!stop?.aborted) talk.trusted = false;
      return { ok: false, state: "closed", error: CLOSED };
    }
    if (r.unpaired || !r.proof) {
      talk.trusted = false;
      return { ok: false, state: r.unpaired ? "unpaired" : "mismatch", error: CLOSED };
    }
    if (r.status === 404) return { ok: false, state: "old", error: r.body.error };
    const code = r.body.code || "";
    return { ok: r.ok, state: "connected", status: r.status, body: r.body, code, error: r.ok ? "" : r.body.error || "Alter could not do this. Try again." };
  }

  talk.hello = async () => {
    const r = await call("/chat/do", { do: "hello", id: uuid() }, 5000);
    talk.trusted = r.ok;
    if (!r.ok) return r;
    const moved = talk.boot !== null && talk.boot !== r.body.boot;
    talk.boot = r.body.boot;
    return { ...r, moved };
  };

  const safely = async (work) => {
    if (!talk.trusted) {
      const first = await talk.hello();
      if (!first.ok) return first;
    }
    return work();
  };
  talk.act = async (more) => {
    const body = { id: uuid(), ...more };
    if (sizeOf(body) > LIMITS.body) return { ok: false, state: "connected", code: "too_big", error: SAID.too_big };
    return safely(() => call("/chat/do", body, 15_000));
  };
  talk.watch = (body, stop) => safely(() => call("/chat/watch", body, 30_000, stop));

  talk.send = async ({ id = uuid(), chat, isNew, browser, text, page, withPage, connection, model, plugin, onBoot }) => {
    const first = await talk.hello();
    if (!first.ok) return first;
    if (first.moved) {
      await onBoot?.();
      const again = isNew ? first : await talk.act({ do: "open", chat });
      if (!again.ok) return again;
    }
    let sent = null;
    let mark = "";
    if (page) {
      const got = await share({ chat, tabId: page.tabId, origin: page.origin, path: page.path, emptyOk: withPage === "any" });
      if (!got?.ok) return { ok: false, state: "connected", why: got?.why || "unreadable", tab: got?.tab };
      sent = { ...got.page, same: false };
      mark = JSON.stringify([sent.tab, sent.url, hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([sent.title, sent.selection, sent.text]))))]);
      if (!isNew && talk.sent[chat] === mark) sent = { tab: sent.tab, url: sent.url, title: sent.title, cut: sent.cut, same: true };
    }
    const body = fitBody({ do: "send", id, chat, browser, text, ...(sent && { page: sent }), ...(isNew && connection && { connection }), ...(model && { model }), ...(plugin && { plugin }) });
    if (sizeOf(body) > LIMITS.body) return { ok: false, state: "connected", code: "too_big", error: SAID.too_big };
    const ask = () => safely(() => call("/chat/do", body, 15_000));
    let r = await ask();
    if (r.state === "closed") r = await ask();
    if (r.ok && mark) talk.sent[chat] = mark;
    return { ...r, asked: true };
  };
  return talk;
}

const joined = (...parts) => parts.filter((part) => part && part.trim()).join("\n");
const sends = (event) => event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229;

function keptDraft(typed, sending) {
  return joined(sending?.fromBox && !sending.done ? sending.text : "", typed);
}

function pageOf(tab) {
  if (!tab) return null;
  let address = null;
  try {
    address = new URL(tab.url);
  } catch {}
  const web = !!address && /^https?:$/.test(address.protocol);
  const store = web && (address.host === "chromewebstore.google.com" || (address.host === "chrome.google.com" && address.pathname.startsWith("/webstore")));
  if (!web || store) return { tabId: tab.id, url: tab.url || "", readable: false };
  const site = address.host.replace(/^www\./, "");
  return { tabId: tab.id, url: address.origin + address.pathname, full: address.href.split("#")[0], origin: address.origin, path: address.pathname, site, title: tab.title || site, icon: tab.favIconUrl || "", readable: true };
}

function modelRows(connections, only) {
  const list = connections.filter((c) => !only || c.id === only);
  const heads = list.length > 1;
  return list.flatMap((c) => {
    if (c.off) return [{ value: c.id, label: c.label, description: c.off, disabled: true }];
    const models = c.models.length ? c.models : [{ id: "", label: c.label }];
    return [...(heads && c.models.length ? [{ value: `head ${c.id}`, label: c.label, heading: true, disabled: true }] : []), ...models.map((m) => ({ value: JSON.stringify([c.id, m.id]), label: m.label }))];
  });
}

function firstChoice(home, saved) {
  const usable = (home?.connections || []).filter((c) => !c.off);
  const fits = (one) => {
    const c = usable.find((x) => x.id === one?.connection);
    if (!c) return null;
    if (!c.models.length) return { connection: c.id, model: "" };
    return c.models.some((m) => m.id === one.model) ? { connection: c.id, model: one.model } : null;
  };
  const first = usable[0];
  return fits(saved) || fits(home?.usual) || (first ? { connection: first.id, model: first.models[0]?.id || "" } : null);
}

function ago(at, now = Date.now()) {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h`;
  return new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}
