import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export const FOLDER_GONE = "This chat’s folder was moved or deleted. Choose a folder, then send again.";
export const FOLDER_GONE_PHONE = "This chat’s folder was moved or deleted. Open this chat in Alter on your Mac and choose a folder there. Then send again.";
export const FOLDER_LOCKED = /^Alter is not allowed to open this folder/;
export const FOLDER_LOCKED_PHONE = "Alter is not allowed to open the folder of this chat. Open this chat in Alter on your Mac and choose another folder there. Then send again.";

export const isFolderGone = (path: string) =>
  invoke<boolean>("folder_gone", { path }).then(gone => gone === true, () => false);

export function useFolderGone(cwd: string | null, busy: boolean) {
  const [gone, setGone] = useState<string | null>(null);
  const current = useRef(cwd);
  current.current = cwd;
  const check = async () => {
    if (!cwd) return false;
    const missing = await isFolderGone(cwd);
    if (current.current === cwd) setGone(missing ? cwd : null);
    return missing;
  };
  useEffect(() => {
    if (!cwd || busy) return;
    const refresh = () => void check();
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [cwd, busy]);
  return { gone: !!cwd && gone === cwd, check };
}
