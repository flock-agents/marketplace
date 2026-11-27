// The household's score profile (score/profile.ts, profileStore.ts, feedback.ts; design 07): the checks every profile passes,
// small steps within bounds, each change logged with the family's words, and the feedback read's changes applied.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import type { ModelRequest, ModelResult } from "../model";
import { CUTOFF_MAX, DEFAULT_PROFILE, profileErrors, stepProfile, WEIGHT_MAX, WEIGHT_MIN, type ProfileChange, type ScoreProfile } from "./profile";
import { applyProfileChanges, getScoreProfile, scoreLog } from "./profileStore";

const clone = (p: ScoreProfile): ScoreProfile => JSON.parse(JSON.stringify(p));
const sum = (p: ScoreProfile) => Object.values(p.weights).reduce((a, b) => a + b, 0);
const inBounds = (p: ScoreProfile) => Object.values(p.weights).every((w) => w >= WEIGHT_MIN && w <= WEIGHT_MAX) && sum(p) === 100 && p.ease_cutoff >= 2 && p.ease_cutoff <= 7;

describe("a score profile is checked: known factors only, bounds, sums", () => {
  it("the defaults pass", () => expect(profileErrors(DEFAULT_PROFILE)).toEqual([]));
  it("refuses a factor not in the catalog, a factor in a score it does not belong to, weights off bounds or sum, a cut-off off bounds", () => {
    const p = clone(DEFAULT_PROFILE) as any;
    p.factors.ease.vibes = 2;
    p.factors.variety.likes = 1;
    p.weights = { household: 5, people: 55, variety: 15, ease: 30 };
    p.ease_cutoff = 9;
    const errs = profileErrors(p);
    expect(errs).toEqual(expect.arrayContaining(["factors.ease.vibes: no such factor", "factors.variety.likes: not a variety factor",
      "weights.household: 10 to 50", "weights.people: 10 to 50", "ease_cutoff: 2 to 7"]));
    expect(profileErrors({ ...clone(DEFAULT_PROFILE), weights: { household: 20, people: 40, variety: 15, ease: 30 } })).toEqual(["weights: must sum to 100"]);
  });
});

describe("feedback moves the profile in small steps, never past a bound", () => {
  it("'too much work' raises Ease's weight and cut-off a step at a time, and stops at the bounds", () => {
    let p = DEFAULT_PROFILE;
    const first = stepProfile(p, { change: "too_much_work" });
    expect(first.profile.weights.ease).toBe(35);
    expect(first.profile.ease_cutoff).toBe(4.5);
    for (let n = 0; n < 20; n++) { p = stepProfile(p, { change: "too_much_work" }).profile; expect(inBounds(p)).toBe(true); }
    expect(p.weights.ease).toBe(WEIGHT_MAX);
    expect(p.ease_cutoff).toBe(CUTOFF_MAX);
    expect(stepProfile(p, { change: "too_much_work" }).moved).toEqual([]);
  });
  it("'the same again' raises Variety and that meal's variety place; make extra and a special day are kept; reset restores", () => {
    const p = stepProfile(DEFAULT_PROFILE, { change: "too_repetitive", meal: "breakfast" }).profile;
    expect(p.weights.variety).toBe(20);
    expect(p.variety_place.breakfast).toBe("medium");
    const q = stepProfile(stepProfile(p, { change: "make_extra", dish: "Rajma", slot: "Dinner" }).profile, { change: "special_day", day: "Fri" }).profile;
    expect(q.leftovers).toEqual([{ dish: "Rajma", slot: "Dinner" }]);
    expect(q.special_days).toEqual(["Fri"]);
    expect(stepProfile(q, { change: "reset" }).profile).toEqual(DEFAULT_PROFILE);
  });
});

