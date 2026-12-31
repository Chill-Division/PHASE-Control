import type { WhatsNewDocument } from "./whats-new";

/** What the demo's integration answers to whats_new_get: a frozen copy of four real releases'
 * highlights from custom_components/crop_steering/WHATS_NEW.md. Frozen on purpose: the dashboard
 * bundle must not read that file, or every release, which dates a section in it, would have to
 * rebuild the bundle, and the release command does not. */
export const DEMO_WHATS_NEW: Omit<WhatsNewDocument, "seen" | "tour"> = {
  version: "2.0.0",
  releases: [
    {
      version: "2.0.0",
      date: "2026-12-31",
      items: [
        "PHASE Control has a refined look across both light/dark modes, dropping the Dial for a traditional chart. The Overview now quickly summarises what your room is currently doing.",
        "Each zone has a page of its own, with a chart each for its moisture, its EC and its shots, improving readability.",
        "Save is in the same place on every page, at the bottom of the screen.",
        "Prefer your zones first? Switch on Open to zones in Settings, on each device you want it for.",
        "Stock tanks have moved to Feed → Reservoir, and the feed schedule to Feed → Recipes.",
      ],
    },
    {
      version: "1.13.0",
      date: "2026-12-18",
      items: [
        "In a room one valve waters, the status line now says when a zone has no moisture reading, and Coming up still shows the room's next shots.",
        "Phone notifications can be set to Urgent only, Everything or Off for the phones you choose in Settings, and urgent ones can ring through silent mode.",
        "Rescue shots and safety shots now send a notification, and the first in each zone reaches your phone straight away.",
      ],
    },
    {
      version: "1.12.0",
      date: "2026-12-10",
      items: [
        "Additional runoff (%) keeps the morning ramp going past its peak until that much more water, as a share of the pot, has run through.",
        "Dryback hold shots now wait for the probe to show the last one, an alert says when a probe doesn't, and zones on one valve keep their own line by day too.",
        "Bug fixes and improvements.",
      ],
    },
    {
      version: "1.11.0",
      date: "2026-12-05",
      items: [
        "Settings → Cards makes cards for your Home Assistant dashboards that show what's next in each room, when a reservoir needs refilling, and what needs you.",
      ],
    },
  ],
};
