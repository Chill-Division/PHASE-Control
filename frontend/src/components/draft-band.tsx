import type { ReactNode } from "react";
import "./room-band.css";
import "./draft-band.css";

/** The dark band that waits at the foot of the window while there is something to save, or to decide:
 * what it holds, and the buttons for it. One a page. `standing` is for one that is always there: a
 * phone has no room for that over its page, so there it sits in the page instead. */
export function DraftBand({
  title,
  children,
  actions,
  label = "Unsaved changes",
  standing = false,
}: {
  title: ReactNode;
  children?: ReactNode;
  actions: ReactNode;
  label?: string;
  standing?: boolean;
}) {
  return (
    <section
      className="band draft-band"
      data-standing={standing || undefined}
      role="region"
      aria-label={label}
    >
      <div className="draft-band-text">
        <strong>{title}</strong>
        {children && <span>{children}</span>}
      </div>
      <div className="btn-row">{actions}</div>
    </section>
  );
}
