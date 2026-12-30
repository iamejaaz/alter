import { useEffect, useRef, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { connectedText, type ExtensionState } from "../lib/extension";
import CopyButton from "./CopyButton";
import Row, { action, cancelAction } from "./SettingsRow";
import SelectField from "./SelectField";

const link = "text-[var(--txt)] underline";
const main = "shrink-0 rounded-lg bg-[var(--txt)] px-3 py-1.5 text-sm font-medium text-[var(--bg)] hover:opacity-80 aria-disabled:opacity-40";
const mac = /Mac/.test(navigator.platform);
const windows = /Win/.test(navigator.platform);
const page = "chrome://extensions";

const frame = <><rect x="4" y="4" width="232" height="112" rx="8" /><path d="M4 24h232" /><circle cx="14" cy="14" r="2" /><circle cx="22" cy="14" r="2" /><circle cx="30" cy="14" r="2" /></>;
const folderAt = (x: number, y: number) => <path d={`M${x} ${y}h14l5 6h21v24h-40z`} fill="currentColor" fillOpacity=".2" />;
const words = (x: number, y: number, text: string) => <text x={x} y={y} fontSize="9" fill="currentColor" stroke="none">{text}</text>;
const pictures = {
  open: <>{frame}<rect x="42" y="9" width="120" height="10" rx="5" fill="currentColor" fillOpacity=".2" />{words(48, 17, page)}{words(16, 42, "Extensions")}<path d="M4 50h232" strokeOpacity=".4" /></>,
  switch: <>{frame}{words(16, 42, "Extensions")}{words(126, 42, "Developer mode")}<rect x="206" y="33" width="22" height="12" rx="6" fill="currentColor" fillOpacity=".35" /><circle cx="222" cy="39" r="4" fill="currentColor" /><rect x="118" y="28" width="116" height="22" rx="6" strokeDasharray="4 3" /></>,
  switchLeft: <>{frame}<path d="M84 24v92" strokeOpacity=".4" />{words(12, 42, "Extensions")}{words(100, 42, "Your extensions")}<rect x="8" y="78" width="72" height="30" rx="6" strokeDasharray="4 3" />{words(12, 89, "Developer mode")}<rect x="12" y="93" width="22" height="12" rx="6" fill="currentColor" fillOpacity=".35" /><circle cx="28" cy="99" r="4" fill="currentColor" /></>,
  drop: <><rect x="4" y="24" width="82" height="84" rx="8" /><path d="M4 40h82" /><circle cx="13" cy="32" r="2" /><circle cx="21" cy="32" r="2" />{folderAt(24, 54)}{words(33, 97, "Alter")}<rect x="104" y="4" width="132" height="112" rx="8" /><path d="M104 22h132" /><circle cx="113" cy="13" r="2" /><circle cx="121" cy="13" r="2" />{words(114, 38, "Extensions")}<rect x="114" y="48" width="112" height="58" rx="6" strokeDasharray="4 3" />{words(139, 100, "Drop to install")}<path d="M70 70c28-16 60-14 96 4m-9-1 9 1-3-8" /></>,
  code: <><rect x="4" y="16" width="108" height="88" rx="8" /><rect x="128" y="16" width="108" height="88" rx="8" />{words(16, 34, "Alter")}{words(140, 34, "Browser")}{words(38, 58, "••• •••")}{words(162, 58, "••• •••")}<rect x="62" y="78" width="40" height="16" rx="5" fill="currentColor" fillOpacity=".3" /><rect x="178" y="78" width="48" height="16" rx="5" fill="currentColor" fillOpacity=".3" />{words(71, 89, "Allow")}{words(184, 89, "Connect")}</>,
};

function StepTitle({ at, children }: { at: number; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (!document.querySelector("[aria-modal=true]")) heading.current?.focus({ preventScroll: true }); }, [at]);
  return <h2 ref={heading} tabIndex={-1} className="text-base font-semibold text-[var(--txt)] outline-none">{children}</h2>;
}

