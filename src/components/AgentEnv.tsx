import { useState } from "react";
import type { EnvForm } from "../lib/agentEnv";
import Row, { field } from "./SettingsRow";
import Switch from "./Switch";

export default function AgentEnv({ value, problem, codex, onChange }: { value: EnvForm; problem: string; codex: boolean; onChange: (value: EnvForm) => void }) {
  const [open, setOpen] = useState(!!value.env);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="border-b border-[var(--bd-soft)] py-4 text-[0.8125rem]">
      <summary className="cursor-pointer text-[var(--txt-dim)]">Environment settings</summary>
      <Row
        title={<label htmlFor="connection-env">Environment</label>}
        desc={<>One KEY=value per line, for {codex ? "Codex" : "Claude Code"} chats on this connection.
          {problem && <span role="alert" className="block text-[var(--danger)]">{problem}</span>}</>}
      >
        <textarea id="connection-env" value={value.env} onChange={(e) => onChange({ ...value, env: e.target.value })} rows={3}
          placeholder={codex ? "HTTPS_PROXY=http://proxy.example.com:8080" : "ANTHROPIC_BASE_URL=https://router.example.com\nANTHROPIC_AUTH_TOKEN=..."}
          className={`${field} resize-none font-mono`} />
      </Row>
      {value.env.trim() && (
        <Row
          title="Use system credential store"
          desc={value.system ? "The values are saved there and hidden after you save." : "The values stay in Alter settings on this device."}
          control={<Switch title="Use system credential store" on={value.system} onChange={() => onChange({ ...value, system: !value.system })} />}
        />
      )}
    </details>
  );
}
