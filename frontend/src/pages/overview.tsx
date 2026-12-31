import { useState } from "react";
import { Button } from "@/components/ui/button";
import { useDayData, WithLanes, type Lanes } from "@/components/day-timeline";
import { AllZonesSwitch } from "@/components/room-controls";
import { Empty, number, time as clock, type Page } from "@/components/dashboard";
import { ComingUp, EarlierToday } from "@/components/day-lists";
import { codeOf, NeedsYou, RoomBand, RoomStats } from "@/components/room-band";
import { PHONE, useMedia } from "@/components/use-layout";
import { ZoneRows, type ZoneRowData } from "@/components/zone-rows";
import type { Controller, Notice } from "@/lib/types";
import { comingUp } from "@/lib/coming-up";
import { leadingNotices, oneValveRoom, roomStatus, roomStopped } from "@/lib/model";
import { openToZones } from "@/lib/open-to-zones";
import { zonesHeading } from "@/lib/overview-words";
import { roomMode } from "@/lib/room-mode";
import { useDrybackTrends } from "@/lib/use-recent-moisture";
import { coreWaterValue, waterParameters } from "@/lib/water-delivery";
import { roomPlants } from "@/lib/water-view";
import "./overview.css";

const RANK = { critical: 0, warning: 1, info: 2 } as const;
/** How many rows Coming up and Earlier today start with. */
const ROWS = 4;

/** The room now: what it is doing, what needs a person, four numbers, every zone's day, then what
 * comes and what has happened. Opened to the zones (Settings → General, on this device), the band is
 * one line and the zones come right under it, unless something needs a person: that comes first. */
export function Overview({
  controller,
  navigate,
}: {
  controller: Controller;
  navigate: (page: Page, zoneId?: number) => void;
}) {
  const [allNotices, setAllNotices] = useState(false);
  const phone = useMedia(PHONE);
  const room = controller.room;
  const { states } = controller;
  const notices = allNotices ? room.alerts : leadingNotices(room.alerts);
  const trends = useDrybackTrends(controller);
  const data = useDayData(controller);
  const plants = roomPlants(controller);
  const { day, now } = data;
  const status = roomStatus(states, room.room);
  const { mode } = roomMode(states, room.room);
  const shared = oneValveRoom(states, room.room);
  const steering = !roomStopped(status);
  const needed = room.alerts.some((notice) => notice.severity !== "info");
  const zonesFirst = openToZones() && !needed;
  // Each zone's most urgent notice, for its row.
  const noticeOf = (id: number): Notice | undefined =>
    room.alerts
      .filter((notice) => notice.zoneId === id)
      .sort((a, b) => RANK[a.severity] - RANK[b.severity])[0];
  const code = codeOf(
    [
      status.detail,
      ...room.alerts.filter((a) => a.severity === "critical").map((a) => a.title),
    ].join(" "),
  );
  const openZone = (id: number) => navigate("zone", id);

  const page = (lanes: Lanes | null) => {
    const loading = !!day && !lanes && !data.error;
    const items = lanes && day ? comingUp(lanes.lanes, day, now, shared) : [];
    const rows = room.zones.map((zone): ZoneRowData => {
      const lane = lanes?.lanes.find((item) => item.zone.id === zone.id);
      return {
        zone,
        lane,
        // The limit the controller enforces: the configured value inside its safety bounds.
        limit: coreWaterValue(
          "max_daily_volume",
          waterParameters(controller, zone.id).max_daily_volume,
        ).value,
        plants: plants[zone.id] ?? null,
        trend: trends?.[zone.id],
        notice: noticeOf(zone.id),
        next: items.find((item) => item.shot && (shared || item.zones.includes(zone.name))),
      };
    });
    const band = (
      <RoomBand
        {...{ controller, status, day, now, items, code, navigate }}
        lanes={lanes?.lanes ?? null}
        slim={zonesFirst}
      />
    );
    const stats = (
      <RoomStats
        {...{ controller, status, day, loading, now, items, plants, navigate }}
        waiting={
          !!lanes?.lanes.length &&
          lanes.lanes.every((lane) => lane.stopped || lane.next.basis === "held")
        }
      />
    );
    const zones = room.zones.length ? (
      <section className="sec" aria-labelledby="zones-title">
        <div className="sec-head">
          <h2 id="zones-title">
            {zonesHeading(
              rows.map(({ zone, lane }) => ({
                name: zone.name,
                phase: lane ? lane.phase : /^P[0-3]$/.test(zone.phase) ? zone.phase : null,
                vwc: zone.vwc.value,
                peak: lane?.peakTarget ?? null,
                trigger: lane?.triggerTarget ?? null,
              })),
              !steering,
              (value) => number(value),
            )}
          </h2>
          <AllZonesSwitch controller={controller} />
        </div>
        <ZoneRows
          {...{ rows, controller, day, now, shared, phone, steering, navigate }}
          open={openZone}
          source={`Source: ${room.room.name}’s probes and controller, ${new Date(now).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" })}, ${clock(now)}.${controller.demo ? " Demo data." : ""}`}
        />
        {!day && (
          <p className="muted">
            Set the room’s lights-on and lights-off hours in Strategy → Today to draw its grow-day.
          </p>
        )}
        {data.error && (
          <p className="muted">
            Today’s history could not be loaded. {data.error}{" "}
            <button type="button" className="link-button" onClick={data.retry}>
              Try again
            </button>
          </p>
        )}
      </section>
    ) : (
      <Empty
        title="No zones discovered"
        detail="Connect Home Assistant in Settings. Zones are discovered from the controller entities available to your account."
        action={<Button onClick={() => navigate("settings")}>Open connection settings</Button>}
      />
    );
    const lists = (
      <div className="cols">
        <ComingUp
          {...{ items, day, now, loading }}
          lanes={lanes?.lanes ?? []}
          limit={phone ? 3 : ROWS}
          quiet={
            steering
              ? null
              : mode === "steering"
                ? "No routine shots until the hold ends."
                : `No shots. ${room.room.name} waters again when it’s set to Steering.`
          }
        />
        <EarlierToday
          {...{ controller, data, loading }}
          events={lanes?.events ?? []}
          limit={phone ? 3 : ROWS}
        />
      </div>
    );
    return zonesFirst ? (
      <>
        {band}
        {zones}
        <section className="sec" aria-labelledby="so-far-title">
          <div className="sec-head">
            <h2 id="so-far-title">The room so far today</h2>
          </div>
          {stats}
        </section>
        {/* Nothing here needs anyone, or it would have come first. */}
        <NeedsYou
          alerts={room.alerts}
          shown={notices}
          more={() => setAllNotices(true)}
          openZone={openZone}
        />
        {lists}
      </>
    ) : (
      <>
        <div className="overview-top">
          {band}
          {!needed && stats}
        </div>
        <NeedsYou
          alerts={room.alerts}
          shown={notices}
          more={() => setAllNotices(true)}
          openZone={openZone}
        />
        {needed && stats}
        {zones}
        {lists}
      </>
    );
  };
  return (
    <div className="overview page" data-overview data-zones-first={zonesFirst || undefined}>
      <WithLanes controller={controller} data={data}>
        {page}
      </WithLanes>
    </div>
  );
}
