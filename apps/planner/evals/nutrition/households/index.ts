// The four nutrition households (owner scope 16 Dec: families with kids; vegetarian × non-vegetarian, × one kid / two kids).
import type { NutritionHousehold } from "../types";
import { vegOneKid } from "./veg-one-kid";
import { vegTwoKids } from "./veg-two-kids";
import { nonvegOneKid } from "./nonveg-one-kid";
import { nonvegTwoKids } from "./nonveg-two-kids";
import { lightDinnerProtein } from "./light-dinner-protein";
import { cookOnce } from "./cook-once";
import { softFollowUp } from "./soft-follow-up";
import { eatLighter } from "./eat-lighter";

export const HOUSEHOLDS: NutritionHousehold[] = [vegOneKid, vegTwoKids, nonvegOneKid, nonvegTwoKids];
/** The read eval's households: the four, the soft-wish follow-up case (owner, 17 Dec) and live run 12's amount wish, read only. */
export const READ_HOUSEHOLDS: NutritionHousehold[] = [...HOUSEHOLDS, softFollowUp, eatLighter];
/** The plan eval's households: the four, the live run 6 case (a firm target against a meal kept light) and the live run 13 case
 *  (cook once: a soup dinner, a light dinner with a target, a child's fuller dinner), plan only. */
export const PLAN_HOUSEHOLDS: NutritionHousehold[] = [...HOUSEHOLDS, lightDinnerProtein, cookOnce];
export const household = (id: string): NutritionHousehold | undefined => [...PLAN_HOUSEHOLDS, softFollowUp, eatLighter].find((h) => h.id === id);
