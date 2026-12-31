import type { ReactNode } from "react";
import { CircleHelp } from "lucide-react";
import { Popover } from "radix-ui";
import "./setting-help.css";

/** The "?" beside a name that needs more than the line under it. Opened by a click or tap, not on
 * hover: a phone has no hover. Escape or a click outside closes it. */
export function HelpTip({ about, children }: { about: string; children: ReactNode }) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button type="button" className="setting-help-trigger" aria-label={`About ${about}`}>
          <CircleHelp size={15} aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="setting-help"
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={12}
        >
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
