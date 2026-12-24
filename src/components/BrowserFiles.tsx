import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { confirmDialog } from "../lib/confirm";
import Row, { action } from "./SettingsRow";

export default function BrowserFiles() {
  const [size, setSize] = useState(0);
  const [error, setError] = useState("");
  const load = () => invoke<number>("media_size").then((bytes) => setSize(bytes || 0)).catch(() => {});
  useEffect(() => void load(), []);
  if (!size && !error) return null;
  const label = size < 1024 * 1024 ? `${Math.ceil(size / 1024)} KB` : `${(size / 1024 / 1024).toFixed(1)} MB`;
  const clear = async () => {
    if (!await confirmDialog(`Delete ${label} of saved browser files? This includes screenshots, downloads and images made in chats. Old chats will no longer show them.`, { confirmLabel: "Delete files", destructive: true })) return;
    setError("");
    await invoke("media_clear").catch((e) => setError(String(e)));
    await load();
  };
  return (
    <Row
      title="Saved browser files"
      desc={
        <>
          Screenshots, downloads and images saved by chats use {label}.
          {error && <span className="mt-1 block text-[var(--danger)]">{error}</span>}
        </>
      }
      control={<button onClick={() => void clear()} className={action}>Clear</button>}
    />
  );
}
