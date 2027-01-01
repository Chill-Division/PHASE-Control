# Error codes

<!-- Generated from docs/error-codes.json by scripts/render_error_codes.py. Edit the JSON. -->

Every alert from the PHASE Controller app, and every PHASE Control card under
**Settings → Repairs**, ends with a code such as **CS-101** (the controller's regular status
summary has none). Find the code below for what it
means, what happens to watering meanwhile, the likely causes and what to do. The same list is
in the PHASE Control sidebar under **Help → Error codes**.

Most notifications are raised again, at most every 30 minutes, for as long as their cause lasts,
and after 5 minutes when their code changes. A few are said once: CS-301 once per fault
(dismissing it does not clear the hold), CS-403 once each time the controller app starts and
CS-405 at start-up. Most stay in Home Assistant until you dismiss them, even after their cause
has gone. The controller withdraws CS-201, CS-208, CS-308, CS-309 and CS-401 itself, and switching a
room's *Room Active* off clears its notifications.
A room whose *Room Active* switch is off (nothing growing) raises no watering or reservoir
notifications. A setup change (CS-201) and a hardware hold (CS-301, CS-308, CS-309) are still
reported.

Notifications also go to the phones chosen in the PHASE Control sidebar under **Settings →
General → Phone notifications**. Each problem reaches a phone once, not every 30 minutes, and leaves it
when the controller withdraws its notification. On **Urgent only**, just the codes marked
*Urgent* below reach a phone. An urgent one comes again every hour while its cause lasts,
except the leak check's warnings about one shot (CS-708, CS-710). Those come again only when
another shot does the same, and their notification on the phone has a **Clear warning** button.
CS-201 to CS-204 and CS-704 wait 15 minutes first, so a restart can't set one off. CS-601 and
CS-602 come from the integration 15 minutes after their cause starts, or 30 minutes after the
app was stopped for an update or a restart, and never in the first 15 minutes after Home
Assistant starts. **Off** sends nothing to a phone.

| Codes | About |
| --- | --- |
| CS-1xx | **Sensors**: A moisture or EC reading the controller cannot use. |
| CS-2xx | **Watering held**: Something is stopping shots in a room or a zone. |
| CS-3xx | **Pumps and valves**: A switch did not do what it was told, or a shot was cut. |
| CS-4xx | **Settings**: A setting is missing, out of range, or read from somewhere new. |
| CS-5xx | **Checks across zones**: Advice from comparing a room's zones. |
| CS-6xx | **Repairs cards**: Raised by the integration, under Settings → Repairs. |
| CS-7xx | **Reservoir and nutrient batches**: The room's reservoir level, and the refills the controller fills, mixes and doses. |
| CS-8xx | **Safety shots**: A zone dried to its rescue level, or went hours without water, and the controller watered it to keep it safe. |

## All codes

