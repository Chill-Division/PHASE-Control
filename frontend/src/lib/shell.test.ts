import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppBar, PhoneTabs, RoomBar } from "../components/shell";
import { createDemo } from "./demo";
import { buildRoom, discoverRooms } from "./model";
import type { Controller } from "./types";

const states = createDemo();
const rooms = discoverRooms(states);
const controller = (count = 2, extra: Partial<Controller> = {}) =>
  ({
    rooms: rooms.slice(0, count),
    states,
    roomId: rooms[0].id,
    room: buildRoom(states, rooms[0]),
    connection: "live",
    demo: false,
    ...extra,
  }) as unknown as Controller;
const MENU = 'aria-label="Home Assistant’s menu"';

describe("the bar across the top", () => {
  const bar = (haMenu: (() => void) | null, drafts = 0) =>
    renderToStaticMarkup(
      createElement(AppBar, {
        controller: controller(),
        section: "plan",
        open: () => {},
        drafts,
        haMenu,
        dark: false,
        setDark: () => {},
      }),
    );
  it("has Home Assistant's menu first, then the app and its maker, the six sections and the theme", () => {
    const html = bar(() => {});
    const order = [MENU, "PHASE Control", "Chill Division", 'aria-label="Sections"', "dark theme"];
    const places = order.map((text) => html.indexOf(text));
    expect(places.every((place) => place >= 0)).toBe(true);
    expect([...places].sort((a, b) => a - b)).toEqual(places);
    const named = [...html.matchAll(/data-name="([^"]+)"/g)].map(([, name]) => name);
    expect(named).toEqual(["Overview", "Strategy", "Insights", "Feed", "Settings", "Help"]);
    expect(html).toMatch(/data-name="Strategy"[^>]*aria-current="page"/);
  });
  it("has no Home Assistant menu outside Home Assistant", () => {
    expect(bar(null)).not.toContain(MENU);
  });
  it("counts the changes Strategy hasn't saved", () => {
    expect(bar(null)).not.toContain("unsaved");
    expect(bar(null, 1)).toContain('aria-label="1 unsaved change"');
    expect(bar(null, 3)).toContain('aria-label="3 unsaved changes"');
  });
});

describe("the rooms", () => {
  const roomBar = (count: number, extra: Partial<Controller> = {}) =>
    renderToStaticMarkup(
      createElement(RoomBar, {
        controller: controller(count, extra),
        choose: () => {},
        utilities: "utilities",
      }),
    );
  it("are a chip each, with what each is doing, and the one on show marked", () => {
    expect(rooms.length).toBeGreaterThan(1);
    const html = roomBar(2);
    expect(html.match(/class="room-chip"/g)).toHaveLength(2);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain("Watering now");
  });
  it("say what they last said once Home Assistant is out of reach", () => {
    expect(roomBar(2, { connection: "offline" })).toContain("Last known: Watering now");
  });
  it("aren't shown when there is only one, but what sits beside them is", () => {
    const html = roomBar(1);
    expect(html).not.toContain("room-chips");
    expect(html).toContain("utilities");
  });
});

describe("a phone's tabs", () => {
  const tabs = (section: "overview" | "help", more = false) =>
    renderToStaticMarkup(
      createElement(PhoneTabs, { section, more, open: () => {}, openMore: () => {}, drafts: 0 }),
    );
  const current = (html: string) =>
    [...html.matchAll(/aria-current="page"[^>]*>.*?<\/span>([A-Z][a-z]+)/g)].map(
      ([, name]) => name,
    );
  it("are the four sections and More, which Settings and Help are under", () => {
    expect(current(tabs("overview"))).toEqual(["Overview"]);
    expect(current(tabs("help"))).toEqual(["More"]);
    expect(current(tabs("overview", true))).toEqual(["More"]);
  });
});
