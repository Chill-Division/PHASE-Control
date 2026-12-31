import type { Page } from "@/components/dashboard";

/** One stop of the first-run tour: the page it shows and what on it the words are about. */
export interface TourStep {
  id: string;
  /** The page it opens; null stays where it is. */
  page: Page | null;
  title: string;
  /** Plain words; **two asterisks** around a name the page shows. */
  text: string;
  /** What it points at: every element the first of these selectors finds, as one. None: nothing. */
  target: string[];
}

/** The tour: where things are, then how to switch the room on. `reservoir`: the room has one, so Feed
 * has something to say about it. */
export function tourSteps(reservoir: boolean): TourStep[] {
  return [
    {
      id: "welcome",
      page: null,
      title: "Welcome to PHASE Control",
      text: "It waters this room by itself, from your probes and your targets. Here’s where everything is, in six stops. Skip it at any time. **Help** starts it again.",
      target: [],
    },
    {
      id: "overview",
      page: "overview",
      title: "Overview",
      text: "What the room is doing and what comes next, then each zone’s day as a line across the hours. Open a zone for its whole day, every shot and why.",
      target: ["[data-zones]", "[data-overview]"],
    },
    {
      id: "plan",
      page: "strategy",
      title: "Strategy",
      text: "Where you steer. **Today** sets each zone’s targets for the four phases, from the morning dryback to the overnight one. **Schedule** moves them through the grow, more vegetative or more generative, week by week.",
      target: [".page-head"],
    },
    {
      id: "feed",
      page: "reservoir",
      title: "Feed",
      text: reservoir
        ? "The tank the controller looks after: how full it is, when it next refills, the batch it mixes and how much of each concentrate is left. **Recipes** says what each stage is fed, and when."
        : "For a tank the controller fills and doses by itself. Map its level sensor, valves and dosers in **Settings** and it shows here, with how much of each concentrate is left.",
      target: [".page-head"],
    },
    {
      id: "settings",
      page: "setup",
      title: "Settings",
      text: "**Rooms & hardware** holds what this room is wired to: its valves, pump, probes and pot sizes. Work down its **Check it before it waters** list and you’ll see the water reach the drippers.",
      target: ["[data-room-tests]", ".page-head"],
    },
    {
      id: "switch",
      page: "overview",
      title: "Switch it on",
      text: "When the probes read right, switch it on here. **Steering** lets the controller water the room. **Watching only** reads the probes and follows the phases without watering, and **Room off** is for a room with nothing growing. Each one shows what changes before it’s saved.",
      target: ["[data-change-mode]", ".start-steering", ".band"],
    },
  ];
}

/** `text` in pieces, every other one inside two asterisks: [plain, bold, plain, …]. */
export const textPieces = (text: string) => text.split("**");
