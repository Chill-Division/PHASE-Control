/**
 * What each irrigation setting is called and what it does, for every page that shows one: the
 * Irrigation strategy, the Schedule, the planning curve and the sensor charts. One table, so a
 * setting never has two names.
 *
 * Names follow the Athena Handbook (Metric, V20) where it has a term for the thing. Every help
 * line says what the engine does (crop-steering-engine `decide()` and the controller's reads of
 * these numbers), not what the setting was meant for: change a line only together with that code.
 */

/** Which way a level acts, shown as a small tag before its name. */
export type SettingTag = "fills" | "waters" | "dries" | "rescues" | "ceiling" | "time";
/** A dryback target's unit, wherever it is shown. It is a drop relative to the day's peak: 40 means
 * 40% below it (an 87% peak dries back to 52%), not 40% VWC and not 40 points. Home Assistant's
 * entity says only "%". */
export const DRYBACK_UNIT = "% below peak";

/** Whether a percentage is a moisture reading or a share of something else: a mark beside its field
 * says which, and a legend at the top of the page says what each means. Every "%" setting has one. */
export type SettingScale = "absolute" | "relative";
export const SCALE_WORDS: Record<SettingScale, { name: string; legend: string }> = {
  absolute: {
    name: "Absolute",
    legend: "a moisture reading, on your probe’s own scale. 40% means the probe reads 40%.",
  },
  relative: {
    name: "Relative",
    legend:
      "a percentage of something else. A 30% dryback ends 30% below the day’s peak, and a 3% shot is 3% of each plant’s substrate.",
  },
};
/** What a field's mark says on hover and to a screen reader. */
export function scaleTitle(scale: SettingScale, of?: string): string {
  return scale === "absolute"
    ? "Absolute, a moisture reading on your probe’s own scale"
    : `Relative, a percentage of ${of ?? "something else"}`;
}

export const TAG_TEXT: Record<SettingTag, string> = {
  fills: "fills up to",
  waters: "waters below",
  dries: "dries by",
  rescues: "rescues below",
  ceiling: "ceiling",
  time: "time limit",
};

export interface SettingWords {
  label: string;
  /** The same name where a full label does not fit: chart lines and sentences. */
  short: string;
  /** One line under the field. */
  help: string;
  tag?: SettingTag;
  /** For a percentage: a moisture reading (absolute), or a percentage of `scaleOf` (relative). */
  scale?: SettingScale;
  scaleOf?: string;
  /** The "?" beside the field. */
  detail?: SettingDetail;
}

/** What the "?" beside an irrigation setting says, in the order shown. */
export interface SettingDetail {
  what: string;
  when: string;
  affects?: string;
  stacking?: string;
  auto?: string;
  athena?: string;
}
export const DETAIL_HEADINGS: ReadonlyArray<readonly [keyof SettingDetail, string]> = [
  ["what", "What it is"],
  ["when", "When it acts"],
  ["affects", "What it affects"],
  ["stacking", "With EC stacking on"],
  ["auto", "With Auto setpoints on"],
  ["athena", "Athena Handbook"],
];

/** The phase groups, in order; Today files the EC targets under them too. */
export const PHASE_GROUPS = [
  "P0 · Additional dryback",
  "P1 · Ramp-up",
  "P2 · Maintenance",
  "P3 · Overnight dryback",
] as const;
export const GROUP_HELP: Record<string, string> = {
  [PHASE_GROUPS[0]]:
    "Transpiration before irrigation. The plants start drinking before the first shot.",
  [PHASE_GROUPS[1]]:
    "The morning ramp, once P0 ends. Small shots, spaced out, up to the peak target, then any additional runoff.",
  [PHASE_GROUPS[2]]:
    "Maintenance shots through the day, whenever the substrate dries below the trigger.",
  [PHASE_GROUPS[3]]:
    "From lights-off, or up to 3 hours sooner when the dryback needs the time, until lights-on. The substrate dries back to the P3 dryback target and shots hold it there.",
  Substrate: "What this substrate can hold.",
  Schedule: "When the lights come on and go off. A grow-day runs from one lights-on to the next.",
  Safety: "Limits that hold, shorten or add watering.",
  "Pump and valves": "How long the pump and the shared main line run before a zone's valve opens.",
};

const OF_SUBSTRATE = "as a percentage of each plant’s substrate volume";

