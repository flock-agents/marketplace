// What the family says about how the plan should feel (design 07), as the feedback read gives it: "too much work",
// "the same again", "make extra for tomorrow", "Friday is special". Each becomes one checked profile change. Pure.
import { dayName, WEEKDAYS, type Weekday } from "../dates";
import type { Slot } from "../slotStore";
import { PROFILE_CHANGES, type PlateShape, type ProfileChange } from "./profile";
import { mealCategory } from "./window";

/** The changes the feedback read may name (a reset is the owner's; a meal's variety place, a dish's cooking time and a
 *  complete plate come from the profile read: setupStyle.ts). */
const PROFILE_READ_ONLY: readonly string[] = ["reset", "variety_place", "cook_time", "plate"];
export const STYLES = PROFILE_CHANGES.filter((c) => !PROFILE_READ_ONLY.includes(c));
/** The feedback item's own fields for a style. */
export const STYLE_PROPS = { style: { type: "string", enum: STYLES }, day: { type: "string", enum: [...WEEKDAYS] } } as const;
export const STYLE_READ = "style (how the plan should feel, not one dish: too_much_work, happy_to_cook_more (they like cooking more elaborate food), too_repetitive (the same food again and again), person_unhappy (someone keeps getting food they do not enjoy), make_extra (make more of a planned dish for the next meal: its dish and slot as planned), special_day or not_special (a day that should have special food, or no longer: day as Mon to Sun), person_fine (they say a meal the plan asked about is fine for someone as it is), adjusting (someone adjusts and the others come first: 'we adjust, plan for the others first'; who: each of them, an item each); its slot when it is about one meal)";

const PLACE_SAID = { low: "the usual favourites", medium: "a little variety", high: "lots of variety" } as const;
const NEED_SAID: Record<string, string> = { main: "a main dish", staple: "rice or bread", side: "something on the side" };
const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
/** A complete plate as said back: "pasta is the whole dinner", "Grandpa's dinner comes with roti". */
function plateSaid(x: PlateShape): string {
  if (x.kind && !x.needs.length) return `${x.who ? `${x.who}: ` : ""}${x.kind.toLowerCase()} is the whole ${x.meal}`;
  const what = `${x.who ? `${x.who}'s ` : ""}${x.kind ? `${x.kind.toLowerCase()} at ` : ""}${x.meal}`;
  return `${what} comes with ${andList(x.needs.map((n) => NEED_SAID[n] ?? n.toLowerCase()))}`;
}
const minutesSaid = (m: number) => (m === 60 ? "an hour" : m > 60 && m % 60 === 0 ? `${m / 60} hours` : `${m} minutes`);
/** What the Butler hears back for a change kept, with its meal, dish or day when known. */
export function styleSaid(c: ProfileChange): string {
  switch (c.change) {
    case "too_much_work": return "Noted: simpler meals when time is short";
    case "happy_to_cook_more": return "Noted: more elaborate meals are fine";
    case "too_repetitive": return c.meal ? `Noted: more variety at ${c.meal}` : "Noted: more variety";
    case "person_unhappy": return "Noted: more of what each person enjoys";
    case "make_extra": return c.dish && c.slot ? `Noted: extra ${c.dish.toLowerCase()} at ${c.slot.toLowerCase()}, counted for the next meal` : "Noted: made extra, counted for the next meal";
    case "special_day": return c.day ? `Noted: something special on ${dayName(c.day)}s` : "Noted: something special on that day";
    case "not_special": return c.day ? `Noted: ${dayName(c.day)} is a usual day again` : "Noted: that day is a usual day again";
    case "variety_place": return c.meal && c.place ? `Noted: ${PLACE_SAID[c.place]} at ${c.meal}` : "Noted: how much variety each meal has";
    case "cook_time": return c.dish && c.minutes ? `Noted: ${c.dish.toLowerCase()} takes about ${minutesSaid(c.minutes)}` : "Noted: how long that takes to cook";
    case "plate": return c.plate ? `Noted: ${plateSaid(c.plate)}` : "Noted: what makes that meal complete";
    case "person_fine": return "Noted: that meal is fine as it is";
    case "adjusting": return c.who ? `Noted: ${c.who} adjusts, the others come first` : "Noted: the others come first";
    case "reset": return "Back to the usual way of planning";
  }
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A feedback item of kind style as a profile change; anything not in shape: null. */
export function styleChange(x: Record<string, unknown>, slots: Slot[]): ProfileChange | null {
  const change = STYLES.find((c) => c === x.style);
  if (!change) return null;
  const slot = slots.find((s) => same(s.name, str(x.slot))) ?? null;
  const day = WEEKDAYS.find((d) => d === x.day) ?? null;
  return { change, who: str(x.who) || null, slot: slot?.name ?? null, meal: slot ? mealCategory(slot, slots) : null, dish: str(x.dish) || null, day: day as Weekday | null, quote: str(x.words) || null };
}
