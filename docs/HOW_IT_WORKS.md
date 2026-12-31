# How PHASE Control works

This page explains, in plain words, how PHASE Control decides when to water and how much, so you
can tell why a zone did what it did without reading any code. It is about the reasoning; the
[User guide](USER_GUIDE.md) is about using the dashboard, and every setting's **?** on
**Strategy → Today** says what that one setting does.

Where the [Athena Handbook](https://athenaag.com) gives guidance, its page number is given beside it.

- [The short version](#the-short-version)
- [The grow day in four phases](#the-grow-day-in-four-phases)
- [Dryback](#dryback)
- [The rescue level](#the-rescue-level)
- [Auto setpoints](#auto-setpoints)
- [Vegetative and generative](#vegetative-and-generative)
- [Substrate EC](#substrate-ec)
- [Limits, holds and safety nets](#limits-holds-and-safety-nets)
- [Reading the grow-day charts](#reading-the-grow-day-charts)
- [Feeding: the reservoir](#feeding-the-reservoir)
- [Common questions](#common-questions)

## The short version

- **Every minute**, the controller reads each zone's moisture (VWC) and substrate EC, works out which
  phase of the day the zone is in, and decides whether it needs a shot and how big.
- **Nothing guesses.** The same readings, settings and time of day always give the same decision, and
  the dashboard shows the numbers behind each one. No AI makes any decision.
- **A grow day is one photoperiod,** lights-on to the next lights-on. The day's shot and water
  counters start again at lights-on, not at midnight.
- **Shots are a percentage of the substrate.** A 3% shot on 40 plants with 5 L each is 6 L; how long
  the valve stays open comes from your drippers and their flow (**Settings → Rooms & hardware**).

## The grow day in four phases

![Today's targets graph: a zone's targets for each phase, the recorded day and a projected one, with the four phases along the bottom](../img/plan-graph.png)

| Phase                  | What happens                                                                 | What ends it                                                                                                                    |
| ---------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **P0** morning dryback | No routine watering. The plants start drinking before the first shot.        | The first of: moisture down by the **Additional dryback**, the **Latest first shot** time, or moisture under the rescue level. |
| **P1** ramp            | A shot every **Time between P1 shots**, up to the **Peak VWC target**.       | The peak target reached (with substrate EC back near its target, and any **Additional runoff** through), or **Maximum P1 shots** fired. Lights-off. |
| **P2** maintenance     | A shot each time moisture falls below the maintenance trigger.               | Lights-off, or a little earlier when the overnight dryback needs the time.                                                      |
| **P3** overnight       | No routine watering. The zone dries back, and is held at its dryback target. | Lights-on: the next day's P0.                                                                                                   |

### P0: the morning dryback

Athena calls this "transpiration before irrigation": the plants start drinking before the substrate
is watered. P0 ends, and P1 starts, at the first of:

- moisture falls by the **Additional dryback** (3% unless changed) below its highest reading since
  lights-on. Athena's additional dryback is 1 to 5% (p. 39);
- the **Latest first shot** time after lights-on passes. Athena puts the first shot 30 minutes to
  2 hours after lights-on (p. 39), and 1 to 2 hours on its P1 page (p. 36);
- moisture is under the rescue level, so the zone is watered at once.

So how long P0 lasts depends on how fast the plants drink in the morning: often the additional
dryback comes first, and the latest first shot is only the limit. A zone that dried under its
maintenance trigger overnight still has its morning dryback. That is the usual case, since the
night's dryback ends well under the daytime trigger. Only the rescue level, the emergency floor,
skips it.

### P1: the ramp

A shot every **Time between P1 shots**, starting at **First P1 shot** and growing by **Each P1 shot
adds**, until moisture reaches the **Peak VWC target**. Athena: "2%-6% shots, spaced 15-30 minutes
apart allows the substrate to gradually build up to target VWC%" (p. 36).

The ramp ends when moisture reaches the peak target and substrate EC is back within 15% of the P1 EC
target (with no EC reading, once at least one shot is in), or when **Maximum P1 shots** have fired.
There is deliberately no time limit: a ramp that is held up (a refill in progress, say) waits and
carries on. Lights-off is the only other way out. The peak target is capped at **Full saturation**,
the most the substrate can hold: a target above it could never be reached.

**Additional runoff (%)** (0 unless set) keeps the ramp going past its peak. Nothing changes while the
ramp climbs. Once moisture reaches the peak target, the ramp keeps firing shots, spaced by **Time
between P1 shots** like the rest of the ramp, each the size its next shot would have been and never
more than is still to go, until that much more water, as a percentage of each plant's substrate, has
gone through. The substrate is full by then, so that water runs off and carries salt out with it.
Each shot counts what it delivered, worked out from the zone's pot size, plants and drippers, and a
shot cut short counts what it gave. Moisture dropping back under the peak between these shots does
not start the ramp again. **Maximum P1 shots** still ends the ramp, and once the daily water limit is spent the
runoff stops where it is. Athena's P1 page says "Use 2-6% shots every 15-30 minutes until 2-7% runoff
is achieved" (p. 36), and for the day as a whole it gives 8 to 16% in vegetative steering and 1 to 7%
in generative (p. 40).

### P2: maintenance

A **Maintenance shot size** shot each time moisture reads below the maintenance trigger (**Maintenance
shot when below**), at least **Time between P2 shots** after the last shot, so each one can soak down
to the probe before moisture is judged again. The peak down to the trigger is the daytime dryback.

In its last 3 hours, P2 can hand over to P3 early: if, at the rate the zone is drying, reaching the
dryback target would take every hour left until lights-on, the night's dryback starts now instead of
at lights-off.

In a room whose zones share one valve, the trigger goes by the room's one reading, and each zone is
also held at its own **P3 dryback target** line by day, as it is overnight. Once the first zone dries
to its own line, a **Rescue shot size** shot waters them all, at least **Time between P3 shots** after
the last shot and once the probe has shown the last hold shot. So a zone that dries back faster than
the others doesn't pass its line in the afternoon and start the night under it, to be watered back up
overnight.

### P3: overnight

P3 stops routine watering and lets the zone dry back toward its **P3 dryback target**. If it gets
there, the zone is held there: a **Rescue shot size** shot each time it dries under that level. Under
the **rescue level**, a rescue shot fires. At lights-on the zone goes back to P0, and a new grow day
begins.

Every P3 shot, hold or rescue, waits at least **Time between P3 shots** after the last shot (10
minutes unless changed), so its water can reach the probe before moisture is read again. The
controller checks every minute. Read sooner, moisture has not moved yet, and a zone still reading
low would get another shot each minute until the water arrived. Set it longer than a shot takes to
show on your probes.

A hold shot also waits until the probe has shown the last one, by rising 2 points from its lowest
reading since, or a point over where it was, for up to 2 hours. In a room whose zones share one
valve, that is the probe of the zone the last hold shot was for. So no hold shot goes in on top of one
the probe can't see yet. One probe took over 4 hours to show a night's first hold shot, and 11 had
gone in before it rose. Another showed none all night, and with nothing more after its first the zone
dried to near its rescue level by morning. So after 2 hours the next may go in anyway, and a zone
whose probe shows none gets one every 2 hours at most. The dashboard's Next says when. A rescue shot
never waits for that.

Lights-off ends P1 and P2 straight away: no zone carries a half-finished ramp into the night.

## Dryback

The dryback target is a **percentage of the day's peak**, not percentage points, as Athena uses it.
A 40% dryback from an 80% peak ends at 48% VWC (80 × 0.6), not at 40%.

The day's peak is the zone's highest reading since lights-on, counted from 30 minutes after each
shot. For a while after a shot a probe can read the water still running past it. One zone read over
88% for half an hour as its ramp ran through it, and settled at 84.4% within the hour. Taken from its
wettest reading, its 30% dryback ended at 64.6%, a 24% dryback from where it settles. While a shot's
water is still draining, a reading over the day's peak counts as the peak, so a zone that wet is never
taken to be drying back. The morning's additional dryback counts from the same peak.

Athena's P3 dryback targets are 30 to 40% for vegetative and 40 to 50% for generative (p. 39). A new
room starts at 35% vegetative and 45% generative, the middle of each.

How far a zone actually dries overnight comes down to four things:

1. **Where it starts at lights-off.** A zone topped up at 7 pm starts the night near its peak; one
   whose maintenance shots stopped at 3 pm has already dried for hours. Athena: "The grower can control
   the amount of dryback by adding or subtracting P2 shots at the end of the day" (p. 37).
2. **How fast the plants drink at night.** With the lights off they drink far less than by day, so
   the night dries a zone much more slowly than the afternoon did.
3. **The target is a floor, not a pull.** P3 stops the zone drying past the target; it never makes it
   dry faster. A slow night simply ends above the target.
4. **The rescue level beneath it.** A target that would end under the rescue level cannot be reached:
   the rescue stops the zone there.

## The rescue level

**Rescue shot when below** is your emergency floor. In P3, a rescue shot fires whenever moisture reads
under it, at least **Time between P3 shots** after the last shot, even when the day's water limit is
spent. Athena: "Caution: make sure to monitor the
drybacks in larger plants to avoid drying back past wilting point" (p. 41). Set it above the wilting
point.

Nothing automatic moves it. Auto setpoints never changes it; the other targets keep clear of it
instead: the maintenance trigger stays at least 3 points above it, and a dryback planned to end under
it is planned only as deep as it allows.

## Auto setpoints

![Strategy → Today: a zone's targets, the day they make and what each setting is](../img/manual-setpoints.png)

Auto setpoints is optional, one switch per room (on **Strategy → Today**, under **What the
controller works out for itself**). It never fires a shot itself: the engine still waters by the rules above. It keeps
three settings attainable for each zone, from how that zone has actually behaved: the **Peak VWC
target**, **Full saturation** and the **maintenance trigger**. After a ramp that has stopped climbing,
it may also raise the zone's **P1 EC target**, just enough for the ramp to hand over to P2 and never
above the zone's P2 EC target: once moisture has stopped rising, more water at the top only runs
off. It never touches the rescue level, the dryback target or any timing. While it is on, those
three can't be typed in or dragged on the chart, because a value it doesn't set
would not last (it puts its own back at its next pass), and loading a targets file leaves them to it.
Turning it off leaves them where it put them, to set by hand.

### What it learns

- **What a shot keeps.** For each shot, the rise that is still there 20 minutes later (or just before
  the next shot). The first minutes after a shot read the water still draining, not what the substrate
  kept. A rise of more than 3 points for each 1% of shot isn't believed: a probe that sees the whole
  substrate reads at most 1. A zone whose ramp shots with room all read that steep (a probe under a
  dripper, or a pot size or plant count set larger than the substrate) is planned with 3 until a ramp
  shows less, and its log says so. After two or more ramp shots that barely move the reading, the climb
  that follows counts as one rise over all of their water, once it ends. A probe the water reaches late
  shows the earlier shots only then, and one shot's rise would read their water as its own.
- **How fast the zone dries,** by day and by night, from quiet spells at least 30 minutes after a
  shot. Each morning, the learned rate moves 30% of the way toward the grow day just gone, so one odd
  day doesn't swing it.
- **Where the substrate is full.** When the last two ramp shots stop lifting moisture, the zone has
  reached its peak: that becomes the peak target. It is held for 3 days, then tried 1 point higher. A
  ramp that reaches its target while still climbing aims a point higher the next day, and where its
  last shot settles becomes the peak, if that is higher.

Until it knows what a shot keeps and has two days of each drying rate, it only keeps the peak target
and the maintenance trigger near the zone's peak; the day plan below starts after that. A ramp is
judged once it is over: one that ended well under a peak the zone has reached before, or never lifted
the reading, looks like a delivery or probe problem. Nothing is learned or changed, and the zone's
Auto line says to check the dripper, line and probe. Flat shots partway through a ramp are not judged
on their own: water can take half an hour to reach a probe, and a ramp can sit flat for a few shots
before it climbs again. Every ramp is judged once its last shot has settled, 20 minutes after it or
at the next shot. The peak it gives is its highest settled reading, so that shot counts. A ramp ends
as the shot that met its target lands, and that shot is the one most likely to show the zone holds
more than its peak. A ramp that settles under the peak leaves the peak as it is.

**Relearn peak** forgets the learned peak, and where the zone settles once drained, for when the
plants or the probe change. The zone's next ramp finds the new one, today's if it hasn't ended, and
a ramp already over is not judged again. For that ramp the Peak target and Full saturation go up to
100%, so no target from before stops it, and it ends where the substrate stops taking water. With no
peak to check that against, a probe the water reaches late, which creeps up about half a point a
shot until the substrate is nearly full, would look full. So a relearn's plateau must hold for two
more ramp shots, each settling less than half a point over it, and the ramp may fire two shots past
Maximum P1 shots for them. A relearning ramp that ends without one learns no peak, unless it met its
target (the Peak target as set with Auto setpoints off, or 100%), and the next morning's ramp tries
again. That ramp's shots go in at full size, the size they are set to, even where EC shot sizing
would halve them.

### How it plans the day

- **Maintenance trigger, through the day:** the peak less what one maintenance shot lifts, so each
  shot tops the zone back up to about its peak. A probe still draining when the ramp's peak is read
  gives a peak over where the zone settles once that water has gone, and the zone can't then stay
  over the trigger. Two maintenance shots in a row that keep nothing near the peak show where it
  settles, and the trigger stays one maintenance shot under that level from then on. Shots that keep
  nothing further under the trigger still go in, because a plant drinking them as fast as they go in
  reads the same.
- **When maintenance shots stop:** as late as they can, while leaving the rest of the day and the
  night enough time to reach the dryback target, by the zone's learned drying rates. A vegetative
  zone keeps them until at least 3 hours before lights-off, a generative one until the middle of the
  day. P1 always runs in full.
- **After that stop, overnight and through P0:** the trigger drops to 2 points under where the planned
  dryback ends, so no top-up fires and P0 runs its course.
- **Never against the rescue level:** the trigger stays at least 3 points above it, and a dryback that
  would end under it is planned only as deep as it allows, with its hold 5 points above it.

Big moves are taken in steps of up to 10 points a minute, so **Today's events** can show the
maintenance trigger change three times in a row as P2 begins.

When tonight's dryback is out of reach, the zone's Auto line says so, for example _"45% dryback
unreachable at this zone's uptake: about 30% tonight, with maintenance shots until 19:00"_. It keeps
learning: a night slower than it expected brings the next day's stop earlier, a little at a time.

An armed irrigation strategy owns its room's targets. While one is in control, Auto setpoints stands back.

## Vegetative and generative

Each zone has a **steering mode** (or the room's growth stage, when the zone has none). It picks:

- which **P3 dryback target** applies, the vegetative or the generative one;
- which set of **substrate EC targets** each phase uses;
- for Auto setpoints, how early maintenance shots may stop.

Athena: "A smaller dryback creates less stress on the plant forcing more vegetative growth cues", and
"A large dryback stresses the plant forcing more generative growth cues" (p. 37). A peak target between
field capacity and full saturation forces runoff (vegetative); one at or below field capacity
restricts it (generative) (p. 40).

## Substrate EC

When a zone's probe reads EC, EC shapes the watering:

- **Shot size follows EC.** Substrate EC well over the phase's target makes shots bigger (up to
  double, to dilute); well under it, smaller (down to half). Athena: "Decrease Substrate EC: Increase
  shot size"; "Increase Substrate EC: Decrease shot size" (p. 38). The steps, against the P1 target for
  a ramp shot and the P2 target for a maintenance shot: under half of it, halved; under 0.8 times it,
  70%; from 0.8 times to the target, as set; over it, 1.2 times; over 1.2 times it, 1.5 times; over 1.5
  times it, doubled. Today says it under each shot size, with the size it goes in at, and each such
  shot's line in the controller's log and Today's events says the size it was set to and why. The
  room's **EC shot sizing** switch (on Today, beside EC stacking) turns this off: shots then go in as
  set, for probes whose EC reads far from the substrate's, such as bulk EC against pore-water targets,
  which halves every shot. The other EC rules below carry on. A ramp relearning its peak (Relearn
  peak) goes in as set either way, so the peak is found with the shots set, and its line in the log
  says what EC sizing would have done.
- **P1 waits for EC.** The ramp hands over only once EC is within 15% of the P1 target.
- **Diluting shots.** In P2, EC more than 20% over target fires a larger shot to bring it down,
  when the feed is weaker than the substrate and there is room for the water. The feed's EC is the
  **Feed EC** of the feed recipe in use (Feed → Recipes). Without one, the controller counts the
  feed as 3.0 mS/cm, and so dilutes only a substrate above that.
- **Never locked out.** At the **Maximum substrate EC**, a flush fires in any phase, when the water can
  dilute it. In P0, the only shot is a flush when EC is over 2.5 times the P0 target.
- **EC stacking** (a room switch) sets the maintenance trigger 1 point lower while EC is under 90% of
  the P2 target (fewer top-ups, so EC builds) and 1 point higher while it is over 110%. It moves a
  point at a time, at most every half hour, only in P2, and each grow-day starts from the value set.
- **Settled readings only.** For about 45 minutes after a shot the probe reads the fresh feed passing
  through, not the substrate, so EC rules wait for a settled reading.

With no EC reading, a zone waters by moisture alone, and Home Assistant shows why.

## Limits, holds and safety nets

**Switches.**

| Switch       | Off means                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------ |
| **Room**     | Nothing growing: no watering, no refills, no alerts. Readings still show.                                          |
| **Watering** | No shots and no refills or dosing. Phases, peaks and what each zone is waiting for are still worked out and shown. |
| A **zone**   | That zone gets no shots; the rest of the room carries on.                                                          |

![A room switched off: no irrigation, no alerts, readings still shown](../img/room-off.png)

**Daily water limit.** Each zone's day has a water budget. Routine shots stop when it is spent; the
P1 ramp, rescue shots, the EC anti-lockout flush and the watchdog still go.

**Watchdog.** With the lights on and outside P0, a zone that has had no water for the **Watchdog
interval** (3 hours unless changed) while under its maintenance trigger gets a maintenance-sized shot,
even when the day's water limit is spent.

**Held.** A due shot waits, and **Today's events** says why, while:

- the room's reservoir is refilling, dosing or mixing;
- the shot would take the reservoir under its minimum (a refill comes first);
- the controller has just started and is still reading the room's settings (up to 3 minutes);
- a pump, main line or valve switch reads neither on nor off (its device is offline);
- the zone is under manual override;
- a hardware fault has latched: set the room to Watching only (watering off), fix it, check
  everything reads off, then set it back to Steering.

## Reading the grow-day charts

![The Overview: what the room is doing now, four numbers, and each zone's day](../img/operator-dashboard.png)

The Overview has a row for each zone, with its day as a line from lights-on to the next lights-on:

- **Black** is what the probe read, and **orange** is the forecast, an estimate from the zone's drying
  rates.
- **The grey band** runs from the maintenance trigger to the peak target. By day, a zone is where it
  should be while its line is in the band.
- **The marks under the line** are shots, paler where they are expected. A red one was due and held for
  something that needs you.
- **Along the foot** are the phases, P0 to P3, with the one it is in now in colour.

Open a zone (its name or its line) for its own page. It draws the same day as three charts, one under
the other on the same hours: moisture, root-zone EC and the water each shot gave. Each heading says what
its chart comes to, for example:

> _It peaked at 59.8% at 1:45 PM, 5 minutes earlier than yesterday_
>
> _EC is 3, right on its 3 target_
>
> _Seven shots so far, 35.9 L of its 80 L limit_

On the moisture chart, grey is yesterday, or a typical day (**Compare with**), and a diamond at the foot
is a setting that changed. The stepped line is what the controller aims for in each phase: _Dries back
to_ in P0, _Peak target_ in P1, _Maintenance trigger_ in P2 (_Maintenance stopped_ after Auto setpoints'
planned stop) and _Held at_ in P3. The names in the key switch each line off and on. Point at or tap a
chart for any moment.

**Right now**, beside the charts, says what the controller waits for next, for example:

> _Next: shot when VWC < 51.6% (now 57.2%), the 14% dryback from the 60% peak · rescue shot if VWC < 35% ·
> P0 at 10:00 AM_

Here the zone has dried back 3.7% of the 14% planned for the night. It gets a shot once it reaches its
dryback target, a rescue shot if it ever reads under 35%, and P0 starts at lights-on.

**Today's events** lists the day in order: every shot with its reason (_P1 ramp VWC 71<85_, _P2
top-up VWC 80<80_), every hold, every phase change, and every setting change with who made it: a
person, **Auto setpoints**, or an automation by name (_Auto setpoints raised Maintenance trigger to
79.9% (was 73%)_).

## Feeding: the reservoir

![The Reservoir: a batch's steps, with the doses inside Fill and mix](../img/reservoir.png)

A room with a reservoir mapped mixes its own nutrient batches: by itself with **Automatic refills**
on, or when you ask for one with **Refill by hand…**. A batch refills the reservoir with fresh water; from
half-way through the fill, the pump and the recirculation line run, and the doses go in one doser at a
time, in the recipe's order. Then the batch recirculates to mix. The room's shots wait meanwhile.
Each recipe can also give its **Feed EC**, what it mixes to: the controller waters with that feed,
so it uses the recipe in use's to judge whether a flush or a diluting shot would bring the
substrate's EC down.

With the reservoir's level set up, a refill is planned before the room's next round of shots would
take it under its minimum, so no shot takes it under; if a refill cannot happen, watering waits.
Without automatic refills, a reminder says when to refill it by hand.

Rooms take turns for fresh water. They share the supply, and a fill is timed, so two at once would
each get less water than their doses are mixed for. A refill that comes due, or is asked for, while
another room's reservoir is filling waits until that room's fresh water stops. Rooms with their own
supply can fill together: two rooms do once both are set to **Alongside other rooms** in Settings →
General → Refills.

## Common questions

**Why didn't a zone reach its overnight dryback target?**
Usually it went into the night too wet, or the night was slower than expected. Check where it was at
lights-off on the grow-day chart: if maintenance shots ran late into the evening, the night started
near the peak. Auto setpoints learns from slower nights and stops maintenance earlier the next day, a
little at a time. For a deeper dryback sooner, a generative steering mode lets maintenance stop from
the middle of the day. A target that would end under the rescue level can't be reached at all.

**Why did P0 last as long as it did?**
It ends at the first of the additional dryback, the latest first shot and moisture under the rescue
level. A slow morning reaches the additional dryback later, and the **Latest first shot** caps how
long that can take.

**Why did P1 stop short of the peak target, or keep going?**
It stops at **Maximum P1 shots** even below the target. It keeps going at the target while substrate
EC is still more than 15% over the P1 EC target, and with **Additional runoff** set it keeps going
past the peak until that much has gone through. With Auto setpoints on, a ramp whose last two shots
stop lifting moisture has found the zone's peak, and the target drops to it.

**Why did it water at night?**
In P3 a zone is held at its dryback target (a rescue-sized shot each time it dries past it) and rescued
under the rescue level. Neither is routine watering.

**Why did a zone get several shots close together overnight?**
They were rescue shots, under the rescue level. Each waits **Time between P3 shots** after the last
one, then moisture is read again, and a zone still under the level gets another. If your probes take
longer than that to show a shot, the next one fires before the first has registered and the zone
overshoots. Set the time longer than a shot takes to show, or make the **Rescue shot size** smaller.
Hold shots don't stack like that, because each waits for the probe to show the last, for up to 2
hours.

**Why did the maintenance trigger jump during the day?**
With Auto setpoints on it rises as P2 begins (in steps of up to 10 points a minute) and drops again at
the planned stop, so the night can dry. Every change is in **Today's events**.

**Why was a shot held?**
Something else had to come first: a refill, a setting still loading, an offline switch, a manual
override. **Today's events** names it, with how long it waited.

**Why doesn't Auto setpoints change my rescue level?**
It is your emergency floor. Only you change it.

**Is "Water today" measured?**
No: it is worked out from each shot's run time and your drippers' flow. A catch test or a flow meter is
what proves the water delivered.