const WORDS: Record<string, SettingWords> = {
  p0_maximum_wait_time: {
    label: "Latest first shot",
    short: "Latest first shot",
    tag: "time",
    help: "The ramp starts this long after lights-on at the latest, or sooner once moisture has dropped by the additional dryback. Under the rescue level it starts at once.",
  },
  p0_dryback_drop_percent: {
    label: "Additional dryback",
    short: "Additional dryback",
    scale: "relative",
    scaleOf: "its highest reading since lights-on",
    tag: "dries",
    help: "The ramp starts once moisture has dropped this far below its highest reading since lights-on, or at the latest first shot. Under the rescue level it starts at once. Athena puts it at 1 to 5%.",
  },
  p1_target_vwc: {
    label: "Peak VWC target",
    short: "Peak target",
    scale: "absolute",
    tag: "fills",
    help: "The morning ramp waters up to this, the top of the day. It is capped at Full saturation.",
  },
  p1_initial_shot_size: {
    label: "First P1 shot",
    short: "First P1 shot",
    scale: "relative",
    scaleOf: "each plant’s substrate",
    help: `The ramp’s first shot, ${OF_SUBSTRATE}.`,
  },
  p1_shot_size_increment: {
    label: "Each P1 shot adds",
    short: "Each P1 shot adds",
    scale: "relative",
    scaleOf: "each plant’s substrate",
    help: "Every ramp shot is this much bigger than the one before.",
  },
  p1_time_between_shots: {
    label: "Time between P1 shots",
    short: "Time between P1 shots",
    help: "Lets each ramp shot soak in before the next. Athena spaces them 15 to 30 minutes apart.",
  },
  p1_maximum_shots: {
    label: "Maximum P1 shots",
    short: "Maximum P1 shots",
    help: "The ramp ends after this many shots, even below the peak VWC target. A ramp relearning its peak may fire two more.",
  },
  p1_minimum_shots: {
    label: "Minimum P1 shots",
    short: "Minimum P1 shots",
    help: "The ramp hands over to P2 only once this many shots have gone in, even if moisture reaches the peak VWC target sooner.",
  },
  p1_additional_runoff: {
    label: "Additional runoff (%)",
    short: "Additional runoff",
    scale: "relative",
    scaleOf: "each plant’s substrate",
    help: "Extra water the ramp puts through after it reaches the peak VWC target. All of it runs off when that target is where the substrate stops taking water. 0 turns it off. Athena puts P1’s runoff at 2 to 7%.",
  },
  p2_vwc_threshold: {
    label: "Maintenance shot when below",
    short: "Maintenance trigger",
    scale: "absolute",
    tag: "waters",
    help: "Through the day, a maintenance shot fires whenever moisture reads below this. The peak VWC target down to here is the daytime dryback.",
  },
  p2_shot_size: {
    label: "Maintenance shot size",
    short: "Maintenance shot",
    scale: "relative",
    scaleOf: "each plant’s substrate",
    help: `Each maintenance shot, ${OF_SUBSTRATE}.`,
  },
  p2_time_between_shots: {
    label: "Time between P2 shots",
    short: "Time between P2 shots",
    help: "Lets each maintenance shot soak down to the probes before moisture is read again. 0 turns it off.",
  },
  p3_emergency_vwc_threshold: {
    label: "Rescue shot when below",
    short: "Rescue level",
    scale: "absolute",
    tag: "rescues",
    help: "In P3, a rescue shot fires whenever moisture reads below this. Keep it above the wilting point.",
  },
  p3_emergency_shot_size: {
    label: "Rescue shot size",
    short: "Rescue shot",
    scale: "relative",
    scaleOf: "each plant’s substrate",
    help: `Each rescue shot, and each shot holding the P3 dryback target, ${OF_SUBSTRATE}.`,
  },
  p3_time_between_shots: {
    label: "Time between P3 shots",
    short: "Time between P3 shots",
    help: "Every P3 shot, a rescue or one holding the P3 dryback target, waits at least this long after the last shot, so its water can reach the probes before moisture is read again. A shot holding the dryback also waits until the probe shows the last one, for up to 2 hours. Rescue shots don't, so set this longer than a shot takes to show on the probes. 0 turns it off.",
  },
  field_capacity: {
    label: "Full saturation (most it holds)",
    short: "Full saturation",
    scale: "absolute",
    tag: "ceiling",
    help: "The wettest this substrate gets. The peak VWC target is capped here. It is not Athena’s field capacity, which is lower.",
  },
  max_daily_volume: {
    label: "Daily water limit",
    short: "Daily water limit",
    help: "The most water this zone gets in one grow-day, lights-on to lights-on, in litres for all of its plants together, not per plant. Routine shots and additional runoff stop at it. Ramp shots up to the peak, rescue and watchdog shots and high-EC flushes can go past it, unless the zone’s probe isn’t working.",
  },
  maximum_ec: {
    label: "Maximum substrate EC",
    short: "Maximum EC",
    help: "At this substrate EC a flush fires in any phase (in P2, from 1 mS/cm below it), when the feed is weaker than the substrate (the feed's EC is the Feed EC of the feed recipe in use, on Feed → Reservoir, or 3.0 mS/cm without one). If the feed isn't weaker, or moisture is within 2 points of Full saturation, the zone gets no shots at all, rescue and watchdog included, until its EC falls below this.",
  },
  watchdog_hours: {
    label: "Watchdog interval",
    short: "Watchdog interval",
    help: "A safety net while the lights are on. A zone below its maintenance trigger that has had no shot for this many hours gets a maintenance-sized shot, even when the daily water limit is spent or a schedule is holding its shots. Never in P0. 0 turns it off.",
  },
  max_shot_duration: {
    label: "Longest shot",
    short: "Longest shot",
    help: "The longest any valve in this room stays open for one shot. A longer planned shot is cut short and delivers less.",
  },
  substrate_volume: {
    label: "Substrate per plant",
    short: "Substrate per plant",
    help: "Litres of substrate in each plant’s pot or block. Shot sizes are a percentage of it.",
  },
  plant_count: {
    label: "Plants",
    short: "Plants",
    help: "Plants in this zone. A shot’s water is its size times the substrate per plant, times this.",
  },
  drippers_per_plant: {
    label: "Drippers per plant",
    short: "Drippers per plant",
    help: "With the dripper flow, this sets how long a shot runs, its water divided by the zone’s total dripper flow.",
  },
  dripper_flow_rate: {
    label: "Dripper flow",
    short: "Dripper flow",
    help: "Litres per hour from each dripper.",
  },
  pump_prime_time: {
    label: "Pump prime time",
    short: "Pump prime",
    help: "Seconds the pump runs before the main line and the zone’s valve open, so the line is at pressure when water starts. Set it to how long your pump takes to reach pressure. A shot’s time and water count from the zone’s valve opening.",
  },
  main_line_lead_time: {
    label: "Main line lead time",
    short: "Main line lead",
    help: "Seconds the shared main-line valve is open before the zone’s valve opens.",
  },
  lights_on_hour: {
    label: "Lights on",
    short: "Lights on",
    help: "The hour the lights come on, on the controller’s clock. The grow-day and P0 start here.",
  },
  lights_off_hour: {
    label: "Lights off",
    short: "Lights off",
    help: "The hour the lights go off. Any zone not yet in P3 moves to P3.",
  },
};

