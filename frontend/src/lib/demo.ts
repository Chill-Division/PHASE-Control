import {
  growDay,
  setpointChanges,
  type LogbookEntry,
  type LogbookRequest,
  type TimelineRequest,
  type TimelineRow,
  type TimelineRows,
} from "./day-timeline";
import type { EntityState, LogEvent, Series, States } from "./types";
import type { CounterSample, WaterRecordRequest } from "./water-use";
import { addDays, daysBetween } from "./comparison";
import { dateForDay, localDate } from "./grow-plan";
import { HEARTBEAT, isHeartbeat } from "./controller-health";
import { numeric } from "./model";
import { feedEntities, sampleFeed, shotOver } from "./feed-demo";
import { levelPct, mappedNumbers, planOf } from "./feed";
import { oneValve } from "./plumbing";

/** The demo workspace, which the browser checks and the screenshots use: opened with `?demo`. */
export function isDemoLocation(location: Pick<Location, "search">): boolean {
  return new URLSearchParams(location.search).has("demo");
}
const DOSER_SWITCHES: Record<string, string> = {
  "1": "switch.demo_doser_1",
  "2": "switch.demo_doser_2",
  "3": "switch.demo_doser_3",
  "4": "switch.demo_doser_4",
};
const DEMO_RESERVOIR = {
  reservoir_distance_sensor: "sensor.demo_reservoir_distance",
  fresh_water_switch: "switch.demo_fresh_water",
  recirc_switch: "switch.demo_recirc",
  ...Object.fromEntries(Object.entries(DOSER_SWITCHES).map(([n, e]) => [`doser_${n}_switch`, e])),
};
/** Settings → Phone notifications as the integration publishes it. Two phones have the Home
 * Assistant app, and none is chosen yet, so notifications go to the one in the controller app's
 * options. */
export function demoPhoneNotifications() {
  return {
    level: "everything",
    phones: [] as string[],
    critical: false,
    vitals: true,
    vitals_sticky: false,
    app_phone: "notify.mobile_app_pixel_8",
    choices: [
      { service: "notify.mobile_app_pixel_8", name: "Pixel 8", os: "Android" },
      { service: "notify.mobile_app_iphone_15", name: "iPhone 15", os: "iOS" },
    ],
  };
}
/** The demo's zones: 36 plants, each in 6 L of coco on one 4 L/h dripper, lit for 12 hours. */
const PLANTS = 36,
  POT_L = 6,
  DRIPPER_LPH = 4,
  PHOTOPERIOD = 12;
/** Their shots, % of the pots: six ramp-up shots, each a little bigger, then maintenance shots. */
const P1_FIRST = 1.5,
  P1_ADDS = 0.25,
  P1_SHOTS = 6,
  P2_SHOT = 2.5;
/** A day's moisture, trough to peak, and how much EC falls for each point of it. */
const SWING = 9,
  EC_PER_POINT = 0.075;
/** How much later than the first zone's each zone's top-ups run, hours: they don't all dry alike. */
const lagOf = (zone: number) => ((zone - 1) % 3) * 0.4;
/** What a shot of so many seconds gives a zone, and how long one of so much of the pots runs. */
const litresIn = (seconds: number) => (seconds * PLANTS * DRIPPER_LPH) / 3600;
const secondsFor = (percent: number) => (percent / 100) * ((POT_L * 3600) / DRIPPER_LPH);

interface DemoShot {
  start: number;
  end: number;
  seconds: number;
  /** As the controller's decision names it, and in the activity log. */
  text: string;
  words: string;
}
interface ZoneDay {
  /** A time, by hours after the zone's own lights-on. */
  at: (hour: number) => number;
  phases: (readonly [hour: number, phase: string])[];
  shots: DemoShot[];
  /** When a ramp shot waits out a high EC, and from when the zone is disabled. */
  hold: readonly [number, number] | null;
  disabled: number;
}
/** One zone's grow-day, from the lights-on at `start`: a P0 dryback, a six-shot P1 ramp, P2 top-ups
 * every 75 minutes and P3 from two hours before lights-off, each zone shifted like its probe so its
 * shots land where its readings jump. One valve for every zone: one day for all of them, the first
 * zone's, as the controller runs it. */
function zoneDay(
  prefix: string,
  zone: number,
  start: number,
  photoperiod = PHOTOPERIOD,
  shared = false,
): ZoneDay {
  const p3 = Math.max(4, photoperiod - 2);
  const shift = seedOf(`sensor.crop_steering_${prefix}vwc_zone_${shared ? 1 : zone}`) * 180_000;
  const at = (hour: number) => start + shift + hour * 3_600_000;
  const hold = !shared && !prefix && zone === 2 ? ([2.5, 2.7] as const) : null;
  const disabled = !shared && prefix && zone === 3 ? 6 : Infinity;
  // Each grow-day's shots run a little longer or shorter than the day before's.
  const drift = 1 + 0.12 * Math.sin(new Date(start).getDate() * 1.9 + (shared ? 1 : zone));
  const shots: DemoShot[] = [];
  const add = (hour: number, percent: number, text: string, words: string) => {
    const seconds = Math.round(secondsFor(percent) * drift);
    shots.push({ start: at(hour), end: at(hour) + seconds * 1000, seconds, text, words });
  };
  for (let shot = 0, hour = 1.5; shot < P1_SHOTS; shot++, hour += 1 / 3) {
    if (hold && hour >= hold[0] && hour < hold[1]) hour = hold[1];
    add(
      hour,
      P1_FIRST + shot * P1_ADDS,
      `P1 P1 ramp shot ${shot + 1}/${P1_SHOTS} (demo)`,
      "P1 ramp-up shot",
    );
  }
  for (let hour = 4.75 + lagOf(shared ? 1 : zone); hour < Math.min(p3, disabled); hour += 1.25)
    add(hour, P2_SHOT, "P2 P2 top-up (demo)", "P2 maintenance shot");
  return {
    at,
    phases: [
      [0.02, "P0"],
      [1.5, "P1"],
      [3.5, "P2"],
      [p3, "P3"],
    ],
    shots,
    hold,
    disabled,
  };
}
/** How long the shot of a valve that is on now has been running. */
const RUNNING_MS = 65_000;
/** The shots that have finished by `now`. With one running (`open`), none in the minute before it. */
const finished = (shots: DemoShot[], now: number, open: boolean) =>
  shots.filter((shot) => shot.end <= now - (open ? RUNNING_MS + 60_000 : 0));
/** The phase a zone's day has reached. */
const phaseOf = (day: ZoneDay, now: number) =>
  [...day.phases].reverse().find(([hour]) => day.at(hour) <= now)?.[1] ?? "P3";
