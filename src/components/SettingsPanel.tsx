import { checkRelease, helpUrl, problemUrl } from "../lib/release";
import PanelClose from "./PanelClose";
import TextSize from "./TextSize";
import BrowserFiles from "./BrowserFiles";
import Worktrees from "./Worktrees";
import CopyButton from "./CopyButton";
import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { disable, enable, isEnabled } from "@tauri-apps/plugin-autostart";
import { open } from "@tauri-apps/plugin-dialog";
import { CLAUDE_CODE_URL, CODEX_URL, freeProfile, Profile, profileName, storage, Connection, DEFAULT_SETTINGS, isClaudeCodeUrl, isCodexUrl, isLocalAgentUrl, isLoopbackEndpoint, MemoryItem, Project, PROVIDER_PRESETS, Routine, Settings, Skill, newId, sameMemory } from "../lib/store";
import { listen } from "@tauri-apps/api/event";
import { cliInstallTerminal, cliLogin, cliLoginTerminal, cliSetPath, cliStatus, CliStatus, streamChat, testConnection } from "../lib/api";
import { IconGlobe, IconBlocks, IconChevronRight, IconClose, IconBookmark, IconClock, IconCommand, IconFolder, IconLifebuoy, IconPlug, IconPuzzle, IconSettings, IconSparkles } from "./Icons";
import ShortcutsPage from "./ShortcutsPage";
import SkillsPage from "./SkillsPage";
import SelectField from "./SelectField";
import RoutinesPage from "./RoutinesPage";
import ConnectorsPage from "./ConnectorsPage";
import MoveKeys from "./MoveKeys";
import AgentEnv from "./AgentEnv";
import { agentEnvs, EnvForm, envForm, envHolders, envProblem, hasOwnKey, ownAddress, savedEnv } from "../lib/agentEnv";
import { dropKey, dropUnused, isSystemKey } from "../lib/systemKeys";
import PluginsPage from "./PluginsPage";
import MemoryImport from "./MemoryImport";
import ChatSettings from "./ChatSettings";
import Row, { action, cancelAction, field, SettingsHeading } from "./SettingsRow";
import AgentVersions from "./AgentVersions";
import ProjectsEditor from "./ProjectsEditor";
import Switch from "./Switch";
import { confirmDialog } from "../lib/confirm";
import { keepAllLive } from "../lib/liveText";
import type { Apps } from "../lib/apps";
import { focusNear } from "../lib/focusNear";
import { useEscapeHold } from "../lib/escape";

function accountLabel(account = "", prefix = "Connected") {
  const identity = (account ?? "").trim().replace(/^logged in(?: using| with)?(?:\s+|$)/i, "");
  return [prefix, identity].filter(Boolean).join(" · ");
}

const loginChecks = new Map<string, Promise<CliStatus | null>>();

function checkLogin(kind: "claude" | "codex", profile: Profile, fresh = false) {
  const key = `${kind}-${profile}`;
  const pending = loginChecks.get(key);
  if (pending && !fresh) return pending;
  const check = cliStatus(kind, profile, true).catch(() => null);
  loginChecks.set(key, check);
  void check.finally(() => {
    if (loginChecks.get(key) === check) loginChecks.delete(key);
  });
  return check;
}

function LoginStatus({ kind, alterProfile = false, context = "saved" }: {
  alterProfile?: Profile;
  kind: "claude" | "codex";
  context?: "saved" | "choice";
}) {
  const [status, setStatus] = useState<CliStatus | null>();
  useEffect(() => {
    let version = 0;
    const refresh = async () => {
      const id = ++version;
      const next = await checkLogin(kind, alterProfile);
      if (id === version) setStatus(next);
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { version++; window.removeEventListener("focus", refresh); };
  }, [kind, alterProfile]);
  const label = status === undefined ? "Checking…"
    : !status ? "Check unavailable"
    : !status.installed ? context === "choice" ? "Not on this computer yet" : "Install or locate"
    : status.signedIn === false ? "Sign in required"
    : status.signedIn !== true ? "Check sign-in"
    : context === "saved" ? accountLabel(status.account) : "Available";
  return (
    <>
      <span className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--txt-dim)]" title={label}>
        {context === "saved" && status?.installed && status.signedIn && <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-emerald-500" />}
        <span className="truncate">{label}</span>
      </span>
      {context === "choice" && (
        <span className="mt-2 flex items-center gap-1 text-[0.8125rem] font-medium">
          {status && !status.installed ? "Install" : "Review and connect"} <span aria-hidden className="shrink-0 text-[var(--txt-dim)]"><IconChevronRight /></span>
        </span>
      )}
    </>
  );
}

function LocalAgentCard({
  kind, claudeApi, alterProfile = false, isNew, onReady, onConnected, onSwitched, onIdentityChange, existingProfile, busy,
}: {
  kind: "claude" | "codex";
  claudeApi: boolean;
  alterProfile?: Profile;
  isNew: boolean;
  busy: boolean;
  existingProfile: boolean;
  onReady: (ready: boolean) => void;
  onConnected: () => void;
  onSwitched: () => void;
  onIdentityChange: () => void;
}) {
  const [status, setStatus] = useState<CliStatus | null>(null);
  const [checkFailed, setCheckFailed] = useState(false);
  const connected = useRef(onConnected);
  connected.current = onConnected;
  const switched = useRef(onSwitched);
  switched.current = onSwitched;
  const [signing, setSigning] = useState(false);
  const [switchError, setSwitchError] = useState(false);
  const [loginUrl, setLoginUrl] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const name = kind === "claude" ? "Claude Code" : "Codex";
  const signingRef = useRef(false);
  const switching = useRef(false);
  const request = useRef(0);
  const load = async (fresh = false) => {
    const current = ++request.current;
    setCheckFailed(false);
    const s = await checkLogin(kind, alterProfile, fresh);
    if (current !== request.current) return;
    setStatus(s);
    setCheckFailed(!s);
    return s;
  };
  useEffect(() => {
    void load();
    const onFocus = () => {
      if (!signingRef.current) void load();
    };
    window.addEventListener("focus", onFocus);
    let un: (() => void) | undefined;
    let gone = false;
    void listen<{ kind: string; url: string; alterProfile?: Profile }>("alter://cli-login-url", (e) => {
      if (e.payload.kind === kind && (e.payload.alterProfile || false) === (alterProfile || switching.current)) setLoginUrl(e.payload.url);
    }).then((u) => (gone ? u() : (un = u)));
    return () => {
      gone = true;
      request.current++;
      window.removeEventListener("focus", onFocus);
      un?.();
    };
  }, [kind, alterProfile]);
  const signIn = async (change = false) => {
    if (signingRef.current) return;
    const reuse = change && !alterProfile && existingProfile;
    if (change) {
      const prompt = reuse ? "Use the connected Alter profile instead of this terminal connection?"
        : "Sign in to a different " + name + " account for Alter?";
      if (!await confirmDialog(prompt + " Your terminal login stays unchanged. Existing chats, scheduled messages and routines will use the new account. Automatic retries will be cancelled.", { confirmLabel: "Switch account" })) return;
    }
    if (!change && !isNew && status?.signedIn) {
      const scope = alterProfile ? "This refreshes your Alter profile only." : "This refreshes the login shared with your terminal.";
      if (!await confirmDialog("Sign in again with the same " + name + " account? " + scope, { confirmLabel: "Sign in again" })) return;
    }
    switching.current = change;
    setSwitchError(change);
    setSigning(true);
    signingRef.current = true;
    setProblem(null);
    setLoginUrl(null);
    try {
      const before = request.current;
      if (!reuse) await cliLogin(kind, alterProfile || change);
      if (change) {
        const next = await checkLogin(kind, alterProfile || true, true);
        if (request.current !== before) return;
        if (!next?.installed || next.signedIn !== true) throw new Error(reuse ? "Sign in to the saved Alter profile first." : "Couldn’t verify the new account. Try again.");
        switched.current();
        void load(true);
        return;
      }
      if (before !== request.current) return;
      const login = await load(true);
      if (!login?.installed || login.signedIn !== true) return;
      if (isNew) connected.current();
      else if (status?.account && login.account && status.account !== login.account) onIdentityChange();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setSigning(false);
      signingRef.current = false;
      switching.current = false;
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
      await load(true);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    }
  };
  const signedIn = status?.signedIn === true;
  const ready = !!status?.installed && (claudeApi || signedIn) && !signing;
  useEffect(() => {
    onReady(ready);
    return () => onReady(false);
  }, [ready, onReady]);
  return (
    <div className="space-y-1 border-b border-[var(--bd-soft)] py-4">
      <div className="flex items-center gap-6">
        <p className="flex-1 text-sm text-[var(--txt)]">{claudeApi ? name : alterProfile ? profileName(alterProfile) : "Terminal account"}</p>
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
        {status?.installed && !claudeApi && !signedIn && (
          <button
            onClick={() => void signIn()}
            disabled={signing}
            className="rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {signing ? "Waiting for your browser…" : "Sign in"}
          </button>
        )}
      </div>
      {checkFailed ? (
        <p className="text-[0.8125rem] text-[var(--danger)]">
          Couldn’t check {name}. <button className="underline" onClick={() => void load()}>Retry</button>
        </p>
      ) : !status ? (
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">Checking…</p>
      ) : !status.installed ? (
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">
          {name} is not on this computer yet.
          {!problem && <>
            {" "}Install opens a Terminal window and runs {kind === "claude" ? "Anthropic's installer" : "npm install -g @openai/codex"} for you. Already have it? Use Locate and pick the {kind} file or the app.
          </>}
        </p>
      ) : claudeApi ? (
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">{name} installed</p>
      ) : isNew && signedIn && !status.account?.trim() ? null : (
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">
          <span className={signedIn ? (isNew || !ready ? "text-[var(--txt-dim)]" : "text-[var(--ok)]") : "text-[var(--danger)]"}>
            {status.signedIn === false
              ? "Sign in required"
              : !signedIn ? "Couldn’t confirm sign-in"
              : isNew ? accountLabel(status.account, "")
              : accountLabel(status.account)}
          </span>
        </p>
      )}
      {installing && status && !status.installed && (
        <p className="text-[0.8125rem] text-[var(--txt-dim)]">
          Installing in Terminal with <code className="text-xs">{installing}</code>. When it finishes, come back here. Alter checks again when you switch to it.
        </p>
      )}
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
        <p className="text-[0.8125rem] text-[var(--danger)]">
          {problem}{" "}
          {status && !status.installed && kind === "codex" && <button onClick={() => void invoke("open_external", { url: "https://openai.com/codex" })} className="underline hover:opacity-80">
            Get the Codex app
          </button>}
          {status?.installed && !alterProfile && !switchError && <button onClick={() => void cliLoginTerminal(kind).catch((e) => setProblem(e instanceof Error ? e.message : String(e)))} className="underline hover:opacity-80">
            Sign in from Terminal instead
          </button>}
        </p>
      )}
      {!isNew && status?.installed && !claudeApi && (
        busy ? <p className="mt-2 text-xs text-[var(--txt-dim)]">Finish active chats before switching accounts.</p>
          : <>
            <button disabled={signing} className={action + " mt-2 disabled:opacity-50"} onClick={() => void signIn(true)}>Switch account</button>
            {signedIn && (
              <details className="pt-2 text-[0.8125rem] text-[var(--txt-dim)]">
                <summary className="cursor-pointer">Account options</summary>
                <button disabled={signing} className={action + " mt-2 disabled:opacity-50"} onClick={() => void signIn()}>Sign in again</button>
              </details>
            )}
          </>
      )}
    </div>
  );
}

