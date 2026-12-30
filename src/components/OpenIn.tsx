import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import ActionMenu from "./ActionMenu";
import type { FileRef } from "../lib/fileRef";
import { IS_MAC, IS_WINDOWS } from "../lib/store";

interface Props {
  cwd: string;
  onError: (message: string) => void;
  onPick?: () => void;
  className: string;
  children: ReactNode;
}

interface Editor { id: string; name: string }

let installed: Promise<Editor[]> | undefined;
const findEditors = () => installed ??= invoke<Editor[]>("installed_editors").then(list => list ?? [], () => []);
window.addEventListener("focus", () => { installed = undefined; });

export const FILES = IS_MAC ? "Finder" : IS_WINDOWS ? "File Explorer" : "File manager";

export async function openFileIn(cwd: string, { path, line }: FileRef) {
  const [editor] = await findEditors();
  await invoke("open_in", { cwd, file: path, line, editor: editor?.id });
}

export default function OpenIn({ cwd, onError, onPick, className, children }: Props) {
  const [editors, setEditors] = useState<Editor[]>([]);
  useEffect(() => {
    let live = true;
    void findEditors().then(list => { if (live) setEditors(list); });
    return () => { live = false; };
  }, []);
  return (
    <ActionMenu label="Open folder in" className={className}
      options={[...editors.map(({ id, name }) => ({ value: id, label: name })), { value: "system", label: FILES }]}
      onPick={value => {
        onPick?.();
        onError("");
        void invoke("open_in", { cwd, editor: value === "system" ? undefined : value }).catch(e => onError(String(e)));
      }}>
      {children}
    </ActionMenu>
  );
}