const EC_WORDS: Record<string, SettingWords> = {
  "0": {
    label: "Substrate EC target, P0",
    short: "P0 EC target",
    help: "In P0, a flush fires when substrate EC is more than 2.5 times this.",
  },
  "1": {
    label: "Substrate EC target, P1",
    short: "P1 EC target",
    help: "At the peak VWC target, the ramp ends once substrate EC, read at least 45 minutes after a shot, is no more than 15% above this. With no EC reading it ends at the peak. The maximum P1 shots end it in any case.",
  },
  "2": {
    label: "Substrate EC target, P2",
    short: "P2 EC target",
    help: "With EC shot sizing on, maintenance shots are sized against this. More than 20% above it, a dilution shot runs.",
  },
};

const DRYBACK_WORDS: SettingWords = {
  label: "P3 dryback target",
  short: "P3 dryback target",
  scale: "relative",
  scaleOf: "the day’s peak",
  tag: "dries",
  help: "How far to dry back overnight, relative to the day’s peak. A 30% dryback from a 60% peak ends at 42%, and P3 holds it there.",
};

// The "?" text. Quotes are the handbook's own words, with its printed page; the rest is what the
// engine does, from decide() and the controller's parameter reads.
const AUTO = "The controller adjusts this zone’s value itself. Auto setpoints is off by default.";
const EC_STAGES =
  "Substrate EC targets by growth stage: veg 3 to 5, flower stretch 4 to 10, bulk 3.5 to 6, finish 3 to 4 (p. 40).";
