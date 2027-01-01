# What's new

The dashboard's **What's new** window shows these to the first person who opens the dashboard after
an update: every release since the last one it showed there, newest first, at most five. A new
installation has nothing to catch up on and shows none. **Help → What's new** opens it again at
any time.

A change a grower would notice adds one line under `## Unreleased` at the top, in its own pull
request, and `scripts/release.py` dates them as the release. Write it for growers, not for the
people who build the system:

- **At most five short lines a release**, one for each change a grower would notice: what they can
  now do or see, in plain words, not how it was built.
- **No entity ids, error codes, file names, pull request numbers or code.** The release notes and
  the changelog keep the detail, and the window links to them.
- **Put the small things together** as one last line: `Bug fixes and improvements.` A release with
  nothing a grower would notice has only that line.
- Each line starts with `- `. The release command writes the heading,
  `## <version> - <release date, YYYY-MM-DD>`, and puts the small things last.

`tests/test_whats_new.py` checks the shape and the plain words, and that the newest section is the
version being released.

## Unreleased

- Shrunk download and install size, considerably.
- Made friendly-URL phase-control work as well as crop-steering.
- Fixed issue where if Home Assistant loses power during an irrigation event, but the pump/valve remained on, some circumstances could lead to that shot not stopping when Home Assistant came back.
- If the controller ever crashes, Home Assistant now starts it again.
- Bug fixes and improvements.

## 2.0.1 - 2026-12-31

- Bug fixes and improvements.

## 2.0.0 - 2026-12-31

- PHASE Control has a refined look across both light/dark modes, dropping the Dial for a traditional chart. The Overview now quickly summarises what your room is currently doing.
- Each zone has a page of its own, with a chart each for its moisture, its EC and its shots, improving readability.
- Save is in the same place on every page, at the bottom of the screen.
- Prefer your zones first? Switch on Open to zones in Settings, on each device you want it for.
- Stock tanks have moved to Feed → Reservoir, and the feed schedule to Feed → Recipes.

## 1.13.5 - 2026-12-21

- Bug fixes and improvements.

## 1.13.4 - 2026-12-21

- A leak warning no longer comes to your phone every hour. It comes again only if another shot does the same.
- Clear warning, on the phone's notification and on Feed → Reservoir, ends a leak warning when nothing is wrong.

## 1.13.3 - 2026-12-19

- Auto setpoints now spots maintenance shots running straight through a full zone, and lowers the trigger so they stop.

## 1.13.2 - 2026-12-19

- Every setting now works across the whole range its box takes, so a Maximum EC of 20 is used as 20, not 15.
- The notification about a setting outside its range now goes by itself once the setting is fixed.
- The export for an AI assistant now includes the notifications showing in Home Assistant.

## 1.13.1 - 2026-12-18

- A shot that takes almost nothing from the reservoir now sends a notification, because its water most likely didn't reach the plants.
- The leak check has Learn again on Feed → Reservoir, for when nothing is leaking but it keeps saying so.

## 1.13.0 - 2026-12-18

- In a room one valve waters, the status line now says when a zone has no moisture reading, and Coming up still shows the room's next shots.
- Phone notifications can be set to Urgent only, Everything or Off for the phones you choose in Settings, and urgent ones can ring through silent mode.
- Rescue shots and safety shots now send a notification, and the first in each zone reaches your phone straight away.

## 1.12.3 - 2026-12-13

- While Auto setpoints is on, the targets it sets are locked on Today's targets, with a note saying why, instead of quietly changing back.
- In a room one valve waters, every zone's card now shows the peak and trigger the room really waters by.

## 1.12.2 - 2026-12-13

- When a morning ramp reaches its target and the zone holds more water, Auto setpoints now raises the zone's peak.
- Insights can export a room as one file to give an AI assistant, with its settings, readings and log.
- The overnight dryback now counts from where the substrate settles after a shot, not its wettest reading, so a zone dries back as far as its target says.

## 1.12.1 - 2026-12-12

