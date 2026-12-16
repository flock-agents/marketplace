// The four nutrition households (owner scope 16 Dec: families with kids; vegetarian × non-vegetarian, × one kid / two kids).
import type { NutritionHousehold } from "../types";
import { vegOneKid } from "./veg-one-kid";
import { vegTwoKids } from "./veg-two-kids";
import { nonvegOneKid } from "./nonveg-one-kid";
import { nonvegTwoKids } from "./nonveg-two-kids";
import { lightDinnerProtein } from "./light-dinner-protein";

export const HOUSEHOLDS: NutritionHousehold[] = [vegOneKid, vegTwoKids, nonvegOneKid, nonvegTwoKids];
/** The plan eval's households: the four, and the live run 6 case (a firm target against a meal kept light), plan only. */
export const PLAN_HOUSEHOLDS: NutritionHousehold[] = [...HOUSEHOLDS, lightDinnerProtein];
export const household = (id: string): NutritionHousehold | undefined => PLAN_HOUSEHOLDS.find((h) => h.id === id);