describe("the setup's words set a meal's variety place and a dish's cooking time", () => {
  it("a place is set as said (nothing moves when it is already so); a cooking time replaces the one said before for that dish", () => {
    const hi = stepProfile(DEFAULT_PROFILE, { change: "variety_place", meal: "breakfast", place: "high" });
    expect([hi.profile.variety_place.breakfast, hi.moved]).toEqual(["high", ["breakfast variety low → high"]]);
    expect(stepProfile(DEFAULT_PROFILE, { change: "variety_place", meal: "dinner", place: "high" }).moved).toEqual([]);
    const t1 = stepProfile(DEFAULT_PROFILE, { change: "cook_time", dish: "Rajma", minutes: 60 }).profile;
    const t2 = stepProfile(t1, { change: "cook_time", dish: "rajma", minutes: 45 });
    expect([t2.profile.cook_times, t2.moved]).toEqual([[{ dish: "rajma", minutes: 45 }], ["cook time: rajma 45 min"]]);
    expect(stepProfile(t1, { change: "cook_time", dish: "Rajma", minutes: 1000 }).moved).toEqual([]);
  });
  it("a stored profile's cooking times are checked", () => {
    expect(profileErrors({ ...clone(DEFAULT_PROFILE), cook_times: [{ dish: "Rajma", minutes: 1 }] })).toEqual(["cook_times: at most 30 { dish, minutes 5 to 240 }"]);
  });
});

describe("the stored profile: defaults until changed, every change logged", () => {
  it("logs each step with what moved and the family's words; a step at a bound is not logged", async () => {
    const k = await boot();
    expect(getScoreProfile(k.kit.db)).toEqual(DEFAULT_PROFILE);
    const work: ProfileChange = { change: "too_much_work", quote: "that was too much work for a Monday" };
    const applied = applyProfileChanges(k.kit.db, k.kit.emitChange, Array.from({ length: 12 }, () => work), "agent:planner");
    const p = getScoreProfile(k.kit.db);
    expect(inBounds(p)).toBe(true);
    expect(p.weights.ease).toBe(WEIGHT_MAX);
    const log = scoreLog(k.kit.db);
    expect(log).toHaveLength(applied.length);
    expect(applied.length).toBeLessThan(12);
    expect(log[0]).toMatchObject({ change: "too_much_work", moved: "ease 30% → 35% (from people); ease cut-off 4 → 4.5", quote: "that was too much work for a Monday", updated_by: "agent:planner" });
    expect(JSON.parse(log.at(-1)!.profile)).toEqual(p);
  });
  it("is private: not in the agent's tables", async () => {
    const { owner } = await boot();
    const tables = Object.keys((await owner("GET", "/api/_data/_schema")).body.tables);
    expect(tables).not.toContain("score_profile");
    expect(tables).not.toContain("score_log");
  });
});

describe("the feedback read's style items change the profile", () => {
  it("'too much work' and 'make extra for tomorrow' are applied, logged and said back", async () => {
    const said = "Monday's lunch was too much work for Lakshmi. Make extra rajma for tomorrow's lunch.";
    const model = async (req: ModelRequest): Promise<ModelResult> => {
      if (!(req.purpose ?? "").includes("plan feedback")) return { ok: true, model: "fake", json: {} };
      return { ok: true, model: "fake", json: { items: [{ kind: "style", style: "too_much_work", slot: "Lunch", words: "Monday's lunch was too much work for Lakshmi" },
        { kind: "style", style: "make_extra", slot: "Lunch", dish: "Rajma", words: "Make extra rajma for tomorrow's lunch" }, { kind: "style", style: "vibes", words: "x" }] } };
    };
    const k = await boot({ model });
    await k.owner("POST", "/api/slots", { name: "Lunch", kind: "main" });
    const r = await k.op("feedback", { words: said, who: "Ankita" });
    expect(r.ok).toBe(true);
    expect(r.changed).toEqual(expect.arrayContaining(["Noted: simpler meals when time is short", "Noted: extra rajma at lunch, counted for the next meal"]));
    const p = getScoreProfile(k.kit.db);
    expect(p.weights.ease).toBe(35);
    expect(p.leftovers).toEqual([{ dish: "Rajma", slot: "Lunch" }]);
    expect(scoreLog(k.kit.db).map((x) => [x.change, x.quote])).toEqual([["too_much_work", "Monday's lunch was too much work for Lakshmi"], ["make_extra", "Make extra rajma for tomorrow's lunch"]]);
  });
});
