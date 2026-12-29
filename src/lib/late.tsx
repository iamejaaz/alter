import { useEffect, useState, type ComponentType } from "react";

export function late<P extends { hidden: boolean }>(load: () => Promise<{ default: ComponentType<P> }>) {
  let Ready: ComponentType<P> | undefined;
  const get = () => load().then(module => { Ready = module.default; });
  function Late(props: P) {
    const [state, setState] = useState<"loading" | "failed" | "ready">(Ready ? "ready" : "loading");
    useEffect(() => {
      if (Ready) return;
      let current = true;
      get().then(() => { if (current) setState("ready"); }, () => { if (current) setState("failed"); });
      return () => { current = false; };
    }, []);
    if (Ready) return <Ready {...props} />;
    if (state !== "failed" || props.hidden) return null;
    return <p role="alert" className="px-3 py-2 text-sm text-[var(--txt-dim)]">
      This view could not be loaded. Your chats are saved. <button className="min-h-6 text-[var(--txt)] underline" onClick={() => location.reload()}>Reload Alter</button>
    </p>;
  }
  return [Late, () => void get().catch(() => {})] as const;
}
