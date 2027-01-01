# Unreleased

- The sensor that says the controller is running is now called `controller_heartbeat`. Its old name, `ai_heartbeat`, said AI, and nothing in PHASE Control is.
- If you use the old name on your own dashboards or in your automations, it carries on working. Once you've moved over, switch off **Keep the heartbeat's old name** under Configuration to drop it.

# 2.1.0

Pair with integration 2.1.0.

- Shrunk download and install size, considerably.
- Made friendly-URL phase-control work as well as crop-steering.
- Fixed issue where if Home Assistant loses power during an irrigation event, but the pump/valve remained on, some circumstances could lead to that shot not stopping when Home Assistant came back.
- If the controller ever crashes, Home Assistant now starts it again. This app switches its own Watchdog on, once, so one you switch off afterwards stays off.
- Updating or restarting this app in the middle of a shot no longer loses count of its water.
- A fault in one room no longer stops the others from being watered, and a notification says which room it is.
- Less goes into Home Assistant's database, so it and your backups stay smaller.

# 2.0.1

Pair with integration 2.0.1.

- A room with a pump but no reservoir now says so on the Overview. Its last number was a dash with "Not mapped" beside it, and nothing said what wasn't.
- The time over the Overview's zones no longer covers half of "Lights off" for the two hours around it.

# 2.0.0

Pair with integration 2.0.0.

- PHASE Control has a refined look across both light/dark modes, dropping the Dial for a traditional chart. The Overview now quickly summarises what your room is currently doing.
- Each zone has a page of its own, with a chart each for its moisture, its EC and its shots, improving readability.
- Save is in the same place on every page, at the bottom of the screen.
- Prefer your zones first? Switch on Open to zones in Settings, on each device you want it for.
- Stock tanks have moved to Feed → Reservoir, and the feed schedule to Feed → Recipes.

# 1.13.5

Pair with integration 1.13.5.

# 1.13.4

Pair with integration 1.13.4.

- The leak check's warnings about one shot (CS-708, CS-710) come to the phones again only when another shot does the same, at most hourly, not every hour while they stand. On 21 Dec a grow's CS-708 came again every hour through a dryback with no shot due, and nothing was leaking. The hold (CS-709) still comes every hour while it holds.
- Clear warning, on the warning's notification on the phone and under Feed → Reservoir → Leak check, ends the warning and keeps what the check has learned, so the next shot is judged as before. A leak hold doesn't end with it. The button on the phone needs the integration from this release.

# 1.13.3

Pair with integration 1.13.3.

- Auto setpoints keeps the maintenance trigger one maintenance shot under where a zone settles once a shot's water has drained, after two maintenance shots in a row keep nothing near its peak, and until Relearn peak. On 19 Dec a grow's trigger sat over where its reading settled, and a 3% maintenance shot went in every 6.5 minutes, 34 by 13:56.

# 1.13.2

Pair with integration 1.13.2.

- Every setting is used as set across the whole range its box takes. Some boxes took more than the controller used, so a value past the controller's range ran as its nearest end and raised CS-401. On 18 Dec a grow's Maximum EC of 20 ran as 15. A value that ran as the old range's end now runs as set. Maximum EC's box starts at 3 mS/cm, where the controller's range does.
- CS-401 goes by itself within a minute once its setting is back in range, and its copy on the phones with it. Any that an earlier version left up go at the first pass after the update.
- The export for an AI assistant lists this app's notifications showing in Home Assistant, for the room and for the app as a whole, with when each was last raised. Its log leaves out the alerts of the app's other rooms, as it already left out their other lines.

# 1.13.1

Pair with integration 1.13.1.

- A shot that takes a third of what the room's shots usually take from the reservoir, or less, no longer teaches the leak check, and one that falls well short raises CS-710 (a shot took almost nothing from the reservoir), an urgent code. On 17 Dec 13 ramp shots that gave no water had taught a grow's leak check a sixth of what its shots take, and the next normal shots held watering for a leak.
- The leak check learns again on a press of the room's Relearn Leak Check, which is Learn again in PHASE Control under Feed → Reservoir → Leak check, and a leak hold ends with it. On updating, a leak check that had learned under half a litre from the reservoir for each litre of shots learns again by itself, once.

# 1.13.0

Pair with integration 1.13.0.

- In a room one valve waters, a zone whose own probe has no reading is now named in the room's status line, which says whose reading the room is watered on, instead of "all zones in band". Coming up and the Today clock follow a zone that has a reading, so they still show the room's next shots.
- Phone notifications have three levels, chosen with the phones in PHASE Control under Settings → General: Urgent only, Everything or Off. Each problem reaches a phone once instead of every 30 minutes, an urgent one again every hour while it lasts, and the phone's copy goes when the controller takes the notification down. Urgent ones can ring through silent mode. The vitals summary has its own switch for the phone and can stay on an Android phone. Until phones are chosen there, the notify_service option is used, as before.
- A rescue shot (CS-801) and a safety shot after hours without water (CS-802) now raise a notification, and the first in a zone reaches the phone at once.

