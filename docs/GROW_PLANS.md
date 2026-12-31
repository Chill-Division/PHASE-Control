# Steering and whole-grow planning

## What the two modes actually do

The controller reads each zone's steering mode and uses that mode's P3 dryback target and P0/P1/P2 EC targets. Switching vegetative/generative selects those targets. It does not automatically create a complete strategy or calculate suitable targets from your pot size.

The Schedule defines two explicit endpoints in each profile. The slider blends every configured parameter between them: 0 is the vegetative endpoint, 100 the generative endpoint, and 50 is halfway, rounded to each actual HA parameter's step. Profiles can differ in VWC targets, dryback, EC targets, shot sizes and other supported settings. These are operator-defined endpoints, not universal crop prescriptions. Existing installations seed endpoints from their current values, so identical endpoints intentionally produce no change until edited.

A more vegetative irrigation approach generally keeps water more available; generative approaches can use greater dryback and different root-zone EC. Appropriate values depend on substrate, cultivar, crop stage, climate and actual measurements. See Grodan's [crop steering introduction](https://www.grodan101.com/siteassets/downloads/grow-guide/chapter-3---introduction-to-crop-steering.pdf) and [precision irrigation guide](https://www.grodan101.com/siteassets/downloads/grow-guide/chapter-4---precision-irrigation.pdf). This software does not claim a yield or potency percentage from those inputs.

## Build a grow

1. Select the room, then **Strategy → Schedule**. The grid has a row for each zone and a bar for each week.
2. Type over any number to change its steering: 0 is vegetative, 100 generative. **Days** shows a bar a day, for exceptions. Changing one week or day leaves the ones around it as they were, and **Add a week** goes on from the last.
3. Pick a week to see it under the grid: its slider, the endpoint profile it uses, and each target at both ends and where the balance puts it. **Zone 1 started** (each zone has its own) sets the day the zone's grow began. **Edit the endpoints** opens both ends, and **Duplicate profile** makes a copy for a zone that needs different bounds. A shared profile affects every week that uses it.
4. Look at the chart of the day those targets make. The same date, zone and parameters drive the chart and the water estimates. **Check it first** shows how an unchanged schedule would run.
5. **Save**, on the band at the foot of the screen, resolves any problems first and keeps the schedule in HA. **Export** downloads it as a file, for a backup or another room.
6. After adding or archiving zones in Rooms & hardware, press **Match the room's zones** while the schedule isn't armed. It keeps the schedules of the zones still there, takes out archived ones and starts new ones from their current settings. Export the schedule first if you need the ones it takes out, then save it. Setup refuses to add or archive zones, or to archive the room, while its schedule is armed or running, so disarm it first.
7. **Arm schedule** once the controller reports support. It takes over at the next local lights-on after arming, by the room's lights-on hour at that time. An active schedule must be disarmed before editing. Disarming a running one hands its zones back to the targets set on **Today** at the next lights-on, and one that has not started yet stops at once.

### The schedule and Today

Today's targets run the room until an armed schedule takes over, at the first lights-on after it is armed. While it runs, it takes precedence. For every zone it manages, the controller uses the schedule's targets for the day and its steering balance instead of Today's targets and steering mode, Today shows them read-only, and Auto setpoints pauses. The schedule never changes Today's targets. They are kept as they are, and run again from the first lights-on after it is disarmed. Changes made on Today never reach the schedule either. A new schedule copies Today's targets once, when it is first made.

A schedule sets the zones' moisture levels, shot sizes, dryback, rescue level, EC targets and daily limits. Lights hours, P0's additional dryback, P1's additional runoff and the time between P2 shots stay as set on Today. The Schedule page's heading says which of four states it is in: Not armed, Armed, Running or Disarming.

