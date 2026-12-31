import type { ComponentProps } from "react";
import "./mini-visuals.css";

/** Green is on or good, red a fault, amber wants a look, the accent is water; what is off, a phase
 * change and the rest are grey. */
export type PillTone = "on" | "off" | "fault" | "warn" | "water" | "phase" | "neutral" | "unknown";

/** A rounded state pill. The dot marks a state that can change on its own, like a valve. */
export function Pill({
  tone,
  dot = false,
  children,
  ...rest
}: ComponentProps<"span"> & { tone: PillTone; dot?: boolean }) {
  return (
    <span className="pill" data-tone={tone} {...rest}>
      {dot && <span className="pill-dot" />}
      {children}
    </span>
  );
}
