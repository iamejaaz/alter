import { memo } from "react";
import Markdown from "./Markdown";
import { useLiveText } from "../lib/liveText";

export default memo(function LiveAnswer({ id, text, saved, live, onGrow }: { id: string; text: string; saved: string; live: boolean; onGrow?: () => void }) {
  return <Markdown text={useLiveText(id, text, saved, live)} live={live} onGrow={onGrow} />;
});
