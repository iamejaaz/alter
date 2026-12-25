import { useLayoutEffect, useRef, type ReactNode } from "react";
import "../../extension/choice.js";
import "../../extension/choice.css";

interface Props {
  label: string;
  title?: string;
  options: { value: string; label: string; description?: string; disabled?: boolean; action?: boolean }[];
  onPick: (value: string) => void;
  className?: string;
  children: ReactNode;
}

export default function ActionMenu(props: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  useLayoutEffect(() => attachAlterChoice(trigger.current!, () => ({ options: latest.current.options, value: "" }), value => latest.current.onPick(value)), []);
  return (
    <span className="contents">
      <button ref={trigger} type="button" aria-label={props.label} title={props.title ?? props.label} className={props.className}>{props.children}</button>
    </span>
  );
}