/** What the controller says it fired, and what the activity log says of each phase as it begins. */
const FIRED: Record<string, string> = {
  P0: "P0 watchdog shot",
  P1: "P1 ramp shot",
  P2: "P2 top-up",
  P3: "P3 hold shot",
};
const PHASE_MOVES: Record<string, string> = {
  P0: "P3 → P0: lights on (demo).",
  P1: "P0 → P1: morning dryback done (demo).",
  P2: "P1 → P2: target VWC reached (demo).",
  P3: "P2 → P3: drying back for the night (demo).",
};
export function createDemo(now = Date.now()): States {
  const states: States = {};
  const stamp = new Date(now - 18_000).toISOString();
  function put(
    entity_id: string,
    state: string | number,
    attributes: Record<string, unknown> = {},
  ) {
    states[entity_id] = {
      entity_id,
      state: String(state),
      attributes: { ...attributes, synthetic: true },
      last_updated: new Date(now - 18_000).toISOString(),
      last_changed: new Date(now - 180_000).toISOString(),
    };
  }
  function number(
    prefix: string,
    key: string,
    value: number,
    min: number,
    max: number,
    step: number,
    unit = "",
  ) {
    put(`number.crop_steering_${prefix}${key}`, value, {
      min,
      max,
      step,
      unit_of_measurement: unit,
    });
  }
  for (const [index, prefix] of ["", "f1_"].entries()) {
    const name = index === 0 ? "Flower 2" : "Flower 1";
    const enable =
      index === 0 ? "input_boolean.f2_control_enabled" : "switch.crop_steering_f1_engine_enabled";
    put(`sensor.crop_steering_${prefix}engine_config`, "ready", {
      prefix,
      slug: index === 0 ? "" : "f1",
      num_zones: 3,
      friendly_name: `${name} engine config`,
      enable_flag: enable,
      pump: `switch.demo_${prefix}pump`,
      valves: {
        1: `switch.demo_${prefix}valve_1`,
        2: `switch.demo_${prefix}valve_2`,
        3: `switch.demo_${prefix}valve_3`,
      },
      // Flower 2 mixes its own nutrient batches; Flower 1 has no reservoir mapped.
      ...(index ? {} : DEMO_RESERVOIR),
      // Both rooms have been saved in Rooms & hardware.
      setup_revision: 1,
      // No room order has been chosen in Settings yet.
      room_position: null,
      // The installation's phone notifications, the same on every room's descriptor.
      phone_notifications: demoPhoneNotifications(),
    });
    put(`switch.demo_${prefix}pump`, index ? "off" : "on");
    // A probe's three EC readings as some probe firmware publishes them, its estimated pore EC
    // unrounded: its bulk EC is that EC times the moisture, and its raw conductivity the same in
    // µS/cm. Nothing maps them, so they are only among the entities Rooms & hardware offers.
    if (!index) {
      put("sensor.demo_substrate_estimated_pwec", 0.639473676681519, {
        friendly_name: "Demo Substrate Estimated pwEC",
        unit_of_measurement: "mS/cm",
      });
      put("sensor.demo_substrate_bulk_ec", 0.38, {
        friendly_name: "Demo Substrate Bulk EC",
        unit_of_measurement: "mS/cm",
      });
      put("sensor.demo_substrate_conductivity", 384, {
        friendly_name: "Demo Substrate Conductivity",
        unit_of_measurement: "µS/cm",
      });
    }
    // What the integration publishes for every room's nutrient batches, and, for Flower 2, what the
    // controller reports: its reservoir reads 640 mm to the water, 29% full, plenty above its 5%.
    const feed = index ? null : sampleFeed();
    const plan = feed
      ? planOf(feed, mappedNumbers(DOSER_SWITCHES))
      : {
          stage: null,
          stage_id: null,
          fill_s: 600,
          batch_l: 100,
          full_mm: 0,
          empty_mm: 0,
          min_pct: 5,
          remind_pct: 20,
          pause_s: 10,
          mix_s: 10,
          leak_factor: 3,
          leak_min_l: 10,
          leak_hold: true,
          doses: [],
          problem: "No doser is mapped in Settings → Rooms & hardware.",
        };
    for (const entity of Object.values(
      feedEntities(prefix, plan, feed ? feed.recipes.map((r) => r.name) : [], stamp),
    ))
      put(entity.entity_id, entity.state, entity.attributes);
    put(`switch.crop_steering_${prefix}auto_batches`, index ? "off" : "on");
    put(`switch.crop_steering_${prefix}notify_vitals`, "on");
    put(`switch.crop_steering_${prefix}notify_predictions`, "on");
    put(`button.crop_steering_${prefix}mix_batch`, new Date(now - 20 * 3600_000).toISOString());
    put(`button.crop_steering_${prefix}relearn_leak_check`, "unknown");
    put(`button.crop_steering_${prefix}clear_leak_warning`, "unknown");
    if (!index) {
      put(DEMO_RESERVOIR.reservoir_distance_sensor, 640, { unit_of_measurement: "mm" });
      for (const entity of [
        DEMO_RESERVOIR.fresh_water_switch,
        DEMO_RESERVOIR.recirc_switch,
        ...Object.values(DOSER_SWITCHES),
      ])
        put(entity, "off");
      put(`sensor.crop_steering_${prefix}batch_status`, "idle", {
        friendly_name: "Nutrient batch",
        stage: plan.stage,
        until: null,
        doser: null,
        nutrient: null,
        doses: plan.doses.map((d) => ({ ...d, dosed: null })),
        level_mm: 640,
        level_pct: 29,
        full_mm: plan.full_mm,
        empty_mm: plan.empty_mm,
        min_pct: plan.min_pct,
        litres_per_pct: 2.07,
        usual_draw: 0.7,
        leak_hold: null,
        leak_warning: null,
        due: false,
        next_round_l: 16.2,
        auto: true,
        armed: true,
        last: {
          at: new Date(now - 20 * 3600_000 + 1_450_000).toISOString(),
          result: "done",
          stage: plan.stage,
          dosed: Object.fromEntries(plan.doses.map((d) => [String(d.doser), d.ml])),
          doses: plan.doses.map((d) => ({ doser: d.doser, label: d.label, ml: d.ml, given: d.ml })),
        },
        blocked: null,
        updated: stamp,
      });
    }
    put(enable, "on");
    put(`switch.crop_steering_${prefix}room_active`, "on");
    // Flower 2 demonstrates a running setpoint supervisor; Flower 1 keeps the default (off).
    put(`switch.crop_steering_${prefix}auto_setpoints`, index ? "off" : "on");
    put(`switch.crop_steering_${prefix}ec_stacking_enabled`, "off");
    put(`switch.crop_steering_${prefix}ec_shot_sizing`, "on");
    put(`switch.crop_steering_${prefix}refill_one_at_a_time`, "on");
    // How Water today reads in the room (Settings → Appearance): each zone's total until chosen.
    put(`select.crop_steering_${prefix}water_today_view`, "Zone total", {
      options: ["Zone total", "Per plant"],
    });
    put(`sensor.crop_steering_${prefix}${HEARTBEAT}`, "online", {
      enable_flag: enable,
      last_beat: new Date(now - 18_000).toISOString(),
      // The setup it has taken on (the descriptor's setup_revision).
      setup_revision: 1,
      // How long a zone's EC may stay the same and still count (the controller's EC_STILL_KEEP_MIN).
      max_ec_age_s: 6 * 3600,
    });
    put(`sensor.crop_steering_${prefix}app_status`, "safe_idle");
    put(`select.crop_steering_${prefix}steering_mode`, index ? "Generative" : "Vegetative", {
      options: ["Vegetative", "Generative"],
    });
    const events: LogEvent[] = [];
    const day = growDay(index ? 8 : 10, index ? 20 : 22, now)!;
    const fired: string[] = [];
    number(prefix, "dripper_flow_rate", DRIPPER_LPH, 0.5, 12, 0.5, "L/h");
    number(prefix, "max_shot_duration", 240, 5, 3600, 1, "s");
    number(prefix, "pump_prime_time", 2, 0, 20, 0.5, "s");
    number(prefix, "main_line_lead_time", 1, 0, 10, 0.5, "s");
    number(prefix, "lights_on_hour", index ? 8 : 10, 0, 23, 1, "h");
    number(prefix, "lights_off_hour", index ? 20 : 22, 0, 23, 1, "h");
    for (let id = 1; id <= 3; id++) {
      // What it reads, the phase it's in and what it's been given are its own day's, so far.
      const peak = 56 + id * 2 + index * 3,
        trigger = peak - 2.5;
      const open = !index && id === 1; // its valve is on, part-way through a shot
      const today = zoneDay(prefix, id, day.start),
        yesterday = zoneDay(
          prefix,
          id,
          growDay(index ? 8 : 10, index ? 20 : 22, day.start - 1)!.start,
        );
      const given = finished(today.shots, now, open);
      const phase = phaseOf(today, now);
      const swing = (shots: boolean) =>
        SWING * (1 - dayShape((now - today.at(0)) / 3_600_000, PHOTOPERIOD, shots, lagOf(id)));
      const reads = Math.round((peak - swing(true)) * 10) / 10,
        ec = Math.round((2.5 + id * 0.2 + index * 0.3 + EC_PER_POINT * swing(false)) * 10) / 10;
      put(`switch.demo_${prefix}valve_${id}`, open ? "on" : "off");
      put(
        `sensor.crop_steering_${prefix}zone_${id}_last_irrigation_app`,
        new Date((given.at(-1) ?? yesterday.shots.at(-1)!).end).toISOString(),
        { device_class: "timestamp" },
      );
      const key = `zone_${id}_`;
      const base = `sensor.crop_steering_${prefix}`;
      put(`${base}vwc_zone_${id}`, reads, {
        friendly_name: `${name} Zone ${id} VWC`,
        unit_of_measurement: "%",
      });
      put(`${base}ec_zone_${id}`, ec.toFixed(1), {
        friendly_name: `${name} Zone ${id} EC`,
        unit_of_measurement: "mS/cm",
      });
      if (!index && id === 1) demoProbes(put, base, key, reads, ec);
      put(`${base}${key}phase`, phase);
      put(
        `${base}${key}status`,
        index && id === 3
          ? "Paused, zone disabled for inspection"
          : open
            ? "Demo irrigation pulse, valve on"
            : "Holding, within target band",
        // The controller always posts its zone status with a reason.
        { reason: "demo" },
      );
      // What the controller publishes from crop_steering_engine.waiting_for, for the zone's phase,
      // and how pore EC sizes its shots (ec_sizing): the zone's steering mode's EC targets, below.
      const ecTarget = index ? 3.5 : 3;
      put(`${base}${key}waiting_for_app`, phase, {
        // Said at the controller's last pass, which for a zone being watered was before its shot.
        at: new Date(open ? now - RUNNING_MS - 2_000 : now).toISOString(),
        conditions: demoWaiting(phase, {
          vwc: reads,
          ec,
          peak,
          trigger,
          ecTarget,
          dryback: index ? 20 : 14,
          shots: given.length,
          sinceP0: (now - today.at(0)) / 60_000,
          toLightsOff: minutesUntil(now, index ? 20 : 22),
          toLightsOn: minutesUntil(now, index ? 8 : 10),
        }),
        ec_sizing: {
          ec,
          P1: { target: ecTarget, scale: demoEcScale(ec, ecTarget) },
          P2: { target: ecTarget, scale: demoEcScale(ec, ecTarget) },
        },
      });
      put(
        `${base}${key}daily_water_app`,
        given.reduce((total, shot) => total + litresIn(shot.seconds), 0).toFixed(1),
        { unit_of_measurement: "L" },
      );
      put(`${base}${key}irrigation_count_app`, given.length);
      put(`switch.crop_steering_${prefix}${key}enabled`, index && id === 3 ? "off" : "on");
      put(`switch.crop_steering_${prefix}${key}manual_override`, "off");
      put(
        `select.crop_steering_${prefix}${key}steering_mode`,
        index ? "Generative" : "Vegetative",
        { options: ["Vegetative", "Generative"] },
      );
      put(`select.crop_steering_${prefix}${key}set_phase`, "Keep", {
        options: ["Keep", "P0", "P1", "P2", "P3"],
      });
      number(prefix, `${key}p0_maximum_wait_time`, 90, 5, 240, 1, "min");
      number(prefix, `${key}p0_dryback_drop_percent`, 3, 1, 40, 0.5, "%");
      number(prefix, `${key}generative_dryback_target`, 20, 2, 60, 0.5, "% below peak");
      number(prefix, `${key}p1_target_vwc`, peak, 20, 100, 0.5, "%");
      number(prefix, `${key}p2_vwc_threshold`, trigger, 10, 100, 0.5, "%");
      number(prefix, `${key}p1_initial_shot_size`, P1_FIRST, 0.5, 20, 0.5, "%");
      number(prefix, `${key}p1_shot_size_increment`, P1_ADDS, 0.05, 10, 0.05, "%");
      number(prefix, `${key}p1_maximum_shots`, P1_SHOTS, 1, 30, 1);
      number(prefix, `${key}p1_minimum_shots`, 3, 1, 20, 1);
      number(prefix, `${key}p1_additional_runoff`, 0, 0, 25, 0.5, "%");
      number(prefix, `${key}p1_time_between_shots`, 20, 5, 120, 1, "min");
      number(prefix, `${key}p2_shot_size`, P2_SHOT, 0.5, 20, 0.5, "%");
      number(prefix, `${key}p2_time_between_shots`, 5, 0, 60, 1, "min");
      number(prefix, `${key}vegetative_dryback_target`, 14, 1, 30, 0.5, "% below peak");
      number(prefix, `${key}p3_emergency_vwc_threshold`, 35, 10, 65, 0.5, "%");
      number(prefix, `${key}max_daily_volume`, 80, 1, 200, 1, "L");
      number(prefix, `${key}substrate_volume`, POT_L, 0.5, 50, 0.5, "L/plant");
      number(prefix, `${key}plant_count`, PLANTS, 1, 200, 1);
      number(prefix, key + "drippers_per_plant", 1, 1, 20, 1);
      number(prefix, key + "p3_emergency_shot_size", 1.5, 0.5, 15, 0.5, "%");
      number(prefix, key + "p3_time_between_shots", 10, 0, 60, 1, "min");
      number(prefix, key + "field_capacity", peak + 4, 40, 100, 1, "%");
      number(prefix, key + "maximum_ec", 9, 3, 20, 0.1, "mS/cm");
      number(prefix, key + "watchdog_hours", 3, 0, 12, 0.5, "h");
      const supervisor = index ? "off" : (["tracking", "learning", "frozen"][id - 1] ?? "off");
      // Home Assistant keeps a button's last press as its state. Flower 2's zone 1 had its peak
      // relearned four days ago and has held the one it found since. No other zone has been.
      put(
        `button.crop_steering_${prefix}${key}relearn_peak`,
        !index && id === 1 ? new Date(now - 98 * 3_600_000).toISOString() : "unknown",
        { friendly_name: `${name} Zone ${id} Relearn Peak` },
      );
      put(`${base}${key}auto_setpoints`, supervisor, {
        friendly_name: `${name} Zone ${id} auto setpoints`,
        learned_peak: supervisor === "off" || supervisor === "learning" ? null : peak + 1,
        gain: supervisor === "off" ? null : 0.62,
        day_rate: supervisor === "off" ? null : 0.7,
        night_rate: supervisor === "off" ? null : 0.37,
        p1_outcome:
          supervisor === "tracking" ? "plateau" : supervisor === "frozen" ? "suspect" : "pending",
        last_change:
          supervisor === "tracking"
            ? `P1 target ${(peak + 2).toFixed(1)} → ${peak.toFixed(1)} % (demo)`
            : supervisor === "frozen"
              ? `P2 threshold ${(trigger + 2).toFixed(1)} → ${trigger.toFixed(1)} % (demo)`
              : "",
        hold_days: supervisor === "tracking" ? 3 : 0,
        frozen_reason:
          supervisor === "frozen" ? "probe response looks suspect after a sensor dropout" : null,
        dryback_note:
          supervisor === "tracking"
            ? "14% dryback unreachable at this zone's uptake: about 12% tonight, with maintenance shots until 19:00"
            : null,
        p2_stop: supervisor === "tracking" ? "19:00" : null,
        managed: index
          ? []
          : ["p1_target_vwc", "field_capacity", "p2_vwc_threshold"].map(
              (suffix) => `number.crop_steering_${prefix}${key}${suffix}`,
            ),
        updated: new Date(now - 120_000).toISOString(),
      });
      for (const family of ["veg", "gen"])
        for (const phase of ["p0", "p1", "p2"])
          number(
            prefix,
            `${key}ec_target_${family}_${phase}`,
            3 + (family === "gen" ? 0.5 : 0),
            0.5,
            8,
            0.1,
            "mS/cm",
          );
      // Its latest records: each shot when it finished and each phase as it began, back into
      // yesterday, and the note that paused Flower 1's zone 3.
      const log: { time: number; type: LogEvent["type"]; message: string }[] = [];
      const record = (time: number, type: LogEvent["type"], message: string) => {
        if (time <= now) log.push({ time, type, message });
      };
      for (const [zone, shots] of [
        [yesterday, yesterday.shots],
        [today, given],
      ] as const) {
        for (const shot of shots)
          record(
            shot.end,
            "water",
            `${shot.words}: ${litresIn(shot.seconds).toFixed(1)} L (demo).`,
          );
        for (const [hour, to] of zone.phases) record(zone.at(hour), "phase", PHASE_MOVES[to]);
      }
      if (index && id === 3) {
        const at = today.at(today.disabled);
        record(
          at <= now ? at : yesterday.at(yesterday.disabled),
          "warning",
          "Zone paused for routine probe inspection (demo).",
        );
      }
      events.push(
        ...log
          .sort((x, y) => y.time - x.time)
          .slice(0, 8)
          .map(({ time, type, message }, place) => ({
            id: `${prefix}${id}-${place}`,
            timestamp: new Date(time).toISOString(),
            message,
            type,
            zoneId: id,
          })),
      );
      if (open) fired.push(`Z${id} ${FIRED[phase]} (demo)`);
    }
    put(
      `sensor.crop_steering_${prefix}current_decision`,
      fired[0] ?? "Holding, all zones in band",
      { fired, blocked: [] },
    );
    put(`sensor.crop_steering_${prefix}activity_log`, "Demo activity", {
      events: events.sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    });
  }
  // The person behind the demo day's own setting changes (demoLogbook).
  put("person.alex", "home", { friendly_name: "Alex", user_id: DEMO_GROWER });
  return states;
}

