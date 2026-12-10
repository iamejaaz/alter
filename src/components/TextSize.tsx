import { useSyncExternalStore } from "react";
import { setTextSize, sizes, subscribeSize, textSize } from "../lib/textSize";
import { IS_MAC } from "../lib/store";
import SelectField from "./SelectField";
import Row from "./SettingsRow";

export default function TextSize() {
  const size = useSyncExternalStore(subscribeSize, textSize);
  const mod = IS_MAC ? "⌘" : "Ctrl";
  return <Row title="Text size" desc={`Use ${mod} + or ${mod} − to resize, ${mod} 0 to reset.`}
    control={<SelectField title="Text size" value={String(size)} onChange={value => setTextSize(Number(value))}
      options={sizes.map((n, i) => ({ value: String(n), label: ["Compact", "Default", "Large", "Extra large"][i] }))}
    />} />;
}
