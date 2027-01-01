import { describe, expect, it } from "vitest";
import { dashboardAddress } from "./ha-shell";

const openAt = (pathname: string) =>
  dashboardAddress({ parent: { location: { pathname } } } as unknown as Window);

describe("where a card's link opens the dashboard", () => {
  it("is its own address, from there, the controller app's page or on its own", () => {
    expect(openAt("/phase-control")).toBe("/phase-control");
    expect(openAt("/app/4cddaccb_f2_control")).toBe("/phase-control");
    expect(openAt("/dashboard.html")).toBe("/phase-control");
  });

  it("is the old address where somebody else's dashboard has its own", () => {
    expect(openAt("/crop-steering")).toBe("/crop-steering");
    expect(openAt("/crop-steering/")).toBe("/crop-steering");
  });

  it("is its own address inside another origin's page, which doesn't say", () => {
    const win = {
      get parent(): Window {
        throw new DOMException("Blocked a frame", "SecurityError");
      },
    } as unknown as Window;
    expect(dashboardAddress(win)).toBe("/phase-control");
  });
});
