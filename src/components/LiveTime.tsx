import { useLayoutEffect, useState } from "react";

export default function LiveTime({ since }: { since?: number }) {
  const [now, setNow] = useState(Date.now);
  useLayoutEffect(() => {
    const tick = () => { if (!document.hidden) setNow(Date.now()); };
    tick();
    const timer = window.setInterval(tick, 1000);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [since]);
  const seconds = Math.max(0, Math.floor((now - (since ?? now)) / 1000));
  return <>{seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`}</>;
}
