import { useSyncExternalStore } from "react";
import { setTextSize, sizes, subscribeSize, textSize } from "../lib/textSize";
import { IS_MAC } from "../lib/store";
import SelectField from "./SelectField";
import Row from "./SettingsRow";

export default function TextSize() {
  const size = useSyncExternalStore(subscribeSize, textSize);
  const mod = IS_MAC ? "⌘" : "Ctrl";
  return <Row title="Text size" desc={`Use ${mod} + or ${mod} − to resize, ${mod} 0 to reset.`}
    control={<SelectField aria-label="Text size" value={size} onChange={(e) => setTextSize(Number(e.target.value))}>
      {sizes.map((n, i) => <option key={n} value={n}>{["Compact", "Default", "Large", "Extra large"][i]}</option>)}
    </SelectField>} />;
}
