import { useEffect, useRef, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useController } from "@/lib/use-controller";
import { useHaTheme } from "@/lib/ha-theme";
import { useHaShell } from "@/lib/ha-shell";
import { errorText } from "@/lib/utils";
import { descriptor } from "@/lib/model";
import { RESERVOIR_KEYS } from "@/lib/feed";
import { OpeningBand } from "@/components/room-band";
import { RoomOffBanner } from "@/components/room-controls";
import { StatusLines } from "@/components/status-line";
import { WaterViewProvider } from "@/lib/water-view";
import { WhatsNewOnUpdate } from "@/components/whats-new";
import { Tour } from "@/components/tour";
import { tourSteps } from "@/lib/tour";
import { type Page } from "@/components/dashboard";
import { AppBar, PhoneTabs, RoomBar, Utilities, type SectionId } from "@/components/shell";
import { PageHead, PageNavContext } from "@/components/page-head";
import { Overview } from "@/pages/overview";
import { ZonePage } from "@/pages/zone";
import { Strategy, type Drafts } from "@/pages/strategy";
import { ActivityPage } from "@/pages/activity";
import { Settings } from "@/pages/settings";
import { Cards } from "@/pages/cards";
import { Help } from "@/pages/help";
import { GrowPlanner } from "@/pages/grow-planner";
import { Setup } from "@/pages/setup";
import { Insights } from "@/pages/insights";
import { Water } from "@/pages/water";
import { Comparison } from "@/pages/comparison";
import { Reservoir } from "@/pages/reservoir";
import { More } from "@/pages/more";

/** The sections, each one page or a few tabs. A tab is a page with its own address. */
const sections = [
  { id: "overview", label: "Overview", tabs: [{ id: "overview", label: "Overview" }] },
  {
    id: "plan",
    label: "Irrigation strategy",
    tabs: [
      { id: "strategy", label: "Today" },
      { id: "grow-plan", label: "Schedule" },
    ],
  },
  {
    id: "insights",
    label: "Insights",
    tabs: [
      { id: "insights", label: "Zone" },
      { id: "water", label: "Water" },
      { id: "compare", label: "Compare runs" },
      { id: "activity", label: "Activity" },
    ],
  },
  {
    id: "feed",
    label: "Feed",
    tabs: [
      { id: "reservoir", label: "Reservoir" },
      { id: "recipes", label: "Recipes" },
    ],
  },
  {
    id: "settings",
    label: "Settings",
    tabs: [
      { id: "settings", label: "General" },
      { id: "setup", label: "Rooms & hardware" },
      { id: "cards", label: "Cards" },
    ],
  },
  { id: "help", label: "Help", tabs: [{ id: "help", label: "Help" }] },
] as const satisfies readonly {
  id: SectionId;
  label: string;
  tabs: readonly { id: Page; label: string }[];
}[];
type Section = (typeof sections)[number];
const SHARED_DRAFT: readonly Page[] = ["reservoir", "recipes"];
/** Pages no tab opens: a zone's own, from the Overview, and a phone's More. */
const UNLISTED: readonly Page[] = ["zone", "more"];
/** The pages whose heading never changes. The others say something about the room in theirs. */
const HEADS: Partial<Record<Page, { title: string; text?: string }>> = {
  water: {
    title: "Water",
    text: "Litres for all the plants in a zone. A grow-day runs from lights-on to lights-on.",
  },
  compare: {
    title: "Compare runs",
    text: "One grow against an earlier one, lined up by the day each had reached.",
  },
  activity: {
    title: "Activity",
    text: "What the controller has recorded in this room, newest first.",
  },
  settings: { title: "General", text: "Grouped by who each one changes things for." },
  cards: {
    title: "Cards",
    text: "Put PHASE Control on any Home Assistant dashboard, a card at a time.",
  },
  more: { title: "Everything else" },
};
const sectionOf = (page: Page): Section =>
  sections.find((section) => section.tabs.some((tab) => tab.id === page)) ?? sections[0];