Each new day is applied at lights-on. If it cannot be applied then (Home Assistant restarting, the controller's heartbeat or a probe a few minutes late), the schedule keeps the previous day's targets and applies the day at the first minute it can. Settings → Repairs shows *has not moved on to today* with the reason meanwhile.

The calendar supports grow days 1-366 per zone, distinct start dates and complete contiguous schedule ranges. Missing/finished/invalid schedules are visible and hold managed zones rather than inventing targets. A hold stops the strategy's steering, never the zone's water safety: the P3 emergency shot, the lights-on watchdog and a dead probe's timed schedule still water a held zone, and Repairs shows *holding irrigation* with the reason. Each room stores its strategy in HA persistent storage with optimistic revision checks. Restart recovery uses the stored strategy and controller latch.

## Read the charts of the day

- **Moisture:** percent substrate water content, on a chart of its own. The P1 target, P2 trigger and P3 rescue level come from the selected profile at that balance.
- **EC:** root-zone conductivity in mS/cm, on the chart under it. The P0/P1/P2 references are distinct from the supply tank's feed EC. There is no independent scheduled P3 EC target: overnight, the dashed EC line goes from the last daytime reference to the next morning's. It is not a predicted salt response.
- **Morning dryback:** relative to the peak. Formula: (peak − current VWC) / peak × 100. A peak of 60% and a dryback target of 10% gives a 54% VWC reference, a drop of six percentage points.
- **Phase windows:** show configured wait/shot timing where supplied. Approximate layout windows are explained beneath the chart when a parameter is missing. Actual phase transitions depend on sensor conditions.
- **The day, phase by phase:** the VWC line is drawn the way the controller runs the day. P0 keeps drying after lights-on, P1 climbs one step per shot, P2 fires a shot each time VWC falls to its threshold, and P3 dries down to the dryback target and is held there until the next lights-on. Shot timing comes from a dry-down rate: the zone's own measured rate on **Today**, a stated nominal rate (2 points an hour with lights on, 1 with lights off) where no zone history is available, as on **Schedule**. The P3 emergency floor stays a separate line. If a P2 threshold sits far under the P1 target, few or no P2 shots project, and the graph says why and names the threshold that would give them.
- **Shot size on the chart:** each riser assumes the whole shot is retained unless the zone has a learned gain. Drainage and actual substrate response can differ. Point at a riser for its time and size.

Change a slider, a profile value or a ring on the chart and the preview updates at once. A ring edits the profile's endpoints, so check which other weeks use that profile. Editing the chart does not write irrigation hardware.

This is a projection from setpoints and a dry-down rate. It does not predict uptake, runoff or salt balance, and the engine fires on the probe, not on these times. **Insights → Zone** plots the chosen zone's recorded VWC and EC using HA Recorder data, each on its own scale, with missing data left as a gap.

## See changes while editing Today's targets

Open **Strategy → Today** and select a zone. The day the targets make is drawn above the settings, which go down the page phase by phase. The day as saved stays in grey beside the draft in orange, so changing a target moves its line at once and leaves the saved one to compare. Changing a mode uses that mode's dryback and EC values. A shared room value is used only when the controller has no zone-specific value.

Edits on the chart and in the fields share one draft. Invalid fields remain visibly invalid. They do not become zero or silently fall back to a different room. **Save**, on the band at the foot of the screen, still controls when values reach Home Assistant. When a schedule owns the room, Today shows its effective targets read-only and hides the ones set by hand. Use Schedule to edit dated targets.

## Compare a run with targets or a previous run

Use **Compare runs** for recorded VWC/EC history over a day, week, month, a run so far, or a selected date range. Register each run's name and start/end dates. The run record preserves zone identity, mapped sensors and a timestamped reference configuration. Previous runs align by elapsed grow age so a partial current run is not compared with a complete previous run.

Targets are reference lines, not a claim that those values were used historically. Adding an older run today captures today's reference configuration unless an existing saved reference is available. Historical readings remain limited by Home Assistant Recorder retention. Missing periods stay missing. This view does not change irrigation, arm a strategy or fabricate earlier data.

## Pot and dripper sizing

Nominal shot volume = substrate L/plant × plants × shot percent / 100.

Nominal flow = plants × drippers/plant × L/hour/dripper / 3600.

Estimated duration = shot litres / flow litres/second, before the controller's explicit duration cap. Plant count cancels in duration for uniform per-plant irrigation but still determines total water volume. Actual catch tests, hydraulic pressure and sensor calibration remain necessary.

Effective water per plant (mL) = effective runtime seconds × drippers per plant × L/hour per dripper ÷ 3600 × 1000.

Effective zone water (L) = water per plant (mL) × plants ÷ 1000.

For 42 plants with one 4 L/hour dripper each, 120 seconds is about **133 mL/plant and 5.6 L/zone**. A 60-second duration limit gives about **67 mL/plant and 2.8 L/zone**. The UI shows the requested and effective run time separately. Daily recorded water uses controller estimates; average per plant assumes equal distribution. These values do not measure crop uptake, runoff or unequal emitters.

The P1 maximum-shot budget is conditional. P2 maintenance and P3 hold and emergency shots depend on sensor feedback, so a guaranteed whole-day total cannot be inferred from target values alone. Shot accounting uses the effective duration, after caps and minimum timing.

**Insights → Zone** shows whether every probe is reading and how old its last reading is, and **Insights → Water** has a shot calculator. These tools expose assumptions instead of claiming to tune a crop automatically.

## Current boundaries

For reusable copies of your own schedules, use the **Library** on **Strategy → Schedule**. It stores named copies in the current browser and room, exports and imports them, and loads one only into the schedule on the page while keeping the current zone start dates. See the [library guide and reference sources](RECIPE_LIBRARY.md).

Strategies steer irrigation targets, not environmental equipment. Nutrient dosing follows its own feed schedule, on **Feed → Recipes**.
