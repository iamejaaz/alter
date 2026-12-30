import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "../lib/confirm";
import { useRemote, type RemotePhone } from "../lib/remote";
import CopyButton from "./CopyButton";
import Row, { action, cancelAction, field } from "./SettingsRow";
import Switch from "./Switch";

const main = "shrink-0 rounded-lg bg-[var(--txt)] px-3 py-1.5 text-sm font-medium text-[var(--bg)] hover:opacity-80 disabled:opacity-40";
const link = "text-[var(--txt)] underline";
const DOWNLOAD = "github.com/iamejaaz/alter/releases/tag/android";
const FAILED: Record<string, string> = {
  expired: "The code ran out of time.",
  wrong_number: "The number did not match. No phone was added.",
  cancelled: "No phone was added.",
  quit: "Cancelled on your phone. No phone was added.",
  tries: "Too many wrong tries from another device. No phone was added.",
  offline: "Your Mac could not reach the internet. Check that it is online.",
  lost: "The phone lost its connection. No phone was added.",
  versions: "The app on your phone is too old or too new. Update the app and Alter.",
  failed: "Alter could not save your phone. No phone was added.",
};

const strong = (text: string) => <span className="font-medium text-[var(--txt)]">{text}</span>;

function Code({ rows, label }: { rows: string[]; label: string }) {
  const size = rows.length + 8;
  const path = rows.map((row, y) => [...row].map((dark, x) => dark === "1" ? `M${x + 4} ${y + 4}h1v1h-1z` : "").join("")).join("");
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="block w-48 max-w-full shrink-0 rounded-lg bg-white">
      <path d={path} fill="#000" />
    </svg>
  );
}

function Step({ at, title, picture, actions, help, helpTitle, children }: { at: number; title: string; picture?: ReactNode; actions: ReactNode; help?: ReactNode; helpTitle?: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (document.querySelector("[aria-modal=true]")) return;
    (body.current?.querySelector("input") ?? heading.current)?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "center" });
  }, [at]);
  return (
    <section aria-label="Add your phone" className="rounded-xl border border-[var(--bd)] p-5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
      <p>Step {at} of 3</p>
      <h2 ref={heading} tabIndex={-1} className="mt-1 text-base font-semibold text-[var(--txt)] outline-none">{title}</h2>
      <div className="mt-3 flex flex-wrap items-start gap-5">
        {picture}
        <div ref={body} className="min-w-0 flex-[1_1_9rem]">{children}</div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">{actions}</div>
      {help && (
        <details className="mt-4">
          <summary className="cursor-pointer">{helpTitle}</summary>
          <div className="mt-2">{help}</div>
        </details>
      )}
    </section>
  );
}

function useLeft(until: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!until) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [until]);
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

function when(ms: number) {
  const at = new Date(ms);
  const today = new Date().toDateString() === at.toDateString();
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return today ? `today at ${time}` : `on ${at.toLocaleDateString([], { day: "numeric", month: "long" })} at ${time}`;
}

const inView = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

