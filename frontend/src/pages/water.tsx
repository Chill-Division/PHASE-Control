import { ShotCalculator } from "@/components/water-delivery";
import { WaterUse } from "@/components/water-use";
import type { Controller } from "@/lib/types";

/** Insights › Water: what the room's zones have been given, and what a shot of a given length gives. */
export function Water({ controller }: { controller: Controller }) {
  return (
    <div className="page">
      <WaterUse controller={controller} />
      {controller.room.zones.length > 0 && <ShotCalculator controller={controller} />}
    </div>
  );
}
