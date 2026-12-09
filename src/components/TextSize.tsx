import { useSyncExternalStore } from "react";
import { setTextSize, sizes, subscribeSize, textSize } from "../lib/textSize";
import { IS_MAC } from "../lib/store";
import { Chevron } from "./Icons";
import Row, { field } from "./SettingsRow";

export default function TextSize() {
  const size = useSyncExternalStore(subscribeSize, textSize);
  const mod = IS_MAC ? "⌘" : "Ctrl";
  return <Row title="Text size" desc={`Use ${mod} + or ${mod} − to resize, ${mod} 0 to reset.`}
    control={<div className="relative">
      <select aria-label="Text size" className={`${field} cursor-pointer appearance-none pr-8`} value={size} onChange={(e) => setTextSize(Number(e.target.value))}>
        {sizes.map((n, i) => <option key={n} value={n}>{["Compact", "Default", "Large", "Extra large"][i]}</option>)}
      </select>
      <Chevron />
    </div>} />;
}
