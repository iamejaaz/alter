import CopyButton from "./CopyButton";
import { useState } from "react";

export interface Artifact {
  lang: string;
  code: string;
}

export default function ArtifactPanel({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const [view, setView] = useState<"preview" | "code">("preview");

  const srcDoc =
    artifact.lang === "svg"
      ? `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;height:100vh;background:#fff">${artifact.code}</body></html>`
      : artifact.code;

  return (
    <aside className="w-[45%] min-w-[360px] shrink-0 flex flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]">
      <div className="flex items-center gap-1 h-12 px-2 shrink-0 border-b border-[var(--bd-soft)]">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-[var(--txt)]">Preview</span>
        <div className="flex rounded-lg bg-[var(--panel)] p-0.5">
          {(["preview", "code"] as const).map((v) => (
            <button
              key={v}
              onClick={() => setView(v)}
              className={`rounded-md px-2.5 py-1 text-[0.8125rem] capitalize transition-colors ${
                view === v ? "bg-[var(--panel-2)] text-[var(--txt)]" : "text-[var(--txt-dim)] hover:text-[var(--txt)]"
              }`}
            >
              {v}
            </button>
          ))}
        </div>
        <CopyButton text={artifact.code} label="Copy" className="rounded-lg px-2 py-1.5 text-[0.8125rem] text-[var(--txt-dim)] hover:bg-[var(--panel-2)]" />
        <button
          onClick={onClose}
          className="rounded-lg hover:bg-[var(--panel-2)] px-2 py-1.5 text-[var(--txt-dim)] transition-colors"
          title="Close" aria-label="Close preview"
        >
          ×
        </button>
      </div>
      <div className="flex-1 overflow-auto bg-white">
        {view === "preview" ? (
          <iframe
            title="artifact"
            sandbox="allow-scripts"
            srcDoc={srcDoc}
            className="h-full w-full border-0 bg-white"
          />
        ) : (
          <pre className="h-full overflow-auto bg-zinc-950 p-4 text-[0.8125rem] font-mono text-zinc-100 whitespace-pre-wrap">
            {artifact.code}
          </pre>
        )}
      </div>
    </aside>
  );
}