- Relearn peak now checks the peak it finds over two more ramp shots, so a probe the water reaches late can't set it far too low.
- A relearn's ramp shots now go in at full size, whatever the root-zone EC reads.
- Overnight, a dryback hold shot waits at most 2 hours for the probe to show the last one, so a slow probe no longer stops the night's hold shots.
- Bug fixes and improvements.

## 1.12.0 - 2026-12-10

- We found and fixed a bug in the relearn calculations that could set a zone's Peak target far too low. Relearn peak now learns from the next whole ramp.
- Additional runoff (%) on the P1 card keeps the morning ramp going past its peak until that much more water, as a share of the pot, has run through.
- The morning dryback now runs every day, not only with Auto setpoints on. It ends early, and the ramp starts, the moment a zone is under its rescue level.
- Dryback hold shots now wait for the probe to show the last one, an alert says when a probe doesn't, and zones on one valve keep their own line by day too.
- Overhauled tech debt and improved accuracy of tooltips and alerts. A new one says when the app and integration differ. On phones, Home Assistant’s menu is ☰.

## 1.11.1 - 2026-12-06

- The vitals notification can now be turned off for each room in Settings. Alerts still come when something needs you.
- Bug fixes and improvements.

## 1.11.0 - 2026-12-05

- Settings → Cards makes cards for your Home Assistant dashboards that show what's next in each room, when a reservoir needs refilling, and what needs you.

## 1.10.1 - 2026-12-01

- Auto setpoints now plans the afternoon dryback for a zone whose first morning shot fills it, instead of keeping that zone just under its peak all day.

## 1.10.0 - 2026-11-28

- Each zone in a room on one valve now dries back from its own peak, and the Overnight dryback card shows tonight's line from the day's real peak.
- Earlier today, on the Overview, has a Yesterday button, so the night's events can still be seen after lights-on.
- A reservoir too full to refill and too low for the next shot no longer stops watering. That shot gives what it can, then the refill runs.
- Auto setpoints shows when each zone's peak was last relearned.
- Bug fixes and improvements.

## 1.9.2 - 2026-11-23

- If the integration and the controller app are on different versions, Needs you now says which one to update.

## 1.9.1 - 2026-11-22

- A steady root-zone EC is no longer taken for a dead probe: it keeps steering, and its warning only comes when the probe really can't be read.

## 1.9.0 - 2026-11-21

- If two shots in a row drain far more from the tank than usual, watering now pauses and tells you; rescue shots still run. Tune it on the Reservoir page.

## 1.8.0 - 2026-11-21

- Installing this update may interrupt a refill that's running, but later ones won't: a refill now picks up where it left off after a restart or an update.
- Restarting or updating Home Assistant now switches your pumps, valves and dosers off first, so nothing keeps running while it's away.
- A zone's new Relearn peak forgets the peak it learned, for after a defoliation, a transplant or a moved probe.

## 1.7.0 - 2026-11-18

- If the reservoir's recirculation is left on, watering now waits and tells you, instead of pumping each shot straight back into the tank.
- The clock on the Overview turns a zone's ring red wherever watering was held back for something that needs you.

## 1.6.8 - 2026-11-10

- Bug fixes and improvements.

## 1.6.7 - 2026-11-10

- Bug fixes and improvements.

## 1.6.6 - 2026-11-08

- Bug fixes and improvements.

## 1.6.5 - 2026-11-05

- A zone waiting for a reservoir refill that's about to start now shows as waiting, not as needing attention.
- The estimated refill now shows all day for a room that only waters in the morning, not just before dawn.

## 1.6.4 - 2026-11-05

- A room whose probes read nothing now says so in amber, with when its next timer shot is, instead of saying all its zones are in band.
- When the reservoir is too low to water and nothing will refill it, the dashboard says watering is held and the Reservoir card turns orange.

## 1.6.3 - 2026-11-04

- In a room with one valve for every zone, a probe that reads the same for a while on a quiet night no longer makes the room's moisture jump.
- In a room with one valve for every zone, the day's peak no longer jumps when a probe drops out, so the dryback counts from the right number.
- A moisture reading that hasn't changed now says whether the probe is probably still working, and what to check when it reads 100%.

## 1.6.2 - 2026-11-03

