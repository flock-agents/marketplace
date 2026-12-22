// Today's meals that are over by the clock (owner, 22 Dec): Breakfast after 10 am, Lunch after 2 pm, Dinner after 8 pm, and the
// Snack box with Lunch. An approximate guess by the viewer's own clock, not a fact the family stated: the Week page greys these
// rows and the Plates page leaves them out. Other slots, and every other day, are never past.

/** The hour (local, 24 h) each slot is over by, keyed by its name in lower case. */
const OVER_BY: Record<string, number> = { breakfast: 10, "snack box": 14, lunch: 14, dinner: 20 };

/** Whether the meal in `slot` on `date` is over: only on `today`, once `now` (the viewer's local time) reaches its hour. */
export function mealPast(slot: string, date: string, today: string, now: Date): boolean {
  if (date !== today) return false;
  const hour = OVER_BY[slot.trim().toLowerCase()];
  return hour !== undefined && now.getHours() * 60 + now.getMinutes() >= hour * 60;
}
