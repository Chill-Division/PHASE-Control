import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PhoneTop } from "../components/shell";
import { createDemo } from "./demo";
import { discoverRooms } from "./model";
import type { Controller } from "./types";

const states = createDemo();
const rooms = discoverRooms(states);
const render = (count: number, haMenu: (() => void) | null) =>
  renderToStaticMarkup(
    createElement(PhoneTop, {
      controller: {
        rooms: rooms.slice(0, count),
        states,
        roomId: rooms[0].id,
      } as unknown as Controller,
      choose: () => {},
      haMenu,
    }),
  );
const MENU = 'aria-label="Home Assistant’s menu"';

describe("the top of a phone's page", () => {
  it("has Home Assistant's menu first, then the rooms", () => {
    expect(rooms.length).toBeGreaterThan(1);
    const html = render(2, () => {});
    expect(html).toContain(MENU);
    expect(html.indexOf(MENU)).toBeLessThan(html.indexOf('class="room-chips"'));
    expect(html).not.toContain("phone-brand");
  });
  it("with one room, has the menu and the brand", () => {
    const html = render(1, () => {});
    expect(html).toContain(MENU);
    expect(html).toContain("PHASE Control");
    expect(html).not.toContain("room-chips");
  });
  it("outside Home Assistant, has only the rooms, or nothing with one room", () => {
    expect(render(2, null)).toContain('class="room-chips"');
    expect(render(2, null)).not.toContain("Home Assistant");
    expect(render(1, null)).toBe("");
  });
});
