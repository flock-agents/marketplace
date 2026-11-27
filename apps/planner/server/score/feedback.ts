// What the family's feedback says about how the plan should feel (design 07), as the feedback read gives it: "too much work",
// "the same again", "make extra for tomorrow", "Friday is special". Each becomes one checked profile change. Pure.
import { WEEKDAYS, type Weekday } from "../dates";
import type { Slot } from "../slotStore";
import { PROFILE_CHANGES, type ProfileChange, type ProfileChangeKind } from "./profile";
import { mealCategory } from "./window";

/** The changes the feedback read may name (a reset is the owner's, never read from a chat). */
export const STYLES = PROFILE_CHANGES.filter((c) => c !== "reset");
/** The feedback item's own fields for a style. */
export const STYLE_PROPS = { style: { type: "string", enum: STYLES }, day: { type: "string", enum: [...WEEKDAYS] } } as const;
export const STYLE_READ = "style (how the plan should feel, not one dish: too_much_work, happy_to_cook_more (they like cooking more elaborate food), too_repetitive (the same food again and again), person_unhappy (someone keeps getting food they do not enjoy), make_extra (make more of a planned dish for the next meal: its dish and slot as planned), special_day or not_special (a day that should have special food, or no longer: day as Mon to Sun); its slot when it is about one meal)";

/** What the Butler hears back for each change kept. */
export const STYLE_SAID: Record<ProfileChangeKind, string> = {
  too_much_work: "Noted: simpler meals when time is short",
  happy_to_cook_more: "Noted: more elaborate meals are fine",
  too_repetitive: "Noted: more variety",
  person_unhappy: "Noted: more of what each person enjoys",
  make_extra: "Noted: made extra, counted for the next meal",
  special_day: "Noted: something special on that day",
  not_special: "Noted: that day is a usual day again",
  reset: "Back to the usual way of planning",
};

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A feedback item of kind style as a profile change; anything not in shape: null. */
export function styleChange(x: Record<string, unknown>, slots: Slot[]): ProfileChange | null {
  const change = STYLES.find((c) => c === x.style);
  if (!change) return null;
  const slot = slots.find((s) => same(s.name, str(x.slot))) ?? null;
  const day = WEEKDAYS.find((d) => d === x.day) ?? null;
  return { change, slot: slot?.name ?? null, meal: slot ? mealCategory(slot, slots) : null, dish: str(x.dish) || null, day: day as Weekday | null, quote: str(x.words) || null };
}
