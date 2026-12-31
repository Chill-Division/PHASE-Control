import {
  Activity,
  ChevronRight,
  CircleHelp,
  Compass,
  Droplets,
  LayoutGrid,
  Moon,
  Settings2,
  type LucideIcon,
} from "lucide-react";
import type { Page } from "@/components/dashboard";
import { LiveStatus, RunningVersions } from "@/components/shell";
import type { Controller } from "@/lib/types";
import "./more.css";

/** A phone's More tab: what the four tabs leave out, light or dark, and the versions running. */
export function More({
  controller,
  navigate,
  startTour,
  dark,
  setDark,
}: {
  controller: Controller;
  navigate: (page: Page) => void;
  startTour: () => void;
  dark: boolean;
  setDark: (on: boolean) => void;
}) {
  const rows: [LucideIcon, string, string, () => void][] = [
    [
      Settings2,
      "Settings",
      "Water units, notifications, what opens first",
      () => navigate("settings"),
    ],
    [
      Droplets,
      "Rooms & hardware",
      "Plumbing, probes, pot sizes and tests",
      () => navigate("setup"),
    ],
    [LayoutGrid, "Cards", "PHASE Control on your own dashboards", () => navigate("cards")],
    [Activity, "Activity", "Every shot, phase change and setting", () => navigate("activity")],
    [CircleHelp, "Help", "Every error code, the phases and the terms", () => navigate("help")],
    [Compass, "Take the tour", "Six stops, two minutes", startTour],
  ];
  return (
    <div className="page more-page">
      <nav className="card flush" aria-label="More">
        <ul className="rows">
          {rows.map(([Icon, name, note, act]) => (
            <li key={name}>
              <button type="button" className="more-row" onClick={act}>
                <Icon aria-hidden="true" />
                <span>
                  <strong>{name}</strong>
                  <small>{note}</small>
                </span>
                <ChevronRight aria-hidden="true" />
              </button>
            </li>
          ))}
          <li>
            <div className="more-row">
              <Moon aria-hidden="true" />
              <span>
                <strong id="more-dark">Dark theme</strong>
                <small>Easier on the eyes at lights-off</small>
              </span>
              <button
                type="button"
                role="switch"
                className="switch"
                aria-checked={dark}
                aria-labelledby="more-dark"
                onClick={() => setDark(!dark)}
              >
                <span className="switch-thumb" aria-hidden="true" />
              </button>
            </div>
          </li>
        </ul>
      </nav>
      <div className="more-foot source">
        <LiveStatus controller={controller} />
        <RunningVersions controller={controller} />
      </div>
    </div>
  );
}
