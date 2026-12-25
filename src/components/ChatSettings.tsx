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
      title="Suggest the next message"
      desc="After a reply that asks or offers something, Alter writes a short answer you can accept with Tab. This uses a little of your limit."
      control={
        <SelectField
          title="Suggest the next message"
          value={value.suggestNext ?? "some"}
          onChange={next => onChange({ ...value, suggestNext: next === "some" ? undefined : next as Settings["suggestNext"] })}
          options={[
            { value: "off", label: "Off" },
            { value: "some", label: "All except Codex" },
            { value: "all", label: "All chats" },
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