/** The demo grower's Home Assistant user, and the one Auto setpoints writes as: Home Assistant's
 * Supervisor, which is nobody's person. */
const DEMO_GROWER = "demo-grower",
  DEMO_SUPERVISOR = "demo-supervisor";

/** The logbook of the demo day's setting changes: the peak target Auto setpoints moved (its
 * sensor's last change), everything else the demo grower. */
export function demoLogbook(
  states: States,
  request: LogbookRequest,
  now = Date.now(),
): LogbookEntry[] {
  const rows = demoDay(states, { ...request, attributeIds: [] }, now);
  return setpointChanges(rows, request.entityIds, request.start, request.end).map((change) => ({
    entityId: change.entityId,
    time: change.time,
    state: String(change.to),
    userId: change.entityId.endsWith("_p1_target_vwc") ? DEMO_SUPERVISOR : DEMO_GROWER,
    eventType: null,
    source: null,
  }));
}
/** A demo zone with two probes of each kind, one each end, their average its reading, and the
 * zone's choice of how to read them, as the integration publishes them (sensor.py, select.py). */
function demoProbes(
  put: (id: string, state: string | number, attributes?: Record<string, unknown>) => void,
  base: string,
  key: string,
  vwc: number,
  ec: number,
) {
  const round = (value: number) => Math.round(value * 100) / 100;
  for (const [metric, value, spread, unit, label] of [
    ["vwc", vwc, 2, "%", "moisture"],
    ["ec", ec, 0.15, "mS/cm", "EC"],
  ] as const) {
    const door = `sensor.demo_door_end_${metric}`,
      ac = `sensor.demo_ac_end_${metric}`;
    const low = round(value - spread),
      high = round(value + spread);
    put(door, low, { friendly_name: `Door End ${label}`, unit_of_measurement: unit });
    put(ac, high, { friendly_name: `AC End ${label}`, unit_of_measurement: unit });
    const sensor = `${base}${metric}_zone_${key.match(/\d+/)![0]}`;
    put(sensor, round(value), {
      friendly_name: `Flower 2 Zone 1 ${metric === "vwc" ? "VWC" : "EC"}`,
      unit_of_measurement: unit,
      method: "Average",
      probes: { [door]: low, [ac]: high },
      combined: { Average: round(value), Median: round(value), Lowest: low, Highest: high },
    });
    put(`select.crop_steering_${key}${metric}_method`, "Average", {
      options: ["Average", "Median", "Lowest", "Highest"],
    });
  }
}
/** How long after a save the demo's controller looks at it: its next pass, which the real one makes
 * within a minute. Until then Rooms & hardware says the change is waiting for it. */
