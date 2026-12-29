import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import ActionMenu from "./ActionMenu";
import { IS_MAC, IS_WINDOWS } from "../lib/store";

interface Props {
  cwd: string;
  file?: string;
  line?: number;
  onError: (message: string) => void;
  onPick?: () => void;
  className: string;
  children: ReactNode;
}

interface Editor { id: string; name: string }

let installed: Promise<Editor[]> | undefined;
window.addEventListener("focus", () => { installed = undefined; });

export const FILES = IS_MAC ? "Finder" : IS_WINDOWS ? "File Explorer" : "File manager";

export default function OpenIn({ cwd, file, line, onError, onPick, className, children }: Props) {
  const [editors, setEditors] = useState<Editor[]>([]);
  useEffect(() => {
    let live = true;
    void (installed ??= invoke<Editor[]>("installed_editors")).then(list => { if (live && list) setEditors(list); }).catch(() => {});
    return () => { live = false; };
  }, []);
  return (
    <ActionMenu label={file ? "Open this file in" : "Open folder in"} className={className}
      options={[...editors.map(({ id, name }) => ({ value: id, label: name })), { value: "system", label: file ? "Default app" : FILES }]}
      onPick={value => {
        onPick?.();
        onError("");
        void invoke("open_in", { cwd, file, line, editor: value === "system" ? undefined : value }).catch(e => onError(String(e)));
      }}>
      {children}
    </ActionMenu>
  );
}