const DETAILS: Record<string, SettingDetail> = {
  p0_maximum_wait_time: {
    what: "How long after lights-on the first shot can wait. It is Athena’s “transpiration before irrigation”.",
    when: "P0 ends and the ramp starts at the first of these: this long after lights-on, moisture down by the additional dryback from its highest reading since lights-on, or moisture under the rescue level. Below the peak VWC target, the ramp’s first shot then fires once the time between P1 shots has passed since the last shot. At the peak, any additional runoff starts instead, after the same wait.",
    athena:
      "Additional dryback is “the decrease in VWC% that occurs during P3, after the lights turn on and before the first irrigation event of the day” (p. 33). It is 1 to 5%, with the first shot 30 minutes to 2 hours after lights-on (p. 39). The P1 page says 1 to 2 hours (p. 36).",
  },
  p0_dryback_drop_percent: {
    what: "How far the substrate dries after lights-on before the first shot, as a percentage of its highest reading since lights-on. It is Athena’s additional dryback, the plants drinking before they are watered.",
    when: "In P0, the ramp starts once moisture is this far below its highest reading since lights-on, unless the latest first shot comes first or moisture falls under the rescue level. 3% unless changed. In a room whose zones share one valve, each zone dries from its own highest reading, and the first to dry this far ends P0 for every zone.",
    affects:
      "When the ramp starts. A bigger additional dryback starts it later, after more drinking. The overnight dryback is the P3 dryback target’s.",
    athena:
      "“The decrease in VWC% that occurs during P3, after the lights turn on and before the first irrigation event of the day” (p. 33), 1 to 5% (p. 39).",
  },
  p1_target_vwc: {
    what: "The moisture the morning ramp brings the substrate up to, the top of the day’s range. Athena calls it the Peak VWC% Target.",
    when: "In P1, a ramp shot fires while moisture is below it (or below Full saturation, if that is lower) and the time between P1 shots has passed. P1 hands over to P2 once moisture has reached it, the minimum P1 shots have fired (3 by default), any additional runoff has gone through and substrate EC is no more than 15% above the P1 EC target (a check P1 skips with no EC reading). The maximum P1 shots end P1 in any case. In a room whose zones share one valve, the room’s combined reading is what has to reach it, so one zone can still read under it.",
    affects:
      "Where the day peaks, which the P3 dryback target is measured from, and how much runoff the ramp makes. The maintenance trigger is always kept at least 1 point below it.",
    auto: AUTO,
    athena:
      "“The goal for maximum VWC% established by the last P1 event and maintained throughout the P2 phase” (p. 33). Set between field capacity and full saturation it forces runoff (vegetative). At or below field capacity it restricts runoff (generative) (p. 40).",
  },
  p1_initial_shot_size: {
    what: `The size of the ramp’s first shot, ${OF_SUBSTRATE}.`,
    when: "The first shot of P1. Each later ramp shot adds “Each P1 shot adds” to the one before, until the maximum P1 shots.",
    affects:
      "With EC shot sizing on, ramp shots are sized by substrate EC against the P1 EC target, up to twice this while EC is well above it and as little as half while it is well below. A ramp relearning its peak (Relearn peak) goes in at full size, as set.",
    athena:
      "2 to 6% shots, 15 to 30 minutes apart, saturate slowly and avoid channelling (p. 36). A 1% shot of a 4 L pot is 40 mL (p. 40).",
  },
  p1_shot_size_increment: {
    what: `How much bigger each ramp shot is than the one before, ${OF_SUBSTRATE}.`,
    when: "Every P1 shot after the first. The third shot, for example, is the first P1 shot plus twice this.",
  },
  p1_time_between_shots: {
    what: "The wait between ramp shots.",
    when: "A ramp shot fires only once this long has passed since the last shot, so each one can soak in.",
    athena:
      "“2%-6% shots, spaced 15-30 minutes apart allows the substrate to gradually build up to target VWC%” (p. 36).",
  },
  p1_maximum_shots: {
    what: "The maximum number of shots the ramp fires.",
    when: "After this many ramp shots P1 hands over to P2, wherever moisture is. P2 then waters whenever moisture reads below the maintenance trigger. A ramp relearning its peak (Relearn peak) may fire two more, so the peak it finds can hold for two shots before it is learned.",
  },
  p1_minimum_shots: {
    what: "The minimum number of shots the ramp fires before it hands over to P2.",
    when: "Each time the controller checks in P1, reaching the peak VWC target moves the zone to P2 only once this many ramp shots have gone in. Until then the zone stays in P1, and once any additional runoff has gone through, a ramp shot fires whenever moisture is back below the peak target.",
    affects:
      "How many small shots build the morning up, and so how wet the substrate is at the top of the day. Maximum P1 shots still ends the ramp, and a minimum above it runs as that maximum.",
  },
  p1_additional_runoff: {
    what: `Extra water the morning ramp puts through after it reaches the peak VWC target, ${OF_SUBSTRATE}. With the peak target where the substrate stops taking water, all of it runs off. With a lower target, some of it wets the substrate further first, so the day peaks higher. It is Athena’s P1 runoff.`,
    when: "Only after moisture reaches the peak VWC target (or Full saturation, if that is lower). Until then the ramp waters exactly as it always has. From the peak on, the ramp keeps firing shots, spaced by Time between P1 shots like the rest of the ramp, each the size its next shot would have been and never more than is still to go. Each shot counts the water it actually delivered. Moisture dropping back under the peak between these shots does not start the ramp again. P1 hands over to P2 once the whole amount has gone through, the P1 minimum shots are in and substrate EC is no more than 15% above the P1 EC target. At 0 there are no extra shots, and the ramp ends at the peak as it always has.",
    affects:
      "How much water the ramp uses, and how much salt the runoff carries out of the substrate. More runoff lowers substrate EC. Maximum P1 shots still ends the ramp, so leave room for these shots. The daily water limit holds them too, and once it is spent the runoff stops where it is. A schedule does not set it, so the zone’s own value keeps applying while one runs.",
    auto: "Auto setpoints never changes it. It keeps the peak VWC target where this zone stops taking water, so all of this water runs off.",
    athena:
      "“Use 2-6% shots every 15-30 minutes until 2-7% runoff is achieved” (p. 36). For the whole day, 8 to 16% of the substrate in vegetative steering and 1 to 7% in generative, with the volumes for each pot size on p. 40. To force runoff, “the Target Peak VWC% must be set between Field Capacity and Full Saturation” (p. 40).",
  },
  p2_vwc_threshold: {
    what: "The level that triggers a daytime maintenance shot. The peak VWC target minus this is how far the substrate dries back during the day.",
    when: "Each time the controller checks in P2 (every minute by default), from the end of the ramp until P3, a maintenance shot fires whenever moisture reads below it, once the time between P2 shots has passed since the last shot. It is a level, not a crossing. Moisture does not need to have been above it first, and reading exactly the value does not fire. The daily water limit still applies. In a room whose zones share one valve, it is compared with the room’s combined reading, so one zone can read under it without a shot.",
    affects:
      "How often maintenance shots fire, runoff and substrate EC. After P0, with lights on, the watchdog waters a zone below it that has had no shot for the watchdog interval. It is always kept at least 1 point below the peak VWC target and 3 points above the rescue level, whatever is entered.",
    stacking:
      "It moves only in P2, 1 point at a time and at most every 30 minutes. It sits 1 point lower while substrate EC is under 90% of the P2 EC target (a bigger dryback, less runoff), 1 point higher while it is over 110%, and as set in between, so it is never more than 1 point from the value set. Each grow-day starts from the value set.",
    auto: "Auto setpoints sets this zone’s value, always at least 3 points above the rescue level. Until it has learned the zone (at least two grow-days), there is no day plan, and it holds the trigger one maintenance shot under the learned peak, day and night. Once there is a plan, the trigger is one maintenance shot under the learned peak by day. From the time the plan stops maintenance shots for the dryback (3 hours before lights-off at the earliest on a vegetative zone, the middle of the day on a generative one), it is 2 points under where the P3 dryback target ends, so no maintenance shot tops the zone up while it dries back. It stays there through the night and P0. Auto setpoints is off by default.",
    athena:
      "Athena names the maintenance shots, not this level. P2 “is used to maintain a desired VWC% throughout the lights on period” (p. 37), and “as plants grow and the rate of dryback increases it is now necessary to add P2 events to keep the substrate from drying back too much” (p. 38). Here, that means raising this level.",
  },
  p2_shot_size: {
    what: `The size of each maintenance shot, ${OF_SUBSTRATE}.`,
    when: "Every maintenance shot. Watchdog shots use it as it is. Dilution shots and high-EC flushes are 1.5 times it or more.",
    affects:
      "With EC shot sizing on, maintenance shots are sized by substrate EC against the P2 EC target, from half to twice this. Bigger shots make more runoff and lower substrate EC.",
    athena:
      "To decrease substrate EC, increase shot size. To increase it, decrease shot size (p. 38).",
  },
  p2_time_between_shots: {
    what: "The least time from the last shot to a maintenance shot.",
    when: "Under the maintenance trigger, a maintenance shot fires only once this long has passed since the last shot of any kind, so its water can reach the probes before moisture is read again. Read sooner, moisture has not moved yet and shots stack a minute apart. 0 turns it off, and a shot then fires every time the controller checks and moisture reads below the trigger.",
    affects:
      "How fast a zone below its trigger is brought back up, with one maintenance shot each time this passes until moisture reads at the trigger. Dilution shots and EC flushes don’t wait for this. Each waits for an EC reading taken at least 45 minutes after the last shot, or 10 minutes after it until the zone has had its first such reading. The watchdog does not wait for this either, and P3 shots wait the time between P3 shots instead.",
    athena:
      "Athena spaces P1 shots 15 to 30 minutes apart so each can soak in (p. 36). It gives no spacing for P2 events.",
  },
  p3_emergency_vwc_threshold: {
    what: "The overnight safety level. It is not an Athena setting.",
    when: "Each time the controller checks in P3, a rescue shot fires if moisture reads below it, once the time between P3 shots has passed since the last shot. The daily water limit does not hold rescue shots. In a room whose zones share one valve, it is compared with the room’s combined reading, so one zone can read under it without a rescue shot.",
    affects:
      "It can cut the P3 dryback short. If the P3 dryback target ends below this level, a rescue shot fires before the substrate gets there. Otherwise it is the floor beneath the level P3 holds the zone at. At lights-on, moisture under it starts the ramp at once, with no morning dryback. The maintenance trigger is always kept at least 3 points above it.",
    auto: "Auto setpoints never changes it. It keeps the maintenance trigger at least 3 points above it.",
    athena:
      "“Caution: make sure to monitor the drybacks in larger plants to avoid drying back past wilting point” (p. 41). Set this above the wilting point.",
  },
  p3_emergency_shot_size: {
    what: `The size of each rescue shot, and of each shot that holds the P3 dryback target, ${OF_SUBSTRATE}.`,
    when: "Every P3 shot: a rescue below the rescue level, which the daily water limit does not hold, and a hold at the P3 dryback target, which it does.",
  },
  p3_time_between_shots: {
    what: "The least time from the last shot to a P3 shot, a rescue or a shot holding the P3 dryback target.",
    when: "In P3, under the rescue level or under where the P3 dryback target ends, a shot fires only once this long has passed since the last shot of any kind, so its water can reach the probes before moisture is read again. Read sooner, moisture has not moved yet. A shot holding the dryback also waits until the probe shows the last one, by rising 2 points from its lowest reading since or a point over where it was, for up to 2 hours. Rescue shots never wait for that. The controller checks every minute, so at 0 a rescue shot fires every time it checks and moisture reads below the rescue level.",
    affects:
      "How far one dip below a level overshoots it, and how fast a zone below its rescue level is brought back up, with one shot each time this passes until moisture reads at the level. Set it longer than a shot takes to show on your probes. A slow probe, or a deep pot, needs more. 10 minutes unless changed.",
    athena:
      "Shots in P3, the rescue and the dryback hold, are this controller’s own, not Athena’s. Athena spaces P1 shots 15 to 30 minutes apart so each can soak in (p. 36).",
  },
  field_capacity: {
    what: "The wettest the substrate can be, the ceiling for the peak VWC target.",
    when: "The ramp stops at the lower of this and the peak VWC target. EC flushes and dilution shots only run while moisture is more than 2 points below it. Additional runoff shots need no room below it. The zone’s safety status reports approaching saturation within 5 points of it, and over-saturated at or above it.",
    auto: "Auto setpoints sets it 2 points above the peak VWC target, so EC flushes and dilution shots only run while moisture is under the peak target. Auto setpoints is off by default.",
    athena:
      "Full saturation is when “a substrate can no longer hold anymore water and peak VWC% can no longer increase” (p. 33), and a target above it “is a target that is impossible to reach” (p. 40). That is how this setting behaves. Field capacity, “maximum VWC% of a substrate prior to runoff” (p. 33), is lower. Enter that here and a vegetative peak target above it (p. 40) is capped and never reached.",
  },
  max_daily_volume: {
    what: "The most water this zone gets in one grow-day, in litres for all of its plants together. It is not per plant, and not for the whole room. Each zone has its own. Set under 10 L, 0 included, it works as 10 L.",
    when: "Every shot’s water counts toward it, worked out as the zone’s dripper flow times the time its valve was open, so a shot cut short counts only what it gave. The count starts again at lights-on, not at midnight. Once it is spent, maintenance shots, dilution shots, the P0 and P1 EC flushes, additional runoff and the shots holding the P3 dryback stop until lights-on.",
    affects:
      "Ramp shots up to the peak, rescue shots, watchdog shots and high-EC flushes still go past it, so a zone is never left to dry out or lock out. A zone whose probe isn’t working gets nothing past it, not even the shots it copies from another zone. Under the field, the same limit is shown per plant.",
  },
  watchdog_hours: {
    what: "A safety net for daytime watering, in hours. A zone that needs water is never left without it for long.",
    when: "While the lights are on and P0 is over, a zone that reads below its maintenance trigger and has had no shot for longer than this gets a maintenance-sized shot. Normally a maintenance shot comes first, so it fires when routine shots have stopped: the daily water limit spent, a schedule holding the zone, or the zone in P3 before lights-off.",
    affects:
      "Neither the daily water limit nor a held schedule stops it. If something blocks watering altogether (watering switched off, a hardware fault, a refill), the controller raises an urgent alert, CS-207, once the zone has gone this long instead. 0 turns off both.",
  },
};
const EC_DETAILS: Record<string, SettingDetail> = {
  "0": {
    what: "The substrate (pore water) EC reference for P0.",
    when: "In P0, a 10% flush fires when substrate EC is more than 2.5 times this, the feed is weaker than the substrate and moisture is more than 2 points below Full saturation, once 45 minutes have passed since the last shot.",
    athena: EC_STAGES,
  },
  "1": {
    what: "The substrate (pore water) EC the ramp checks before it hands over.",
    when: "At the peak VWC target, P1 ends only once substrate EC is no more than 15% above this. The check uses the last EC reading taken at least 45 minutes after a shot. Until it passes, while the feed is weaker than the substrate and moisture is more than 2 points below Full saturation, the ramp keeps flushing at the peak, each flush at least 45 minutes after the last shot, up to the maximum P1 shots. With no EC reading, P1 ends at the peak without this check.",
    affects:
      "With EC shot sizing on, ramp shots are sized 1.2×, 1.5× or 2× while EC is above this (by up to 20%, up to 50%, or more), and 0.7× or 0.5× while it is under 80% or 50% of it. A ramp relearning its peak (Relearn peak) goes in at full size, as set.",
    auto: "After a ramp levels off, the controller may raise this (never above the P2 target) so a finished ramp can hand over. Auto setpoints is off by default.",
    athena: EC_STAGES,
  },
  "2": {
    what: "The substrate (pore water) EC the day is steered toward.",
    when: "With EC shot sizing on, maintenance shots are sized against it, from half to twice the maintenance shot size. More than 20% above it, a dilution shot of 1.5 times the maintenance shot runs, if the feed is weaker than the substrate and moisture is more than 2 points below Full saturation, once 45 minutes have passed since the last shot.",
    stacking:
      "In P2 the maintenance trigger sits 1 point lower while substrate EC is under 90% of this, and 1 point higher while it is over 110%.",
    athena: EC_STAGES,
  },
};
const DRYBACK_DETAIL: SettingDetail = {
  what: "How far the substrate should dry back overnight, as a percentage of the day’s peak, a relative change. A 30% dryback from a 65% peak ends at 45.5%. The day’s peak is the zone’s highest reading since lights-on, counted from 30 minutes after each shot, once the water running through has drained. The zone’s steering mode picks the vegetative or generative one.",
  when: "Overnight the substrate dries to it and is held there. Each time the controller checks in P3 and moisture reads below where it ends, a shot the size of a rescue shot fires, once the time between P3 shots has passed since the last shot and the probe has shown the last of these shots. The daily water limit holds these shots. In the last 3 hours before lights-off, maintenance shots stop early if drying this far by lights-on needs the rest of the night (and no more than 12 hours). The drying after lights-on, before the first shot, is P0’s own additional dryback. In a room whose zones share one valve, each zone dries back from its own peak, and the first zone to reach its own line waters them all, by day in P2 as well as overnight.",
  affects: "When P2 ends, and so substrate EC. A bigger dryback raises it.",
  athena:
    "P3 dryback targets: vegetative 30 to 40% (less stress), generative 40 to 50% (more stress), “based on a relative change” (p. 39). By growth stage, the veg stage dries back 50% the first time, then 25% (p. 40). “The grower can control the amount of dryback by adding or subtracting P2 shots at the end of the day” (p. 37). Stopping maintenance shots early is how the controller does that. Holding the dryback with shots overnight is this controller’s own, not Athena’s.",
};

