import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { connectedText, type ExtensionState } from "../lib/extension";
import CopyButton from "./CopyButton";
import Row, { action } from "./SettingsRow";
import SelectField from "./SelectField";
import { IconCheck } from "./Icons";

const link = "text-[var(--txt)] underline";
const mac = /Mac/.test(navigator.platform);

const pictures = {
  folder: <><path d="M22 20h14l5 6h33v26H22z" /><path d="M48 32v12m-5-5 5 5 5-5" /></>,
  switch: <><rect x="8" y="8" width="80" height="48" rx="4" /><path d="M8 20h80M16 32h18" /><rect x="58" y="27" width="20" height="10" rx="5" fill="currentColor" fillOpacity=".25" /><circle cx="73" cy="32" r="3" fill="currentColor" /></>,
  load: <><rect x="8" y="8" width="80" height="48" rx="4" /><path d="M8 20h80M22 31h16" /><rect x="15" y="26" width="30" height="10" rx="3" fill="currentColor" fillOpacity=".25" /><path d="M56 34h8l3 3h13v12H56z" /></>,
  code: <><rect x="6" y="14" width="38" height="36" rx="4" /><rect x="52" y="14" width="38" height="36" rx="4" /><path d="M14 25h22M60 25h22" strokeDasharray="4 3" /><rect x="22" y="36" width="16" height="8" rx="3" fill="currentColor" fillOpacity=".25" /><rect x="66" y="36" width="16" height="8" rx="3" fill="currentColor" fillOpacity=".25" /></>,
};

function Step({ at, done, picture, help, children }: { at: number; done: boolean; picture: keyof typeof pictures; help: ReactNode; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className={`mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full border text-xs ${done ? "border-transparent bg-[var(--panel-2)] text-[var(--ok)]" : "border-[var(--bd)]"}`}>
        {done ? <><IconCheck /><span className="sr-only">Step {at} is done</span></> : at}
      </span>
      <div className="min-w-0 flex-1">
        {children}
        <details className="mt-1">
          <summary className="cursor-pointer text-[var(--txt-faint)]">If this does not work</summary>
          <p className="mt-1">{help}</p>
        </details>
      </div>
      <svg aria-hidden="true" viewBox="0 0 96 64" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="h-16 w-24 shrink-0 rounded-lg bg-[var(--panel)] text-[var(--txt-dim)] max-[640px]:hidden">{pictures[picture]}</svg>
    </li>
  );
}

export default function ExtensionPage({ state }: { state: ExtensionState }) {
  const linked = state.connected;
  const [browsers, setBrowsers] = useState<{ id: string; name: string }[] | null>(null);
  const [browser, setBrowser] = useState("");
  const [folder, setFolder] = useState("");
  const [before, setBefore] = useState<string[]>([]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [bridge, setBridge] = useState<{ token: string } | null>(null);
  useEffect(() => {
    void invoke<{ id: string; name: string }[]>("extension_browsers").then(found => {
      setBrowsers(found);
      setBrowser(found[0]?.id ?? "");
    }, () => setBrowsers([]));
    void invoke<{ token: string }>("bridge_info").then(setBridge, () => {});
  }, []);
  const name = browsers?.find(b => b.id === browser)?.name;
  const done = !!folder && state.browsers.some(b => !before.includes(b) || (state.paired && b === name));
  const seen = done || state.asked;
  const setUp = async () => {
    setWorking(true);
    setError("");
    setBefore(state.browsers);
    try {
      setFolder(await invoke<string>("extension_set_up", { browser }));
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  };
  return (
    <div>
      <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
        The Alter extension lets chats use tabs in your own browser, where you are already signed in, and opens a chat beside any page. It works in Brave, Chrome, Edge and other Chromium browsers.
      </p>
      <p role="status" className={`pt-1 text-[0.8125rem] ${linked ? "text-[var(--ok)]" : "text-[var(--txt-dim)]"}`}>
        {connectedText(state)}{!linked && " If you already added it, open that browser."}
      </p>
      <Row
        title={linked ? "Add to another browser" : "Add to your browser"}
        desc={browsers?.length === 0 ? "Alter found no Chromium browser on this computer. Install Brave, Chrome or Edge first." : "Alter copies the extension to this computer, then opens the browser and shows the folder."}
        control={!!browsers?.length && (
          <div className="flex items-center gap-2">
            {browsers.length > 1 && <SelectField title="Browser to set up" className="w-32" value={browser} options={browsers.map(b => ({ value: b.id, label: b.name }))} onChange={next => { setBrowser(next); setFolder(""); }} />}
            <button type="button" disabled={working} onClick={() => void setUp()} className={action}>{working ? "Working…" : browsers.length > 1 ? "Set up" : `Set up ${name}`}</button>
          </div>
        )}
      >
        {error ? <p role="alert" className="text-[0.8125rem] text-[var(--danger)]">{error}</p> : folder && (
          <>
            <ol className="space-y-4 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
              <Step at={1} done picture="folder" help="Click Set up again. If the folder does not open, use Copy path in step 3.">
                Alter copied the extension to this computer.{" "}
                <button type="button" className={link} onClick={() => void invoke("media_reveal", { path: folder }).catch(e => setError(String(e)))}>Show folder</button>
              </Step>
              <Step at={2} done={seen} picture="switch" help={<>If the extensions page did not open, paste <code className="select-all">chrome://extensions</code> in the address bar of {name}. If the switch is grey, the company that manages this browser has turned it off.</>}>
                In {name}, turn on <span className="text-[var(--txt)]">Developer mode</span> on the extensions page and leave it on.
                <span className="mt-1 flex"><CopyButton text="chrome://extensions" label="Copy address" className={link} /></span>
              </Step>
              <Step at={3} done={seen} picture="load" help="Pick the folder named Alter itself, not a file inside it. If Alter is already listed on the extensions page, remove it there first, then load it again.">
                Click <span className="text-[var(--txt)]">Load unpacked</span> and pick this folder.{mac && " In the file window you can press ⌘⇧G and paste its path."}
                <code className="my-1.5 block select-all rounded-lg bg-[var(--input)] px-2.5 py-1.5 font-mono text-xs leading-5 [overflow-wrap:anywhere]">{folder}</code>
                <span className="flex"><CopyButton text={folder} label="Copy path" className={link} /></span>
              </Step>
              <Step at={4} done={done} picture="code" help={`If no page opened, click the Alter button in the ${name} toolbar, then Connect. If the codes are different, do not allow it, and start again from that button.`}>
                A page opens in {name}. If it shows the same code as Alter, click <span className="text-[var(--txt)]">Allow</span> here, then <span className="text-[var(--txt)]">Connect</span> on that page.
              </Step>
            </ol>
            {done && <p role="status" className="mt-4 text-[0.8125rem] text-[var(--ok)]">Done. Chats can now use {name}.</p>}
          </>
        )}
      </Row>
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