export type Theme = "system" | "light" | "dark";

export type SettingsTab = "general" | "connections" | "projects" | "memory" | "shortcuts" | "support" | "extension" | "skills" | "routines" | "connectors" | "plugins";

const NAV: { heading: string; items: { id: SettingsTab; label: string; icon: React.ReactNode }[] }[] = [
  {
    heading: "Settings",
    items: [
      { id: "general", label: "General", icon: <IconSettings /> },
      { id: "connections", label: "Connections", icon: <IconPlug /> },
      { id: "projects", label: "Projects", icon: <IconFolder /> },
      { id: "memory", label: "Memory", icon: <IconBookmark /> },
      { id: "shortcuts", label: "Shortcuts", icon: <IconCommand /> },
    ],
  },
  {
    heading: "Agents",
    items: [
      { id: "support", label: "Support agent", icon: <IconLifebuoy /> },
      { id: "extension", label: "Browser extension", icon: <IconGlobe /> },
    ],
  },
  {
    heading: "Customize",
    items: [
      { id: "skills", label: "Skills", icon: <IconSparkles /> },
      { id: "routines", label: "Routines", icon: <IconClock /> },
      { id: "connectors", label: "Connectors", icon: <IconBlocks /> },
      { id: "plugins", label: "Plugins", icon: <IconPuzzle /> },
    ],
  },
];


const keyLocation = (value: string) => isSystemKey(value) ? "System credential store" : "Alter settings";
function serverOrigin(value: string) {
  try { return new URL(value).origin; } catch { return ""; }
}

export type ConnectionForm = Connection & { envForm: EnvForm; systemKey?: boolean; isNew: boolean; claudeApi: boolean; local: boolean };

interface Props {
  installedSkills?: { name: string }[];
  onPluginsChange?: () => void;
  connectionDraft: React.MutableRefObject<ConnectionForm | null>;
  connectorProblems: Record<string, string>;
  apps: Apps;
  settings: Settings;
  memories: MemoryItem[];
  projects: Project[];
  onProjectsChange: (projects: Project[]) => void;
  onSave: (s: Settings) => void;
  onAccountSwitch: (previous: Connection, next: Connection) => void;
  chatOpen: boolean;
  worktrees: React.ComponentProps<typeof Worktrees>;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  busyConnections: Set<string>;
  onDeleteMemory: (id: string) => void;
  onAddMemory: (text: string) => void;
  onEditMemory: (id: string, text: string) => void;
  onImportMemories: (texts: string[]) => void;
  skills: Skill[];
  onSkillsChange: (s: Skill[]) => void;
  routines: Routine[];
  routinesInitialId?: string;
  onRoutinesChange: (r: Routine[]) => void;
  onRunRoutine: (r: Routine) => void;
  parseRoutine: (description: string, connectionId: string) => Promise<Partial<Routine> | null>;
  onClose: () => void;
  tab: SettingsTab;
  setTab: (tab: SettingsTab) => void;
  projectsInitialId?: string | null;
  onNewChat: (project: Project) => void;
}

const connectionProviders = [
  { name: "Claude Code", detail: "Needs a Claude plan or a Claude API key", kind: "claude", matches: isClaudeCodeUrl },
  { name: "Codex", detail: "Needs a ChatGPT plan", kind: "codex", matches: isCodexUrl },
  { name: "Custom API", detail: "OpenAI-compatible API or local model" },
] as const;