function Step({ at, title, picture, help, helpTitle = "It does not work", actions, children }: { at: number; title: string; picture: keyof typeof pictures; help: ReactNode; helpTitle?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label="Set up steps" className="rounded-xl border border-[var(--bd)] p-5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
      <p className="mb-1">Step {at} of 4</p>
      <StepTitle at={at}>{title}</StepTitle>
      <div className="mt-1.5">{children}</div>
      <svg aria-hidden="true" viewBox="0 0 240 120" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="my-4 block w-full max-w-sm rounded-lg bg-[var(--panel)] p-3">{pictures[picture]}</svg>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      <details key={at} className="mt-4">
        <summary className="cursor-pointer">{helpTitle}</summary>
        <div className="mt-2">{help}</div>
      </details>
    </section>
  );
}

let kept = { step: 0, browser: "", name: "", folder: "", setup: -1, before: [] as string[] };

export default function ExtensionPage({ state }: { state: ExtensionState }) {
  const linked = state.connected;
  const [browsers, setBrowsers] = useState<{ id: string; name: string }[] | null>(null);
  const [setup, setSetup] = useState(kept);
  const change = (next: Partial<typeof kept>) => setSetup(kept = { ...kept, ...next });
  const { step, browser, folder } = setup;
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [bridge, setBridge] = useState<{ token: string } | null>(null);
  useEffect(() => {
    void invoke<{ id: string; name: string }[]>("extension_browsers").then(found => {
      setBrowsers(found);
      if (!found.some(b => b.id === kept.browser)) change({ browser: found[0]?.id ?? "", step: 0 });
    }, () => setBrowsers([]));
    void invoke<{ token: string }>("bridge_info").then(setBridge, () => {});
  }, []);
  const stage = folder && state.setup === setup.setup ? state.stage : "";
  const name = step > 0 ? (step < 5 && stage && state.asker) || setup.name : browsers?.find(b => b.id === browser)?.name ?? "";
  const done = step > 0 && (stage === "connected" || (state.browsers.includes(name) && !setup.before.includes(name)));
  useEffect(() => { if (done) change({ step: 5, name }); }, [done]);
  const at = done ? 5 : step > 0 && step < 5 && stage ? 4 : step;
  const edge = name === "Edge";
  const setUp = useRef<HTMLButtonElement>(null);
  const last = useRef(at);
  useEffect(() => {
    if (!at && last.current) setUp.current?.focus();
    last.current = at;
  }, [at]);
  const openPage = async () => {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      if (!mac) setCopied(await navigator.clipboard.writeText(page).then(() => true, () => false));
      change({ ...await invoke<{ folder: string; setup: number }>("extension_set_up", { browser }), before: state.browsers });
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  };
  const showFolder = () => {
    setError("");
    void invoke("extension_show_folder").then(() => setShown(true), e => setError(String(e)));
  };
  const back = <button type="button" className={cancelAction} onClick={() => { setError(""); change({ step: step - 1 }); }}>Back</button>;
  const again = () => {
    setError("");
    void invoke("extension_pair_again").catch(e => setError(String(e)));
  };
  const address = <span className="mt-2 flex items-center gap-3"><code className="select-all rounded-lg bg-[var(--input)] px-2.5 py-1.5 font-mono text-xs">{page}</code><CopyButton text={page} label="Copy address" className={link} /></span>;
  const ended = stage === "refused" || stage === "expired";
  const strong = (text: string) => <span className="font-medium text-[var(--txt)]">{text}</span>;
  return (
    <div>
      <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
        The Alter extension lets chats use tabs in your own browser, where you are already signed in, and opens a chat beside any page. It works in Brave, Chrome, Edge and other Chromium browsers.
      </p>
      <p role="status" className={`pt-1 text-[0.8125rem] ${linked ? "text-[var(--ok)]" : "text-[var(--txt-dim)]"}`}>
        {connectedText(state)}{!linked && step === 0 && " If you already added it, open that browser."}
      </p>
      {!!state.twice?.length && (
        <p role="status" className="pt-1 text-[0.8125rem] text-[var(--txt)]">
          Two copies of Alter are connected in {state.twice.join(" and ")}, so a chat may use either one. If both are in the same profile, open the extensions page there and remove the copy you do not need.
        </p>
      )}
      {at === 0 && (
        <Row
          title={linked ? "Add to another browser" : "Add to your browser"}
          desc={browsers?.length === 0 ? "Alter found no Chromium browser on this computer. Install Brave, Chrome or Edge first." : <>Four short steps. Alter shows you one at a time. <a href="https://alter.frappe.page/#browser" className={link}>Watch the video</a></>}
          control={!!browsers?.length && (
            <div className="flex items-center gap-2">
              {browsers.length > 1 && <SelectField title="Browser to set up" className="w-32" value={browser} options={browsers.map(b => ({ value: b.id, label: b.name }))} onChange={next => change({ browser: next })} />}
              <button ref={setUp} type="button" onClick={() => { setShown(false); change({ step: 1, name, folder: "", before: state.browsers }); }} className={action}>{browsers.length > 1 ? "Set up" : `Set up ${name}`}</button>
            </div>
          )}
        />
      )}
      {at > 0 && <div className="py-4">
        {at === 1 && (
          <Step key={folder ? "opened" : "closed"} at={1} title={`Open the extensions page in ${name}`} picture="open"
            help={mac ? <>Click the address bar at the top of {name}, paste this address and press Return.{address}</> : <>If {name} did not open, open it yourself. Then paste the address in its address bar.</>}
            actions={folder
              ? <><button type="button" className={main} onClick={() => change({ step: 2 })}>I see the Extensions page</button><button type="button" aria-disabled={working} className={cancelAction} onClick={() => void openPage()}>Open it again</button>{back}</>
              : <><button type="button" aria-disabled={working} className={main} onClick={() => void openPage()}>{working ? "Opening…" : `Open ${name}`}</button>{back}</>}
          >
            {!folder ? <>Click {strong(`Open ${name}`)}. Then come back to this window.</>
              : mac ? <>{name} is open. Do you see a page called {strong("Extensions")} there? Then click the button below.</>
                : <>In {name}, click the address bar at the top, paste this address and press Enter.{copied && " Alter already copied it for you."}{address}</>}
          </Step>
        )}
        {at === 2 && (
          <Step at={2} title="Turn on Developer mode" picture={edge ? "switchLeft" : "switch"}
            help={<>If you do not see it, {edge ? "make the window wider, or click the menu button with three lines" : "make the window wider, and look on the left side of the page too"}. If you cannot change the switch, the company that manages this browser has turned it off. Ask them, or go back and pick another browser.</>}
            actions={<><button type="button" className={main} onClick={() => change({ step: 3 })}>It is on</button>{back}</>}
          >
            On the Extensions page in {name}, look {edge ? <>on the {strong("left side")}</> : <>in the {strong("top right corner")}</>} for {strong("Developer mode")}. If the switch is off, click it. If it is already on, leave it. Keep it on after the setup too.
          </Step>
        )}
        {at === 3 && (
          <Step at={3} title={`Drag the Alter folder into ${name}`} picture="drop" helpTitle="Dragging does not work"
            help={<ol className="list-decimal space-y-1.5 pl-5">
              <li>On the Extensions page, click {strong("Load unpacked")}. A file window opens. If you do not see that button, Developer mode is off. Go back one step.</li>
              <li><span className="inline-flex flex-wrap gap-x-2">Copy the place of the folder: <CopyButton text={folder} label="Copy path" className={link} /></span></li>
              {mac ? <li>In the file window press {strong("⌘ Shift G")}, then {strong("⌘ V")}, then {strong("Return")}.</li>
                : windows ? <li>In the file window, click the {strong("Folder")} box at the bottom and press {strong("Ctrl V")}.</li>
                  : <li>In the file window press {strong("Ctrl L")}, then {strong("Ctrl V")}.</li>}
              <li>Click {strong(mac ? "Select" : windows ? "Select Folder" : "Open")} at the bottom of that window.</li>
            </ol>}
            actions={<><button type="button" className={shown ? action : main} onClick={showFolder}>{shown ? "Show the folder again" : "Show the folder"}</button>{back}</>}
          >
            Click {strong("Show the folder")}. A small window opens on top of {name}, with a folder named {strong("Alter")}. Drag that folder onto the Extensions page and let go.
            <p className="mt-1.5">Is Alter already in the list on that page? Click {strong("Remove")} on it first.</p>
            {shown && <p role="status" className="mt-1.5 text-[var(--txt)]">Waiting for {name}. When the folder is in, a page of Alter opens there. Click {strong("Agree and connect")} on it, and the next step comes by itself. If no page opens, click the puzzle button at the top right of {name}, then Alter.</p>}
          </Step>
        )}
        {at === 4 && (
          <Step at={4} title={stage === "refused" ? "You did not allow it" : stage === "expired" ? "The code ran out" : stage === "allowed" ? `Click Connect in ${name}` : "Check that both codes match"} picture="code"
            help={<>If you closed the Alter page in {name}, click the puzzle button at the top right of {name}, then Alter. If that does not help, <button type="button" className={link} onClick={() => { setShown(false); change({ step: 1, folder: "" }); }}>start again from step 1</button>.</>}
            actions={ended && <button type="button" className={main} onClick={again}>Go to {name}</button>}
          >
            {ended ? <>{stage === "refused" ? "Nothing was connected." : "A code works for two minutes."} To try again, click {strong(`Go to ${name}`)}. On the Alter page there, click {strong("Connect")}. You get a new code.</>
              : stage === "allowed" ? <>Go to the Alter page in {name} and click {strong("Connect")}. That is the last click.</>
                : <>{name} and Alter each show a code. If they are the same, click {strong("Allow")} in Alter. Then click {strong("Connect")} in {name}. You have two minutes.</>}
            {state.code && !ended && <p className="mt-3 w-fit rounded-lg bg-[var(--panel)] px-4 py-2 font-mono text-lg tracking-wider text-[var(--txt)]"><span className="sr-only">The code in Alter is </span>{state.code}</p>}
          </Step>
        )}
        {at === 5 && (
          <section aria-label="Set up steps" className="rounded-xl border border-[var(--bd)] p-5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
            <StepTitle at={5}>{name} is connected</StepTitle>
            <p role="status" className="mt-1.5">Click the puzzle button at the top right of {name}. Click the pin next to {strong("Alter")} to keep it in the toolbar. Click {strong("Alter")} to open it beside a page.</p>
            <button type="button" className={`${main} mt-4`} onClick={() => change({ step: 0, folder: "" })}>Done</button>
          </section>
        )}
        {error && <p role="alert" className="mt-3 text-[0.8125rem] text-[var(--danger)]">{error}</p>}
      </div>}
      {bridge && (
        <details className="py-4 text-[0.8125rem]">
          <summary className="cursor-pointer text-[var(--txt-dim)]">Connect with a token instead</summary>
          <p className="mt-2 leading-snug text-[var(--txt-dim)]">Paste this token in the extension’s settings page. Anyone with it can use your connections and this browser, so keep it private.</p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 select-all truncate rounded-lg bg-[var(--input)] px-2.5 py-1.5 font-mono text-xs leading-5 text-[var(--txt-dim)]">{bridge.token}</code>
            <CopyButton text={bridge.token} label="Copy" className={action} />
          </div>
        </details>
      )}
    </div>
  );
}
