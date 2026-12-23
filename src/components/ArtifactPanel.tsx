import ResizablePane from "./ResizablePane";
import PanelClose, { panelAction } from "./PanelClose";
import { CopyIconButton } from "./CopyButton";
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
    <ResizablePane name="artifact" className="artifact-pane flex flex-col border-l border-[var(--bd-soft)] bg-[var(--bg)]">
      <div className="flex items-center gap-1 h-[var(--header-height)] px-2 shrink-0 border-b border-[var(--bd-soft)]">
        <span className="artifact-title ml-2 min-w-0 flex-1 truncate text-sm font-medium text-[var(--txt)]">Preview</span>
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
    </ResizablePane>
  );
}