const MODE: Record<string, string> = {
  veg: "vegetative",
  vegetative: "vegetative",
  gen: "generative",
  generative: "generative",
};
/** The mode in a short name: "P1 EC target (Veg)". */
const MODE_SHORT: Record<string, string> = {
  veg: "Veg",
  vegetative: "Veg",
  gen: "Gen",
  generative: "Gen",
};
const withMode = (words: SettingWords, mode: string | undefined): SettingWords =>
  mode
    ? {
        ...words,
        label: `${words.label} (${MODE[mode]})`,
        short: `${words.short} (${MODE_SHORT[mode]})`,
      }
    : words;

/** Words for a setting key: an entity's parameter ("zone_1_" already removed), or the Schedule's
 * mode-resolved key ("dryback_target", "ec_target_p1"). Undefined for a key nobody has named. */
export function settingWords(param: string): SettingWords | undefined {
  const ec = param.match(/^ec_target_(?:(veg|gen)_)?p([012])$/);
  if (ec) return withMode({ ...EC_WORDS[ec[2]], detail: EC_DETAILS[ec[2]] }, ec[1]);
  const dryback = param.match(/^(?:(vegetative|generative)_)?dryback_target$/);
  if (dryback) return withMode({ ...DRYBACK_WORDS, detail: DRYBACK_DETAIL }, dryback[1]);
  const key = param === "maximum_shot_duration" ? "max_shot_duration" : param;
  return WORDS[key] && { ...WORDS[key], ...(DETAILS[key] ? { detail: DETAILS[key] } : {}) };
}

