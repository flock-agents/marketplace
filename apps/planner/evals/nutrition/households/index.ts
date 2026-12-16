// The four nutrition households (owner scope 16 Dec: families with kids; vegetarian × non-vegetarian, × one kid / two kids).
import type { NutritionHousehold } from "../types";
import { vegOneKid } from "./veg-one-kid";
import { vegTwoKids } from "./veg-two-kids";
import { nonvegOneKid } from "./nonveg-one-kid";
import { nonvegTwoKids } from "./nonveg-two-kids";

export const HOUSEHOLDS: NutritionHousehold[] = [vegOneKid, vegTwoKids, nonvegOneKid, nonvegTwoKids];
export const household = (id: string): NutritionHousehold | undefined => HOUSEHOLDS.find((h) => h.id === id);
