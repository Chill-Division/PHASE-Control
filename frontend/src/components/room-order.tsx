import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { SettingRow } from "@/components/setting-row";
import { Button } from "@/components/ui/button";
import { roomOrderOffered } from "@/lib/model";
import type { Controller } from "@/lib/types";
import { errorText } from "@/lib/utils";
import "./room-order.css";

/** Settings › Room order: the order the rooms are listed in, for everyone, one place at a time. */
export function RoomOrder({ controller }: { controller: Controller }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const offered = roomOrderOffered(controller.states);
  const able = offered && !busy && ["live", "demo"].includes(controller.connection);
  const rooms = controller.rooms;
  async function move(index: number, by: -1 | 1) {
    const ids = rooms.map((room) => room.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    setBusy(true);
    setError("");
    try {
      await controller.operator("room_order_save", { rooms: ids });
    } catch (failure) {
      setError(errorText(failure));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingRow
      id="room-order"
      name="Room order"
      error={error}
      control={
        <ol className="room-order" aria-labelledby="room-order-label">
          {rooms.map((room, index) => (
            <li key={room.id}>
              <span aria-hidden="true">{index + 1}</span>
              <strong>{room.name}</strong>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Move ${room.name} up`}
                disabled={!able || index === 0}
                onClick={() => void move(index, -1)}
              >
                <ArrowUp aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={`Move ${room.name} down`}
                disabled={!able || index === rooms.length - 1}
                onClick={() => void move(index, 1)}
              >
                <ArrowDown aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ol>
      }
    >
      {offered
        ? "The order the rooms are listed in, on every device."
        : "This needs the updated PHASE Control integration."}
    </SettingRow>
  );
}
