import { describe, expect, it } from "vitest";
import { readWaiting, waitingText, type Waiting, type WaitingCondition } from "./waiting-for";
import type { EntityState } from "./types";

const AT = Date.UTC(2026, 8, 27, 7, 36);
const format = {
  number: (value: number) => String(value),
  clock: (time: number) => new Date(time).toISOString().slice(11, 16),
};
const waiting = (...conditions: Partial<WaitingCondition>[]): Waiting => ({
  at: AT,
  conditions: conditions.map((item) => ({ shot: false, to: null, rule: "", ...item })),
  ecSizing: null,
  peak: null,
});
const sensor = (
  at: string,
  conditions: unknown = [{ rule: "p2_topup" }],
  extra: Record<string, unknown> = {},
): EntityState => ({
  entity_id: "sensor.crop_steering_zone_1_waiting_for_app",
  state: "P2",
  attributes: { at, conditions, ...extra },
});

describe("reading what a zone waits for", () => {
  it("takes the controller's list while it is fresh, and nothing once it is stale or empty", () => {
    const at = new Date(AT).toISOString();
    expect(readWaiting(sensor(at), AT + 60_000)?.conditions).toHaveLength(1);
    expect(readWaiting(sensor(at), AT + 6 * 60_000)).toBeNull(); // the controller went quiet
    expect(readWaiting(sensor(at), AT - 5 * 60_000)).toBeNull(); // dated in the future
    expect(readWaiting(sensor(at, []), AT)).toBeNull(); // no probe, or the room is off
    expect(readWaiting(sensor("never"), AT)).toBeNull();
    expect(readWaiting(undefined, AT)).toBeNull();
  });
  it("takes how pore EC sizes the zone's shots, published beside it", () => {
    const at = new Date(AT).toISOString();
    const ec_sizing = { ec: 0.62, P1: { target: 5, scale: 0.5 }, P2: { target: 6, scale: 0.5 } };
    expect(readWaiting(sensor(at, undefined, { ec_sizing }), AT)?.ecSizing).toEqual(ec_sizing);
    // No EC reading, or a controller from before it said: no sizing, the list as before.
    expect(readWaiting(sensor(at, undefined, { ec_sizing: null }), AT)?.ecSizing).toBeNull();
    expect(readWaiting(sensor(at), AT)?.ecSizing).toBeNull();
    expect(readWaiting(sensor(at, undefined, { ec_sizing: { ec: 1 } }), AT)?.ecSizing).toBeNull();
  });
  it("takes the zone's own peak of the day beside them, from a controller that says it", () => {
    const at = new Date(AT).toISOString();
    expect(readWaiting(sensor(at, undefined, { peak: 99.4 }), AT)?.peak).toBe(99.4);
    expect(readWaiting(sensor(at, undefined, { peak: null }), AT)?.peak).toBeNull();
    expect(readWaiting(sensor(at), AT)?.peak).toBeNull(); // an older controller
    expect(readWaiting(sensor(at, undefined, { peak: 0 }), AT)?.peak).toBeNull(); // none yet
  });
  it("takes it only for the phase shown beside it", () => {
    const at = new Date(AT).toISOString();
    expect(readWaiting(sensor(at), AT, "P2")?.conditions).toHaveLength(1);
    expect(readWaiting(sensor(at), AT, "P3")).toBeNull(); // the zone moved on since
  });
});

