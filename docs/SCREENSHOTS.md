# Screenshots

The dashboard on its demo data, in the light theme it opens in, on a laptop and on a phone. These are examples of the interface, not photographs or live readings.

## Overview

![The Overview: what the room is doing now, four numbers, and each zone's day from lights-on to lights-on](../img/operator-dashboard.png)

## A zone's own page

![A zone's day: its moisture against its targets and yesterday, then its EC, each on its own scale](../img/zone-day.png)

## Room switched off

![The Overview with the room off: readings shown, no irrigation and no alerts](../img/room-off.png)

## Strategy: Today

![Today's targets: the day they make in orange, over what the probe has read and yesterday](../img/plan-graph.png)

With two changes not saved yet, the day as saved stays in grey to compare, and the band at the foot of the screen says what they are.

![Two changes to a zone's targets: the new day over the saved one, with Discard and Save at the foot](../img/manual-setpoints.png)

Under the targets is what the zone's probe has read, over 24 hours, 72 hours or 7 days.

![A zone's moisture and EC over 72 hours, with its targets drawn over them](../img/sensor-history.png)

## Strategy: Schedule

![The Schedule: each zone's steering between vegetative and generative, a bar for each week](../img/grow-plan.png)

![The library: schedules saved to use again](../img/recipe-library.png)

## Insights: Water

![Litres since the grow started, a plant today and for the whole grow, then each zone's weeks](../img/water-use.png)

## Insights: Compare runs

![A run's moisture and EC against an earlier one, by the day each had reached](../img/run-comparison.png)

## Feed: Reservoir

![The reservoir: how full it is, when it refills itself and the next batch, step by step](../img/reservoir.png)

| Its level | Its stock tanks |
| --- | --- |
| ![The reservoir's level over the last day and where it is going](../img/tank-status.png) | ![Each stock tank: what a batch takes, what is left and for how many batches](../img/stock-tanks.png) |

## Feed: Recipes

![The recipe in use, the feed schedule and a recipe's nutrients in the order they are dosed](../img/feed-recipes.png)

## Settings: Rooms & hardware

![How water reaches each zone, the room's plumbing, and the list to work down before it waters](../img/rooms-setup.png)

## On a phone

| The Overview | Strategy: Today | Feed: Reservoir |
| --- | --- | --- |
| ![The Overview on a phone](../img/mobile-overview.png) | ![Today's targets on a phone](../img/mobile-plan.png) | ![The reservoir on a phone](../img/mobile-reservoir.png) |

## Taking them again

```sh
npm run build --prefix frontend
node frontend/scripts/screenshots.mjs            # all of them
node frontend/scripts/screenshots.mjs reservoir  # some of them, by name
```

The script runs the built dashboard on its demo at one moment of one day, so the pictures come out the same whenever it is run. The README links these images at their address on `Chill-Division/PHASE-Control`, so the Marketplace, which shows the README, shows them too.
