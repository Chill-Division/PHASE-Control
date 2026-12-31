/** Dates as people read them. A plan's dates are plain days (2026-12-17), so each is read at midday,
 * which no time zone or daylight saving moves to another day. */
const day = (iso: string) => new Date(`${iso}T12:00:00`);
/** "17 Dec" */
export const shortDate = (iso: string) =>
  day(iso).toLocaleDateString([], { day: "numeric", month: "short" });
/** "17 December" */
export const longDate = (iso: string) =>
  day(iso).toLocaleDateString([], { day: "numeric", month: "long" });
/** "17 December 2026", of a moment. */
export const fullDate = (at: string | number | Date) =>
  new Date(at).toLocaleDateString([], { day: "numeric", month: "long", year: "numeric" });
