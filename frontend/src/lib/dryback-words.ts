/** A zone the dryback words are about: its name, its phase and its own highest reading of the day as
 * the controller publishes it beside what the zone waits for (null before it says). */
export interface DrybackZone {
  name: string;
  phase: string;
  peak: number | null;
}

/** What a P3 dryback target works out to, beside it on Irrigation strategy. The controller holds
 * tonight's line from the day's own peak (core.py p3_hold_level), so a zone in P2 or P3, which has
 * had its peak, says the line from it. Before then, the line is worked out from the peak target, as
 * a plan, and says so. In a room whose zones share one valve, each zone dries back from its own
 * peak, and the first zone to reach its own line waters them all. On 27 Nov 2026 one zone peaked at
 * 99.4% and the other at 86.4%, and the card said 59.6% from the 85.1% peak target while the
 * controller held one 60.5% line from the room's 86.4%. `zones` is the zone shown, or every zone on
 * the one valve. */
export function drybackWords(
  value: number,
  plannedPeak: number,
  zones: readonly DrybackZone[],
  shared: boolean,
  number: (value: number) => string,
): string {
  const line = (peak: number) => number(peak * (1 - value / 100));
  const today = zones.filter(
    (zone): zone is DrybackZone & { peak: number } =>
      (zone.phase === "P2" || zone.phase === "P3") && zone.peak !== null && zone.peak > 0,
  );
  const planned = Number.isFinite(plannedPeak) && plannedPeak > 0;
  const plan = `From the ${number(plannedPeak)}% peak target, the line is ${line(plannedPeak)}%.`;
  if (shared) {
    const rule = `${number(value)}% below each zone’s own peak, and the first zone to reach its own line waters them all.`;
    if (today.length)
      return `${rule} Tonight: ${today.map((zone) => `${zone.name} ${line(zone.peak)}% (from ${number(zone.peak)}%)`).join(", ")}.`;
    return planned ? `${rule} ${plan}` : rule;
  }
  const [zone] = today;
  if (zone)
    return `${number(value)}% below the day’s peak. Today’s was ${number(zone.peak)}%, so tonight’s line is ${line(zone.peak)}%.`;
  return planned
    ? `${number(value)}% below the day’s peak. ${plan}`
    : `${number(value)}% below the day’s peak.`;
}
