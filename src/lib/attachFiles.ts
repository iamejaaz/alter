import { invoke } from "@tauri-apps/api/core";
import { baseName } from "./chatProject";
import { newId, type Attachment } from "./store";

const mostBytes = 2_000_000_000;
const chunkBytes = 3 * 1024 * 1024;
const longestSide = 2560;

const readable = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.ceil(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export const dataUrlOf = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

export async function copyFile(file: File): Promise<Attachment> {
  if (file.size > mostBytes) throw new Error(`${file.name} is too large (max 2 GB).`);
  const id = newId();
  try {
    for (let offset = 0; ; offset += chunkBytes) {
      const last = offset + chunkBytes >= file.size;
      const part = await dataUrlOf(file.slice(offset, offset + chunkBytes)).catch(() => { throw new Error(`Could not read ${file.name}.`); });
      const path = await invoke<string | null>("save_attached_file", { id, name: file.name, offset, data: part.slice(part.indexOf(",") + 1), last });
      if (last && path) return { id, kind: "file", name: file.name, path, stored: true, excerpt: readable(file.size) };
      if (last) throw new Error("no path");
    }
  } catch (e) {
    void invoke("delete_attachments", { ids: [id] }).catch(() => {});
    if (e instanceof Error && e.message.includes(file.name)) throw e;
    throw new Error(`Could not copy ${file.name}. ${e instanceof Error ? e.message : String(e)}`);
  }
}

export const folderAttachment = (path: string): Attachment =>
  ({ id: newId(), kind: "file", name: baseName(path) || path, path, folder: true, excerpt: "Folder" });

export const isPhoto = (file: File) =>
  (file.type.startsWith("image/") && file.type !== "image/svg+xml") || /\.(?:heic|heif)$/i.test(file.name);

export async function smallerImage(file: File): Promise<File | undefined> {
  if (file.type === "image/gif") return;
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, longestSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const draw = canvas.getContext("2d");
    if (!draw) return;
    draw.fillStyle = "#fff";
    draw.fillRect(0, 0, canvas.width, canvas.height);
    draw.drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.9));
    return blob ? new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" }) : undefined;
  } catch {
    return;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function splitFolders(items: DataTransferItemList) {
  const files: File[] = [];
  const folders: string[] = [];
  for (const item of Array.from(items)) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    const file = item.getAsFile();
    if (entry?.isDirectory) folders.push(entry.name);
    else if (file) files.push(file);
  }
  return { files, folders };
}
