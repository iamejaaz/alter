import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import CopyButton from "./CopyButton";
import Row, { action } from "./SettingsRow";
import SelectField from "./SelectField";

const link = "text-[var(--txt)] underline";
const mac = /Mac/.test(navigator.platform);

export default function ExtensionPage({ linked }: { linked: boolean }) {
  const [browsers, setBrowsers] = useState<{ id: string; name: string }[] | null>(null);
  const [browser, setBrowser] = useState("");
  const [folder, setFolder] = useState("");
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
  useEffect(() => { if (linked) setFolder(""); }, [linked]);
  const setUp = async () => {
    setWorking(true);
    setError("");
    try {
      setFolder(await invoke<string>("extension_set_up", { browser }));
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  };
  const name = browsers?.find(b => b.id === browser)?.name;
  return (
    <div>
      <p className="pb-1 text-[0.8125rem] text-[var(--txt-dim)]">
        The Alter extension lets chats use tabs in your own browser, where you are already signed in, and adds Alter to web pages. It works in Brave, Chrome, Edge and other Chromium browsers.
      </p>
      <p role="status" className={`pt-1 text-[0.8125rem] ${linked ? "text-[var(--ok)]" : "text-[var(--txt-dim)]"}`}>
        {linked ? "Extension connected." : "Extension not connected. If you already added it, open that browser."}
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
          <ol className="list-decimal space-y-3 pl-5 text-[0.8125rem] leading-snug text-[var(--txt-dim)]">
            <li>
              In {name}, turn on <span className="text-[var(--txt)]">Developer mode</span> on the extensions page and leave it on. If that page did not open, go to <code className="select-all">chrome://extensions</code>.
              {" "}If Alter is already listed there, remove it first.
              <span className="mt-1 flex"><CopyButton text="chrome://extensions" label="Copy address" className={link} /></span>
            </li>
            <li>
              Click <span className="text-[var(--txt)]">Load unpacked</span> and pick this folder.{mac && " In the file window you can press ⌘⇧G and paste its path."}
              <code className="my-1.5 block select-all rounded-lg bg-[var(--input)] px-2.5 py-1.5 font-mono text-xs leading-5 [overflow-wrap:anywhere]">{folder}</code>
              <span className="flex gap-3">
                <CopyButton text={folder} label="Copy path" className={link} />
                <button type="button" className={link} onClick={() => void invoke("media_reveal", { path: folder }).catch(e => setError(String(e)))}>Show folder</button>
              </span>
            </li>
            <li>A page opens in {name} and Alter asks to connect. Check the code, then click <span className="text-[var(--txt)]">Allow</span>.</li>
          </ol>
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
