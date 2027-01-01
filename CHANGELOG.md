# Changelog

All notable changes to PHASE Control (Crop Steering before 1.0.2, PHASE Steering in 1.0.2) will be
documented in this file.

**Two views per release.** Each version leads with what changed and why it matters, written so
anyone can follow it without knowing the internals, followed by **🔧 Technical notes**, the entity-
and code-level detail for developers and AI agents working on the repo.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

- The sensor that says the controller is running is now called `controller_heartbeat`. Its old name,
  `ai_heartbeat`, said AI, and nothing in PHASE Control is. If you use it on your own dashboards or in
  your automations, the old name carries on working. Once you've moved over, **Keep the heartbeat's old
  name** in the controller app's Configuration drops it. A new system never has it.

### 🔧 Technical notes

- Controller: `_post_heartbeat` posts `sensor.crop_steering_<room>controller_heartbeat`. Under the old
  name it posts everything for an integration up to 2.1.0, which the room's descriptor shows by not
  naming the `heartbeat` it reads. A system that has run the app before gets a small copy there (the
  state, `last_beat` and `renamed_to`), which is all a copied card reads. `/data/heartbeat_name` says
  which kind of system it is, and the option `old_heartbeat_name` overrides it. Where nothing posts the
  old name any more, its last state is taken away.
- Integration and dashboard: a room's heartbeat is read under whichever name was heard from last
  (`heartbeat.py`, `heartbeatOf`), so the halves can be updated in either order, or put back. Cards
  copied from now on read the new name.

## [2.1.0] - 2027-01-01

Integration and controller **2.1.0**.

- Shrunk download and install size, considerably. An update is a 0.8 MB download instead of 5.2 MB,
  and takes 1.3 MB on your system instead of 2.2 MB. The controller app is a quarter smaller too,
  and the dashboard opens faster on a slow connection.
- Made friendly-URL phase-control work as well as crop-steering. If you had moved or hidden PHASE
  Control in the sidebar, you'll need to do that once more.
- Fixed issue where if Home Assistant loses power during an irrigation event, but the pump/valve
  remained on, some circumstances could lead to that shot not stopping when Home Assistant came
  back.
- If the controller ever crashes, Home Assistant now starts it again. PHASE Controller switches its
  own Watchdog on, once, so one you switch off afterwards stays off.
- Updating or restarting the controller in the middle of a shot no longer loses count of its water.
- A fault in one room no longer stops the others from being watered, and a notification says which
  room it is.
- Less goes into Home Assistant's database, so it and your backups stay smaller.
- On a new system, PHASE Control now offers its controller app. The Overview has a button that opens
  it in Settings → Apps, where Home Assistant adds its repository with one tap, so there is no
  address to type.
- Setup can be started again after one that was left unfinished. It was refused as already being
  configured until Home Assistant restarted.
- PHASE Control's devices say they are made by Chill Division, in setup and under Devices.

### 🔧 Technical notes

- Integration: `setup_panel.py` registers the dashboard at `phase-control` (`PANEL`).
  `crop-steering` (`OLD_PANEL`) stays registered, out of the sidebar, and `www/panel.js` goes on from
  it to the new address (`moved_to` in its config) in the same place in the browser's history.
- Integration: a dashboard somebody already has at `/phase-control`, the address Home Assistant gives
  one titled PHASE Control, keeps it. Ours then stays at `/crop-steering`, in the sidebar.
  `setup_panel.address` gives phone notifications the address in use, and `dashboardAddress` the
  Needs you card's link.
- Releases: `hacs.json` has `zip_release`, so the Marketplace installs `crop_steering.zip` from the
  release, not GitHub's archive of the repository. GitHub counts that one, so the number of
  downloads the Marketplace shows now goes up with installs and updates, from nothing at each
  release. `scripts/release.py` packs it from the release commit before anything is pushed, and `gh
  release create` keeps the release a draft until it is uploaded. The Release packaging workflow,
  whose zip nothing installed from, is gone.
- Releases: each version installs the way its own `hacs.json` says, so going back to 2.0.1 or older
  works as before. `main` is no longer offered as a version (`hide_default_branch`), since a branch
  has no zip.
- Controller: `with_plumbing` keeps a pump or main line that isn't mapped as None. The integration
  publishes it as "", so a shot's record was saved with "" in it, and after a restart
  `_inflight_record` took the record for a damaged one. A record already saved that way is read now.
- Controller: `_line_in_use` no longer takes two rooms with no main line for one line. An interrupted
  shot's pump was left on while a valve was open in the other room.
- Controller: what a shot or a refill is about to open, and a hardware hold, are on the disk before the
  controller goes on (`_save_state(to_disk=True)`). Home Assistant OS holds a save for up to 30 seconds,
  so a power cut early in a shot lost the shot's record. No other save waits for the disk.
- Controller: an error nothing expects in one room's pass stays in that room (`_room_pass`). It used to
  end the whole pass, so every room after that one was skipped, each minute, with one line in the log.
  The log now has the traceback, and after three in a row CS-208 (urgent) names the room and the error.
  No value Home Assistant stores is known to cause one.
- Docs: CS-208 in `docs/error-codes.json` and `docs/ERROR_CODES.md` (the dashboard's Help, rebuilt).
- App: built on `ghcr.io/home-assistant/base:3.24` with Alpine's own Python 3.14, requests and nginx. It
  was on Python 3.12 and Alpine 3.20, whose security fixes ended in April 2026. The base is named in the
  `Dockerfile`, as the Supervisor is dropping `build.yaml`.
- CI: the app's image is built, tested and tried on amd64 and aarch64 (`scripts/try_app_image.py`).
- App: asked to stop, the controller has up to 30 seconds to finish, not 3 (`S6_CMD_RECEIVE_SIGNALS` in
  the `Dockerfile`, and `timeout` in `config.yaml`). In the middle of a shot, a room with a pump and a
  slow plug was killed once both were switched off and before the shot was counted, so the zone was
  given it again.
- Controller: at its first start it reads its own page from the Supervisor (`/addons/self/info`) and
  switches `watchdog` on if it is off (`_watchdog_on`). A mark in `/data` keeps it from ever doing so
  again. Every app may do this with the token it has, so its permissions are unchanged.
- Integration: what each probe reads (`probes`, `combined`, `method`, `mapped`) stays on the zones'
  moisture and EC sensors but is no longer recorded, nor are the strategy plan's `updated_at` and
  `valid_until`. Their states are, as before.
- Controller: `zone_N_auto_setpoints`, `app_status` and `batch_status` are written when something in them
  changes, not every minute for a newer `updated` (`ha_set_changed`). `updated` is now when they last
  changed.
- Controller: the activity feed lists a hold once, when it starts. Listed every minute, a dry zone in a
  room on Watching only filled all of it within the hour.
- Integration: the dashboard's page is shipped gzipped, as `www/dashboard.html.gz` alone, and
  `dashboard_page.py` serves it. Home Assistant sends a file as it is, so a browser was sent 1.43 MB and
  is now sent 0.52 MB. What can't take gzip still gets the page, unpacked as it is asked for.
- Docs: PHASE Control is in the Marketplace, so the install steps are a search there. The README's
  buttons open its page in the Marketplace (`marketplace_repository`) and the controller app's page
  (`supervisor_app`), where one tap adds the app's repository. `hacs.json` no longer names a minimum
  version that nothing reads.
- Dashboard: `controllerAppMissing` (`lib/controller-app.ts`) tells a system without the controller app
  from a controller that has only just started, by the update entities Home Assistant has for the
  Supervisor and each app. The Overview's band then opens the app's page (`supervisor_app`) for an
  administrator, and the first-run tour waits until the app is there. Before the first answer from Home
  Assistant the band says it is reading the rooms, not that no room is being watered.
- Integration: a room's setup takes over from one left unfinished for the same room
  (`ConfigFlow._claim`). Home Assistant shows no way back to those.
- Integration: CS-602 (engine not running) goes at the controller's first heartbeat, not at the next
  check, up to five minutes later. Its words say where the controller app is installed from.
- Integration: the devices' manufacturer is `MANUFACTURER` in `const.py`. It was "Home Assistant
  Community", written out in every platform.

## [2.0.1] - 2026-12-31

Integration and controller **2.0.1**.

- A room with a pump but no reservoir now says so on the Overview. Its last number was a dash with "Not
  mapped" beside it, and nothing said what wasn't.
- The time over the Overview's zones no longer covers half of "Lights off". From an hour before the
  lights go off until an hour after, only its last letters showed.

### 🔧 Technical notes

- Dashboard: `ReservoirStat` no longer counts the room pump as a reservoir, and `noLevelWords` names
  what is missing where there is no level to show.
- Dashboard: `lightsLabels` places both labels clear of the pill at now, or leaves one out.

## [2.0.0] - 2026-12-31

Integration and controller **2.0.0**.

- PHASE Control has a refined look across both light/dark modes, dropping the Dial for a traditional
  chart. The Overview now quickly summarises what your room is currently doing.
- Each zone has a page of its own, with a chart each for its moisture, its EC and its shots,
  improving readability.
- Save is in the same place on every page, at the bottom of the screen.
- Prefer your zones first? Switch on Open to zones in Settings, on each device you want it for.
- Stock tanks have moved to Feed → Reservoir, and the feed schedule to Feed → Recipes.

### 🔧 Technical notes

- Dashboard: the look is the Chill Division brand guide's, so it is the same on every box. Its
  colours, type sizes, corners and spacing are variables on `:root` in `styles.css`, with shared
  classes for the parts pages are made of (`page`, `sec`, `card`, `stats`, `rows`, `callout`, `pill`,
  `segmented`, `data-table`, `dialog-footer` and others).
  `workspace.css` and each page's own overrides are gone. The charts are drawn here now, so `recharts`
  is out of the bundle, which is 1,400 KiB, from 1,857.
- `lib/ha-theme.ts` reads two of Home Assistant's variables, `--primary-background-color` (light or
  dark) and `--primary-color` (the accent), and works out the accent's shades for small text and the
  band so they read at 4.5 to 1 or better. Its card, text, border, input, sidebar and shadow colours
  are no longer copied in.
- The Overview is a band that says what the room is doing, what needs someone, four numbers and a row
  a zone. Steering, Watching only and Room off are behind **Change** on the band.
- The menu runs across the top on a tablet and a computer, with the rooms as chips under it. **☰** at
  the start of the top bar opens Home Assistant's own menu on any screen, and a button at its end
  switches between light and dark. A phone keeps its five tabs.
- The Schedule is a grid to type over, a bar a week or a day for each zone.
- Rooms & hardware has a list to work down before a room waters. The test shot and the test refill,
  which were at the foot of the page, are steps in it. Its ticks are kept on that device.
- A band at the foot of the window (`DraftBand`) holds Discard and then Save wherever something isn't
  saved, and arming a schedule. Dialogs have Cancel and then the main button.
- Cards in PHASE Control's look have the new colours. One already on a dashboard keeps the look it was
  copied with until it is copied again from Settings → Cards.
- New parts: `RoomBand` and `RoomStats`, `ZoneRows`, `ZoneCharts`, `DayLists`, `DraftBand`, `GrowGrid`,
  `ScheduleWeek`, `EndpointEditor`, `NextBatch`, `LevelChart`, `StockTanks`, `FeedRecipe`,
  `FeedSchedule`, `FeedSetup`, `MappingPicker`, `SettingRow`, `SetupGroup`, `HelpTip` and `PageHead`.
  Gone: `DayDial`, `TankStatus`, `TankLevelChart`, `PlanCellContext`, the zone sheet and the Stock
  tanks page. `ReviewDialog` still lists every write before it is made and reads each one back.
- Page addresses are as they were. `#/stock` opens Reservoir, and a zone's page is `#/zone`.
- The controller's notifications, the Repairs cards and the error codes name each page by where it is
  now (**Strategy → Today**, **Feed → Reservoir**, **Settings → Rooms & hardware**).
- No entity, service, stored setting or watering rule changes, so the integration and the controller
  update in place as before.
- The demo's readings, phases, counters and shots follow the clock and agree with one another, and a
  room switched off or refilling ends its running shot.
- The browser checks find things by what a person sees, share `scripts/shell.mjs`, and start each
  check from a fresh demo. `verify-dashboard.mjs` runs at 12:30 of the demo's day unless `AT` says
  another hour, and `ONLY` runs some of its checks. `scripts/screenshots.mjs` takes the pictures the
  README and the docs show, which the checks used to.
- Open to zones is kept in the browser (`phase-open-to-zones`), as the theme is.
- While a zone is being watered, its next shot is the one after. The forecast went by the probe's
  reading, which takes a while to show the water going in, so until then it expected the same shot
  again within minutes. `projectFrom` takes the shot that is running (`running`, its size and how far
  the reading has risen since it began), and `controllerShot` leaves out what the controller said
  before that shot.
- A room that is switched off or Watching only no longer says when its reservoir will refill. Nothing
  draws on it then, and the controller doesn't refill it. `useRefillBy` gives no estimate while
  `roomMode` is off or watching, and `reservoirText` says why.
- `recharts` and `class-variance-authority` are dropped from `package.json`. Nothing uses them.
- The dashboard is set in Inter, whichever font the Home Assistant theme names.
  `@fontsource-variable/inter` replaces `@fontsource-variable/roboto`. Its Latin and extended Latin
  files are in the bundle, which grows by about 120 KB, and its licence with them. `--ha-native-font`
  is gone, and Home Assistant's own fonts are no longer copied into the page.

## [1.13.5] - 2026-12-21

Integration and controller **1.13.5**.

- **The notices after Clear warning, Learn again and Relearn peak say what was asked for.** Once
  Clear warning was pressed its box went, and the notice left in its place began "Asked for at
  21:07" without saying what was asked for. Each now starts with it, as in "Asked at 21:07 to clear
  the leak warning (CS-708)".

### 🔧 Technical notes

- Dashboard: the answers of `ClearLeakWarning`, `RelearnLeakCheck` and `RelearnPeak` start with
  what was asked for. Clear warning's names the warning that stood when it was pressed, CS-708 or
  CS-710, and Relearn peak's names the zone. `verify-dashboard.mjs` reads Learn again's.

## [1.13.4] - 2026-12-21

Integration and controller **1.13.4**.

- **A leak check warning no longer comes to the phone every hour, and it can be cleared.** A shot
  that took far more from the reservoir than usual (CS-708), or almost nothing (CS-710), stands
  until the next shot is judged. Both are urgent, so each came again every hour, and through a
  dryback with no shot due nothing could change in that time. On 21 Dec a grow's CS-708 came again
  every hour, at 15:40 and still at 18:40, and nothing was leaking. Now each comes again only when
  another shot does the same, at most hourly. The hold after a second leaky shot (CS-709) still
  comes every hour while it holds.
- **Clear warning** ends the warning when nothing is wrong. It is on the warning's notification on
  the phone and under Feed → Reservoir → Leak check, and each room's Clear Leak Warning button in
  Home Assistant does the same. The check keeps what it has learned, so the next shot is judged as
  before. Until now only Learn again ended a warning early, and that forgets what the check learned.
  A leak hold doesn't end with it.

### 🔧 Technical notes

