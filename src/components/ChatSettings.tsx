import { IS_MAC } from "../lib/store";
import type { Settings } from "../lib/store";
import SelectField from "./SelectField";
import Row from "./SettingsRow";

export default function ChatSettings({ value, onChange }: { value: Settings; onChange: (settings: Settings) => void }) {
  return (<>
    <Row
      title="Messages during a task"
      desc={`What Enter does while an agent works. ${IS_MAC ? "⌘ Enter" : "Ctrl+Enter"} does the other one.`}
      control={
        <SelectField
          title="Messages during a task"
          value={value.whileRunning ?? "send"}
          onChange={next => onChange({ ...value, whileRunning: next as Settings["whileRunning"] })}
          options={[
            { value: "send", label: "Send now" },
            { value: "queue", label: "Queue for after the task" },
          ]}
        />
      }
    />
    <Row
      title="Continue after a usage limit"
      desc="When Claude Code or Codex stops at a limit, Alter goes on with the task once after the reset. Keep Alter running for this."
      control={
        <SelectField
          title="Continue after a usage limit"
          value={value.resumeAfterLimit ?? "session"}
          onChange={next => onChange({ ...value, resumeAfterLimit: next as Settings["resumeAfterLimit"] })}
          options={[
            { value: "off", label: "Off" },
            { value: "session", label: "5-hour limit" },
            { value: "all", label: "5-hour and weekly limits" },
          ]}
        />
      }
    />
  </>);
}