# 1.12.3

Pair with integration 1.12.3.

- While Auto setpoints is on, Irrigation strategy → Today shows each zone's Peak target, Full saturation and maintenance trigger without letting them be typed in or dragged on the chart, since Auto setpoints put its own back at its next pass. Each says so, and how to set it by hand, and a targets file that changes them leaves them to Auto setpoints.
- In a room one valve waters, every zone's card now draws the first zone's Peak target and maintenance trigger, which the room is watered by, not its own unused ones.

# 1.12.2

Pair with integration 1.12.2.

- A ramp that reaches its peak VWC target can now raise the peak Auto setpoints has learned. The ramp is judged once its last shot has settled, 20 minutes after it or at the next shot, as a relearning ramp already was, not on the shots before it, which are all under the target. A zone that holds more than its peak raises it to where that shot settled, and one that settles lower keeps the peak it has.
- Insights → Zone can export a room for an AI assistant. One Markdown file holds the room's setup and settings, what Auto setpoints has learned about each zone, every probe's own readings and this app's log, over the last 24 hours, 72 hours or 7 days, with a brief on how PHASE waters. The log comes from the Supervisor through Home Assistant, so it needs an administrator, and the file says when it couldn't be read.
- A zone's peak of the day, which the P0 and P3 drybacks are percentages of, now counts a moisture reading only from 30 minutes after a shot, once the water running past the probe has drained. A zone still draining from a shot is never taken to be drying back. Zones whose probes read high for a while after a shot dry back further at night than before, to the target set.

# 1.12.1

Pair with integration 1.12.1.

- Relearn peak now makes sure of the peak it finds. Its ramp's plateau has to hold for two more ramp shots that lift the moisture less than half a point, so a probe the water reaches late isn't taken for a full substrate, and the ramp may fire two shots past Maximum P1 shots for them. A relearn whose ramp runs out of shots first learns no peak, says so (CS-404), and the next morning's ramp tries again.
- A ramp relearning its peak fires its shots at the size they are set to, whatever the root-zone EC reads, and its log says what EC shot sizing would have done. Its maintenance shots afterwards are sized by EC as before.
- After ramp shots that barely moved the reading, the climb that follows teaches Auto setpoints one rise over all of their water, once it ends, not each shot's rise as its own. A probe the water reaches late made one shot look as if it lifted the zone far more than it did.
- The next dryback hold shot waits for the probe to show the last one for 2 hours at most, then may go in anyway, so a zone whose probe shows none gets one every 2 hours at most. The log says when the wait ends that way, and Next says when it will. CS-105 says so too.

# 1.12.0

Pair with integration 1.12.0.

- Found and fixed a bug in the relearn calculations. Relearn peak, pressed as a ramp ended, could learn a peak far under the real one, because the shot that ended the ramp hadn't settled and didn't count. A zone with no peak to keep now waits for that shot to settle, 20 minutes after it. Relearn peak also learns from the next whole ramp now. With Auto setpoints on, that ramp's Peak target and Full saturation go up to 100%, so it ends where the substrate stops taking water, or at Maximum P1 shots, and a ramp already over when it is pressed is not judged again.
- Once a zone reaches its peak VWC target, P1 can put additional runoff through. It fires ramp-sized shots until the zone's Additional runoff (%) has gone through, counting what each shot delivered. The setting is 0 to 25% of the substrate, and 0 unless set. Maximum P1 shots and the daily water limit still bound it.
- P0’s morning dryback now runs every day. It used to be skipped whenever moisture was at or under the maintenance trigger, which on most plans was every morning. Now it ends early only when moisture is under the rescue level, at lights-on or at any time during P0, and the ramp then starts at once.
- Overnight, a dryback hold shot now waits until the probe shows the last one, however long that takes, so shots a slow probe can't see yet don't add up. In one room up to 11 went in before its probe showed the first. Rescue shots never wait. With the lights off, a zone whose own moisture keeps falling for an hour after a hold shot, or through 4 shots, is said in a notification (CS-105), once a night.
- In a room whose zones share one valve, each zone's own dryback line now holds by day as well as overnight, so a zone that dries back faster than the others no longer starts the night under its line and gets watered back up.
- On a phone, Home Assistant’s menu is the ☰ button at the top left of every page of the dashboard, not under More.
- When the integration and this app report different versions for 30 minutes, Home Assistant gets a notification (CS-406) saying which one to update, once for each pair of versions. It goes by itself once they match.
- Overhauled tech debt and improved the accuracy of tooltips and notifications. Each notification and card now says what the controller does and when, the dashboard's status line says when a room is between shots, a round of smaller fixes came with it, and rooms switched off and zones without an EC probe no longer raise notifications they don't need.

