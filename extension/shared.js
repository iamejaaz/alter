// extension/shared.js — helpers + reply voice shared by the Alter content
// scripts: support.js (support.frappe.io) and content.js (GitHub PRs). Loaded
// FIRST in both content_script entries. Everything hangs off window.ALTER so it
// never clashes with grammar.js (which runs on every page). Keep the common
// bits here — do not copy escapeHtml / humanizeErr / mini / the voice into the
// page scripts again.
globalThis.ALTER = globalThis.ALTER || (() => {
  function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function onAction(element, type, handle) {
    element.addEventListener(type, (event) => {
      if (event.isTrusted) handle(event);
    });
  }

  function humanizeErr(raw) {
    const s = String(raw || "");
    const m = s.match(/(?:session|usage|weekly)\s+limit[^\n.]*?(resets?[^\n.]*)/i);
    if (m || /hit your (?:session|usage|weekly) limit|limit reached/i.test(s)) {
      return "⏳ Claude session limit reached" + (m && m[1] ? " — " + m[1].trim() : "") +
        ". All Claude models share this cap; wait for the reset or use an HTTP model in the Alter app meanwhile.";
    }
    return s || "No response — check the Alter app is running.";
  }

  const RELOADED = "The Alter extension was updated. Refresh this page to keep using it.";
  const send = (msg) =>
    new Promise((res) => {
      try {
        chrome.runtime.sendMessage(msg, (r) => res(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : r));
      } catch (_) {
        res({ ok: false, error: RELOADED, reloaded: true });
      }
    });

  function askQueue({ list, rowClass, alive, run, interrupt }) {
    const jobs = [];
    const queued = [];
    let busy = false;
    const pump = async () => {
      if (busy) return;
      const job = jobs.shift();
      if (!job) return;
      busy = true;
      try {
        job.done(await job.fn());
      } catch (e) {
        job.fail(e);
      } finally {
        busy = false;
        pump();
      }
    };
    const exclusive = (fn) =>
      new Promise((done, fail) => {
        jobs.push({ fn, done, fail });
        pump();
      });
    const link = (label, title, onClick) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.title = title;
      onAction(b, "click", onClick);
      return b;
    };
    const render = () => {
      const el = list();
      if (!el) return;
      el.innerHTML = "";
      queued.forEach((item) => {
        const row = document.createElement("div");
        row.className = rowClass;
        const text = document.createElement("span");
        text.textContent = "Queued: " + item.q;
        row.append(
          text,
          link("Send now", "Stop what is running and send this", () => {
            const at = jobs.indexOf(item.job);
            if (at > 0) jobs.unshift(jobs.splice(at, 1)[0]);
            interrupt();
          }),
          link("Remove", "Drop this message", () => {
            const i = queued.indexOf(item);
            if (i >= 0) queued.splice(i, 1);
            render();
          })
        );
        el.appendChild(row);
      });
    };
    const ask = (q, extra) => {
      if (!alive()) return;
      const item = { q };
      item.job = {
        fn: () => {
          const i = queued.indexOf(item);
          if (i < 0 || !alive()) return;
          queued.splice(i, 1);
          render();
          return run(q, extra);
        },
        done() {},
        fail() {},
      };
      queued.push(item);
      jobs.push(item.job);
      render();
      pump();
    };
    const clear = () => {
      queued.length = 0;
      render();
    };
    return { exclusive, ask, render, clear };
  }

  const GRIPS = {
    n: "left:9px;right:9px;top:-5px;height:10px;cursor:ns-resize",
    s: "left:9px;right:9px;bottom:-5px;height:10px;cursor:ns-resize",
    w: "top:9px;bottom:9px;left:-5px;width:10px;cursor:ew-resize",
    e: "top:9px;bottom:9px;right:-5px;width:10px;cursor:ew-resize",
    nw: "left:-6px;top:-6px;width:18px;height:18px;cursor:nwse-resize",
    se: "right:-6px;bottom:-6px;width:18px;height:18px;cursor:nwse-resize",
    ne: "right:-6px;top:-6px;width:18px;height:18px;cursor:nesw-resize",
    sw: "left:-6px;bottom:-6px;width:18px;height:18px;cursor:nesw-resize",
  };

  function floating(el, handle, key) {
    const MIN_W = 340, MIN_H = 220;
    const view = document.documentElement;
    let st = {};
    let collapsed = false;
    try {
      st = JSON.parse(localStorage.getItem(key) || "null") || {};
    } catch (_) {}
    const save = () => {
      try {
        localStorage.setItem(key, JSON.stringify(st));
      } catch (_) {}
    };
    const clamp = (v, lo, hi) => Math.min(Math.max(lo, v), Math.max(lo, hi));

    const frame = document.createElement("div");
    frame.className = "alter-frame";
    frame.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;";
    const mark = document.createElement("div");
    mark.style.cssText =
      "position:absolute;right:3px;bottom:3px;width:9px;height:9px;opacity:.45;" +
      "background:linear-gradient(135deg,transparent 0 45%,#a1a1aa 45% 55%,transparent 55% 70%,#a1a1aa 70% 80%,transparent 80%);";
    frame.appendChild(mark);
    const sync = () => {
      if (!el.isConnected) return frame.remove();
      if (!frame.isConnected) document.body.appendChild(frame);
      const r = el.getBoundingClientRect();
      frame.style.display = collapsed || !r.width || !r.height ? "none" : "";
      frame.style.left = r.left + "px";
      frame.style.top = r.top + "px";
      frame.style.width = r.width + "px";
      frame.style.height = r.height + "px";
    };
    const size = () => {
      if (st.w) el.style.width = clamp(st.w, MIN_W, view.clientWidth) + "px";
      if (st.h) {
        el.style.height = clamp(st.h, MIN_H, view.clientHeight) + "px";
        el.style.maxHeight = "none";
      }
    };
    const place = () => {
      if (st.right != null) {
        const r = el.getBoundingClientRect();
        el.style.right = clamp(st.right, 0, view.clientWidth - r.width) + "px";
        el.style.bottom = clamp(st.bottom, 0, view.clientHeight - r.height) + "px";
      }
      sync();
    };
    const track = (e, move) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const from = { x: e.clientX, y: e.clientY, w: r.width, h: r.height, right: view.clientWidth - r.right, bottom: view.clientHeight - r.bottom };
      const cursor = getComputedStyle(e.currentTarget).cursor;
      const shield = document.createElement("div");
      shield.style.cssText = "position:fixed;inset:0;z-index:2147483647;cursor:" + cursor;
      document.body.appendChild(shield);
      const on = (ev) => move(from, ev.clientX - from.x, ev.clientY - from.y);
      const up = () => {
        window.removeEventListener("pointermove", on, true);
        window.removeEventListener("pointerup", up, true);
        window.removeEventListener("pointercancel", up, true);
        shield.remove();
        if (st.right != null) {
          st.right = parseFloat(el.style.right) || 0;
          st.bottom = parseFloat(el.style.bottom) || 0;
        }
        save();
      };
      window.addEventListener("pointermove", on, true);
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", up, true);
    };

    el.style.boxSizing = "border-box";
    handle.style.cursor = "move";
    handle.style.userSelect = "none";
    handle.title = "Drag to move";
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || e.target.closest("button")) return;
      track(e, (from, dx, dy) => {
        st.right = from.right - dx;
        st.bottom = from.bottom - dy;
        place();
      });
    });
    handle.addEventListener("dblclick", (e) => {
      if (e.target.closest("button")) return;
      st = {};
      save();
      ["width", "height", "maxHeight", "right", "bottom"].forEach((k) => (el.style[k] = ""));
      sync();
    });

    Object.entries(GRIPS).forEach(([dir, css]) => {
      const grip = document.createElement("div");
      grip.className = "alter-grip";
      grip.style.cssText = "position:absolute;pointer-events:auto;touch-action:none;" + css;
      grip.addEventListener("pointerdown", (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        track(e, (from, dx, dy) => {
          if (/[ew]/.test(dir)) {
            const east = dir.includes("e");
            st.w = clamp(from.w + (east ? dx : -dx), MIN_W, east ? from.w + from.right : view.clientWidth - from.right);
            st.right = from.right - (east ? st.w - from.w : 0);
            if (st.bottom == null) st.bottom = from.bottom;
          }
          if (/[ns]/.test(dir)) {
            const south = dir.includes("s");
            st.h = clamp(from.h + (south ? dy : -dy), MIN_H, south ? from.h + from.bottom : view.clientHeight - from.bottom);
            st.bottom = from.bottom - (south ? st.h - from.h : 0);
            if (st.right == null) st.right = from.right;
          }
          size();
          place();
        });
      });
      frame.appendChild(grip);
    });

    new ResizeObserver(place).observe(el);
    new MutationObserver(sync).observe(document.body, { childList: true });
    window.addEventListener("resize", () => el.isConnected && place());
    size();
    place();
    return {
      collapse(on) {
        collapsed = on;
        if (on) {
          el.style.height = "";
          el.style.maxHeight = "";
        } else size();
        place();
      },
    };
  }

  function foldSteps(stepsEl, className) {
    const n = stepsEl.children.length;
    if (!n) return;
    const fold = document.createElement("details");
    if (className) fold.className = className;
    const label = document.createElement("summary");
    label.textContent = `Worked through ${n} step${n === 1 ? "" : "s"}`;
    stepsEl.replaceWith(fold);
    fold.append(label, stepsEl);
  }

  function mini(md) {
    const blocks = [];
    let s = md.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, _lang, code) => {
      blocks.push(`<pre class="md-pre"><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`);
      return `\u0000${blocks.length - 1}\u0000`;
    });
    s = escapeHtml(s)
      .replace(/^#{1,6}\s+(.*)$/gm, "<b class='md-h'>$1</b>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/^\s*[-*]\s+(.*)$/gm, "• $1")
      .replace(/\n/g, "<br>");
    s = s
      .replace(/&lt;(\/?)(details|summary)&gt;/g, "<$1$2>")
      .replace(/(?:<br>\s*)?(<\/?(?:details|summary)>)(?:\s*<br>)?/g, "$1")
      .replace(/<\/summary>/g, '</summary><div class="det-body">')
      .replace(/<\/details>/g, "</div></details>");
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
  }

  // How to write a message the user can paste — plain, short, human, in THEIR
  // voice. Voice comes from the user's own standing preferences (memory /
  // ~/.claude/CLAUDE.md, injected as authoritative), so it reads correctly for
  // whoever installs Alter — never hardcode one person's name here.
  // Dashes are the clearest tell of machine-written text, and the user never uses
  // them. Every surface that produces text a person will read shares this.
  const NO_DASH =
    "Never use a dash as punctuation: no em dash, no en dash, no spaced hyphen joining two clauses. It reads as machine-written. Start a new sentence, or use a comma or a colon instead. A hyphen inside a compound word (well-known, re-run, read-only) is fine, and dashes already in the user's own text stay as they are.";

  const REPLY_VOICE = [
    "This is a message to a customer. Follow the `plain-writing` skill for how to write it; when its text is not already in front of you, load it with the Skill tool first.",
    NO_DASH,
    "Output ONLY the message text, paste-ready, nothing else.",
  ].join(" ");

  // Continuing a chat about work you ALREADY produced (a ticket diagnosis or a
  // PR review): answer normally, don't re-run the whole thing. Voice still comes
  // from the user's own memory.
  const FOLLOWUP_SYSTEM = [
    "You are continuing a conversation about work you ALREADY produced — a support-ticket diagnosis or a PR review — which is in the transcript above.",
    "Answer the user's follow-up like a normal chat: short, plain, direct, in the user's own voice (their standing preferences from memory are authoritative).",
    "Do NOT re-run the analysis. Do NOT dump a fresh verdict, version triage, evidence block, or full review unless they explicitly ask for it. Just answer the actual question in a few sentences.",
    "Use your read tools ONLY if you genuinely need a fact you don't already have from the transcript — otherwise just answer from what you know.",
    "No preamble, no restating the question, no bulleted essay for something simple. You may NOT change live data (writes are blocked).",
  ].join(" ");

  // A follow-up that's really asking for a message to send (not more analysis).
  const REPLY_INTENT = /\b(draft|reply|respond|response|message|write (?:back|a|the)|reply to|customer|internal team)\b/i;

  // Build {system,label,wantsReply} for a conversational follow-up. domainNote
  // lets each surface add a one-line context hint (ticket vs PR) if it wants.
  function followupParams(q, domainNote) {
    const wantsReply = REPLY_INTENT.test(q);
    const system = (domainNote ? domainNote + " " : "") + FOLLOWUP_SYSTEM + (wantsReply ? " " + REPLY_VOICE : "");
    return { wantsReply, system, label: wantsReply ? "Draft reply" : "Follow-up" };
  }

  // Sticky scroll: only auto-scroll a feed to the bottom if the user is ALREADY
  // near the bottom. If they scrolled up to read, streaming content must NOT yank
  // them back down. Use `nearBottom(el)` to capture intent BEFORE mutating the
  // DOM, then `stickBottom(el)` only if it was true. `pinToBottom` wraps that:
  // run a DOM mutation and keep the feed pinned only when it was already pinned.
  function nearBottom(el, threshold) {
    if (!el) return false;
    const t = threshold == null ? 100 : threshold;
    return el.scrollHeight - el.scrollTop - el.clientHeight <= t;
  }
  function stickBottom(el) { if (el) el.scrollTop = el.scrollHeight; }
  function pinToBottom(el, mutate) {
    const was = nearBottom(el);
    mutate();
    if (was) stickBottom(el);
  }

  const REVIEW_SYSTEM = [
    "You are reviewing ONE GitHub pull request for the user (GitHub iamejaaz). Load the `frappe-pr-review` skill with the Skill tool and follow it in full; it is the only source of what to check and how to write the comments. Never post anything.",
    "Bridge limits: `gh pr diff`, `gh pr view`, `gh pr checks`, `gh issue view` and read-only git are allowed; `gh api` is not, so skip the merge-base check and say so. Reproduce only through the support skill's repro helper: write the script into YOUR SCRATCHPAD DIRECTORY (the path in your system prompt), then run `{skill}/scripts/repro.sh develop <that path>` (absolute path exactly as written; a `~` path is denied); `bench` called any other way is denied, so skip reproduction rather than fight it. The helper opens a bench console, which is a full Python shell with every installed library on its path (pypika, requests, redis, …), so a claim about a library reproduces there with a plain import and no site data — use it before writing `Reproduced: no`.",
    "On a PR you have reviewed before, run the skill's `scripts/pr-threads.sh <owner/repo> <pr>` first (it is allowed, by absolute path under `~/.claude/skills/frappe-pr-review/scripts/`) and follow section 7's re-review rule: close your own threads that are now addressed through `resolve`, and never repeat an ask that is already an open thread.",
    "Output: the skill's section 6 result, in exactly its Markdown layout, then its section 7 JSON inside a ```json fence, nothing after it. The JSON `event` follows the skill: REQUEST_CHANGES for NEEDS CHANGES, otherwise COMMENT.",
  ].join(" ");

  // The JSON is the last fence in the review, and comment bodies carry their own
  // ```suggestion fences, so try the greedy match (last closing fence) first.
  function reviewJson(review) {
    for (const re of [/```json\s*([\s\S]*)```/i, /```json\s*([\s\S]*?)```/i]) {
      const m = (review || "").match(re);
      if (!m) continue;
      try {
        const j = JSON.parse(m[1]);
        if (j && Array.isArray(j.comments)) return j;
      } catch {}
    }
    return null;
  }

  // The voice every PR comment surface shares: the panel's Draft comment, a
  // follow-up that asks for a comment, and the review skill's own rules. Keep the
  // wording here only — content.js must not restate it.
  const COMMENT_VOICE =
    "You are opening a discussion, not handing down a decision. State what you saw as fact, then put the change as a question or an option: 'Should we …?', 'Would it be better to …?', 'Could we …?', 'One option is …'. Never a bare imperative ('drop this', 'use that'), and never the same opener twice in one comment set — vary it; 'Could you please …' is one option among several, not the house opener. Where more than one shape is reasonable, name the options and what each buys, then leave the choice to the author. Where the point rests on an assumption about their intent, say so and ask. " +
    "If the author has already pushed back on this point, assume they may be right: they wrote the code and know the intent, you read a diff. Re-check their claim against the code itself, not against your earlier reasoning, and hold the point only if you can name a concrete fact their reply does not account for — a line, a call site, a test, a repro. If the strongest thing you have is that you still think so, say plainly that they are right and drop it. " +
    "Do NOT @-mention the PR author: the comment sits on their PR and already reaches them, and an @ reads as pushy. Use an @handle only to pull in a third person who would not otherwise see it. NEVER write the literal word `@author`. No preamble, no praise-fluff, no meta, no politeness padding ('would help to see…').";

  // Thread node ids the review wants closed. The workflow re-checks that each one
  // is an unresolved frappe-pr-bot thread on that PR; this only keeps the shape sane.
  function resolveIds(j) {
    return (j && Array.isArray(j.resolve) ? j.resolve : []).filter((x) => typeof x === "string" && x.startsWith("PRRT_"));
  }

  const ICON_COPY = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  const ICON_CHECK = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  const ICON_WRONG = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 14V2"/><path d="M9 18.12 10 14H4.17a2 2 0 0 1-1.92-2.56l2.33-8A2 2 0 0 1 6.5 2H20a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-2.76a2 2 0 0 0-1.79 1.11L12 22a3.13 3.13 0 0 1-3-3.88Z"/></svg>';

  function feedbackBox(panel, before, area, ref) {
    const old = panel.querySelector(".alter-fb");
    if (old) return old.remove();
    const box = document.createElement("div");
    box.className = "alter-fb";
    box.innerHTML = `
      <textarea rows="3" placeholder="What was wrong? Future ${area === "pr" ? "reviews" : "diagnoses"} learn the general lesson from it."></textarea>
      <div class="alter-fb-row"><span class="alter-fb-note"></span><button class="alter-fb-cancel">Cancel</button><button class="alter-fb-save">Save</button></div>`;
    panel.insertBefore(box, before);
    const ta = box.querySelector("textarea");
    const note = box.querySelector(".alter-fb-note");
    ta.focus();
    onAction(box.querySelector(".alter-fb-cancel"), "click", () => box.remove());
    onAction(box.querySelector(".alter-fb-save"), "click", async () => {
      const text = ta.value.trim();
      if (!text) return ta.focus();
      const r = await send({ type: "feedback", area, ref: ref(), text });
      if (!r || !r.ok) return (note.textContent = humanizeErr((r && r.error) || "Could not save."));
      const id = r.data && r.data.id;
      box.innerHTML = `<div class="alter-fb-row"><span class="alter-fb-note">Saved. Future runs will use this.</span><button class="alter-fb-undo">Undo</button><button class="alter-fb-cancel">Close</button></div>`;
      onAction(box.querySelector(".alter-fb-cancel"), "click", () => box.remove());
      onAction(box.querySelector(".alter-fb-undo"), "click", async () => {
        await send({ type: "feedback-remove", area, id });
        box.remove();
      });
    });
  }

  function ago(iso) {
    const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
    if (s < 90) return "just now";
    if (s < 5400) return `${Math.round(s / 60)}m ago`;
    if (s < 129600) return `${Math.round(s / 3600)}h ago`;
    return `${Math.round(s / 86400)}d ago`;
  }

  function confirmIn(note, summary, yes) {
    if (!note) return Promise.resolve(false);
    return new Promise((resolve) => {
      note.innerHTML = `<div class="alter-confirm"><div>${summary}</div><div class="alter-confirm-btns"><button class="alter-confirm-yes">${yes}</button><button class="alter-confirm-no">Cancel</button></div></div>`;
      const box = note.firstChild;
      note.scrollIntoView({ block: "nearest" });
      const done = (v) => {
        clearInterval(gone);
        if (box.isConnected) note.innerHTML = "";
        resolve(v);
      };
      const gone = setInterval(() => box.isConnected || done(false), 500);
      onAction(note.querySelector(".alter-confirm-yes"), "click", () => done(true));
      onAction(note.querySelector(".alter-confirm-no"), "click", () => done(false));
    });
  }

  function copiedFlash(btn) {
    btn.innerHTML = ICON_CHECK;
    setTimeout(() => (btn.innerHTML = ICON_COPY), 1500);
  }

  const botEvent = (j) => (j && j.event === "REQUEST_CHANGES" ? "REQUEST_CHANGES" : "COMMENT");

  return { onAction, RELOADED, botEvent, ICON_COPY, ICON_WRONG, feedbackBox, copiedFlash, escapeHtml, humanizeErr, mini, REVIEW_SYSTEM, COMMENT_VOICE, NO_DASH, reviewJson, resolveIds, REPLY_VOICE, FOLLOWUP_SYSTEM, REPLY_INTENT, followupParams, nearBottom, stickBottom, pinToBottom, send, askQueue, floating, foldSteps, ago, confirmIn };
})();