| Code | What it says | Severity | Shown as | Urgent |
| --- | --- | --- | --- | --- |
| [CS-101](#cs-101) | Moisture reading hasn't changed | Warning | Notification | No |
| [CS-102](#cs-102) | Moisture sensor not reporting | Warning | Notification | No |
| [CS-103](#cs-103) | Moisture reading out of range | Warning | Notification | No |
| [CS-104](#cs-104) | Root-zone EC not available | Warning | Notification | No |
| [CS-105](#cs-105) | Moisture not rising after shots | Warning | Notification | No |
| [CS-201](#cs-201) | Setup change waiting, not watering | Critical | Notification | Yes |
| [CS-202](#cs-202) | Plumbing and switches disagree, not watering | Critical | Notification | Yes |
| [CS-203](#cs-203) | Maximum shot length not valid, not watering | Critical | Notification | Yes |
| [CS-204](#cs-204) | Shot size can't be worked out, not watering | Critical | Notification | Yes |
| [CS-205](#cs-205) | Daily water limit reached | Information | Notification | No |
| [CS-206](#cs-206) | Root-zone EC too high, not watering | Warning | Notification | No |
| [CS-207](#cs-207) | URGENT, drying out and not being watered | Critical | Notification | Yes |
| [CS-208](#cs-208) | A room stopped by an error | Critical | Notification | Yes |
| [CS-301](#cs-301) | CRITICAL hardware fault, watering stopped | Critical | Notification | Yes |
| [CS-302](#cs-302) | Shot cancelled, the pump didn't switch on | Warning | Notification | No |
| [CS-303](#cs-303) | Shot cancelled, the main-line valve didn't switch on | Warning | Notification | No |
| [CS-304](#cs-304) | Shot cancelled, the zone valve didn't switch on | Warning | Notification | No |
| [CS-305](#cs-305) | Shot stopped early | Information | Notification | No |
| [CS-306](#cs-306) | Shot shortened to the safety limit | Warning | Notification | No |
| [CS-307](#cs-307) | Shot stopped early, something else closed the feed | Warning | Notification | No |
| [CS-308](#cs-308) | CRITICAL, an interrupted shot's hardware is still ON | Critical | Notification | Yes |
| [CS-309](#cs-309) | An interrupted shot's hardware may still be ON | Warning | Notification | No |
| [CS-401](#cs-401) | Setting outside the engine's range | Warning | Notification | No |
| [CS-402](#cs-402) | Settings missing, running on built-in values | Critical | Notification | No |
| [CS-403](#cs-403) | Lights hours now come from the integration | Information | Notification | No |
| [CS-404](#cs-404) | Automatic targets paused | Warning | Notification | No |
| [CS-405](#cs-405) | Timezone mismatch, the day may be shifted | Warning | Notification | No |
| [CS-406](#cs-406) | Integration and controller app versions don't match | Warning | Notification | No |
| [CS-501](#cs-501) | Much less water than the other zones | Information | Notification | No |
| [CS-601](#cs-601) | Kill switch helper missing | Critical | Repairs card | Yes |
| [CS-602](#cs-602) | Engine not running | Warning | Repairs card | Yes |
| [CS-603](#cs-603) | Zone with no moisture sensor | Warning | Repairs card | No |
| [CS-604](#cs-604) | Zone sensor unavailable | Warning | Repairs card | No |
| [CS-605](#cs-605) | Settings not where the controller looks for them | Warning | Repairs card | No |
| [CS-606](#cs-606) | Irrigation strategy is holding its zones | Critical | Repairs card | No |
| [CS-607](#cs-607) | Irrigation strategy has not moved on to today | Warning | Repairs card | No |
| [CS-608](#cs-608) | Stock tanks running low | Warning | Repairs card | No |
| [CS-701](#cs-701) | Nutrient batch stopped part-way | Warning | Notification | No |
| [CS-702](#cs-702) | The reservoir did not fill | Warning | Notification | No |
| [CS-703](#cs-703) | A nutrient batch could not start | Warning | Notification | No |
| [CS-704](#cs-704) | Watering held, reservoir too low | Warning | Notification | Yes |
| [CS-705](#cs-705) | Reservoir level not reading | Warning | Notification | No |
| [CS-706](#cs-706) | Reservoir low, refill it | Information | Notification | No |
| [CS-707](#cs-707) | Watering held, recirculation on | Warning | Notification | No |
| [CS-708](#cs-708) | A shot took far more from the reservoir than usual | Warning | Notification | Yes |
| [CS-709](#cs-709) | Watering held, a leak? | Critical | Notification | Yes |
| [CS-710](#cs-710) | A shot took almost nothing from the reservoir | Warning | Notification | Yes |
| [CS-801](#cs-801) | Rescue shot fired | Warning | Notification | Yes |
| [CS-802](#cs-802) | Safety shot, no water for hours | Warning | Notification | Yes |

## Sensors (CS-1xx)

<a id="cs-101"></a>

### CS-101: Moisture reading hasn't changed

*Warning · Notification*

**What it means.** The zone's moisture reading has stayed exactly the same for too long to steer by. A probe can hold still for an hour or more on a quiet night, or in a cube whose plant is too small to drink much, so the controller keeps steering by a still reading for up to 2 hours. A reading of 100%, or one under the rescue level, counts for 20 minutes only. So, in a zone with a valve of its own, does one that hasn't moved in the 20 minutes after a shot. The notification says what the zone's EC did meanwhile. Moisture and EC come from one probe in most rooms, so an EC that kept changing means the probe is probably still working, its moisture steady or, at 100%, stuck at the top of its scale.

**Watering meanwhile.** Carries on without the probe while the room is Steering. If another zone in the room has a working probe, this zone gets the same shots as that zone. Otherwise it gets one shot every 90 minutes, day and night, each the size of its maintenance shot, until its daily water limit is spent. An irrigation strategy's hold (CS-606) doesn't stop these timer shots. Phase changes that go by moisture wait until the reading moves. In a room whose one valve waters every zone, the room is watered on its other zones' readings instead.

**Likely causes**

- No plant in the cube, or a plant too small to drink much yet. Nothing takes water out, so the number never moves. Expected on a bench test or a new install.
- A quiet night. With the lights off the plants drink little, and a probe can read the same for an hour or more.
- The probe has been pulled out of the cube, or is lying in a tray.
- The cube is soaked and the probe is pinned at its highest reading.
- The probe's own integration has stopped updating and keeps showing its last value.
- A blocked or moved dripper on the probe's cube, so its reading doesn't move when the zone is watered.

**Suggested fixes**

- With no plant in, or a plant not yet drinking, there is nothing to fix. Watering goes back to normal by itself once the reading changes. The notification stays until you dismiss it.
- If the zone shouldn't get timer shots meanwhile (nothing planted in it, say), pause it with Pause zone scheduling. A paused zone gets no water at all.
- If the room is empty, set it to Room off in the pill on the Overview. A room that is off gets no watering and no notifications until it is switched back on.
- Check the probe is pushed fully into the cube.
- If the notification says the zone was watered and the reading didn't move, check the dripper on the probe's cube runs, and that the probe is pushed in and connected.
- If the notification says the zone's EC kept changing and the reading is 100%, check the probe isn't sitting in water or run-off, and that it is calibrated for the substrate.
- Open the sensor's history in Home Assistant. A flat line for hours while plants are drinking means the probe or its integration has stopped. Reconnect or restart it.

<a id="cs-102"></a>

### CS-102: Moisture sensor not reporting

*Warning · Notification*

**What it means.** The zone's moisture sensor reads 'unavailable' or 'unknown', isn't a number, can't be found in Home Assistant at all, or carries a time in the future. The notification says which.

**Watering meanwhile.** For its first 15 minutes out the zone waits. A probe back within that is a blip (Home Assistant restarting, a sensor reconnecting), so nothing is watered or notified. Then, while the room is Steering, it gets the same shots as a zone whose probe is working. With none, it gets one shot every 90 minutes, day and night, each the size of its maintenance shot, until its daily water limit is spent. An irrigation strategy's hold (CS-606) doesn't stop these timer shots. Phase changes that go by moisture wait for the probe. The room's line on the Overview says No moisture reading, which zones and how they are watered meanwhile, and Coming up lists the next timer shot.

**Likely causes**

- The probe is offline (no power, a flat battery, or out of Wi-Fi or Zigbee range).
- Home Assistant restarted and the probe's integration took more than 15 minutes to load.
- The probe was renamed or removed, so the sensor mapped to the zone no longer exists.
- Home Assistant's clock is ahead of the controller app's, so the reading looks as if it comes from the future (the notification says so).

**Suggested fixes**

- Find the sensor named in the notification under Settings → Developer tools → States and check what it reads.
- Check the probe's device is powered and online.
- In PHASE Control → Settings → Rooms & hardware, check the zone's moisture sensor is the probe you expect.
- If the notification says the reading is stamped in the future, set the clocks of the Home Assistant host and the controller app right.

<a id="cs-103"></a>

### CS-103: Moisture reading out of range

*Warning · Notification*

**What it means.** The zone's moisture sensor reports a number that can't be a moisture reading (below 0 % or above 100 %), so the controller ignores it.

**Watering meanwhile.** Carries on without the probe while the engine is on, as for CS-102.

**Likely causes**

- The probe is faulty or badly calibrated.
- The sensor mapped to the zone isn't a moisture percentage (a raw count, a voltage, or a different reading from the same device).

**Suggested fixes**

- Check the probe's calibration in its own integration.
- In PHASE Control → Settings → Rooms & hardware, check the zone's moisture sensor is the moisture reading in %, not another entity from the same device.

<a id="cs-104"></a>

### CS-104: Root-zone EC not available

*Warning · Notification*

**What it means.** The zone's EC probe gives no usable root-zone EC reading. It is unavailable, out of range, or hasn't changed for 6 hours. A root-zone EC holds still for hours, and some probes report it in coarse steps, so it may stay the same that long and still count. A moisture reading that hasn't changed counts for up to 2 hours (CS-101).

**Watering meanwhile.** Carries on by moisture alone. EC-based shot sizing and EC learning are paused, and salt build-up can't be checked or flushed. The notification comes back every 30 minutes until the EC reads again, then goes by itself. A zone with no EC probe mapped raises none. EC probes are optional, and it is steered by moisture alone.

**Likely causes**

- The EC probe is offline, or reads the same number for more than 6 hours (a cube with no plant in it, as for CS-101).

**Suggested fixes**

- Check the zone's EC probe is the one mapped, its pore-water EC (pwEC), in PHASE Control → Settings → Rooms & hardware.
- Check the probe is online and its reading moves.

<a id="cs-105"></a>

### CS-105: Moisture not rising after shots

*Warning · Notification*

**What it means.** With the lights off, a zone's own moisture reading has kept falling instead of rising, for an hour or more after a dryback hold shot, or through 4 or more shots. Plants drink little at night, so the water isn't reaching the probe, or is taking hours to. The controller can't tell the water is on its way. Until the reading rises, the next dryback hold shot waits for it, for up to 2 hours, so the zone dries on under its dryback line meanwhile. Rescue shots don't wait. Under the rescue level, each is followed by another once the time between P3 shots has passed, and they add up. Only shots into a zone at least 10 points under its peak of the day count, since near full the water runs through and a reading rightly stays put.

**Watering meanwhile.** This notification holds nothing. The next dryback hold shot waits for the probe to show the last one, for up to 2 hours, and rescue shots carry on. In a room whose one valve waters every zone, the other zones get those shots too. The controller app's log says when the reading rises again, after how long and how many shots.

**Likely causes**

- The probe has lost contact with the substrate. Coco shrinks as it dries and can pull away from a probe's rods.
- The probe sits away from where the dripper wets, or high in the pot, so water reaches it last.
- The dripper on the probe's plant is blocked, out of its pot, or runs slowly.
- The substrate around the probe is so dry that water runs past it, down the side of the pot.

**Suggested fixes**

- Push the probe firmly into the substrate at mid-depth, a few centimetres from a dripper.
- Check the dripper on the probe's plant runs, with a catch test if in doubt.
- Open the zone's moisture history in Home Assistant. A working probe shows a shot within the time between P3 shots. One that shows it hours later needs moving.
- Until it is fixed, a longer Time between P3 shots (Strategy → Today, under P3) means fewer rescue shots add up.

## Watering held (CS-2xx)

<a id="cs-201"></a>

### CS-201: Setup change waiting, not watering

*Critical · Notification · Urgent*

**What it means.** A changed setup was saved for the room (in Settings → Rooms & hardware or Configure), or the controller is taking the room's setup on again after a restart. It checks every minute, and takes a setup on only while every pump, valve and doser it would drive reads off and, for a change that maps a switch differently, the room's watering switch too. A change that switches nothing differently, such as the tank's sensor or a name, needs no watering off. The notification lists what is still on.

**Watering meanwhile.** Nothing in the room is watered until the controller has taken on the new setup.

**Likely causes**

- Watering was switched back on before the controller took the change on.
- A pump, valve or doser was left on, or reads 'unavailable'.
- The controller app restarted while a pump was running (tank circulation, for example) or a switch still read 'unavailable'.

**Suggested fixes**

- Switch watering off (Watching only) and turn off anything else the notification lists.
- Wait for the notification to clear. The controller takes the change on within a minute.
- Switch watering back on (Start steering on the Overview).

<a id="cs-202"></a>

### CS-202: Plumbing and switches disagree, not watering

*Critical · Notification · Urgent*

**What it means.** The room was set up as having a pump (or a main-line valve) and none is mapped, or the other way round. Or its zones' valves don't fit its plumbing, with two zones on one valve where each should have its own, or zones on different valves where one valve waters them all. Rather than open a valve with no pump behind it, count a shot that delivered nothing, or water zones once for each zone on one valve, the controller holds.

**Watering meanwhile.** Nothing in the room is watered until they agree.

**Likely causes**

- The pump or main-line switch was cleared from the room's setup, or its device was removed.
- The plumbing chosen in setup isn't the room's real plumbing.
- Two zones are mapped to one valve, but the room's plumbing gives each zone a valve of its own.
- The plumbing says one valve waters every zone, but the zones are mapped to different valves.
- The integration is newer than the controller app and uses a plumbing layout the app doesn't know yet.

**Suggested fixes**

- In PHASE Control → Settings → Rooms & hardware, map the missing switch, or change the plumbing to what the room really has. The detail in the notification says which.
- For zones that one valve waters together, set the plumbing to a pump, then one valve for all the zones, and map that valve once. Otherwise give each zone its own valve.
- If it names a layout the controller doesn't know, update the controller app.
- The hold clears by itself once the corrected setup is taken on (see CS-201).

<a id="cs-203"></a>

### CS-203: Maximum shot length not valid, not watering

*Critical · Notification · Urgent*

**What it means.** The room's Longest shot must be a number of at least 5 seconds, and it isn't. A value set here is never replaced by a default, because a default could flood a room. Only when the room has no Longest shot setting at all, under either of its ids (an older install, or one whose ids have moved, CS-605), does the controller use 900 seconds, without this notification.

**Watering meanwhile.** No shot is started in the room.

**Likely causes**

- The setting reads 'unavailable', because the integration hasn't loaded.
- It has been set below 5 seconds.

**Suggested fixes**

- Check the PHASE Control integration is loaded (Settings → Devices & services).
- Set Longest shot (Strategy → Today, under Safety) to at least 5 seconds.
- If Repairs shows CS-605, follow it. Until the setting is back where the controller looks, shots are capped at 900 seconds.

<a id="cs-204"></a>

### CS-204: Shot size can't be worked out, not watering

*Critical · Notification · Urgent*

**What it means.** The controller sizes every shot from the zone's pot size (litres per plant), plant count, drippers per plant and dripper flow. Pot size, drippers per plant or dripper flow is set to zero or less, or to something that isn't a number, so it can't tell how long to run. A setting that is missing or reads 'unavailable' doesn't cause this. The controller uses its built-in value for it instead (CS-402).

**Watering meanwhile.** The zone is not watered.

**Likely causes**

- Pot size, drippers per plant or dripper flow is set to 0 or less.
- The controller app's flow_lps or substrate_l option is 0 or less, and the zone's own setting is missing, so the option is used.

**Suggested fixes**

- Set the zone's pot size, plant count, drippers per plant and dripper flow in PHASE Control → Settings → Rooms & hardware.
- Check the controller app's flow_lps and substrate_l options are above 0.

<a id="cs-205"></a>

### CS-205: Daily water limit reached

*Information · Notification*

**What it means.** The zone has had its Daily water limit, counted from lights-on. A shot that would cross it gets only what is left. Once too little is left for the shortest shot, routine shots stop.

**Watering meanwhile.** Routine top-ups, the overnight shots that hold the dryback target, EC-correction shots and any additional runoff after the ramp's peak stop until lights-on starts the next day. The ramp up to its peak, the overnight emergency shot, the no-water-for-hours safety shot and high-EC flushes still run. The exception is a zone with no usable moisture reading (CS-101, CS-102, CS-103). Every shot it gets is copied or timed and none is exempt, so it gets no more water at all until lights-on, the overnight emergency shot included. Its notification says so.

**Likely causes**

- The plants really are using that much, and the limit is too low for their size.
- Shots are delivering more than planned (dripper flow set lower than it really is), so the limit is reached early.
- The probe keeps reading dry, so the controller keeps asking for water (a probe in a dry spot, or water not reaching it).

**Suggested fixes**

- Do a catch test to check the real flow, and correct the dripper flow setting.
- Check the probe is in the cube and the drippers reach it.
- Raise the zone's Daily water limit only once the above are right.

<a id="cs-206"></a>

### CS-206: Root-zone EC too high, not watering

*Warning · Notification*

**What it means.** Root-zone EC is at or above the zone's maximum, and a flush can't bring it down right now. Moisture is within 2 points of Full saturation, or the root zone is no saltier than the feed (the Feed EC of the feed recipe in use, on Feed → Reservoir, or 3.0 mS/cm without one).

**Watering meanwhile.** The zone is held. No shot runs, the overnight emergency shot and the no-water-for-hours safety shot included, and the urgent CS-207 is not raised for it. The hold lifts by itself once a flush could help (the cube drying back, or a weaker feed) or EC falls under the maximum.

**Likely causes**

- The cube is full, so more water would only run off.
- The zone's Full saturation setting is lower than the cube really reaches, so the controller takes it as saturated.
- The feed recipe in use gives a Feed EC as high as the root zone's, so watering with that feed can't bring EC down.
- The EC probe reads high (calibration, or a probe that has dried out).

**Suggested fixes**

- Check the EC probe against a hand-held meter.
- Check the zone's Maximum EC and Full saturation settings are what you intend.
- Check the feed recipe's Feed EC (Feed → Recipes) against a hand-held meter in the mixed feed.

<a id="cs-207"></a>

### CS-207: URGENT, drying out and not being watered

*Critical · Notification · Urgent*

**What it means.** The zone is below its maintenance trigger and hasn't been watered for longer than its Watchdog interval (3 hours by default), but something is blocking every shot. It is checked only while the lights are on, for a zone with a moisture reading, and with a Watchdog interval above 0. The notification names what is blocking.

**Watering meanwhile.** Blocked, by the reason the notification names.

**Likely causes**

- The room is Watching only. Its watering switch is off, and the notification says Blocked by: watering off (Watching only). On a new install this is expected. The reminder is that nothing will be watered until the room is set to Steering.
- Home Assistant cannot read the room's watering switch (Blocked by: watering switch unavailable). The controller treats that as off.
- The zone is switched off, or manual override is on.
- A hold, such as a setup change waiting (CS-201), plumbing that disagrees (CS-202), a hardware fault (CS-301), the reservoir too low (CS-704), recirculation on (CS-707) or an external hold (dosing, a fill, a flush). An irrigation strategy's hold (CS-606) does not stop this safety shot.

**Suggested fixes**

- Read 'Blocked by' in the notification and deal with that.
- If the room is Watching only on purpose, water by hand. Otherwise press Start steering… under its Not watering line on the Overview.
- If nothing is growing, set the room to Room off in the pill on the Overview. A room that is off gets no watering and no notifications.

<a id="cs-208"></a>

### CS-208: A room stopped by an error

*Critical · Notification · Urgent*

**What it means.** The controller app checks each room every minute, and three checks in a row of this one ended in an error it didn't expect. The notification ends with the error, and the app's log has all of it. The controller goes on trying every minute, and the notification goes by itself once a check works.

**Watering meanwhile.** Nothing in this room can be relied on to be watered. Your other rooms carry on as normal. Until a check works, the dashboard also shows this room's controller as not reporting, and Repairs may show CS-602.

**Likely causes**

- A fault in the controller app itself.
- A setting or a sensor in this room holding something the controller can't work with.

**Suggested fixes**

- Restart the PHASE Controller app under Settings → Apps.
- Update PHASE Control if an update is waiting under Settings → Updates.
- If it comes back, water the room by hand and report it with the app's log, from Settings → Apps → PHASE Controller → Log.

## Pumps and valves (CS-3xx)

<a id="cs-301"></a>

### CS-301: CRITICAL hardware fault, watering stopped

*Critical · Notification · Urgent*

**What it means.** A pump, valve, solenoid or doser did not confirm it had switched OFF. That can happen after a shot, after a shot was cancelled before its water started (CS-302, CS-303, CS-304), after a shot something else cut short (CS-307), while an interrupted shot was being closed (CS-308), or as a refill stopped (CS-701, CS-702). It may still be running. The notification, the room's alert on the Overview and the zone's status name the switch and what it read (still ON, unavailable or unknown), or say that Home Assistant returned an error when it was switched off. The controller latches a hold on that hardware, remembered across restarts. While Home Assistant isn't answering, nothing is latched. The controller checks the switches again once it is back.

**Watering meanwhile.** Stopped on that hardware, in every room that shares it, until the hold is cleared.

**Likely causes**

- The switch's device went offline in the middle of a shot.
- A relay or valve is stuck on.
- The switch reports its state late, or not at all.
- Home Assistant returned an error when the controller switched it off.

**Suggested fixes**

- Check the switch it names, and the plumbing, now. Switch it off by hand if water is running.
- Switch watering off in this room and in every room that shares the hardware.
- The hold clears within a minute once watering is off in each of those rooms and every pump, valve and doser in them reads OFF. A switch that reads unavailable or unknown, a watering switch included, keeps the hold. Then switch watering back on.
- If the notification says the fault could not be saved, do not restart the controller until it is repaired.
- The notification is said once per fault, not every 30 minutes, and dismissing it does not clear the hold. Check the hardware even if the card is gone.

<a id="cs-302"></a>

### CS-302: Shot cancelled, the pump didn't switch on

*Warning · Notification*

**What it means.** Home Assistant returned an error when the controller switched the pump on.

**Watering meanwhile.** That shot was cancelled and not counted. The controller switches off the pump, main line and valve and checks they read OFF. If one doesn't (it is offline, or still on), it latches a hardware hold (CS-301), and nothing on that hardware is watered until the hold is cleared. While Home Assistant isn't answering it latches nothing, and checks the switches again once Home Assistant is back. Otherwise the next shot is tried as normal.

**Likely causes**

- Home Assistant could not be reached (restarting, or a network fault), or returned an error for the command.
- A switch that reads 'unavailable' doesn't raise this. No shot starts while any switch on its feed path reads neither on nor off. The zone's status names the offline switch, and the zone is watered once it reads again.

**Suggested fixes**

- Switch the pump on and off by hand in Home Assistant to check it responds.
- Check the pump mapped in PHASE Control → Settings → Rooms & hardware.
- If CS-301 was raised too, follow it.

<a id="cs-303"></a>

### CS-303: Shot cancelled, the main-line valve didn't switch on

*Warning · Notification*

**What it means.** Home Assistant returned an error when the controller switched the main-line valve on. The controller then switched off what the shot may have opened.

**Watering meanwhile.** That shot was cancelled and not counted. The controller switches off the pump, main line and valve and checks they read OFF. If one doesn't (it is offline, or still on), it latches a hardware hold (CS-301), and nothing on that hardware is watered until the hold is cleared. While Home Assistant isn't answering it latches nothing, and checks the switches again once Home Assistant is back. Otherwise the next shot is tried as normal.

**Likely causes**

- Home Assistant could not be reached (restarting, or a network fault), or returned an error for the command.
- A switch that reads 'unavailable' doesn't raise this. No shot starts while any switch on its feed path reads neither on nor off. The zone's status names the offline switch, and the zone is watered once it reads again.

**Suggested fixes**

- Switch the valve on and off by hand in Home Assistant to check it responds.
- Check the main-line valve mapped in PHASE Control → Settings → Rooms & hardware.
- If CS-301 was raised too, follow it.

<a id="cs-304"></a>

### CS-304: Shot cancelled, the zone valve didn't switch on

*Warning · Notification*

**What it means.** Home Assistant returned an error when the controller switched the zone's valve on. The controller then switched off what the shot may have opened.

**Watering meanwhile.** That shot was cancelled and not counted. The controller switches off the pump, main line and valve and checks they read OFF. If one doesn't (it is offline, or still on), it latches a hardware hold (CS-301), and nothing on that hardware is watered until the hold is cleared. While Home Assistant isn't answering it latches nothing, and checks the switches again once Home Assistant is back. Otherwise the next shot is tried as normal.

**Likely causes**

- Home Assistant could not be reached (restarting, or a network fault), or returned an error for the command.
- A switch that reads 'unavailable' doesn't raise this. No shot starts while any switch on its feed path reads neither on nor off. The zone's status names the offline switch, and the zone is watered once it reads again.

**Suggested fixes**

- Switch the valve on and off by hand in Home Assistant to check it responds.
- Check the zone's valve mapped in PHASE Control → Settings → Rooms & hardware.
- If CS-301 was raised too, follow it.

<a id="cs-305"></a>

### CS-305: Shot stopped early

*Information · Notification*

**What it means.** A shot was stopped part-way because the engine switch was turned off, Room Active or the zone itself was switched off, or manual override was turned on while it ran. The notification names the switch. The valve and anything upstream were switched off. If they don't all read OFF, CS-301 is raised as well.

**Watering meanwhile.** The water delivered before the stop is counted. The next shot is decided as normal.

**Likely causes**

- Someone turned the engine switch, Room Active or the zone off, or manual override on, during a shot.
- An automation did.

**Suggested fixes**

- Nothing, if it was meant.
- Otherwise, find what switched it (the switch's logbook shows who or what).

<a id="cs-306"></a>

### CS-306: Shot shortened to the safety limit

*Warning · Notification*

**What it means.** The planned shot would run longer than the room's Longest shot, so it was cut to that limit and delivered less than planned.

**Watering meanwhile.** Carries on, but each such shot delivers less than planned.

**Likely causes**

- Dripper flow or drippers per plant set too low, so the controller thinks it needs a long run.
- Pot size set too high.
- A Longest shot too short for the room.

**Suggested fixes**

- Check the zone's pot size, drippers per plant and dripper flow. A catch test gives the real flow.
- If they are right, raise Longest shot (Strategy → Today, under Safety).

<a id="cs-307"></a>

### CS-307: Shot stopped early, something else closed the feed

*Warning · Notification*

**What it means.** During a shot, one of the room's holds (dosing, a tank fill, a flush) came on, or the zone's valve was switched off by something other than the controller. The controller checks for this about every 2 seconds during a shot. The shot ended there. The controller closed its own valve and main line if they were still open, and left the pump alone if a hold is using it.

**Watering meanwhile.** Only the seconds the valve was open are counted. The next shot is decided as normal.

**Likely causes**

- A dosing or tank-fill automation took the tank or its pump part-way through a shot (on 23 September a batch tank ran empty 4 seconds into a shot).
- A guard automation or a person switched the zone's valve off.
- The valve's device dropped off the network.

**Suggested fixes**

- Nothing, if it was meant.
- If it happens often, schedule dosing and tank fills away from shot times.
- Otherwise, find what switched the valve. Its logbook shows who or what.

<a id="cs-308"></a>

### CS-308: CRITICAL, an interrupted shot's hardware is still ON

*Critical · Notification · Urgent*

**What it means.** A shot never finished cleanly. The controller stopped, crashed or lost Home Assistant part-way through it, or a switch did not confirm OFF at the end of it. The controller then switched off what that shot had opened, and at least one of those switches still does not read OFF. The notification lists every switch it switched off, and the hardware hold it latches (CS-301) names the one that doesn't read OFF. It tries again every loop.

**Watering meanwhile.** Stopped on that hardware (CS-301). Water may still be running through the switch that reads ON.

**Likely causes**

- A relay or valve is stuck on.
- The switch's device is offline, so its state cannot change.

**Suggested fixes**

- Check the switches the notification lists, and the plumbing, now. Switch one off by hand if water is running through it.
- Then follow CS-301 to clear the hold.

<a id="cs-309"></a>

### CS-309: An interrupted shot's hardware may still be ON

*Warning · Notification*

**What it means.** A shot never finished, and a switch it opened can't be read, or Home Assistant gives no time for its last change or no history since the shot began, so the controller can't tell whether a person has switched it since. It leaves it alone on purpose, because people run this hardware by hand too, for hand-watering and tank circulation. Once it can tell, the controller switches off what it can prove this shot opened, including a switch whose change time moved only because Home Assistant restarted or the switch reconnected (its history shows it ON since the shot opened it). A switch a person turned off and on again since, or that was on before the shot, is left on, and the notification is withdrawn.

**Watering meanwhile.** No new shot starts in this room until the interrupted one is settled. The controller checks again every loop.

**Likely causes**

- The switch's device is offline or reads 'unavailable'.
- Its integration reports no time for the switch's last change.
- Home Assistant keeps no history for the switch. It is excluded from the recorder, or Home Assistant has only just started.

**Suggested fixes**

- Check the switch the notification names, and the plumbing, now. Switch it off by hand if water is running.
- Bring its device back online.
- If the switch is excluded from Home Assistant's recorder, include it. Its history is how the controller tells a restart from a person.
- Don't wait for the notification to go away. Once the switch and its history read again, the controller closes what it can prove this shot opened and leaves anything else ON.

## Settings (CS-4xx)

<a id="cs-401"></a>

### CS-401: Setting outside the engine's range

*Warning · Notification*

**What it means.** A setting is set outside the range the engine uses. Each setting's box takes no more than that range, so the value was saved before its range changed, or set some other way. The notification names the setting, its value and the range. A check that compares two settings (a minimum above its maximum) names both.

**Watering meanwhile.** Carries on, using the nearest value inside the range.

**Likely causes**

- A value saved before its setting's range changed, for example a Maximum EC under 3, from before its box started at 3.
- A value written by an automation or a script instead of the setting's box.
- Minimum P1 shots set above Maximum P1 shots.

**Suggested fixes**

- Set it inside the range shown. The notification goes by itself within a minute.
- Where two settings are compared, change either one.

<a id="cs-402"></a>

### CS-402: Settings missing, running on built-in values

*Critical · Notification*

**What it means.** Settings the controller reads by their exact entity ids can't be read in Home Assistant (missing, or not a number for three loops running), so it uses its built-in values for them. The notification lists them, and says when the daily water limit or plant count is among them.

**Watering meanwhile.** Carries on, on built-in values, which may not suit the room. If the daily water limit or plant count is among them, keep the room on Watching only until they are back.

**Likely causes**

- The PHASE Control integration hasn't loaded, or has been removed.
- An entity id was changed in Settings.
- The room was created while Home Assistant was still running an older integration, so its settings were registered under other ids (see CS-605).

**Suggested fixes**

- Check the integration is loaded, and reload it.
- If Repairs shows CS-605, follow it.
- Change back any entity id you edited.

<a id="cs-403"></a>

### CS-403: Lights hours now come from the integration

*Information · Notification*

**What it means.** The controller app used to take the lights on and off hours from its own options. It now reads them from the integration, and the two disagree. The app's option is still used when the integration's hours can't be read and haven't been since the controller app started. A loop that can't read them keeps the hours read before.

**Watering meanwhile.** Carries on, on the integration's hours.

**Likely causes**

- An installation from before the integration had its own lights hours.

**Suggested fixes**

- If the integration's hours are right, set the controller app's lights_on_hour and lights_off_hour options to the same hours, so that case can't move lights-on or lights-off.
- If not, set the integration's Lights on hour and Lights off hour.

<a id="cs-404"></a>

### CS-404: Automatic targets paused

*Warning · Notification*

**What it means.** Auto setpoints adjusts a zone's targets from how its morning ramp goes. This morning's ramp ended well under the peak the zone has held, or without lifting the reading at all, so Auto setpoints leaves the zone's targets alone until the next morning's ramp. The notification says what looked wrong. It comes with Auto setpoints off too, because every zone's ramp is judged. Then it is only a warning about the ramp. A ramp is judged once it is over. A probe that feels the water late, or a ramp that sits flat for a few shots and then climbs, is not a fault. A ramp relearning the zone's peak (Relearn peak) that runs out of shots before its moisture has stayed put for two more shots learns no peak, and says so here. The zone stays relearning, and the next morning's ramp tries again.

**Watering meanwhile.** Carries on with the current targets. The next morning's ramp is judged again.

**Likely causes**

- A blocked dripper, a kinked line, or a valve not opening.
- The probe has moved, or isn't where the drippers wet the cube.
- Shots too small to lift the reading.
- Drip lines that drain between shots. Each shot refills them first, so the plants get less than its size says.
- The plants or the probe changed (a defoliation, a transplant, a probe moved or reseated), so the substrate no longer fills to the peak the zone learned.
- On a ramp relearning its peak, the substrate didn't fill and stay full before the ramp's shots ran out, Maximum P1 shots and the two more a relearn may fire.

**Suggested fixes**

- Check the zone's drippers and lines, and do a catch test.
- Check the probe's position in the cube.
- If the plants or the probe changed, use the zone's Relearn peak (Strategy → Today, under Auto setpoints). It forgets the old peak, and the zone's next ramp learns the new one.
- If a relearn keeps ending before its peak holds, raise Maximum P1 shots.

<a id="cs-405"></a>

### CS-405: Timezone mismatch, the day may be shifted

*Warning · Notification*

**What it means.** The controller app's clock is on a different time zone from Home Assistant. Lights on and off, dryback and the daily reset all go by the app's clock. The app checks this only as it starts.

**Watering meanwhile.** Carries on, but the whole grow-day is shifted by the difference.

**Likely causes**

- An old controller app build without time zone data.
- Home Assistant's time zone was changed after the app started. That is noticed only at the app's next start.

**Suggested fixes**

- Update, or rebuild, the controller app, then restart it.
- Check Home Assistant's time zone under Settings → System → General, then restart the controller app so it checks again.

<a id="cs-406"></a>

### CS-406: Integration and controller app versions don't match

*Warning · Notification*

**What it means.** The PHASE Control integration and the PHASE Controller app report different versions. They're released as a pair, one version number for both. Until they match, a setting the newer half added may do nothing, and the dashboard may describe the controller wrongly. The notification comes once they have differed for 30 minutes, so updating one and then the other doesn't raise it. It names the half that's behind and both version numbers, and it goes by itself once they match.

**Watering meanwhile.** Carries on as set. A setting only the newer half knows is read with a built-in value, or not at all.

**Likely causes**

- One half was updated and the other wasn't.
- The integration was updated, but Home Assistant hasn't been restarted since, so the old integration still runs.

**Suggested fixes**

- Update the half that's behind in Settings → Updates. The integration is PHASE Control, and the app is PHASE Controller.
- Restart Home Assistant after updating the integration.

## Checks across zones (CS-5xx)

<a id="cs-501"></a>

### CS-501: Much less water than the other zones

*Information · Notification*

**What it means.** The zone has been given far less water today (under 40 %) than the middle of the room's other zones.

**Watering meanwhile.** Carries on as normal. This is advice only.

**Likely causes**

- Smaller plants, or plants that drink less.
- The probe sits in a wetter spot than the roots, so the zone seldom asks for water.
- A valve or dripper problem.

**Suggested fixes**

- Compare the plants, and check the probe's position.
- Do a catch test on this zone and a neighbour.

## Repairs cards (CS-6xx)

<a id="cs-601"></a>

### CS-601: Kill switch helper missing

*Critical · Repairs card · Urgent*

**What it means.** The integration can't find the switch the controller uses to decide whether it may water this room. The card names it.

**Watering meanwhile.** Nothing in the room is watered while the switch is missing.

**Likely causes**

- An installation from before the setup wizard, whose helper input_boolean.f2_control_enabled was deleted.
- On a room made by the wizard, the controller app was started before the integration was set up, and still reports its built-in name.
- Another switch the card names, from the controller app's enable_flag option or a room's own Engine Enabled switch, was removed or renamed.

**Suggested fixes**

- On a room made by the wizard, do NOT create the helper. The room's own switch is Engine Enabled. The card came from a controller app started before setup, and clears once the controller has picked the room up.
- Only on a room really gated by input_boolean.f2_control_enabled, create it under Settings → Devices & services → Helpers → Toggle, and leave it OFF until you are ready to water.
- For any other switch the card names, check it still exists in Home Assistant, and check the controller app's enable_flag option.

<a id="cs-602"></a>

### CS-602: Engine not running

*Warning · Repairs card · Urgent*

**What it means.** The controller app reports a heartbeat every minute, and the integration hasn't seen one for more than 10 minutes. The integration only creates the settings. The app is what waters.

**Watering meanwhile.** No automatic watering while the controller app isn't running.

**Likely causes**

- The controller app isn't installed, isn't started, or has stopped.
- The app can't reach Home Assistant.

**Suggested fixes**

- If it isn't installed yet, press Install the controller app on PHASE Control's Overview.
- Start the controller app and read its log.
- If you only water by hand, ignore this.

<a id="cs-603"></a>

### CS-603: Zone with no moisture sensor

*Warning · Repairs card*

**What it means.** A zone has no moisture probe mapped, so it can't be steered by moisture.

**Watering meanwhile.** As for CS-102. While the room is Steering the zone is still watered, with the same shots as a zone whose probe is working. With none, it gets one shot every 90 minutes, day and night, each the size of its maintenance shot, until its daily water limit is spent. An irrigation strategy's hold (CS-606) doesn't stop these timer shots. Don't hand-water it on the assumption that the controller won't.

**Likely causes**

- The zone was set up without a probe, or its probe was cleared.

**Suggested fixes**

- Map a moisture probe to the zone in PHASE Control → Settings → Rooms & hardware (or Configure).
- If the zone shouldn't be watered without a probe, pause it with Pause zone scheduling. A paused zone gets no water at all.

<a id="cs-604"></a>

### CS-604: Zone sensor unavailable

*Warning · Repairs card*

**What it means.** The zone's combined moisture sensor reads unavailable, because the probe behind it isn't reporting. The controller raises CS-102 for the same zone.

**Watering meanwhile.** As for CS-102.

**Likely causes**

- The probe is offline, renamed, or removed.

**Suggested fixes**

- Check the probe under Settings → Developer tools → States, and the zone's mapping in Settings → Rooms & hardware.

<a id="cs-605"></a>

### CS-605: Settings not where the controller looks for them

*Warning · Repairs card*

**What it means.** The controller finds each setting by its exact entity id, and the settings listed on the card are registered under other ids. It runs on its built-in values for them (CS-402).

**Watering meanwhile.** Carries on, on built-in values. Keep the room on Watching only until this is fixed.

**Likely causes**

- An entity id was edited in Settings.
- The room was created while Home Assistant was still running an older integration after an update, before a restart.

**Suggested fixes**

- With one or two listed, change the id back under Settings → Devices & services → Entities → the entity → the cog.
- With nearly all listed, delete the PHASE Control entry, restart Home Assistant, and add it again.
- Nothing is renamed for you, because an id you chose on purpose is yours to keep.

<a id="cs-606"></a>

### CS-606: Irrigation strategy is holding its zones

*Critical · Repairs card*

**What it means.** The room's irrigation strategy is holding steering. A strategy in error, or one the controller cannot use, holds every zone in the room. A zone the strategy runs that is not scheduled today is held on its own. The card gives the reason.

**Watering meanwhile.** Held zones get only the overnight emergency and watchdog shots, and a zone with no moisture reading its timer shots, until the hold clears. Routine steering waits.

**Likely causes**

- The strategy went into error, for example because its zones no longer match the room.
- The controller reports that it cannot use the strategy.
- A zone the strategy runs is not scheduled today.

**Suggested fixes**

- Open Strategy → Schedule in PHASE Control and read the reason.
- If it stays in error, fix the cause, then disarm the strategy and arm it again.

<a id="cs-607"></a>

### CS-607: Irrigation strategy has not moved on to today

*Warning · Repairs card*

**What it means.** At lights-on the strategy could not apply the new day. It keeps its last valid targets (a strategy waiting to start stays armed) and tries again every minute.

**Watering meanwhile.** Carries on. The controller keeps steering on the last valid targets.

**Likely causes**

- The controller was not reporting at lights-on.
- A probe was stale at lights-on.
- The lights-on hour could not be read.

**Suggested fixes**

- Usually nothing. It clears by itself once the cause is fixed.
- If it stays, check the controller app is running and the probes are reporting.

<a id="cs-608"></a>

### CS-608: Stock tanks running low

*Warning · Repairs card*

**What it means.** One or more of the room's stock tanks is at or below its low mark. Each refill of the room's reservoir takes from a stock tank what its doser gave, as the feed recipe in use says.

**Watering meanwhile.** Carries on. Batches made from an empty stock tank will be short of that nutrient.

**Likely causes**

- Batches have drawn the stock down to its low mark.
- A tank was refilled but Refilled was not pressed, so its level is still the old one.

**Suggested fixes**

- Refill the tank, then press Refilled in PHASE Control → Feed → Reservoir.
- Or set the level you read off the tank. The card clears itself once every tank is above its low mark.

## Reservoir and nutrient batches (CS-7xx)

<a id="cs-701"></a>

### CS-701: Nutrient batch stopped part-way

*Warning · Notification*

**What it means.** The room's reservoir refill stopped before it finished. The notification says where it was (filling, dosing or mixing), why it stopped, and what each doser had given so far.

**Watering meanwhile.** The room's watering carries on from the reservoir, which holds whatever the refill had reached. No refill starts by itself until the reservoir reads enough for the room's next round of shots. So under its minimum, watering waits (CS-704) until a test refill or a fill by hand.

**Likely causes**

- The room's watering switch, or the room, was switched off.
- A switch the batch keeps on (the fresh water, the pump, the recirculation solenoid or a doser) was switched off or went offline.
- A switch did not switch on or off when told. One that will not switch off also latches a hardware hold (CS-301).
- The controller app was stopped part-way for more than 10 minutes, or it crashed. Back within 10 minutes, it carries the refill on.
- Home Assistant restarted while a doser ran, or a switch didn't read again within 3 minutes of Home Assistant coming back.

**Suggested fixes**

- Check how full the reservoir is and which nutrients went in (Feed → Reservoir shows the last batch).
- Dose what is missing by hand, or empty the reservoir and run a test refill (Settings → Rooms & hardware).
- If a switch failed, check that device before the next batch.

<a id="cs-702"></a>

### CS-702: The reservoir did not fill

*Warning · Notification*

**What it means.** Half-way through its fill time the reservoir's level had risen less than 5 points, or read nothing. So the fresh water was switched off before the pump started, and nothing was mixed or dosed. If the fresh water then doesn't read off, a hardware hold (CS-301) is latched too.

**Watering meanwhile.** Held while the reservoir is under its minimum (CS-704). No automatic refill starts again until the reservoir reads enough.

**Likely causes**

- The water supply is off, or its pressure is too low for the fill time.
- The fresh-water solenoid, or its switch, did not open.
- The level sensor is stuck, dirty or not reading the water surface.
- Half the Fresh-water fill adds less than 5 points to this reservoir (a big reservoir, or a short fill).

**Suggested fixes**

- Check the water supply and the fresh-water solenoid.
- Check that the level sensor's reading moves when the water level does.
- Then run a test refill (Settings → Rooms & hardware), or refill it by hand.

<a id="cs-703"></a>

### CS-703: A nutrient batch could not start

*Warning · Notification*

**What it means.** A refill was asked for (a test refill, or the room's Mix a Batch Now button in Home Assistant), or was due because the room's next shots would take the reservoir under its minimum with automatic refills on, but could not start. The notification names why. Nothing was switched on. A refill due by itself while the reservoir is too full for its fill raises nothing. It starts after the next shot, which gives only what the reservoir has above its minimum if it must.

**Watering meanwhile.** Unchanged, until the reservoir reaches its minimum (CS-704).

**Likely causes**

- No feed stage is chosen, the stage's recipe doses nothing, or it uses a doser with no switch mapped.
- A dose in the stage's recipe would run longer than a doser may (30 minutes) at the fill litres and the doser's flow, in settings saved before such a dose was refused.
- The room's watering switch is off, the room is switched off, a hardware hold is latched or a setup change is waiting.
- The pump, the main line, a zone valve, the fresh-water or recirculation solenoid or a doser reads on (something else is using it) or offline.
- The reservoir, its pump or its recirculation solenoid is not mapped in Settings → Rooms & hardware.
- The fill could overflow the reservoir. It reads too full for the litres the fill adds, its level reads nothing, or, before a refill has shown how far the fill raises it, one asked for by hand reads above 10% (or its minimum).

**Suggested fixes**

- Deal with the reason the notification names, then run the test refill again (Settings → Rooms & hardware).
- For a reservoir that is too full for a fill, wait for it to run down, or drain it first.
- For a dose that would run too long, lower the fill litres or the recipe's strength or parts, or check the doser's flow, on Feed → Reservoir and Feed → Recipes.
- If you have checked that the reservoir has room for the fill, tick Run anyway in the test refill.

<a id="cs-704"></a>

### CS-704: Watering held, reservoir too low

*Warning · Notification · Urgent*

**What it means.** A shot would take the room's reservoir under its minimum (or, before the room's shots or a refill have shown how far a litre of shots takes its level, it already reads under it), and no refill can start by itself. Automatic refills are off, the last one did not raise it, its fill adds more than the reservoir holds above its minimum, or something stops one. A pump that runs the reservoir dry loses its prime.

**Watering meanwhile.** No zone in the room is watered from the reservoir until it reads enough again. Then watering goes on by itself. The dashboard says so from the moment the room's next round of shots would take the reservoir under its minimum, before a shot waits. The room's line reads Not watering, Needs you lists it, and the Reservoir card turns orange and says Watering held.

**Likely causes**

- The reservoir ran down with automatic refills switched off.
- The last refill did not raise the level (CS-702).
- The fill adds more than the reservoir holds above its minimum, so a refill could overflow it even there.
- A refill could not start (the notification says why).

**Suggested fixes**

- Refill it with a test refill (Settings → Rooms & hardware), or fill it by hand.
- To refill by itself next time, turn on automatic refills on the Feed → Reservoir page.
- If the fill adds more than the reservoir holds above its minimum, shorten Fresh-water fill and set Fill litres to the litres it then adds, or lower Minimum level, on the Feed → Reservoir page. Lowering Fill litres alone changes the doses, not how much water the fill adds.
- A pump that primes itself can go lower. Set Minimum level to 0% to turn this off.

<a id="cs-705"></a>

### CS-705: Reservoir level not reading

*Warning · Notification*

**What it means.** The reservoir's level sensor has read nothing for 5 minutes (unavailable, unknown or not a number), with the room's distances when full and when empty set.

**Watering meanwhile.** Carries on, but the controller can't tell how much is left. No refill starts by itself, and nothing keeps the reservoir above its minimum.

**Likely causes**

- The sensor's device is offline, or reports unknown or unavailable.
- The sensor's readings failed, and its timeout filter (ESPHome) reports unknown.
- The sensor mapped in Settings → Rooms & hardware was renamed or removed.

**Suggested fixes**

- Check the level sensor and its device in Home Assistant.
- Check the reservoir by eye until it reads again.
- An ESPHome ultrasonic whose echoes fail keeps showing its last good value unless a timeout filter reports unknown. Add one (the user guide's Reservoir section) so a failed sensor is noticed.

<a id="cs-706"></a>

### CS-706: Reservoir low, refill it

*Information · Notification*

**What it means.** The room's reservoir has read at or under its reminder level (Remind me at, on the Feed → Reservoir page) for 3 minutes, and nothing refills it by itself. Automatic refills are off, or the room has no fresh-water or recirculation solenoid, pump or doser to refill it with. The notification gives the level, the litres left once a refill has shown what 1% holds, and the rounds of shots before its minimum once the room's shots or a refill have shown how far they take it.

**Watering meanwhile.** Carries on as normal until the reservoir reaches its minimum. There it waits for a refill (CS-704).

**Likely causes**

- The room's shots have drawn the reservoir down since it was last filled.

**Suggested fixes**

- Refill the reservoir by hand. The reminder goes once the level reads 5 points above its reminder level. It comes again each day the level stays at or under it.
- To have it refill by itself, map its fresh-water and recirculation solenoids and dosers in Settings → Rooms & hardware, then turn on automatic refills on the Feed → Reservoir page.
- To stop these reminders, set Remind me at to 0%.

<a id="cs-707"></a>

### CS-707: Watering held, recirculation on

*Warning · Notification*

**What it means.** A shot came due while the reservoir's recirculation solenoid read on, with no refill running. The pump's water would go back into the reservoir instead of to the drippers, so the shot waits. The controller leaves the solenoid on, in case it is on for a reason, such as circulating the tank by hand.

**Watering meanwhile.** No zone in the room is watered while the solenoid reads on. Once it reads off, watering goes on by itself and the notification goes. Meanwhile the room's line reads Not watering, and Needs you lists the zones that are waiting.

**Likely causes**

- Someone switched the recirculation on by hand, to circulate or heat the tank, and it is still on.
- An automation, or another app, switched it on.
- Its device restarted and came back with it on.

**Suggested fixes**

- Switch the recirculation solenoid off in Home Assistant once you are done with it.
- If it comes on by itself, open the switch's Activity in Home Assistant to see what switched it on. For a device that comes back with it on, check what its switch does at start-up (ESPHome's restore_mode).

<a id="cs-708"></a>

### CS-708: A shot took far more from the reservoir than usual

*Warning · Notification · Urgent*

**What it means.** Once the reservoir's level had settled after a shot, the shot had taken it down far further than this room's shots usually do for their litres. By default that is 3 times as far (Leak factor), at least 10 L further (Leak litres) and 2% of the reservoir. What is usual is learned from the room's own shots, so drippers that give more than they are set to are no leak. Until three shots have taught it, nothing is judged. A level that reads leaky is read again a minute later first, so one bad reading is no leak. Shots in a row, such as each zone's in a room with a valve for each, are judged together. The notification gives what the shot took, in litres once a refill has shown what 1% of the reservoir holds.

**Watering meanwhile.** Carries on. If the next shot does the same, watering in the room is held (CS-709), unless its leak check is set only to warn. A shot that takes what is usual takes this down, and so does Clear warning.

**Likely causes**

- A line burst, or a fitting came loose.
- A lateral or a dripper came off its clip or out of its pot, so the water runs to waste.
- Water was drawn from the reservoir by hand while the shot ran.
- The level sensor misread, twice in a row.

**Suggested fixes**

- Check the room's lines, fittings and laterals while a shot runs.
- If nothing leaks, press Clear warning on the Feed → Reservoir page (Leak check), or the Clear warning button on the phone's notification. The warning ends, and the check keeps what it has learned for the room.
- If it keeps saying so while nothing leaks and the shots take what they always have, press Learn again there. The check forgets what it learned for the room and learns it again from the next three shots.
- If it still keeps saying so, raise the Leak factor or Leak litres there, or set the factor to 0 to switch the check off.

<a id="cs-709"></a>

### CS-709: Watering held, a leak?

*Critical · Notification · Urgent*

**What it means.** Two shots in a row took far more from the reservoir than this room's shots usually do (CS-708). Water is probably escaping, and each shot would lose more of the feed.

**Watering meanwhile.** Only rescue shots run in the room. A zone that reads at or under its rescue level gets its shot in any phase. In daylight, a zone left without water for its watchdog hours gets the watchdog's. A zone without a probe reading keeps its timer shots, and a test shot asked for by hand runs too. Better some water, even leaking, than plants left to dry out. The hold stays until the room's watering is switched off (Watching only), or the room is. Then watering can go back on. Learn again, unticking the hold or switching the leak check off ends it too. Meanwhile the room's line reads Not watering, with Switch watering off…, and Needs you lists the zones that are waiting.

**Likely causes**

- A line burst, or a fitting came loose.
- A lateral or a dripper came off its clip or out of its pot, so the water runs to waste.
- Water was drawn from the reservoir by hand while the shot ran.
- The level sensor misread, twice in a row.

**Suggested fixes**

- Find the leak and fix it. Check the lines, fittings and laterals.
- Then switch the room's watering off (Watching only) and back to Steering. That ends the hold, and the count of leaky shots starts again.
- If nothing leaks and the shots take what they always have, press Learn again on the Feed → Reservoir page (Leak check) instead. That ends the hold, and the check learns again from the next three shots what the room's shots take.
- For a room that should only be warned, untick Hold watering at the second leaky shot in a row on the Feed → Reservoir page (Leak check).

<a id="cs-710"></a>

### CS-710: A shot took almost nothing from the reservoir

*Warning · Notification · Urgent*

**What it means.** Once the reservoir's level had settled after a shot, the shot had taken it down a third as far as this room's shots usually do for their litres, or less. It was also at least the Leak litres (10 L by default) and 2% of the reservoir short of that. Its water most likely didn't reach the plants. A level that reads that way is read again a minute later first, so a level sensor slow to show the drop is no dry shot. A shot like that teaches the leak check nothing, so what it learned for the room stays as it was.

**Watering meanwhile.** Carries on. A shot that takes what is usual takes this down, and so does Clear warning.

**Likely causes**

- The pump lost its prime, after the reservoir ran dry or with air in its line.
- A valve didn't open, or a tap on the line is closed.
- A filter or the pump's intake is blocked.
- The level sensor stopped following the water, twice in a row.
- The room's shots take less from the reservoir than they did, after a change to its drippers or plants.

**Suggested fixes**

- Check that water comes out of the drippers while a shot runs, and prime the pump if it has lost its prime.
- Check the valves, taps and filters on the line.
- If the plants are getting their water and the room's drippers or plants have changed, its shots now take less from the reservoir. Press Learn again on the Feed → Reservoir page (Leak check), so the check learns what they take now.
- If the plants are getting their water and nothing has changed, press Clear warning there, or the Clear warning button on the phone's notification. The warning ends, and the check keeps what it has learned for the room.

## Safety shots (CS-8xx)

<a id="cs-801"></a>

### CS-801: Rescue shot fired

*Warning · Notification · Urgent*

**What it means.** A zone's moisture fell under its rescue level, so the controller gave it a rescue shot. Rescue shots come in P3, the last hours before lights-off and through the night, and the daily water limit doesn't stop them. A zone that needs one has dried further than its plan meant it to. The notification counts the zone's rescue shots that night and goes at lights-on. On a phone, the first rescue shot in a zone each night comes at once, and any more that night come together in one update, at most once an hour.

**Watering meanwhile.** The zone got a shot of its Rescue shot size. It gets another each time it reads under its rescue level again, once the P3 time between shots has passed. Steering carries on as before.

**Likely causes**

- The zone drank more than its shots gave it, on a hot day or as the plants grew.
- A dripper is blocked or out of its pot, so less water reached the zone than the controller counted.
- Watering was held for a while (by a low reservoir, a suspected leak or high EC), and the zone dried meanwhile.
- The overnight dryback target is close to the rescue level, so a fast night reaches it.
- The probe reads low, because it moved or the substrate around it dried first.

**Suggested fixes**

- Check the zone's drippers, and that their water reaches the pot.
- On the Overview, open the zone's day. Shots that didn't lift its moisture mean the water isn't reaching the probe.
- If the zone needs rescue shots most nights, ease its overnight dryback (a smaller P3 dryback target) or set it wetter before lights-off.

<a id="cs-802"></a>

### CS-802: Safety shot, no water for hours

*Warning · Notification · Urgent*

**What it means.** With the lights on, a zone went longer than its Watchdog Hours (3 unless set otherwise) without a shot while reading under its maintenance trigger, so the controller gave it a safety shot. It goes in even over the daily water limit. Steering should have watered the zone long before this, so something kept it from doing so. The notification counts the zone's safety shots that day and goes at the next lights-on. On a phone, the first safety shot in a zone each day comes at once, and any more that day come together in one update, at most once an hour.

**Watering meanwhile.** The zone got one shot of its maintenance shot size. Another follows each time it goes that long again without water while under its maintenance trigger.

**Likely causes**

- The daily water limit was spent, so the routine shots stopped.
- The irrigation strategy is holding the zone's steering (CS-606), so only rescue and safety shots run.
- Every shot was held for hours for another reason the notifications named.

**Suggested fixes**

- Find what stopped the routine shots. The zone's day on the Overview and the activity log show the shots held, and why.
- If the daily water limit ran out, check the zone isn't losing water to a leak, then raise the limit if it needs more.
- If the strategy holds the zone, see CS-606.
