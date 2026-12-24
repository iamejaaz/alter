import ResizablePane from "./ResizablePane";
import PanelClose, { panelAction } from "./PanelClose";
import { CopyIconButton } from "./CopyButton";
import hljs from "highlight.js/lib/common";
import { useEffect, useMemo, useState } from "react";
import { convertFileSrc, invoke } from "@tauri-apps/api/core";

export interface Artifact {
  lang: string;
  code: string;
  name: string;
  at: string;
}

export default function ArtifactPanel({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const [view, setView] = useState<"preview" | "code">("preview");

  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const html =
    artifact.lang === "svg"
      ? `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;height:100vh;background:#fff">${artifact.code}</body></html>`
      : artifact.code;
  const source = useMemo(() => view === "code" ? hljs.highlight(artifact.code, { language: "xml" }).value : "", [view, artifact.code]);
  const title = useMemo(() => new DOMParser().parseFromString(html, "text/html").querySelector("title")?.textContent?.trim() || artifact.name, [html, artifact.name]);
  useEffect(() => {
    let live = true;
    setSrc("");
    setError("");
    invoke<string>("preview_html", { html }).then(
      id => { if (live) setSrc(convertFileSrc(id, "alter-preview")); },
      () => { if (live) setError("Could not open the preview. Use Code to read the source."); },
    );
    return () => { live = false; };
  }, [html]);

  return (
    <ResizablePane name="artifact" className="artifact-pane flex flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]">
      <div className="flex items-center gap-1 h-[var(--header-height)] px-2 shrink-0 border-b border-[var(--bd-soft)]">
        <span className="artifact-title ml-2 min-w-0 flex-1 truncate text-sm font-medium text-[var(--txt)]" title={title}>{title}</span>
        <div className="mr-auto flex rounded-lg bg-[var(--panel)] p-0.5">
          {(["preview", "code"] as const).map((v) => (
            <button
              key={v}
              aria-pressed={view === v}
              onClick={() => setView(v)}
              className={`h-7 rounded-md px-2.5 text-[0.8125rem] capitalize transition-colors ${
                view === v ? "bg-[var(--panel-2)] text-[var(--txt)]" : "text-[var(--txt-dim)] hover:text-[var(--txt)]"
              }`}
            >
              {v}
            </button>
          ))}
        </div>
        <CopyIconButton text={artifact.code} label="Copy code" className={panelAction} />
        <PanelClose onClose={onClose} label="Close preview" />
      </div>
      <div className="flex-1 overflow-auto bg-white">
        {view === "preview" ? (
          error ? <p role="alert" className="p-6 text-center text-sm text-red-700">{error}</p> : src && <iframe
            title="artifact"
            sandbox="allow-scripts allow-forms"
            src={src}
            className="h-full w-full border-0 bg-white"
          />
        ) : (
          <pre className="hljs h-full overflow-auto bg-[var(--code-bg)] p-4 text-[0.8125rem] font-mono whitespace-pre-wrap"
            dangerouslySetInnerHTML={{ __html: source }} />
        )}
      </div>
    </ResizablePane>
  );
}
