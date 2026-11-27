// What scoring a household's meals needs beside the plan itself: its people and their food, its kitchen (cooks, weekday
// patterns, meals) and its score profile. Read once per run.
import { asc } from "drizzle-orm";
import { people } from "../db/schema";
import type { Db } from "../family";
import type { Weekly } from "../planDays";
import { listProfiles, type DietProfile } from "../profiles";
import type { Slot } from "../slotStore";
import type { ScoreProfile } from "./profile";
import { getScoreProfile } from "./profileStore";
import type { Kitchen, KitchenCook } from "./window";

export type ScoreContext = { people: { name: string; age: number | null }[]; profiles: DietProfile[]; kitchen: Kitchen; profile: ScoreProfile; cuisines: string[] };

export function scoreContext(db: Db, o: { slots: Slot[]; cooks: KitchenCook[]; weekly: Weekly[] | null; cuisines: string[] }): ScoreContext {
  const ps = db.select({ name: people.name, age: people.age }).from(people).orderBy(asc(people.created_at)).all();
  return { people: ps.map((p) => ({ name: p.name, age: p.age ?? null })), profiles: listProfiles(db), profile: getScoreProfile(db), cuisines: o.cuisines,
    kitchen: { cooks: o.cooks, weekly: o.weekly, slots: o.slots } };
}
