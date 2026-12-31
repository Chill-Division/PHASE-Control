import { useEffect, useState, type ReactNode } from "react";
import {
  Beaker,
  CalendarRange,
  ChartNoAxesCombined,
  CircleHelp,
  Ellipsis,
  House,
  Menu,
  Moon,
  RefreshCw,
  Settings2,
  Sun,
} from "lucide-react";
import { ActivityPanel } from "@/components/activity-panel";
import { BrandGlyph, ChillDivisionLogo } from "@/components/brand-glyph";
import { time } from "@/components/dashboard";
import { ageText } from "@/lib/controller-health";
import { roomStatus, runningVersions } from "@/lib/model";
import { MODE_WORDS, roomMode, type RoomMode } from "@/lib/room-mode";
import type { Controller, RoomStatus } from "@/lib/types";
import "./shell.css";

export type SectionId = "overview" | "plan" | "insights" | "feed" | "settings" | "help";
const ICONS: Record<SectionId, typeof House> = {
  overview: House,
  plan: CalendarRange,
  insights: ChartNoAxesCombined,
  feed: Beaker,
  settings: Settings2,
  help: CircleHelp,
};
/** The bar's and the phone tabs' short names. */
export const SHORT: Record<SectionId, string> = {
  overview: "Overview",
  plan: "Strategy",
  insights: "Insights",
  feed: "Feed",
  settings: "Settings",
  help: "Help",
};
const SECTIONS = Object.keys(SHORT) as SectionId[];

function DraftCount({ count }: { count: number }) {
  if (!count) return null;
  return (
    <i
      className="draft-count"
      aria-label={`${count} unsaved ${count === 1 ? "change" : "changes"}`}
    >
      {count}
    </i>
  );
}

/** The bar across the top, as Chill Division's other apps have it: the app and its maker, the
 * sections, and light or dark. Home Assistant's own menu comes first when the dashboard is inside
 * it, where Home Assistant keeps it. On a phone the sections are tabs at the foot instead. */
export function AppBar({
  controller,
  section,
  open,
  drafts,
  haMenu,
  dark,
  setDark,
}: {
  controller: Controller;
  section: SectionId | null;
  open: (id: SectionId) => void;
  drafts: number;
  haMenu: (() => void) | null;
  dark: boolean;
  setDark: (dark: boolean) => void;
}) {
  const version = runningVersions(controller.states, controller.room.room).integration;
  return (
    <header className="app-bar">
      <div className="app-bar-inner">
        {haMenu && (
          <button
            type="button"
            className="btn ha-menu"
            data-variant="ghost"
            data-size="icon"
            onClick={haMenu}
            aria-label="Home Assistant’s menu"
            title="Home Assistant’s menu"
          >
            <Menu aria-hidden="true" />
          </button>
        )}
        <a
          href="#/overview"
          className="app-brand"
          aria-label="PHASE Control, Overview"
          onClick={(event) => {
            event.preventDefault();
            open("overview");
          }}
        >
          <span className="brand-mark" aria-hidden="true">
            <BrandGlyph size={25} />
          </span>
          <span>
            <strong>PHASE Control</strong>
            <small>{controller.demo ? "Demo" : version ? `v${version}` : "Crop steering"}</small>
          </span>
        </a>
        <span className="app-maker">
          <span aria-hidden="true">by</span>
          <ChillDivisionLogo />
        </span>
        <nav className="app-nav" aria-label="Sections">
          {SECTIONS.map((id) => (
            <button
              key={id}
              type="button"
              data-name={SHORT[id]}
              aria-current={section === id ? "page" : undefined}
              onClick={() => open(id)}
            >
              {SHORT[id]}
              {id === "plan" && <DraftCount count={drafts} />}
            </button>
          ))}
        </nav>
        <button
          type="button"
          className="btn theme-toggle"
          data-variant="outline"
          data-size="icon"
          aria-label={`Switch to the ${dark ? "light" : "dark"} theme`}
          title={dark ? "Light theme" : "Dark theme"}
          onClick={() => setDark(!dark)}
        >
          {dark ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
        </button>
      </div>
    </header>
  );
}

/** The phone's sections, at the foot of the screen: the four, and More for the rest. */
export function PhoneTabs({
  section,
  more,
  open,
  openMore,
  drafts,
}: {
  section: SectionId;
  more: boolean;
  open: (id: SectionId) => void;
  openMore: () => void;
  drafts: number;
}) {
  const tab = (id: SectionId | "more") => {
    const Icon = id === "more" ? Ellipsis : ICONS[id];
    // Settings and Help are under More.
    const under = section === "settings" || section === "help";
    const current = id === "more" ? more || under : !more && section === id;
    return (
      <button
        key={id}
        type="button"
        className="phone-tab"
        aria-current={current ? "page" : undefined}
        onClick={() => (id === "more" ? openMore() : open(id))}
      >
        <span className="phone-tab-icon">
          <Icon size={21} strokeWidth={1.8} aria-hidden="true" />
          {id === "plan" && <DraftCount count={drafts} />}
        </span>
        {id === "more" ? "More" : SHORT[id]}
      </button>
    );
  };
  return (
    <nav className="phone-tabs" aria-label="Sections">
      {(["overview", "plan", "insights", "feed", "more"] as const).map(tab)}
    </nav>
  );
}

export function useTick(ms: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), ms);
    return () => window.clearInterval(timer);
  }, [ms]);
}

