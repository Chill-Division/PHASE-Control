import type { WeekTotal } from "./water-use";

/** What the room's weeks of water say, over their charts: how the last full grow week compares with
 * the one before it, across the zones that have both. */
export function waterTitle(zones: readonly (readonly WeekTotal[])[], today: string): string {
  const whole = zones.map((weeks) =>
    weeks.filter((week) => week.last !== today && week.missing < week.days),
  );
  const week = Math.max(0, ...whole.map((weeks) => weeks.at(-1)?.week ?? 0));
  if (!week) return "The first grow week so far";
  const total = (number: number) =>
    whole
      .filter((weeks) => weeks.some((item) => item.week === number))
      .flatMap((weeks) => weeks.find((item) => item.week === number)!.litres)
      .reduce((sum, litres) => sum + litres, 0);
  const both = whole.filter(
    (weeks) =>
      weeks.some((item) => item.week === week) && weeks.some((item) => item.week === week - 1),
  );
  if (!both.length) return `Week ${week} took ${Math.round(total(week)).toLocaleString()} L`;
  const sum = (number: number) =>
    both.reduce((litres, weeks) => litres + weeks.find((item) => item.week === number)!.litres, 0);
  const change = sum(week - 1) > 0 ? sum(week) / sum(week - 1) - 1 : 0;
  const share = Math.round(Math.abs(change) * 100);
  return share < 5
    ? `Week ${week} took about the same water as week ${week - 1}`
    : `The room drank ${share}% ${change > 0 ? "more" : "less"} in week ${week}`;
}