/** The range the controller uses for each setting, by the engine's own name: crop-steering-engine
 * core.py `_PARAM_BOUNDS`, which setting-words.test.ts holds this to. Each takes at least what the
 * setting's box in Home Assistant takes. A value outside it is used as its nearest end, and CS-401
 * says so. */
export const CONTROLLER_RANGE: Record<string, readonly [number, number]> = {
  p1_target: [20, 100],
  p2_threshold: [10, 100],
  ec_target_p0: [0.5, 20],
  ec_target_p1: [0.5, 20],
  ec_target_p2: [0.5, 20],
  dryback_target: [2, 80],
  p3_emergency_floor: [10, 65],
  field_capacity: [40, 100],
  max_ec: [3, 20],
  watchdog_hours: [0, 12],
  p2_shot_size: [0.5, 30],
  p1_initial: [0.1, 20],
  p1_incr: [0, 10],
  p1_max_shots: [1, 40],
  p1_time_between_min: [1, 120],
  p2_time_between_min: [0, 120],
  p3_time_between_min: [0, 120],
  p0_max_wait_min: [5, 600],
  p3_emergency_shot: [0.1, 15],
  max_daily_volume: [0, 2000],
  additional_dryback: [1, 40],
  p1_additional_runoff: [0, 25],
};
/** Each setting's engine name, as the controller reads it into its parameters (controller.py
 * `_params`). The EC targets of both modes are the phase's one. */