export const DEMO_PASS_MS = 5_000;
/** The demo controller reports in like a running one, so it never reads as stopped. */
export function demoBeat(states: States, now = Date.now()): States {
  const stamp = new Date(now).toISOString();
  return Object.fromEntries(
    Object.entries(states).map(([id, entity]) => [
      id,
      isHeartbeat(id)
        ? {
            ...entity,
            last_updated: stamp,
            attributes: { ...takeOnSetup(states, id, entity.attributes, now), last_beat: stamp },
          }
        : /^sensor\.crop_steering_.*waiting_for_app$/.test(id)
          ? { ...entity, last_updated: stamp, attributes: rebased(entity.attributes, now) }
          : entity,
    ]),
  );
}
/** What the controller's pass does with a saved setup change it has not taken on: at once when it
 * switches nothing differently, else only with the room's watering off; until then it holds the
 * room and says why (the controller's _apply_setup_descriptors, SETUP_WAITING). */
function takeOnSetup(states: States, beatId: string, beat: Record<string, unknown>, now: number) {
  const prefix = beatId.slice("sensor.crop_steering_".length, -HEARTBEAT.length);
  const config = states[`sensor.crop_steering_${prefix}engine_config`]?.attributes ?? {};
  const want = config.setup_revision,
    have = beat.setup_revision;
  if (typeof want !== "number" || typeof have !== "number" || want <= have) return beat;
  // Saved since its last pass: it has not looked yet. Its passes keep their own time, not the
  // dashboard's refreshes (a save refreshes twice).
  if (Number(config.demo_looks_at) > now) return beat;
  const off = states[String(config.enable_flag)]?.state === "off";
  if (config.demo_switches !== true || off) {
    const { setup_pending: _waiting, ...rest } = beat;
    return { ...rest, setup_revision: want };
  }
  return { ...beat, setup_pending: "Setup change waiting (taken on while watering is off)" };
}
/** The factor pore EC sizes a demo zone's shots by, as the engine's ec_scale gives it. */
function demoEcScale(ec: number, target: number) {
  const ratio = ec / target;
  return ratio > 1.5
    ? 2
    : ratio > 1.2
      ? 1.5
      : ratio > 1
        ? 1.2
        : ratio < 0.5
          ? 0.5
          : ratio < 0.8
            ? 0.7
            : 1;
}
/** A demo zone's waiting_for conditions, from its own numbers, as the engine would give them. */
function demoWaiting(
  phase: string,
  zone: {
    vwc: number;
    ec: number;
    peak: number;
    trigger: number;
    ecTarget: number;
    /** P3's dryback target, % of the peak. */
    dryback: number;
    /** Shots given today, and minutes since its P0 began. */
    shots: number;
    sinceP0: number;
    toLightsOff: number;
    toLightsOn: number;
  },
) {
  const round = (value: number) => Math.round(value * 100) / 100;
  if (phase === "P0")
    return [
      { rule: "p0_timeout", shot: false, to: "P1", in_min: Math.max(0, round(90 - zone.sinceP0)) },
      {
        rule: "p0_bypass",
        shot: false,
        to: "P1",
        metric: "vwc",
        op: "<",
        value: 35,
        now: zone.vwc,
      },
      {
        rule: "p0_dryback",
        shot: false,
        to: "P1",
        metric: "vwc",
        op: "<=",
        value: round((zone.peak - SWING) * 0.97),
        now: zone.vwc,
      },
    ];
  if (phase === "P3")
    return [
      {
        rule: "p3_emergency",
        shot: true,
        to: null,
        metric: "vwc",
        op: "<",
        value: 35,
        now: zone.vwc,
      },
      {
        rule: "p3_hold",
        shot: true,
        to: null,
        metric: "vwc",
        op: "<",
        value: round(zone.peak * (1 - zone.dryback / 100)),
        now: zone.vwc,
        dryback: zone.dryback,
        peak: zone.peak,
      },
      { rule: "lights_on", shot: false, to: "P0", in_min: zone.toLightsOn },
    ];
  if (phase === "P1")
    return [
      {
        rule: "p1_ramp",
        shot: true,
        to: null,
        metric: "vwc",
        op: "<",
        value: zone.peak,
        now: zone.vwc,
        in_min: 4,
      },
      {
        rule: "p1_done",
        shot: false,
        to: "P2",
        metric: "vwc",
        op: ">=",
        value: zone.peak,
        now: zone.vwc,
        shots_left: Math.max(0, 3 - zone.shots),
        ec_max: round(zone.ecTarget * 1.15),
        ec_now: zone.ec,
      },
      {
        rule: "p1_max_shots",
        shot: false,
        to: "P2",
        shots_left: Math.max(0, P1_SHOTS - zone.shots),
      },
    ];
  return [
    {
      rule: "p2_topup",
      shot: true,
      to: null,
      metric: "vwc",
      op: "<",
      value: zone.trigger,
      now: zone.vwc,
    },
    {
      rule: "p2_dilute",
      shot: true,
      to: null,
      metric: "ec",
      op: ">",
      value: round(zone.ecTarget * 1.2),
      now: zone.ec,
    },
    { rule: "lights_off", shot: false, to: "P3", in_min: zone.toLightsOff },
  ];
}
const minutesUntil = (now: number, hour: number) => {
  const date = new Date(now);
  return (hour * 60 - (date.getHours() * 60 + date.getMinutes()) + 1440) % 1440;
};
/** The demo's waits keep their clock times as its clock moves: `at` becomes now, each wait shortens. */
function rebased(attributes: Record<string, unknown>, now: number) {
  const at = Date.parse(String(attributes.at));
  const gone = Number.isFinite(at) ? (now - at) / 60_000 : 0;
  const conditions = Array.isArray(attributes.conditions)
    ? attributes.conditions.map((item: Record<string, unknown>) =>
        typeof item.in_min === "number"
          ? { ...item, in_min: Math.max(0, Math.round((item.in_min - gone) * 10) / 10) }
          : item,
      )
    : attributes.conditions;
  return { ...attributes, at: new Date(now).toISOString(), conditions };
}
/** Demo-only side effects of a switch write that a real controller would publish itself. */
export function demoReact(states: States, entityId: string, value: unknown): States {
  // Room off ends a running shot within seconds, as Watching only does (below).
  const active = entityId.match(/^switch\.crop_steering_(.*)room_active$/);
  if (active && value === false) return shotOver(states, active[1]);
  // What the controller does with a phase picked on a zone's Set Phase select: it moves the zone,
  // then sets the select back to Keep.
  const pick = entityId.match(/^select\.crop_steering_(.*zone_\d+_)set_phase$/);
  if (pick && typeof value === "string" && /^P[0-3]$/.test(value)) {
    const phase = `sensor.crop_steering_${pick[1]}phase`;
    return {
      ...states,
      [entityId]: { ...states[entityId], state: "Keep" },
      ...(states[phase] ? { [phase]: { ...states[phase], state: value } } : {}),
    };
  }
  // A zone's choice of how its probes are read: its sensor takes that choice's reading at once.
  const method = entityId.match(/^select\.crop_steering_(.*)zone_(\d+)_(vwc|ec)_method$/);
  if (method && typeof value === "string") {
    const sensor = `sensor.crop_steering_${method[1]}${method[3]}_zone_${method[2]}`;
    const combined = states[sensor]?.attributes.combined as Record<string, number> | undefined;
    if (combined && typeof combined[value] === "number")
      return {
        ...states,
        [sensor]: {
          ...states[sensor],
          state: String(combined[value]),
          attributes: { ...states[sensor].attributes, method: value },
        },
      };
  }
  // The controller reports the room's Automatic batches switch in its batch status.
  const batches = entityId.match(/^switch\.crop_steering_(.*)auto_batches$/);
  const status = batches && states[`sensor.crop_steering_${batches[1]}batch_status`];
  if (status && typeof value === "boolean")
    return {
      ...states,
      [status.entity_id]: { ...status, attributes: { ...status.attributes, auto: value } },
    };
  // What the controller does with a room's watering switch: off (Watching only), it holds each
  // zone it would water by day, in its decision and in the zone's status; on, its next pass
  // clears the holds.
  const room = Object.values(states).find(
    (entity) =>
      entity.entity_id.endsWith("engine_config") && entity.attributes.enable_flag === entityId,
  );
  if (room && typeof value === "boolean") {
    const prefix = String(room.attributes.prefix ?? "");
    const decision = states[`sensor.crop_steering_${prefix}current_decision`];
    if (!decision) return states;
    const HELD = "watering off (Watching only)";
    const next = value ? { ...states } : shotOver(states, prefix);
    const blocked: string[] = [];
    for (let zone = 1; zone <= (Number(room.attributes.num_zones) || 0); zone++) {
      const phase = states[`sensor.crop_steering_${prefix}zone_${zone}_phase`]?.state;
      const status = states[`sensor.crop_steering_${prefix}zone_${zone}_status`];
      const held = !value && (phase === "P1" || phase === "P2");
      if (held) blocked.push(`Z${zone} ${phase} ${HELD}`);
      if (status && (held || status.state === `Blocked: ${HELD}`))
        next[status.entity_id] = {
          ...status,
          state: held ? `Blocked: ${HELD}` : "Holding, within target band",
        };
    }
    next[decision.entity_id] = {
      ...decision,
      state: blocked[0] ?? "Holding, all zones in band",
      attributes: { ...decision.attributes, fired: [], blocked },
    };
    return next;
  }
  const auto = entityId.match(/^switch\.crop_steering_(.*)auto_setpoints$/);
  if (!auto || typeof value !== "boolean") return states;
  const sensor = new RegExp(`^sensor\\.crop_steering_${auto[1]}zone_\\d+_auto_setpoints$`);
  return Object.fromEntries(
    Object.entries(states).map(([id, entity]) => [
      id,
      sensor.test(id) ? { ...entity, state: value ? "learning" : "off" } : entity,
    ]),
  );
}
/** One synthetic crop-steering day, 0 (morning trough) to 1 (daytime peak), by hours since
 * lights-on: P0 dryback tail, P1 ramp-up shots, P2 maintenance sawtooth, overnight dryback. */