function ConnectionPicker({ connections, applyPreset, addConnection }: {
  connections: Connection[];
  applyPreset: (name: string, profile?: Profile) => void;
  addConnection: () => void;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const first = !connections.length;
  const row = "flex w-full min-w-0 items-center gap-3 px-4 text-left hover:bg-[var(--panel-2)] focus-visible:outline-offset-[-2px]";
  const arrow = <span aria-hidden className="shrink-0 text-[var(--txt-dim)]"><IconChevronRight /></span>;
  const hasDeepSeek = connections.some(c => bareUrl(c.baseUrl) === PROVIDER_PRESETS.DeepSeek.baseUrl);
  return (
    <div className="mt-3">
      {!first && (
        <button data-add-connection className={action} aria-expanded={adding} onClick={() => { setAdding(!adding); setExpanded(null); }}>
          {adding ? "Cancel" : "Add connection"}
        </button>
      )}
      {(first || adding) && (
        <div className="mt-3 divide-y divide-[var(--bd-soft)] overflow-hidden rounded-xl border border-[var(--bd)]">
          {connectionProviders.map(provider => {
            const { name, detail } = provider;
            const open = expanded === name;
            const saved = "kind" in provider ? connections.filter(c => provider.matches(c.baseUrl)) : [];
            const terminal = saved.some(c => !c.alterProfile && (name === "Codex" || !c.apiKey));
            const api = saved.some(c => c.apiKey);
            const free = "kind" in provider ? freeProfile(connections, provider.kind === "codex" ? CODEX_URL : CLAUDE_CODE_URL) : false;
            return (
              <div key={name}>
                <button className={row + " py-3"} aria-label={name} aria-describedby={"kind" in provider ? provider.kind + "-detail" : "api-detail"} aria-expanded={open} onClick={() => setExpanded(open ? null : name)}>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{name}</span>
                    <span id={"kind" in provider ? provider.kind + "-detail" : "api-detail"} className="mt-0.5 block text-[0.8125rem] text-[var(--txt-dim)]">
                      {saved.length ? "Add another sign-in method" : detail}
                    </span>
                  </span>
                  <span className={open ? "rotate-90" : ""}>{arrow}</span>
                </button>
                {open && (
                  <div className="bg-[var(--panel)] px-2 pb-2 pt-1">
                    {"kind" in provider ? (
                      <>
                        <div className="grid gap-2 [grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr))]">
                          {[false, true].map(isProfile => {
                            const added = !isProfile && terminal;
                            const label = isProfile ? profileName(free) : "Terminal account";
                            const id = isProfile ? "alter-profile" : "terminal-account";
                            return (
                              <button key={label} aria-labelledby={id} aria-describedby={id + "-info"} disabled={added}
                                className="min-w-0 rounded-lg border border-[var(--bd)] p-3 text-left enabled:hover:bg-[var(--panel-2)] disabled:text-[var(--txt-dim)]"
                                onClick={() => applyPreset(name + (isProfile ? " (Alter profile)" : " (local)"), isProfile && free)}>
                                <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                                  <span id={id}>{label}</span>
                                  {!isProfile && !added && <span className="rounded-md bg-[var(--panel-2)] px-1.5 py-px text-xs font-normal text-[var(--txt-dim)]">Recommended</span>}
                                </span>
                                <span id={id + "-info"} className="block">
                                  <span className="my-1 block text-xs text-[var(--txt-dim)]">
                                    {isProfile ? free === true ? "Sign in separately for Alter." : "Sign in with one more account." : "Use your terminal sign-in."}
                                  </span>
                                  {added ? <span className="block text-xs">Already added</span> : <LoginStatus kind={provider.kind} alterProfile={isProfile && free} context="choice" />}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                        {provider.kind === "claude" && !api && (
                          <button className="mt-1 w-full rounded-lg px-3 py-2 text-left text-[0.8125rem] hover:bg-[var(--panel-2)]" onClick={() => applyPreset("Claude Code (API)")}>
                            Use a Claude API key
                          </button>
                        )}
                      </>
                    ) : (
                      ["DeepSeek", "Ollama", "LM Studio", "Other"].map(option => option === "DeepSeek" && hasDeepSeek ? null : (
                        <button key={option} className={row + " justify-between rounded-lg py-2 text-sm"} onClick={option === "Other" ? addConnection : () => applyPreset(option)}>
                          {option}{arrow}
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

const bareUrl = (url: string) => url.trim().replace(/\/(v1\/?)?$/, "");
const presetModels = (baseUrl: string) => Object.values(PROVIDER_PRESETS).find(p => bareUrl(p.baseUrl) === bareUrl(baseUrl))?.models ?? [];

function chatEndpoint(value: string): { base?: string; problem?: string; suggestion?: string } {
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    const path = url.pathname.replace(/\/+$/, "");
    const base = url.origin + path;
    const incompatible = path.match(/\/(responses|messages)$/i)?.[1];
    if (incompatible) {
      const name = incompatible.toLowerCase() === "responses" ? "OpenAI Responses" : "Anthropic Messages";
      return { base, problem: `This is an ${name} URL. Enter a base URL that supports OpenAI Chat Completions.` };
    }
    if (/\/chat\/completions$/i.test(path)) {
      return { base, problem: "Alter adds /chat/completions automatically.", suggestion: base.replace(/\/chat\/completions$/i, "") };
    }
    if (url.username || url.password || /[?#]/.test(value)) {
      return { base, problem: "Remove credentials, query parameters and fragments from the base URL.", suggestion: base };
    }
    return { base };
  } catch {
    return { problem: "Enter a valid HTTP or HTTPS base URL." };
  }
}

const CLAUDE_API = "https://api.anthropic.com";

function connectionFailure(raw: string, finding: boolean, baseUrl: string) {
  if (/error sending request/i.test(raw)) {
    let host = "";
    try { host = new URL(baseUrl).host; } catch {}
    if (!isLoopbackEndpoint(baseUrl)) return `Alter couldn't reach ${host || "the server"}. Check ${baseUrl === CLAUDE_API ? "" : "the Base URL and "}your internet connection.`;
    const app = ["Ollama", "LM Studio"].find((name) => serverOrigin(PROVIDER_PRESETS[name].baseUrl) === serverOrigin(baseUrl));
    return `Nothing is running at ${host}. Start ${app ?? "your local server"}, then try again.`;
  }
  const status = raw.match(/^HTTP (\d{3})\b/)?.[1];
  if (status === "401" && baseUrl === CLAUDE_API) return "Claude rejected this API key (HTTP 401). Check the key and try again.";
  if (status === "401") return "The server rejected the API key (HTTP 401). Check the key and Base URL.";
  if (status === "403") return finding
    ? "The server denied access to the model list (HTTP 403). Check the API key or enter a model ID manually."
    : "The server denied access (HTTP 403). Check the API key or use Find models to choose another model.";
  if (status === "404") return finding
    ? "The server has no model list at this URL (HTTP 404). Check the Base URL or enter a model ID manually."
    : "The server couldn't find the model or endpoint (HTTP 404). Check the model ID and Base URL.";
  if (status === "429") return "The provider's request limit was reached (HTTP 429). Check your quota or try again later.";
  if (status?.startsWith("5")) return `The server couldn't complete the request (HTTP ${status}). Try again later.`;
  const body = raw.replace(/^HTTP \d{3}\s*—\s*/, "").trim();
  if (!body.startsWith("{")) return raw;
  try {
    const data = JSON.parse(body);
    const detail = data.error?.message ?? data.message ?? data.error;
    if (typeof detail === "string" && detail.trim()) return status ? `${detail} (HTTP ${status})` : detail;
  } catch {}
  return `The server rejected the request${status ? ` (HTTP ${status})` : ""}. Check the connection details.`;
}

export default function SettingsPanel({ connectorProblems, apps, installedSkills, onPluginsChange,
  connectionDraft, settings, memories, projects, onProjectsChange, onSave, onAccountSwitch, chatOpen, worktrees, theme, setTheme, busyConnections, onDeleteMemory, onAddMemory, onEditMemory, onImportMemories, skills, onSkillsChange, routines, routinesInitialId, onRoutinesChange, onRunRoutine, parseRoutine, onClose, tab, setTab, projectsInitialId, onNewChat }: Props) {
  const content = useRef<HTMLDivElement>(null);
  const reviewOn = !!installedSkills?.some((s) => s.name === "frappe-pr-review");
  const supportOn = !!installedSkills?.some((s) => s.name === "frappe-support-diagnosis");
  const [draft, setDraft] = useState<Settings>(settings);
  useEffect(() => {
    setDraft((d) => (d.connectors === settings.connectors ? d : { ...d, connectors: settings.connectors }));
  }, [settings.connectors]);
  const [newMemory, setNewMemory] = useState("");
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [testing, setTesting] = useState<"models" | "chat" | "stream" | null>(null);
  const [foundModels, setFoundModels] = useState<string[] | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string; fixUrl?: string } | null>(null);
  const testMessage = useRef<HTMLSpanElement>(null);
  const [savingKey, setSavingKey] = useState(false);
  const [checkingKey, setCheckingKey] = useState(false);
  const [saveAnyway, setSaveAnyway] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [form, setForm] = useState<ConnectionForm | null>(() => connectionDraft.current);
  React.useLayoutEffect(() => {
    content.current?.scrollTo(0, 0);
  }, [tab, form?.id]);
  const [agentReady, setAgentReady] = useState(false);
  const editedId = useRef<string | null>(null);
  useEffect(() => {
    if (tab !== "connections") return;
    if (form) {
      editedId.current = form.id;
      document.getElementById("connection-name")?.focus();
    } else if (editedId.current) {
      const target = content.current?.querySelector<HTMLElement>(`[data-connection="${editedId.current}"], [data-add-connection]`);
      editedId.current = null;
      target?.focus();
    }
  }, [tab, form?.id]);
  const [justConnected, setJustConnected] = useState(false);
  const leaveForm = useRef(async () => {});
  useEscapeHold(form !== null && tab === "connections", () => void leaveForm.current());
  const [bridge, setBridge] = useState<{ port: number; token: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [memoryNote, setMemoryNote] = useState<{ id: string; text: string } | null>(null);
  const duplicateMemory = memories.some((m) => sameMemory(m.text, newMemory));
  const [memoryImport, setMemoryImport] = useState(false);
  const [browserNote, setBrowserNote] = useState<string | null>(null);
  const [openingBrowser, setOpeningBrowser] = useState(false);
  const [browserApp, setBrowserApp] = useState<string | null>(null);
  type VersionInfo = { windows?: boolean; root: string; head: string; version: string; releases: boolean; autoSupported: boolean; autoEnabled: boolean; debPackage: boolean };
  const [version, setVersion] = useState<VersionInfo | null>(null);
  const [updating, setUpdating] = useState(false);
  const [savingAuto, setSavingAuto] = useState(false);
  const [autoError, setAutoError] = useState(false);
  const toggleAutoUpdate = async () => {
    if (!version?.autoSupported || savingAuto) return;
    const enabled = !version.autoEnabled;
    setSavingAuto(true);
    setAutoError(false);
    try {
      await invoke("set_auto_update", { enabled });
      setVersion((current) => current && { ...current, autoEnabled: enabled });
    } catch {
      setAutoError(true);
    } finally {
      setSavingAuto(false);
    }
  };
  const [updateNote, setUpdateNote] = useState<{ ok: boolean; text: string; url?: string; deb?: string } | null>(null);
  const [updatePhase, setUpdatePhase] = useState("idle");
  useEffect(() => {
    void invoke<VersionInfo>("app_version_info").then(setVersion).catch(() => {});
    const apply = (u: { phase?: string; text: string }) => {
      if (!u.phase) return;
      setUpdatePhase(u.phase);
      if (u.text) setUpdateNote({ ok: u.phase !== "error" && !/failed|couldn['’]t|skipped/i.test(u.text), text: u.text });
    };
    let un: (() => void) | undefined;
    let gone = false;
    let received = false;
    void listen<{ phase?: string; text: string }>("alter://update", (e) => {
      received = true;
      apply(e.payload);
    }).then(async (unsubscribe) => {
      if (gone) return unsubscribe();
      un = unsubscribe;
      const current = await invoke<{ phase: string; text: string }>("update_status");
      if (!gone && !received) apply(current);
    }).catch(() => {});
    return () => {
      gone = true;
      un?.();
    };
  }, []);
  const phaseLabels: Record<string, string> = {
    checking: "Checking…",
    building: "Building…",
    downloading: "Downloading…",
    ready: version?.autoSupported ? "Waiting…" : "Restarting…",
    installing: "Installing…",
  };
  const updateLabel = phaseLabels[updatePhase] || (updating ? "Checking…" : "");
  const forceReady = version?.autoSupported && updatePhase === "ready";
  const forceUpdate = async () => {
    if (!await confirmDialog("Stop all running chats and background tasks to update Alter now? Unfinished work may be lost. Cancel to keep waiting.", { confirmLabel: "Stop and update", destructive: true })) return;
    setUpdating(true);
    try {
      keepAllLive();
      await storage.saveBeforeRestart();
      await invoke("force_update");
    } catch (e) {
      setUpdateNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setUpdating(false);
    }
  };
  const runUpdate = async () => {
    setUpdating(true);
    setUpdateNote(null);
    try {
      if (version?.releases) {
        setUpdateNote(await checkRelease(version.version, version.debPackage));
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
  const [tabsLinked, setTabsLinked] = useState(false);
  useEffect(() => {
    const check = () => void invoke<{ connected: boolean }>("tab_control_status").then((s) => setTabsLinked(s.connected)).catch(() => {});
    check();
    const t = window.setInterval(check, 5000);
    return () => window.clearInterval(t);
  }, []);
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
  const testStream = useRef<AbortController | null>(null);
  useEffect(() => {
    setTesting(null);
    return () => {
      testVersion.current++;
      testStream.current?.abort();
    };
  }, [tab]);
  const editConnection = (next: typeof form, remember = true) => {
    setKeyError(null);
    if (form && next && next.id === form.id && isSystemKey(next.apiKey) && serverOrigin(next.baseUrl) !== serverOrigin(form.baseUrl)) {
      next = { ...next, apiKey: "" };
    }
    if (next?.id !== form?.id || next?.baseUrl !== form?.baseUrl || next?.apiKey !== form?.apiKey) setFoundModels(null);
    connectionDraft.current = remember ? next : null;
    testVersion.current++;
    testStream.current?.abort();
    setTesting(null);
    setTestResult(null);
    setSaveAnyway(false);
    setForm(next);
  };
  const connectionError = ({ baseUrl, model, apiKey, name, claudeApi, local, alterProfile }: Connection & { claudeApi?: boolean; local?: boolean }, requireModel = true) => {
    if (local ?? isLocalAgentUrl(baseUrl)) {
      return !alterProfile && isClaudeCodeUrl(baseUrl) && (claudeApi ?? name === "Claude Code (API)") && !apiKey.trim() ? "Enter a Claude API key." : "";
    }
    const { problem } = chatEndpoint(baseUrl);
    if (problem) return problem;
    if (requireModel && !model.trim()) return "Enter a model name.";
    return isLoopbackEndpoint(baseUrl) || apiKey.trim() ? "" : "Enter an API key.";
  };
  const runTest = async (kind: NonNullable<typeof testing>) => {
    if (!form) return;
    const version = ++testVersion.current;
    const finding = kind === "models";
    const settings = { baseUrl: form.baseUrl.trim(), apiKey: form.apiKey.trim(), model: finding ? "" : form.model.trim() };
    setTesting(kind);
    setTestResult(null);
    let timeout: number | undefined;
    try {
      if (kind === "stream") {
        const controller = new AbortController();
        testStream.current = controller;
        timeout = window.setTimeout(() => {
          if (version !== testVersion.current) return;
          testVersion.current++;
          controller.abort();
          setTesting(null);
          setTestResult({ ok: false, msg: "No complete stream after 30 seconds. Check the server and try again." });
        }, 30_000);
        const reply = await streamChat(settings, [{ role: "user", content: "ping" }], () => {}, controller.signal, false, newId());
        if (version !== testVersion.current) return;
        setTestResult(reply.streamed
          ? { ok: true, msg: "Stream complete. Received text from the model." }
          : { ok: false, msg: "No streamed text received. Check that the server supports streaming Chat Completions." });
        return;
      }
      const result = await testConnection(settings, form.alterProfile);
      if (version !== testVersion.current) return;
      if (Array.isArray(result)) {
        const models = [...new Set(result.map(id => id.trim()).filter(Boolean))];
        setFoundModels(models);
        const msg = models.length
          ? `${models.length} model${models.length === 1 ? "" : "s"} found. Choose one in Model.`
          : "No models found. Enter a model ID manually.";
        setTestResult({ ok: true, msg });
      } else {
        setTestResult({ ok: true, msg: result.replace(/^Connected\b/, "Test passed") });
      }
    } catch (e) {
      const raw = e instanceof Error ? e.message : String(e);
      const msg = form.local ? raw : connectionFailure(raw, finding, settings.baseUrl);
      const hinted = raw.match(/use\s+(\/[\w./-]*?)\/chat\/completions/i)?.[1];
      let fixUrl: string | undefined;
      try {
        const cur = form?.baseUrl ?? draft.baseUrl;
        if (hinted) fixUrl = new URL(cur).origin + hinted;
        if (fixUrl === cur.replace(/\/+$/, "")) fixUrl = undefined;
      } catch {}
      if (version === testVersion.current) setTestResult({ ok: false, msg, fixUrl });
    } finally {
      window.clearTimeout(timeout);
      if (version === testVersion.current) {
        testStream.current = null;
        setTesting(null);
      }
    }
  };

  useEffect(() => {
    isEnabled()
      .then(setAutostart)
      .catch(() => setAutostart(null));
  }, []);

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
  const currentId = draft.activeConnectionId ?? conns[0]?.id;
  const activeId = draft.defaultConnectionId ?? currentId;
  const firstSetup = conns.length === 0 || (conns.length === 1 && conns[0].name === "Default" && !conns[0].apiKey &&
    conns[0].baseUrl === DEFAULT_SETTINGS.baseUrl && conns[0].model === DEFAULT_SETTINGS.model);
  const syncedConnections = () =>
    conns.map((c) =>
      c.id === currentId ? { ...c, baseUrl: draft.baseUrl, apiKey: draft.apiKey } : c
    );

  const makeDefault = (id: string) => {
    const synced = syncedConnections();
    const target = synced.find((c) => c.id === id);
    if (!target) return;
    persistConnections({
      ...draft, connections: synced, defaultConnectionId: id,
      ...(chatOpen ? {} : { activeConnectionId: id, baseUrl: target.baseUrl, apiKey: target.apiKey, model: target.model }),
    });
    setTestResult(null);
  };
  const openForm = (f: Connection & { systemKey?: boolean }, isNew: boolean) => {
    editConnection({ ...f, envForm: envForm(f.env), isNew, systemKey: isSystemKey(f.apiKey) || (f.systemKey ?? isNew), local: isLocalAgentUrl(f.baseUrl), claudeApi: !f.alterProfile && isClaudeCodeUrl(f.baseUrl) && (!!f.apiKey || f.name === "Claude Code (API)") }, false);
  };
  const addConnection = () => openForm({ id: newId(), name: "", baseUrl: "", apiKey: "", model: "" }, true);
  const discardKey = async (reference: string) => {
    try {
      await dropKey(reference);
    } catch {
      setKeyError("An unused key could not be removed from the system credential store.");
    }
  };
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => { closed.current = true; };
  }, []);
  const persistConnections = (next: Settings, openChat = false) => {
    if (closed.current || !storage.saveSettings(next)) {
      setKeyError("Could not save settings. Your previous connections are unchanged.");
      return false;
    }
    void invoke("set_agent_env", { setups: agentEnvs(next.connections) }).catch(() => {});
    setDraft(next);
    editConnection(null);
    if (openChat) {
      onSave(next);
      onClose();
    }
    for (const key of new Set(conns.map(c => c.apiKey))) {
      if (isSystemKey(key) && !next.connections?.some(c => c.apiKey === key)) void discardKey(key);
    }
    void dropUnused(envHolders(conns), envHolders(next.connections));
    return true;
  };
  const envChanged = (f: ConnectionForm) => JSON.stringify(f.envForm) !== JSON.stringify(envForm(f.env));
  const saveForm = async () => {
    if (!form || savingKey || checkingKey || connectionError(form) || (form.local && envProblem(form.envForm, form, syncedConnections()))) return;
    setKeyError(null);
    const conn = { id: form.id, alterProfile: form.alterProfile, claudeInChrome: form.claudeInChrome, name: form.name.trim() || form.model || "Connection", baseUrl: form.baseUrl.trim(), apiKey: form.apiKey.trim(), model: form.model.trim(), env: form.env };
    const version = testVersion.current;
    const old = syncedConnections().find((c) => c.id === form.id);
    const changed = form.isNew || old?.apiKey !== conn.apiKey || old?.baseUrl !== conn.baseUrl;
    if (changed && (!form.local || (form.claudeApi && !ownAddress(form.envForm.env))) && !foundModels && !saveAnyway) {
      setCheckingKey(true);
      setTestResult(null);
      try {
        await testConnection({ baseUrl: conn.baseUrl, apiKey: conn.apiKey, model: "" });
      } catch (e) {
        if (testVersion.current !== version) return;
        const raw = e instanceof Error ? e.message : String(e);
        setTestResult({ ok: false, msg: connectionFailure(raw, true, form.claudeApi ? CLAUDE_API : conn.baseUrl) });
        setSaveAnyway(!/^HTTP 401\b/.test(raw));
        requestAnimationFrame(() => testMessage.current?.scrollIntoView({ block: "center" }));
        return;
      } finally {
        setCheckingKey(false);
      }
      if (testVersion.current !== version) return;
    }
    let created: string | undefined;
    if (form.systemKey && conn.apiKey && !isSystemKey(conn.apiKey)) {
      setSavingKey(true);
      try {
        const reference = await invoke<string>("store_api_key", { url: conn.baseUrl, key: conn.apiKey });
        if (!reference || !isSystemKey(reference)) throw new Error("The system credential store is unavailable.");
        if (testVersion.current !== version) {
          void discardKey(reference);
          return;
        }
        created = conn.apiKey = reference;
      } catch (error) {
        if (testVersion.current === version) setKeyError(`${error instanceof Error ? error.message : error} Or turn off Use system credential store.`);
        return;
      } finally {
        setSavingKey(false);
      }
    }
    if (form.local && envChanged(form)) {
      setSavingKey(true);
      try {
        const env = await savedEnv(form.envForm, form.env);
        if (testVersion.current !== version) {
          void dropUnused(envHolders([{ ...conn, env }]), envHolders(latest.current.connections));
          if (created) void discardKey(created);
          return;
        }
        conn.env = env;
      } catch (error) {
        if (testVersion.current === version) setKeyError(`${error instanceof Error ? error.message : error} Or turn off Use system credential store.`);
        if (created) void discardKey(created);
        return;
      } finally {
        setSavingKey(false);
      }
    }
    const now = latest.current;
    const synced = now.connections;
    const next = firstSetup ? [conn] : form.isNew ? [...synced, conn] : synced.map((c) => (c.id === conn.id ? { ...c, ...conn } : c));
    const top = firstSetup || conn.id === currentId ? conn : null;
    const sameModel = !firstSetup && form.model === conns.find((c) => c.id === conn.id)?.model;
    const saved = persistConnections({
      ...now,
      connections: next,
      ...(top ? { activeConnectionId: top.id, baseUrl: top.baseUrl, apiKey: top.apiKey, model: sameModel ? now.model : top.model } : {}),
      ...(firstSetup ? { defaultConnectionId: conn.id } : {}),
    }, firstSetup && (!form.local || !!form.claudeApi));
    if (!saved && created) void discardKey(created);
    if (!saved) void dropUnused(envHolders([conn]), envHolders(conns));
    if (saved && firstSetup) setJustConnected(true);
  };
  const whole = { ...draft, connections: syncedConnections() };
  const latest = useRef(whole);
  latest.current = whole;
  const applySettings = (edit: (s: Settings) => Settings) => {
    const next = edit(latest.current);
    if (closed.current || !storage.saveSettings(next)) return null;
    setDraft(next);
    return next;
  };
  const moveKeys = { settings: whole, apply: applySettings };
  const replaceConnection = (id: string, replacement?: Connection) => {
    const synced = syncedConnections();
    const reuse = replacement && id !== replacement.id && synced.some(c => c.id === replacement.id);
    const remaining = synced.flatMap(c => c.id !== id ? [c] : replacement && !reuse ? [replacement] : []);
    const next = replacement ?? remaining.find(c => c.id === activeId) ?? remaining[0];
    return persistConnections({
      ...draft, connections: remaining,
      defaultConnectionId: id === activeId ? next?.id : draft.defaultConnectionId,
      ...(id === currentId || !remaining.length ? {
        activeConnectionId: next?.id, baseUrl: next?.baseUrl ?? "", apiKey: next?.apiKey ?? "", model: replacement?.id === id ? draft.model : next?.model ?? "",
      } : {}),
    });
  };
  const deleteConnection = async (connection: Connection, agent: boolean) => {
    const verb = agent ? "Disconnect" : "Delete";
    const message = agent ? 'Disconnect "' + connection.name + '" from Alter? Your chats and terminal login stay intact.'
      : 'Delete the connection "' + connection.name + '"? Chats that used it keep their history.';
    const affected = routines.filter(r => r.enabled && r.connectionId === connection.id).map(r => `"${r.name}"`);
    const shown = affected.length > 3 ? [...affected.slice(0, 2), `${affected.length - 2} more`] : affected;
    const one = affected.length === 1;
    const stops = affected.length ? ` ${one ? "The routine" : "The routines"} ${[shown.slice(0, -1).join(", "), ...shown.slice(-1)].filter(Boolean).join(" and ")} will stop until you choose another connection for ${one ? "it" : "them"}.` : "";
    const next = connection.id === activeId && conns.find(c => c.id !== connection.id);
    const moves = next ? ` New chats will use "${next.name}".` : "";
    if (await confirmDialog(message + stops + moves, { confirmLabel: verb, destructive: true })) replaceConnection(connection.id);
  };
  // A preset spins up its own connection (or fills the current empty one) so it
  // never overwrites a configured connection like a gateway or Claude Code.
  const applyPreset = (name: string, profile?: Profile) => {
    const preset = PROVIDER_PRESETS[name];
    if (!preset) return;
    const [baseUrl, model] = [preset.baseUrl, preset.models[0] ?? ""];
    name = profile ? name.replace("Alter profile", profileName(profile)) : name.replace(/ \(local\)$/, "");
    openForm({ id: newId(), name, baseUrl, apiKey: "", model, alterProfile: profile || preset.alterProfile }, true);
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
    <div role="region" aria-label="Settings" className="fixed inset-y-0 right-0 left-[var(--rail-width)] z-20 flex bg-[var(--bg)]">
      <aside className="flex w-[clamp(200px,25vw,256px)] shrink-0 flex-col border-r border-[var(--bd-soft)] bg-[var(--sidebar)]">
        <div data-tauri-drag-region className="h-12 shrink-0" />
        <nav className="flex-1 overflow-y-auto px-2 pb-3">
          {NAV.map((g) => ({ ...g, items: g.items.filter((i) => i.id !== "support" || supportOn) })).map((g) => (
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
                    <span aria-hidden className="grid h-4 w-4 shrink-0 place-items-center text-[var(--txt-dim)] [&_svg]:h-4 [&_svg]:w-4">{it.icon}</span>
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
          <PanelClose label="Close settings" onClose={onClose} />
        </div>
        <div ref={content} className="flex-1 overflow-y-scroll">
          <div className="mx-auto max-w-3xl px-5 pb-12 min-[960px]:px-10">
            {tab !== "skills" && tab !== "routines" && tab !== "connectors" && tab !== "plugins" && <div className="mb-2"><SettingsHeading>{title}</SettingsHeading></div>}

            {tab === "general" && (
              <div>
                {version && (
                  <Row
                    title="Update Alter"
                    desc={
                      <>
                        {version.autoSupported ? (
                          <>Installed version {version.version}.</>
                        ) : version.debPackage ? (
                          <>Installed version {version.version} (.deb). Check for a new package and upgrade with APT to keep your chats and settings.</>
                        ) : version.releases ? (
                          <>Installed version {version.version}. Updates are installed manually from GitHub.</>
                        ) : (
                          <>Updates from <code className="text-xs">{version.root}</code>{version.head ? ` (checkout ${version.head})` : ""}.</>
                        )}
                        {updateNote && (
                          <span role="status" className={`mt-1 block ${updateNote.ok ? "text-[var(--txt-dim)]" : "text-[var(--danger)]"}`}>
                            {updateNote.text}{" "}
                            {updateNote.deb && <code className="my-1 block select-text break-all">sudo apt install ./{updateNote.deb}</code>}
                            {updateNote.url && (
                              <button
                                className="text-[var(--txt)] underline underline-offset-2"
                                onClick={() => void invoke("open_external", { url: updateNote.url })
                                  .catch(() => setUpdateNote({ ...updateNote, ok: false, text: `Open this link in your browser: ${updateNote.url}` }))}
                              >
                                {updateNote.deb ? "Download .deb" : updateNote.ok ? "Get installer" : "Open GitHub"}
                              </button>
                            )}
                          </span>
                        )}
                      </>
                    }
                    control={
                      <button onClick={() => void (forceReady ? forceUpdate() : runUpdate())} disabled={updating || (!forceReady && !!updateLabel)} className={`${action} disabled:opacity-60`}>
                        {forceReady ? "Force update" : updateLabel || (version.releases ? "Check for updates" : "Update")}
                      </button>
                    }
                  />
                )}
                {version?.autoSupported && (
                  <Row
                    title="Update automatically"
                    desc={
                      <>
                        Install verified updates when the window is closed and work has finished. You can still select Update when this is off.
                        {autoError && <span role="alert" className="mt-1 block text-[var(--danger)]">Couldn’t save your preference. Try again.</span>}
                      </>
                    }
                    control={
                      <fieldset disabled={savingAuto} className="disabled:opacity-60">
                        <Switch title="Update automatically" on={version.autoEnabled} onChange={() => void toggleAutoUpdate()} />
                      </fieldset>
                    }
                  />
                )}
                <Row
                  title="Theme"
                  control={
                    <SelectField
                      title="Theme" value={theme} onChange={(value) => setTheme(value as Theme)}
                      options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
                    />
                  }
                />
                <TextSize />
                <ChatSettings value={draft} onChange={setDraft} />
                <Row
                  title="Agent activity"
                  desc="How a chat shows the steps and thinking behind an answer."
                  control={
                    <SelectField
                      title="Agent activity" value={draft.activity ?? "folded"}
                      onChange={(value) => setDraft({ ...draft, activity: value === "open" || value === "hidden" ? value : undefined })}
                      options={[{ value: "folded", label: "Folded" }, { value: "open", label: "Always open" }, { value: "hidden", label: "Answers only" }]}
                    />
                  }
                />
                {version?.windows && (
                  <Row
                    title="Background routines"
                    desc="Run enabled routines while Alter is hidden in the system tray. Turning this off lets the current run finish."
                    control={<Switch title="Background routines" on={!!draft.backgroundRoutines} onChange={() => setDraft({ ...draft, backgroundRoutines: !draft.backgroundRoutines })} />}
                  />
                )}
                {autostart !== null && (
                  <Row
                    title="Launch at login"
                    desc={
                      <>
                        {version?.windows ? "Start Alter in the system tray when you sign in." : "Start Alter in the background so routines and scheduled messages keep running."}
                        {autostartError && <span className="mt-1 block text-[var(--danger)]">{autostartError}</span>}
                      </>
                    }
                    control={<Switch title="Launch at login" on={!!autostart} onChange={() => void toggleAutostart()} />}
                  />
                )}
                <Row
                  title="Notification sound"
                  desc="Play a sound when a chat finishes or needs you."
                  control={<Switch title="Notification sound" on={!!draft.notificationSound} onChange={() => setDraft({ ...draft, notificationSound: !draft.notificationSound })} />}
                />
                <Row
                  title={<label htmlFor="dictation-words">Words for dictation</label>}
                  desc="Names and terms Alter should recognise when you speak. Separate them with commas."
                  control={<input id="dictation-words" value={draft.dictationWords ?? ""} placeholder="Alter, Codex, Postgres" onChange={(e) => setDraft({ ...draft, dictationWords: e.target.value || undefined })} className={field} />}
                />
                <Row
                  title="Your browser"
                  desc={
                    <>
                      Lets Claude and Codex chats read and click pages in your own Brave or Chrome, where you are already signed in. They only use tabs in the "Alter" tab group: tabs they open, or a tab you share from the Alter extension button.
                      <span className={`mt-1 block ${tabsLinked ? "text-[var(--ok)]" : "text-[var(--txt-faint)]"}`}>
                        {tabsLinked ? "Extension connected." : "Extension not connected."}
                        {!tabsLinked && <button onClick={() => setTab("extension")} className="ml-1 text-[var(--txt)] underline">Set up the extension</button>}
                      </span>
                    </>
                  }
                  control={<Switch title="Your browser" on={draft.userBrowser !== false} onChange={() => setDraft({ ...draft, userBrowser: draft.userBrowser === false })} />}
                />
                <Row
                  title="Agent browser"
                  desc={
                    <>
                      A {browserApp ?? "Chrome"} window Alter's agents can drive, with its own profile that stays signed in. It uses Playwright's Chromium, separate from your own browser. Sign in to a site there once, then ask a chat to work on it. Agents never type passwords.
                      {browserNote && <span className="mt-1 block text-[var(--danger)]">{browserNote}</span>}
                    </>
                  }
                  control={
                    <div className="flex flex-wrap items-center gap-3">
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
                <BrowserFiles />
                <Worktrees {...worktrees} />
                {(reviewOn || supportOn) && (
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
                <Row
                  title="Privacy"
                  desc="No telemetry, analytics or crash reports. Alter contacts your model providers, GitHub, npm or Homebrew for agent updates, and the sites, tools and connectors that you or an agent use. The help lists them all."
                />
                <Row
                  title="Help"
                  desc="Setup, common errors and how each part works. Opens in your browser."
                  control={
                    <div className="flex flex-wrap gap-2">
                      <button onClick={() => void invoke("open_external", { url: helpUrl })} className={action}>Open help</button>
                      <button onClick={() => void invoke("open_external", { url: problemUrl })} className={action}>Report a problem</button>
                    </div>
                  }
                />
              </div>
            )}

            {tab === "shortcuts" && <ShortcutsPage />}
            {tab === "projects" && (
              <div>
                <ProjectsEditor key={projectsInitialId} projects={projects} onChange={onProjectsChange} initialSelectedId={projectsInitialId} onNewChat={onNewChat} />
        </div>
            )}

            {tab === "connections" && (() => {
              const editing = form;
              if (!editing)
                return (
                  <div>
                    <p className="pb-2 text-[0.8125rem] text-[var(--txt-dim)]">
                      {firstSetup
                        ? "Choose a provider to add your first connection."
                        : "New chats use your default connection."}
                    </p>
                    {keyError && <p role="alert" className="text-sm text-[var(--danger)]">{keyError}</p>}
                    {!firstSetup && conns.map((c) => {
                      const on = c.id === activeId;
                      const incomplete = !!connectionError(c);
                      const base = isLocalAgentUrl(c.baseUrl) ? undefined : chatEndpoint(c.baseUrl).base;
                      return (
                        <div key={c.id} className="group flex items-center gap-3 border-b border-[var(--bd-soft)] last:border-b-0">
                          <button data-connection={c.id} onClick={() => openForm(syncedConnections().find((x) => x.id === c.id) ?? c, false)} className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left">
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-2">
                                <span className="truncate text-sm text-[var(--txt)]">{c.name}</span>
                                {c.apiKey && <span className="shrink-0 text-xs text-[var(--txt-dim)]">{keyLocation(c.apiKey)}</span>}
                                {on && <span className="shrink-0 rounded-md bg-[var(--panel-2)] px-1.5 py-px text-xs text-[var(--selected-dim)]">Default</span>}
                              </span>
                              <span className="mt-0.5 block truncate text-xs text-[var(--txt-dim)]" title={base && `${c.model} · ${base}`}>
                                {isLocalAgentUrl(c.baseUrl)
                                  ? c.apiKey ? "Uses your API key" : <LoginStatus key={c.baseUrl} alterProfile={c.alterProfile} kind={isCodexUrl(c.baseUrl) ? "codex" : "claude"} />
                                  : [c.name === c.model ? "" : c.model || "no model", base?.replace(/^https?:\/\//, "") || "no URL"].filter(Boolean).join(" · ")}
                              </span>
                            </span>
                          </button>
                          {!on && (
                            <button
                              onClick={() => incomplete ? openForm(c, false) : makeDefault(c.id)}
                              className={action}
                            >
                              {incomplete ? "Finish setup" : "Make default"}
                            </button>
                          )}
                          <span aria-hidden className="shrink-0 text-[var(--txt-dim)] group-hover:text-[var(--txt)]"><IconChevronRight /></span>
                        </div>
                      );
                    })}
                    {justConnected && !firstSetup && (
                      <button onClick={onClose} className="mt-3 rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-500">Start chat</button>
                    )}
                    <ConnectionPicker connections={firstSetup ? [] : conns} applyPreset={applyPreset} addConnection={addConnection} />
                    {!firstSetup && <MoveKeys kind="connections" {...moveKeys} />}
                    <AgentVersions kinds={[
                      ...(conns.some((c) => isClaudeCodeUrl(c.baseUrl)) ? ["claude" as const] : []),
                      ...(conns.some((c) => isCodexUrl(c.baseUrl)) ? ["codex" as const] : []),
                    ]} />
                  </div>
                );
              const problem = connectionError(editing);
              const endpoint = editing.local ? null : chatEndpoint(editing.baseUrl);
              const loopback = isLoopbackEndpoint(editing.baseUrl);
              const discovering = !editing.local && !editing.model.trim();
              const testProblem = connectionError(editing, false);
              const agent = editing.local && !editing.claudeApi;
              const profile = syncedConnections().find(c => c.alterProfile === true && c.baseUrl === editing.baseUrl);
              const switchAccount = async () => {
                const unsaved = envChanged(editing);
                const reuse = !editing.alterProfile && !!profile;
                if (unsaved && reuse && !(await confirmDialog("Switch account without your unsaved environment settings?", { confirmLabel: "Switch" }))) return;
                const provider = isCodexUrl(editing.baseUrl) ? "Codex" : "Claude Code";
                const name = editing.name === provider ? provider + " (Alter profile)" : editing.name;
                const next = !editing.alterProfile && profile ? profile : {
                  id: editing.id, name, baseUrl: editing.baseUrl, apiKey: "", model: editing.model, alterProfile: editing.alterProfile || true, env: editing.env, claudeInChrome: editing.claudeInChrome,
                };
                if (!replaceConnection(editing.id, next)) return;
                onAccountSwitch(editing, next);
                if (unsaved && !reuse) editConnection({ ...editing, ...next, claudeApi: false });
              };
              const envIssue = editing.local ? envProblem(editing.envForm, editing, syncedConnections()) : "";
              const needsLogin = editing.isNew && agent && !agentReady && !(isClaudeCodeUrl(editing.baseUrl) && hasOwnKey(editing.envForm.env));
              const needsCli = editing.isNew && editing.claudeApi && !agentReady;
              const saved = syncedConnections().find((c) => c.id === editing.id);
              const dirty =
                editing.isNew || !saved || saved.name !== editing.name || saved.baseUrl !== editing.baseUrl || saved.apiKey !== editing.apiKey || isSystemKey(saved.apiKey) !== !!editing.systemKey || saved.model !== editing.model || !!saved.claudeInChrome !== !!editing.claudeInChrome || envChanged(editing);
              leaveForm.current = async () => {
                if (connectionDraft.current && dirty && !(await confirmDialog("Discard your changes to this connection?", { confirmLabel: "Discard", destructive: true }))) return;
                editConnection(null);
              };
              const canSave = !savingKey && !checkingKey && !testing && !needsLogin && !needsCli && dirty && !problem && !envIssue;
              return (
                <div onKeyDown={(e) => {
                  if (e.key !== "Enter" || e.nativeEvent.isComposing || !canSave || !(e.target instanceof HTMLInputElement) || !["connection-name", "connection-url", "connection-key"].includes(e.target.id)) return;
                  e.preventDefault();
                  void saveForm();
                }}>
                  <button
                    onClick={() => void leaveForm.current()}
                    className="mt-1 flex min-h-7 items-center gap-1.5 text-sm text-[var(--txt-dim)] hover:text-[var(--txt)] transition-colors"
                  >
                    <span aria-hidden className="rotate-180"><IconChevronRight /></span> All connections
                  </button>
                  <Row
                    title={<label htmlFor="connection-name">Name</label>}
                    control={<input id="connection-name" value={editing.name} placeholder="My connection" onChange={(e) => editConnection({ ...editing, name: e.target.value })} className={field} />}
                  />
                  {editing.local ? (
                    <>
                      <LocalAgentCard
                        key={editing.id}
                        kind={isCodexUrl(editing.baseUrl) ? "codex" : "claude"}
                        claudeApi={editing.claudeApi}
                        alterProfile={editing.alterProfile}
                        isNew={editing.isNew}
                        busy={busyConnections.has(editing.id)}
                        existingProfile={!!profile}
                        onReady={setAgentReady}
                        onConnected={() => void saveForm()}
                        onSwitched={switchAccount}
                        onIdentityChange={() => onAccountSwitch(editing, editing)}
                      />
                      {editing.claudeApi && (
                        <Row
                          title={<label htmlFor="connection-key">API key</label>}
                          desc={<>Runs Claude Code on your Claude API credits. Your Claude Code connection keeps using your sign in. <button onClick={() => void invoke("open_external", { url: "https://platform.claude.com/settings/keys" })} className="text-[var(--txt)] underline">Get a key</button></>}
                          control={
                            <input
                              type="password"
                              id="connection-key"
                              value={isSystemKey(editing.apiKey) ? "" : editing.apiKey}
                              onChange={(e) => editConnection({ ...editing, apiKey: e.target.value })}
                              placeholder={isSystemKey(editing.apiKey) ? "Enter a replacement key" : "sk-ant-..."}
                              className={`${field} font-mono`}
                            />
                          }
                        />
                      )}
                      <AgentEnv value={editing.envForm} problem={envIssue} codex={isCodexUrl(editing.baseUrl)} onChange={(env) => editConnection({ ...editing, envForm: env })} />
                    </>
                  ) : (
                    <>
                      <Row
                        title={<label htmlFor="connection-url">Base URL</label>}
                        control={
                          <input
                            id="connection-url"
                            aria-describedby="connection-route"
                            aria-invalid={!!editing.baseUrl && !!endpoint?.problem}
                            value={editing.baseUrl}
                            onChange={(e) => editConnection({ ...editing, baseUrl: e.target.value })}
                            placeholder="https://api.example.com/v1"
                            className={`${field} font-mono`}
                          />
                        }
                      >
                        <div id="connection-route" className="text-[0.8125rem] text-[var(--txt-dim)] [overflow-wrap:anywhere]">
                          {!editing.baseUrl.trim() ? "Use an OpenAI Chat Completions base URL." : endpoint?.problem ? (
                            <>
                              {endpoint.problem}
                              {endpoint.suggestion && (
                                <button className="ml-1 text-left text-[var(--txt)] underline"
                                  onClick={() => editConnection({ ...editing, baseUrl: endpoint.suggestion! })}>
                                  Use {endpoint.suggestion}
                                </button>
                              )}
                            </>
                          ) : (
                            <>OpenAI Chat Completions · <code>{endpoint?.base}/chat/completions</code></>
                          )}
                        </div>
                      </Row>
                      <Row
                        title="Model"
                        control={
                          <SelectField title="Model" value={editing.model} className="w-full"
                            onChange={model => editConnection({ ...editing, model })}
                            placeholder={foundModels?.length ? "Choose a model or enter its ID" : "Enter a model ID or use Find models"}
                            showAllOnOpen={!!foundModels?.length}
                            options={(foundModels ?? presetModels(editing.baseUrl))
                              .map(model => ({ value: model, label: model }))}
                          />
                        }
                      />
                      <Row
                        title={<label htmlFor="connection-key">API key</label>}
                        desc={loopback ? "Optional for local servers." : <>Stored only on this device.{bareUrl(editing.baseUrl) === PROVIDER_PRESETS.DeepSeek.baseUrl && <> DeepSeek charges for use. <button onClick={() => void invoke("open_external", { url: "https://platform.deepseek.com/api_keys" })} className="text-[var(--txt)] underline">Get a key</button></>}</>}
                        control={
                          <input
                            type="password"
                            id="connection-key"
                            value={isSystemKey(editing.apiKey) ? "" : editing.apiKey}
                            onChange={(e) => editConnection({ ...editing, apiKey: e.target.value })}
                            placeholder={isSystemKey(editing.apiKey) ? "Enter a replacement key" : "sk-..."}
                            className={`${field} font-mono`}
                          />
                        }
                      />
                    </>
                  )}
                  {isClaudeCodeUrl(editing.baseUrl) && !editing.claudeApi && (
                    <Row
                      title="Claude in Chrome"
                      desc={
                        <>
                          Lets chats on this connection use your own Chrome, Brave or Edge through Claude’s browser extension, signed in as you. Claude can then read and act on your sites, such as mail or a bank.
                          <span className="mt-1 block">In Auto it can do this without asking you. In Ask first and Accept edits it asks before every step. Routines, auto-fix turns, side questions, Plan and Chat only never use it.</span>
                          <button onClick={() => void invoke("open_external", { url: "https://code.claude.com/docs/en/chrome" })} className="mt-1 text-[var(--txt)] underline">Set up Claude’s extension</button>
                        </>
                      }
                      control={<Switch title="Claude in Chrome" on={!!editing.claudeInChrome} onChange={() => editConnection({ ...editing, claudeInChrome: editing.claudeInChrome ? undefined : true })} />}
                    />
                  )}
                  {(!editing.local || editing.claudeApi) && (
                    <Row
                      title="Use system credential store"
                      desc={savingKey ? "Saving and verifying key…" : isSystemKey(editing.apiKey)
                        ? "Saved in the system credential store. Changing servers or turning this off requires re-entering the key."
                        : editing.systemKey ? editing.isNew ? "The key is saved in the credential store of this computer." : "Save to move the key to this account’s credential store."
                        : "Keys are saved in Alter settings on this device."}
                      control={<Switch title="Use system credential store" on={!!editing.systemKey}
                        onChange={() => editConnection({ ...editing, systemKey: !editing.systemKey, apiKey: isSystemKey(editing.apiKey) ? "" : editing.apiKey })} />}
                    />
                  )}
                  {keyError && <p role="alert" className="text-sm text-[var(--danger)]">{keyError}</p>}
                  {!agent && (
                    <Row
                      title={editing.local ? "API check" : "Available models"}
                      desc={
                        (endpoint?.problem ? "Check the Base URL above." : testProblem) || (testResult ? (
                          <>
                            <span ref={testMessage} role={testResult.ok ? "status" : "alert"} className={testResult.ok ? "text-[var(--txt)]" : "text-[var(--danger)]"}>{testResult.msg}</span>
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
                        ) : discovering ? (
                          "List available models from this server."
                        ) : !editing.local ? (
                          "Optional tests may use API credits."
                        ) : (
                          "Optional. Testing uses API credits."
                        ))
                      }
                      control={
                        <div className="flex flex-wrap items-start gap-2">
                          {!editing.local && (
                            <button onClick={() => runTest("models")} disabled={savingKey || !!testing || !!testProblem} className={action}>
                              {testing === "models" ? "Finding…" : "Find models"}
                            </button>
                          )}
                          {!discovering && (
                            <details className="text-[0.8125rem]">
                              <summary className="cursor-pointer py-1 text-[var(--txt-dim)]">Diagnostics</summary>
                              <div className="flex flex-wrap gap-2">
                                <button onClick={() => runTest("chat")} disabled={savingKey || !!testing || !!problem} className={action}>
                                  {testing === "chat" ? "Testing…" : "Test"}
                                </button>
                                {!editing.local && (
                                  <button onClick={() => runTest("stream")} disabled={savingKey || !!testing || !!problem} className={action}>
                                    {testing === "stream" ? "Streaming…" : "Test stream"}
                                  </button>
                                )}
                              </div>
                            </details>
                          )}
                        </div>
                      }
                    />
                  )}
                  {!editing.isNew && !editing.local && (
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
                  {!editing.isNew && (
                    <Row
                      title={agent ? "Disconnect account" : "Delete connection"}
                      desc="Chats that used it keep their history."
                      control={
                        <button onClick={() => void deleteConnection(editing, agent)} className={`${action} text-[var(--danger)]`}>
                          {agent ? "Disconnect" : "Delete"}
                        </button>
                      }
                    />
                  )}
                  <div className="flex items-center justify-end gap-2 pt-4">
                    {dirty && problem && !needsLogin && <span role="status" className="mr-auto text-[0.8125rem] text-[var(--txt-dim)]">{problem}</span>}
                    <button onClick={() => void leaveForm.current()} className={cancelAction}>
                      Cancel
                    </button>
                    <button onClick={() => saveForm()} hidden={needsLogin || (agent && !dirty)} disabled={!canSave} className={editing.isNew ? "rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50" : `${action} bg-[var(--panel-2)]`}>
                      {checkingKey ? "Checking…" : saveAnyway ? "Save anyway" : editing.isNew && agent ? "Connect" : firstSetup ? "Start chat" : editing.isNew ? "Add connection" : "Save"}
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
                      <div className="flex h-[calc(2rem+2px)] min-w-0 flex-1 items-center rounded-lg bg-[var(--input)] pl-2.5 pr-1">
                        <code className="min-w-0 flex-1 truncate font-mono text-xs text-[var(--txt-dim)]" title={path || undefined}>
                          {path || "not set"}
                        </code>
                        {path && (
                          <button onClick={() => setPath("")} aria-label={`Clear ${ver} folder`} className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]">
                            <IconClose />
                          </button>
                        )}
                      </div>
                      <button
                        onClick={async () => {
                          const picked = await open({ directory: true, title: `Select the ${ver} bench folder` });
                          if (typeof picked === "string") setPath(picked);
                        }}
                        className={action}
                      >
                        Choose…
                      </button>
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
                  {importMsg && <p className={`mb-2 text-xs ${importMsg.ok ? "text-[var(--ok)]" : "text-[var(--danger)]"}`}>{importMsg.text}</p>}
                  <label className="block text-[0.8125rem] text-[var(--txt-dim)]">Site</label>
                  <input
                    value={draft.frappeSite ?? ""}
                    onChange={(e) => setDraft({ ...draft, frappeSite: e.target.value })}
                    placeholder="https://support.frappe.io"
                    className={`${field} mt-1`}
                  />
                  <label className="mt-2 block text-[0.8125rem] text-[var(--txt-dim)]">API key</label>
                  <input
                    type="password"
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
                  The extension lets chats use tabs you share and adds Alter to web pages. It talks to this app over 127.0.0.1 with a pairing token, so no keys ever reach the browser.
                </p>
                <p role="status" className={`pt-1 text-[0.8125rem] ${tabsLinked ? "text-[var(--ok)]" : "text-[var(--txt-dim)]"}`}>
                  {tabsLinked ? "Extension connected." : "Extension not connected."}
                </p>
                {bridge ? (
                  <Row
                    title="Pair the extension"
                    desc={`Bridge on localhost:${bridge.port}.`}
                  >
                    <ol className="mb-3 list-decimal space-y-1.5 pl-5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
                      <li>Download <button onClick={() => void invoke("open_external", { url: "https://github.com/iamejaaz/alter/archive/refs/heads/master.zip" })} className="text-[var(--txt)] underline">Alter from GitHub</button> and unzip it.</li>
                      <li>
                        <span className="flex flex-wrap items-center gap-2">
                          In Brave or Chrome, open <code className="select-all">chrome://extensions</code>
                          <CopyButton text="chrome://extensions" label="Copy address" className="text-[var(--txt)] underline" />
                        </span>
                      </li>
                      <li>Turn on Developer mode, choose Load unpacked and pick the extension folder.</li>
                      <li>Open the extension’s settings from its toolbar icon.</li>
                      <li>Paste this token there and save.</li>
                    </ol>
                    <div className="flex items-center gap-2">
                      <code className="min-w-0 flex-1 select-all truncate rounded-lg border border-transparent bg-[var(--input)] px-2.5 py-1.5 font-mono text-xs leading-5 text-[var(--txt-dim)]">{bridge.token}</code>
                      <CopyButton text={bridge.token} label="Copy" className={action} />
                    </div>
                  </Row>
                ) : (
                  <Row title="Pair the extension" desc="The bridge only runs inside the desktop app." />
                )}
                {reviewOn && <Row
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
                </Row>}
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
                <Row title={<label htmlFor="new-memory">Add a memory</label>} desc={duplicateMemory ? "Already remembered." : "Something Alter should always know."}>
                  <div className="flex gap-2">
                    <input
                      id="new-memory"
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
                  <div key={m.id} className="flex items-start gap-2 border-b border-[var(--bd-soft)] py-1 last:border-b-0">
                    <div className="min-w-0 flex-1">
                    <textarea
                      aria-label="Edit memory"
                      defaultValue={m.text}
                      rows={1}
                      ref={(el) => {
                        if (el) el.style.height = `${el.scrollHeight + 2}px`;
                      }}
                      onInput={(e) => {
                        const el = e.currentTarget;
                        el.style.height = "auto";
                        el.style.height = `${el.scrollHeight + 2}px`;
                      }}
                      onBlur={(e) => {
                        const t = e.target.value.trim();
                        const taken = memories.some((x) => x.id !== m.id && sameMemory(x.text, t));
                        setMemoryNote(t && !taken ? null : { id: m.id, text: taken ? "Already remembered, so your edit was not saved." : "A memory can't be empty. Use Forget to remove it." });
                        if (t && t !== m.text && !taken) onEditMemory(m.id, t);
                        else {
                          e.target.value = m.text;
                          e.target.style.height = "auto";
                          e.target.style.height = `${e.target.scrollHeight + 2}px`;
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          (e.target as HTMLTextAreaElement).blur();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          e.currentTarget.value = m.text;
                          e.currentTarget.blur();
                        }
                      }}
                      className="-ml-2 block w-[calc(100%+0.5rem)] resize-none overflow-hidden rounded-lg border border-transparent bg-transparent px-2 py-[3px] text-sm leading-[1.5] text-[var(--txt)] hover:border-[var(--bd)] focus:border-[var(--txt-faint)] focus:bg-[var(--input)] focus:outline-none"
                    />
                    {memoryNote?.id === m.id && <p role="status" className="mt-1 text-xs text-[var(--danger)]">{memoryNote.text}</p>}
                    </div>
                    <button
                      onClick={async event => {
                        const refocus = focusNear(event.currentTarget);
                        if (await confirmDialog(`Forget "${m.text.length > 80 ? m.text.slice(0, 80) + "…" : m.text}"?`)) onDeleteMemory(m.id);
                        refocus();
                      }}
                      className="min-h-7 shrink-0 rounded-md px-2 py-0.5 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)] hover:text-[var(--txt)]"
                    >
                      Forget
                    </button>
                  </div>
                ))}
              </div>
            )}

            <SkillsPage active={tab === "skills"} embedded skills={skills} onChange={onSkillsChange} onBack={onClose} onPlugins={() => setTab("plugins")}
              off={settings.skillsOff ?? []} onOff={(skillsOff) => void applySettings((s) => ({ ...s, skillsOff }))} />
            <PluginsPage active={tab === "plugins"} onChange={onPluginsChange} />
            <ConnectorsPage
              active={tab === "connectors"}
              connectors={settings.connectors ?? []}
              onChange={(connectors) => setDraft({ ...draft, connectors })}
              persist={(connectors) => !!applySettings((s) => ({ ...s, connectors }))}
              moveKeys={moveKeys}
              problems={connectorProblems}
              projects={projects}
              apps={apps}
              connections={conns}
              onConnections={() => setTab("connections")}
              browserOn={draft.agentBrowser !== false}
              onBrowser={(on) => setDraft({ ...draft, agentBrowser: on })}
            />
            <RoutinesPage
              active={tab === "routines"}
              initialId={routinesInitialId}
              routines={routines}
              projects={projects}
              connections={settings.connections ?? []}
              activeConnectionId={settings.activeConnectionId}
              onChange={onRoutinesChange}
              onRunNow={onRunRoutine}
              parseRoutine={parseRoutine}
            />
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
