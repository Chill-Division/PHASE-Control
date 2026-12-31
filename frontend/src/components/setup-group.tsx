import { useEffect, useRef, useState, type ReactNode } from "react";
import "./setup-group.css";

/** Settings that go together under one name, shut away: it says what they come to while it is shut.
 * It opens by itself when something in it needs doing, and only a person shuts it again: saving a
 * change used to shut the panel it was made in. */
export function SetupGroup({
  name,
  says,
  open = false,
  pill,
  id,
  children,
}: {
  name: ReactNode;
  says: ReactNode;
  /** Something in it needs doing, or has been changed. */
  open?: boolean;
  /** Beside the words: that it has changed, or what is wrong with it. */
  pill?: ReactNode;
  /** What the checks and the plumbing drawing find it by. */
  id: string;
  children: ReactNode;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const [first] = useState(open);
  useEffect(() => {
    if (open && panel.current) panel.current.open = true;
  }, [open]);
  return (
    <details ref={panel} className="setup-group" open={first || undefined} data-setup-group={id}>
      <summary>
        <strong>{name}</strong>
        <span>{says}</span>
        {pill}
      </summary>
      <div className="setup-group-body">{children}</div>
    </details>
  );
}