/** Pages that have moved: an old link or bookmark still opens where they went. */
const MOVED: Record<string, Page> = { stock: "reservoir" };
function readPage(): Page {
  const named = window.location.hash.replace(/^#\/?/, "").split("?")[0];
  const hash = MOVED[named] ?? named;
  return UNLISTED.includes(hash as Page) ||
    sections.some((section) => section.tabs.some((tab) => tab.id === hash))
    ? (hash as Page)
    : "overview";
}
/** The zone a link to a zone's page names: #/zone?zone=2. */
function readZone(): number | undefined {
  const id = Number(new URLSearchParams(window.location.hash.split("?")[1]).get("zone"));
  return Number.isInteger(id) && id > 0 ? id : undefined;
}
const address = (page: Page, zone?: number) =>
  `#/${page}${page === "zone" && zone !== undefined ? `?zone=${zone}` : ""}`;
export default function App() {
  const controller = useController();
  const [page, setPage] = useState<Page>(readPage);
  const [drafts, setDrafts] = useState<Drafts>({});
  const [zoneId, setZoneId] = useState<number | undefined>(readZone);
  const [workspaceDirty, setWorkspaceDirty] = useState(false);
  const [pending, setPending] = useState<(() => void) | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  // The first-run tour's stop on show; null while it is not.
  const [tour, setTour] = useState<number | null>(null);
  const theme = useHaTheme();
  const haShell = useHaShell();
  const pageRef = useRef(page);
  const dirtyRef = useRef(false);
  dirtyRef.current = Object.keys(drafts).length > 0 || workspaceDirty;
  pageRef.current = page;
  function confirmNavigation(action: () => void) {
    if (dirtyRef.current) setPending(() => action);
    else action();
  }
  function navigate(next: Page, nextZone?: number) {
    if (next === page && (nextZone === undefined || nextZone === zoneId)) return;
    // Feed's Reservoir and Recipes are one draft, saved together: moving between them keeps it.
    const sameDraft = SHARED_DRAFT.includes(page) && SHARED_DRAFT.includes(next);
    (sameDraft ? (action: () => void) => action() : confirmNavigation)(() => {
      setPage(next);
      setZoneId(nextZone);
      window.history.pushState(null, "", address(next, nextZone));
      window.scrollTo({ top: 0 });
    });
  }
  function chooseRoom(id: string) {
    if (id === controller.roomId) return;
    confirmNavigation(() => {
      setDrafts({});
      setZoneId(undefined);
      controller.changeRoom(id);
    });
  }
  useEffect(() => {
    const hashChange = () => {
      const next = readPage();
      if (next === pageRef.current) {
        if (next === "zone") setZoneId(readZone());
        return;
      }
      const sameDraft = SHARED_DRAFT.includes(pageRef.current) && SHARED_DRAFT.includes(next);
      if (dirtyRef.current && !sameDraft) {
        window.history.replaceState(null, "", `#/${pageRef.current}`);
        setPending(() => () => {
          setPage(next);
          window.history.pushState(null, "", `#/${next}`);
        });
      } else {
        setPage(next);
        setZoneId(readZone());
      }
    };
    window.addEventListener("hashchange", hashChange);
    window.addEventListener("popstate", hashChange);
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => {
      window.removeEventListener("hashchange", hashChange);
      window.removeEventListener("popstate", hashChange);
      window.removeEventListener("beforeunload", beforeUnload);
    };
  }, []);
  const section = sectionOf(page);
  // A room without a reservoir has no recipes to feed from: Feed is one page, which says how to map a
  // reservoir and keeps the stock tanks.
  const reservoirMapped = RESERVOIR_KEYS.some(
    (key) => descriptor(controller.states, controller.room.room)?.attributes?.[key],
  );
  const tabsOf = (item: Section) =>
    item.tabs.filter((tab) => tab.id !== "recipes" || reservoirMapped || page === "recipes");
  const tab = section.tabs.find((item) => item.id === page);
  const zoneName = controller.room.zones.find((zone) => zone.id === zoneId)?.name;
  const pageLabel =
    page === "more"
      ? "More"
      : page === "zone"
        ? (zoneName ?? "Zone")
        : section.tabs.length > 1 && tab
          ? `${section.label} › ${tab.label}`
          : section.label;
  useEffect(() => {
    document.title = `${pageLabel} · ${controller.room.room.name} · PHASE Control`;
  }, [pageLabel, controller.room.room.name]);
  async function refresh() {
    setRefreshing(true);
    setRefreshError("");
    try {
      await controller.refresh();
    } catch (error) {
      setRefreshError(errorText(error));
    } finally {
      setRefreshing(false);
    }
  }
  const draftCount = Object.keys(drafts).length;
  const haMenu = haShell.available ? haShell.toggle : null;
  const openSection = (id: SectionId) => {
    const target = sections.find((item) => item.id === id) ?? sections[0];
    if (target.id === section.id && !UNLISTED.includes(page)) return;
    navigate(tabsOf(target)[0].id);
  };
  const utilities = (
    <Utilities
      controller={controller}
      refresh={refresh}
      refreshing={refreshing}
      openLog={() => navigate("activity")}
    />
  );
  const shell = (
    <div className="app-frame">
      <a
        href="#main-content"
        className="skip-link"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById("main-content")?.focus();
        }}
      >
        Skip to content
      </a>
      <AppBar
        controller={controller}
        section={page === "more" ? null : section.id}
        open={openSection}
        drafts={draftCount}
        haMenu={haMenu}
        dark={theme.dark}
        setDark={(dark) => theme.setPreference(dark ? "dark" : "light")}
      />
      <main id="main-content" tabIndex={-1}>
        <div className="main-inner">
          <RoomBar controller={controller} choose={chooseRoom} utilities={utilities} />
          {controller.demo && (
            <div className="demo-banner">
              <span>
                <strong>Demo data</strong> · Explore sample readings and try settings safely.
                Changes stay in memory.
              </span>
              <span>No live equipment connected</span>
            </div>
          )}
          {(controller.connection === "offline" || controller.error || refreshError) && (
            <div className="connection-banner" role="alert">
              <div>
                <strong>
                  {controller.connection === "offline"
                    ? "Can’t reach Home Assistant"
                    : "Connection needs attention"}
                </strong>
                <p>
                  {refreshError ||
                    controller.error ||
                    "Live updates are unavailable. Connect Home Assistant to continue."}
                  {controller.lastUpdated && controller.connection === "offline"
                    ? " Displayed values are the last received readings."
                    : ""}
                </p>
              </div>
              {page !== "settings" && (
                <Button variant="outline" onClick={() => navigate("settings")}>
                  Connection settings <ArrowUpRight size={16} />
                </Button>
              )}
            </div>
          )}
          <StatusLines
            controller={controller}
            problemsOnly
            skip={page === "overview" ? controller.roomId : null}
          />
          {page !== "overview" && <RoomOffBanner controller={controller} />}
          {HEADS[page] && <PageHead title={HEADS[page].title}>{HEADS[page].text}</PageHead>}
          {page === "overview" &&
            (controller.connection === "connecting" && !controller.rooms.length ? (
              <OpeningBand />
            ) : (
              <Overview key={controller.roomId} controller={controller} navigate={navigate} />
            ))}
          {page === "zone" && (
            <ZonePage
              key={controller.roomId}
              controller={controller}
              zoneId={zoneId}
              navigate={navigate}
            />
          )}
          {page === "more" && (
            <More
              controller={controller}
              navigate={navigate}
              startTour={() => setTour(0)}
              dark={theme.dark}
              setDark={(on) => theme.setPreference(on ? "dark" : "light")}
            />
          )}
          {page === "strategy" && (
            <Strategy
              key={controller.roomId}
              controller={controller}
              drafts={drafts}
              setDrafts={setDrafts}
              selectedZone={zoneId}
            />
          )}
          {page === "grow-plan" && (
            <GrowPlanner
              key={controller.roomId}
              controller={controller}
              onDirtyChange={setWorkspaceDirty}
            />
          )}
          {page === "compare" && (
            <Comparison
              key={controller.roomId}
              controller={controller}
              onDirtyChange={setWorkspaceDirty}
            />
          )}
          {page === "insights" && (
            <Insights key={controller.roomId} controller={controller} navigate={navigate} />
          )}
          {page === "water" && <Water key={controller.roomId} controller={controller} />}
          {page === "setup" && (
            <Setup
              key={controller.roomId}
              controller={controller}
              onDirtyChange={setWorkspaceDirty}
            />
          )}
          {page === "activity" && <ActivityPage key={controller.roomId} controller={controller} />}
          {(page === "reservoir" || page === "recipes") && (
            <Reservoir
              key={controller.roomId}
              controller={controller}
              navigate={navigate}
              onDirtyChange={setWorkspaceDirty}
              view={page}
            />
          )}
          {page === "settings" && (
            <Settings
              controller={controller}
              theme={theme.preference}
              setTheme={theme.setPreference}
              themeSource={theme.source}
              embedded={haShell.available}
            />
          )}
          {page === "cards" && <Cards controller={controller} dark={theme.dark} />}
          {page === "help" && <Help controller={controller} startTour={() => setTour(0)} />}
        </div>
      </main>
      <PhoneTabs
        section={section.id}
        more={page === "more"}
        open={openSection}
        openMore={() => navigate("more")}
        drafts={draftCount}
      />
      <WhatsNewOnUpdate controller={controller} onTour={() => setTour(0)} />
      {tour !== null && (
        <Tour
          steps={tourSteps(reservoirMapped)}
          index={tour}
          page={page}
          navigate={navigate}
          onIndex={setTour}
          onClose={() => setTour(null)}
        />
      )}
      <Dialog
        open={Boolean(pending)}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Discard unsaved workspace changes?</DialogTitle>
            <DialogDescription>
              You have unsaved changes in {controller.room.room.name}. Leaving this view or changing
              rooms will discard them.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPending(null)}>
              Keep editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const action = pending;
                setDrafts({});
                setWorkspaceDirty(false);
                dirtyRef.current = false;
                setPending(null);
                action?.();
              }}
            >
              Discard and continue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
  const nav = {
    section: page === "more" ? "" : section.label,
    tabs: UNLISTED.includes(page) ? [] : tabsOf(section),
    current: page,
    choose: (id: string) => navigate(id as Page),
  };
  return (
    <PageNavContext.Provider value={nav}>
      <WaterViewProvider controller={controller}>{shell}</WaterViewProvider>
    </PageNavContext.Provider>
  );
}