- Integration: `button.crop_steering_<prefix>clear_leak_warning` ("Clear Leak Warning", on the
  room's device), and `feed_clear_warning`, which presses it for the dashboard, for administrators
  only as `feed_relearn` is. `phone_push` takes `press`, a room's Clear Leak Warning, and gives the
  push a Clear warning button (`actions`, with the action `phase_press:<entity id>`). The
  integration listens for the Home Assistant app's `mobile_app_notification_action` and presses
  that button with the tap's context, so the controller can name who cleared the warning. Nothing
  but a room's Clear Leak Warning can be pressed this way. The published phone settings carry
  `press: true`.
- Controller: `PHONE_SHOT_CODES` (CS-708, CS-710) get no reminder from `_phone_tick`
  (`_phone_due(..., timed=True)`). One comes again only when it is raised again, at most every
  `PHONE_REMIND_MIN`. Its problem stays open while `_phone_cause` holds, so the phone's copy still
  goes when the warning ends. `_draw_clear` acts on a new press of Clear Leak Warning. `leaky` and
  `dry` go to 0, `leak_<slug>` and `dry_<slug>` come down with their phone copies, and the usual
  stays. A leak hold stays too. The press is kept as `draw_cleared` in the batch record, and one
  first seen more than `RELEARN_REQUEST_S` late is noted, not acted on. A state file from before it
  loads with none. `_phone_press` gives the pushes of CS-708 and CS-710 the room's button when the
  published settings say `press`, and CS-708's message says where Clear warning is.
  `batch_status` gains `leak_warning` (`leaky`, `dry` or null).
- Dashboard: `ClearLeakWarning` on the Reservoir page's Leak check, shown while `leak_warning` is
  set. The catalogue's CS-708 and CS-710 give Clear warning, and its intro says the two come again
  only with another shot.
- Tests: every leg of the Real Home Assistant job, and `requirements-test-ha.txt`, hold habluetooth
  at 9.0.0. Both plugins patch `habluetooth.util.recover_adapter` before every test, and
  habluetooth 10.0.0 no longer has it there, so from 21 Dec every test failed at setup.

## [1.13.3] - 2026-12-19

Integration and controller **1.13.3**.

- **Maintenance shots no longer go in back to back when a zone can't stay over its trigger.** By day
  Auto setpoints puts the maintenance trigger one maintenance shot under the zone's learned peak, so
  each shot tops it back up. The peak is read 20 minutes after the ramp's last shot, and a probe
  still draining then gives a peak over where the zone settles. On 19 Dec a grow's peak went from
  87.8% to 88.8% that way, and its trigger from 84.3% to 85.5%. Its reading settled at 84-86% from
  10:06 and fell back under the trigger within minutes of each shot, so a 3% maintenance shot went
  in every 6.5 minutes, 34 by 13:56. Now two maintenance shots in a row that keep nothing near the
  peak show where the zone settles. The trigger then stays one maintenance shot under that level,
  from day to day, until Relearn peak. On that grow's readings it would have gone to 82.3% after the
  third shot. Shots that keep nothing further under the trigger still go in, because a plant
  drinking them as fast as they go in, or a probe the water reaches late, reads the same.

### 🔧 Technical notes

- Controller: `auto_setpoints._top_up` counts maintenance shots (`pending["p2"]`) whose retained
  rise is flat (`_flat`), read no more than `CEILING_NEAR_PTS` (3) under the trigger the peak gives
  (`peak - _band`) when fired and when settled. Two in a row (`CEILING_SHOTS`) set `settles`, the
  highest reading they settled at, when that is lower than before. `wanted` caps the maintenance trigger at
  `settles - _band`, and a lower one, as after the planned stop, stays as it is. The rescue ladder
  still applies after it. `settles` is kept with the zone's learned state, cleared by `relearn` and
  published as the `settles` attribute of `sensor.crop_steering_<prefix>zone_N_auto_setpoints`.
  `top_ups` holds the count and starts again each grow day. A state file from before them loads
  with neither, as `tests/test_state_migration.py` now expects. `_say_settles` logs where the zone
  settles when it is learned.
- Dashboard: `parseAutoSetpoints` reads `settles`, and the export for an AI assistant gives it in
  each zone's Auto setpoints table as "Settles once drained". The export's brief says how the
  trigger follows it.
- Docs: the maintenance trigger and Relearn peak in `docs/HOW_IT_WORKS.md`, and the attribute in
  `docs/ENTITIES.md`.

## [1.13.2] - 2026-12-19

Integration and controller **1.13.2**.

- **Every setting now works across the whole range its box takes.** Some settings' boxes took
  values the controller didn't use. A value past the controller's own range ran as its nearest end,
  and a notification (CS-401) said so. On 18 Dec a grow's Maximum EC took 20 and ran as 15. The
  controller now uses each of these as set, across the whole of its box:
  - Maximum EC up to 20 mS/cm.
  - The EC targets up to 15 mS/cm in vegetative and 20 in generative.
  - The P3 dryback targets up to 80% in vegetative and 70% in generative.
  - Latest first shot up to 600 minutes.
  - First P1 shot from 0.1% up to 20%, and Each P1 shot adds up to 10%.
  - Maintenance shot size up to 30%, and Rescue shot size from 0.1%.
  - The daily water limit from 0 L.

  A value that ran as the old range's end now runs as set, so check any setting CS-401 has been
  reporting. Maximum EC's box now starts at 3 mS/cm instead of 1, where the controller's range
  starts. Set under the feed's EC, it would hold every shot, rescue and watchdog included, while
  the substrate EC sat between the two.
- **The notification about a setting outside its range now goes by itself.** CS-401 came back
  every 30 minutes while a setting was outside the range the controller uses, and stayed up after
  the setting was fixed until someone dismissed it. It now goes within a minute of the setting
  being back in range, from the phones too. Any that an earlier version left up go within a minute
  of the update.
- **The export for an AI assistant lists the notifications up now.** Its Notifications now section
  held only the dashboard's own notices, so a grow's export on 18 Dec said "None." while CS-401 had
  been up since 11:59. It now lists the controller's notifications showing in Home Assistant, for
  the room and for the controller as a whole, each with when it was last raised. The dashboard's
  notices follow. The log in it now leaves out the alerts of the controller's other rooms, as it
  already left out their other lines.

### 🔧 Technical notes

- Engine: `_PARAM_BOUNDS` takes at least each setting's Home Assistant range, so `validate_params`
  never clips a value its setting accepts. `ec_target_p0` to `_p2` go to 0.5-20, `dryback_target`
  to 2-80, `max_ec` to 3-20, `p2_shot_size` to 0.5-30, `p1_initial` to 0.1-20, `p1_incr` to 0-10,
  `p0_max_wait_min` to 5-600, `p3_emergency_shot` to 0.1-15 and `max_daily_volume` to 0-2000. The
  app's vendored copy matches.
- Integration: `maximum_ec`, room and zone, starts at 3 instead of 1. A value saved under 3 still
  loads, runs as 3 and raises CS-401. Grow plans' `ENGINE_BOUNDS` follow the engine.
- Controller: Auto setpoints' `BOUNDS` follow the engine. CS-401's words no longer say a setting
  takes more than the engine does.
- Controller: `_range_alerts` takes CS-401 down at the first pass that finds its setting back in
  range, with its phone copy. Each zone's state keeps the settings whose notification may be up
  (`range_alerts`), so one raised before a restart comes down too. A state file without the list,
  or a new zone, takes down every setting's notification once, which clears any that an earlier
  version left up. A call Home Assistant doesn't take leaves the rest for the next pass.
- Dashboard: `CONTROLLER_RANGE` in `setting-words.ts` and `coreWaterBounds` in `water-delivery.ts`
  follow the engine, so no setting's "?" says the controller uses less than its box takes, and the
  water estimates use each value as set. The demo's Maximum EC starts at 3.
- Dashboard: `collectExport` reads Home Assistant's notifications over its websocket
  (`persistent_notification/get`, open to any signed-in user). `phaseNotifications` keeps the
  controller's (`f2_` ids), newest first, without the vitals summary or those about another room.
  `logLines` leaves out another room's `ALERT` lines. Outside Home Assistant, or in the demo, the
  export says the notifications couldn't be read, and why.
- `tests_ha/test_setting_ranges.py` sets each of a zone's settings to either end of its box, in
  both steering modes, and checks the real controller raises no CS-401.
- Docs: CS-401 in `docs/error-codes.json` and `docs/ERROR_CODES.md`, which now lists it with the
  codes the controller withdraws, Maximum EC and the engine ranges in `docs/ENTITIES.md`, and what
  the export holds in `docs/USER_GUIDE.md`.

## [1.13.1] - 2026-12-18

Integration and controller **1.13.1**.

- **Shots that gave no water no longer teach the leak check, and say so.** The leak check learns how
  far each room's shots usually take its reservoir down, from every shot that isn't a leak. On 17
  Dec a grow's reservoir ran dry during the morning ramp, and the 13 ramp shots after its refill
  gave no water, most likely because the pump had lost its prime. The level didn't move and every
  probe kept drying, but each of those shots counted as normal, until the check had learned that the
  grow's shots take a sixth of what they do. The next two normal shots then read as a leak, and
  watering was held that afternoon and again the next morning. A shot that takes a third of the
  usual or less now teaches nothing. One that falls well short raises a notification (CS-710), so a
  pump that has lost its prime is caught at its first dry shot. It is urgent, so it reaches a phone
  set to Urgent only.
- **The leak check can learn again.** Feed → Reservoir → Leak check has Learn again, for when
  nothing is leaking but the check keeps saying so. The check forgets what the room's shots take and
  learns it again from the next three shots, and a leak hold ends with it. The room's new Relearn
  Leak Check button in Home Assistant does the same. On updating, a room whose leak check had
  learned that its shots take under half a litre from the reservoir for each litre they give learns
  again by itself, and a leak hold ends with it.

### 🔧 Technical notes

- Controller: `_draw_judge` reads a shot that took `DRY_SHARE` (a third) of the usual or less again
  a pass later, as it does a leaky one, and judges it on the emptier of the two readings. A shot
  still that low teaches nothing. It is dry (`_dry_shot`, CS-710, counted in the batch's `dry`) when
  it is also the leak margin short of the usual, the margin a leak must be over it (Leak litres, 10
  L by default, and `LEAK_NOISE_PCT`). Within the margin, a small shot on a level that wobbles,
  nothing says so. A dry shot holds nothing and ends a run of leaky shots (CS-708), and a leaky or
  normal shot ends the dry warning. `_phone_cause` reminds CS-710 hourly while `dry` is set, and
  CS-710 joins `URGENT_CODES`. `_draw_relearn` acts on a new press of
  `button.crop_steering_<prefix>relearn_leak_check`, kept as `draw_relearned`, and notes one first
  seen more than `RELEARN_REQUEST_S` (30 minutes) after it was made without acting on it.
  `_draw_plausible` runs once for each batch record (`draw_checked`). It forgets a usual under
  `DRAW_PLAUSIBLE_L` (0.5) litres from the reservoir for each litre of shots, where a refill's
  `litres_per_pct` can judge it. Both forget through `_draw_forget`, which clears `draw_pct_per_l`,
  `draw_n`, `leaky`, `dry` and `leak_hold` and takes CS-708, CS-709 and CS-710 down from Home
  Assistant and the phones. The CS-709 notification and the leak hold's Needs you words
  (`cards.LEAK_WORDS`) point to Learn again. `restore_batch` reads the three new fields with their
  defaults, so an old state file loads.
- Integration: `button.py` adds the room's Relearn Leak Check
  (`button.crop_steering_<prefix>relearn_leak_check`, on the room's device), and `feed_api.py` adds
  `feed_relearn`, which needs an administrator and presses it. `tests_ha/test_leak_check.py` proves
  the press reaches the real controller in a real Home Assistant.
- Dashboard: `relearn-leak-check.tsx` is the leak check's Learn again, with a confirm that says what
  the check forgets, and when the button was last pressed (`leakRelearnedAt` in `feed-status.ts`).
  The leak check's words, its held message, the leak hold's Needs you words and Leak litres' help
  say what a dry shot is and where Learn again is. The demo's `feed_relearn` forgets the usual and
  the hold as the controller would. Help lists CS-710 as Urgent.
- Docs: CS-710 is in `docs/error-codes.json` and `docs/ERROR_CODES.md`, and CS-708's and CS-709's
  fixes give Learn again. `docs/USER_GUIDE.md` and `docs/ENTITIES.md` say what Learn again and the
  button do.

## [1.13.0] - 2026-12-18

Integration and controller **1.13.0**.

- **On one valve, a zone with no moisture reading is said, and Coming up keeps the room's shots.**
  One valve waters every zone in the room, and a zone whose own probe stops reading is left out of
  the room's reading while the others steer it. The room's status line still said "all zones in
  band", and Coming up and the Today clock showed nothing ahead, because they followed the first
  zone, the one without a reading. In one room the first zone's probe stuck at 100% for hours while
  four maintenance shots went in on the second zone's reading, and Coming up showed only Lights off.
  The status line now names the zones in band, says which zone has no moisture reading and whose
  reading the room is watered on, and says it between shots too. Coming up and the Today clock
  follow the first zone that has a reading.
- **Phone notifications have three levels, and each problem reaches a phone once.** Every alert went
  to the one phone named in the app's options, and most came again every 30 minutes for as long as
  their cause lasted. In one room a probe stuck at 100% raised 71 in three days, and none needed
  anyone right then. Settings → General now has Phone notifications, for the whole installation.
  Choose the phones there, from Home Assistant's mobile apps, and one of three levels. **Urgent
  only** sends what needs someone now, which is a suspected leak, a pump or valve left on, watering
  stopped or held, a rescue or safety shot, and the controller app stopping. **Everything** sends
  the rest too, and **Off** sends nothing. A problem reaches a phone once, an urgent one again every
  hour while it lasts, and the phone's copy goes when the controller takes the notification down.
  Urgent ones can ring through silent mode, if that is switched on. The vitals summary has its own
  switch for the phone, and on Android it can stay on the phone and update in place. Until phones
  are chosen, the phone in the app's options is used, on Everything, as before.
- **A rescue shot or a safety shot now says so.** A rescue shot, given when a zone dries under its
  rescue level, and the safety shot given after hours without water raised nothing. Each now raises
  a notification (CS-801, CS-802) that counts the zone's shots and is taken down at the next
  lights-on. On a phone, the first in a zone comes at once, and any more before the next lights-on
  come in one update, at most once an hour.
- **The controller app stopping, or a room's kill switch going missing, reaches the phone.** Both
  were Repairs cards only (CS-602, CS-601). The integration now sends them as urgent once they have
  lasted 15 minutes. When the app was stopped for an update or a restart it waits 30 minutes for the
  app to come back, and it sends neither in the first 15 minutes after Home Assistant starts, so an
  update sets neither off.

### 🔧 Technical notes

- Dashboard: `roomLane()` (`overview-parts.tsx`) is a one-valve room's lane, the first zone with a
  moisture reading, else the first zone. `comingUp()` and `dialZones()` take the room's shots and
  phase changes from it, so Coming up and the Today clock keep the room's next shot while the first
  zone's probe is out. `unreadZones()` (`model.ts`) finds a one-valve room's zones whose
  `safety_status` `vwc` attribute is null while another zone's is a number. `roomStatus()` then
  names the zones in band in place of the decision's "all zones in band" and adds a sentence on the
  unread zones, after "Between shots" and "Holding" alike. The tone stays holding, since the room is
  still steered and Needs you already says the zone's sensor is out. `steeredZones()` is taken out of
  `underLevels()` for both. No controller, state or entity changes.
- Integration: `phone_notifications.py` keeps the installation's phone settings in Store
  `crop_steering.phone_notifications`, set up with the first room as `room_order.py` is: `level`
  (`everything`, `urgent` or `off`), `phones`, `critical`, `vitals` and `vitals_sticky`, with
  `app_phone` (the last `fallback` the controller app sent) and `pushed` (what it has on the
  phones). Every room's `engine_config` descriptor publishes them as `phone_notifications`, with
  `choices` (Home Assistant's mobile_app notify services, named and typed from their registration),
  and publishes again on a save, a new `app_phone` or a phone signing in or out. Services
  `phone_notifications_save` and `phone_test` need an administrator. `phone_push`, the controller
  app's, needs none and never calls a `fallback` that isn't a notify service. It filters by level and
  kind, and sends a mobile_app phone `tag`, `group`, `url` and `clickAction` (the panel), `ttl` 0 and
  `priority` high when urgent, the iPhone critical sound and Android's `alarm_stream` when `critical`
  is on, and `alert_once` and a passive interruption level for the vitals, with `persistent` and
  `sticky` when sticky. A save that stops the vitals reaching a phone clears `phase-vitals` from it.
  `health.py` sends CS-601 and CS-602 as urgent pushes tagged `phase-{issue id}`, never in the first
  15 minutes after setup: CS-602 15 minutes after the heartbeat's last report (30 when its state is
  `stopped`), CS-601 15 minutes after the kill switch went missing, again hourly, and cleared when
  the card goes. With several rooms, the title names the room. `tests_ha/test_phone_notifications.py`
  proves the contract in a real Home Assistant.
- Controller: with `phone_notifications` on its descriptor, `_alert` and every place that takes a
  notification down push through `crop_steering.phone_push`, tagged `phase-{key}`, with `fallback` =
  `notify_service`. A problem reaches the phones once a code (`_phone_alert`). An urgent code
  (`URGENT_CODES`, the catalogue's `urgent` codes less CS-601 and CS-602) comes again every
  `PHONE_REMIND_MIN` (60) while `_phone_cause` finds its cause, CS-201 to CS-204 and CS-704
  (`PHONE_WAIT_CODES`) only after `PHONE_WAIT_MIN` (15), and a failed push or clear goes again at the
  next pass (`_phone_tick`). A problem not raised for `PHONE_QUIET_MIN` (120) is over. CS-801
  (`p3_emergency`) and CS-802 (`watchdog`) are raised once the shot has delivered water, counted for
  the zone's grow day in its state (`safety_shots`, read with a default, so an old state file loads),
  pushed first at once and then at most every `SAFETY_UPDATE_MIN` (60), and taken down at the zone's
  P0 reset or when the room is switched off. `blind_copy_rescue` raises neither. `_maybe_notify` sends
  the vitals with `kind: vitals` and tag `phase-vitals`. Without the attribute it does what 1.12.3
  did, except that CS-801 and CS-802 reach the `notify_service` phone first at once and then hourly.
- Dashboard: `phone-notifications.tsx` on Settings → General shows a descriptor's
  `phone_notifications` for the whole installation, saves through `phone_notifications_save` and
  tests through `phone_test` (both in `client.ts`'s allowlist and the demo). Help → Error codes
  badges the `urgent` codes. `verify-dashboard` and `verify-live` check the section, a refused save
  and a phone the test didn't reach.
- Catalogue: `docs/error-codes.json` marks 14 codes `urgent` and adds group CS-8, Safety shots, with
  CS-801 and CS-802. `render_error_codes.py` writes an Urgent column and marker, and a paragraph on
  phones, into `docs/ERROR_CODES.md`.

## [1.12.3] - 2026-12-13

Integration and controller **1.12.3**.

- **What Auto setpoints sets can't be changed by hand while it is on.** Auto setpoints sets each
  zone's Peak target, Full saturation and maintenance trigger. A value typed in on Irrigation
  strategy → Today, or dragged on its chart, still went in, and Auto setpoints put its own back at
  its next pass, up to 10 points a minute. In one room a maintenance trigger raised from 56.9% to 79%
  was back at 56.9% two minutes later. While Auto setpoints is on, those three are now shown but
  can't be typed in or dragged, each with a line saying why and how to set it by hand (turn Auto
  setpoints off for the room), and a targets file that changes them leaves them to it.
- **On one valve, every zone's card shows the targets it is watered by.** One valve waters every
  zone in the room, by the first zone's settings, so the others' own Peak target and maintenance
  trigger are never used. Each zone's card still drew its own band, so in one room the second
  zone's card showed Peak 94 and Trigger 79 while the room ran on the first zone's 84.1% and 56.9%.
  Every zone's card, and its week on Insights, now draw the first zone's band, and its next-shot
  estimate and its targets through the day follow the first zone's settings too.

### 🔧 Technical notes

- Dashboard: `autoOwnedKeys()` (`auto-setpoints.ts`) names the planning chart's keys whose setting a
  running supervisor manages (`managedBy`: learning, tracking or frozen, with the entity in its
  `managed`), and `AUTO_OWNED_WORDS` says why. On Today's targets (`strategy.tsx`) such a field's
  input and its suggestion's button are disabled, `PlanningCurve` takes `locked` and draws those
  handles without the slider role (`data-auto` names them), and the review leaves out a draft for a
  managed setting (one made before the supervisor took it over, said under its field). In a
  one-valve room, a change made on every zone skips any zone whose copy a supervisor manages.
  `loadTargets()` (`targets-file.ts`) leaves managed settings out of the draft and lists those the
  file has at other values in `auto`. The Auto setpoints switch's review note says they can't be
  changed until it is off. No controller, state or entity changes.
- Dashboard: `useLanes()` (`day-timeline.tsx`) reads each lane's settings from `owner`, the room's
  first zone on one valve (`oneValveRoom`, as the controller's `_valve_group`), else the zone
  itself: the setpoint preview behind `peakTarget`, `triggerTarget`, `level`, `drybackTarget` and
  `p0Target`, the setpoint steps, the phase target, Full saturation, P0's longest wait, P1's time
  between shots and Auto setpoints' planned stop. The zone's own readings, shots, water and learned
  gain stay its own. `verify-dashboard` sets zone 2's own trigger to 55% before the room goes to one
  valve and checks every card draws 64 and 61. No controller, state or entity changes.

## [1.12.2] - 2026-12-13

Integration and controller **1.12.2**.

- **A ramp that reaches its target can raise the learned peak.** P1 ends the moment moisture reaches
  the Peak target, as the shot that got it there lands. Auto setpoints judged the ramp right then, on
  the shots before that one, which were all under the target, so a zone still taking water never
  learned that it held more. In one room a ramp met its 80% target and its last shot settled at
  80.9%, but the zone kept the 78.9% it had, and a relearn the next morning found 84.2%. In another,
  ramps ended at an 84% target two mornings running, and the zone then held about 89% for hours,
  with 82.9% still learned. Every ramp is now judged once its last shot has settled, 20 minutes after
  it or at the next shot, as a relearning ramp already was. A zone that holds more than its peak
  raises it to where that shot settles, and one that settles lower keeps the peak it has.
- **Export a room for an AI assistant.** Insights → Zone has a new card, Export for an AI assistant.
  It downloads one Markdown file with the room's setup and settings, what Auto setpoints has learned
  about each zone, every probe's own readings and the controller's log, over the last 24 hours, 72
  hours or 7 days (72 unless chosen), with a brief on how PHASE waters. Give it to Claude, ChatGPT or
  another assistant and ask how the room is doing. Reviewing a room used to take the app's log
  download, which stops at 5,000 lines (about 30 hours of a three-room controller), and a history
  export from Home Assistant for each probe.
- **The overnight dryback is measured from where the substrate settles.** The P3 dryback target is a
  percentage of the day's peak, which was the zone's wettest reading, often taken while a shot's water
  was still running past the probe. One zone read over 88% for half an hour during its ramp and
  settled at 84.4% within the hour, so its 30% line sat at 64.6% instead of 59.1%, and it got a 24%
  dryback. The day's peak now counts a reading only from 30 minutes after a shot. Zones whose probes
  read high while water drains through will dry back further than before, to the target set, so check
  those rooms' targets. A zone updated during the day keeps that day's peak until the next lights-on.

### 🔧 Technical notes

- Controller app: `auto_setpoints.ramp_outcome()` in P2 or P3 returns `pending` while the ramp's last
  shot is still pending (`learn["pending"]["ramp"]`) for every zone, not only one with no peak. The
  shot settles `SETTLE_MIN` (20 minutes) after it (`tick()`) or at the next shot (`shot()`) and joins
  the ramp's highest settled reading. A `reached` ramp's peak is still `max(top, peak)` and a
  `short` one's still moves only when `top` is over the peak, so neither lowers it. In the 12 and 13
  Dec 2026 logs, the room's reading 20 minutes after a ramp's last shot was at or under where five
  rooms fill (the peaks the 13 Dec relearns found, or what the room held for hours after its ramp).
  In one grow, whose probe in one zone drains slowly, it was up to 2 points over, inside the 3
  points (`SUSPECT_DROP_PTS`) a later plateau may sit under the peak and still be believed. Replayed
  a day at a time on the HA history, one grow's ramp on 12 Dec learns about 81% (it kept 78.9%), and
  another's learns about 87% on 12 Dec and 89% on 13 Dec, each from the 82.9% it had. "Auto
  setpoints: today's ramp outcome" is logged, and any CS-404 raised, once the shot has settled. No
  state, option or entity changes.
- Dashboard: `ai-export.ts` builds the file. Readings are each zone's mapped probes (its sensor's
  `mapped`) and its combined moisture and EC, with the reservoir level sensor, read through
  `history(..., gaps)`, whose new `gaps` keeps a state that is not a number as a blank cell, not the
  last value held. Moisture gets a row for each minute in which a reading changed, and EC and the
  level one for each 5 minutes in which one did. The dashboard's `history()` now also allows the
  probes mapped to the room's zones. The log is the app's journal from the Supervisor, `GET
  /api/hassio/addons/<slug>/logs?lines=N` through Home Assistant (administrators only), with the slug
  from `supervisor/api` `/addons` over the websocket (the running `*_f2_control`, at the controller's
  version if two run). It asks for 20,000 lines and doubles that until the log reaches the span's
  start or has no more. It keeps every line about the room or the whole controller, and each zone's
  line of the minute every 15 minutes and at each change of phase. A log that can't be read leaves
  the reason in the file. Times are in Home Assistant's time zone (`hass.config.time_zone`, or `GET
  /api/config`). No state, option or entity changes.
- Controller app: `PEAK_SETTLE_MIN` (30, `auto_setpoints.QUIET_MIN`). A reading raises a zone's
  `peak`, and a one-valve zone's `own_peak`, only when `_drained()`: no shot yet, a restart's anchor,
  or the last shot that long ago. The peak P0 and P3 go by is `_day_peak()`, the drained peak or the
  reading now where that is higher, so a zone still draining is 0% into its dryback (`_snapshot`,
  `_group_dryback` and the published `peak`). On the 12 Dec 2026 readings the night's line moves 5.5
  points in one zone, 1.7 in two others, 1.0 in a fourth and 0.7 in a fifth, and not at all in three
  more. The P0 reset to the lights-on reading is unchanged. No state, option or entity changes.

## [1.12.1] - 2026-12-12

Integration and controller **1.12.1**.

- **A relearn makes sure of the peak it finds.** Relearn peak's ramp took two shots in a row that
  didn't lift the moisture to mean the substrate was full. A probe the water reaches late creeps up
  about half a point a shot until the substrate is nearly full, and that looked the same. In one room a
  relearn came within half a point of learning 51% for a substrate that filled at about 84%. A
  relearn now also waits for two more ramp shots that lift the moisture less than half a point, and
  its ramp may fire two shots past Maximum P1 shots to do it. A relearn whose ramp runs out of shots
  first learns no peak, says so, and the next morning's ramp tries again.
- **A relearn's ramp shots go in at full size.** EC shot sizing halves ramp shots while the root-zone
  EC reads under half the P1 EC target, and on probes that read bulk EC that is every shot. One
  room's relearn took 14 shots over three hours that way. A ramp relearning its peak now fires its
  shots at the size they are set to, whatever the EC reads, and its log says what EC sizing would have
  done. Its maintenance shots afterwards are sized by EC as before.
- **What a shot lifts, learned fairly from a slow probe.** A probe the water reaches late barely moves
  for a few ramp shots, then climbs as their water arrives. Auto setpoints took each shot's rise as its
  own, so in one room a single 5.2% shot read as lifting it 13.9 points, and the lift it expects from
  each shot went up with it. The climb after such shots now counts as one rise over all of their water.
- **Overnight, a dryback hold shot waits 2 hours at most for its probe.** Since 1.12.0 the next hold
  shot waits until the probe shows the last one. In one room neither probe showed the night's first hold
  shot, so nothing more went in, and a zone dried to within 1.4 points of its rescue level by morning.
  Now the next may go in once 2 hours have passed, so a zone whose probe shows none gets one every 2
  hours at most, not none and not one every half hour. Next on the dashboard, Coming up and the Home
  Assistant card say when.

### 🔧 Technical notes

- Controller app: a relearning zone's plateau (`auto_setpoints.seeking()`) must hold
  (`_held()`). The usual two flat ramp shots after a `MIN_CLIMB_PTS` climb, then `SEEK_HOLD_SHOTS`
  (2) more, each settling under `SEEK_HOLD_PTS` (0.5) over the ramp's highest reading before them.
  Replayed as relearns, most of one grow's mornings from 30 Nov 2026 learned a peak 3 to 16 points
  low under the old rule, and another grow's ramp on 8 Dec learned 59% for a zone that filled at
  about 85%. None does now, and the real plateaus still hold. A zone with a peak, and a new zone
  never pressed, keep the old rule.
- At the ramp's end `ramp_outcome(learn, phase, vwc, met)` takes `met` from the controller's
  `p1_at_peak`. A relearning ramp learns from a plateau that has held, or from meeting the ceiling it
  ran to (the Peak target as set with Auto setpoints off, or `SEEK_PCT`). Otherwise it is `suspect`
  with nothing learned and the zone still relearning, and `unheld()` and `frozen_reason()` say so.
  CS-404 says it learned no peak and the next morning's ramp relearns it.
- `Controller._params` adds `SEEK_EXTRA_SHOTS` (2) to `p1_max_shots` after `validate_params`
  while `_relearn_ramp()` (P0 or P1, relearning), so the setting stays as set. A P1 → P2 at
  those shots logs "all 17 ramp shots are in, 2 more than Maximum P1 shots for the ramp relearning
  its peak".
- Dashboard: Relearn peak's help and Maximum P1 shots' help say so. The Relearn peak help no longer
  says the daily water limit bounds the ramp, because ramp shots are exempt from it (`CAP_EXEMPT`).
- Engine: `ZoneParams.relearning` (False unless set). With it, `decide()` sizes P1's shots as set,
  neither halved nor raised by `ec_adjust()`, and notes what sizing would have done ("EC 1.6 under
  half the 5 target: 6% as set while relearning"). `next_shot_size()` plans them as set and
  `ec_sizing()` gives P1's factor as 1. P2's shots and the other EC rules are unchanged. The app's
  vendored copy matches.
- Controller app: `_params` sets `relearning` with the relearn's extra shots while
  `_relearn_ramp()`. `log_words` says the note as "at the size set because the ramp is relearning its
  peak, though root-zone EC 1.6 is under half its 5 target".
- Dashboard: Relearn peak's help, the first P1 shot size's and the P1 EC target's help, and EC shot
  sizing's confirm say a relearn's ramp goes in at full size.
- Controller app: after `PLATEAU_SHOTS` or more flat ramp shots in a row, the shots that lift the
  reading are marked `climb` in the ramp record and teach no gain alone. Once the climb ends, at a flat
  shot or at the ramp's end, `_pooled_climb()` teaches one sample, the creep's and the climb's rise over
  their percentage, if the creep started `GAIN_HEADROOM_PTS` under the peak. One grow's 12 Dec ramp
  gives 0.7 to 0.73 a 1% shot, not 2.7. Another's 24 Oct ramp gives 1.02, where a sample at the
  climb's first shot would give 0.32. A record without the marks loads as before.
- Controller app: `HOLD_WAIT_MAX_MIN` (120). `_hold_watch` ends a dryback hold's wait for its probe
  once that long has passed since the shot, shown or not, and logs "its probe hasn't shown the 23:00
  dryback hold shot in 2 hours, so the next may come". The same wait holds one-valve zones at their
  own lines by day (`p2_hold`). The published `p3_hold` and `p2_hold` carry `unshown_until`, and
  `next_text`, `cards.zone_events` (`_hold_until`) and the dashboard's Next, status line and Coming up
  give the hold that time. A condition without it, from an older controller, keeps no time. CS-105
  and `docs/error-codes.json` say the wait lasts up to 2 hours. On one zone's 9 Dec readings the
  night gets 5 hold shots, not 11 before 1.12.0 or 3 with the uncapped wait.

## [1.12.0] - 2026-12-10

Integration and controller **1.12.0**.

- **We found a bug in the relearn calculations.** Relearn peak, pressed as a ramp ended, could learn
  a peak far under the real one and lower the Peak target with it. Auto setpoints counts a shot only
  once it has settled, 20 minutes after it, and the shot that ended the ramp hadn't, so the peak it
  learned was the reading from before that shot. On one zone, a ramp that ended at 87% gave a peak
  of 65.5%. A zone with no peak to keep now waits for that shot. Relearn peak also learns from the
  next whole ramp now, today's if it hasn't ended. With Auto setpoints on, that ramp's Peak target and
  Full saturation go up to 100% so the old target can't stop it, and it ends where two shots in a row
  don't lift the moisture, or at Maximum P1 shots. Until then the zone's learned peak reads
  "relearning, from the next ramp".
- **Additional runoff in P1.** Today's P1 card has an **Additional runoff (%)** setting, 0 to 25% of
  each plant's substrate. Once moisture reaches the peak VWC target, the ramp keeps going until that much
  more water has gone through, so it runs off and carries salt out with it. Athena puts P1's runoff
  at 2 to 7%. Each shot counts what it really delivered, worked out from the zone's pot size, plants
  and drippers. Maximum P1 shots and the daily water limit still bound it. It is 0 on every room until
  it is set, and the ramp then ends at its peak as it always has.
- **The morning dryback runs on every plan.** P0 used to start the ramp at lights-on whenever
  moisture was at or under the maintenance trigger. The night's dryback ends well under the daytime
  trigger on most plans, and on the default settings, so the morning dryback, Athena's "transpiration
  before irrigation", was skipped every morning unless Auto setpoints was on. Now P0 waits for its
  additional dryback or the latest first shot. It ends sooner only when moisture is under the rescue
  level, at lights-on or at any time during P0, and the ramp then starts at once.
- **Shots a slow probe hasn't shown no longer stack up.** In one room a probe took 3.5 to 5.5 hours
  to show a night's first dryback hold shot, and up to 11 went in, one every 32 minutes, before it
  rose. Its one valve watered the room's other zone with every one. Now the next dryback hold shot
  waits until the probe has shown the last one, by rising 2 points from its lowest reading since or
  a point over where it was, however long that takes. Rescue shots never wait. With the lights off,
  a zone whose own moisture keeps falling for an hour after a hold shot, or through 4 shots, gets a
  notification, once a night, so a probe or dripper out of place shows up the first night.
- **On one valve, each zone's own dryback line holds by day too.** In a room whose zones share one
  valve, each zone already dried back from its own peak overnight, but the afternoon went by the
  room's one reading and its peak. A zone that dries back faster than the others passed its own line
  in the afternoon and started the night under it, and the night watered it back up. In one room a
  zone came into the night 11 points under its line. Now the first zone to reach its own line waters
  them all by day as well, with a shot the size of a rescue shot, once its probe has shown the last
  one. The other zones on the valve get less of a dryback when one dries back faster, as they do
  overnight.
- **Home Assistant’s menu at the top left on a phone.** A ☰ button at the top left of every page
  opens Home Assistant’s menu, where Home Assistant keeps its own on a phone. It sits in the row with
  the rooms, so it takes no room of its own, and with one room it sits beside the PHASE Control name.
  It used to be under More.
- **A notification when the integration and the app don't match.** The integration and the controller
  app are released as a pair. When they report different versions for 30 minutes, Home Assistant now
  gets a notification (CS-406) saying which one is behind and how to update it, so it shows before
  anyone opens the dashboard. It comes once for each pair of versions and goes by itself once they
  match. The dashboard and the Home Assistant card already said so, and now give the code too.
- **Overhauled tech debt and improved the accuracy of tooltips.** Every help text, tooltip, card,
  alert and Repairs card was checked against what the controller really does, and each one that
  said something else now says what happens and when. The status line under each room's name says
  when it is between shots and when the next one comes. A round of smaller fixes came with it, and
  rooms switched off and zones without an EC probe no longer send notifications they don't need.
  The technical notes list them all.

### 🔧 Technical notes

- Engine: `ZoneParams.p1_additional_runoff` (% of the substrate, 0 = off) and
  `ZoneSnapshot.p1_at_peak` and `p1_runoff_pct`, which the caller keeps. Past the peak
  (`p1_peak_reached()`, the reading at `p1_ceiling()` now, or earlier this P1 with it on),
  `decide()` fires `p1_runoff` shots every `p1_time_between_min`, each the ramp's next size (EC
  sized) and never more than is left (`p1_runoff_left()`), and P1 hands over only once it is through
  (within `RUNOFF_DONE_PCT`, 0.25). `p1_runoff` is not cap exempt, so a spent daily budget ends the
  runoff where it is (`P1 runoff 2.0/5% cut at daily budget`). Maximum P1 shots still ends P1. Off,
  `decide()`, `waiting_for()` and `next_shot_size()` give what they always did, whatever the new
  snapshot fields hold. `waiting_for()` adds `p1_runoff`, and `runoff`, `runoff_left` and
  `peak_reached` on `p1_done`. `validate_params` keeps it to 0-25. The app's vendored copy matches.
- Integration: `number.crop_steering_p1_additional_runoff` and a per-zone
  `number.crop_steering_zone_N_p1_additional_runoff`, 0-25% in steps of 0.5, 0 by default. A new
  room and an upgraded one have both at 0 (`tests_ha/test_p1_additional_runoff.py`, on a fresh
  install, the seeded 2.17 room and a room recorded from 1.11.1's own wizard and controller,
  `tests_ha/fixtures/entry_1_11_1_wizard.json`).
- Controller: `_params` reads it as an optional setting (the zone's, the room's, then 0), so under an
  older integration P1 ends at its peak as before and nothing is held for a missing setting. Each
  zone's state keeps `p1_at_peak`, set at the first reading at the ramp's ceiling in P1 (or as P1
  starts there), and `p1_runoff_pct`, what each steering shot delivered since as a % of the zone's
  substrate, from its delivered litres, so a shot cut short counts what it gave. Both start again
  whenever P0 or P1 does (the engine's move, one set by hand, a zone without a probe starting its
  day), are saved in `/data/state.json`, load as nothing from an older or damaged file, and zones on
  one valve follow the first zone's. The log, the vitals' Next line, the cards' next event and the
  engine twin say runoff shots and the hand-over.
- Dashboard: Additional runoff (%) on Today's P1 card, with its "?" (what it does, Athena's figures and
  what still bounds it) and what it works out to a plant. The zone's Next line, Coming up, the
  next-shot estimate and the projected day carry on through runoff shots past the peak instead of
  calling the ramp done.
- Dashboard: `PhoneTop` (`components/shell.tsx`) holds the ☰ button (`phone-ha`) and the room chips,
  or with one room the brand. On a tablet and a computer it is `display: contents`, so the chips sit
  where they did and the rail keeps its Home Assistant button. Outside Home Assistant there is no
  button, and with one room no row. More no longer has a row for the menu. `verify-ha-shell.mjs`
  checks the button sits at the top left in line with the rooms, is the only one on a phone and
  opens the menu, and `lib/phone-top.test.ts` covers one room and several.
- Engine: `decide()`'s P0 early start compares with `p3_emergency_floor` (strictly under) instead of
  `p2_threshold`, as `P0 bypass VWC 39<rescue 40`, and `waiting_for()`'s `p0_bypass` gives that level
  with `<`. The log keeps its words for the old reason. The dashboard's projection from now starts P1
  at the same level, and the P0, rescue level, trigger and Help words say it. Auto setpoints still
  lowers the trigger after its planned stop and overnight, and its comment no longer says that keeps
  P0. `test_p0_start.py` (engine and controller) covers the default settings, the latest first shot,
  a zone under its rescue level or drying under it in P0, and a one-valve room.
- Words: the dashboard's explanations, Help, the tour, the error catalogue (`docs/error-codes.json`,
  so Help and `docs/ERROR_CODES.md` too), the controller's notifications, the Home Assistant cards
  and the Repairs cards were each checked against the engine, controller and integration, and
  corrected where they disagreed. Among them: Insights no longer gives P1 a 120-minute ceiling, EC
  corrections wait `EC_SETTLE_MIN` (45 minutes) once a zone has a settled reading, a move to P1
  restarts Shots today, CS-301 clears only with watering off in every room sharing the hardware, and
  a zone with no moisture probe gets its timer shots day and night, through a schedule hold, until
  the daily limit. CS-702 and CS-701 say a switch is off only once it reads back OFF, CS-404 says when
  Auto setpoints is off that nothing is paused, and CS-704 is a warning in Help as everywhere else.
  The text changed has no semicolons, dashes or mid-sentence colons.
- Engine, controller, integration and dashboard: no em or en dash and no semicolon is left in what
  reaches the screen. The engine's reasons separate their parts with commas (`BLOCK high EC 8.7,
  slab saturated (self-clears)`, `(budget, emergencies exempt)`, the P1 exits and the EC-unknown
  note), and the log's words and the dashboard still read the older form, which a controller not yet
  updated writes. The decision line reads `Holding, all zones in band`. Ranges in messages read
  "1 to 366", the zone's log line and the vitals say "no EC reading", "no VWC" and "no EC", and a
  value not known yet shows as a plain hyphen.
- Dashboard: a setting's "?" adds the controller's own range where it is narrower than the field's
  (`CONTROLLER_RANGE` in `lib/setting-words.ts`, held equal to the engine's `_PARAM_BOUNDS` by a
  test). The read-only schedule card on Today lists only what a schedule sets
  (`strategy_runtime.ALLOWED`) and says the rest keep Today's values. Coming up and the Home
  Assistant card no longer promise a first ramp-up shot to a zone still at its peak target.
- Integration: the CS-601 Repairs card names the switch it can't find (`{switch}`), so its advice
  fits a room made by the wizard and an older one (`tests/test_health.py`,
  `tests_ha/test_kill_switch_repair.py`). The feed plan's and the strategy store's messages lose
  their semicolons and colons.
- Dashboard and controller: Coming up (`controllerShot` in `components/overview-parts.tsx`) and the
  card's next event (`cards.zone_events`) take the next P3 shot as `decide()` fires it, the rescue
  first when the reading is under its level or the rescue level is at or over where the dryback
  ends, and the hold otherwise (`lib/coming-up.test.ts`, `test_cards.py`).
- Engine, controller and dashboard: `zone_status_label` gives a zone without a reading only "No
  moisture reading", and its own blocks "Blocked by the daily water limit" or "Blocked by high EC".
  The controller's `_status_label` adds how a blind zone is watered from its decision
  (`blind_wait`, `blind_copy` with the zone it copies, `blind_fallback`, the blind daily cap), and
  the dashboard's `noReadingLabel` (`lib/controller-health.ts`) reads the same from the reason,
  which older controllers give too. `cards.needs_you` names the block, and still reads an older
  controller's single label (`test_no_reading_label.py`, `controller-health.test.ts`).
- Dashboard: `roomStatus` gives each hold a `cause`, and the Overview's lanes take a zone's stop from
  it (`laneStop` in `lib/day-timeline.ts`) before the zone's own: paused, on manual override, or on
  one valve with a zone that is. A held schedule and a suspected leak read "only rescue and watchdog
  shots" (`stoppedText`). Coming up, the clock and the zone's Next line then project nothing for the
  zone (`day-timeline.test.ts`, `controller-health.test.ts`).
- Controller, integration and dashboard: `feed_plan()` reads a dose over `MAX_DOSE_S` (1800 s) as the
  plan's `problem` instead of leaving the plan unread, so the reservoir's distances and minimum still
  count and the batch is refused in its words (CS-703). `feed.long_dose()` refuses such a dose in
  `feed_save` (not in `clean()`, so a stored document still loads) and `feed.plan()` gives it as the
  problem. `draftErrors` refuses it before saving, and the Dosers card's help says the limit.
  `feed.MAX_DOSE_S` is held equal to the controller's and the dashboard's by tests
  (`test_feed.py`, `test_nutrient_batch.py`, `feed.test.ts`, `tests_ha/test_dose_limit.py`).
- Controller: `_alert` raises no CS-7xx for a room whose Room Active switch is off. It used to raise
  CS-703 and CS-705 from `_batch_tick`, which runs for every room, after `_room_switched_off` had
  taken them down. CS-301 still comes (`test_room_off_reservoir.py`).
- Integration, controller and dashboard: a zone's moisture and EC sensors list the probes mapped to
  them (`mapped`, reading or not). The controller raises no CS-104 for a zone whose EC sensor lists
  none, takes down one raised before, and leaves its EC out of the card's needs-you list, and the
  Overview's notices leave its EC out too. An integration without `mapped` gets CS-104 as before
  (`test_no_ec_probe.py` in the app's tests and in `tests_ha`, `controller-health.test.ts`).
- Controller: `auto_setpoints.ramp_outcome` leaves a ramp `pending` in P2 and P3 while the zone has
  no peak (`peak` None, after `relearn` or on a new zone) and its last ramp shot is still `pending`,
  not settled. `tick` settles it `SETTLE_MIN` (20 minutes) after it fired, or the next shot does, and
  the ramp is judged then, with that shot in `top`. A zone with a peak is judged as its ramp ends, as
  before, since `max(top, peak)` keeps that peak. On 9 Dec 2026, Relearn Peak pressed as a grow's
  ramp ended at 87.3% left `top` at 65.5%, the reading before its last shot, and the Peak target
  went from 82.8% to 66.5% in two minutes. `test_auto_setpoints.py` and `test_relearn_peak.py`
  replay it.
- Controller and dashboard: `auto_setpoints.relearn(learn, phase)` drops today's ramp record
  (`ramp`, `pending`) when pressed in P2 or P3, so a ramp already over is not judged again.
  `seeking()`, no peak and a press in `relearned`, has `p1_target` give `SEEK_PCT` (100) in P0 and P1
  until a plateau or the ramp's end gives the peak, and `wanted` then sets only the Peak target and
  Full saturation, both 100, which `setpoint_supervisor.writes` steps up 6 and 20 points a pass. In P2
  and P3 a relearning zone keeps the targets it has. The zone's auto setpoints sensor publishes
  `relearning`, the Auto line reads it (`learnedPeakText`), and the log says which ramp gives the
  peak and whether Auto setpoints lifts it, without the semicolon it had. No state is added, since
  `seeking()` reads `peak` and `relearned`, which an older state file has or loads as None.
  `test_relearn_peak.py` (the app's, and in `tests_ha` with Home Assistant's own numbers taking 100)
  and `auto-setpoints.test.ts`.
- Dashboard: `roomStatus` in `lib/model.ts` reads an open valve (`shotRunning`) as Watering while
  the controller reports too, not only once it has gone quiet. The controller reports a pass only
  after its shots, so its decision and app status during a shot are the ones from before it. With
  nothing fired, held or blind, `underLevels` reads each zone's `waiting_for_app` for the first
  moisture rule it is under (`p3_emergency`, `p3_hold`, `p1_ramp`, `p2_topup`), and says Between
  shots with the next shot's time where a wait is left. Under a level with no wait left it says
  Holding with the reading and promises no shot. A room on one valve is said once. "All zones in
  band" stays for when no zone is under a level. `controller-health.test.ts`.
- Controller: CS-105, moisture not rising after shots. `_unshown_shot`, from
  `_advance_shot_counters` for each lights-off steering shot, and `_unshown_check`, each pass with
  the zone's own reading (on one valve from `_group_readings`), keep a run of shots per zone in
  memory. A shot into a zone at least `UNSHOWN_ROOM_PTS` (10) under its peak of the day starts
  one, more than `UNSHOWN_GAP_MIN` (120) without a shot starts it again, and lights-on ends it,
  as does a reading `UNSHOWN_RISE_PTS` (2) off its lowest or one over its start. It is raised once
  a run, at `UNSHOWN_SHOTS` (4) shots and `UNSHOWN_MIN` (60) minutes with the reading
  `UNSHOWN_FALL_PTS` (1) under its start, and the log says when the reading rose again, after how
  long and how many shots. It runs after the shot is counted and saved, and an error in it is
  logged and goes no further. Nothing new in `/data/state.json`. `test_unshown_shots.py`.
- CS-105 in `docs/error-codes.json`, `docs/ERROR_CODES.md` and the dashboard's Help.
- Engine: `ZoneSnapshot.hold_unshown`. `decide()` fires no `p3_hold` while it is set, and
  `waiting_for()`'s `p3_hold` carries `unshown`. The rescue (`p3_emergency`) never waits for it.
- Controller: a delivered `p3_hold` starts a wait (`_hold_shot`, in memory only, so nothing new in
  `/data/state.json`) on the probe it went by, the `dryback_zone`'s own on one valve.
  `_hold_watch` ends it once that reading shows it (`_shows`, the rise CS-105's run already went by,
  `UNSHOWN_RISE_PTS` off its lowest since or a point over where it was), and the log says so. P0
  forgets it. The published `p3_hold` carries `unshown_at` and `unshown_from`. `next_text`, the
  dashboard's Next, the room's status line and Coming up say what the hold waits for, with no time,
  and the Home Assistant card's next event skips it. CS-105 is said an hour after one such hold
  shot, as after `UNSHOWN_SHOTS` shots, and says the hold waits and rescues don't.
  `test_hold_waits_for_its_probe.py` replays a grow's readings of 9 December, which give 3 hold
  shots, not 11.
- Engine: `decide()` fires `p2_hold` (not over the daily budget, `CAP_EXEMPT`) in P2 on one valve
  (`dryback_zone`), when the zone furthest into its own dryback reads under its own line
  (`p3_hold_level`), once the hold gap has passed and its probe has shown the last hold shot
  (`hold_unshown`). The maintenance trigger comes first, and a held plan stops it. `waiting_for()`
  adds `p2_hold` in P2 on one valve, and `zone_status_label` says Holding dryback for it.
- Controller: a delivered `p2_hold` starts the same wait as a `p3_hold`, which runs on into P3.
  `log_words`, `next_text`, the Home Assistant card's next event, the dashboard's Next, the room's
  status line and Coming up say the day's line. `test_one_valve_day_line.py` and
  `tests_ha/test_one_valve_room.py`.
- Controller: CS-406. `_versions_alert`, from `_publish_needs_you` each pass, compares the room
  descriptor's `integration_version` with `CONTROLLER_VERSION` (`cards.version_item`). It is said
  once for each pair of versions once they have been apart `VERSIONS_APART_MIN` (30) minutes, not
  every half hour, and dismissed once they match, one raised before the app's restart included.
  Nothing is compared while either is unknown, and it is kept in memory only. The card's item, the
  dashboard's notice and the notification carry the code, and the card and the notification use the
  dashboard's words on what to update. CS-406 in `docs/error-codes.json`, `docs/ERROR_CODES.md` and
  the dashboard's Help. `test_versions.py` and `tests_ha/test_versions.py`.

## [1.11.1] - 2026-12-06

Integration and controller **1.11.1**.

- **The vitals notification can be turned off.** Settings → General → Notifications has a Vitals
  notification choice for each room, on until switched off. Off leaves the room out of the
  notification that comes every 30 minutes, and with every room off none comes, in Home Assistant
  or on a phone. Alerts still come when something needs you. A room whose readings are on a
  dashboard in cards may not need it.
- **The vitals notification no longer strikes text through.** In a room with two zones or more,
  Home Assistant showed everything from the first zone's peak to the next zone's struck through.
  It now reads in full.

### 🔧 Technical notes

- Integration: `switch.crop_steering_<prefix>notify_vitals` (Vitals Notification), on until
  switched off, on new and upgraded rooms alike. `tests/test_room_status.py`,
  `tests_ha/test_vitals_off.py`.
- Controller: `_maybe_notify` sends the vitals notification, and its phone push through
  `notify_service`, with only the rooms whose switch is on. A room without it, on an older
  integration, counts as on. With every room off none is sent, and `f2_vitals` is dismissed on the
  next pass, after a restart too, and again on the pass after if Home Assistant missed it.
  `sensor.f2_control_vitals` keeps the whole report. Alerts never went through here.
  `test_vitals_off.py`.
- Dashboard: Settings → General → Notifications has Vitals notification, On or Off, above the
  predictions choice, which keeps its own choice for when the vitals are on again. `notifyVitals` in
  `lib/model.ts`, the demo's switch, and a browser check.
- Controller: `_maybe_notify` writes each zone's peak as `FC≈86`, where it wrote `FC~86`. Home
  Assistant shows a persistent notification as Markdown, which strikes through the text between
  two tildes, so the `~` of one zone's line and the next zone's struck out everything between them.
  The phone push carries the same text. `test_vitals_next.py`.

## [1.11.0] - 2026-12-05

Integration and controller **1.11.0**.

- **Cards for your Home Assistant dashboards.** Settings → Cards makes five cards to paste into any
  Home Assistant dashboard: Next up, Reservoir refills, Room at a glance, Needs you and Today's
  water. Nothing needs installing. Each comes in Home Assistant's own look, or in PHASE Control's
  colours for a dark or a light dashboard.

### 🔧 Technical notes

- Controller: `cards.py` (pure) and `Controller._publish_cards`, after `_publish_status` each pass,
  publish three sensors for each room. Anything that goes wrong there is logged and the pass carries
  on.
  - `sensor.crop_steering_<prefix>next_event` is the room's next event as a timestamp, with `what`,
    `who`, `estimate`, `phase` and `watering`. `cards.zone_events` reads each zone's waiting-for
    conditions (in a room on one valve the first zone's, as "All zones"). A shot under its level
    comes at `at` plus `in_min`. One above it is predicted from the zone's drying rate (the
    snapshot's `dryback_rate`, kept as `room._card_rates`), P2's only before lights-off and P3's
    only before lights-on, and P0 moves to P1 by its longest wait at the latest. There are no shots
    while the room's watering switch is off or the zone's status is a hold. `cards.next_event` takes
    the soonest of those and the room's next lights edge, and names the zones with the same event
    within 10 minutes together.
  - `needs_you` counts the room's notices, listed in `notices` (`severity`, `title`, `detail`,
    `zone`). `cards.needs_you` is the Overview's Needs you (`lib/model.ts`) as far as the controller
    knows it. It takes the hardware fault (CS-301), the reservoir hold (`_watering_held`, CS-704), a
    strategy the room needs and can't read, a watering switch Home Assistant can't read, each zone's
    missing moisture or EC reading, and each zone's status label. A hold someone set is a Warning, a
    hold that ends by itself is Info, a leak hold (CS-709) and any other hold are Critical, and
    Watching only and a setup change on its way are none. Then the low stock tanks (`stock_low`) and
    a version mismatch. A room that is off has only its hardware fault.
  - `refill_needed_by` is when the reservoir gets down to its minimum. `cards.refill_estimate` is
    the dashboard's `refillEstimate` step for step, over `ha_history` of the level sensor's last 25
    hours (`REFILL_CARD_HOURS`), worked out every 10 minutes (`REFILL_CARD_S`) and published each
    pass, only for a reservoir whose level is set up. Refilled by hand, it gives the reminder's time
    too (`remind_at`).
  - `test_cards.py` and `test_cards_refill.py`. The refill tests are `refill-estimate.test.ts`'s.
- Dashboard: `lib/ha-cards.ts` makes each card (`type: markdown`), its Jinja reading the three
  sensors, `ai_heartbeat` (a controller stopped or silent for 10 minutes), `engine_config` (the
  zones and their names) and the zones' `zone_N_phase`, `vwc_zone_N`, `ec_zone_N`,
  `zone_N_daily_water_app` and `zone_N_irrigation_count_app`. `pages/cards.tsx` is Settings → Cards
  (`#/cards`), also a row in a phone's More. Copy uses the clipboard API, or `execCommand` on a
  plain http:// page, which has none. `ha-cards.test.ts` keeps `tests_ha/fixtures/cards/*.yaml`
  what the page hands out (`UPDATE_CARD_FIXTURES=1` writes them again), `tests_ha/test_cards.py`
  renders them with Home Assistant's template engine, and `verify-dashboard.mjs` checks the tab.
- `docs/ENTITIES.md` and `USER_GUIDE.md`.

## [1.10.1] - 2026-12-01

Integration and controller **1.10.1**.

- **Auto setpoints plans a zone whose first ramp shot fills it.** Auto setpoints doesn't believe a
  shot that lifts a zone more than 3 points for each 1% of shot, and a zone whose every ramp shot
  with room read that steep never learned how much a shot lifts it. Without that it had no day plan:
  its maintenance trigger sat 1.5 points under its peak all day, nothing stopped the maintenance
  shots for the dryback, and the next dawn was too wet for the first shot to show anything else.
  Such a zone is now planned with 3, until a ramp shows less, and its log says so and where to look.
  Expect its maintenance trigger to drop well under its peak, and its maintenance shots to stop in
  the afternoon. A zone that has learned a gain keeps it.
- **One repository.** Pull requests and releases now happen on Chill-Division/PHASE-Control alone,
  so a release reaches every room at once. Nothing changes for a room installed from it.

### 🔧 Technical notes

- Controller, `auto_setpoints`: the gain's believable top, 3.0 points per 1%, is now `GAIN_MAX`.
  `_settle` marks a ramp shot that would teach the gain (not flat, fired more than
  `GAIN_HEADROOM_PTS` under the peak) but reads over `GAIN_MAX` with `steep`, its points per 1%, on
  its ramp entry, and still learns nothing from it. `ramp_outcome`, deciding plateau, reached or
  short (never suspect), calls `_seed_gain`: a zone whose gain is still None after a ramp with a
  steep shot takes `GAIN_MAX`. A believable shot in the same ramp sets the gain first, so a steep
  one never overrules it, and a gain learned before is kept. The seeded gain completes `model()`
  once the drying rates are known, so `day_plan` and `setpoint_supervisor.desired` schedule the
  maintenance trigger (the peak less `GAIN_MAX` times the P2 shot size, then under the dryback's end
  after the planned stop), where `wanted` held `DEFAULT_BAND_PTS` under the peak. In one grow's log,
  27 Nov to 1 Dec 2026, each morning one 2.5% shot lifted it from about 74% to 86% (4.8 points per
  1%) and the ramp's later shots started within 2 points of its 86.2% peak, so its trigger sat at
  84.7% day and night, P0 was skipped every morning and it dried back about 15% against a 40%
  target. On its 30 Nov ramp the trigger is now 77.2% while it waters, maintenance stops at 13:30
  (generative) or 17:00 (vegetative), and 49.7% after. `test_auto_setpoints.py`.
- Controller: `_auto_tick` says once, when the ramp's end seeds the gain, the steepest shot, the
  gain it plans with and what reads that steep. `test_auto_setpoints_runtime.py`.
- State: a ramp entry may carry `steep`. Entries saved by 1.10.0 and before have none, load as saved
  and are judged as before. `test_state_migration.py`.
- Docs: `HOW_IT_WORKS.md`.
- Release: `scripts/release.py <version>` releases on `Chill-Division/PHASE-Control`
  (`REPOSITORY`, was `PUBLIC`) and refuses when `origin` is any other repository
  (`origin_refusal`). `--public` and `--sync` went with `ChillingSilence/PHASE-Control`, the first
  stop until December 2026, and say so if given. `docs/RELEASING.md`, CLAUDE.md, CONTRIBUTING.md
  and `docs/INSTALL.md` (moving a box installed from it) say how it works now.

## [1.10.0] - 2026-11-28

Integration and controller **1.10.0**.

- **In a room on one valve, each zone dries back from its own peak.** One shot waters every zone
  there, and the overnight line came from one peak for the whole room. Now each zone holds its own
  line below its own peak, and the room is watered as soon as the first zone reaches its own, so no
  zone dries back further than asked. The morning dryback works the same way. The Overnight dryback
  card says tonight's line from the day's real peak, every zone's in a room on one valve.
- **A reservoir too full to refill no longer stops watering.** When the next shot would take the
  reservoir under its minimum and a refill wouldn't fit yet, the shot now gives what the reservoir
  has above its minimum, and the refill follows. Shots and refills are also planned with what the
  room's shots really take from it, so refills no longer start under the minimum.
- **A probe that holds still on a quiet night is no longer taken for a dead one.** Every room now
  steers by a still moisture reading for up to 2 hours, as one-valve rooms did, so a zone isn't
  watered on its timer before lights-on.
- **Earlier today has a Yesterday button**, for what happened in the night once the lights are on,
  and **Auto setpoints says when each zone's peak was last relearned**.

### 🔧 Technical notes

- `_own_moisture` reads the moisture of a zone that isn't on a one-valve room's valve (`_snapshot`)
  with `STILL_KEEP_MIN` (120), as `_group_readings` already did. A still reading at 100%, under the
  rescue level, or one a shot hasn't moved for 20 minutes leaves after 20 minutes. Shots are noted in
  memory (`room._unanswered`, set in `_advance_shot_counters`, the first of a run kept, dropped once
  the reading changes), so a probe stuck low gets about 5 top-ups in the 20 minutes after its first
  shot and then only the dead-probe timer (without the check it got 20). CS-101 says the shot the
  reading didn't move for (`_unanswered_shot`, `_unreadable(watered_min=...)`), with its own advice.
  One-valve rooms are unchanged. In one grow's log, 21 to 25 Nov 2026, its probe was taken for dead
  8 times in 3.5 days, and the 15-minute grace saved all but the last.
  `test_moisture_holds_still.py`, and the two tests that held the old 20 minutes are updated.
- The dashboard's `buildRoom` keeps a still moisture reading current while the controller steers by
  it (`safety_status.vwc`) in every room, not only a one-valve room. `review-regressions.test.ts`.
- CS-101 in `docs/error-codes.json` and `ERROR_CODES.md` (the dashboard's Help, rebuilt),
  `troubleshooting.md` and `USER_GUIDE.md`.
- `useYesterday` (`day-timeline.tsx`) loads the grow-day before today (`earlierDays(day, 1)`, at the
  lights hours in force now) from the recorder the first time it's wanted, keeps it for the page
  (`pastLoads`), and builds its events with the code today's use, now taken out of `useLanes`:
  `zoneRecord`, `namedChanges` with the logbook (`useChangeAuthors` now takes the day's end),
  `waterOf` and `dayEvents`. A shot or a hold still going at today's lights-on ends there. Nothing
  is worked out while Today is shown. `EarlierToday` (`overview-parts.tsx`) has the two buttons
  (`aria-pressed`), its heading follows them, and Yesterday shows its span. `verify-dashboard.mjs`
  checks both days in the demo at 10:40, just after its lights-on.
- `USER_GUIDE.md`.
- Controller: `_reservoir_part` runs before `_reservoir_block` for any shot but a test shot. When a
  shot would take the reservoir under its minimum, a refill could start by itself (`_refill_cannot`),
  and the fill doesn't fit now (the level after this pass's shots plus `batch_l / litres_per_pct` is
  over 100%), the shot is cut to what the reservoir has above its minimum, floored to 0.01%. Its reason
  gets a segment, `reservoir 13%, too low for this shot and too full for its refill: 6% cut to 3.6%`,
  which the decision's `fired` list carries to the dashboard and `log_words.shot` puts in words in the
  log. `_batch_idle` no longer raises CS-703 for an automatic refill refused only as too full while
  the fill fits at the minimum (`_fill_fits_at_minimum`). It notes once that it waits for the next
  shot instead. `_fill_too_big`, in `_refill_cannot`, holds watering with CS-704 and says why on the
  batch status's `watering_held` when the fill adds more than the reservoir holds above its minimum.
  `_draw_rate`, the larger of the leak check's learned `draw_pct_per_l` (`_usual_draw`) and
  `1 / litres_per_pct`, now plans `_reservoir_block`, `_refill_due`, `_refill_why` and CS-706's rounds
  of shots, so a room filled by hand plans by its shots too. In one grow on 26 Nov 2026 the
  reservoir was at 13% after its 08:19 ramp shot, then CS-703 came at 08:24, 08:55 and 09:25 with
  nothing watered. `test_reservoir_gap.py`.
- Docs: CS-703, CS-704 and CS-706 in `docs/error-codes.json` and `ERROR_CODES.md` (the dashboard's
  Help, rebuilt), `USER_GUIDE.md`.
- Dashboard: `relearnedAt` and `lastResetText` (`auto-setpoints.ts`) read the zone's
  `button.crop_steering_<prefix>zone_<N>_relearn_peak` state, the press time Home Assistant keeps
  across restarts, so it needs nothing from the controller and shows on any install with the button
  (1.8.0 and later). `RelearnPeak` shows it after the button (`data-relearn-last`). The demo's Flower 2
  zone 1 was relearned four days ago. Tests in `auto-setpoints.test.ts`, and a `verify-dashboard.mjs`
  check that presses it on zone 2.
- `USER_GUIDE.md`.
- Engine: `ZoneSnapshot.dryback_vwc` and `dryback_zone` (None unless given, as before). With them, the
  zone furthest into its own dryback gives `peak_vwc`, `dryback_pct` and the reading that P0's exit,
  P2's early move to P3 and P3's hold compare (`dryback_reading`). The absolute rules stay on `vwc`.
  P0's transition and the hold's reason end with ` Z<n>`, and `waiting_for`'s `p0_dryback` and
  `p3_hold` carry `zone`, with that zone's reading as `now`. `test_zone_drybacks.py`. The add-on's copy
  of the engine is in step.
- Controller: `_group_dryback` picks the zone of a one-valve room furthest into its own dryback, by its
  own reading and its `own_peak`, among the zones in the room's reading, and `_snapshot` passes it.
  `log_words.transition` and `shot` name the zone (`names`, from `_log_names`). `_publish_waiting_for`
  adds `zone_name` to a condition with a `zone` and publishes `peak`, the zone's own highest reading of
  the day (each zone's `own_peak` on one valve, else its `peak`). `next_text` names the zone, and picks
  the P0 level drying reaches first by how far it is under its own reading. In one grow on 27 Nov
  2026, the room's Lowest peak was one zone's 86.4%, while the other's was 99.4%.
  `test_zone_own_dryback.py`.
- Dashboard: `waitingText` names the zone, and `readWaiting` reads `peak`. `drybackWords`
  (`dryback-words.ts`) gives the P3 dryback card's line, tonight's from each zone's published peak in
  P2 or P3, else the Peak target's. Tests in `waiting-for.test.ts` and `dryback-words.test.ts`.
- Docs: `USER_GUIDE.md`, `ENTITIES.md`, `CLAUDE.md`.

## [1.9.2] - 2026-11-23

Integration and controller **1.9.2**.

- **Needs you says when the integration and the controller app don't match.** The two are released
  as a pair, but each one updates on its own, and the integration only runs its update once Home
  Assistant restarts. Until both match, a newer setting can do nothing, and the dashboard can
  describe the controller wrongly. With the 1.9.0 integration and the 1.9.1 controller, for
  instance, the dashboard still blanked a steady EC after 20 minutes while the controller went on
  steering by it. Now Needs you shows a warning that names the half that's behind and how to update
  it, and the warning goes once both match. It doesn't stop watering, and it waits while the
  controller app is stopped or updating.

### 🔧 Technical notes

- The dashboard's `versionNotice` (`model.ts`) compares the versions the running halves report, the
  room descriptor's `integration_version` and the heartbeat's `controller_version`
  (`runningVersions`). `versionGap` orders them part by part (1.10.0 comes after 1.9.1), and a
  version it can't order only counts as different. `buildRoom` adds the Warning (`<room>-versions`)
  only while the heartbeat is fresh or a shot is running, so a stopped controller's last version
  never raises it, and raises nothing while either half reports no version. Tests in
  `controller-health.test.ts` and `versions.test.ts`. `verify-live.mjs` now runs Flower 1 on a
  matching pair, and checks the notice both ways and that it clears.
- `docs/troubleshooting.md` has a row for the notice.

## [1.9.1] - 2026-11-22

Integration and controller **1.9.1**.

- **A steady EC keeps steering.** A zone's EC that hadn't changed for 20 minutes counted as gone, as
  moisture does: EC shot sizing, dilution, flushes and EC learning paused, and a notification said
  the EC wasn't available (CS-104). But a root-zone EC holds still for hours, and some probes, such
  as the THC-S, report it in coarse steps: in one room the EC was dropped for 40% of the day, though
  the probe was fine. Now a zone's EC may stay the same for up to 6 hours and still count; moisture
  keeps its 20 minutes. An EC that is missing, unavailable or out of range still counts as gone
  straight away, and the notification now goes by itself once the EC reads again, instead of staying
  up until it is dismissed.

### 🔧 Technical notes

- Controller: `EC_STILL_KEEP_MIN` (360): a zone's EC is read with that age limit (`_snapshot`, and
  `_group_readings` for a one-valve room); moisture keeps `_read_sensor`'s 20 minutes. CS-104 says
  "hasn't changed for 6 hours", and `_ec_reads_again` dismisses its card once the EC reads again,
  and once for each zone at its first reading after a start (a card raised before it). The card's
  30-minute window (`_alerted`) stays, so an EC that comes and goes is said no more often than
  before. The heartbeat publishes `max_ec_age_s`. In the logs of 20-22 Nov 2026, one grow's EC held
  still for up to 3.9 h and was dropped on 41% of passes (40% of its P2), and another's on 29%. A
  6-hour limit would have dropped neither. `test_ec_holds_still.py`.
- Dashboard: `buildRoom` keeps a zone's EC current for the heartbeat's `max_ec_age_s` while the
  controller reports (an older controller: the room's sensor age, as before), and Needs you's stale
  detail uses the same limit. `review-regressions.test.ts`.
- Docs: CS-104 in `docs/error-codes.json` and `ERROR_CODES.md` (the dashboard's Help, rebuilt),
  `USER_GUIDE.md` and `ENTITIES.md`.

## [1.9.0] - 2026-11-21

Integration and controller **1.9.0**.

- **A leak check after every shot.** A lateral that comes off its clip, a burst line or a loose
  fitting can empty the reservoir in a few shots: in one room, from one morning shot on, each 7.2 L
  shot took about 40 L from the tank until it ran dry, and nothing said so. Now, once the
  reservoir's level has settled after a shot, the controller compares how far the shot took it down
  with how far the room's shots usually do for their litres. It learns that from the room's own
  shots, so drippers that give more than they're set to are no leak. A shot that takes far more, by
  default 3 times as much and at least 10 L more, raises a warning (CS-708). If the next shot does
  the same, watering in the room is held (CS-709): the room's line reads Not watering, with Switch
  watering off…, and only rescue shots run: for a zone at its rescue level, the watchdog's for a
  zone left dry too long, and a zone without a probe reading on its timer. Better some water, even
  leaking, than plants left to dry out. Fix the leak, then switch watering off and back on. The
  Reservoir page's new **Leak check** sets how far over the usual counts, and whether the second
  leaky shot holds watering or only warns; a factor of 0 switches it off.

### 🔧 Technical notes

- Controller: `_draw_begin` (in `_execute_shot`, before anything opens) reads the reservoir's level,
  `_count_shot` adds each shot's litres for every zone it watered (`_draw_shot`), and `_draw_judge`
  (in `_batch_tick`, each pass) judges them once the level has settled `DRAW_SETTLE_S` (120 s) after
  the last, in points of the level a litre of shots, against the room's learned `draw_pct_per_l`:
  the average of its first `DRAW_LEARN_SHOTS` (3) shots, which judge nothing, then an EWMA in which
  each shot counts as at most half to twice the usual. Leaky: `leak_factor` times the usual, and
  `leak_min_l` more (by `litres_per_pct`, or as the room's own shots take the level before a refill
  has shown it) and `LEAK_NOISE_PCT` (2 points) more, read again a pass later and judged on the
  fuller reading. A shot that comes before the last one is judged joins it, so a pass's shots in a
  room with a valve for each zone are judged as one. Nothing is judged with the check off, across a
  refill (the batch's `started`), when the level rose or reads nothing, under `DRAW_MIN_L` (2 L), or
  for a reservoir two rooms read (`_tank_shared`). The first leaky shot raises CS-708
  (`leak_<room>`); the second in a row sets the batch's `leak_hold` and raises CS-709
  (`leak_hold_<room>`, again while it holds a shot). `_leak_block`, in the zone loop before
  `_reservoir_block`, holds each shot as `LEAK_HOLD` except the kinds a plan hold lets through
  (`PLAN_HOLD_EXEMPT`: `p3_emergency`, `watchdog`, `blind_fallback`, `blind_copy_rescue`,
  `test_shot`) and any shot for a zone at or under its `p3_emergency_floor` or whose watchdog is due
  (`_leak_rescue`: decide() keeps naming a held zone's shot by its routine, so the watchdog's own
  never comes; a dead probe's copy goes by the zone it copies, `Reason.copies`);
  `_leak_hold_cleared` ends it once the watering switch or the room reads off, or the check is set
  not to hold or switched off. The leak check's calls are fenced, so an error in it never stops a
  refill step or a shot. New `_batch` keys `draw_pct_per_l`, `draw_n`, `leaky` and `leak_hold`,
  checked by `restore_batch`; the batch status publishes `usual_draw` and `leak_hold`.
  `test_leak_check.py`, `test_state_migration.py`.
- Integration: `feed.py` `SETTINGS` gain `leak_factor` (0 to 20; 0 is off, else at least
  `LEAK_FACTOR_LOWEST`, 1.5) and `leak_min_l` (0 to 500 L), defaults 3 and 10, and the document
  `leak_hold` (default true), all on the feed plan sensor. A document stored before them loads at
  the defaults, and a controller paired with an older integration checks at them. `test_feed.py`,
  `tests_ha/test_feed_batches.py`.
- Dashboard: Feed → Reservoir → Leak check, with the two settings, the hold tickbox and what the
  check has learned; `readBatchStatus` reads `usual_draw` and `leak_hold`; `roomStatus` says Not
  watering, with Switch watering off…, while held, between shots too; Needs you raises a held zone
  as Critical, in `LEAK_WORDS` (`leakHeld`). `feed.test.ts`, `controller-health.test.ts`.
- Docs: CS-708 and CS-709 in `docs/error-codes.json` and `ERROR_CODES.md` (the dashboard's Help,
  rebuilt), `USER_GUIDE.md` and `ENTITIES.md`.

## [1.8.0] - 2026-11-21

Integration and controller **1.8.0**.

**Installing this update may still interrupt a tank refill, or a dose, that is running at the time,
but updates after it won't: from now on a refill pauses through a restart or an update and picks up
where it left off.** To be safe, install it while no refill is running.

- **Refills and watering carry on through restarts and updates.** Restarting or updating Home
  Assistant, or updating the controller app, ended a refill part-way and left the tank part-filled or
  part-dosed to sort out by hand, and a Home Assistant restart could also stop all watering on that
  hardware until someone switched watering off and on again. Now a refill pauses, and once
  everything is back it picks up where it left off: its fill and its mixing run on for as long as
  they were stopped, and watering carries on as normal. The one exception is a dose that is running
  at that moment: it can't be finished safely, so the refill stops there, and the notice says how
  much went in. A controller app stopped for more than 10 minutes stops the refill too, as before.
- **Home Assistant switches your pumps, valves and dosers off as it shuts down.** Home Assistant
  going away leaves every relay as it was, so a refill's pump, its fresh water or a doser, or a
  shot, ran on with nothing watching it for as long as Home Assistant was away. Now, as Home
  Assistant shuts down for a restart, an update or a shutdown of the host, each room switches off
  the pumps, valves and dosers it has that are on, while the devices are still connected. It
  switches nothing on, and nothing that isn't the room's. A power cut, a crash or the network
  dropping gives it no such chance: only a device's own failsafe covers those.
- **Relearn a zone's peak.** When the plants or the probe change (a defoliation, a transplant, a
  probe moved), the peak Auto setpoints learned for a zone can go out of reach: each morning's ramp
  then runs out of shots chasing it, and the zone's automatic targets pause. A zone's new **Relearn
  peak** (Irrigation strategy → Auto setpoints) forgets it: the zone's next ramp stops where the
  substrate stops taking water, and that is its peak from then on. Pressed during a ramp, the ramp
  ends at its next shots that don't lift the moisture. It waters nothing, and keeps the rest of what
  Auto setpoints learned. In one room this week a ramp chasing an out-of-date peak took 20 shots and
  13.7 L a morning; replayed with the peak relearned, it stops after 3 shots and 1.2 L.

### 🔧 Technical notes

- Integration: `shutdown.py` registers `async_switch_off_at_shutdown` for each room with
  `hass.async_add_shutdown_job`, removed when the room unloads. Home Assistant runs shutdown jobs in
  the first stage of `async_stop`, before `EVENT_HOMEASSISTANT_STOP`, with 20 s for all of them, and
  ESPHome closes its device connections only at `EVENT_HOMEASSISTANT_CLOSE`. A Core update stops
  Core as a restart does: the Supervisor pulls the new image while Core runs, then `docker stop`, and
  Core's SIGTERM handler runs `async_stop`. What the room has mapped and on goes off in
  `room.switch_off_order`, the dosers, the fresh water and the pump first, then the zone valves, the
  main line and the recirculation line, each group at once, within 10 s; `switch.turn_off`, and
  `homeassistant.turn_off` for anything that is not a switch. First the room's descriptor gains
  `shutting_down_at` (`shutting_down_signal`), for a controller that reads a switch going off in the
  moment before Home Assistant stops answering. On the test VM (2026.11.2) an automation on the same
  hook switched an ESPHome relay off 0.1 s into a restart, and the device reported it off before
  Home Assistant disconnected. `tests_ha/test_switch_off_at_shutdown.py` (real switch entities,
  `hass.async_stop()`), `tests/test_room.py`.
- Docs: `CLAUDE.md`, `README.md`, `docs/ENTITIES.md`, `docs/SYSTEM_OVERVIEW.md`.
- Controller: `ha_running` asks `/api/core/state`, the endpoint the Supervisor uses: unreachable, a
  5xx (the Supervisor's proxy answers 502 while Core is down) or a state other than `RUNNING`
  (`NOT_RUNNING`, `STARTING`, `STOPPING`) is Home Assistant away, and any other answer is running,
  as before. While it is away `loop_once` returns at its top (`_ha_answers`, said once each way),
  `_sleep_for` polls every `HA_AWAY_POLL_S` (5 s), and every running batch, now watched every
  `BATCH_WATCH_S` whatever its step, is paused: `batch["away"]`, a new state key (`fresh_batch`,
  `restore_batch`; None in an older file). `_batch_interrupted` pauses instead of stopping when a
  switch the step needs reads anything but on, or the watering switch can't be read, while
  `_ha_going_away`: Home Assistant not running, or the room's descriptor carrying
  `shutting_down_at`. A watering switch that can't be read with Home Assistant running is said as
  such, not as switched off. `_batch_stop` pauses as well when Home Assistant isn't answering, or
  stops answering as it switches off (not for a crash stop, `every_switch`).
- Controller: `_batch_resume`, once Home Assistant is back and the descriptor no longer says it is
  shutting down. The watering switch off, the room off or a hardware fault stops the batch; a switch
  the step needs that can't be read is waited for up to `RESUME_GRACE_S` (180 s), then stops it; a
  dose in progress stops it (CS-701: "Home Assistant restarted while doser N was dosing, so its dose
  was cut short"), counted to when the doser went off (`_went_off_at`, from history; else when Home
  Assistant was seen going, `_batch_stop(dose_off_at=...)`). Otherwise each switch that reads off
  goes back on (the fresh water, the recirculation, the pump), `fill_end` moves on by the fresh
  water's time off, and `until` by that of the step's own switch (the fresh water while filling,
  else the pump), each from history from `WENT_OFF_LOOKBACK_S` before Home Assistant was seen going.
  Where history can't say, nothing moves: the fill comes out short, never over.
- Controller: a shot's close that does not read back OFF while Home Assistant isn't answering
  (`_latch_unless_away`: at the shot's end, when it is cut short, and in the error cleanup) latches
  nothing. Its write-ahead record stays, and the reconciler closes it once Home Assistant is back.
  `_close_cut_short` says Home Assistant switched the valve off as it shut down, when it did. A shot
  that ends while Home Assistant is away still counts its whole time.
- Tests: `addons/f2_control/tests/test_ha_restart.py`. The fake Home Assistant answers nothing while
  `running` is False, and `ha_running` is faked in `fake_ha.install`, the add-on suite's conftest and
  `tests_ha`'s `controller_for`. `tests_ha/test_refill_through_a_restart.py` has the real
  integration's shutdown marker read by the real controller; `tests/test_state_migration.py`. On the
  test VM (2026.11.2) a restart read unreachable for 6 s, then `NOT_RUNNING` for 3 s, then `RUNNING`.
- Docs: `docs/USER_GUIDE.md`.
- Controller: `_safe_off` (SIGTERM: an update, a Rebuild, a restart) still switches off what a running
  batch has on, without a read-back, but pauses the batch instead of ending it: `batch["app_stopped"]`,
  a new state key, and `away` when not already set. `_load_state` doesn't take a batch with
  `app_stopped` for a crash (`_batch_crashed`). At the first pass `_batch_tick` stops it when the app
  was down longer than `APP_RESUME_S` (600 s, from `app_stopped` to this process's `_started`, so
  Home Assistant starting after a host reboot doesn't count), saying "the controller app was stopped
  for N min, too long to carry it on" (CS-701); otherwise `_batch_resume` carries it on, its grace
  counted from when this process started, its words naming the controller app. A Supervisor update
  builds the new image while the old app runs, then stops it (10 s, the app's default `timeout`) and
  starts the new one; a Rebuild removes it first and builds after (`supervisor/apps/app.py`). A batch
  record an older controller ended as it stopped (`interrupted`) is said at the next start as before.
  `tests/test_state_migration.py`, `addons/f2_control/tests/test_app_restart.py`, and
  `test_nutrient_batch.py`'s stop test now checks the pause.
- Docs: `docs/USER_GUIDE.md`, `addons/f2_control/DOCS.md`.
- Controller: a new press of a zone's `button.crop_steering_<prefix>zone_<n>_relearn_peak`
  (`_relearn_if_asked`, at the top of `_auto_tick`) runs `auto_setpoints.relearn`: the learned
  `peak`, `hold_days`, `prev_peak`, `prev_hold` and `stalled_at` go and `outcome` is pending again,
  while `gain`, the drying rates and today's `ramp` stay, so today's ramp is judged again with no
  peak to measure it against (`ramp_outcome`: a ramp going now is a plateau at its next two flat
  shots; one already over is "short" or "reached"). CS-404 is resolved, and the log says who asked
  (`_who_changed`; `log_words.who` now also matches a button's state, a time, as written). The press
  is kept as `learn["relearned"]`, a new key (None in an older file), so a restart never acts on an
  old press; one first seen more than `RELEARN_REQUEST_S` (30 min) after it was made is noted, not
  acted on. CS-404's notification and catalogue entry (`docs/error-codes.json`) point to it.
  Replayed through the real module, a grow's 20 Nov ramp (20 shots and 13.7 L, "suspect" against a
  stale 88.5% peak) hands over to P2 after 3 shots and 1.2 L once relearned.
- Integration: a "Zone N Relearn Peak" button for each zone, on the zone's device (`button.py`), and
  `relearn_peak` (room_id, zone), response-only and for an administrator like `test_shot`, which
  presses it with the caller's context (`selftest.py`, `services.yaml`). An old room gains the
  buttons unpressed.
- Dashboard: `RelearnPeak` (`relearn-peak.tsx`) in each zone's line of Irrigation strategy → Auto
  setpoints (`AutoZoneChip`), with a "?" (`SettingHelp`, `RELEARN_HELP`) and a confirmation naming
  the peak it forgets. `relearn_` joins the room-scoped operator actions (`use-controller.ts`), and
  the demo forgets the zone's peak as the controller would.
- Tests: `addons/f2_control/tests/test_relearn_peak.py` and `test_log_words.py`;
  `tests_ha/test_relearn_peak.py` (the button on each zone's device, the service, the real controller
  reading a press, the logbook naming who pressed it), `test_upgrade_in_place.py` and
  `test_non_admin_user.py`; `tests/test_admin_only.py` and `tests/test_state_migration.py`.
- Docs: `docs/USER_GUIDE.md`, `docs/ENTITIES.md`, `docs/ERROR_CODES.md`, `CLAUDE.md`.

## [1.7.0] - 2026-11-18

Integration and controller **1.7.0**.

- **Watering waits while the reservoir's recirculation is on.** Left on, the recirculation
  solenoid takes every shot back into the reservoir. In one room, 14 shots in an hour and a half
  went round the tank: its level never fell, so no refill started, and the plants dried. Now, outside
  a refill, no zone in the room is watered while the solenoid reads on. The room's line reads Not
  watering, Needs you lists the zones that are waiting, and a notification says so (CS-707). The
  controller leaves the solenoid on, since it may be on for a reason, such as circulating the tank
  by hand; once it reads off, watering carries on by itself.
- **The Overview's clock shows when watering was held.** Until now it drew only the shots given, so
  a shot held back left no mark. Now a zone's ring turns red wherever a shot was due and held for
  something that needs you, such as the zone paused, the reservoir too low or a fault, and the key
  under the clock says "watering held". Holds that end by themselves, like a refill under way, and
  Watching only leave the ring as it was. A screen reader hears when each zone was held.

### 🔧 Technical notes

- Controller: `_blocked` holds a shot while `_recirc_on` finds the room's `recirc_switch` reading
  on with no refill running, as `RECIRC_HOLD`, "recirculation on (a shot would only go back into
  the reservoir)", after every hold someone sets and before the offline check. It raises CS-707
  (`recirc_<room>`), which `_batch_tick` takes down every pass once the solenoid reads off, a shot
  due or not. Nothing is switched off: people circulate the tank by hand on purpose. A refill's own
  recirculation holds shots as the refill (`_batch_hold`), and a switch that reads neither on nor
  off holds nothing. `test_nutrient_batch.py`.
- Dashboard: `setHoldWords` words the hold, so Needs you lists the zones as not being watered, a
  Warning, and `roomStatus` says Not watering with what to do (`recircHeld` and `RECIRC_WORDS` in
  `controller-health.ts`). `controller-health.test.ts`.
- Dashboard: `holdNeedsSomeone` (`controller-health.ts`) tells the holds Needs you warns about from
  the rest: Watching only, a setup change waiting and the holds that end by themselves
  (`ROUTINE_HOLD`, the refill wait) are left out. `dialZones` passes each lane's other `blocks` to
  `DayDial` as `held` (hours since lights-on, `open` while still held), which draws each as a red
  line (`--destructive`) along the middle of the zone's ring, edged in `--surface` and at least six
  minutes long. `TodayCard` adds "watering held" to the key while any zone has one, and the times
  to the clock's label. `controller-health.test.ts`, and `verify-dashboard.mjs` on the demo's day
  at 4 PM: Flower 1's zone 3, paused, and Flower 2's zone 2, held by its high EC.
- Docs: CS-707 in `docs/error-codes.json` and `ERROR_CODES.md` (the dashboard's Help, rebuilt),
  and `USER_GUIDE.md`.

## [1.6.8] - 2026-11-10

Integration and controller **1.6.8**.

- **The irrigation strategy is a proper sensor now.** What the controller follows was a value
  written straight into Home Assistant: on no device, and nobody could rename it or turn it off. It
  is now the Irrigation strategy sensor on the room's device, under the same id, so the controller
  finds it as before. The Marketplace's review asked for this.

### 🔧 Technical notes

- `sensor.crop_steering_<prefix>strategy_plan` is a `SensorEntity`,
  `CropSteeringStrategyPlanSensor` in `sensor.py`, built as Feed plan is: unique id
  `crop_steering_<entry_id>_strategy_plan`, the explicit entity id that the controller app,
  `health.py` and `run_store.py` read, on the room's device, named "Irrigation strategy". Home
  Assistant's review of the Marketplace submission (hacs/default#13655) found
  `StrategyManager._publish` writing it with `hass.states.async_set`, with no entity behind it.
- `_publish` keeps the snapshot as `StrategyManager.snapshot` and sends it with the
  `crop_steering_strategy_published_<entry_id>` signal (`strategy.SIGNAL`); the sensor writes it.
  The sensor platform is set up before the strategy manager, so the sensor hears the first publish,
  and one added later shows the manager's last snapshot. The attributes are the ones the controller
  reads, without the `friendly_name` that was written by hand: Home Assistant names the sensor
  after the room's device, "PHASE Control Irrigation strategy", as it names Feed plan.
- The controller app is unchanged. It reads the same id and attributes, and it treats an unknown
  or unavailable state as it treated a missing one.
- Tests: `tests_ha/test_strategy_plan_entity.py` checks the registry entry and the device, that
  each publish reaches the entity and a new name stays, and that the controller finds the snapshot
  for its room. In `tests_ha/test_upgrade_in_place.py` each of the three seeded old installs gains
  it under the same id, never `_2`. Against the old code the entity tests fail.
  `tests/test_strategy.py` has no `async_set` any more: its stand-in dispatcher writes what the
  sensor would. `docs/ENTITIES.md` documents `strategy_plan`.

## [1.6.7] - 2026-11-10

Integration and controller **1.6.7**.

- **Time zones read in the background.** A grow run names its time zone, and registering or
  importing one could make Home Assistant stop everything else while it read that time zone from
  disk. Each one is now read in the background, once, as the Marketplace's review asked.

### 🔧 Technical notes

- `run_store.py` no longer builds a `ZoneInfo` on the event loop, which for a new name reads the
  time zone database from disk. Home Assistant's review of the Marketplace submission
  (hacs/default#13655) found `mutate`'s `datetime.now(ZoneInfo(self.time_zone))`, and
  `normalize_record`'s `ZoneInfo(tz)` did the same for every run loaded, saved or imported.
  `RunStore._load_zones` reads the room's time zone at setup, and each one the records name before
  they are checked, through `dt_util.async_get_time_zone` (the executor), once a name.
  `normalize_record` takes that map and refuses a name that is no time zone with "Unknown time
  zone: …", where it let the bare `ZoneInfoNotFoundError` through before. On Home Assistant
  before 2026.11, `async_get_time_zone` raises `ValueError` for a malformed name; that is caught
  too. `_records` is a coroutine now.
- Tests: `tests_ha/test_run_time_zones.py` registers and imports runs in a real Home Assistant
  while an audit hook notes each time zone file the process opens, and whether the event loop
  opened it. On the old code, importing a run in `Pacific/Chatham` opened
  `/usr/share/zoneinfo/Pacific/Chatham` on the event loop. It also has `Mars/Olympus`,
  `../etc/passwd` and `/etc/localtime` refused, on every Home Assistant version tested.
  `tests/test_runs.py` checks that each name is asked of `async_get_time_zone` once, and
  `tests/ha_stubs.py` stands in for it.

## [1.6.6] - 2026-11-08

Integration and controller **1.6.6**.

- **Ready for Home Assistant 2026.11 and its Marketplace.** PHASE Control is now tested on Home
  Assistant 2026.11, where the Marketplace replaced HACS, and the README and the install guide say
  how to install and update it from there. The restart message after an update no longer names HACS,
  and PHASE Control now gives Garden & plants as its category.
- Bug fixes and improvements.

### 🔧 Technical notes

- Tests: `verify-dashboard.mjs`'s Overview pair check reads Coming up's and the clock card's heights
  in one `evaluate`, once four reads 50 ms apart agree (3 s at most), for the pair, opened and
  closed again. The clock card is drawn before `useWidth` has its dial's width, at 300 px, and grows
  20 px a redraw later, when it has. The checks above open the Overview from the activity log a
  moment before, and two `getBoundingClientRect` calls in turn read either side of that redraw: it
  failed pull request #194's run and the public repository's Validate on the v1.6.5 release commit.
  With the redraw forced between the two reads, the old read failed 9 runs of 40, at 434 px against
  454, and the new one none.
- Tests: a third leg of the Real Home Assistant job, ` - newest Home Assistant`, runs `tests_ha` on
  Home Assistant 2026.11.0 with `pytest-homeassistant==2026.11.0`, the plugin Home Assistant
  publishes itself from 2026.11. pytest-homeassistant-custom-component stopped at 2026.10.4, and its
  releases do not load on 2026.11 (its `common.py` imports `_clear_logger_overwrites`, which the
  logger component no longer has). The tests import Home Assistant's helpers from
  `tests_ha/ha_testing.py`, which takes them from whichever plugin is installed, and
  `tests_ha/pytest.ini` turns respx's pytest plugin off: it loads `httpx` before Home Assistant can
  put `httpx2` in its place. All 240 tests pass on 2026.11.0, 2026.9.3 and 2026.5.0, and on
  2026.11.0 Home Assistant logs no deprecation for the integration.
- Integration: `manifest.json` lists `"categories": ["garden_plants"]`, the integration category for
  irrigation, plant sensors, hydroponics and greenhouses. That clears the one warning the HACS
  action gave, "The integration manifest has no categories", and the catalog publishes it for the
  Marketplace. Older Home Assistant ignores the key: `tests_ha` passes on 2026.5.0, 2026.9.3 and
  2026.11.0 with it. `tests/test_hacs_ready.py` holds the category.
- Integration: the config flow's `restart_required` abort says "An update replaces the files", and
  the Configure notice "a downloaded update", where both named HACS. The docstrings of
  `config_flow.py` and `whats_new.py` name the Marketplace beside HACS.
- Docs: the README (What you need, Install step 1, Updating), `docs/INSTALL.md` (requirements,
  guided installation, upgrading), `docs/troubleshooting.md` and `docs/RELEASING.md` name the
  Marketplace beside HACS. The `hacs_repository` My link stays: it opens HACS before Home Assistant
  2026.11 and the Marketplace from then on. `docs/RELEASING.md` says how soon a box sees a release:
  from a link, every 48 hours and only with a GitHub account connected; once the catalog lists the
  repository, within the catalog's 4 hours and the Marketplace's 6.

## [1.6.5] - 2026-11-05

Integration and controller **1.6.5**.

- **A zone waiting for a refill that's about to start is waiting, not in trouble.** With automatic
  refills on, a shot that would take the reservoir under its minimum waits a minute or so for the
  refill the controller starts next. Meanwhile Needs you called the zone Critical, "needs
  attention", with its reason cut off mid-word. It is now an Info, "is waiting", as for a refill
  already under way; the Reservoir card shows the level.
- **A reservoir whose level holds still between waterings has its refill estimate.** Home Assistant
  records the level only when it changes. In a room that waters only in its morning ramp, nothing
  changed in the first hours of the last day, so the estimate said it needed about a day of recorded
  level, and the Overview left it out from mid-morning until the small hours. The level held from
  before the day counts as recorded now.

### 🔧 Technical notes

- Dashboard: `zoneLabelWords` reads the controller's `waiting for a reservoir refill: …` hold
  (`_reservoir_block`, when a refill can start) as one that ends by itself: the label `Waiting:
  waiting for a reservoir refill` and an Info notice. Its why runs past the 80 characters a zone's
  label keeps (`zone_status_label`, `controllerZoneLabel`) and is left to the Reservoir card. A
  refill that can't start is still the room's CS-704 warning. `controller-health.test.ts`.
- Dashboard: `refillEstimate` takes the recorded level to reach back to its earliest reading, the
  level in force before the day included (Home Assistant's history gives it at the start of each
  read), not to its first reading inside the day. `refill-estimate.test.ts`.

## [1.6.4] - 2026-11-05

Integration and controller **1.6.4**.

- **A room without a moisture reading says so.** When a room's probes read nothing, it is watered on
  a timer, a shot every 90 minutes, or with the shots of a zone whose probe works. Between those
  shots its line on the Overview said "Holding: all zones in band", beside a warning that the
  readings were unavailable, and Coming up said nothing more was expected before lights-on. Now the
  line says No moisture reading, in amber: which zones, how they are watered meanwhile and when the
  next timer shot is. Coming up lists that shot, each zone's card gives its time, and the room's line
  shows at the top of every other page too.
- **A reservoir that holds watering says so.** With automatic refills off, a reservoir under its
  minimum holds every shot, which the controller's notification said only once a shot came due and
  waited, and the dashboard said only as "Holding" on the room's line. From the moment the room's
  next round of shots would take the reservoir under its minimum, with nothing to refill it by
  itself, the room's line now reads Not watering with what to do, Needs you lists it as a warning,
  and the Reservoir card, and the tank card on Feed, turn orange and say Watering held.

### 🔧 Technical notes

- Controller: `current_decision` gains `blind`, the zones without a moisture reading that are
  neither watered nor held this pass, worded by `_no_reading_words` (on a timer and when its next
  shot is, or whose shots it takes). Its state takes the first of them before "Holding — all zones
  in band". A zone watered on a timer publishes its next timer shot on `zone_N_waiting_for_app` in
  its own phase (rule `blind_timer`, `in_min`, `every_min`), its one-valve followers the same, and
  `next_text` words it for the log and the vitals. `test_no_reading_line.py`.
- Dashboard: `roomStatus` says a decision's `blind` entries as "No moisture reading" in a new amber
  `warning` tone (the Overview's line, the rooms column, the room chips and the status lines on
  other pages). `waitingText` and Coming up's `controllerShot` take the `blind_timer` rule.
  `controller-health.test.ts`, `coming-up.test.ts`, `waiting-for.test.ts`.
- Docs: CS-102 in `docs/error-codes.json` and `ERROR_CODES.md`, and `USER_GUIDE.md`.
- Controller: the batch status publishes `watering_held` (`{"why", "cannot"}` or null) every pass,
  from `_watering_held`: the next round of shots would take the reservoir under its minimum
  (`_refill_due`) and it can't refill by itself (`_refill_cannot`, which `_reservoir_block` now uses
  too). CS-704 still comes once a shot waits. `test_nutrient_batch.py`.
- Dashboard: `reservoirHold` reads it, or an older controller's "reservoir too low" decision.
  `roomStatus` says Not watering with a link to Feed, `buildRoom` raises one warning for the room in
  place of each held zone's "needs attention", and `ReservoirSummary` and `TankStatus` take
  `data-held`: a border in `--attention`, Home Assistant's warning orange (a shade darker on a light
  theme, for 3:1 against the card and the page), and a Watering held badge in it with a warning
  sign. `controller-health.test.ts`.
- Docs: CS-704 in `docs/error-codes.json` and `ERROR_CODES.md`, and `USER_GUIDE.md`.

## [1.6.3] - 2026-11-04

Integration and controller **1.6.3**.

- **A probe that holds still stays in a one-valve room's reading.** In a room whose one valve waters
  every zone, a zone whose moisture hadn't changed for 20 minutes left the room's reading, and the
  room's moisture jumped to the other zones'. On a quiet night a probe can hold still for an hour or
  more, and those jumps passed for a dryback: a room left its morning dryback early, or set its
  overnight line from a 100% reading. Such a zone now stays in the room's reading for up to 2 hours.
  A reading of 100%, the top of the scale, and one under the rescue level still leave after 20
  minutes. The notification that the reading hasn't changed comes when it always did and says the
  reading is still in use, and the zone's card shows it for as long as the controller uses it.
- **A one-valve room's peak comes from its zones' own.** The day's peak, which the morning dryback
  and the overnight line count from, was the room's highest reading. A zone leaving the reading left
  its peak behind: a probe read 100% while another zone was out, the 100% stayed the day's peak, and
  the night was held to a 60% line where about 52% was right. Each zone now keeps its own highest reading
  of the day, and the room's peak is those of the zones in its reading, made one as their readings
  are (the lowest of them, on Lowest). The reading and the peak it dries back from are now always of
  the same zones, so a zone dropping out or coming back no longer looks like a dryback.
- **A moisture reading that hasn't changed says what its EC did.** The notification for a reading
  that has stayed the same (CS-101) always said the controller couldn't tell a working probe from one
  that had stopped. Moisture and EC come from one probe in most rooms, so it now looks at the zone's
  EC too. If that kept changing, the probe is probably still working, and the notification says
  so: at 100% it says that is the top of the probe's scale, which a probe sitting in water reads, and
  what to check; lower, that the moisture is probably just steady. If the EC hasn't changed
  either, it says that too.

### 🔧 Technical notes

- Controller: `STILL_KEEP_MIN = 120`. `_group_readings` reads each zone's moisture with that bound
  through `_read_aged` (`_read_sensor`'s reading and its age in minutes; `_read_sensor` now wraps it)
  and returns the zones kept though unchanged for more than 20 minutes (`still`). One at 100% or under
  zone 1's `p3_emergency_vwc_threshold` is out after 20 minutes as before, and EC keeps its 20 minutes.
  `_report_unread_zones` raises CS-101 for a `still` zone after the same `BLIND_GRACE_MIN`, saying the
  reading stays in for 2 hours. A room with a valve for each zone is unchanged. `test_one_valve_room.py`.
- Dashboard: in a one-valve room a zone's moisture is current for up to 2 hours while the controller
  reports and its `zone_N_safety_status` `vwc` (the reading it steered by) is a number
  (`review-regressions.test.ts`).
- Docs: CS-101 in `docs/error-codes.json` and `ERROR_CODES.md`, the one-valve section of
  `USER_GUIDE.md`, and the CS-101 row of `troubleshooting.md`.
- Controller: per-zone state `own_peak` (None in `_fresh_zone`, loaded when a finite number, saved).
  `_group_peak` raises each zone's `own_peak` to its reading every pass and sets the first zone's
  `peak` to those of the zones with a reading, combined with zone 1's `vwc_method`; a zone with none
  (a file from before it) starts from the room's peak, so an upgraded room keeps it. `_restart_own_peaks`
  starts them again at P0, the engine's and one picked by hand. `test_one_valve_room.py`,
  `tests/test_state_migration.py`.
- Controller: `_unreadable` takes the zone's fused EC (`ec_entity`) and returns (code, sentence,
  advice) (`_probe_why`). `_unchanged` words CS-101: an EC changed within the same 20 minutes is a
  probe probably working, steady (`_WORKING_ADVICE["steady"]`) or at 100% the top of its scale
  (`["top"]`); an EC unchanged too adds ", and so has its EC"; no EC reads as before. The code, its
  title and its repeat window are unchanged, so an EC that changes now and then cannot re-raise it.
  CS-101's own advice adds a quiet night. `test_error_codes.py`, `test_one_valve_room.py`.
- Docs: CS-101 in `docs/error-codes.json` and `ERROR_CODES.md`.

## [1.6.2] - 2026-11-03

Integration and controller **1.6.2**.

- **One room refills at a time.** Two rooms whose refills came due in the same minute filled their
  reservoirs at once from the one water supply. A fill is timed, so each got less water than its doses
  were mixed for, and both batches came out too strong. A refill that comes due, or is asked for,
  while another room's reservoir is taking fresh water now waits until that fresh water stops, then
  starts. The log says so once, and the Reservoir page says why a batch cannot start meanwhile.
- **Refills: one at a time, or alongside other rooms.** Settings → General → Refills chooses, for a
  room that can refill: **One at a time**, the default, or **Alongside other rooms**, for rooms with
  their own water supply. Two rooms fill together only when both are set alongside.

### 🔧 Technical notes

- Controller: `_fill_wait(room)` names another room whose batch is running its fresh water (a step
  other than idle, with `fill_end` set). `_batch_idle` then leaves a Mix a Batch Now press unread, so
  it starts once that fresh water stops (within `BATCH_REQUEST_S` of the press, as any press), and
  keeps a refill due counting, so it starts at the first pass after; `_fill_waits` logs it once.
  `batch_status` `blocked` says it while no other reason does. A room whose reservoir only mixes or
  doses holds no other room's refill. `test_nutrient_batch.py`: two rooms due in the same pass refill
  one after the other, and the waits for a refill due, one asked for and one asked for too long ago.
- Integration: room switch `switch.crop_steering_<prefix>refill_one_at_a_time`, "Refill One Reservoir
  at a Time", on by default and on an upgraded room (`tests_ha/test_refill_one_at_a_time.py`).
- Controller: `_fill_wait` keeps a refill waiting only when either room's switch is on
  (`_fills_alone`: on when missing or not answering).
- Dashboard: Settings → General → Refills (`room.refillOneAtATime`), for a room that can refill
  (`canRefill`) when there is more than one room; written at once, as Notifications is. The demo has
  it on. `model.test.ts`, and verify-dashboard's settings check.

## [1.6.1] - 2026-11-02

Integration and controller **1.6.1**.

- **Today says when EC changes a shot's size.** The controller sizes ramp and maintenance shots by
  the root-zone EC against the phase's EC target: under half of it, a shot goes in halved; well over
  it, bigger, to dilute. Nothing said so: a room whose ramp was set to start at 5% saw every shot go
  in at 2.5%. The first P1 shot, each P1 shot's step and the P2 shot size now say what they go in at
  while EC sizes them, and each such shot's line in the log and Today's events says the size it was
  set to and why.
- **A switch to stop EC changing shot sizes.** EC shot sizing, beside EC stacking on Today, is on as
  shots always were. Off, ramp and maintenance shots go in at the size set, for probes whose EC
  reads far from the substrate's, such as bulk EC against pore-water targets, which halves every
  shot. The EC flushes, dilution shots and the ramp's EC check carry on either way.

### 🔧 Technical notes

- Engine: `ec_scale(ec, target)` is the factor `ec_adjust` sizes a shot by (unchanged tiers).
  `decide()` adds `ec_sized()`'s note to a P1 ramp or flush shot's reason and a P2 top-up's when EC
  changes its size (`… | EC 0.62 under half the 5 target: 5% halved to 2.5%`); a shot that goes in as
  set keeps its reason as before. `ec_sizing(snapshot, params)` gives the reading it sizes by and each
  phase's target and factor. `crop-steering-engine/tests/test_ec_sizing.py`.
- Controller: `_publish_waiting_for` adds `ec_sizing` to `zone_N_waiting_for_app` (`null` without a
  probe or with the room off; a one-valve room's other zones get the first zone's). `log_words.shot`
  puts the note in plain words: `halved from 5% because root-zone EC 0.62 is under half its 5
  target`. `test_log_words.py`, `test_waiting_for_published.py`.
- Dashboard: `lib/ec-sizing.ts` reads it (`readWaiting` carries it as `Waiting.ecSizing`) and words it
  under the first P1 shot, each P1 shot's step and the P2 shot size, with the millilitres a plant and
  the time at the drippers of the size that goes in. The demo publishes it as the engine would.
  `ec-sizing.test.ts`, `waiting-for.test.ts`, and verify-live's check of the notes.
- Integration: room switch `switch.crop_steering_<prefix>ec_shot_sizing`, "EC Shot Sizing (shots
  scaled by root-zone EC)", on by default and on an upgraded room. `tests_ha/test_ec_shot_sizing.py`
  proves it on a fresh and an upgraded install, and that the controller reads it.
- Engine: `ZoneParams.ec_sizing` (default True). False: `decide()` and `next_shot_size` size routine
  shots by no EC (as set, with no EC note), and `ec_sizing()` gives each phase's factor as 1. The
  flushes, dilution shots and P1's EC check are unchanged.
- Controller: `_params` reads the switch into `ec_sizing`, on when it is missing or not answering.
- Dashboard: `EcShotSizingControl` beside EC stacking on Today, switched after a review
  (`room.ecShotSizing`); hidden without the switch. `model.test.ts`, and verify-live's check that it
  turns off.

## [1.6.0] - 2026-10-26

Integration and controller **1.6.0**.

- **Estimated refill by.** Feed → Reservoir and the Overview's reservoir card say when the reservoir
  is expected to reach its minimum: "Estimated refill by" where the controller refills it, "Estimated
  refill needed by", with when the reminder comes, where it is refilled by hand. It goes by how fast
  the level fell over the last day, refills left out, so it needs no tank size.
- **Each zone on one valve shows its own water.** In a room where one valve waters every zone, the
  other zones showed the first zone's water today instead of their own. Each now counts what its own
  drippers gave. Watering itself was never affected.
- **A reservoir refill no longer reads as Critical.** A zone waiting for a batch, another room's
  refill or its settings to load shows as information, saying watering carries on by itself. A hold
  someone set (a paused zone, a manual override, an external hold) is a warning saying how it
  resumes, and only a fault stays Critical.
- **Steering mode through flower, in Help.** The Athena Handbook's steering for each stage of flower
  and its dryback: stretch Generative, bulk Vegetative, and finish a generative dryback with
  vegetative substrate EC, with where each zone's mode is set.

### 🔧 Technical notes

- Dashboard: `refillEstimate` (`lib/refill-estimate.ts`) takes the level sensor's last 24 hours as
  quarter-hour medians, leaves out any rise over 3 points (a refill), and walks the day's falls
  forward from now until the level reaches the minimum (0 without one), up to 30 days; without about
  a day of recorded level, or with hardly any use, it says why instead. `useRefillBy` reads 25 hours
  of the level every 10 minutes while shown, and works the reminder's time out the same way. The tank
  card has an Estimated refill by row ("needed by", with the reminder's time, unless the controller
  refills it: `LevelSource.selfRefilling`), and the Overview's reservoir line leads with it.
  `levelReadings` is shared with the level chart. `refill-estimate.test.ts`, and verify-tank-status.
- Controller: `daily_vol` is no longer in `_FOLLOWED`, so a one-valve room's other zones keep the
  water `_count_shot` gives each (its own flow's worth, `_shares`) instead of copying the first
  zone's every pass; `_follow_lead` zeroes a zone's own count when the first zone starts a new
  grow-day. Its water history was already its own. `test_one_valve_room.py`.
- Dashboard: `zoneLabelWords` labels a hold that ends by itself (`refilling its reservoir (…)`,
  `waiting for …'s reservoir refill (…)`, `waiting for its settings to load`) `Waiting: …`, and
  `setHoldWords` words a hold someone set (`zone disabled`, `manual override`, a one-valve room's
  other zone paused or on override, `external hold (…)`). `buildRoom` gives the first an Info notice
  ("… is waiting"), the second a Warning ("… isn't being watered"); every other hold stays Critical
  ("… needs attention"). A batch that fails still raises CS-701 to CS-705, and a zone a hold leaves
  dry CS-207. The demo holds a room's watering zones while its batch runs, as the controller's
  `_batch_hold` does. `controller-health.test.ts`, and verify-dashboard's reservoir check.
- Dashboard: Help's Steering mode through flower panel (`FlowerSteering`, `pages/help.tsx` and
  `help.css`) lists the Athena Handbook's Irrigation Strategy Targets for flower (p. 40): stretch,
  weeks 1-4, Generative, 40-50%; bulk, weeks 5-7, Vegetative, 30-40%; finish, weeks 8-9, Generative
  for the dryback with vegetative substrate EC, 40-50%. verify-dashboard's help check reads its rows.

## [1.5.2] - 2026-10-24

Integration and controller **1.5.2**.

- **Automatic targets judge the morning ramp once it is over.** A probe that feels the water half an
  hour after a shot, or a ramp that sits flat for a couple of shots before it climbs again, no longer
  pauses a zone's automatic targets with CS-404. One grow raised it on three mornings whose ramps
  all went on to reach their target. A ramp that ends well under the zone's peak, or never lifts the
  reading, still raises it.

### 🔧 Technical notes

- Controller: `auto_setpoints.ramp_outcome(learn, phase, vwc)` decides a plateau mid-ramp only near a
  peak the zone has held, after a real climb; flat shots far under that peak leave the outcome
  `pending` while P1 goes on. Once the engine has ended the ramp (P2 or P3), `suspect` is a ramp that
  ended more than `SUSPECT_DROP_PTS` under the learned peak, judged at the reading now because the last
  shot has not settled yet, or, with no peak learned, one that never climbed `MIN_CLIMB_PTS`. CS-404's
  reason reads "the ramp ended at …". The learned state's shape is unchanged.
  `test_a_ramp_that_reads_late_or_sits_flat_and_then_reaches_its_target_is_not_suspect` replays a
  grow's 24 October ramp.
- Docs: CS-404 (`docs/error-codes.json`, shown in Help) says when a ramp is judged and lists drip lines
  that drain between shots as a cause; HOW_IT_WORKS describes the judgement.

## [1.5.1] - 2026-10-22

Integration and controller **1.5.1**.

- **Rooms in the order you choose.** **Settings → General → Appearance → Room order** moves a room
  up or down the list, for everyone who opens the dashboard, on every device: the rooms column, the
  room chips on a phone, *Open on* and the room list in Rooms & hardware follow it. Until an order is
  chosen nothing moves: the first room set up comes first, then the others by name, which listed a
  room set up later (Room 1 after Room 2) second.
- **Setup says which EC reading to map.** A probe can give a raw conductivity, a bulk EC and a
  pore-water EC (pwEC), and they differ a lot. The EC targets are pwEC, the Athena Handbook's
  Substrate EC, so the setup wizard and Rooms & hardware now ask for it, and Rooms & hardware lists
  pwEC readings first. A bulk EC reads lower than the water at the roots, and lower still as the
  substrate dries: mapped as EC, it made the controller give smaller shots and never dilute.

### 🔧 Technical notes

- Integration: `room_order.py` keeps one order for the installation (store
  `crop_steering.room_order`, `{"order": [prefix, …]}`) and registers `room_order_save` (`rooms`:
  room ids, each an existing room, once; an administrator, or an automation). Each room's descriptor
  publishes `room_position`, its place from 0 or null until an order names it, and publishes it
  again on every save. The order loads before the room's entities and unloads with the last room.
  `tests_ha/test_room_order.py`; `test_admin_only.py` and `test_non_admin_user.py` list the service.
- Integration: every zone's EC field (`zone_N_ec`, in the wizard's `zones` step and Configure's
  `edit_zones_map`) is labelled "Zone N EC probe(s), pore-water (pwEC)", and its tooltip asks for
  pwEC, an estimated one being fine, and not bulk EC or a raw conductivity, leaving EC unmapped if
  that is all a probe gives. `test_every_zone_ec_field_asks_for_pore_water_ec_and_not_bulk_ec`.
- Dashboard: `discoverRooms` lists the rooms an order names first, by `room_position`, then the
  rest as before. `roomOrderOffered` (a descriptor publishes `room_position`) shows the order in
  Settings (`RoomOrder`); Rooms & hardware's room select follows it, archived rooms after. The demo
  publishes `room_position` and saves an order as the integration does. `model.test.ts`, and
  verify-dashboard's "settings: the rooms are listed in the order chosen there, everywhere".
- Dashboard: `MappingPicker` takes a `hint` (a line under its label, which describes its Map button)
  and `choosing` (the same in full, in the picker). Rooms & hardware ranks EC candidates by name:
  pwEC or "pore" first, then any other EC, then "bulk" and "conductivity". The demo's probe gives a
  bulk EC and a raw conductivity beside its estimated pwEC; verify-workspace checks the line and
  the order.
- Controller: unchanged; it never reads the room order, and it already reads the EC it is given as
  pore EC.

## [1.5.0] - 2026-10-22

Integration and controller **1.5.0**.

- **One valve for every zone.** A room whose zones have no valve each, only the pump and one valve
  that waters them all (a fertigation valve), can be set up as *a pump, then one valve for all the
  zones*. Its zones keep their own probes, cards and charts but share every shot: the controller
  decides once, on all their readings, and counts the shot on each, so they share one phase and one
  set of targets. The setup wizard asks how a room is plumbed with its zone count, then only for the
  valves and switches that plumbing has.
- **A setup change no longer strands a room.** The controller takes a saved change on within a
  minute, not five, and one that changes no switch (a sensor such as the tank's, a name, a size)
  saves and is taken on with watering on. A change that remaps a switch asks for watering off, in
  plain words, and watering then waits for the controller rather than holding the room when it is
  switched back on too soon.
- **Steering says when it is on hold.** A room switched to Steering that waters nothing reads
  **Steering · on hold** in amber, and its clock and Coming up expect no shot from it.
- Bug fixes and improvements.

### 🔧 Technical notes

- Controller: `_check_setups`, every pass, reads each room's own descriptor and takes a newer
  revision through the gate; the five-minute re-scan (`rediscover_seconds`) still finds new rooms.
  `_switches_alike` compares fingerprints without the reservoir's distance sensor and the feed
  sensors of before 2.26.0, an undeclared plumbing read as the layout its pump and main line imply:
  a change that switches nothing differently is adopted with the engine switch on, though running
  hardware still holds it. `SETUP_WAITING` and `SETUP_RUNNING` replace "Setup changed; disarm
  current and requested engine flags and verify hardware OFF" in the zone status, the heartbeat's
  `setup_pending` and CS-207's "Blocked by"; CS-201's notification says what to do in those words.
  `test_setup_change_taken_on.py`.
- Integration: `setup_api.switch_map` (the switches, the plumbing, an undeclared one as inferred,
  the zones in use and `active`); `save_setup` checks `safety_blockers` only when it changes, so a
  rename, a probe, the reservoir's distance sensor or a size saves with watering on.
  `tests_ha/test_setup_change_with_watering_on.py` saves a rename with watering on and the real
  controller takes it on in a pass; a remapped valve is refused while watering is on, and taken on
  one pass after watering goes off.
- Dashboard: `changesSwitches` (`lib/setup-changes.ts`) mirrors `switch_map`. Rooms & hardware asks
  for watering off (`data-switching`) only for a change that maps a switch differently, listing what
  still reads on in plain words ("Watering is on."). `roomStatus` words a waiting setup change
  plainly, with `ModeButton` (**Switch watering off…**, the mode pill's Watching only review) while
  watering is on; a zone held for it reads **Setup change waiting** and raises no zone notice of its
  own. The demo refuses a save as the integration does. CS-201's help says the same.
- Dashboard: `setupWait` (`lib/model.ts`) says when the controller takes on a saved change it has
  not yet (the heartbeat's `setup_revision` below the descriptor's, the heartbeat fresh): "within a
  minute", or once the hardware it names as running reads off. Until then the mode pill's Steering
  option, **Start steering…** (`ModeButton`) and Rooms & hardware's watering switch (`WateringPower`)
  are disabled and say why, and the Watching only line says what it waits for. The demo's controller
  takes a saved change on at its own next pass (`DEMO_PASS_MS` after the save, however often the
  dashboard refreshes), with watering on only when it switches nothing differently.
- Dashboard: `onHold` (`lib/room-mode.ts`) is the room's switches saying Steering while `roomStatus`
  is `stopped` or `stale`. The mode pill (`data-held`, its label "Steering, on hold") and the rooms
  column's mode then read "Steering · on hold" in the warning tone, and the Zones heading "none
  watering: the room is on hold". `comingUp` no longer lists the controller's own next shot for a
  held zone (`next.basis` "held"), as the clock's ticks already did not: the controller publishes
  what a zone waits for even while a hold keeps it from acting. `verify-live` stages a held room.
- Dashboard: `useBalancedRows` (`lib/use-balanced-rows.ts`) gives a grid of cards the columns that
  make every row the full width and the rows as even as they can be, from its measured width and the
  card's least width (`--card-min` in its CSS); until it is measured, `auto-fit` lays it out. It
  replaces `repeat(auto-fill, …)`, which kept empty columns, on `.zone-week-days`, `.res-dosers`,
  `.schedule-blocks` and `.stock-grid`. A `verify-dashboard` check holds the four to one full row at
  1920 px and four stock tanks to two and two beside the rooms list.
- Controller: `ONE_VALVE_LAYOUTS` (`pump_one_valve`: a pump, no main line, every zone's valve the
  same). `_valve_group` makes the first zone's pass the room's: `_group_readings` combines every
  zone's fused VWC and EC with that zone's `vwc_method`/`ec_method` (`combine_readings`, the copy of
  `calculations.combine_probes`), `_follow_lead` copies its phase, peak, counters and EC steer to
  the others, and `_shares`/`_count_shot` count the shot on each zone by its flow, frozen before
  the valve opens. `_blocked` and `_wait_shot` read every zone's enabled and manual-override
  switches; a phase or a test shot asked for on any zone is the room's; `_shot_litres` and
  `_plan_next_round` count the room's water; `_report_unread_zones` still reports a zone's dead
  probe. `plumbing_hold(hw, zones)` holds a one-valve room whose zones map different valves, and
  two zones on one valve under any other layout, declared or not. `test_one_valve_room.py`.
- Integration: `plumbing.ONE_VALVE_LAYOUTS`. The config flow asks the plumbing with the zone count
  (`manual_zones`, `edit_zones`: `_count_schema`), then the shared valve once (`shared_valve`, mapped
  on every zone by `_build_zones`) or each zone's, and only the switches the layout has
  (`_hardware_schema(plumbing)`). `prepare_setup` resolves the layout before the zones: a one-valve
  room's zones share its valve, every active zone must use it and no other room may;
  `check_plumbing=False` lets the wizard check the zones before it asks for the pump.
  `tests_ha/test_one_valve_room.py` takes the wizard to the descriptor and the real controller's one
  shot, and Rooms & hardware's refusal of a second valve.
- Dashboard: `ONE_VALVE_LAYOUTS`/`oneValve` (`lib/plumbing.ts`) and `oneValveRoom` (`lib/model.ts`).
  Rooms & hardware maps **Valve for every zone** once beside the pump (the zones without a valve
  picker), the diagram draws it, and saving checks every zone uses it; the demo saves it as the
  integration does. In a one-valve room Coming up and the clock follow the first zone's lane as "All
  zones" (`comingUp`/`dialZones` `shared`), the room's shots today are a zone's rather than their
  sum, Today's targets has one **Every zone** chip whose changes are reviewed on every zone, and the
  Schedule's edits, pause, manual override, phase moves, probe reading and the test shot apply to
  every zone. CS-202's help names the two valve holds. A `verify-dashboard` check sets a room up
  this way and follows it to the Overview, Today's targets and the test shot.

## [1.4.0] - 2026-10-19

Integration and controller **1.4.0**.

- **Coming up lists the shots ahead.** Every shot the zone's chart expects for the rest of the
  grow-day is listed, marked predicted, and zones firing together share a line. The next shot
  follows what the controller itself has said (its own trigger, and the wait it has left), so it
  matches the zone's card.
- **The clock says what comes next.** Its middle shows the next shot and which zones, and when the
  lights next change, in place of the time. Lights-on and lights-off are labelled where they fall,
  and the shots expected for the rest of the day show as ticks on each zone's ring. Coming up stops
  at the clock card's height, with **Show more** for the rest.
- **A wide zone card shows the day's numbers.** With one zone across the page, its card adds
  today's peak and when, the dryback from it so far, and the last shot with what it gave.
- Bug fixes and improvements.

### 🔧 Technical notes

- Dashboard: `comingUp` lists the projection's shots (`lane.projection.shots`) after each zone's
  next shot, until the next lights-on: Ramp-up shot N, Maintenance shot, Dryback hold shot or Rescue
  shot, each (predicted); none for a zone that is stopped or held. A next shot timed from the
  readings stands for the projection's first; the projection's shots of one top-up (closer than 10
  minutes, outside P1) are one line; zones at about the same time are one line.
- Dashboard: `controllerShot` reads the controller's waiting-for conditions (`p2_topup`,
  `p1_ramp`, `p3_hold`, `p3_emergency`): the trigger it compares with, which it moves for EC, and
  the wait it has left. The dashboard's own estimate fills in only what the controller hasn't said,
  timed to that trigger, and no longer says a shot is due that the controller says is not.
  `coming-up.test.ts` covers both.
- Dashboard: the Today card's `DayDial` middle (`center`: label, value, note, foot) is Coming up's
  first shot (`Upcoming.shot`; `estimate` marks a predicted or dry-down time, written ≈), the
  zones due with it, and the lights' next change; with no shot left, the lights. Its labels are
  lights-on, lights-off (`data-lights`) and midnight unless it is within 1.5 h of either, each as
  far out as its text is wide in that direction. `DialZone.planned` carries each expected shot's
  phase and is drawn in its colour (`.dial-planned`): the `dial-shot dial-ahead` notch it replaces
  was the card's colour on a band faded to 0.32. None for a stopped or held zone. The legend's
  "Rings, outside in" line is left out for one zone.
- Dashboard: side by side (768 px and wider), `.coming-up` has `contain: size` until it is opened,
  so the Today card (`align-self: start`) sets the pair's height; `ComingUp` measures the rows that
  fit (a `ResizeObserver`) and hides the rest whole (`data-clipped`). **Show N more** /
  **Show fewer** (`.upcoming-more`, `aria-expanded`) at the foot of the list replaces the
  heading's "N more today". `verify-dashboard.mjs` checks the middle, the labels, the ticks against
  the predicted shots, the pair's height, and the button.
- Dashboard: a zone card 640 px or wider (a container query on `.zone-card`) shows `zoneToday`:
  Peak today and when (`dayDryback`'s peak since lights-on), the Dryback from it (relative, as the
  controller counts it), and the Last shot with what it gave at the configured flow (`lane.water`,
  per plant when Water today is). `verify-dashboard.mjs` checks them at one zone across and two.

## [1.3.1] - 2026-10-17

Integration and controller **1.3.1**.

- **Watching only says how to start watering.** A room that is Watching only says so where it says
  it isn't watering, with a **Start steering…** button, on the Overview and at the top of every
  page. Its zones no longer raise a Critical "needs attention" card, and the Zones heading no longer
  counts them as watering.
- **Zone cards fill the page.** On the Overview, one zone's card takes the whole width, two share
  it, three take a third each, and more tile beneath in rows of three. A tablet shows two a row, a
  phone one.
- Bug fixes and improvements.

### 🔧 Technical notes

- Controller: `_blocked` holds a zone with "watering off (Watching only)" when the room's engine
  switch reads off, and "watering switch unavailable" when Home Assistant cannot read it; both said
  "room off (kill switch)", which read like Room off. The words reach the zone status
  ("Blocked: …"), the decision sensor, CS-207's "Blocked by:" and Earlier today.
- Dashboard: `holdWords` and `zoneLabelWords` (`lib/controller-health.ts`) put an older
  controller's words the same way. A zone held for the engine switch reads **Watching only**, or
  **Watering switch unavailable** beside the room's own notice, and raises no zone notice of its
  own; any other hold still does.
- Dashboard: `roomStatus`'s Watching only line says so and carries `action.steering`.
  `StartSteering` (`overview-parts.tsx`) opens the mode pill's Steering review from the Overview's
  status row and from the selected room's status line on every page. Another room's line opens that
  room ("Open <room>"), since a write reaches only the selected room. The Zones heading says "none
  watering: the room is Watching only", and a zone card's foot "Not watering: the room is Watching
  only".
- Demo: switching a room's engine switch off holds its daytime zones as the controller does.
  `verify-dashboard.mjs` walks it: the row, no zone notice, another room's line, the review, Apply.
- Help: CS-207's causes and fixes use the dashboard's words (`docs/error-codes.json`, rendered
  `ERROR_CODES.md`).
- Dashboard: `.zone-cards` takes `data-columns`, its zones up to 3: one column, two or three of
  equal width, and more zones in rows of three. It was `repeat(auto-fill, minmax(300px, 1fr))`,
  which left a room's only zone a third of the page. `.zones-section` is a size container
  (`zones`): narrower than 940 px, three columns take two; narrower than 620 px, one.
  `verify-dashboard.mjs` counts the columns on a laptop, a narrow desktop, a tablet and a phone.

## [1.3.0] - 2026-10-17

Integration and controller **1.3.0**.

- **A new look on every page**, alike on a phone, a tablet and a computer: the room's day as a
  clock, what comes next, a card for each zone, and each zone's week in Insights. Feed has a Recipes
  tab, and **Settings → General → Open on** picks the room a device opens on.
- **How a room runs is one choice:** Steering, Watching only or Room off. The Overview, Today and
  the Schedule show whether a room follows its schedule or Today's targets, and EC stacking, Minimum
  P1 shots and resuming a zone paused in Home Assistant are on the dashboard now too.
- **Setting up a room asks less:** its name, zones, valves, probes, plumbing and lights hours.
  Everything else is set on the dashboard.
- **Only the room's own Watering switch turns watering on and off.** Two old, hidden switches that
  could stop it are gone, and so are old controls in Home Assistant that did nothing.
- Bug fixes and improvements.

### 🔧 Technical notes

- Dashboard: `haShell.toggle()` (Home Assistant's menu) has one button, the rail's **Home
  Assistant** at its foot, or More's row on a phone. `verify-ha-shell.mjs` opens HA's menu from both
  and fails on a second Home Assistant button anywhere. The sidebar docs (`HA_SIDEBAR.md`,
  `INSTALL.md`, `USER_GUIDE.md`) say where it is.
- Integration: `switch.crop_steering_<prefix>system_enabled` and `…auto_irrigation_enabled`, retired
  in 2.25.0 and kept hidden for controllers from 2.24.0 or before, are no longer created, and setup
  removes them from an existing room's entity registry (`_RETIRED`). `tests_ha/test_retired_switches.py`
  proves a new room has neither and an upgraded room loses both.
- Controller: `RETIRED_SWITCHES` and `_carry_retired_switches` are gone, so one an older integration
  left behind, off, neither holds a shot nor switches the engine switch off; CS-208 leaves the
  error-code list, and CS-207 no longer names Auto Irrigation among its causes.
- Dashboard: the status line no longer says "Not watering" for an off retired switch.
- Integration: the room-level `select.crop_steering_<prefix>irrigation_phase` and `…recipe_stage`,
  the `apply_recipe` / `save_recipe` services and `recipe.py` (the per-room recipe Store, left on
  disk, unread), `number.…p2_ec_high_threshold`, `…p2_ec_low_threshold`, `…ec_target_veg_p3` and
  `…ec_target_gen_p3`, and `sensor.…current_phase`, `…ec_ratio` and `…p2_vwc_threshold_adjusted`
  are no longer created, and setup removes them from an existing room's entity registry
  (`_RETIRED`). `tests_ha/test_removed_leftovers.py` proves a new room has none of them and an
  upgraded room loses all of them, with its EC targets kept.
- Integration: `light_entity` and `waste_switch` leave `HARDWARE_DOMAINS`, the configure flow's
  hardware step and its strings, and join `RETIRED_HARDWARE`, so a setup save drops them, and so
  does a save of the configure flow's zones and hardware. The pump and main line no longer need to
  differ from a waste valve, and setup offers no light entities as candidates.
  `tests_ha/test_configure.py` proves the form no longer asks for them and an older room's go on
  its next save.
- Dashboard: Rooms & hardware has no Room lights picker, and its batch-switch check no longer
  names a waste valve; the setup-change words (`setup-changes.ts`, from `HARDWARE_WORDS`) drop both.
- Dashboard: the model reads the room's `switch.crop_steering_<prefix>ec_stacking_enabled`
  (`RoomView.ecStacking`, added to the write allowlist) and each zone's `…zone_N_manual_override`
  (`Zone.override`, `overrideUntil` from `manual_override_expires_at`). `EcStackingControl`
  (`room-controls.tsx`) sits on Today beside `AutoSetpointsControl`. `OverridePill` and
  `ZoneOverrideReview` (`dashboard.tsx`) show the pause and switch the override off.
  `p1_minimum_shots` joins `ZONE_PARAMETERS`, with its words. The demo has both new controls.
- Controller: `log_words.SETTING_NAMES` names `p1_minimum_shots` "Minimum P1 shots" and
  `p1_maximum_shots` "Maximum P1 shots" (was "Most P1 shots"), as the dashboard's `setting-words.ts`
  does (`tests/test_log_words.py` holds the two together).
- Integration (`config_flow.py`): `_zone_schema` asks each zone only `zone_N_switch`, `zone_N_vwc`
  and `zone_N_ec`, and skips a zone archived on Rooms & hardware; `_hardware_schema` asks
  `plumbing`, `pump_switch`, `main_line_switch` and the lights hours. `_build_zones` keeps a zone's
  name, plant count, sizing, daily limit and archived state from the entry (a new zone: "Zone N",
  4 plants, active), and `_build_parameters` changes only the lights hours, so a Configure save no
  longer refills unasked fields with defaults. A new entry records `parameters` with the lights
  hours only (its numbers start from `DEFAULT_VALUES`, the old form's defaults) and no longer
  `features`, `installation_mode` or `config_method`, which nothing read. The options flow's menu is
  `edit_zones` and `open_dashboard` (an abort, `use_dashboard`, saying where the rest is);
  `edit_parameters` and `_number_range` are gone. Old entries keep what they recorded.
- Tests: `tests_ha/test_configure.py` proves the menu and forms ask only that, that a save keeps
  what Rooms & hardware set (name, plants, sizing, every number entity), that an upgraded room's
  untouched save moves nothing (three seeded fixtures), and that a save with a switch on is refused.
  `_save_zones` (`test_setup_entry.py`) names and sizes zones as Rooms & hardware does, for the
  tests that used to do it in the wizard.
- Dashboard, the redesign. Shell (`shell.tsx`): `Rail` (sections; Strategy's draft badge; the HA
  menu button when embedded), `RoomsColumn` (≥1280 px with more than one room: a `DayDial` mini
  clock, `roomMode` and `roomStatus` per room), `RoomChips` (narrower), `PhoneTabs` and the **More**
  page (`pages/more.tsx`), `SectionHeader` (title, tabs as `.segmented`, `LiveStatus`, refresh,
  `ActivityPanel`) and `RunningVersions` (Help, More; was the sidebar's). The columns run the page's
  full height with sticky inner columns. `Heading` keeps its title as a hidden `h2`.
- Dashboard: design tokens in `styles.css`: phase colours (`--phase-p0..3`, dark variants), six zone
  blues (`--zone-N`, also the history and water charts' colours), notice tones, `--schedule` and
  `--today-src`, lights on/off; `.card`, `.link-button`, `.button-quiet`, `.tone-badge`; `.panel`
  takes the card's look. Pills and the grow-day chart use the phase colours.
- Dashboard: the Overview (`pages/overview.tsx`, `components/overview-parts.tsx`): `ModeControl`
  (`lib/room-mode.ts`: `roomMode`, `modeChanges` onto `room_active` and the engine switch, reviewed),
  `TargetsSource`, `StatusRow`, `NeedsYou`, `TodayCard` (`components/day-dial.tsx`), `ComingUp`
  (`comingUp` from the lanes' next shots and projections), `ZoneCard` with `ZoneMiniChart`,
  `EarlierToday`, `ReservoirSummary` (`tank-status.tsx`). `day-timeline.tsx` splits into `useDayData`,
  `useLanes`, `WithLanes` and `DayChart` (one zone's lane with `zoneId`), which `ZoneDetails` shows.
  `TankStatus` moves to Feed › Reservoir. The metric strip, the zone table and the attention list go.
- Dashboard: Today (`pages/strategy.tsx`, `strategy.css`): `TargetsBanner` (`targets-banner.tsx`,
  also on the Schedule with its own words), zone chips and **Whole room**, the planning curve beside
  phase cards (one open at a time, the zone's phase first; the curve marks it), `.scale-words` from
  `estimatePercent` and the peak target, and a dark sticky draft bar. The workflow steps, the zone
  aside, the phase filter and **Expand preview** go.
- Dashboard: the Schedule's status chip, `.segmented` Weeks/Days and cells coloured from the P1 green
  to the P3 indigo by balance, with a key. Insights › Zone: `lib/zone-week.ts` (`weekDays`,
  `weekFindings`, with `zone-week.test.ts`) over `useEarlierDays`' traces, `components/zone-week.tsx`
  (findings, small multiples, trend tiles); the reference tiles go. Water: zone chips for the shot
  calculator. Feed: a `recipes` page (`Reservoir` with `view`), sharing the reservoir's draft
  (`SHARED_DRAFT` in `App.tsx`: no discard prompt between the two). Rooms & hardware:
  `PlumbingDiagram` (`plumbing-diagram.tsx`). Settings → General → **Open on**
  (`lib/default-room.ts`, per browser; a `?room=` link still wins). The tour points at the new places.
- Dashboard: the seven browser checks follow the new layout, and the README's screenshots are
  retaken from it.

## [1.2.0] - 2026-10-16

Integration and controller **1.2.0**.

- Each zone on the Overview has a ⋯ menu: move it to another phase, pause it, edit its strategy or open its details.
- Each percentage on Today and the Schedule is marked as a moisture reading or a share of something else.
- Saving Rooms & hardware lists only what you changed, not the whole room.
- Bug fixes and improvements.

### 🔧 Technical notes

- Scripts: `release.py --public` checks that the public main is behind the release before saying
  what it would push, in a dry run too, as `--sync` does, with one check for both
  (`fast_forward_refusal`). For 1.1.1 the dry run said it would push and the push was refused: a
  commit had been made straight on the public repository. The refusal says how such a change comes
  back through this one.
- Dashboard: `ZoneActions`, a non-modal `DropdownMenu` (a new shadcn `ui/dropdown-menu.tsx` on Radix)
  at the end of each row of the Overview's zones table and beside each zone's title on a phone.
  Its phase moves and its pause or enable go through the same reviews as the zone's details
  (`ZonePhaseReview`, `ZoneSchedulingReview`, now shared). The compact table's inner cell padding
  is 8 px a side (12 at its edges) so the new column fits at 1440 px, and the column is sticky at
  the right edge where the table scrolls sideways (1280 px and narrower). `verify-dashboard.mjs`
  checks the menu's items, its accessibility, that a phase move is reviewed first and that the last
  item opens the details.
- Dashboard: `SettingWords` gains `scale` ("absolute" or "relative") and `scaleOf` for each of the
  eleven percentage settings, with `SCALE_WORDS` and `scaleTitle`. `ScaleMark`, `ScaleMarkFor` and
  `ScaleLegend` (`components/scale-mark.tsx`) draw them beside Today's inputs, on the read-only
  scheduled targets and by the Schedule's profile rows; Today's input column is 28 px wider for
  the mark (143 px, 138 under 620 px). `setting-words.test.ts` reads the integration's own
  `PERCENTAGE` numbers from `number.py` and fails a new one without a mark.
- Dashboard: the daily water limit and the watchdog interval have a "?" explainer; the daily limit's
  field shows its per-plant share from the zone's plant count. The demo room has a watchdog
  interval. `buildRoom` lists only the zones' `steering_mode` selects, so Today never offers the
  room's, and a targets file no longer writes it (an older file's is skipped on import).
- Dashboard: `setupChanges` (`lib/setup-changes.ts`) words a save's changes as the integration's
  `setup_changes` does for the logbook, and Rooms & hardware's review of an existing room lists
  them, with the whole room in a folded `<details>`; a new room's review still shows the whole room.
  `tests/fixtures/setup_changes.json` holds cases that `tests/test_setup_changes.py` and
  `setup-changes.test.ts` both run, and the vitest reads `HARDWARE_WORDS` and `ZONE_WORDS` from
  `setup_api.py`. `verify-workspace.mjs` renames a zone and checks the review lists only that.
- Dashboard: the grow day's lanes give a valve-open time's water as the room's Water today view
  reads (`Lane.water`, from `useWaterView`): each plant's mL from its drippers' flow, or the zone's
  litres. Today's events, yesterday's shot marks and the Predictions line use it.
  `verify-dashboard.mjs`'s per-plant check reads them in both views.

## [1.1.1] - 2026-10-12

Integration and controller **1.1.1**.

- Overnight shots now wait 10 minutes after the last one, so the water reaches the probe before the next. Change it with Time between P3 shots on the P3 card.
- Bug fixes and improvements.

### 🔧 Technical notes

- Engine: `ZoneParams.p3_time_between_min`. `decide()` fires a P3 rescue (`p3_emergency`) or dryback
  hold (`p3_hold`) only once `minutes_since_shot` reaches it, and `waiting_for()` gives each an
  `in_min`; 0 turns it off. Unset (`None`), both behave as before: a hold waits
  `p2_time_between_min` and a rescue nothing (`p3_gaps()`). `validate_params` keeps it to 0-120.
  The app's vendored copy matches.
- Integration: `number.crop_steering_p3_time_between_shots` and a per-zone
  `number.crop_steering_zone_N_p3_time_between_shots`, 0-60 minutes, 10 by default. An upgraded
  room gains both at 10 (`tests_ha/test_p3_time_between_shots.py`, on a fresh install and the
  seeded 2.17 room).
- Controller: `_params` reads it as an optional setting (the zone's, the room's, then 10), so under
  an older integration it waters with 10 minutes and holds nothing for a missing setting. The
  vitals' Next line and the dashboard's say when a waiting rescue may fire ("rescue shot at 07:42
  (VWC 44.2% under 45%)"). The engine twin and the log's setting names have it.
- Dashboard: Time between P3 shots on Today's P3 card, with what it does and how to choose it. The
  P2 time's words no longer claim the P3 hold. Help's P3 entry and How it works say how P3 shots are
  spaced, and why several close together overshoot.
- Dashboard: `PlanningCurve` drags by the pointer's travel since it took hold (`grab`: its
  `clientY`, its position in the chart's units and the SVG's scale at pointerdown), not by where it
  is over the chart, which can move. While a target is held, the page scrolls back each frame by
  however far the chart slid (`heldTop`), and the dryback sentence and the projected-day notes keep
  their words until release (`heldWords`). Scrolled to the end, the sticky preview is held by its
  foot, so every height change in the left column (the dragged field turning into a draft is 51 px
  shorter) or in the notes moved the chart. `verify-steering-visuals.mjs` drags the maintenance
  trigger 80 px with the page scrolled to the end and holds the chart within 2 px and the target
  within 4 px of the pointer; it fails on the code before.

## [1.1.0] - 2026-10-10

Integration and controller **1.1.0**.

- Export your room's targets from Today and import them into another room, or send them to someone.
- The Schedule page now explains how a schedule and Today's targets take turns, and which one is in charge.
- When a pump or valve doesn't switch off, the alert names it and says what it read, and its zones show as blocked.
- Bug fixes and improvements.

### 🔧 Technical notes

- Integration: the zones' `DeviceInfo` no longer passes `via_device`, deprecated in Home Assistant
  2026.9 and removed in 2027.8.0. `_link_zone_devices` sets each zone device's `via_device_id` to its
  room's device once the platforms are set up, which works on every supported Home Assistant
  (2026.5 on); a zone an older version linked is left as it is. Proven in
  `tests_ha/test_zone_devices_under_the_room.py` on a fresh install and a seeded old one (2026.5 and
  2026.9), where the old code logged the warning.
- Controller: `_close_failures` and `_switch_off_failures` keep each switch that did not read OFF
  after a close and how (`CLOSE_FAILURES`: Home Assistant refused, still ON, unavailable, unknown,
  unreadable, or OFF only after the read-back gave up). The hardware fault keeps them (`switches`,
  saved in `/data/state.json`; a fault saved before has none, and still loads and holds). The CS-301
  notification leads with them, and `_hardware_fault_block`, the heartbeat's `hardware_fault` and the
  zone's status, reads "hardware fault (CS-301): zone 1 shot end: Pump (switch.pump) still read ON
  6 s after it was switched off", without the internal room name, an entity id to switch or "re-arm".
  The hold, what clears it and the 6 s read-back are as before. Each zone's status
  (`zone_N_status_app`) says "Blocked: hardware fault (CS-301)" for as long as the fault holds the
  room (`_hardware_fault_short`), not only in a pass where the zone wanted water: it used to read its
  phase ("Optimal" in P2) the rest of the time.
- Dashboard: the room's card is "Watering stopped: a pump or valve didn't switch off (CS-301)" with
  the controller's words (`hardwareFaultWords`, which also tidies an older controller's), and a zone
  blocked by it raises no second card. Every zone of a held room reads "Blocked: hardware fault
  (CS-301)", whatever its phase, and a code in a zone's status never breaks at its hyphen. The
  CS-301 entry in the error codes says the alert names the switch.
- Tests: `addons/f2_control/tests/test_hardware_fault_names.py`,
  `tests_ha/test_hardware_fault_names_the_switch.py` (2026.5 and 2026.9) and `room-status.test.ts`.
  The controller tests' fake Home Assistant keeps a switch's attributes when it switches, as Home
  Assistant does.
- Dashboard: `lib/schedule-words.ts` says, from `strategy.py` and `strategy_runtime.py`, what each
  schedule status means: Not armed, Armed, Running, Disarming, Held. Schedule's status card says
  it, with when an arm or disarm takes effect (`armed_after`, `disarm_after`), above four steps
  with the current one marked and "What takes priority"; its arm and disarm dialogs and notices
  name Today's targets instead of "legacy setpoints". Today's description and note follow the
  schedule's status. The demo publishes its schedule's status as
  `sensor.crop_steering_<prefix>strategy_plan`, as the integration does. Nothing changes in how the
  integration or the controller runs a schedule.
- Dashboard: `lib/targets-file.ts`, format `phase-control-targets` version 1. It holds the room's
  settings and each zone's by setting key and zone number, so a file fits a room with another
  prefix, and each steering mode. Pot size, plants and drippers are never written; lights hours,
  the pump and main-line timings and the room's longest shot are written but never loaded. A value
  off a setting's step is rounded to the nearest it takes and one outside its limits is skipped,
  both said. Import only fills Today's draft and waits while one is open; neither button works
  while a schedule is engaged. Tests: `targets-file.test.ts` and the dashboard browser check.

## [1.0.3] - 2026-10-09

Integration and controller **1.0.3**.

- **PHASE Steering is now PHASE Control**, and its app PHASE Controller: PHASE already stands for
  Precision Hydration And Steering Engine, so the name no longer says steering twice. Help says
  what PHASE stands for.
- **The project's address is now github.com/Chill-Division/PHASE-Control.** The old addresses keep
  working, so a Home Assistant that already has one needs no change: leave it as it is.

### 🔧 Technical notes

- Names only. `const.PRODUCT_NAME` is PHASE Control: the sidebar entry, the room's device, the
  zones' entity names, the setup wizard's default name, `manifest.json` and `hacs.json`. The app
  is PHASE Controller, its panel and `repository.yaml` PHASE Control. The menu reads PHASE Control
  over "Crop steering", and Help → Terms & phases opens with PHASE. The setup and Repairs texts,
  the error codes, the alerts, the docs and the logos say the same. No entity id, the domain, the
  `f2_control` slug, the app's options and `/data` or the file formats change. Home Assistant
  renames the device and the entities' default names in place, from Crop Steering or from 1.0.2's
  PHASE Steering, and keeps any name the operator gave (`tests_ha/test_product_name.py`).
- The controller leaves a room still at the wizard's default name out of alerts, whichever release
  set it up: `DEFAULT_ROOM_NAMES` adds "phase control" and keeps "phase steering".
- Both repositories were renamed on 2026-10-09, from `HA-Irrigation-Strategy` to `PHASE-Steering`
  and the same day to `PHASE-Control` (`Chill-Division/…` and `ChillingSilence/…`). GitHub redirects
  every old address for the web, its API and git. HACS records a rename itself
  (`renamed_repositories` in its source), and the Supervisor's `git ls-remote` and `git fetch`
  follow the redirect. The Supervisor names the app after the address it was added from:
  `f50c47e4_f2_control` (HA-Irrigation-Strategy), `f99c52b1_f2_control` (PHASE-Steering),
  `4cddaccb_f2_control` (PHASE-Control). Swapping one address for another is a move
  ([INSTALL.md](docs/INSTALL.md)), not an update. No repository may ever take an old name.
- Links: `manifest.json` (documentation, issue tracker), the Repairs cards' Learn more
  (`const.REPAIRS_DOCS_URL`), What's new's release notes, the app's `config.yaml`, `repository.yaml`
  and DOCS.md, the README's links, badges and pictures, the docs, and `release.py`'s `PUBLIC`.
  `tests/test_repository_links.py` keeps every link on the current name.
- 1.0.3 was first released with only the links to PHASE-Steering. It was withdrawn the same day
  and this release took its number ([RELEASING.md](docs/RELEASING.md), Versions). A box that took
  that first 1.0.3 is offered nothing for this one: Redownload in HACS and Rebuild the app.

## [1.0.2] - 2026-10-09

Integration and controller **1.0.2**.

- **Crop Steering is now PHASE Steering**, short for Precision Hydration And Steering Engine, with
  a new icon: the day's four phases around a drop of water. Nothing else changes: your rooms,
  settings, strategies, history and automations carry on as they were.

### 🔧 Technical notes

- Names only. The integration (`manifest.json`, `hacs.json`), its sidebar entry (now
  `mdi:water-circle`), the room's device, the zones' entity names (`PHASE Steering Zone N …`), the
  setup wizard's default name, the setup and Repairs texts, the error codes, the dashboard, the
  controller app (`PHASE Steering Controller`, its panel and `repository.yaml`) and the brand images.
  The integration keeps the name in one place, `const.PRODUCT_NAME`.
- Unchanged: the `crop_steering` domain, every entity id, the `f2_control` slug and the app's
  options and `/data`, the sidebar's address, the strategy and feed recipe file formats and the
  repository's address.
- The room's device had two names, "Crop Steering System" from the sensors and "Crop Steering" from
  the other platforms, whichever registered last; it has one, PHASE Steering. Home Assistant renames
  the device and the entities' default names in place, and keeps any name the operator gave either.
  From 2026.9 Home Assistant shows the device's name in front of each entity's, so a room's entities
  read "PHASE Steering …" there.
- Controller: the vitals notifications are titled "PHASE Steering vitals" where the app's
  "Name in notifications" option was never changed. A room left at the wizard's default name
  (PHASE Steering, or Crop Steering System before) is still left out of alerts
  (`DEFAULT_ROOM_NAMES`).
- Tests: `tests_ha/test_product_name.py` (a fresh install, and a seeded old install updated in
  place: the device and names follow, no id moves, the operator's device name stays) and a real
  wizard left at its default name in `tests_ha/test_alerts_name_the_zone.py`.

## [1.0.1] - 2026-10-08

Integration and controller **1.0.1**.

- **Unified naming of Irrigation Strategy and Feed Recipes.**
- **Feed EC now set per-recipe** to allow for steering at lower EC rootzones, defaults to 3.0EC
  where not set.
- Bug fixes and improvements.

### 🔧 Technical notes

- Docs: `docs/HOW_IT_WORKS.md`, linked first in the README's Documentation and from the user guide.
  Every rule in it is the one the engine, the controller or Auto setpoints applies, and its pictures
  are the README's own screenshots.
- Release: `scripts/release.py --sync` fast-forwards the public `main` to `main` here once Validate
  has passed on it, with no version, tag or release. `sync_refusal` refuses when the commits since
  touch `custom_components/` or `addons/f2_control/`: the Supervisor builds the app from the public
  `main`, so they would reach every box that installs or rebuilds it under the last released
  number. `docs/RELEASING.md` (Commits that ship nothing) and CLAUDE.md say when to use it.
  The app's changelog, documentation and pictures and the controller's tests go too
  (`SHOWN_ONLY`): the Supervisor only shows them, and none is built into the image.
- Docs: stale references removed across `docs/`, `CONTRIBUTING.md`, the engine's README and the
  app's `DOCS.md`, each checked against the code. `docs/ENTITIES.md` gains the room prefix, an
  Engine ranges table (the `validate_params` bounds narrower than the entities') and corrected
  rows for `maximum_ec`, `field_capacity`, EC stacking, the steering selects, the display-only EC
  sensors, `app_status`, `ai_heartbeat`, the safety sensors and the manual override.
  `docs/RELEASING.md` says the 2.x numbers can be used again.
- Text only, no change to watering: `docs/error-codes.json` (CS-206, CS-401, CS-601, CS-606,
  CS-608) and `docs/ERROR_CODES.md` from it; the CS-206 and CS-401 notifications in
  `controller.py`; the CS-606 Repairs card (`strings.json`, `translations/en.json`); the Maximum EC
  help and the Reservoir's not-reported note on the dashboard; comments and docstrings in the
  engine (both copies), the controller, `health.py`, `strategy.py` and `room.py`; the app's
  `num_zones` and `enable_flag` option texts (`addons/f2_control/translations/en.yaml`); and the
  `whats_new_seen` example version in `services.yaml`.
- Integration: `sensor.crop_steering_<prefix>p1/p2/p3_shot_duration_seconds` time the configured
  shot in each active zone from the zone's own `substrate_volume`, `drippers_per_plant` and
  `dripper_flow_rate` (the room's where the zone has none), then whole seconds, at least
  `MIN_SHOT_S` and at most `max_shot_duration`, as `_act_zone` does. The state is the longest
  zone's, attribute `zones` each zone's, and unknown when no zone's sizing gives a flow (it used to
  read 0). `ShotCalculator.calculate_shot_duration` takes `drippers_per_plant`;
  `capped_shot_seconds` is new. `tests_ha/test_shot_duration_sensors.py` holds the real sensors
  against the real controller's arithmetic.
- Feed EC: `feed.clean` keeps a recipe's optional `ec` (mS/cm, 0.1 to 10; none, empty or 0 is
  none; a stored recipe without it loads with none) and `feed.plan` publishes the stage in use's
  as `feed_ec` on `sensor.crop_steering_<prefix>feed_plan`. The controller's `feed_plan()` reads it
  (anything not a number from 0.1 to 10 is none) and `_snapshot` passes it as
  `ZoneSnapshot.feed_ec`, which every flush and dilution test in `decide()` compares pore EC with;
  without it the engine's default stays 3.0. The dashboard's recipe card has the field, recipe
  files carry `ec` (a file without it imports with none), and CS-206 says where the feed's EC comes
  from. `tests_ha/test_feed_batches.py` takes a recipe's EC from the real `feed_save` to the real
  controller's snapshot.
- Wording: "irrigation strategy" (or "strategy") replaces "grow plan", "plan" and the irrigation
  "recipe" in the dashboard, the integration's Repairs cards (CS-606, CS-607), `services.yaml`,
  `setup_api`'s zone-change refusal, `strategy_model`'s zone check, the strategy sensor's friendly
  name (Irrigation strategy), `select.crop_steering_<prefix>recipe_stage`'s name (Strategy Stage),
  `docs/error-codes.json` and the docs. Nothing a box or an automation reads moves: entity ids,
  service ids and fields, the `#/strategy` and `#/grow-plan` addresses, the library's storage key
  and the export format (`crop-steering-plan`) stay; exported files are now named
  `crop-steering-strategy-….json`. The controller's Auto setpoints frozen reason names an armed
  irrigation strategy. The browser checks and unit tests follow the new labels.
- Dashboard: a feed recipe card's "In use" pill, export and remove buttons are one group
  (`.res-recipe-actions`), the header grid's last column; on a phone they take a row of their own.

## [1.0.0] - 2026-10-05

Integration and controller **1.0.0**.

- **Version 1.0, for everyone.** The first release published at
  github.com/Chill-Division/HA-Irrigation-Strategy, where HACS and Settings → Apps install it from.
  The numbers start again: 1.0.0 follows 2.37.1. On a box already running 2.37, the Supervisor
  offers the controller app as usual, but HACS offers no lower number: redownload Crop Steering in
  HACS and pick 1.0.0. What's new then shows what's new in 1.0.
- **Credits and licences.** The README credits JakeTheRabbit's HA-Irrigation-Strategy, where Crop
  Steering began, and the licence names him and Chill Division. Every part a box installs carries
  the licence, and the dashboard ships its open-source libraries' licences beside it.
- **The README shows the public repository's pictures.** Its screenshots and its link to the rest
  come from github.com/Chill-Division/HA-Irrigation-Strategy, like its other links.
- **Fresh screenshots.** The README and the screenshots page show this release, the new icon
  included.
- **No What's new with the first-run tour.** Someone shown round the dashboard for the first time
  is not also shown what changed in it. The two met only where a room was set up again on a box
  that had run an older release.
- **A new icon.** A tank of water with a seedling in front of it, white on the same blue tile: in
  the dashboard's menu, on Home Assistant's integrations page, in HACS, and for the controller app
  in Settings → Apps. The logo beside it says Crop Steering in the tile's blue, which reads on a
  light theme and a dark one.
- **Steadier accessibility checks.** The checks that read the dashboard's contrast in the dark
  theme no longer fail now and then on text that was still turning light. They wait until nothing
  on the page is changing colour, so what they measure is what a grower sees.

### 🔧 Technical notes

- Licence: `LICENSE` names JakeTheRabbit and, under him, Chill Division. Copies ship in
  `custom_components/crop_steering/` (HACS installs only that folder, and the release zip holds
  only it), `addons/f2_control/` (the Dockerfile copies it into the app's image) and
  `crop-steering-engine/`. The dashboard build writes `THIRD_PARTY_LICENSES.txt`: every npm package
  in the build's module graph, and Tailwind, sorted and undated (`frontend/vite.config.ts`).
  `package.mjs` ships it beside both copies of the dashboard, and `tests/test_licence.py` holds
  all of it.
- Docs: the README's six image addresses (raw.githubusercontent.com) and its screenshots link move
  from `ChillingSilence` to `Chill-Division`, where its other links already went. They stay
  absolute, so HACS, which shows the README, shows the pictures too (`docs/SCREENSHOTS.md`).
- Docs: the twelve `img/` screenshots that show the menu or the time of day are retaken by the
  browser checks that write them, at 2:35 PM in the demo (`TZ=Asia/Dubai`), as the last set was
  taken in the afternoon. `docs/SCREENSHOTS.md` says to take them while the day is under way.
- Dashboard: `WhatsNewOnUpdate` marks the installed release seen and opens no window when it starts
  the first-run tour (`whats_new_get`'s `tour`), as its comment already said it did. The
  verify-dashboard tour check opens the demo as a new installation whose record is behind
  (`?tour=new&whats-new=2.22.0`): the tour, and no What's new, which the bundle before this opened
  too.
- Release: `scripts/release.py --start-again` releases a number below the last one, never one the
  changelog already has (`check_number`). It leaves `WHATS_NEW.md` with only the sections numbered
  up to the new release (`drop_numbered_above`), since the dashboard orders releases by number; the
  changelogs keep everything. `test_version_consistency` now holds every release to one number for
  the pair: it skipped anything below 2.21.0, which 1.x would have been. Integration:
  `WhatsNew.async_init` reads a record numbered above the installed release as unknown, so a box
  that last showed 2.37.1 shows the last 30 days of releases up to 1.0.0 and marks it. The
  real-HA What's new tests number their earlier releases 0.x, under every real one.
- Dashboard, integration and app: `BrandGlyph` (`frontend/src/components/brand-glyph.tsx`)
  replaces the menu's droplets. Its seedling is drawn twice, first wide in the tile's colour
  (`.brand-glyph-halo`), so the tank's lines stop short of it. A new script,
  `frontend/scripts/make-brand-images.mjs` (run after `npm run build`), draws the integration's
  `brand/` images and the app's `icon.png` and `logo.png` from the built dashboard's own mark, in
  its light theme's colours and font. It replaces `scripts/make_brand_images.py` and that
  script's 2.2 MB source picture, `img/crop-steering-logo.png`. The `dark_` images are gone: Home
  Assistant serves the light ones in their place, which `tests_ha/test_brand_images.py` proves
  through its web server.
- Tests: `settled` (`frontend/scripts/settled.mjs`) waits until no finite animation or transition
  is running (at most 5 s), then two frames, and every axe audit in the browser checks calls it
  first. At reduced motion every element eases every property for 0.01 ms, and an element added
  while its parent's colour is still changing starts its own change only when the parent's ends,
  so after the theme flips a colour reaches nested text one level a frame: the strategy page's
  headings took about twelve frames on a CPU slowed sixfold. The two-frame wait read them still
  dark on dark (#212121 on #1c1c1c, 1.05:1) in "setting explainer, dark", which failed pull
  requests #58 and #139. With the race forced, the old wait failed 6 runs of 6 and `settled`
  none. It replaces `verify-workspace`'s own one-pass `settle` and `light-shot.mjs`'s `settled`.