export function dayShape(hour: number, photoperiod: number, shots: boolean, lag = 0): number {
  const p3 = Math.max(4, photoperiod - 2);
  if (hour < 1.5) return 0.06 * (1 - hour / 1.5);
  if (hour < 3.5) {
    const shot = (hour - 1.5) / (2 / 6);
    return shots ? Math.min(1, (Math.floor(shot) + 1) / 6 - 0.03 * (shot % 1)) : shot / 6;
  }
  if (hour < p3) {
    if (shots) {
      const since = hour - 3.5,
        first = 1.25 + lag;
      return 1 - 0.3 * (since < first ? since / first : ((since - first) / 1.25) % 1);
    }
    // Pore EC follows the moisture trend; it does not jump with every maintenance shot.
    // Ease between the P1 peak, the P2 average (0.85) and the P3 starting point.
    const edge = Math.min(1, (hour - 3.5) / 0.5, (p3 - hour) / 0.5);
    return 1 - 0.15 * edge;
  }
  return 1 - 0.94 * ((hour - p3) / (24 - p3)) ** 0.75;
}
/** Where `date` falls in a grow-day: hours since its lights-on, and `vary`, which reads something
 * that differs from one grow-day to the next. It holds through the day, then moves overnight to the
 * next day's, so a day starts where the one before it ended. */