/** What a room is doing, in the two or three words its chip has room for. */
export function roomWord(status: RoomStatus, mode: RoomMode | null): string {
  if (status.tone === "off") return "Off";
  if (status.tone === "stale") return "Not reporting";
  if (status.tone === "watering") return "Watering now";
  // Watching only on purpose is a choice, not a hold.
  if (status.tone === "stopped" && mode === "watching" && status.action?.mode === "steering")
    return MODE_WORDS.watching.label;
  return status.text;
}

/** Every room, on every page: what each is doing, and the one on show. With one room, only what is
 * beside them: the connection, a refresh and the latest records. */
export function RoomBar({
  controller,
  choose,
  utilities,
}: {
  controller: Controller;
  choose: (id: string) => void;
  utilities: ReactNode;
}) {
  useTick(15_000);
  const now = Date.now();
  const offline = controller.connection === "offline";
  const rooms = controller.rooms.length > 1;
  return (
    <div className="room-bar" data-rooms={rooms || undefined}>
      {rooms && (
        <nav className="room-chips" aria-label="Rooms" data-offline={offline || undefined}>
          {controller.rooms.map((room) => {
            const status = roomStatus(controller.states, room, now);
            const word = roomWord(status, roomMode(controller.states, room).mode);
            // Watching only is a choice, not something that needs anyone.
            const tone = word === MODE_WORDS.watching.label ? "off" : status.tone;
            return (
              <button
                key={room.id}
                type="button"
                className="room-chip"
                data-tone={tone}
                aria-current={room.id === controller.roomId ? "page" : undefined}
                onClick={() => choose(room.id)}
              >
                <i aria-hidden="true" />
                <span>{room.name}</span>
                {/* Home Assistant out of reach: what each room last said, and said so. */}
                <small>
                  {offline ? "Last known: " : ""}
                  {word}
                </small>
              </button>
            );
          })}
        </nav>
      )}
      {utilities}
    </div>
  );
}

/** Live, demo, connecting or offline, and when the newest data came. */
export function LiveStatus({ controller }: { controller: Controller }) {
  useTick(30_000);
  const at = controller.lastUpdated;
  const age = at ? Date.now() - new Date(at).getTime() : null;
  const text =
    controller.connection === "live"
      ? `Live, updated ${time(at)}`
      : controller.connection === "demo"
        ? `Demo data, ${time(at)}`
        : controller.connection === "connecting"
          ? "Connecting…"
          : at
            ? `Offline, last ${time(at)}${age !== null ? ` (${ageText(age)} ago)` : ""}`
            : "Offline";
  return (
    <span className="live-status" data-connection={controller.connection}>
      {text}
    </span>
  );
}

/** Beside the rooms on every page: the connection, a refresh, and the latest records. */
export function Utilities({
  controller,
  refresh,
  refreshing,
  openLog,
}: {
  controller: Controller;
  refresh: () => void;
  refreshing: boolean;
  openLog: () => void;
}) {
  return (
    <div className="page-utilities">
      <LiveStatus controller={controller} />
      <button
        type="button"
        className="btn"
        data-variant="ghost"
        data-size="icon"
        aria-label="Refresh controller data"
        title="Refresh"
        disabled={refreshing || controller.connection === "connecting"}
        onClick={refresh}
      >
        <RefreshCw className={refreshing ? "spin" : ""} aria-hidden="true" />
      </button>
      <ActivityPanel controller={controller} openLog={openLog} />
    </div>
  );
}

/** The versions the running integration and controller report, to quote in a problem report. Not in
 * the demo, which runs neither. */
export function RunningVersions({ controller }: { controller: Controller }) {
  if (controller.demo) return null;
  const versions = runningVersions(controller.states, controller.room.room);
  return (
    <dl
      className="running-versions"
      aria-label="Running versions"
      title="Reported by the running integration and controller, not by this page"
    >
      <div>
        <dt>Integration</dt>
        <dd>{versions.integration ?? "not reported"}</dd>
      </div>
      <div>
        <dt>Controller</dt>
        <dd>{versions.controller ?? "not reported"}</dd>
      </div>
    </dl>
  );
}