export const ENGINE_NAME: Record<string, string> = {
  p1_target_vwc: "p1_target",
  p2_vwc_threshold: "p2_threshold",
  vegetative_dryback_target: "dryback_target",
  generative_dryback_target: "dryback_target",
  dryback_target: "dryback_target",
  p3_emergency_vwc_threshold: "p3_emergency_floor",
  field_capacity: "field_capacity",
  maximum_ec: "max_ec",
  watchdog_hours: "watchdog_hours",
  p2_shot_size: "p2_shot_size",
  p1_initial_shot_size: "p1_initial",
  p1_shot_size_increment: "p1_incr",
  p1_maximum_shots: "p1_max_shots",
  p1_time_between_shots: "p1_time_between_min",
  p2_time_between_shots: "p2_time_between_min",
  p3_time_between_shots: "p3_time_between_min",
  p0_maximum_wait_time: "p0_max_wait_min",
  p3_emergency_shot_size: "p3_emergency_shot",
  max_daily_volume: "max_daily_volume",
  p0_dryback_drop_percent: "additional_dryback",
  p1_additional_runoff: "p1_additional_runoff",
};

/** What a setting's box takes, and the narrower range the controller uses should it have one, for
 * the "?" beside the field. "1-900 min · step 15. The controller uses 5-600 min." */
export function limitsText(
  param: string,
  field: { min: number; max: number; step: number; unit: string },
): string {
  const unit = field.unit ? ` ${field.unit}` : "";
  const takes = `${field.min}-${field.max}${unit} · step ${field.step}`;
  const ec = param.match(/^ec_target_(?:(?:veg|gen)_)?p([012])$/);
  const range = CONTROLLER_RANGE[ec ? `ec_target_p${ec[1]}` : ENGINE_NAME[param]];
  if (!range) return takes;
  const low = Math.max(field.min, range[0]),
    high = Math.min(field.max, range[1]);
  const uses =
    low > field.min && high < field.max
      ? `${low}-${high}${unit}`
      : high < field.max
        ? `at most ${high}${unit}`
        : low > field.min
          ? `at least ${low}${unit}`
          : null;
  return uses ? `${takes}. The controller uses ${uses}.` : takes;
}
