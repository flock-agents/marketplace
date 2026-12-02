// How a change of how the plan should feel (design 07) is said back to the family: "Noted: more variety at lunch". Pure.
import { dayName } from "../dates";
import type { PlateShape, ProfileChange } from "./profile";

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