export function dayAt(date: Date, on: number, photoperiod: number) {
  const hour = (date.getHours() + date.getMinutes() / 60 - on + 24) % 24;
  const early = date.getHours() + date.getMinutes() / 60 < on ? 1 : 0;
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate() - early) / 86_400_000;
  const p3 = Math.max(4, photoperiod - 2);
  const night = Math.max(0, (hour - p3) / (24 - p3));
  const vary = (of: (day: number) => number) => of(day) * (1 - night) + of(day + 1) * night;
  return { hour, vary };
}
/** Each demo probe runs its day a few minutes after the others. */
const seedOf = (entityId: string) =>
  [...entityId].reduce((total, char) => total + char.charCodeAt(0), 0) % 17;
/** Plausible probe history: a daily irrigation and dryback cycle that ends at the live value. */
function cycleHistory(
  states: States,
  match: RegExpMatchArray,
  base: number,
  hours: number,
  now: number,
) {
  const [entityId, prefix, kind] = match;
  const lag = lagOf(Number(entityId.match(/zone_(\d+)/)![1]));
  const hourSetting = (key: string, fallback: number) =>
    numeric(states[`number.crop_steering_${prefix}lights_${key}_hour`]) ?? fallback;
  const on = hourSetting("on", 8),
    off = hourSetting("off", 20);
  const photoperiod = (off - on + 24) % 24 || 12;
  const seed = seedOf(entityId);
  const raw = (time: number) => {
    const date = new Date(time - seed * 180_000);
    const { hour, vary } = dayAt(date, on, photoperiod);
    // Days differ a little, so typical daily peaks are a real median and not one repeated day.
    const amplitude = SWING * (1 + 0.12 * vary((day) => Math.sin(day * 2.3 + seed)));
    const vwc =
      amplitude * dayShape(hour, photoperiod, kind === "vwc", lag) +
      0.8 * vary((day) => Math.sin(day * 1.7 + seed)) +
      0.12 * Math.sin(time / 353_000 + seed);
    // Pore EC concentrates as the substrate dries and dilutes with each irrigation.
    return kind === "ec" ? -EC_PER_POINT * vwc : vwc;
  };
  const step = (hours <= 24 ? 5 : hours <= 72 ? 10 : 15) * 60_000;
  const count = Math.floor((hours * 3_600_000) / step);
  const offset = base - raw(now);
  return Array.from({ length: count + 1 }, (_, index) => {
    const time = now - (count - index) * step;
    return {
      time: new Date(time).toISOString(),
      value: Number((offset + raw(time)).toFixed(kind === "ec" ? 3 : 2)),
    };
  });
}
/** A recorded grow-day for the day timeline: each zone's own day (zoneDay), as Home Assistant would
 * have recorded it. Flower 2's zone 2 waits out a high-EC block that ends when its maximum EC is
 * raised, and Flower 1's zone 3 is held since it was disabled. Earlier grow-days, to compare today
 * with, come from the same curve. */
