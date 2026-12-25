import { useState } from "react";
import { moveToSystem, plainCount } from "../lib/systemKeys";
import { IS_MAC, type Settings } from "../lib/store";
import Row, { action } from "./SettingsRow";

const WORDS = {
  connections: ["1 API key is saved in Alter settings", "API keys are saved in Alter settings"],
  connectors: ["1 connector keeps its values in Alter settings", "connectors keep their values in Alter settings"],
};

export default function MoveKeys({ kind, settings, apply }: {
  kind: "connections" | "connectors";
  settings: Settings;
  apply: (edit: (s: Settings) => Settings) => Settings | null;
}) {
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState("");
  const count = plainCount(settings, kind);
  if (!count) return null;
  const move = async () => {
    setMoving(true);
    setError("");
    await moveToSystem(settings, kind, apply).catch((e) => setError(`Nothing was moved. ${e instanceof Error ? e.message : e}`));
    setMoving(false);
  };
  return (
    <Row
      title={count === 1 ? WORDS[kind][0] : `${count} ${WORDS[kind][1]}`}
      desc={
        <>
          Move {count === 1 ? "it" : "them"} to the credential store of this computer, where other apps cannot read {count === 1 ? "it" : "them"} freely.
          {IS_MAC && " macOS may ask you to allow Alter, also after an update."}
          {error && <span role="alert" className="mt-1 block text-[var(--danger)]">{error}</span>}
        </>
      }
      control={<button onClick={() => void move()} disabled={moving} className={action}>{moving ? "Moving…" : "Move"}</button>}
    />
  );
}
