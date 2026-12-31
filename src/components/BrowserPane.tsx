import { shortcutOf } from "../lib/shortcuts";
import ResizablePane from "./ResizablePane";
import PageFind from "./PageFind";
import PageDialog, { type PageQuestion } from "./PageDialog";
import PageChoices, { type Choices } from "./PageChoices";
import { IconExternal, IconPhone, IconPick, IconPlus, IconReload } from "./Icons";
import PanelClose from "./PanelClose";
import { useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { composing, useEscapeHold } from "../lib/escape";
import { usePickElement } from "../lib/pickElement";

interface Shot {
  target: string;
  tabs: { id: string; title: string; url: string; icon: string }[];
  url: string;
  title: string;
  image: string;
  streaming?: boolean;
  failed?: boolean;
  width: number;
  height: number;
}

const IconArrow = ({ back }: { back?: boolean }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
    <path d={back ? "M19 12H5m6-6-6 6 6 6" : "M5 12h14m-6-6 6 6-6 6"} />
  </svg>
);
const IconX = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);
const KEYS = new Set(["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "PageUp", "PageDown", "Home", "End"]);

const LOAD_ERRORS: [RegExp, string][] = [
  [/NAME_NOT_RESOLVED|ADDRESS_INVALID/, "This address was not found"],
  [/INTERNET_DISCONNECTED/, "This computer is offline"],
  [/CONNECTION_REFUSED|ADDRESS_UNREACHABLE/, "Nothing answered at this address. If it is a local site, check that its server is running."],
  [/TIMED_OUT/, "The site took too long to answer"],
  [/CERT_|SSL_/, "The secure connection to this site failed. If it is a local site, try the address with http://."],
  [/INVALID_AUTH_CREDENTIALS/, "This site asks for a user name and password, which this browser cannot ask for. Open it in your default browser."],
  [/ERR_ABORTED/, "This address did not open a page"],
];
const stoppedBrowser = (raw: string) => /not_running|underlying connection is closed/.test(raw);
const loadError = (raw: string) => LOAD_ERRORS.find(([code]) => code.test(raw))?.[1]
  ?? (raw.includes("net::") ? "This page could not be opened" : raw);

const Frame = ({ box, page: [width, height] }: { box: { name: string; x: number; y: number; width: number; height: number }; page: number[] }) => {
  const [left, top] = [Math.max(0, box.x), Math.max(0, box.y)];
  const share = (part: number, whole: number) => `${(part / whole) * 100}%`;
  return (
    <div aria-hidden className="pointer-events-none absolute border-2 border-[var(--link)] bg-[color-mix(in_srgb,var(--link)_18%,transparent)]"
      style={{ left: share(left, width), top: share(top, height), width: share(Math.min(width, box.x + box.width) - left, width), height: share(Math.min(height, box.y + box.height) - top, height) }}>
      <span className={`absolute -left-0.5 max-w-60 truncate rounded bg-[var(--modal)] px-1.5 py-0.5 font-mono text-xs text-[var(--txt)] shadow ${top > 24 ? "bottom-full mb-1" : "top-0"}`}>{box.name}</span>
    </div>
  );
};

const CRASHED = "This page stopped working. Reload it to go on.";
const PHONE = { width: 390, height: 844 };

const originOf = (url: string) => {
  try { return /^https?:/.test(url) ? new URL(url).origin : ""; } catch { return ""; }
};

type Download = { download: string; state: "inProgress" | "completed" | "canceled" };

type FilesAsked = { files: number; many: boolean };

export default function BrowserPane({ onClose, onAttach, first, agentUsed }: { onClose: () => void; onAttach: (files: File[]) => void; first: { current?: string }; agentUsed: { current: number } }) {
  const [shot, setShot] = useState<Shot | null>(null);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const asked = useRef(new Set<string>());
  const order = useRef<string[]>([]);
  const picked = useRef(false);
  const inOrder = (tabs: Shot["tabs"]) => {
    order.current = [...order.current.filter(id => tabs.some(t => t.id === id)), ...tabs.map(t => t.id).filter(id => !order.current.includes(id))];
    return [...tabs].sort((a, b) => order.current.indexOf(a.id) - order.current.indexOf(b.id));
  };
  useEffect(() => {
    for (const { icon } of shot?.tabs ?? []) {
      if (!icon || asked.current.has(icon)) continue;
      asked.current.add(icon);
      invoke<string>("pane_icon", { url: icon }).then(src => setIcons(all => ({ ...all, [icon]: src })), () => {});
    }
  }, [shot?.tabs]);
  const [state, setState] = useState<"loading" | "live" | "off" | "empty" | "error">("loading");
  const [error, setError] = useState("");
  const [download, setDownload] = useState<Download | null>(null);
  const downloadAt = useRef(0);
  const stayedAt = useRef(0);
  const actedAt = useRef(0);
  const choosing = useRef(false);
  const chooseFiles = async (target: string, { files, many }: FilesAsked) => {
    if (choosing.current || Date.now() - actedAt.current > 5000) return;
    choosing.current = true;
    try {
      const paths = [await open({ multiple: many }) ?? []].flat();
      if (paths.length) await invoke("pane_files", { target, node: files, paths });
      setActError(null);
    } catch (e) {
      setActError({ message: String(e) });
    }
    choosing.current = false;
    afterInput.current?.();
  };
  useEffect(() => {
    if (!download || download.state === "inProgress") return;
    const timer = window.setTimeout(() => setDownload(null), 10000);
    return () => window.clearTimeout(timer);
  }, [download]);
  const [actError, setActError] = useState<{ message: string; address?: string; load?: object; page?: string } | null>(null);
  const clearCrash = () => setActError(error => error?.message === CRASHED ? null : error);
  const addressRef = useRef<HTMLInputElement>(null);
  const closedTab = useRef("");
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState<{ target: string; url: string } | null>(null);
  const loadingNow = useRef(loading);
  const loaded = useRef<typeof loading>(null);
  const loadingHere = loading && loading.target === shot?.target ? loading : null;
  const [focused, setFocused] = useState(false);
  const [starting, setStarting] = useState(false);
  const afterInput = useRef<(() => void) | null>(null);
  const actions = useRef(Promise.resolve());
  const round = useRef(0);
  const restream = useRef<(() => void) | null>(null);
  const selected = useRef<string | null>(null);
  const newTab = useRef<string | null>(null);
  const opening = useRef<{ id: Promise<string | void>; sent?: boolean } | null>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  const [creating, setCreating] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const viewRef = useRef<HTMLDivElement>(null);
  const streaming = useRef("");
  const size = useRef<number[] | null>(null);
  const [phone, setPhone] = useState(false);
  const [phoneWidth, setPhoneWidth] = useState(PHONE.width);
  const phoneNow = useRef(phone);
  phoneNow.current = phone;
  const [finding, setFinding] = useState(0);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [question, setQuestion] = useState<PageQuestion | null>(null);

  const leaveNewTab = () => {
    if (!newTab.current) return;
    newTab.current = null;
    opening.current = null;
  };

  const showLoading = (next: typeof loading) => {
    loadingNow.current = next;
    setLoading(next);
  };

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
        const done = loaded.current;
        const view = viewRef.current;
        const s = await invoke<Shot>("pane_snapshot", { selected: target, ...(!phoneNow.current && { width: view?.clientWidth, height: view?.clientHeight }), scale: window.devicePixelRatio, image: !streaming.current });
        if (closed || target !== selected.current) return;
        if (target && target !== s.target) {
          selected.current = null;
          leaveNewTab();
          addressRef.current?.blur();
          setActError(null);
        }
        if (streaming.current === s.target && s.streaming === false) restream.current?.();
        setShot(s);
        if (!startingNow.current) first.current = undefined;
        const page = s.url + "\n" + s.title;
        setActError(error => {
          if (!error?.address || error.load !== done) return error;
          if (s.failed) return error.page === "" ? error : { ...error, page: "" };
          if (error.page === undefined) return { ...error, page };
          return error.page === page ? error : null;
        });
        if (done && loadingNow.current === done) showLoading(null);
        setState("live");
        setError("");
      } catch (e) {
        if (closed || pending) return;
        const msg = String(e);
        if (msg.includes("not_running")) {
          setShot(null);
          setState(Date.now() - agentUsed.current < 20000 ? "loading" : "off");
        }
        else if (msg.includes("no_open_tab")) {
          selected.current = null;
          setShot(null);
          setState("empty");
        }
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
    if (!editing) setAddress(!shot ? first.current ?? "" : loadingHere ? loadingHere.url : shot.url === "about:blank" ? "" : shot.url);
  }, [shot, editing, loadingHere]);

  const target = state === "live" ? shot?.target : undefined;
  useEffect(() => {
    if (shot?.image && imgRef.current) imgRef.current.src = `data:image/jpeg;base64,${shot.image}`;
  }, [shot?.image, target]);
  useEffect(() => {
    const view = viewRef.current;
    if (!target || !view) return;
    let closed = false;
    let timer: number | undefined;
    const start = () => {
      if (document.hidden) return;
      setPhoneWidth(Math.min(PHONE.width, view.clientWidth, Math.floor(view.clientHeight * PHONE.width / PHONE.height)));
      const page = phone ? PHONE : { width: view.clientWidth, height: view.clientHeight };
      const frames = new Channel<string | PageQuestion | Download | FilesAsked | { crashed: boolean } | null>();
      frames.onmessage = frame => {
        if (closed || !imgRef.current) return;
        if (frame && typeof frame === "object" && "download" in frame) {
          if (frame.state === "inProgress") downloadAt.current = Date.now();
          return setDownload(frame);
        }
        if (frame && typeof frame === "object" && "files" in frame) return void chooseFiles(target, frame);
        if (frame && typeof frame === "object" && "crashed" in frame) {
          if (frame.crashed) return setActError({ message: CRASHED });
          clearCrash();
          return restream.current?.();
        }
        if (typeof frame !== "string") {
          setQuestion(frame);
          if (!frame) restream.current?.();
          return;
        }
        streaming.current = target;
        imgRef.current.src = `data:image/jpeg;base64,${frame}`;
      };
      invoke<[number, number[]]>("pane_stream", { target, ...page, phone, scale: window.devicePixelRatio, frames })
        .then(([id, page]) => {
          if (closed || document.hidden) return void invoke("pane_stream_stop", { id }).catch(() => {});
          size.current = phone || !page[0] ? null : page;
          afterInput.current?.();
        })
        .catch(() => {});
    };
    start();
    restream.current = () => {
      streaming.current = "";
      start();
    };
    const resized = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(start, 150);
    });
    resized.observe(view);
    const shown = () => {
      if (!document.hidden) return start();
      clearCrash();
      setQuestion(null);
      setDownload(null);
      streaming.current = "";
      void invoke("pane_stream_stop").catch(() => {});
    };
    document.addEventListener("visibilitychange", shown);
    return () => {
      closed = true;
      document.removeEventListener("visibilitychange", shown);
      restream.current = null;
      streaming.current = "";
      size.current = null;
      setQuestion(null);
      setDownload(null);
      window.clearTimeout(timer);
      resized.disconnect();
      void invoke("pane_stream_stop").catch(() => {});
    };
  }, [target, phone]);
  useEffect(() => {
    setFinding(0);
    setChoices(null);
  }, [target, phone]);

  const openTab = shot?.tabs.find(tab => tab.id === shot.target);
  useEffect(() => {
    activeTab.current?.parentElement?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [openTab?.id, openTab?.title, openTab?.url]);
  useEffect(() => {
    if (shot && shot.target === newTab.current) {
      newTab.current = null;
      if (opening.current?.sent) focusPage();
      else addressRef.current?.focus();
      opening.current = null;
    }
  }, [shot?.target]);

  useEffect(() => {
    if (!closedTab.current || !shot || shot.tabs.some(tab => tab.id === closedTab.current)) return;
    closedTab.current = "";
    if (document.activeElement === document.body) activeTab.current?.focus();
  }, [shot]);

  const focusPage = () => viewRef.current?.querySelector<HTMLElement>("[tabindex]")?.focus({ preventScroll: true });

  const selectTab = (id: string) => {
    selected.current = id;
    actions.current = Promise.resolve();
    wheel.current = null;
    setActError(null);
    afterInput.current?.();
  };

  const closeTab = async (id: string) => {
    try {
      await invoke("pane_close_tab", { target: id });
      closedTab.current = id;
      if (selected.current === id) selected.current = null;
      afterInput.current?.();
    } catch (e) {
      setActError({ message: String(e) });
    }
  };

  const createTab = () => {
    setCreating(true);
    newTab.current = null;
    addressRef.current?.focus();
    setAddress("");
    const tab: NonNullable<typeof opening.current> = opening.current = { id: invoke<string>("pane_new_tab").then(id => {
      if (opening.current === tab) {
        newTab.current = id;
        selectTab(id);
      }
      return id;
    }).catch(e => {
      if (opening.current === tab) opening.current = null;
      setActError({ message: String(e) });
    }).finally(() => setCreating(false)) };
  };

  const showChoices = (list: unknown) => {
    if (list && typeof list === "object" && "options" in list) setChoices(list as Choices);
  };

  const settle = async () => {
    let done = false;
    const waited = actions.current.then(() => mouseIdle.current).then(() => { done = true; });
    await Promise.race([waited, new Promise(resolve => window.setTimeout(resolve, 3000))]);
    if (done) return;
    round.current++;
    actions.current = Promise.resolve();
  };

  const act = (cmd: string, args: Record<string, unknown> = {}) => {
    const from = round.current;
    const pending = actions.current.then(() => mouseIdle.current).then(async () => {
      if (from !== round.current) return;
      try {
        showChoices(await invoke(cmd, cmd.startsWith("pane_") ? { target: shot?.target, ...args } : args));
        setActError(null);
      } catch (e) {
        setActError(stoppedBrowser(String(e)) ? null : { message: String(e).replace(/^Error:\s*/, "") });
      }
    });
    actions.current = pending;
    return pending.then(() => {
      if (actions.current === pending) afterInput.current?.();
    });
  };

  const reload = () => settle().then(() => act("pane_navigate", { action: "reload" }));

  const openAddress = async (url: string, target = shot?.target) => {
    if (!target) return;
    const next = { target, url };
    showLoading(next);
    setActError(null);
    await settle();
    if (loadingNow.current !== next) return;
    const from = Date.now();
    let error = await invoke("pane_navigate", { target: next.target, action: "open", url }).then(() => "", e => String(e));
    if (error.includes("ERR_ABORTED")) {
      await new Promise(resolve => window.setTimeout(resolve, 200));
      if (downloadAt.current >= from || stayedAt.current >= from) error = "";
    }
    if (loadingNow.current !== next) return;
    if (stoppedBrowser(error)) {
      first.current = url;
      showLoading(null);
      setShot(null);
      setState("off");
      return;
    }
    if (error) setActError({ message: loadError(error.replace(/^Error:\s*/, "")), address: url, load: next });
    loaded.current = next;
    afterInput.current?.();
  };

  const startingNow = useRef(false);
  const wantsPage = useRef(false);
  useEffect(() => {
    const failed = state === "off" && !!actError;
    if (!wantsPage.current || starting || !(state === "live" || failed)) return;
    wantsPage.current = false;
    if (document.activeElement !== document.body) return;
    if (failed) addressRef.current?.focus();
    else focusPage();
  }, [state, starting, actError]);
  const start = async (byHand = false) => {
    if (startingNow.current) return;
    wantsPage.current = byHand;
    startingNow.current = true;
    setStarting(true);
    await act("agent_browser_open", { embedded: true });
    const url = first.current;
    if (url) try {
      const { tabs } = await invoke<Shot>("pane_snapshot", { selected: null, image: false });
      const open = tabs.find(tab => originOf(tab.url) && originOf(tab.url) === originOf(url));
      const blank = tabs.length === 1 && tabs[0].url === "about:blank" ? tabs[0].id : undefined;
      const id = open?.id ?? blank ?? await invoke<string>("pane_new_tab");
      first.current = undefined;
      selectTab(id);
      if (!open) void openAddress(url, id);
    } catch {}
    startingNow.current = false;
    setStarting(false);
  };
  useEffect(() => { if (first.current) void start(); }, []);

  const answer = (accept: boolean, text?: string) => {
    if (question?.kind === "beforeunload" && !accept) stayedAt.current = Date.now();
    void invoke("pane_answer", { target: shot?.target, accept, text }).catch(() => {});
    setQuestion(null);
    if (viewRef.current?.contains(document.activeElement)) focusPage();
  };

  const stopLoading = () => {
    if (!loadingHere) return;
    showLoading(null);
    void invoke("pane_navigate", { target: loadingHere.target, action: "stop" }).catch(() => {}).then(() => afterInput.current?.());
  };

  const point = (e: { clientX: number; clientY: number }) => {
    const r = imgRef.current?.getBoundingClientRect();
    const [width, height] = size.current ?? [shot?.width, shot?.height];
    if (!r?.width || !r.height || !width || !height) return null;
    return { x: ((e.clientX - r.left) / r.width) * width, y: ((e.clientY - r.top) / r.height) * height };
  };

  const picker = usePickElement(shot?.target, onAttach, message => setActError(message ? { message } : null));
  const picking = picker.active && state === "live";
  useEscapeHold(picking, () => picker.set(false));
  useEffect(() => { picker.clear(); }, [shot?.url]);
  useEffect(() => { picker.set(false); }, [shot?.target]);

  const mouseQueue = useRef<{ target: string; kind: "move" | "down" | "up"; x: number; y: number; buttons: number; clicks: number }[]>([]);
  const mouseBusy = useRef(false);
  const mouseIdle = useRef(Promise.resolve());
  const held = useRef(false);
  const cursorAt = useRef(0);
  const cursorBusy = useRef(false);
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
    let idle = () => {};
    mouseIdle.current = new Promise<void>(resolve => { idle = resolve; });
    while (queue.length) {
      const event = queue.shift()!;
      showChoices(await invoke("pane_mouse", event).catch(() => null));
      if (event.kind === "up") afterInput.current?.();
      if (event.kind === "move" && !event.buttons && !phoneNow.current && !cursorBusy.current && performance.now() - cursorAt.current > 80) {
        cursorAt.current = performance.now();
        cursorBusy.current = true;
        void invoke<string>("pane_cursor", { target: event.target, x: event.x, y: event.y }).catch(() => "").then(cursor => {
          cursorBusy.current = false;
          if (cursor && imgRef.current) imgRef.current.style.cursor = cursor;
        });
      }
    }
    mouseBusy.current = false;
    idle();
  };
  const lastPress = useRef({ at: 0, x: 0, y: 0, clicks: 0 });
  const press = (kind: "down" | "up", e: React.PointerEvent) => {
    const p = point(e);
    if (!p || e.button !== 0) return;
    actedAt.current = Date.now();
    if (kind === "down") {
      const last = lastPress.current;
      const again = e.timeStamp - last.at < 500 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 5;
      lastPress.current = { at: e.timeStamp, x: e.clientX, y: e.clientY, clicks: again ? last.clicks + 1 : 1 };
    }
    void mouse(kind, p.x, p.y, Math.max(1, lastPress.current.clicks));
  };

  const wheel = useRef<{ x: number; y: number; dx: number; dy: number; target: string } | null>(null);
  const scrolling = useRef(false);
  const scrolled = useRef(0);
  const scroll = async (x: number, y: number, dx: number, dy: number) => {
    if (!shot) return;
    const waiting = wheel.current?.target === shot.target ? wheel.current : null;
    wheel.current = { x, y, target: shot.target, dx: dx + (waiting?.dx ?? 0), dy: dy + (waiting?.dy ?? 0) };
    if (scrolling.current) return;
    scrolling.current = true;
    while (wheel.current) {
      const delta = wheel.current;
      wheel.current = null;
      await invoke("pane_scroll", delta).catch(() => {});
    }
    scrolling.current = false;
    window.clearTimeout(scrolled.current);
    scrolled.current = window.setTimeout(() => afterInput.current?.(), 250);
  };

  const onShortcut = (e: React.KeyboardEvent) => {
    const key = e.key.toLowerCase();
    if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || !["l", "r", "t", "w", "f"].includes(key)) return;
    e.preventDefault();
    if (state !== "live") return;
    if (key === "l") addressRef.current?.focus();
    else if (key === "r") loadingHere || void reload();
    else if (key === "t") createTab();
    else if (key === "f") setFinding(asked => asked + 1);
    else if (shot && shot.tabs.length > 1 && !opening.current) void closeTab(shot.target);
  };

  const onKey = async (e: React.KeyboardEvent) => {
    actedAt.current = Date.now();
    if ((e.key === "Tab" && (e.metaKey || e.ctrlKey)) || ["next", "previous"].includes(shortcutOf(e.nativeEvent)?.id ?? "")) return;
    if (loadingNow.current && loadingNow.current.target === shot?.target) {
      if (e.key === "Tab" || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      if (e.key === "Escape") stopLoading();
      return;
    }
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
    const command = e.metaKey || e.ctrlKey;
    const edit = command && !e.altKey && ["x", "z"].includes(e.key.toLowerCase()) ? e.key.toLowerCase() : "";
    if ((command && !edit && !KEYS.has(e.key)) || (e.shiftKey && e.key === "Tab")) return;
    if (edit || KEYS.has(e.key)) {
      e.preventDefault();
      const held = { shift: e.shiftKey, alt: e.altKey, command };
      if (edit === "x") {
        const text = await invoke<string>("pane_selection", { target: shot?.target, all: false }).catch(() => "");
        if (!text) return;
        void navigator.clipboard.writeText(text).catch(() => {});
      }
      void act("pane_key", { key: edit || e.key, held });
    } else if (e.key.length === 1) {
      e.preventDefault();
      void act("pane_type", { text: e.key });
    }
  };

  const lineError = (state === "live" || state === "empty") && !actError?.address && actError?.message;
  const nav = "flex [&_svg]:h-4 [&_svg]:w-4 h-7 w-7 items-center justify-center rounded-md text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] disabled:opacity-30";

  return (
    <ResizablePane name="browser" onKeyDown={onShortcut} className="browser-pane flex flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]">
      <div className="flex h-[var(--header-height)] shrink-0 items-center gap-1 border-b border-[var(--bd-soft)] px-2">
        <div role="group" aria-label="Browser tabs" className="flex min-w-0 flex-1 items-center gap-1">
          {state === "live" && shot && (
            <>
              <div className="flex min-w-0 gap-1 overflow-x-auto">
                {inOrder(shot.tabs).map(tab => {
                  const active = tab.id === shot.target;
                  const label = tab.url === "about:blank" ? "New tab" : tab.title || tab.url || "Untitled";
                  return (
                    <div
                      key={tab.id}
                      className={`group flex h-7 max-w-44 min-w-0 shrink-0 items-center rounded-md border text-xs hover:bg-[var(--panel-2)] ${active ? "border-[var(--bd)] bg-[var(--panel-2)] text-[var(--txt)]" : "border-transparent text-[var(--txt-dim)]"}`}
                    >
                      <button
                        ref={active ? activeTab : undefined}
                        aria-pressed={active}
                        title={tab.title ? `${tab.title} · ${tab.url}` : tab.url}
                        onClick={() => { opening.current = null; selectTab(tab.id); }}
                        className="flex h-full min-w-0 items-center gap-1.5 pl-2 pr-1"
                      >
                        {icons[tab.icon] && <img src={icons[tab.icon]} alt="" className="h-3.5 w-3.5 shrink-0 rounded-sm" />}
                        <span className="truncate">{label}</span>
                      </button>
                      {shot.tabs.length > 1 && (
                        <button
                          aria-label={`Close tab ${label}`}
                          title="Close tab"
                          onClick={() => void closeTab(tab.id)}
                          className={`mr-1 flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--txt-faint)] hover:bg-[var(--panel)] hover:text-[var(--txt)] [&_svg]:h-3 [&_svg]:w-3 ${active ? "" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
                        >
                          <IconX />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
              <button className={`${nav} shrink-0`} aria-label="Open new tab" title="Open new tab" disabled={creating} onClick={createTab}>
                <IconPlus />
              </button>
            </>
          )}
        </div>
        <PanelClose onClose={onClose} label="Close browser pane" hint="Close the browser. If a chat is still running, it closes when the chat is done." />
      </div>
      <div className="relative flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--bd-soft)] px-2 py-1.5">
        {loadingHere && <div role="progressbar" aria-label="Loading page" className="absolute inset-x-0 -bottom-px z-10 h-0.5 bg-[var(--txt-dim)] motion-safe:animate-pulse" />}
        <button className={nav} disabled={state !== "live" || !!loadingHere || !!question} onClick={() => void act("pane_navigate", { action: "back" })} title="Back" aria-label="Back">
          <IconArrow back />
        </button>
        <button className={nav} disabled={state !== "live" || !!loadingHere || !!question} onClick={() => void act("pane_navigate", { action: "forward" })} title="Forward" aria-label="Forward">
          <IconArrow />
        </button>
        <button className={nav} disabled={state !== "live"} onClick={() => loadingHere ? stopLoading() : void reload()} title={loadingHere ? "Stop loading" : "Reload"} aria-label={loadingHere ? "Stop loading" : "Reload"}>
          {loadingHere ? <IconX /> : <IconReload />}
        </button>
        <button className={`${nav} aria-pressed:bg-[var(--panel-2)] aria-pressed:text-[var(--txt)]`} disabled={state !== "live" || !!loadingHere || !!question || !shot || shot.url === "about:blank"} aria-pressed={picking}
          onClick={() => { setActError(null); picker.set(!picking); }} title="Point at a part of the page and add it to your message" aria-label="Point at an element">
          <IconPick />
        </button>
        <button className={`${nav} aria-pressed:bg-[var(--panel-2)] aria-pressed:text-[var(--txt)]`} disabled={state !== "live"} aria-pressed={phone}
          onClick={() => {
            if (imgRef.current) imgRef.current.style.cursor = "";
            setPhone(!phone);
          }} title="Show the page at phone size" aria-label="Phone size">
          <IconPhone />
        </button>
        <div className="relative ml-1 min-w-0 flex-[1_1_10rem]">
          <input
            ref={addressRef}
            value={address}
            disabled={starting || state !== "live" && state !== "off"}
            onFocus={(e) => {
              if (shot && !newTab.current) selected.current = shot.target;
              setEditing(true);
              e.target.select();
              picked.current = true;
            }}
            onMouseUp={(e) => {
              if (picked.current) e.preventDefault();
              picked.current = false;
            }}
            onBlur={() => setEditing(false)}
            onChange={(e) => {
              setAddress(e.target.value);
              if (state === "off") first.current = e.target.value.trim() || undefined;
            }}
            onKeyDown={(e) => {
              if (composing(e.nativeEvent)) return;
              if (e.key === "Escape") {
                e.preventDefault();
                if (state === "off") first.current = undefined;
                e.currentTarget.blur();
              } else if (e.key === "Enter" && address.trim() && state === "off") {
                first.current = address.trim();
                e.currentTarget.blur();
                void start(true);
              } else if (e.key === "Enter" && address.trim()) {
                const fresh = opening.current;
                if (!fresh) {
                  void openAddress(address);
                  return focusPage();
                }
                fresh.sent = true;
                void fresh.id.then(id => id && openAddress(address, id));
              }
            }}
            aria-label="Browser address"
            placeholder="Search or enter address"
            className={`h-7 w-full min-w-0 rounded-md bg-[var(--panel)] pl-8 pr-8 text-[0.8125rem] text-[var(--txt)] placeholder:text-[var(--txt-faint)] focus:outline-none focus:ring-1 focus:ring-[var(--txt-faint)] ${editing ? "" : "truncate text-center"}`}
          />
          <button
            disabled={!shot || !/^https?:/.test(shot.url)}
            onClick={() => shot && void act("open_external", { url: shot.url })}
            className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)] disabled:opacity-40 [&_svg]:h-3.5 [&_svg]:w-3.5"
            aria-label="Open in browser"
            title="Open this page in your default browser. The agent keeps using its own browser."
          >
            <IconExternal />
          </button>
        </div>
        {finding > 0 && target && <PageFind key={target} target={target} asked={finding} onFound={() => afterInput.current?.()} onClose={() => {
          setFinding(0);
          focusPage();
        }} />}
      </div>
      <div ref={viewRef} className="relative min-h-0 flex-1 overflow-auto bg-[var(--panel)]">
        {state === "live" && shot && (
          <div
            key={shot.target}
            aria-label="Interactive browser page"
            tabIndex={0}
            onFocus={() => { leaveNewTab(); selected.current = shot.target; setFocused(true); }}
            onBlur={() => setFocused(false)}
            onKeyDown={(e) => void onKey(e)}
            onWheel={(e) => {
              const p = point(e);
              picker.clear();
              if (choices) focusPage();
              const step = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? shot.height : 1;
              if (p) void scroll(p.x, p.y, e.deltaX * step, e.deltaY * step);
            }}
            style={phone ? { width: phoneWidth } : undefined}
            className={`relative outline-none ${phone ? "mx-auto" : ""} ${focused ? "ring-1 ring-inset ring-[var(--txt-faint)]" : ""}`}
          >
            <img
              ref={imgRef}
              alt=""
              aria-label={shot.title || "Agent browser"}
              draggable={false}
              onPointerDown={(e) => {
                if (picking) return e.preventDefault();
                e.currentTarget.parentElement?.focus({ preventScroll: true });
                e.currentTarget.setPointerCapture(e.pointerId);
                press("down", e);
              }}
              onPointerMove={(e) => {
                const p = point(e);
                if (picking) return void (p && picker.point(p));
                if (p) void mouse("move", p.x, p.y);
              }}
              onPointerUp={(e) => { if (!picking) press("up", e); }}
              onClick={(e) => {
                const p = picking && point(e);
                if (p) void picker.take(p);
              }}
              onPointerLeave={() => { if (picking) picker.clear(); }}
              className={`block w-full cursor-default select-none ${picking ? "!cursor-crosshair" : ""}`}
            />
            {choices && (
              <PageChoices list={choices} page={size.current ?? [shot.width, shot.height]}
                onPick={value => void act("pane_choose", { index: Number(value), label: choices.options.find(option => option.value === value)?.label })}
                onClose={() => {
                  setChoices(null);
                  if (viewRef.current?.contains(document.activeElement)) focusPage();
                }} />
            )}
            {picking && picker.found && <Frame box={picker.found} page={size.current ?? [shot.width, shot.height]} />}
          </div>
        )}
        {state === "live" && question && (
          <PageDialog key={JSON.stringify(question)} question={question} from={originOf(question.url).replace(/^https?:\/\/(www\.)?/, "")}
            focus={document.activeElement === document.body || !!viewRef.current?.contains(document.activeElement)} onAnswer={answer} />
        )}
        {state === "live" && actError?.address && (
          <div role="alert" className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[var(--bg)] p-8 text-center">
            <p className="max-w-xs text-sm text-[var(--txt)]">{actError.message}</p>
            <p className="max-w-xs text-[0.8125rem] text-[var(--txt-faint)] [overflow-wrap:anywhere]">{actError.address}</p>
            <button
              className="rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-1.5 text-sm text-[var(--txt)] hover:bg-[var(--panel-2)]"
              onClick={() => {
                addressRef.current?.focus();
                setAddress(actError.address!);
                setActError(null);
              }}
            >
              Edit address
            </button>
          </div>
        )}
        {state === "loading" && <p className="p-6 text-center text-sm text-[var(--txt-faint)]">Connecting to the agent browser…</p>}
        {state === "off" && (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-sm text-[var(--txt)]">The agent browser is not running</p>
            <p className="max-w-xs text-sm text-[var(--txt-faint)]">Start browsing here, or ask Alter to open a site in chat.</p>
            <button
              disabled={starting}
              onClick={() => void start(true)}
              className="rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-1.5 text-sm text-[var(--txt)] hover:bg-[var(--panel-2)] disabled:opacity-40"
            >
              {starting ? "Starting…" : "Start browser"}
            </button>
            {actError && <p role="alert" className="max-w-xs text-[0.8125rem] text-[var(--danger)]">{actError.message}</p>}
          </div>
        )}
        {state === "empty" && (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-sm text-[var(--txt)]">No page is open</p>
            <button disabled={creating} onClick={createTab} className="rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-1.5 text-sm text-[var(--txt)] hover:bg-[var(--panel-2)] disabled:opacity-40">
              New tab
            </button>
          </div>
        )}
        {state === "error" && (
          <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
            <p className="text-sm text-[var(--txt)]">Alter lost its link to the agent browser</p>
            <p className="max-w-xs break-words text-[0.8125rem] text-[var(--txt-faint)]">{actError?.message ?? error}</p>
            <button
              disabled={starting}
              onClick={() => void start(true)}
              className="rounded-lg border border-[var(--bd)] bg-[var(--panel)] px-3 py-1.5 text-sm text-[var(--txt)] hover:bg-[var(--panel-2)] disabled:opacity-40"
            >
              {starting ? "Starting…" : "Try again"}
            </button>
          </div>
        )}
      </div>
      <p className={`shrink-0 border-t border-[var(--bd-soft)] px-3 py-1.5 text-xs [overflow-wrap:anywhere] ${lineError ? "text-[var(--danger)]" : "text-[var(--txt-faint)]"}`}>
        {lineError || (download ? `${{ inProgress: "Downloading", completed: "Downloaded", canceled: "Download stopped:" }[download.state]} ${download.download}` : picking ? "Click a part of the page to add it to your message. Escape stops." : state === "live" && phone ? "Phone size, 390 × 844. Reload if the site has a separate phone version." : state === "live" ? "Click the page to type, select or scroll. Shift + Tab returns to the toolbar." : "Live view of the agent browser.")}
      </p>
    </ResizablePane>
  );
}