export function demoDay(states: States, request: TimelineRequest, now = Date.now()): TimelineRows {
  const end = Math.min(now, request.end);
  const wanted = new Set([...request.entityIds, ...request.attributeIds]);
  const rows: TimelineRows = {};
  const put = (id: string | undefined, list: TimelineRow[]) => {
    if (id && wanted.has(id))
      rows[id] = list.filter((row) => row.time <= end).sort((a, b) => a.time - b.time);
  };
  const moved = (id: string, before: number, time: number) => {
    if (states[id] && time <= end)
      put(id, [
        { state: String(before), time: request.start },
        { state: states[id].state, time },
      ]);
  };
  // Anything not drawn below held its current value all day, but a room switched off now was on
  // in the days before.
  const past = request.end < now - 60_000;
  for (const id of wanted)
    if (states[id])
      put(id, [
        {
          state: past && id.endsWith("room_active") ? "on" : states[id].state,
          time: request.start,
        },
      ]);
  for (const config of Object.values(states)) {
    if (!/^sensor\.crop_steering_.*engine_config$/.test(config.entity_id)) continue;
    const prefix = String(config.attributes.prefix ?? "");
    const lights = (key: string) =>
      numeric(states[`number.crop_steering_${prefix}lights_${key}_hour`]);
    const on = lights("on"),
      off = lights("off");
    if (on === null || off === null) continue;
    const photoperiod = (off - on + 24) % 24 || PHOTOPERIOD;
    const valves = (config.attributes.valves ?? {}) as Record<string, string>;
    const events: { time: number; zone: number; list: "fired" | "blocked"; text: string | null }[] =
      [];
    const shared = oneValve(config.attributes.plumbing);
    for (let zone = 1; zone <= Number(config.attributes.num_zones); zone++) {
      const vwc = `sensor.crop_steering_${prefix}vwc_zone_${zone}`;
      const { at, phases, shots, hold, disabled } = zoneDay(
        prefix,
        zone,
        request.start,
        photoperiod,
        shared,
      );
      const p3 = phases.at(-1)![0];
      put(`sensor.crop_steering_${prefix}zone_${zone}_phase`, [
        { state: "P3", time: request.start },
        ...phases.map(([hour, state]) => ({ state, time: at(hour) })),
      ]);
      // A valve that is on now is part-way through its shot.
      const open = !past && states[valves[zone]]?.state === "on";
      const valve: TimelineRow[] = [{ state: "off", time: request.start }];
      for (const shot of finished(shots, past ? Infinity : now, open)) {
        valve.push({ state: "on", time: shot.start }, { state: "off", time: shot.end });
        events.push(
          { time: shot.end + 2_000, zone, list: "fired", text: shot.text },
          { time: shot.end + 62_000, zone, list: "fired", text: null },
        );
      }
      if (open) valve.push({ state: "on", time: now - RUNNING_MS });
      put(valves[zone], valve);
      if (hold) {
        events.push(
          {
            time: at(hold[0]),
            zone,
            list: "blocked",
            text: "P1 BLOCK high EC 3.4, slab saturated (self-clears)",
          },
          { time: at(hold[1]), zone, list: "blocked", text: null },
        );
        moved(`number.crop_steering_${prefix}zone_${zone}_maximum_ec`, 3.3, at(hold[1]) - 30_000);
      }
      if (disabled < p3)
        events.push(
          { time: at(disabled), zone, list: "blocked", text: "P2 zone disabled" },
          { time: at(p3), zone, list: "blocked", text: null },
        );
      // Every day on one curve that ends at the live reading, so an earlier day joins up with today.
      const recorded = demoHistory(states, [vwc], (now - request.start) / 3_600_000, now);
      put(
        vwc,
        (recorded[0]?.points ?? []).map((point) => ({
          state: String(point.value),
          time: Date.parse(point.time),
        })),
      );
    }
    if (!prefix) {
      const was = (id: string) => (numeric(states[id]) ?? 0) + 2;
      const peak = "number.crop_steering_zone_1_p1_target_vwc",
        trigger = "number.crop_steering_zone_2_p2_vwc_threshold";
      moved(peak, was(peak), request.start + 0.4 * 3_600_000);
      moved(trigger, was(trigger) - 1, request.start + 5.2 * 3_600_000);
    }
    const fired = new Map<number, string>(),
      blocked = new Map<number, string>();
    const listed = (entries: Map<number, string>) =>
      [...entries].sort(([a], [b]) => a - b).map(([zone, text]) => `Z${zone} ${text}`);
    const decision: TimelineRow[] = [
      {
        state: "Holding, all zones in band",
        time: request.start,
        attributes: { fired: [], blocked: [] },
      },
    ];
    events.sort((a, b) => a.time - b.time);
    for (const [index, event] of events.entries()) {
      const entries = event.list === "fired" ? fired : blocked;
      if (event.text === null) entries.delete(event.zone);
      else entries.set(event.zone, event.text);
      // One post per moment, as the controller posts every zone at once.
      if (events[index + 1]?.time === event.time) continue;
      decision.push({
        state: listed(fired)[0] ?? listed(blocked)[0] ?? "Holding, all zones in band",
        time: event.time,
        attributes: { fired: listed(fired), blocked: listed(blocked) },
      });
    }
    // What holds the zones now, from when it began: a refill asked for here, say.
    const id = `sensor.crop_steering_${prefix}current_decision`;
    const holding = states[id]?.attributes.blocked,
      since = Date.parse(states[id]?.last_updated ?? "");
    put(
      id,
      !past && Array.isArray(holding) && holding.length && since <= now
        ? [
            ...decision.filter((row) => row.time < since),
            { state: states[id].state, time: since, attributes: states[id].attributes },
          ]
        : decision,
    );
  }
  return rows;
}
/** Recorded water for the Water use panel, as the hourly statistics of each zone's water-today
 * counter: a grow that began on the demo grow plan's start date after eight dry grow-days, drinking
 * a little more each day. Complete grow-days only; the live counter supplies today. */
