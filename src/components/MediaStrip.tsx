import { useEffect, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { linkedFile } from "../lib/fileRef";
import { FILES } from "./OpenIn";

const PATH = /(?:^|[\s`'"(<\[])((?:~\/|\/|\.\/)[^\s`'"()<>\[\]]+?\.(?:png|jpe?g|gif|webp|svg|mp4|mov|webm|m4v))(?=$|[\s`'"),.:;!?>\]])/gim;
const MEDIA = /^(?:~\/|\/|\.\/).*\.(?:png|jpe?g|gif|webp|svg|mp4|mov|webm|m4v)$/i;
const QUOTED = /([`"'])((?:~\/|\/|\.\/)[^`"'\n]+\.(?:png|jpe?g|gif|webp|svg|mp4|mov|webm|m4v))\1/gi;
const LINK = /(!?)\[(?!!\[)[^\]]*\]\((?:<([^<>\n]+)>|((?:[^\s()<>]|\([^\s()]*\))+))/g;

export function mediaPaths(text: string): string[] {
  const linked = Array.from(text.matchAll(LINK), m => {
    const path = linkedFile(m[2] ?? m[3])?.path ?? "";
    return m[1] || MEDIA.test(path) ? path : "";
  });
  const named = Array.from(text.matchAll(PATH), m => m[1]);
  const quoted = Array.from(text.matchAll(QUOTED), m => m[2]);
  return [...new Set([...linked, ...named, ...quoted])].filter(Boolean).slice(0, 12);
}

interface Item {
  kind: "image" | "video";
  path: string;
}

const mediaKey = (text: string, pictures: string[] = []) => [...pictures, ...mediaPaths(text)].join("\n");

async function readMedia(key: string, base?: string | null) {
  const found = await Promise.all(key.split("\n").map((path) => invoke<Item | null>("media_allow", { path, base: base ?? null }).catch(() => null)));
  const seen = new Set<string>();
  return found.filter((x): x is Item => !!x && !seen.has(x.path) && !!seen.add(x.path));
}

const caption = (path: string) => path.split(/[\\/]/).pop();

export function mediaCaptions(text: string, pictures?: string[], base?: string | null) {
  const key = mediaKey(text, pictures);
  return key ? readMedia(key, base).then(items => items.map(item => caption(item.path)).join("")) : "";
}

export default function MediaStrip({ text, pictures, base, onPreview }: { text: string; pictures?: string[]; base?: string | null; onPreview: (src: string) => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const key = mediaKey(text, pictures);
  useEffect(() => {
    let gone = false;
    if (!key) return setItems([]);
    void readMedia(key, base).then((found) => {
      if (!gone) setItems(found);
    });
    return () => {
      gone = true;
    };
  }, [key, base]);
  if (!items.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {items.map((it) => {
        const src = convertFileSrc(it.path);
        const name = caption(it.path);
        return (
          <figure key={it.path} className={`relative overflow-hidden rounded-lg border border-[var(--bd-soft)] bg-[var(--panel)] ${it.kind === "image" ? "max-w-[min(100%,322px)]" : "max-w-[min(100%,422px)]"}`}>
            {it.kind === "image" ? (
              <button type="button" aria-label={`Open ${name}`} onClick={() => onPreview(src)} className="mx-auto block max-w-full">
                <img src={src} alt={name} className="block max-h-64 max-w-full cursor-zoom-in object-contain" />
              </button>
            ) : (
              <video src={src} controls preload="metadata" className="mx-auto block max-h-72 max-w-full" />
            )}
            <figcaption className="flex items-center gap-2 pl-2 pr-1 py-1 text-xs text-[var(--txt-faint)]">
              <span className="min-w-0 flex-1 truncate" title={it.path}>
                {name}
              </span>
              <button onClick={() => void invoke("media_reveal", { path: it.path })} className="min-h-6 shrink-0 rounded-md px-1.5 hover:bg-[var(--panel-2)] hover:text-[var(--txt)]">
                Show in {FILES === "File manager" ? "file manager" : FILES}
              </button>
            </figcaption>
          </figure>
        );
      })}
    </div>
  );
}