# 1.11.1

Pair with integration 1.11.1.

- A room whose Vitals Notification switch is off (Settings → General → Notifications) is left out of the vitals notification and its phone push. With every room off none is sent, and the last one is taken down. Alerts come as before.
- The vitals notification no longer shows text struck through in a room with two zones or more.

# 1.11.0

Pair with integration 1.11.0.

- For the dashboard's new cards for Home Assistant (Settings → Cards), the controller keeps three sensors for each room up to date. They give the room's next event (a shot, a phase change or the lights, whichever comes first), what needs someone, and when its reservoir needs refilling, worked out from its level's last day.

# 1.10.1

Pair with integration 1.10.1.

- Auto setpoints plans a zone whose every ramp shot with room lifts it more than 3 points for each 1% of shot with 3, until a ramp shows less, and the log says so. It used to learn nothing from such a zone, which then had no day plan: a maintenance trigger 1.5 points under its peak all day and no afternoon stop for the dryback.

# 1.10.0

Pair with integration 1.10.0.

- In a room on one valve, each zone dries back from its own peak, overnight and in the morning, and the first zone to reach its own line waters them all.
- A reservoir too full to refill and too low for the next shot no longer stops watering. That shot gives what the reservoir has above its minimum, then the refill runs, and shots and refills are planned with what the room's shots really take.
- Every room steers by a still moisture reading for up to 2 hours, so a quiet night no longer gets a zone watered on its dead-probe timer.
- On the dashboard, Earlier today has a Yesterday button, Auto setpoints shows when each zone's peak was last relearned, and the Overnight dryback card gives tonight's line from the day's real peak.
- Bug fixes and improvements.

# 1.9.2

Pair with integration 1.9.2.

- Needs you, on the Overview, says when the integration and the controller app are on different versions, and which one to update. It doesn't stop watering.

# 1.9.1

Pair with integration 1.9.1.

- A zone's EC may stay the same for up to 6 hours and still steer (moisture keeps its 20 minutes): a steady root-zone EC is no longer dropped as if its probe were gone. The EC notification (CS-104) goes by itself once the EC reads again.

# 1.9.0

Pair with integration 1.9.0.

- A leak check after every shot: a shot that takes far more from the reservoir than this room's shots usually do warns (CS-708), and the second in a row holds watering (CS-709) until watering is switched off and on again. Rescue shots still run: for a zone at its rescue level, the watchdog's for a zone left dry too long, and a zone without a probe reading on its timer. Set how far over the usual counts, and whether it holds or only warns, on the Feed → Reservoir page.

# 1.8.0

Pair with integration 1.8.0.

- Installing this update may still interrupt a tank refill, or a dose, that's running at the time, but updates after it won't: from now on a refill pauses while Home Assistant or this app restarts or updates, and picks up where it left off. A dose running at that moment stops the refill cleanly, and the notice says how much went in.
- Home Assistant switches each room's pumps, valves and dosers off as it shuts down, so nothing runs while it's away, and watering carries on once it's back.
- Each zone has a Relearn peak (Irrigation strategy → Auto setpoints), for when the plants or the probe change and the peak Auto setpoints learned goes out of reach.

# 1.7.0

Pair with integration 1.7.0.

- No zone is watered while the reservoir's recirculation solenoid reads on outside a refill, since a shot would only go back into the reservoir. The room's shots wait and a notification says so (CS-707); the solenoid is left on, and watering carries on once it reads off.
- The Overview's clock draws a zone's ring in red wherever a shot was due and held for something that needs you (the zone paused, the reservoir too low, a fault), and its key says "watering held". A refill under way and Watching only leave it as it was.

# 1.6.8

Pair with integration 1.6.8.

# 1.6.7

Pair with integration 1.6.7.

# 1.6.6

Pair with integration 1.6.6.

# 1.6.5

Pair with integration 1.6.5.

- A zone waiting for an automatic refill that's about to start shows in Needs you as waiting, an Info, not as a Critical with its reason cut off.
- The reservoir's estimated refill shows all day for a room whose level holds still between its morning shots, not only in the hours before dawn.

# 1.6.4

Pair with integration 1.6.4.

- A room whose probes read nothing says so, and when its next timer shot is, instead of "Holding — all zones in band" between its timer shots.
- The batch status says when watering waits for the reservoir with nothing to refill it by itself, from the moment the next round of shots would take it under its minimum, so the dashboard can say so before a shot waits.