export function demoWaterRecord(
  states: States,
  request: WaterRecordRequest,
  now = Date.now(),
): Record<string, CounterSample[]> {
  const growStart = dateForDay(localDate(new Date(now)), -13); // as the demo plan (operator-demo)
  const samples: Record<string, CounterSample[]> = {};
  for (const entityId of request.entityIds) {
    const match = entityId.match(
      /^sensor\.crop_steering_(.*?)zone_(\d+)_daily_water_(?:app|usage)$/,
    );
    if (!match || !states[entityId]) continue;
    const [, prefix, zone] = match;
    const hour = (key: string, fallback: number) =>
      numeric(states[`number.crop_steering_${prefix}lights_${key}_hour`]) ?? fallback;
    const on = hour("on", 8);
    const photoperiod = (hour("off", 20) - on + 24) % 24 || 12;
    const lightsOn = (day: string) => {
      const [year, month, date] = day.split("-").map(Number);
      return new Date(year, month - 1, date, 0, Math.round(on * 60)).getTime();
    };
    const list: CounterSample[] = [];
    for (
      let day = addDays(growStart, -8);
      lightsOn(addDays(day, 1)) <= now;
      day = addDays(day, 1)
    ) {
      const age = daysBetween(growStart, day) + 1;
      const total =
        age < 1
          ? 0
          : Math.min(
              64,
              36 +
                1.1 * age +
                1.6 * Number(zone) +
                (prefix ? 2 : 0) +
                2.5 * Math.sin(1.7 * age + Number(zone)),
            );
      // One reading at the end of each hour; a daylight-saving grow-day has 23 or 25 of them.
      const from = lightsOn(day);
      for (let time = from + 3_600_000 - 1; time < lightsOn(addDays(day, 1)); time += 3_600_000) {
        const share = Math.min(
          1,
          Math.max(0, ((time + 1 - from) / 3_600_000 - 1) / (photoperiod - 3)),
        );
        if (time >= request.start && time <= request.end)
          list.push({ time, value: Math.round(total * share * 100) / 100 });
      }
    }
    samples[entityId] = list;
  }
  return samples;
}
/** Flower 2's recorded reservoir level: a step down at each round of shots while the lights are on,
 * none overnight, and the refill its controller last ran (filling from 8% for 12 minutes, then
 * mixing). Its distance sensor records mm. */
function demoTankHistory(states: States, entityId: string, hours: number, now: number) {
  if (entityId !== DEMO_RESERVOIR.reservoir_distance_sensor) return null;
  const plan = states["sensor.crop_steering_feed_plan"]?.attributes ?? {};
  const full = Number(plan.full_mm),
    empty = Number(plan.empty_mm);
  const pctNow = levelPct(numeric(states[entityId]), full, empty);
  if (pctNow === null) return [];
  const last = states["sensor.crop_steering_batch_status"]?.attributes.last as
    { at?: string } | undefined;
  const ended = last?.at ? Date.parse(last.at) : NaN;
  const refill = Number.isFinite(ended)
    ? { start: ended - 24 * 60_000, filled: ended - 12 * 60_000, end: ended }
    : null;
  const start = now - hours * 3_600_000;
  // Rounds of shots every 45 minutes, from an hour after lights-on until lights-off.
  const on = numeric(states["number.crop_steering_lights_on_hour"]) ?? 10;
  const off = numeric(states["number.crop_steering_lights_off_hour"]) ?? 22;
  const rounds: number[] = [];
  const from = Math.min(start, refill?.start ?? start) - 86_400_000;
  for (
    let day = new Date(new Date(from).setHours(0, 0, 0, 0));
    day.getTime() <= now;
    day.setDate(day.getDate() + 1)
  ) {
    const first = new Date(day).setHours(on + 1, 0, 0, 0);
    const end = new Date(day).setHours(off > on ? off : off + 24, 0, 0, 0);
    for (let at = first; at < end; at += 45 * 60_000) if (at > from && at <= now) rounds.push(at);
  }
  const between = (a: number, b: number) => rounds.filter((at) => at > a && at <= b).length;
  const top = refill ? Math.max(78, pctNow) : pctNow;
  const after = refill ? between(refill.end, now) : 0;
  const drop = refill ? (after ? (top - pctNow) / after : 0) : 1.2;
  const pctAt = (at: number) => {
    if (!refill || at >= refill.end) return pctNow + drop * between(at, now);
    if (at >= refill.filled) return top;
    if (at >= refill.start)
      return 8 + ((top - 8) * (at - refill.start)) / (refill.filled - refill.start);
    return Math.min(100, 8 + (drop || 3) * between(at, refill.start));
  };
  const points: { time: string; value: number }[] = [];
  for (let at = start; at <= now; at += 5 * 60_000) {
    const pct = pctAt(at);
    const value = empty - (pct / 100) * (empty - full);
    points.push({ time: new Date(at).toISOString(), value: Math.round(value * 10) / 10 });
  }
  return points;
}
export function demoHistory(
  states: States,
  entityIds: string[],
  hours: number,
  now = Date.now(),
): Series[] {
  return entityIds
    .filter((id) => states[id])
    .map((entityId) => {
      const state: EntityState = states[entityId];
      const tank = demoTankHistory(states, entityId, hours, now);
      if (tank)
        return {
          entityId,
          label: String(state.attributes.friendly_name || entityId),
          points: tank,
        };
      const base = numeric(state);
      const isEC = /(?:_ec_|_ec$)/.test(entityId);
      const amplitude = isEC ? 0.3 : 3;
      const probe =
        entityId.match(/^sensor\.crop_steering_(.*?)(vwc|ec)_zone_\d+$/) ??
        entityId.match(/^sensor\.crop_steering_(.*?)zone_\d+_(vwc|ec)$/);
      if (probe && base !== null)
        return {
          entityId,
          label: String(state.attributes.friendly_name || entityId),
          points: cycleHistory(states, probe, base, hours, now),
        };
      return {
        entityId,
        label: String(state.attributes.friendly_name || entityId),
        points:
          base === null
            ? []
            : Array.from({ length: 97 }, (_, index) => ({
                time: new Date(now - (hours * 3_600_000 * (96 - index)) / 96).toISOString(),
                value: Number(
                  (
                    base +
                    Math.sin(index * 0.18) * amplitude +
                    ((index % 12) * amplitude) / 20
                  ).toFixed(2),
                ),
              })),
      };
    });
}