describe("saying what a zone waits for", () => {
  it("P0: its latest time, or sooner at the level drying reaches first", () => {
    const p0 = waiting(
      { rule: "p0_timeout", to: "P1", in_min: 30 },
      { rule: "p0_bypass", to: "P1", metric: "vwc", op: "<=", value: 70, now: 84.1 },
      { rule: "p0_dryback", to: "P1", metric: "vwc", op: "<=", value: 42.9, now: 84.1 },
    );
    expect(waitingText(p0, format)).toBe("P1 by 08:06, or sooner at VWC ≤ 70% (now 84.1%)");
  });
  it("P0 in a room on one valve: the zone furthest into its own dryback, when it is nearer", () => {
    // Owner, 27 Nov 2026: each zone dries back from its own peak, the first to get there for them all.
    const p0 = waiting(
      { rule: "p0_timeout", to: "P1", in_min: 30 },
      { rule: "p0_bypass", to: "P1", metric: "vwc", op: "<=", value: 61, now: 66.4 },
      {
        rule: "p0_dryback",
        to: "P1",
        metric: "vwc",
        op: "<=",
        value: 69.84,
        now: 70.5,
        zone: 2,
        zone_name: "Bench 2",
      },
    );
    expect(waitingText(p0, format)).toBe(
      "P1 by 08:06, or sooner at Bench 2's VWC ≤ 69.84% (now 70.5%)",
    );
  });
  it("P1: the next ramp shot and what hands over to P2", () => {
    const p1 = waiting(
      { rule: "p1_ramp", shot: true, metric: "vwc", op: "<", value: 85, now: 84.2, in_min: 0 },
      {
        rule: "p1_done",
        to: "P2",
        metric: "vwc",
        op: ">=",
        value: 85,
        now: 84.2,
        shots_left: 2,
        ec_max: 3.45,
        ec_now: 0.5,
      },
      { rule: "p1_max_shots", to: "P2", shots_left: 5 },
    );
    expect(waitingText(p1, format)).toBe(
      "ramp shot due (VWC 84.2% under 85%) · P2 at VWC ≥ 85% after 2 more shots with pwEC ≤ 3.45 (now 0.5), or after 5 more ramp shots",
    );
    const full = waiting(
      { rule: "p1_ramp", shot: true, metric: "vwc", op: "<", value: 85, now: 86, in_min: 10 },
      { rule: "p1_done", to: "P2", metric: "vwc", op: ">=", value: 85, now: 86, shots_left: 1 },
      { rule: "p1_max_shots", to: "P2", shots_left: 4 },
    );
    expect(waitingText(full, format)).toMatch(
      /^ramp shot when VWC < 85% \(now 86%\) · P2 at VWC ≥ 85% after 1 more shot, /,
    );
  });
  it("P1 with additional runoff: still to come, past the peak, and through", () => {
    // The same conditions and words as the controller's next_text (test_additional_runoff.py).
    const before = waiting(
      { rule: "p1_ramp", shot: true, metric: "vwc", op: "<", value: 80, now: 72, in_min: 5 },
      {
        rule: "p1_done",
        to: "P2",
        metric: "vwc",
        op: ">=",
        value: 80,
        now: 72,
        shots_left: 0,
        ec_max: 3.45,
        ec_now: 2.8,
        runoff: 5,
        runoff_left: 5,
        peak_reached: false,
      },
      { rule: "p1_max_shots", to: "P2", shots_left: 6 },
    );
    expect(waitingText(before, format)).toBe(
      `ramp shot at ${format.clock(AT + 5 * 60_000)} (VWC 72% under 80%) · P2 once VWC ≥ 80% and then 5% has run off with pwEC ≤ 3.45 (now 2.8), or after 6 more P1 shots`,
    );
    const past = waiting(
      {
        rule: "p1_runoff",
        shot: true,
        in_min: 10,
        runoff: 5,
        runoff_done: 1,
        runoff_left: 4,
      },
      {
        rule: "p1_done",
        to: "P2",
        metric: "vwc",
        op: ">=",
        value: 80,
        now: 80.2,
        shots_left: 0,
        ec_max: 3.45,
        ec_now: 2.8,
        runoff: 5,
        runoff_left: 4,
        peak_reached: true,
      },
      { rule: "p1_max_shots", to: "P2", shots_left: 8 },
    );
    expect(waitingText(past, format)).toBe(
      `runoff shot at ${format.clock(AT + 10 * 60_000)} (1% of 5% through) · P2 after 4% more runoff with pwEC ≤ 3.45 (now 2.8), or after 8 more P1 shots`,
    );
    const through = waiting(
      { rule: "p1_ramp", shot: true, metric: "vwc", op: "<", value: 80, now: 79, in_min: 0 },
      {
        rule: "p1_done",
        to: "P2",
        metric: "vwc",
        op: ">=",
        value: 80,
        now: 79,
        shots_left: 2,
        runoff: 5,
        runoff_left: 0,
        peak_reached: true,
      },
    );
    expect(waitingText(through, format)).toBe(
      "ramp shot due (VWC 79% under 80%) · P2 after 2 more shots",
    );
  });
  it("P2: the maintenance trigger, the dilution limit, and lights-off", () => {
    const p2 = waiting(
      { rule: "p2_topup", shot: true, metric: "vwc", op: "<", value: 70, now: 84.1 },
      { rule: "p2_dilute", shot: true, metric: "ec", op: ">", value: 3.84, now: 0.5 },
      { rule: "lights_off", to: "P3", in_min: 600 },
    );
    expect(waitingText(p2, format)).toBe(
      "shot when VWC < 70% (now 84.1%) · dilution if pwEC > 3.84 (now 0.5) · P3 by 17:36",
    );
    expect(waitingText(p2, { ...format, shotEstimate: AT + 90 * 60_000 })).toMatch(
      /^shot when VWC < 70% \(now 84\.1%, ≈ 09:06 at this dry-down\)/,
    );
    expect(waitingText(p2, { ...format, shotEstimate: AT + 90 * 60_000, shotLevel: 70 })).toMatch(
      /^shot when VWC < 70% \(now 84\.1%, ≈ 09:06 at this dry-down\)/,
    );
    // EC stacking holds the controller's trigger a point off the setting, which the dashboard's
    // estimate is timed to. It says so, rather than give that time for the controller's level.
    expect(waitingText(p2, { ...format, shotEstimate: AT + 90 * 60_000, shotLevel: 71 })).toMatch(
      /^shot when VWC < 70% \(now 84\.1%, ≈ 09:06 at this dry-down to 71%, the trigger as set\)/,
    );
    // A held plan stops the routine shots: lights-off is all that is left.
    expect(waitingText(waiting({ rule: "lights_off", to: "P3", in_min: 600 }), format)).toBe(
      "P3 by 17:36",
    );
  });
  it("P2: under the trigger, the time the next maintenance shot may fire", () => {
    const p2 = waiting(
      { rule: "p2_topup", shot: true, metric: "vwc", op: "<", value: 70, now: 67, in_min: 4 },
      { rule: "lights_off", to: "P3", in_min: 600 },
    );
    expect(waitingText(p2, format)).toBe("shot at 07:40 (VWC 67% under 70%) · P3 by 17:36");
    // Its time between shots has passed, or it is above the trigger: as before.
    const due = waiting({
      rule: "p2_topup",
      metric: "vwc",
      op: "<",
      value: 70,
      now: 67,
      in_min: 0,
    });
    expect(waitingText(due, format)).toBe("shot when VWC < 70% (now 67%)");
    const above = waiting({
      rule: "p2_topup",
      metric: "vwc",
      op: "<",
      value: 70,
      now: 72,
      in_min: 4,
    });
    expect(waitingText(above, format)).toBe("shot when VWC < 70% (now 72%)");
  });
  it("P2 on one valve: the first zone's own dryback line beside the maintenance trigger", () => {
    // A grow, 9 Dec 2026: one zone dried past its own line in the afternoon, and the night watered
    // it back.
    const topup = { rule: "p2_topup", shot: true, metric: "vwc", op: "<", value: 55.2, now: 66 };
    const off = { rule: "lights_off", to: "P3", in_min: 300 };
    const line: Partial<WaitingCondition> = {
      rule: "p2_hold",
      shot: true,
      metric: "vwc",
      op: "<",
      value: 67.97,
      now: 70.2,
      dryback: 30,
      peak: 97.1,
      zone: 1,
      zone_name: "Bench 1",
    };
    const say = (item: Partial<WaitingCondition>) =>
      waitingText(waiting(topup as Partial<WaitingCondition>, item, off), format);
    expect(say(line)).toBe(
      "shot when VWC < 55.2% (now 66%) · dryback hold shot when Bench 1's VWC < 67.97% (now 70.2%), the 30% dryback from its own 97.1% peak · P3 by 12:36",
    );
    expect(say({ ...line, now: 67.5, in_min: 12 })).toBe(
      "shot when VWC < 55.2% (now 66%) · dryback hold shot at 07:48 (Bench 1's VWC 67.5% under 67.97%, the 30% dryback from its own 97.1% peak) · P3 by 12:36",
    );
    expect(
      say({ ...line, now: 66.1, unshown: true, unshown_at: "2026-09-27T07:00:00+00:00" }),
    ).toBe(
      "shot when VWC < 55.2% (now 66%) · dryback hold shot once Bench 1's probe shows the 07:00 one (Bench 1's VWC 66.1% under 67.97%, the 30% dryback from its own 97.1% peak) · P3 by 12:36",
    );
  });
  it("no moisture reading: the next timer shot, in any phase", () => {
    // The controller's next_text says the same (test_no_reading_line.py).
    const timer = { rule: "blind_timer", shot: true, every_min: 90 };
    expect(waitingText(waiting({ ...timer, in_min: 90 }), format)).toBe(
      "timer shot at 09:06, then one every 90 min",
    );
    expect(waitingText(waiting({ ...timer, in_min: 0 }), format)).toBe(
      "timer shot due, then one every 90 min",
    );
  });
  it("P3: the rescue level and lights-on", () => {
    const p3 = waiting(
      { rule: "p3_emergency", shot: true, metric: "vwc", op: "<", value: 60, now: 84.1 },
      { rule: "lights_on", to: "P0", in_min: 660 },
    );
    expect(waitingText(p3, format)).toBe("rescue shot if VWC < 60% (now 84.1%) · P0 at 18:36");
  });
  it("P3: the dryback it holds, then the rescue level beneath it", () => {
    const hold: Partial<WaitingCondition> = {
      rule: "p3_hold",
      shot: true,
      metric: "vwc",
      op: "<",
      value: 60.55,
      now: 74.2,
      dryback: 30,
      peak: 86.5,
    };
    const rescue = {
      rule: "p3_emergency",
      shot: true,
      metric: "vwc",
      op: "<",
      value: 50,
      now: 74.2,
    };
    const on = { rule: "lights_on", to: "P0", in_min: 600 };
    expect(waitingText(waiting(rescue as Partial<WaitingCondition>, hold, on), format)).toBe(
      "shot when VWC < 60.55% (now 74.2%), the 30% dryback from the 86.5% peak · rescue shot if VWC < 50% · P0 at 17:36",
    );
    // Under it, the next hold shot may still wait out the time between P3 shots.
    const under = { ...hold, now: 60.4, in_min: 3 };
    expect(waitingText(waiting(rescue as Partial<WaitingCondition>, under, on), format)).toBe(
      "shot at 07:39 (VWC 60.4% under 60.55%, the 30% dryback from the 86.5% peak) · rescue shot if VWC < 50% · P0 at 17:36",
    );
    // In a room on one valve: the zone furthest into its own dryback, from its own peak.
    const own = { ...hold, value: 69.58, now: 70.2, peak: 99.4, zone: 1, zone_name: "Bench 1" };
    expect(waitingText(waiting(rescue as Partial<WaitingCondition>, own, on), format)).toBe(
      "shot when Bench 1's VWC < 69.58% (now 70.2%), the 30% dryback from its own 99.4% peak · rescue shot if VWC < 50% · P0 at 17:36",
    );
    // A rescue level at or over the dryback's end fires first, so it is the only shot to say.
    const high = { ...rescue, value: 40 } as Partial<WaitingCondition>;
    expect(waitingText(waiting(high, { ...hold, value: 28.7 }, on), format)).toBe(
      "rescue shot if VWC < 40% (now 74.2%) · P0 at 17:36",
    );
  });
  it("P3: a hold shot its probe hasn't shown yet holds the next one back", () => {
    // A grow, 9 Dec 2026: one zone's probe showed none of the night's hold shots for over 4 hours.
    const rescue = {
      rule: "p3_emergency",
      shot: true,
      metric: "vwc",
      op: "<",
      value: 48,
      now: 52.9,
    };
    const on = { rule: "lights_on", to: "P0", in_min: 600 };
    const hold: Partial<WaitingCondition> = {
      rule: "p3_hold",
      shot: true,
      metric: "vwc",
      op: "<",
      value: 67.97,
      now: 52.9,
      in_min: 0,
      dryback: 30,
      peak: 97.1,
      zone: 1,
      zone_name: "Bench 1",
      unshown: true,
      unshown_at: "2026-09-27T05:00:00+00:00",
      unshown_from: 56.7,
    };
    const say = (item: Partial<WaitingCondition>) =>
      waitingText(waiting(rescue as Partial<WaitingCondition>, item, on), format);
    expect(say(hold)).toBe(
      "shot once Bench 1's probe shows the 05:00 one (Bench 1's VWC 52.9% under 67.97%, the 30% dryback from its own 97.1% peak) · rescue shot if VWC < 48% · P0 at 17:36",
    );
    // Back over its line before it shows: both, in the order the hold needs them.
    expect(say({ ...hold, now: 70.2 })).toBe(
      "shot when Bench 1's VWC < 67.97% (now 70.2%), once Bench 1's probe shows the 05:00 one, the 30% dryback from its own 97.1% peak · rescue shot if VWC < 48% · P0 at 17:36",
    );
    // A controller that ends the wait 2 hours on says when.
    expect(say({ ...hold, unshown_until: "2026-09-27T07:00:00+00:00" })).toBe(
      "shot once Bench 1's probe shows the 05:00 one or at 07:00 (Bench 1's VWC 52.9% under 67.97%, the 30% dryback from its own 97.1% peak) · rescue shot if VWC < 48% · P0 at 17:36",
    );
    // On a zone's own valve, its own probe; and without the time, the last one.
    const { zone: _zone, zone_name: _name, unshown_at: _at, ...own } = hold;
    expect(say({ ...own, peak: 86.5 })).toBe(
      "shot once its probe shows the last one (VWC 52.9% under 67.97%, the 30% dryback from the 86.5% peak) · rescue shot if VWC < 48% · P0 at 17:36",
    );
  });
  it("P3: under the rescue level, when the next rescue may fire", () => {
    const rescue: Partial<WaitingCondition> = {
      rule: "p3_emergency",
      shot: true,
      metric: "vwc",
      op: "<",
      value: 45,
      now: 44.2,
      in_min: 6,
    };
    const on = { rule: "lights_on", to: "P0", in_min: 600 };
    expect(waitingText(waiting(rescue, on), format)).toBe(
      "rescue shot at 07:42 (VWC 44.2% under 45%) · P0 at 17:36",
    );
    // Its time between P3 shots has passed, or it reads above the level: as before.
    expect(waitingText(waiting({ ...rescue, in_min: 0 }, on), format)).toBe(
      "rescue shot if VWC < 45% (now 44.2%) · P0 at 17:36",
    );
    expect(waitingText(waiting({ ...rescue, now: 61 }, on), format)).toBe(
      "rescue shot if VWC < 45% (now 61%) · P0 at 17:36",
    );
  });
});
