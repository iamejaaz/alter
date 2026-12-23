import ResizablePane from "./ResizablePane";
import { IconChevronRight, IconPlus, IconReload } from "./Icons";
import PanelClose from "./PanelClose";
import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";

interface Shot {
  target: string;
  tabs: { id: string; title: string; url: string }[];
  url: string;
  title: string;
  image: string;
  width: number;
  height: number;
}

const KEYS = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "PageUp", "PageDown", "Home", "End"]);

export default function BrowserPane({ onClose }: { onClose: () => void }) {
  const [shot, setShot] = useState<Shot | null>(null);
  const [state, setState] = useState<"loading" | "live" | "off" | "error">("loading");
  const [error, setError] = useState("");
  const [actError, setActError] = useState<{ message: string; address?: string } | null>(null);
  const addressRef = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState(false);
  const [focused, setFocused] = useState(false);
  const [starting, setStarting] = useState(false);
  const afterInput = useRef<(() => void) | null>(null);
  const actions = useRef(Promise.resolve());
  const selected = useRef<string | null>(null);
  const newTab = useRef<string | null>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  const [creating, setCreating] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const streaming = useRef("");
  const size = useRef<number[] | null>(null);

  useEffect(() => {
    let timer: number | undefined;
    let busy = false;
    let pending = false;
    let closed = false;
    let activeUntil = 0;

    const refresh = async () => {
      window.clearTimeout(timer);
      if (closed || document.hidden) return;
      if (busy) {
        pending = true;
        return;
      }
      busy = true;
      try {
        const target = selected.current;
        const view = viewRef.current;
        const s = await invoke<Shot>("pane_snapshot", { selected: target, width: view?.clientWidth, height: view?.clientHeight, scale: window.devicePixelRatio, image: !streaming.current });
        if (closed || target !== selected.current) return;
        if (target && target !== s.target) {
          selected.current = null;
          newTab.current = null;
          addressRef.current?.blur();
          setActError(null);
        }
        setShot(s);
        setState("live");
        setError("");
      } catch (e) {
        if (closed || pending) return;
        const msg = String(e);
        if (msg.includes("not_running")) setState("off");
        else {
          setState("error");
          setError(msg);
        }
      } finally {
        busy = false;
        if (!closed && !document.hidden) {
          const delay = pending ? 0 : performance.now() < activeUntil ? 100 : 1000;
          pending = false;
          timer = window.setTimeout(refresh, delay);
        }
      }
    };

    afterInput.current = () => {
      activeUntil = performance.now() + 1000;
      void refresh();
    };
    document.addEventListener("visibilitychange", refresh);
    void refresh();
    return () => {
      closed = true;
      afterInput.current = null;
      document.removeEventListener("visibilitychange", refresh);
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    if (!editing && shot) setAddress(shot.url === "about:blank" ? "" : shot.url);
  }, [shot, editing]);

  const target = state === "live" ? shot?.target : undefined;
  useEffect(() => {
    const view = viewRef.current;
    if (!target || !view) return;
    let closed = false;
    let timer: number | undefined;
    const start = () => {
      const frames = new Channel<string>();
      frames.onmessage = frame => {
        if (closed || !imgRef.current) return;
        streaming.current = target;
        imgRef.current.src = `data:image/jpeg;base64,${frame}`;
      };
      invoke<number[]>("pane_stream", { target, width: view.clientWidth, height: view.clientHeight, scale: window.devicePixelRatio, frames })
        .then(page => { if (!closed) size.current = page; })
        .catch(() => {});
    };
    start();
    const resized = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(start, 150);
    });
    resized.observe(view);
    return () => {
      closed = true;
      streaming.current = "";
      size.current = null;
      window.clearTimeout(timer);
      resized.disconnect();
      void invoke("pane_stream_stop").catch(() => {});
    };
  }, [target]);

  useEffect(() => {
    activeTab.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
    if (shot && shot.target === newTab.current) {
      newTab.current = null;
      addressRef.current?.focus();
    }
  }, [shot?.target]);

  const selectTab = (id: string) => {
    selected.current = id;
    wheel.current = null;
    setActError(null);
    afterInput.current?.();
  };

  const createTab = async () => {
    setCreating(true);
    try {
      const id = await invoke<string>("pane_new_tab");
      newTab.current = id;
      selectTab(id);
    } catch (e) {
      setActError({ message: String(e) });
    } finally {
      setCreating(false);
    }
  };

  const act = (cmd: string, args: Record<string, unknown> = {}) => {
    const pending = actions.current.then(async () => {
      try {
        await invoke(cmd, cmd.startsWith("pane_") ? { target: shot?.target, ...args } : args);
        setActError(null);
      } catch (e) {
        setActError({
          message: String(e).replace(/^Error:\s*/, ""),
          address: cmd === "pane_navigate" && args.action === "open" && typeof args.url === "string" ? args.url : undefined,
        });
      }
    });
    actions.current = pending;
    return pending.then(() => {
      if (actions.current === pending) afterInput.current?.();
    });
  };

  const point = (e: { clientX: number; clientY: number }) => {
    const r = imgRef.current?.getBoundingClientRect();
    const [width, height] = size.current ?? [shot?.width, shot?.height];
    if (!r?.width || !r.height || !width || !height) return null;
    return { x: ((e.clientX - r.left) / r.width) * width, y: ((e.clientY - r.top) / r.height) * height };
  };

  const mouseQueue = useRef<{ target: string; kind: "move" | "down" | "up"; x: number; y: number; buttons: number; clicks: number }[]>([]);
  const mouseBusy = useRef(false);
  const held = useRef(false);
  const cursorAt = useRef(0);
  const mouse = async (kind: "move" | "down" | "up", x: number, y: number, clicks = 0) => {
    const target = shot?.target;
    if (!target) return;
    if (kind !== "move") held.current = kind === "down";
    const next = { target, kind, x, y, buttons: held.current ? 1 : 0, clicks };
    const queue = mouseQueue.current;
    if (kind === "move" && queue[queue.length - 1]?.kind === "move") queue[queue.length - 1] = next;
    else queue.push(next);
    if (mouseBusy.current) return;
    mouseBusy.current = true;
    while (queue.length) {
      const event = queue.shift()!;
      await invoke("pane_mouse", event).catch(() => {});
      if (event.kind === "up") afterInput.current?.();
      if (event.kind === "move" && !event.buttons && performance.now() - cursorAt.current > 80) {
        cursorAt.current = performance.now();
        const cursor = await invoke<string>("pane_cursor", { target: event.target, x: event.x, y: event.y }).catch(() => "");
        if (cursor && imgRef.current) imgRef.current.style.cursor = cursor;
      }
    }
    mouseBusy.current = false;
  };
  const press = (kind: "down" | "up", e: React.PointerEvent) => {
    const p = point(e);
    if (p && e.button === 0) void mouse(kind, p.x, p.y, Math.max(1, e.detail));
  };

  const wheel = useRef<{ x: number; y: number; dy: number; target: string } | null>(null);
  const scrolling = useRef(false);
  const scroll = async (x: number, y: number, dy: number) => {
    if (!shot) return;
    wheel.current = { x, y, target: shot.target, dy: dy + (wheel.current?.target === shot.target ? wheel.current.dy : 0) };
    if (scrolling.current) return;
    scrolling.current = true;
    while (wheel.current) {
      const delta = wheel.current;
      wheel.current = null;
      await act("pane_scroll", delta);
    }
    scrolling.current = false;
  };

  const onKey = async (e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && ["c", "a"].includes(e.key.toLowerCase())) {
      e.preventDefault();
      const all = e.key.toLowerCase() === "a";
      const text = await invoke<string>("pane_selection", { target: shot?.target, all }).catch(() => "");
      if (text) void navigator.clipboard.writeText(text).catch(() => {});
      if (all) afterInput.current?.();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "v") {
      e.preventDefault();
      const text = await navigator.clipboard.readText().catch(() => "");
      if (text) void act("pane_type", { text });
      return;
    }
    if (e.metaKey || e.ctrlKey || (e.shiftKey && e.key === "Tab")) return;
    if (KEYS.has(e.key)) {
      e.preventDefault();
      void act("pane_key", { key: e.key });
    } else if (e.key.length === 1) {
      e.preventDefault();
      void act("pane_type", { text: e.key });
    }
  };

  const nav = "flex [&_svg]:h-4 [&_svg]:w-4 h-7 w-7 items-center justify-center rounded-md text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] disabled:opacity-30";

  return (
    <ResizablePane name="browser" className="browser-pane flex flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]">
      <div className="browser-controls flex h-[var(--header-height)] shrink-0 items-center gap-1 border-b border-[var(--bd-soft)] px-2">
        <button className={nav} disabled={state !== "live"} onClick={() => void act("pane_navigate", { action: "back" })} title="Back" aria-label="Back">
          <span className="rotate-180"><IconChevronRight /></span>
        </button>
        <button className={nav} disabled={state !== "live"} onClick={() => void act("pane_navigate", { action: "forward" })} title="Forward" aria-label="Forward">
          <IconChevronRight />
        </button>
        <button className={nav} disabled={state !== "live"} onClick={() => void act("pane_navigate", { action: "reload" })} title="Reload" aria-label="Reload">
          <IconReload />
        </button>
        <input
          ref={addressRef}
          value={address}
          disabled={state !== "live"}
          onFocus={(e) => {
            if (shot) selected.current = shot.target;
            setEditing(true);
            e.target.select();
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              e.currentTarget.blur();
            } else if (e.key === "Enter" && address.trim()) {
              void act("pane_navigate", { action: "open", url: address });
              (e.target as HTMLInputElement).blur();
            }
          }}
          aria-label="Browser address"
          placeholder="Search or enter address"
          className="mx-1 h-7 min-w-0 flex-1 rounded-md border border-[var(--bd)] bg-[var(--input)] px-2 text-[0.8125rem] text-[var(--txt)] focus:border-[var(--txt-faint)] focus:outline-none"
        />
        <button
          disabled={!shot || !/^https?:/.test(shot.url)}
          onClick={() => shot && void act("open_external", { url: shot.url })}
          className="h-7 rounded-md px-2 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] disabled:opacity-50"
          aria-label="Open in browser"
          title="Open this page in your default browser. The agent keeps using its own browser."
        >
          Open<span className="browser-destination"> in browser</span>
        </button>
        <PanelClose onClose={onClose} label="Close browser pane" hint="Close the browser. If a chat is still running, it closes when the chat is done." />
      </div>
      {state === "live" && shot && (
        <div role="group" aria-label="Browser tabs" className="flex shrink-0 items-center gap-1 border-b border-[var(--bd-soft)] px-2 py-1">
          <div className="flex min-w-0 gap-1 overflow-x-auto">
            {shot.tabs.map(tab => {
              const active = tab.id === shot.target;
              const label = tab.url === "about:blank" ? "New tab" : tab.title || tab.url || "Untitled";
              return (
                <button
                  key={tab.id}
                  ref={active ? activeTab : undefined}
                  aria-pressed={active}
                  title={tab.url}
                  onClick={() => selectTab(tab.id)}
                  className={`h-7 max-w-40 shrink-0 truncate rounded-md px-2 text-xs hover:bg-[var(--panel-2)] ${active ? "bg-[var(--panel-2)] text-[var(--txt)]" : "text-[var(--txt-dim)]"}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <button className={`${nav} shrink-0`} aria-label="Open new tab" title="Open new tab" disabled={creating} onClick={() => void createTab()}>
            <IconPlus />
          </button>
        </div>
      )}
      <div ref={viewRef} className="relative min-h-0 flex-1 overflow-auto bg-[var(--panel)]">
        {state === "live" && shot && (
          <div
            key={shot.target}
            aria-label="Interactive browser page"
            tabIndex={0}
            onFocus={() => { selected.current = shot.target; setFocused(true); }}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => void onKey(e)}
            onWheel={(e) => {
              const p = point(e);
              if (p) void scroll(p.x, p.y, e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? shot.height : 1));
            }}
            className={`outline-none ${focused ? "ring-1 ring-inset ring-[var(--txt-faint)]" : ""}`}
          >
            <img
              ref={imgRef}
              src={`data:image/jpeg;base64,${shot.image}`}
              alt={shot.title || "Agent browser"}
              draggable={false}
              onPointerDown={(e) => {
                e.currentTarget.parentElement?.focus({ preventScroll: true });
                e.currentTarget.setPointerCapture(e.pointerId);
                press("down", e);
              }}
              onPointerMove={(e) => {
                const p = point(e);
                if (p) void mouse("move", p.x, p.y);
              }}
              onPointerUp={(e) => press("up", e)}
              className="block w-full cursor-default select-none"
            />
          </div>
        )}
        {state === "loading" && <p className="p-6 text-center text-sm text-[var(--txt-faint)]">Connecting to the agent browser…</p>}
        {state === "off" && (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-sm text-[var(--txt)]">The agent browser is not running</p>
            <p className="max-w-xs text-sm text-[var(--txt-faint)]">Start browsing here, or ask Alter to open a site in chat.</p>
            <button
              disabled={starting}
              onClick={async () => {
                setStarting(true);
                await act("agent_browser_open", { embedded: true });
                setStarting(false);
              }}
              className="rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-1.5 text-sm text-[var(--txt)] hover:bg-[var(--panel-2)] disabled:opacity-40"
            >
              {starting ? "Starting…" : "Start browser"}
            </button>
          </div>
        )}
        {state === "error" && <p className="p-6 text-center text-sm text-[var(--danger)]">{error}</p>}
      </div>
      <p className={`shrink-0 border-t border-[var(--bd-soft)] px-3 py-1.5 text-xs ${actError ? "text-[var(--danger)]" : "text-[var(--txt-faint)]"}`}>
        {actError?.message || (state === "live" ? "Click the page to type, select or scroll. Shift + Tab returns to the toolbar." : "Live view of the agent browser.")}
        {actError?.address && state === "live" && (
          <button
            className="ml-2 text-[var(--txt)] underline"
            onClick={() => {
              addressRef.current?.focus();
              setAddress(actError.address!);
              setActError(null);
            }}
          >
            Edit address
          </button>
        )}
      </p>
    </ResizablePane>
  );
}