# 1.6.3

Pair with integration 1.6.3.

- In a room whose one valve waters every zone, a probe whose reading holds still stays in the room's reading for up to 2 hours, so the room's moisture no longer jumps when a quiet probe drops out.
- A one-valve room's peak is made from each zone's own highest reading, so a zone dropping out no longer leaves a peak, or a dryback, behind.
- The notification for a moisture reading that hasn't changed says whether the zone's EC kept changing, so a probe still working, or stuck at 100%, is told apart from one that has stopped.

# 1.6.2

Pair with integration 1.6.2.

- One room refills at a time: a refill waits while another room's reservoir takes fresh water, so two batches no longer share the supply and come out too strong.
- Settings → General → Refills lets a room with its own water supply refill alongside other rooms.

# 1.6.1

Pair with integration 1.6.1.

- Today says when the root-zone EC makes a shot go in smaller or bigger than set, and each such shot's line in the log says why.
- A room's EC shot sizing can be turned off on Today: its shots then go in at the size set, whatever the root-zone EC reads.

# 1.6.0

Pair with integration 1.6.0.

- Feed › Reservoir says when the reservoir will need refilling, from how fast it has gone down.
- A zone waiting for a reservoir refill shows as information, not as a critical alert.
- Help shows which steering mode each stage of flower calls for.
- Bug fixes and improvements.

# 1.5.2

Pair with integration 1.5.2.

- Automatic targets wait for the morning ramp to end before judging it, so a probe that feels the water late no longer pauses them.

# 1.5.1

Pair with integration 1.5.1.

- The dashboard lists the rooms in the order chosen in its Settings, on every device.
- Rooms & hardware says which EC reading to map, pore-water EC (pwEC), and lists those first.

# 1.5.0

Pair with integration 1.5.0.

- A room whose one valve waters every zone gets one shot, decided on all its zones' readings and counted on each. Two zones on one valve under any other plumbing are held, not watered once for each zone.
- A saved setup change is taken on within a minute, one that changes no switch (a sensor, a name) with watering on, and the dashboard keeps watering off until it has been.
- The dashboard says Steering · on hold when a room switched to Steering isn't watering.
- Bug fixes and improvements.

# 1.4.0

Pair with integration 1.4.0.

- The dashboard's Coming up lists every shot expected for the rest of the day, and its next shot matches what the controller says.
- The Overview's clock shows the next shot in its middle, labels lights-on and lights-off, and marks the shots still to come.
- With one zone across the page, its card adds today's peak, the dryback from it and the last shot.
- Bug fixes and improvements.

# 1.3.1

Pair with integration 1.3.1.

- A zone held because its room is Watching only now says "watering off (Watching only)", and one whose watering switch Home Assistant can't read says "watering switch unavailable". Both used to say "room off (kill switch)".
- The Overview's zone cards fill the page: one zone across it, two side by side, three a row, and more beneath.
- Bug fixes and improvements.

# 1.3.0

Pair with integration 1.3.0.

- The dashboard is redesigned for a phone, a tablet and a computer alike: the room's day as a clock, a card for each zone, and how a room runs as one choice.
- Today can switch EC stacking on and set the minimum P1 shots, and a zone paused by hand in Home Assistant can be resumed from its details.
- Two old, hidden switches that could stop watering are gone: only the room's own Watering switch turns watering on and off.
- The log names the P1 shot limits Minimum P1 shots and Maximum P1 shots, as the dashboard does.
- Bug fixes and improvements.

# 1.2.0

Pair with integration 1.2.0.

- Each zone on the Overview has a ⋯ menu: move it to another phase, pause it, edit its strategy or open its details.
- Each percentage on Today and the Schedule is marked as a moisture reading or a share of something else.
- Saving Rooms & hardware lists only what you changed, not the whole room.
- Bug fixes and improvements.

# 1.1.1

Pair with integration 1.1.1.

- Overnight shots now wait 10 minutes after the last one, so the water reaches the probe before the next. Change it with Time between P3 shots on the P3 card.
- Bug fixes and improvements.

# 1.1.0

Pair with integration 1.1.0.

- Export your room’s targets from Today and import them into another room, or send them to someone.
- The Schedule page now explains how a schedule and Today’s targets take turns, and which one is in charge.
- When a pump or valve doesn’t switch off, the alert names it and says what it read, and its zones show as blocked.
- Bug fixes and improvements.

# 1.0.1

Pair with integration 1.0.1.

- Unified naming of Irrigation Strategy and Feed Recipes.
- Feed EC now set per-recipe to allow for steering at lower EC rootzones, defaults to 3.0EC where not set.
- Bug fixes and improvements.
