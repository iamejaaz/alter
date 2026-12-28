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

  const NO_DASH =
    "Never use a dash as punctuation: no em dash, no en dash, no spaced hyphen joining two clauses. It reads as machine-written. Start a new sentence, or use a comma or a colon instead. A hyphen inside a compound word (well-known, re-run, read-only) is fine, and dashes already in the user's own text stay as they are.";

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
      note.innerHTML = `<div class="alter-confirm"><div>${summary}</div><div class="alter-confirm-btns"><button class="alter-confirm-yes"></button><button class="alter-confirm-no">Cancel</button></div></div>`;
      const box = note.firstChild;
      note.querySelector(".alter-confirm-yes").textContent = yes;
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

  return { onAction, RELOADED, ICON_COPY, ICON_WRONG, feedbackBox, copiedFlash, escapeHtml, humanizeErr, mini, NO_DASH, nearBottom, stickBottom, pinToBottom, send, askQueue, floating, foldSteps, ago, confirmIn };
})();