- Rooms take turns to refill their reservoirs, so two refills no longer share the water supply and come out too strong.
- Rooms with their own water supply can refill at the same time: choose it in Settings, under Refills.

## 1.6.1 - 2026-11-02

- Each shot size now says when the root-zone EC makes it go in smaller or bigger than you set it, and why.
- Turn off EC shot sizing on Today to have shots go in at the size you set, whatever the root-zone EC reads.

## 1.6.0 - 2026-10-26

- See when your reservoir will need refilling, estimated from how fast it went down over the last day.
- A zone waiting for its reservoir to refill now shows as information, not as a critical alert.
- Help now shows which steering mode each stage of flower calls for, from the Athena Handbook.
- Bug fixes and improvements.

## 1.5.2 - 2026-10-24

- Automatic targets no longer pause when a probe feels the morning's water late: the ramp is judged once it is over.

## 1.5.1 - 2026-10-22

- Choose the order your rooms are listed in, in Settings, the same on every device.
- Setup now says which EC reading to pick for each zone, pore-water EC (pwEC), and lists those first.

## 1.5.0 - 2026-10-22

- Rooms where one valve waters every zone can now be set up: the zones keep their own readings and share every shot, phase and target.
- Mapping a sensor or renaming no longer needs watering off; a change that does is picked up within a minute, and watering waits for it.
- A room switched to Steering that isn't watering now says Steering · on hold, in amber, instead of plain Steering.
- Bug fixes and improvements.

## 1.4.0 - 2026-10-19

- Coming up lists every shot expected for the rest of the day, not just the next one, and agrees with each zone's card.
- The Overview's clock shows the next shot in its middle, labels lights-on and lights-off, and marks the shots still to come.
- With one zone across the page, its card adds today's peak, the dryback from it and the last shot.
- Bug fixes and improvements.

## 1.3.1 - 2026-10-17

- A room that is Watching only has a Start steering button right where it says it isn't watering.
- The Overview's zone cards fill the page: one zone across it, two side by side, three a row.
- Bug fixes and improvements.

## 1.3.0 - 2026-10-17

- A new look on every page, alike on a phone, a tablet and a computer: the room's day as a clock, what comes next, and a card for each zone.
- How a room runs is one choice, Steering, Watching only or Room off, and you can see at a glance whether it follows its schedule or Today's targets.
- Feed has a Recipes tab, Insights shows each zone's week, setting up a room asks less, and you can choose the room this device opens on.
- Today can switch EC stacking on and set the minimum P1 shots, and a zone paused by hand in Home Assistant can be resumed from its details.
- Bug fixes and improvements.

## 1.2.0 - 2026-10-16

- Each zone on the Overview has a ⋯ menu: move it to another phase, pause it, edit its strategy or open its details.
- Each percentage on Today and the Schedule is marked as a moisture reading or a share of something else.
- Saving Rooms & hardware lists only what you changed, not the whole room.
- Bug fixes and improvements.

## 1.1.1 - 2026-10-12

- Overnight shots now wait 10 minutes after the last one, so the water reaches the probe before the next. Change it with Time between P3 shots on the P3 card.
- Bug fixes and improvements.

## 1.1.0 - 2026-10-10

- Export your room’s targets from Today and import them into another room, or send them to someone.
- The Schedule page now explains how a schedule and Today’s targets take turns, and which one is in charge.
- When a pump or valve doesn’t switch off, the alert names it and says what it read, and its zones show as blocked.
- Bug fixes and improvements.

## 1.0.3 - 2026-10-09

- PHASE Steering is now PHASE Control, and Help says what PHASE stands for.

## 1.0.2 - 2026-10-09

- Crop Steering is now PHASE Steering, short for Precision Hydration And Steering Engine, with a new icon.

## 1.0.1 - 2026-10-08

- Unified naming of Irrigation Strategy and Feed Recipes.
- Feed EC now set per-recipe to allow for steering at lower EC rootzones, defaults to 3.0EC where not set.
- Bug fixes and improvements.

## 1.0.0 - 2026-10-05

- This is version 1.0, the first release for everyone.
- A new icon, a tank of water with a seedling in front of it: in the menu, in HACS and in Settings → Apps.
- Bug fixes and improvements.
