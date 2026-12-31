import { createContext, useContext, type ReactNode } from "react";

/** The section a page is in and that section's pages, which every page's heading shows. App gives it. */
export interface PageNav {
  section: string;
  tabs: readonly { id: string; label: string }[];
  current: string;
  choose: (id: string) => void;
}
export const PageNavContext = createContext<PageNav>({
  section: "",
  tabs: [],
  current: "",
  choose: () => {},
});

/** A page's heading: the section over it, what the page says or is, a line about it, and the
 * section's other pages as chips beside it. */
export function PageHead({
  title,
  children,
  side,
  eyebrow,
}: {
  title: ReactNode;
  children?: ReactNode;
  /** What stands beside the heading, after the section's pages: the page's own buttons. */
  side?: ReactNode;
  /** Instead of the section: where a page in a page belongs. */
  eyebrow?: ReactNode;
}) {
  const { section, tabs, current, choose } = useContext(PageNavContext);
  return (
    <header className="page-head">
      <div>
        {(eyebrow ?? section) && <span className="eyebrow">{eyebrow ?? section}</span>}
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {tabs.length > 1 && (
        <nav className="chips chip-row section-tabs" aria-label={`${section} views`}>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className="chip"
              aria-current={current === tab.id ? "page" : undefined}
              onClick={() => choose(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </nav>
      )}
      {side}
    </header>
  );
}