export default function RemotePage({ askFirst, onAskFirst, autostart, onAutostart }: {
  askFirst: boolean; onAskFirst: () => void; autostart: boolean | null; onAutostart: () => void;
}) {
  const remote = useRemote();
  const [getting, setGetting] = useState(false);
  const [number, setNumber] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [relays, setRelays] = useState<string | null>(null);
  const pairing = remote?.pairing;
  const stage = pairing?.stage;
  const left = useLeft(pairing && "until" in pairing ? pairing.until : 0);
  const open = useRef(false);
  open.current = !!stage && stage !== "checking";
  useEffect(() => { if (stage !== "number") setNumber(""); }, [stage]);
  useEffect(() => () => { if (open.current) void invoke("remote_cancel").catch(() => {}); }, []);

  const run = async (name: string, args?: Record<string, unknown>) => {
    setWorking(true);
    setError("");
    try {
      await invoke(name, args);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    } finally {
      setWorking(false);
    }
  };
  if (!remote) return null;

  const showCode = async () => { if (await run("remote_add")) setGetting(false); };
  const close = async () => {
    setGetting(false);
    setError("");
    if (stage) await run("remote_cancel");
  };
  const remove = async (phone: RemotePhone) => {
    if (await confirmDialog(`Remove ${phone.name}, added ${when(phone.pairedAt)}? It is disconnected at once and cannot open your chats any more. To use it again, add it again.`, { destructive: true, confirmLabel: "Remove" }))
      await run("remote_remove", { phone: phone.id });
  };
  const newCode = <button type="button" className={main} disabled={working} onClick={() => void showCode()}>Show a new code</button>;
  const cancel = <button type="button" className={cancelAction} onClick={() => void close()}>Cancel</button>;
  const steps = getting || !!stage;
  const { phones } = remote;

  if (remote.broken) return (
    <section className="rounded-xl border border-[var(--bd)] p-5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
      <h2 className="text-base font-semibold text-[var(--txt)]">Remote control is off</h2>
      <p className="mt-1.5">Alter cannot read its list of phones, so no phone can connect. Nothing was changed. To use remote control again, start over and add your phone again.</p>
      <button type="button" className={`${main} mt-4`} disabled={working} onClick={() => void run("remote_start_over")}>Start over</button>
      <details className="mt-4">
        <summary className="cursor-pointer">Details</summary>
        <p className="mt-2 [overflow-wrap:anywhere]">{remote.file}: {remote.broken}</p>
      </details>
      {error && <p role="alert" className="mt-3 text-[var(--danger)]">{error}</p>}
    </section>
  );

  return (
    <div>
      {!steps && <p className="pb-1 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
        Open the chats of this Mac on your Android phone, from anywhere. Read answers, send messages, stop a chat, and allow or refuse steps. Your Mac must be on, awake and running Alter. The Alter window can be closed.
      </p>}
      {!steps && !phones.length && (
        <Row title="Use Alter on your phone" desc="Three short steps. Have your phone in your hand. It needs Android 12 or newer."
          control={<button type="button" className={main} onClick={() => { setError(""); setGetting(true); }}>Set up my phone</button>} />
      )}
      {steps && (
        <div className="py-4">
          {!stage && (
            <Step at={1} title="Get the app on your phone" picture={<Code rows={remote.app.qr} label="Code that opens the download of the Alter app" />}
              helpTitle="It does not work"
              help={<ul className="list-disc space-y-1.5 pl-5">
                <li>If the camera shows no link, open Google Lens on your phone and point it at the code.</li>
                <li>If your phone says the file could be harmful, choose {strong("Download anyway")}. Phones say this for apps that do not come from the Play Store.</li>
                <li>If your phone does not let you install, tap {strong("Settings")} in that message, turn on {strong("Allow from this source")} and go back.</li>
              </ul>}
              actions={<><button type="button" className={main} disabled={working} onClick={() => void showCode()}>{working ? "Waiting for you…" : "The app is on my phone"}</button>{cancel}</>}
            >
              <ol className="list-decimal space-y-2 pl-5">
                <li>Open the {strong("camera")} on your phone and point it at this code.</li>
                <li>Tap the link that appears. The app downloads.</li>
                <li>Open the downloaded file and tap {strong("Install")}.</li>
              </ol>
              <p className="mt-3">Or type this address on your phone and tap Alter.apk:</p>
              <span className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1"><code className="select-all break-all font-mono text-xs text-[var(--txt)]">{DOWNLOAD}</code><CopyButton text={`https://${DOWNLOAD}`} label="Copy" className={link} /></span>
              <p className="mt-3">When you go on, your Mac asks for Touch ID or your password.</p>
            </Step>
          )}
          {(stage === "waiting" || stage === "code") && (
            <Step at={2} title="Scan this code with the Alter app"
              picture={pairing?.stage === "code" ? <Code rows={pairing.qr} label="Code to scan with the Alter app" /> : <div className="grid h-48 w-48 max-w-full shrink-0 place-items-center rounded-lg bg-[var(--panel)]">Making a code…</div>}
              helpTitle="It does not work"
              help={<ul className="list-disc space-y-1.5 pl-5">
                <li>Use the Alter app, not the camera of the phone.</li>
                <li>Check that your phone has internet.</li>
                <li>If a message about an old code comes up, show a new code here.</li>
              </ul>}
              actions={<>{stage === "code" && <button type="button" className={action} disabled={working} onClick={() => void showCode()}>Show a new code</button>}{cancel}</>}
            >
              <ol className="list-decimal space-y-2 pl-5">
                <li>Open {strong("Alter")} on your phone.</li>
                <li>Tap {strong("Scan the code")} and allow the camera.</li>
                <li>Point the phone at this code.</li>
              </ol>
              {stage === "code" && <p className="mt-3 tabular-nums">This code works for {left} more. Do not share a picture of it.</p>}
            </Step>
          )}
          {stage === "talking" && (
            <Step at={2} title="Phone found" actions={cancel}>
              <p role="status">Confirm two times on your phone with your fingerprint or PIN. Then your phone shows a number.</p>
            </Step>
          )}
          {pairing?.stage === "number" && (
            <Step at={3} title="Type the 6 digits you see on your phone"
              actions={<><button type="submit" form="phone-number" className={main} disabled={working || number.length !== 6}>Add this phone</button>{cancel}</>}
            >
              <p>{strong(pairing.name)} shows a number now. Type it here. This makes sure it is your phone.</p>
              <form id="phone-number" className="mt-3" onSubmit={e => { e.preventDefault(); if (number.length === 6) void run("remote_confirm", { number }); }}>
                <input aria-label="The 6 digits on your phone" inputMode="numeric" autoComplete="off" placeholder="000000" value={number}
                  onChange={e => setNumber(e.target.value.replace(/\D/g, "").slice(0, 6))}
                  className={`${field} w-44 text-center font-mono !text-2xl tracking-[0.3em]`} />
              </form>
              <p className="mt-3 tabular-nums">You have {left}. Then your Mac asks for Touch ID or your password.</p>
            </Step>
          )}
          {pairing?.stage === "checking" && (
            <Step at={3} title="Confirm with Touch ID or your password" actions={cancel}>
              <p>Your Mac asks if {strong(pairing.name)} may control Alter.</p>
            </Step>
          )}
          {pairing?.stage === "done" && (
            <section aria-label="Add your phone" className="rounded-xl border border-[var(--bd)] p-5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
              <h2 className="text-base font-semibold text-[var(--txt)]">{pairing.name} is ready</h2>
              <p role="status" className="mt-1.5">Your chats are on your phone now. Open the Alter app there whenever you like, on Wi-Fi or mobile data.</p>
              <button type="button" className={`${main} mt-4`} onClick={() => void close()}>Done</button>
            </section>
          )}
          {pairing?.stage === "failed" && (
            <section aria-label="Add your phone" className="rounded-xl border border-[var(--bd)] p-5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
              <h2 className="text-base font-semibold text-[var(--txt)]">Your phone is not added yet</h2>
              <p role="alert" className="mt-1.5">{FAILED[pairing.code] ?? "Something went wrong. No phone was added."} Show a new code and scan it with the Alter app.</p>
              <div className="mt-4 flex flex-wrap items-center gap-2">{newCode}{cancel}</div>
            </section>
          )}
        </div>
      )}
      {error && <p role="alert" ref={inView} className="py-2 text-[0.8125rem] text-[var(--danger)]">{error}</p>}
      {!!phones.length && !steps && (
        <>
          <Row title="Remote control" desc={!remote.on ? "Off. No phone can open your chats." : remote.connecting ? "Connecting…" : remote.offline ? "On, but your Mac has no internet right now." : "On. The phones below can open your chats."}
            control={<Switch title="Remote control" label="Remote control" on={!!remote.on} onChange={() => void run("remote_switch", { on: !remote.on })} />} />
          <Row title="Your phones" desc="A phone that sends nothing for 14 days is removed by itself." control={<button type="button" className={action} onClick={() => { setError(""); setGetting(true); }}>Add another phone</button>}>
            <ul className="divide-y divide-[var(--bd-soft)] rounded-lg border border-[var(--bd)]">
              {phones.map(phone => (
                <li key={phone.id} className="flex items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-[var(--txt)]">{phone.name}</p>
                    <p className={`text-[0.8125rem] ${phone.connected ? "text-[var(--ok)]" : "text-[var(--txt-dim)]"}`}>{phone.connected ? "Connected now" : `Last used ${when(phone.seenAt)}`}</p>
                    <p className="text-[0.8125rem] text-[var(--txt-dim)]">Added {when(phone.pairedAt)}</p>
                  </div>
                  <button type="button" aria-label={`Remove ${phone.name}`} className={action} onClick={() => void remove(phone)}>Remove</button>
                </li>
              ))}
            </ul>
          </Row>
          <Row title="Ask before each step when I write from the phone" desc="Off: a message from your phone runs in the mode of the chat. In Auto, Alter runs commands without asking. On: Alter asks first, and you allow each step on your phone."
            control={<Switch title="Ask before each step" label="Ask before each step when I write from the phone" on={askFirst} onChange={onAskFirst} />} />
          <Row title="Keep this Mac awake" desc="The Mac does not go to sleep by itself while remote control is on. Closing the lid still puts it to sleep."
            control={<Switch title="Keep this Mac awake" label="Keep this Mac awake" on={!!remote.awake} onChange={() => void run("remote_keep_awake", { on: !remote.awake })} />} />
          {autostart !== null && (
            <Row title="Launch at login" desc="Start Alter when the Mac starts. If this is off, your phone cannot connect after a restart until you open Alter."
              control={<Switch title="Launch at login" label="Launch at login" on={autostart} onChange={onAutostart} />} />
          )}
          <details className="py-4 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
            <summary className="cursor-pointer">My phone cannot connect</summary>
            <ul className="mt-2 list-disc space-y-1.5 pl-5">
              <li>Check that this Mac is awake and online, and that remote control is on.</li>
              <li>Check that your phone has internet. Close the app and open it again.</li>
              <li>If it still does not connect, remove the phone here and add it again.</li>
            </ul>
            <details className="mt-3">
              <summary className="cursor-pointer">Use other connection servers</summary>
              <p className="mt-2">Your phone and Mac find each other through these servers. They cannot read your chats. Change them only if you run your own. One or two addresses, one per line. Leave it empty for the usual ones.</p>
              <textarea aria-label="Connection servers" rows={2} spellCheck={false} value={relays ?? remote.relays?.join("\n") ?? ""} onChange={e => setRelays(e.target.value)} className={`${field} mt-2 font-mono !text-xs`} />
              <button type="button" className={`${action} mt-2`} disabled={working || relays === null} onClick={() => void run("remote_relays", { relays: relays?.split("\n") ?? [] }).then(ok => { if (ok) setRelays(null); })}>Save</button>
            </details>
          </details>
        </>
      )}
    </div>
  );
}
