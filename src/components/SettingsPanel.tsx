import TextSize from "./TextSize";
import CopyButton from "./CopyButton";
import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { open } from "@tauri-apps/plugin-dialog";
import { Connection, DEFAULT_SETTINGS, isClaudeCodeUrl, isCodexUrl, isLocalAgentUrl, MemoryItem, Project, PROVIDER_PRESETS, Routine, Settings, Skill, newId } from "../lib/store";
import { listen } from "@tauri-apps/api/event";
import { cliInstallTerminal, cliLogin, cliLoginTerminal, cliSetPath, cliStatus, CliStatus, codexCheck, testConnection } from "../lib/api";
import { IconBlocks, IconBookmark, IconClock, IconFolder, IconLifebuoy, IconPlug, IconPuzzle, IconPullRequest, IconSettings, IconSparkles } from "./Icons";
import SkillsPage from "./SkillsPage";
import RoutinesPage from "./RoutinesPage";
import ConnectorsPage from "./ConnectorsPage";
import MemoryImport from "./MemoryImport";
import Row, { action, field } from "./SettingsRow";
import ProjectsEditor from "./ProjectsEditor";
import Switch from "./Switch";
import { confirmDialog } from "../lib/confirm";
import { useEscapeHold } from "../lib/escape";

function LocalAgentCard({ kind, claudeApi }: { kind: "claude" | "codex"; claudeApi: boolean }) {
  const [status, setStatus] = useState<CliStatus | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const [live, setLive] = useState<{ ok: boolean; msg: string } | "checking" | null>(null);
  const [signing, setSigning] = useState(false);
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const name = kind === "claude" ? "Claude Code" : "Codex";
  const signingRef = useRef(false);
  const load = async () => {
    setCheckFailed(false);
    const s = await cliStatus(kind).catch(() => null);
    setStatus(s);
    setCheckFailed(!s);
    if (kind === "codex" && s?.installed) {
      setLive("checking");
      await codexCheck()
        .then((msg) => setLive({ ok: true, msg }))
        .catch((e) => setLive({ ok: false, msg: e instanceof Error ? e.message : String(e) }));
    }
  };
  useEffect(() => {
    void load();
    const onFocus = () => {
      if (!signingRef.current) void load();
    };
    window.addEventListener("focus", onFocus);
    let un: (() => void) | undefined;
    void listen<{ kind: string; url: string }>("alter://cli-login-url", (e) => {
      if (e.payload.kind === kind) setLoginUrl(e.payload.url);
    }).then((u) => (un = u));
    return () => {
      window.removeEventListener("focus", onFocus);
      un?.();
    };
  }, [kind]);
  const signIn = async () => {
    setSigning(true);
    signingRef.current = true;
    setProblem(null);
    setLoginUrl(null);
    try {
      await cliLogin(kind);
      await load();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setSigning(false);
      signingRef.current = false;
    }
  };
  const [installing, setInstalling] = useState<string | null>(null);
  const [openingInstall, setOpeningInstall] = useState(false);
  const locate = async () => {
    setProblem(null);
    const picked = await open({
      title: `Choose the ${kind} program, or the app that contains it`,
      defaultPath: "/Applications",
    }).catch(() => null);
    if (typeof picked !== "string") return;
    try {
      await cliSetPath(kind, picked);
      setInstalling(null);
      await load();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };
  const expired = kind === "codex" && live !== "checking" && live !== null && !live.ok;
  const signedIn = status?.signedIn !== false && !expired;
  return (
    <div className="space-y-1 border-b border-[var(--bd-soft)] py-4">
      <div className="flex items-center gap-6">
        <p className="flex-1 text-sm text-[var(--txt)]">{name} on this Mac</p>
        {status && !status.installed && (
          <>
            <button
              onClick={async () => {
                setProblem(null);
                setOpeningInstall(true);
                try {
                  const cmd = await cliInstallTerminal(kind);
                  setInstalling(cmd);
                } catch (e) {
                  setProblem(e instanceof Error ? e.message : String(e));
                } finally {
                  setOpeningInstall(false);
                }
              }}
              disabled={openingInstall}
              className={`${action} border-[var(--txt-dim)] bg-[var(--panel-2)] disabled:opacity-60`}
            >
              {openingInstall ? "Opening Terminal…" : "Install"}
            </button>
            <button onClick={() => void locate()} className={action}>
              Locate…
            </button>
          </>
        )}
        {status?.installed && !claudeApi && (
          <button
            onClick={signIn}
            disabled={signing}
            className={`${action} ${signedIn ? "" : "border-[var(--txt-dim)] bg-[var(--panel-2)]"}`}
          >
            {signing ? "Waiting for your browser…" : signedIn ? "Sign in again" : "Sign in"}
          </button>
        )}
      </div>
      {checkFailed ? (
        <p className="text-[0.8125rem] text-red-400">
          Couldn’t check {name}. <button className="underline" onClick={() => void load()}>Retry</button>
        </p>
      ) : !status ? (
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">Checking…</p>
      ) : !status.installed ? (
        <p className="text-[0.8125rem] text-red-400">
          {name} isn't installed, or Alter can't find it. It looked in your shell's PATH, the usual install folders and inside {kind === "codex" ? "Codex and ChatGPT" : "Claude"} apps in Applications.{" "}
          <span className="text-[var(--txt-dim)]">
            Install opens Terminal on {kind === "claude" ? "Anthropic's installer" : "npm install -g @openai/codex"}. If it is installed somewhere else, use Locate and pick the {kind} file or the app.
          </span>
        </p>
      ) : claudeApi ? (
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">Installed · {status.version}</p>
      ) : (
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">
          <span className={signedIn ? (live === "checking" ? "text-[var(--txt-dim)]" : "text-green-400") : "text-red-400"}>
            {status.signedIn === false
              ? "Not signed in"
              : expired
                ? "Login expired"
                : live === "checking"
                  ? "Checking the login…"
                  : status.account
                    ? `Signed in · ${status.account}`
                    : "Signed in"}
          </span>
          {" · "}
          {status.version}
        </p>
      )}
      {installing && status && !status.installed && (
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">
          Installing in Terminal with <code className="text-xs">{installing}</code>. When it finishes, come back here. Alter checks again when you switch to it.
        </p>
      )}
      {status?.installed && status.path && <p className="truncate font-mono text-xs text-[var(--txt-dim)]" title={status.path}>{status.path}</p>}
      {signing && (
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">
          Finish signing in in your browser, then come back here.
          {loginUrl && (
            <>
              {" "}
              <button onClick={() => void invoke("open_external", { url: loginUrl })} className="underline hover:text-[var(--txt)]">
                Open the sign in page
              </button>{" "}
              if it didn't open.
            </>
          )}
        </p>
      )}
      {problem && (
        <p className="text-[0.8125rem] text-red-400">
          {problem}{" "}
          <button onClick={() => void cliLoginTerminal(kind)} className="underline hover:text-red-300">
            Sign in from Terminal instead
          </button>
        </p>
      )}
      {!claudeApi && <p className="text-[0.8125rem] text-[var(--txt-dim)]">
        Runs the <span className="font-mono">{kind}</span> CLI with your {kind === "claude" ? "Claude" : "ChatGPT"} plan, so there is no key or URL here.
      </p>}
    </div>
  );
}

export type SettingsTab = "general" | "connections" | "projects" | "memory" | "support" | "extension" | "skills" | "routines" | "connectors" | "reviews";

const REVIEW_SITE = "https://pr-reviews.m.frappe.cloud";

type FrProfile = { profile: string; site: string; auth: string; read_only?: boolean };

const NAV: { heading: string; items: { id: SettingsTab; label: string; icon: React.ReactNode }[] }[] = [
  {
    heading: "Settings",
    items: [
      { id: "general", label: "General", icon: <IconSettings /> },
      { id: "connections", label: "Connections", icon: <IconPlug /> },
      { id: "projects", label: "Projects", icon: <IconFolder /> },
      { id: "memory", label: "Memory", icon: <IconBookmark /> },
    ],
  },
  {
    heading: "Agents",
    items: [
      { id: "support", label: "Support agent", icon: <IconLifebuoy /> },
      { id: "extension", label: "Browser extension", icon: <IconPuzzle /> },
      { id: "reviews", label: "PR review server", icon: <IconPullRequest /> },
    ],
  },
  {
    heading: "Customize",
    items: [
      { id: "skills", label: "Skills", icon: <IconSparkles /> },
      { id: "routines", label: "Routines", icon: <IconClock /> },
      { id: "connectors", label: "Connectors", icon: <IconBlocks /> },
    ],
  },
];


interface Props {
  settings: Settings;
  memories: MemoryItem[];
  projects: Project[];
  onProjectsChange: (projects: Project[]) => void;
  onSave: (s: Settings) => void;
  onDeleteMemory: (id: string) => void;
  onAddMemory: (text: string) => void;
  onEditMemory: (id: string, text: string) => void;
  onImportMemories: (texts: string[]) => void;
  skills: Skill[];
  onSkillsChange: (s: Skill[]) => void;
  routines: Routine[];
  onRoutinesChange: (r: Routine[]) => void;
  onRunRoutine: (r: Routine) => void;
  parseRoutine: (description: string) => Promise<Partial<Routine> | null>;
  onClose: () => void;
  tab: SettingsTab;
  setTab: (tab: SettingsTab) => void;
  projectsInitialId?: string | null;
}

const QUICK_ADD_HIDDEN = ["DeepSeek", "Gemini", "Claude API", "OpenRouter"];

export default function SettingsPanel({ settings, memories, projects, onProjectsChange, onSave, onDeleteMemory, onAddMemory, onEditMemory, onImportMemories, skills, onSkillsChange, routines, onRoutinesChange, onRunRoutine, parseRoutine, onClose, tab, setTab, projectsInitialId }: Props) {
  const [draft, setDraft] = useState<Settings>(settings);
  const [newMemory, setNewMemory] = useState("");
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [light, setLight] = useState(() => document.documentElement.dataset.theme === "light");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string; fixUrl?: string } | null>(null);
  const [form, setForm] = useState<(Connection & { isNew: boolean; claudeApi: boolean; local: boolean }) | null>(null);
  const [firstSaved, setFirstSaved] = useState(false);
  useEscapeHold(form !== null && tab === "connections");
  const [bridge, setBridge] = useState<{ port: number; token: string } | null>(null);
  const [frProfiles, setFrProfiles] = useState<FrProfile[]>([]);
  const [reviewWaiting, setReviewWaiting] = useState(false);
  const [reviewNote, setReviewNote] = useState<string | null>(null);
  const reviewSite = draft.reviewServerSite ?? REVIEW_SITE;
  const sameSite = (a: string, b: string) => a.trim().replace(/\/+$/, "").toLowerCase() === b.trim().replace(/\/+$/, "").toLowerCase();
  const reviewMatch = frProfiles.find((p) => sameSite(p.site, reviewSite));
  useEffect(() => {
    if (tab !== "reviews") return;
    let gone = false;
    const load = () =>
      invoke<FrProfile[]>("fr_profiles")
        .then((l) => !gone && setFrProfiles(l ?? []))
        .catch((e) => !gone && setReviewNote(String(e)));
    void load();
    if (!reviewWaiting) return () => void (gone = true);
    const t = window.setInterval(load, 3000);
    const stop = window.setTimeout(() => setReviewWaiting(false), 300000);
    return () => {
      gone = true;
      clearInterval(t);
      clearTimeout(stop);
    };
  }, [tab, reviewWaiting]);
  useEffect(() => {
    if (!reviewMatch) return;
    if (reviewWaiting) setReviewWaiting(false);
    if (draft.reviewServerProfile !== reviewMatch.profile) setDraft((d) => ({ ...d, reviewServerProfile: reviewMatch.profile }));
  }, [reviewMatch?.profile]);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const duplicateMemory = memories.some((m) => m.text.trim().toLowerCase() === newMemory.trim().toLowerCase());
  const [memoryImport, setMemoryImport] = useState(false);
  const [browserNote, setBrowserNote] = useState<string | null>(null);
  const [openingBrowser, setOpeningBrowser] = useState(false);
  const [browserApp, setBrowserApp] = useState<string | null>(null);
  type VersionInfo = { root: string; head: string; version: string; releases: boolean };
  const [version, setVersion] = useState<VersionInfo | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateNote, setUpdateNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [updatePhase, setUpdatePhase] = useState("idle");
  useEffect(() => {
    void invoke<VersionInfo>("app_version_info").then(setVersion).catch(() => {});
    const apply = (u: { phase?: string; text: string }) => {
      if (!u.phase) return;
      setUpdatePhase(u.phase);
      if (u.text) setUpdateNote({ ok: !/failed|couldn't|skipped/i.test(u.text), text: u.text });
    };
    void invoke<{ phase: string; text: string }>("update_status").then((u) => u.phase !== "idle" && apply(u)).catch(() => {});
    let un: (() => void) | undefined;
    let gone = false;
    void listen<{ phase?: string; text: string }>("alter://update", (e) => apply(e.payload)).then((u) => (gone ? u() : (un = u)));
    return () => {
      gone = true;
      un?.();
    };
  }, []);
  const updateBusy = updating || ["checking", "building", "ready"].includes(updatePhase);
  const updateLabel = updatePhase === "building" ? "Building…" : updatePhase === "ready" ? "Restarting…" : "Checking…";
  const runUpdate = async () => {
    setUpdating(true);
    setUpdateNote(null);
    try {
      if (version?.releases) {
        await invoke("open_external", { url: "https://github.com/iamejaaz/alter/releases/latest" });
        return;
      }
      const installed = await invoke<string>("update_now");
      if (!installed.startsWith("Auto update works")) return;
      const u = await invoke<{ ok: boolean; error?: string; updated?: boolean; head?: string; commits?: string[]; backend?: boolean; extension?: boolean; skills?: boolean; switchedFrom?: string }>("app_update");
      const moved = u.switchedFrom ? ` Switched from the branch ${u.switchedFrom} to master, which is kept as it was.` : "";
      if (!u.ok) setUpdateNote({ ok: false, text: u.error ?? "Update failed." });
      else if (!u.updated) setUpdateNote({ ok: true, text: `Already up to date (${u.head}).${moved}` });
      else {
        const n = u.commits?.length ?? 0;
        const after = [
          u.backend ? "the app restarts itself in dev, or rebuild it" : "",
          u.extension ? "reload the extension (its popup has Update too)" : "",
          u.skills ? "restart Alter to install the new skills" : "",
        ].filter(Boolean);
        setUpdateNote({ ok: true, text: `Updated to ${u.head}, ${n} new commit${n === 1 ? "" : "s"}.${moved}${after.length ? ` Next: ${after.join(", ")}.` : ""}` });
      }
      void invoke<VersionInfo>("app_version_info").then(setVersion).catch(() => {});
    } catch (e) {
      setUpdateNote({ ok: false, text: String(e) });
    } finally {
      setUpdating(false);
    }
  };
  useEffect(() => {
    void invoke<{ browser: string | null }>("agent_browser_status")
      .then((s) => setBrowserApp(s.browser))
      .catch(() => {});
  }, []);

  const importCreds = async () => {
    setImporting(true);
    setImportMsg(null);
    try {
      const c = await invoke<{ site: string; api_key: string; api_secret: string }>(
        "import_frappe_credentials",
        {}
      );
      setDraft((d) => ({
        ...d,
        frappeSite: c.site || d.frappeSite,
        frappeApiKey: c.api_key,
        frappeApiSecret: c.api_secret,
      }));
      setImportMsg({ ok: true, text: "Imported from frappectl." });
    } catch (e) {
      setImportMsg({ ok: false, text: typeof e === "string" ? e : "Import failed." });
    } finally {
      setImporting(false);
    }
  };

  useEffect(() => {
    void invoke<{ port: number; token: string }>("bridge_info").then(setBridge).catch(() => {});
  }, []);

  const testVersion = useRef(0);
  const editConnection = (next: typeof form) => {
    testVersion.current++;
    setTesting(false);
    setTestResult(null);
    setForm(next);
  };
  const connectionError = ({ baseUrl, model, apiKey, name, claudeApi, local }: Connection & { claudeApi?: boolean; local?: boolean }) => {
    if (local ?? isLocalAgentUrl(baseUrl)) {
      return isClaudeCodeUrl(baseUrl) && (claudeApi ?? name === "Claude Code (API)") && !apiKey.trim() ? "Enter a Claude API key." : "";
    }
    try {
      if (!["http:", "https:"].includes(new URL(baseUrl.trim()).protocol)) throw new Error();
    } catch {
      return "Enter a valid HTTP or HTTPS base URL.";
    }
    if (!model.trim()) return "Enter a model name.";
    return apiKey.trim() ? "" : "Enter an API key.";
  };
  const runTest = async () => {
    const version = ++testVersion.current;
    setTesting(true);
    setTestResult(null);
    try {
      const msg = await testConnection(form ? { ...draft, baseUrl: form.baseUrl.trim(), apiKey: form.apiKey.trim(), model: form.model.trim() } : draft);
      if (version === testVersion.current) setTestResult({ ok: true, msg });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const hinted = msg.match(/use\s+(\/[\w./-]*?)\/chat\/completions/i)?.[1];
      let fixUrl: string | undefined;
      try {
        const cur = form?.baseUrl ?? draft.baseUrl;
        if (hinted) fixUrl = new URL(cur).origin + hinted;
        if (fixUrl === cur.replace(/\/+$/, "")) fixUrl = undefined;
      } catch {}
      if (version === testVersion.current) setTestResult({ ok: false, msg, fixUrl });
    } finally {
      if (version === testVersion.current) setTesting(false);
    }
  };

  const toggleTheme = () => {
    const next = !light;
    setLight(next);
    if (next) {
      document.documentElement.dataset.theme = "light";
      localStorage.setItem("alter.theme", "light");
    } else {
      delete document.documentElement.dataset.theme;
      localStorage.setItem("alter.theme", "dark");
    }
  };

  useEffect(() => {
    isEnabled()
      .then(setAutostart)
      .catch(() => setAutostart(null));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const [autostartError, setAutostartError] = useState<string | null>(null);
  const toggleAutostart = async () => {
    setAutostartError(null);
    try {
      if (autostart) {
        await disable();
        setAutostart(false);
      } else {
        await enable();
        setAutostart(true);
      }
    } catch (e) {
      setAutostartError(`Couldn't change this: ${String(e).replace(/^\w*Error:\s*/, "")}`);
    }
  };

  const conns = draft.connections ?? [];
  const activeId = draft.activeConnectionId ?? conns[0]?.id;
  const firstSetup = conns.length === 0 || (conns.length === 1 && conns[0].name === "Default" && !conns[0].apiKey &&
    conns[0].baseUrl === DEFAULT_SETTINGS.baseUrl && conns[0].model === DEFAULT_SETTINGS.model);
  const syncedConnections = () =>
    conns.map((c) =>
      c.id === activeId ? { ...c, baseUrl: draft.baseUrl, apiKey: draft.apiKey, model: draft.model } : c
    );

  const selectConnection = (id: string) => {
    const synced = syncedConnections();
    const target = synced.find((c) => c.id === id);
    if (!target) return;
    setDraft({ ...draft, connections: synced, activeConnectionId: id, baseUrl: target.baseUrl, apiKey: target.apiKey, model: target.model });
    setTestResult(null);
  };
  const openForm = (f: Connection, isNew: boolean) => {
    editConnection({ ...f, isNew, local: isLocalAgentUrl(f.baseUrl), claudeApi: isClaudeCodeUrl(f.baseUrl) && (!!f.apiKey || f.name === "Claude Code (API)") });
  };
  const addConnection = () => openForm({ id: newId(), name: "", baseUrl: "", apiKey: "", model: "" }, true);
  const saveForm = (makeDefault = false) => {
    if (!form) return;
    const conn = { id: form.id, name: form.name.trim() || form.model || "Connection", baseUrl: form.baseUrl.trim(), apiKey: form.apiKey.trim(), model: form.model.trim() };
    const synced = syncedConnections();
    const next = firstSetup ? [conn] : form.isNew ? [...synced, conn] : synced.map((c) => (c.id === conn.id ? { ...c, ...conn } : c));
    const top = firstSetup || makeDefault || conn.id === activeId ? conn : null;
    if (firstSetup) setFirstSaved(true);
    setDraft({
      ...draft,
      connections: next,
      ...(top ? { activeConnectionId: top.id, baseUrl: top.baseUrl, apiKey: top.apiKey, model: top.model } : {}),
    });
    editConnection(null);
  };
  const deleteConnection = async (id: string) => {
    const remaining = syncedConnections().filter((c) => c.id !== id);
    if (remaining.length === 0) return;
    if (!(await confirmDialog(`Delete the connection "${conns.find((c) => c.id === id)?.name ?? ""}"? Chats that used it keep their history.`))) return;
    editConnection(null);
    if (id !== activeId) {
      setDraft({ ...draft, connections: remaining });
      return;
    }
    const next = remaining[0];
    setDraft({ ...draft, connections: remaining, activeConnectionId: next.id, baseUrl: next.baseUrl, apiKey: next.apiKey, model: next.model });
  };
  // A preset spins up its own connection (or fills the current empty one) so it
  // never overwrites a configured connection like a gateway or Claude Code.
  const applyPreset = (name: string) => {
    const preset = PROVIDER_PRESETS[name];
    if (!preset) return;
    const [baseUrl, model] = [preset.baseUrl, preset.models[0]];
    name = name.replace(/ \(local\)$/, "");
    openForm({ id: newId(), name, baseUrl, apiKey: "", model }, true);
  };
  // Every change lands as it is made: there is no Save to forget and nothing
  // is lost to Esc or a tab switch.
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    onSave({ ...draft, connections: syncedConnections() });
  }, [draft]);

  const title = NAV.flatMap((g) => g.items).find((i) => i.id === tab)?.label ?? "Settings";

  return (
    <div role="dialog" aria-label="Settings" aria-modal="true" className="fixed inset-0 z-20 flex bg-[var(--bg)]">
      <aside className="flex w-[clamp(200px,25vw,256px)] shrink-0 flex-col border-r border-[var(--bd-soft)] bg-[var(--sidebar)]">
        <div data-tauri-drag-region className="h-12 shrink-0" />
        <nav className="flex-1 overflow-y-auto px-2 pb-3">
          {NAV.filter((g) => g.heading !== "Agents" || draft.frappeTools).map((g) => (
            <div key={g.heading}>
              <p className="px-2 pt-3 pb-1 text-xs font-medium text-[var(--txt-dim)]">{g.heading}</p>
              <div className="space-y-0.5">
                {g.items.map((it) => (
                  <button
                    key={it.id}
                    autoFocus={tab === it.id}
                    aria-current={tab === it.id ? "page" : undefined}
                    onClick={() => setTab(it.id)}
                    className={`flex min-h-9 w-full items-center gap-2.5 rounded-lg px-2 py-1 text-left text-sm transition-colors ${
                      tab === it.id
                        ? "bg-[var(--panel-2)] text-[var(--txt)]"
                        : "text-[var(--txt-dim)] hover:bg-[var(--panel)] hover:text-[var(--txt)]"
                    }`}
                  >
                    <span className="text-[var(--txt-dim)]">{it.icon}</span>
                    {it.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </nav>
      </aside>
      <section className="flex min-w-0 flex-1 flex-col">
        <div data-tauri-drag-region className="flex h-12 shrink-0 items-center justify-end px-4">
          <button
            onClick={onClose}
            className="flex h-7 w-7 items-center justify-center rounded-lg text-xl leading-none text-[var(--txt-faint)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
            title="Close (Esc)"
            aria-label="Close settings"
          >
            ×
          </button>
        </div>
        <div key={tab} className="flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-5 pb-12 min-[960px]:px-10">
            {tab !== "skills" && tab !== "routines" && tab !== "connectors" && <h1 className="mb-2 text-lg font-semibold text-[var(--txt)]">{title}</h1>}

            {tab === "general" && (
              <div>
                <Row
                  title="Frappe developer tools"
                  desc="For people who work on Frappe itself: the support agent, the browser extension, the PR review server, repro benches and the Frappe skills."
                  control={<Switch title="Frappe developer tools" on={!!draft.frappeTools} onChange={() => setDraft({ ...draft, frappeTools: !draft.frappeTools })} />}
                />
                {version && (
                  <Row
                    title="Update Alter"
                    desc={
                      <>
                        {version.releases ? (
                          <>Installed version {version.version}. Download the latest installer for your system from GitHub.</>
                        ) : (
                          <>Updates from <code className="text-xs">{version.root}</code>{version.head ? ` (checkout ${version.head})` : ""}.</>
                        )}
                        {updateNote && <span className={`mt-1 block ${updateNote.ok ? "text-[var(--txt-dim)]" : "text-red-400"}`}>{updateNote.text}</span>}
                      </>
                    }
                    control={
                      <button onClick={() => void runUpdate()} disabled={updateBusy} className={`${action} disabled:opacity-60`}>
                        {updateBusy ? updateLabel : version.releases ? "View releases" : "Update"}
                      </button>
                    }
                  />
                )}
                <Row title="Light theme" control={<Switch title="Light theme" on={light} onChange={toggleTheme} />} />
                <TextSize />
                {autostart !== null && (
                  <Row
                    title="Launch at login"
                    desc={
                      <>
                        Start Alter in the background so routines and scheduled messages keep running.
                        {autostartError && <span className="mt-1 block text-red-400">{autostartError}</span>}
                      </>
                    }
                    control={<Switch title="Launch at login" on={!!autostart} onChange={() => void toggleAutostart()} />}
                  />
                )}
                <Row
                  title="Agent browser"
                  desc={
                    <>
                      A {browserApp ?? "Chrome"} window Alter's agents can drive, with its own profile that stays signed in. It uses Playwright's Chromium, separate from your own browser. Sign in to a site there once, then ask a chat to work on it. Agents never type passwords.
                      {browserNote && <span className="mt-1 block text-red-400">{browserNote}</span>}
                    </>
                  }
                  control={
                    <div className="flex items-center gap-3">
                      {draft.agentBrowser !== false && (
                        <button
                          onClick={async () => {
                            setBrowserNote(null);
                            setOpeningBrowser(true);
                            try {
                              await invoke("agent_browser_open");
                            } catch (e) {
                              setBrowserNote(String(e));
                            } finally {
                              setOpeningBrowser(false);
                            }
                          }}
                          disabled={openingBrowser}
                          className={`${action} disabled:opacity-60`}
                        >
                          {openingBrowser ? "Opening…" : "Open browser"}
                        </button>
                      )}
                      <Switch title="Agent browser" on={draft.agentBrowser !== false} onChange={() => setDraft({ ...draft, agentBrowser: draft.agentBrowser === false })} />
                    </div>
                  }
                />
                {draft.frappeTools && (
                  <Row
                    title="Working folder for browser agents"
                    desc="Where PR review, support and fix runs start, usually your bench. Empty falls back to the develop repro bench, then your home folder."
                  >
                    <div className="flex gap-2">
                      <input
                        value={draft.agentWorkdir ?? ""}
                        onChange={(e) => setDraft({ ...draft, agentWorkdir: e.target.value })}
                        placeholder="/path/to/frappe-bench"
                        className={`${field} min-w-0 flex-1 font-mono`}
                      />
                      <button
                        onClick={async () => {
                          const picked = await open({ directory: true, title: "Select the working folder" });
                          if (typeof picked === "string") setDraft({ ...draft, agentWorkdir: picked });
                        }}
                        className={action}
                      >
                        Choose…
                      </button>
                    </div>
                  </Row>
                )}
              </div>
            )}

            {tab === "projects" && (
              <div>
                <ProjectsEditor projects={projects} onChange={onProjectsChange} initialSelectedId={projectsInitialId} />
        </div>
            )}

            {tab === "connections" && (() => {
              const editing = form;
              if (!editing)
                return (
                  <div>
                    <p className="pb-2 text-[0.8125rem] text-[var(--txt-dim)]">
                      {firstSetup
                        ? "Choose a connection to start chatting. Your first connection becomes the default."
                        : "Where Alter sends your messages. New chats use the default, and each chat remembers its own."}
                    </p>
                    {firstSaved && <button className={action} onClick={onClose}>Go to chat</button>}
                    {!firstSetup && conns.map((c) => {
                      const on = c.id === activeId;
                      return (
                        <div key={c.id} className="group flex items-center gap-3 border-b border-[var(--bd-soft)] last:border-b-0">
                          <button onClick={() => openForm(syncedConnections().find((x) => x.id === c.id) ?? c, false)} className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left">
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-2">
                                <span className="truncate text-sm text-[var(--txt)]">{c.name}</span>
                                {on && <span className="shrink-0 rounded-md bg-[var(--panel-2)] px-1.5 py-px text-xs text-[var(--txt-dim)]">Default</span>}
                              </span>
                              <span className="mt-0.5 block truncate text-xs text-[var(--txt-dim)]" title={isLocalAgentUrl(c.baseUrl) ? undefined : `${c.model} · ${c.baseUrl}`}>
                                {isLocalAgentUrl(c.baseUrl)
                                  ? c.apiKey ? "Runs on this Mac with your API key" : "Runs on this Mac with your plan"
                                  : [c.name === c.model ? "" : c.model || "no model", c.baseUrl.replace(/^https?:\/\//, "") || "no URL"].filter(Boolean).join(" · ")}
                              </span>
                            </span>
                          </button>
                          {!on && (
                            <button
                              onClick={() => connectionError(c) ? openForm(c, false) : selectConnection(c.id)}
                              className="shrink-0 rounded-md px-2 py-0.5 text-[0.8125rem] text-[var(--txt-dim)] opacity-0 hover:bg-[var(--panel-2)] hover:text-[var(--txt)] focus:opacity-100 group-hover:opacity-100"
                            >
                              Make default
                            </button>
                          )}
                          <span className="shrink-0 text-[var(--txt-dim)] group-hover:text-[var(--txt)]">›</span>
                        </div>
                      );
                    })}
                    <Row title="Add a connection" desc="Start from a provider, or add your own OpenAI compatible endpoint.">
                      <div className="flex flex-wrap gap-2">
                        {Object.keys(PROVIDER_PRESETS)
                          .filter((name) => !QUICK_ADD_HIDDEN.includes(name) || (firstSetup && name === "DeepSeek"))
                          .filter((name) => {
                            const have = (c: { baseUrl: string; apiKey: string }) =>
                              name === "Claude Code (local)" ? isClaudeCodeUrl(c.baseUrl) && !c.apiKey
                              : name === "Claude Code (API)" ? isClaudeCodeUrl(c.baseUrl) && !!c.apiKey
                              : name === "Codex (local)" ? isCodexUrl(c.baseUrl)
                              : false;
                            return !conns.some(have);
                          })
                          .map((name) => (
                          <button key={name} onClick={() => applyPreset(name)} className={action}>
                            {name.replace(/ \(local\)$/, "")}
                          </button>
                        ))}
                        <button onClick={addConnection} className={action}>
                          Custom
                        </button>
                      </div>
                    </Row>
                  </div>
                );
              const problem = connectionError(editing);
              const isDefault = firstSetup || editing.id === activeId;
              const saved = syncedConnections().find((c) => c.id === editing.id);
              const dirty =
                editing.isNew || !saved || saved.name !== editing.name || saved.baseUrl !== editing.baseUrl || saved.apiKey !== editing.apiKey || saved.model !== editing.model;
              return (
                <div>
                  <button
                    onClick={() => editConnection(null)}
                    className="mt-1 flex items-center gap-1.5 text-sm text-[var(--txt-dim)] hover:text-[var(--txt)] transition-colors"
                  >
                    ‹ All connections
                  </button>
                  <Row
                    title="Name"
                    control={<input value={editing.name} placeholder={editing.model || "My connection"} onChange={(e) => editConnection({ ...editing, name: e.target.value })} className={field} />}
                  />
                  {editing.local ? (
                    <>
                      <LocalAgentCard kind={isCodexUrl(editing.baseUrl) ? "codex" : "claude"} claudeApi={editing.claudeApi} />
                      {editing.claudeApi && (
                        <Row
                          title="API key"
                          desc="Runs Claude Code on your Claude API credits. Your Claude Code connection keeps using your sign in."
                          control={
                            <input
                              type="password"
                              value={editing.apiKey}
                              onChange={(e) => editConnection({ ...editing, apiKey: e.target.value })}
                              placeholder="sk-ant-..."
                              className={`${field} font-mono`}
                            />
                          }
                        />
                      )}
                    </>
                  ) : (
                    <>
                      <Row
                        title="Base URL"
                        control={
                          <input
                            value={editing.baseUrl}
                            onChange={(e) => editConnection({ ...editing, baseUrl: e.target.value })}
                            placeholder="https://api.example.com/v1"
                            className={`${field} font-mono`}
                          />
                        }
                      />
                      <Row
                        title="Model"
                        control={
                          <>
                            <input
                              value={editing.model}
                              onChange={(e) => editConnection({ ...editing, model: e.target.value })}
                              placeholder="model name, e.g. openai/gpt-6-luna"
                              list="model-suggestions"
                              className={`${field} font-mono`}
                            />
                            <datalist id="model-suggestions">
                              {Object.values(PROVIDER_PRESETS)
                                .flatMap((p) => p.models)
                                .map((m) => (
                                  <option key={m} value={m} />
                                ))}
                            </datalist>
                          </>
                        }
                      />
                      <Row
                        title="API key"
                        desc="Stored only on this device."
                        control={
                          <input
                            type="password"
                            value={editing.apiKey}
                            onChange={(e) => editConnection({ ...editing, apiKey: e.target.value })}
                            placeholder="sk-..."
                            className={`${field} font-mono`}
                          />
                        }
                      />
                    </>
                  )}
                  <Row
                    title="Test connection"
                    desc={
                      problem || (testResult ? (
                        <>
                          <span className={testResult.ok ? "text-green-400" : "text-red-400"}>{testResult.msg}</span>
                          {testResult.fixUrl && (
                            <button
                              onClick={() => {
                                editConnection({ ...editing, baseUrl: testResult.fixUrl! });
                                setTestResult({ ok: false, msg: `Base URL changed to ${testResult.fixUrl}. Test again, then Save.` });
                              }}
                              className="mt-1.5 block text-left text-xs text-[var(--txt)] underline"
                            >
                              Use {testResult.fixUrl}
                            </button>
                          )}
                        </>
                      ) : !editing.apiKey && !isLocalAgentUrl(editing.baseUrl) ? (
                        "Enter an API key first."
                      ) : (
                        "Sends one small request to check it answers."
                      ))
                    }
                    control={
                      <button onClick={runTest} disabled={testing || !!problem} className={action}>
                        {testing ? "Testing…" : "Test"}
                      </button>
                    }
                  />
                  <Row
                    title="Default"
                    desc={isDefault ? "New chats use this connection." : "Use this connection for new chats."}
                    control={
                      isDefault ? (
                        <span className="text-xs text-[var(--txt-dim)]">Default</span>
                      ) : (
                        <button disabled={!!problem} onClick={() => (editing.isNew || dirty ? saveForm(true) : selectConnection(editing.id))} className={action}>
                          {editing.isNew || dirty ? "Save and make default" : "Make default"}
                        </button>
                      )
                    }
                  />
                  {!editing.isNew && !isCodexUrl(editing.baseUrl) && (
                    <Row
                      title="Duplicate connection"
                      desc="A new connection with the same URL and key, to try another model."
                      control={
                        <button
                          onClick={() => openForm({ ...editing, id: newId(), name: isClaudeCodeUrl(editing.baseUrl) ? editing.name : "" }, true)}
                          className={action}
                        >
                          Duplicate
                        </button>
                      }
                    />
                  )}
                  {!editing.isNew && conns.length > 1 && (
                    <Row
                      title="Delete connection"
                      desc="Chats that used it keep their history."
                      control={
                        <button onClick={() => void deleteConnection(editing.id)} className={`${action} text-red-400`}>
                          Delete
                        </button>
                      }
                    />
                  )}
                  <div className="flex items-center justify-end gap-2 pt-4">
                    <button onClick={() => editConnection(null)} className="rounded-lg px-3 py-1.5 text-sm text-[var(--txt-dim)] hover:text-[var(--txt)]">
                      Cancel
                    </button>
                    <button onClick={() => saveForm()} disabled={!dirty || !!problem} className={`${action} bg-[var(--panel-2)]`}>
                      {editing.isNew ? "Add connection" : "Save"}
                    </button>
                  </div>
                </div>
              );
            })()}

            {tab === "support" && (
              <div>
                <Row
                  title="Repro benches"
                  desc="Point each version at an existing bench folder. The support agent reproduces bugs there, develop first, then the customer's version."
                >
              <div className="space-y-1.5">
                {["develop", "version-16", "version-15"].map((ver) => {
                  const path = draft.reproBenches?.[ver] || "";
                  const setPath = (p: string) =>
                    setDraft({ ...draft, reproBenches: { ...(draft.reproBenches ?? {}), [ver]: p } });
                  return (
                    <div key={ver} className="flex items-center gap-2">
                      <span className="w-20 shrink-0 text-xs text-[var(--txt-dim)]">{ver}</span>
                      <code className="flex-1 truncate rounded-md bg-[var(--input)] px-2 py-1.5 font-mono text-xs text-[var(--txt-dim)]" title={path || undefined}>
                        {path || "not set"}
                      </code>
                      <button
                        onClick={async () => {
                          const picked = await open({ directory: true, title: `Select the ${ver} bench folder` });
                          if (typeof picked === "string") setPath(picked);
                        }}
                        className="rounded-md border border-[var(--bd)] px-3 py-1.5 text-[0.8125rem] text-[var(--txt)] hover:bg-[var(--panel-2)] transition-colors"
                      >
                        Choose…
                      </button>
                      {path && (
                        <button onClick={() => setPath("")} className="text-[0.8125rem] text-[var(--txt-dim)] hover:text-[var(--txt)]">
                          ×
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
                </Row>
                <Row title="MariaDB root password" desc="Optional. Lets the agent create a missing repro site itself. Stored on this device.">
                  <input
                    type="password"
                    value={draft.mariadbRootPassword ?? ""}
                    onChange={(e) => setDraft({ ...draft, mariadbRootPassword: e.target.value })}
                    className={field}
                  />
                </Row>
                <Row
                  title="Frappe credentials"
                  desc={
                    <>
                      How the support agent signs in to your helpdesk. Without these, <code>fr</code> asks the macOS keychain on every run. Import reuses the key <code>fr</code> already has.
                    </>
                  }
                  control={
                    <button onClick={importCreds} disabled={importing} className={action}>
                      {importing ? "Importing…" : "Import from fr"}
                    </button>
                  }
                >
                  {importMsg && <p className={`mb-2 text-xs ${importMsg.ok ? "text-emerald-500" : "text-red-400"}`}>{importMsg.text}</p>}
                  <label className="block text-[0.8125rem] text-[var(--txt-dim)]">Site</label>
                  <input
                    value={draft.frappeSite ?? ""}
                    onChange={(e) => setDraft({ ...draft, frappeSite: e.target.value })}
                    placeholder="https://support.frappe.io"
                    className={`${field} mt-1`}
                  />
                  <label className="mt-2 block text-[0.8125rem] text-[var(--txt-dim)]">API key</label>
                  <input
                    value={draft.frappeApiKey ?? ""}
                    onChange={(e) => setDraft({ ...draft, frappeApiKey: e.target.value })}
                    className={`${field} mt-1 font-mono`}
                  />
                  <label className="mt-2 block text-[0.8125rem] text-[var(--txt-dim)]">API secret</label>
                  <input
                    type="password"
                    value={draft.frappeApiSecret ?? ""}
                    onChange={(e) => setDraft({ ...draft, frappeApiSecret: e.target.value })}
                    className={`${field} mt-1 font-mono`}
                  />
                </Row>
              </div>
            )}

            {tab === "extension" && (
              <div>
                <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
                  The extension adds Review with Alter on GitHub and the support panel on Helpdesk. It talks to this app over 127.0.0.1 with a pairing token, so no keys ever reach the browser.
                </p>
                {bridge ? (
                  <Row
                    title="Pair the extension"
                    desc={`Load the extension folder in Chrome at chrome://extensions with Developer mode on, open its settings from the toolbar icon, then paste this token and save. Bridge on localhost:${bridge.port}.`}
                  >
                    <div className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 select-all truncate rounded-lg bg-[var(--input)] px-2.5 py-1.5 font-mono text-xs text-[var(--txt-dim)]">{bridge.token}</code>
                      <CopyButton text={bridge.token} label="Copy" className={action} />
                    </div>
                  </Row>
                ) : (
                  <Row title="Pair the extension" desc="The bridge only runs inside the desktop app." />
                )}
                <Row
                  title="Review bot"
                  desc="Reviews can also be posted by a bot account through the repo's post-review workflow. Leave it empty to post only as yourself."
                >
                  <label className="block text-[0.8125rem] text-[var(--txt-dim)]">GitHub account</label>
                  <input
                    value={draft.prBot ?? ""}
                    onChange={(e) => setDraft({ ...draft, prBot: e.target.value })}
                    placeholder="frappe-pr-bot"
                    className={`${field} mt-1 font-mono`}
                  />
                  <label className="mt-2 block text-[0.8125rem] text-[var(--txt-dim)]">Repos to watch for replies to the bot</label>
                  <input
                    value={draft.prRepos ?? ""}
                    onChange={(e) => setDraft({ ...draft, prRepos: e.target.value })}
                    placeholder="empty = every repo the bot reviewed"
                    className={`${field} mt-1 font-mono`}
                  />
                </Row>
              </div>
            )}

            {tab === "reviews" && (
              <div>
                <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
                  A server reviews PRs on its own and posts the result. Alter shows its runs under PR reviews in the sidebar, live, and lets you discuss any run in a chat. Alter only reads; posting happens on the server.
                </p>
                <Row
                  title="Connect the server"
                  desc="Alter reads the runs through frappectl with an OAuth login, so no key is stored in Alter."
                >
                  <label className="block text-[0.8125rem] text-[var(--txt-dim)]">Site URL</label>
                  <input
                    value={reviewSite}
                    onChange={(e) => setDraft({ ...draft, reviewServerSite: e.target.value })}
                    className={`${field} mt-1 font-mono`}
                  />
                  <div className="mt-3 flex items-center gap-3">
                    <p className={`min-w-0 flex-1 text-[0.8125rem] ${!reviewMatch && !reviewWaiting && reviewNote ? "text-red-400" : "text-[var(--txt-dim)]"}`}>
                      {reviewMatch
                        ? `Connected as profile ${reviewMatch.profile}${reviewMatch.read_only ? ", read only" : ""}.`
                        : reviewWaiting
                          ? "Finish the login in Terminal and your browser. Alter picks it up on its own."
                          : reviewNote || "Not connected."}
                    </p>
                    <button
                      onClick={async () => {
                        setReviewNote(null);
                        let host = "";
                        try {
                          host = new URL(reviewSite).hostname;
                        } catch {
                          setReviewNote("That site URL isn't valid. It should look like https://example.com.");
                          return;
                        }
                        try {
                          await invoke("fr_login_terminal", { site: reviewSite, name: host.split(".")[0] });
                          setReviewWaiting(true);
                        } catch (e) {
                          setReviewNote(String(e).replace(/^\w*Error:\s*/, ""));
                        }
                      }}
                      disabled={reviewWaiting}
                      className={`${action} disabled:opacity-60`}
                    >
                      {reviewMatch ? "Reconnect" : "Connect"}
                    </button>
                  </div>
                </Row>
              </div>
            )}

            {tab === "memory" && (
              <div>
                <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
                  Saved facts are included in future chats and scheduled runs. Review suggestions before saving. Alter keeps this list separate from Claude Code’s instructions.
                </p>
                <Row
                  title="Import memory from other AI providers"
                  desc="Bring what another assistant knows about you into Alter. You get a prompt to run there, then paste its answer here."
                  control={
                    <button onClick={() => setMemoryImport(true)} className={action}>
                      Start import
                    </button>
                  }
                />
                <Row title="Add a memory" desc={duplicateMemory ? "Already remembered." : "Something Alter should always know."}>
                  <div className="flex gap-2">
                    <input
                      value={newMemory}
                      onChange={(e) => setNewMemory(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing && !duplicateMemory && newMemory.trim()) {
                          onAddMemory(newMemory.trim());
                          setNewMemory("");
                        }
                      }}
                      placeholder="I prefer short answers"
                      className={`${field} min-w-0 flex-1`}
                    />
                    <button
                      onClick={() => {
                        if (!newMemory.trim() || duplicateMemory) return;
                        onAddMemory(newMemory.trim());
                        setNewMemory("");
                      }}
                      disabled={!newMemory.trim() || duplicateMemory}
                      className={action}
                    >
                      Remember
                    </button>
                  </div>
                </Row>
                <p className="pt-6 pb-1 text-sm font-medium text-[var(--txt)]">
                  Remembered{memories.length > 0 && <span className="ml-2 font-normal text-[var(--txt-dim)]">{memories.length}</span>}
                </p>
                {memories.length === 0 && (
                  <p className="py-8 text-center text-[0.8125rem] text-[var(--txt-dim)]">Nothing remembered yet. Add one above, import, or tell Alter something in a chat that should stick.</p>
                )}
                {memories.map((m) => (
                  <div key={m.id} className="group flex items-start gap-2 border-b border-[var(--bd-soft)] py-2 last:border-b-0">
                    <textarea
                      defaultValue={m.text}
                      rows={1}
                      ref={(el) => {
                        if (el) el.style.height = `${el.scrollHeight}px`;
                      }}
                      onInput={(e) => {
                        const el = e.currentTarget;
                        el.style.height = "auto";
                        el.style.height = `${el.scrollHeight}px`;
                      }}
                      onBlur={(e) => {
                        const t = e.target.value.trim();
                        if (t && t !== m.text && !memories.some((x) => x.id !== m.id && x.text.trim().toLowerCase() === t.toLowerCase())) onEditMemory(m.id, t);
                        else e.target.value = m.text;
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          (e.target as HTMLTextAreaElement).blur();
                        }
                      }}
                      className="min-w-0 flex-1 resize-none overflow-hidden bg-transparent text-sm leading-[1.5] text-[var(--txt)] focus:outline-none"
                    />
                    <button
                      onClick={async () => {
                        if (await confirmDialog(`Forget "${m.text.length > 80 ? m.text.slice(0, 80) + "…" : m.text}"?`)) onDeleteMemory(m.id);
                      }}
                      className="shrink-0 rounded-md px-2 py-0.5 text-[0.8125rem] text-[var(--txt-dim)] opacity-0 hover:bg-[var(--panel-2)] hover:text-[var(--txt)] group-hover:opacity-100 focus-visible:opacity-100"
                    >
                      Forget
                    </button>
                  </div>
                ))}
              </div>
            )}

            {tab === "skills" && <SkillsPage embedded skills={skills} onChange={onSkillsChange} onBack={onClose} />}
            {tab === "connectors" && (
              <ConnectorsPage
                connectors={draft.connectors ?? []}
                onChange={(connectors) => setDraft({ ...draft, connectors })}
                browserOn={draft.agentBrowser !== false}
                onBrowser={(on) => setDraft({ ...draft, agentBrowser: on })}
              />
            )}
            {tab === "routines" && (
              <RoutinesPage
                routines={routines}
                connections={settings.connections ?? []}
                activeConnectionId={settings.activeConnectionId}
                onChange={onRoutinesChange}
                onRunNow={onRunRoutine}
                parseRoutine={parseRoutine}
              />
            )}
          </div>
        </div>
      </section>
      {memoryImport && (
        <MemoryImport
          existing={memories.map((m) => m.text)}
          onClose={() => setMemoryImport(false)}
          onImport={(texts) => {
            onImportMemories(texts);
            setMemoryImport(false);
          }}
        />
      )}
    </div>
  );
}
