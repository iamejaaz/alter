import { MutableRefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { IconCheck, IconChevronRight, IconMic } from "./Icons";
import { IS_MAC, IS_WINDOWS } from "../lib/store";
import { DictationAudio, dictationWords, speechRate } from "../lib/dictation";
import { shortcutLabel, useShortcuts } from "../lib/shortcuts";
import { focusNear } from "../lib/focusNear";
import PanelClose from "./PanelClose";

type State = "starting" | "idle" | "recording" | "working";

let sessions = Date.now();

interface Props {
  onInterim: (text: string) => void;
  onText: (text: string) => void;
  onLeave: (text: string) => void;
  onLate: (text: string) => void;
  away: boolean;
  stopRef: MutableRefObject<(() => void) | null>;
  toggleRef: MutableRefObject<(() => void) | null>;
  onListening: (mic: "" | "recording" | "working") => void;
  words?: string;
  language?: string;
  focusMessage: () => void;
}

export default function MicButton({ onInterim, onText, onLeave, onLate, away, stopRef, toggleRef, onListening, words, language, focusMessage }: Props) {
  const [state, setState] = useState<State>("idle");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>(() => {
    try {
      return localStorage.getItem("alter.micDevice") ?? "";
    } catch {
      return "";
    }
  });
  const [menu, setMenu] = useState(false);
  const [problem, setProblem] = useState<{ text: string; pane?: "microphone" | "speech" } | null>(null);
  const session = useRef(0);
  const left = useRef(0);
  const audio = useRef<{ stream: MediaStream; ctx?: AudioContext; recording?: DictationAudio; request?: { words: string[]; language?: string } } | null>(null);
  const latest = useRef("");
  const before = useRef("");
  const began = useRef(0);
  const settle = useRef<number | null>(null);

  const loadDevices = async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === "audioinput" && d.deviceId !== "default"));
    } catch {
      setDevices([]);
    }
  };
  useEffect(() => {
    void loadDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", loadDevices);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", loadDevices);
  }, []);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.target !== document.body) focusNear(e.target as Element)();
      setMenu(false);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu]);

  const commit = () => {
    if (settle.current) window.clearTimeout(settle.current);
    settle.current = null;
    session.current = 0;
    const text = latest.current.trim();
    latest.current = "";
    onInterim("");
    if (text) onText(text);
    setState("idle");
  };

  useEffect(() => {
    if (!IS_MAC) return;
    let un: (() => void) | undefined;
    let gone = false;
    void listen<{ session: number; text?: string; final: boolean; error?: string; nothing?: boolean }>("alter://dictation", (e) => {
      const p = e.payload;
      if (gone || p.session !== session.current) return;
      if (p.text) latest.current = [before.current, p.text].filter(Boolean).join(" ");
      if (!p.final && !p.error) return onInterim(latest.current);
      const alone = !!audio.current && !!began.current;
      if (alone && latest.current !== before.current && Date.now() - began.current >= 5000) return void resume();
      if (alone) return end(p.error);
      const words = latest.current;
      release();
      commit();
      if (p.error && !p.nothing && !words) setProblem({ text: p.error });
    }).then((u) => (gone ? u() : (un = u)));
    return () => {
      gone = true;
      un?.();
    };
  }, []);

  const release = () => {
    const a = audio.current;
    audio.current = null;
    a?.stream.getTracks().forEach((t) => t.stop());
    if (a?.ctx) void a.ctx.close().catch(() => {});
  };

  const end = (reason?: string) => {
    const words = latest.current;
    release();
    commit();
    setProblem({ text: ["Dictation stopped.", words && "Your words are in the box.", reason].filter(Boolean).join(" ") });
  };

  const resume = async () => {
    const live = audio.current!;
    const id = (session.current = ++sessions);
    before.current = latest.current;
    began.current = Date.now();
    onInterim(latest.current);
    try {
      await invoke("dictation_start", { session: id, sampleRate: live.ctx!.sampleRate, ...live.request });
      if (session.current === id && audio.current === live) return;
      void invoke("dictation_stop", { session: id, cancel: true });
      if (session.current === id) commit();
    } catch (e) {
      if (session.current !== id) return;
      if (audio.current === live) end(e instanceof Error ? e.message : String(e));
      else commit();
    }
  };

  const stop = () => {
    const current = audio.current;
    if (!current) return;
    release();
    setState("working");
    const recording = current.recording;
    if (recording) {
      const id = session.current;
      const finish = async () => {
        try {
          const text = await invoke<string>("transcribe_dictation", recording.wav());
          if (text && left.current === id) onLate(text);
          else if (text && session.current === id) onText(text);
        } catch (e) {
          if (session.current === id) setProblem({ text: e instanceof Error ? e.message : String(e) });
        } finally {
          if (session.current === id) setState("idle");
        }
      };
      void finish();
    } else {
      void invoke("dictation_stop", { session: session.current, cancel: false });
      settle.current = window.setTimeout(commit, 4000);
    }
  };

  const start = async () => {
    const id = (session.current = ++sessions);
    release();
    began.current = 0;
    latest.current = before.current = "";
    setProblem(null);
    setState("starting");
    try {
      if (!IS_MAC) await invoke("dictation_start", { session: id, sampleRate: speechRate, words: dictationWords(words) });
      if (session.current !== id) return;
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone capture is unavailable in this webview. Check system microphone permissions.");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true });
      if (session.current !== id) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      audio.current = { stream };
      void loadDevices();
      const ctx = new AudioContext(IS_MAC ? undefined : { sampleRate: speechRate });
      audio.current.ctx = ctx;
      const abandon = () => {
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => {});
        if (audio.current?.stream === stream) audio.current = null;
      };
      if (ctx.state === "suspended") await ctx.resume();
      if (session.current !== id) return abandon();
      if (IS_MAC) {
        const request = (audio.current.request = { words: dictationWords(words), language });
        await invoke("dictation_start", { session: id, sampleRate: ctx.sampleRate, ...request });
        if (session.current !== id) {
          abandon();
          void invoke("dictation_stop", { session: id, cancel: true });
          return;
        }
      } else if (ctx.sampleRate !== speechRate) {
        throw new Error("This microphone does not support 16 kHz recording.");
      }
      const recording = IS_MAC ? undefined : new DictationAudio();
      audio.current.recording = recording;
      const source = ctx.createMediaStreamSource(stream);
      const proc = ctx.createScriptProcessor(IS_MAC ? 4096 : 1024, 1, 1);
      proc.onaudioprocess = (e) => {
        if (audio.current?.ctx !== ctx) return;
        const samples = e.inputBuffer.getChannelData(0);
        if (!recording) void invoke("dictation_feed", { session: session.current, samples: Array.from(samples) });
        else if (recording.add(samples)) stop();
      };
      for (const track of stream.getAudioTracks()) {
        track.onended = () => { if (audio.current?.ctx === ctx) stop(); };
      }
      source.connect(proc);
      proc.connect(ctx.destination);
      began.current = Date.now();
      setState("recording");
      focusMessage();
    } catch (e) {
      if (session.current !== id) return;
      release();
      setState("idle");
      const name = (e as { name?: string })?.name;
      if (name === "NotAllowedError" || name === "SecurityError") {
        setProblem(IS_MAC ? { text: "Alter can't use the microphone.", pane: "microphone" } : {
          text: IS_WINDOWS
            ? "Allow desktop apps to use your microphone in Windows Settings under Privacy → Microphone, then try again."
            : "Allow microphone access for Alter in system privacy settings and check your sound input, then try again.",
        });
      } else if (name === "OverconstrainedError" || name === "NotFoundError") {
        setProblem({ text: "That microphone isn't connected. Pick another one." });
      } else {
        const msg = e instanceof Error ? e.message : String(e);
        setProblem(msg.includes("SPEECH_DENIED") ? { text: "Alter needs Speech Recognition to turn your voice into text.", pane: "speech" } : { text: msg });
      }
    }
  };

  const cancel = () => {
    if (state === "working" && IS_MAC) {
      void invoke("dictation_stop", { session: session.current, cancel: true });
      return commit();
    }
    session.current = 0;
    release();
    setState("idle");
  };

  stopRef.current = state === "idle" ? null : state === "recording" ? stop : state === "working" ? () => {} : () => {
    cancel();
    stopRef.current = null;
  };
  useEffect(() => {
    onListening(state === "recording" || state === "working" ? state : "");
    return () => onListening("");
  }, [state]);
  useEffect(() => {
    if (state === "idle") return;
    const onKey = (e: KeyboardEvent) => {
      const escape = e.key === "Escape";
      if ((!escape && e.key !== "Enter") || e.shiftKey || e.isComposing || e.keyCode === 229 || !(e.target instanceof HTMLTextAreaElement) || !e.target.closest(".chat-composer")) return;
      if (state === "starting" && !escape) return stopRef.current?.();
      e.preventDefault();
      e.stopPropagation();
      if (escape) toggleRef.current?.();
      else stopRef.current?.();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [state]);

  useLayoutEffect(
    () => () => {
      const text = latest.current.trim();
      latest.current = "";
      if (text) onLeave(text);
      toggleRef.current = null;
      if (settle.current) window.clearTimeout(settle.current);
      release();
      if (IS_MAC) {
        onInterim("");
        if (session.current) void invoke("dictation_stop", { session: session.current, cancel: true });
      }
      left.current = session.current;
      session.current = 0;
    },
    []
  );

  const toggle = () => {
    if (state === "recording") stop();
    else if (state === "idle") void start();
    else if (state === "starting" || IS_MAC) cancel();
  };
  toggleRef.current = toggle;
  useEffect(() => {
    if (away && (state === "recording" || state === "starting")) toggle();
  }, [away, state]);

  const choose = (id: string) => {
    setDeviceId(id);
    try {
      localStorage.setItem("alter.micDevice", id);
    } catch {}
    setMenu(false);
  };

  useShortcuts();
  const keys = shortcutLabel("dictate");
  const label = state === "starting" ? "Cancel dictation" : state === "recording" ? "Stop dictation" : state === "working" ? "Finishing" : "Dictate";

  return (
    <div className="flex shrink-0 items-center">
      <button
        onClick={(e) => {
          if (state !== "working") toggle();
          else if (e.detail < 2) cancel();
        }}
        className={`flex h-8 w-8 items-center justify-center rounded-md transition-colors ${
          state === "recording"
            ? "animate-pulse bg-red-500/15 text-[var(--danger)]"
            : "text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
        }`}
        title={keys && (state === "idle" || state === "recording") ? `${label} (${keys})` : state === "working" ? `Finishing. Click to ${IS_MAC ? "stop waiting" : "cancel"}` : label}
        aria-label={label}
        aria-pressed={state === "recording"}
      >
        {state === "starting" || state === "working"
          ? <span aria-hidden="true" className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
          : <IconMic />}
      </button>
      {(deviceId || devices.length > 1) && state === "idle" && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            setMenu((v) => !v);
          }}
          className="composer-microphones flex h-8 w-6 items-center justify-center rounded-md text-xs text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
          title="Choose microphone"
          aria-label="Choose microphone"
          aria-expanded={menu}
        >
          <span aria-hidden="true" className="rotate-90"><IconChevronRight /></span>
        </button>
      )}
      {menu && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute bottom-full right-0 z-30 mb-2 w-72 max-w-full max-h-[55vh] overflow-y-auto overscroll-contain rounded-xl border border-[var(--bd)] bg-[var(--modal)] p-1 text-[0.8125rem] shadow-xl"
        >
          {[{ deviceId: "", label: "System default" }, ...devices.map((d) => ({ deviceId: d.deviceId, label: d.label }))].map((d) => (
            <button
              key={d.deviceId || "default"}
              aria-pressed={deviceId === d.deviceId}
              onClick={event => { const refocus = focusNear(event.currentTarget); choose(d.deviceId); refocus(); }}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[var(--txt)] hover:bg-[var(--panel-2)]"
            >
              <span className="w-4 shrink-0 text-[var(--txt-dim)]">{deviceId === d.deviceId && <IconCheck />}</span>
              <span className="min-w-0 [overflow-wrap:anywhere]" title={d.label}>{d.label || "Microphone"}</span>
            </button>
          ))}
        </div>
      )}
      {problem && !menu && (
        <div role="alert" className="absolute bottom-full right-0 z-30 mb-2 grid w-72 max-w-full grid-cols-[1fr_auto] items-start gap-x-2 rounded-xl border border-[var(--bd)] bg-[var(--modal)] p-1.5 text-[0.8125rem] text-[var(--txt-dim)] shadow-xl">
          <span className="min-w-0 pl-1.5 py-1 [overflow-wrap:anywhere]">{problem.text}</span>
          <PanelClose label="Dismiss" onClose={() => { setProblem(null); focusMessage(); }} />
          {problem.pane && (
            <button
              onClick={() => {
                void invoke("open_privacy_settings", { pane: problem.pane });
                setProblem(null);
                focusMessage();
              }}
              className="min-h-6 justify-self-start rounded-md px-1.5 text-[var(--txt)] underline hover:bg-[var(--panel-2)]"
            >
              Open Settings
            </button>
          )}
        </div>
      )}
    </div>
  );
}
