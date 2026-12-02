// The setup contract with Flock (design 05 "Core and app boundary"): status answers { done, focus, act_now? } only; update takes
// Flock's body, { chat: [{ id, who, text }] } and nothing else; a read that could not run says itself what the Butler does.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { addDays } from "./dates";
import { FEEDBACK_NOT_READ_SAY, NOT_READ_SAY } from "./update";
import type { ModelRequest, ModelResult } from "./model";

const TODAY = "2026-11-27";
const at = () => new Date(`${TODAY}T10:00:00`);
const FACTS = { "household.people": [{ name: "Meera", relation: "self", group: "adult" }, { name: "Arjun", group: "adult" }] };
const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NONE = {};
const down: ModelResult = { ok: false, code: "timeout", message: "slow" };
/** A fake model: the one read answers `read`; anything else is unavailable. */
const fake = (read: () => ModelResult) => async (req: ModelRequest): Promise<ModelResult> => {
  const purpose = req.purpose ?? "";
  if (purpose === "update: read the new lines") return read();
  return { ok: false, code: "unavailable", message: `no fake for ${purpose}` };
};

describe("status as Flock reads it", () => {
  it("answers done and focus only, nothing of the checklist", async () => {
    const k = await boot({ household: async () => FACTS, now: at });
    const s = await k.op("status", { person: "Meera" });
    expect(Object.keys(s).sort()).toEqual(["done", "focus"]);
    expect(s.done).toBe(false);
    expect(s.focus).toContain("Ask next");
  });

  it("act_now once the first plan is ready and not made; done once setup is finished", async () => {
    const k = await boot({ household: async () => FACTS, now: at });
    const house = (await k.owner("GET", "/api/setup/checklist")).body && k.rows("house")[0];
    // Spec 2026-11-29 (owner): "anything special?" is answered before the first plan; nothing is read back.
    const all = ["whoCooks", "lunchWhere", "otherDays", "roles", "familyBreakfast", "familyLunch", "familyDinner", "differently", "special", "apps"];
    k.kit.sqlite.query("UPDATE house SET setup_answered = ? WHERE id = ?").run(JSON.stringify(all), house.id);
    const ready = await k.op("status", {});
    expect(ready).toMatchObject({ done: false, act_now: true });
    expect(ready.focus).toContain("planner_plan {}");
    k.plan(Array.from({ length: 7 }, (_, i) => ({ date: addDays(TODAY, i + 1), slot: "Lunch", dishes: [{ name: "Dal" }] })));
    await k.op("rate_dishes", { ratings: [{ dish: "Dal", rating: "good" }] });
    const done = await k.op("status", {});
    expect(done.done).toBe(true);
    expect(done.act_now).toBeUndefined();
  });

  it("set_answered gives the same shape back", async () => {
    const k = await boot({ household: async () => FACTS, now: at });
    const r = await k.op("set_answered", { ids: ["roles"] });
    expect(Object.keys(r.status).sort()).toEqual(["done", "focus"]);
    expect(r.status.focus).not.toContain("(id roles)");
  });
});

describe("update takes Flock's body", () => {
  it("chat only, no updates: read and saved", async () => {
    const k = await boot({ household: async () => FACTS, now: at,
      model: fake(() => ok({ ...NONE, people: [{ name: "Appa", group: "elder", relationship: "dad", home: "usually", quote: "Appa lives with us" }] })) });
    const r = await k.op("update", { chat: [{ id: "m1", who: "Butler", text: "Who eats at home?" }, { id: "m2", who: "Meera", text: "Appa lives with us" }] });
    expect(r.ok).toBe(true);
    expect(r.not_read_yet).toBeUndefined();
    expect(k.rows("people").map((p) => p.name)).toContain("Appa");
  });
});

describe("who decides and who shops are the planner's own data", () => {
  it("the update read saves them, matched to the planner's people; the roles question is done, and the plan goes to them", async () => {
    const k = await boot({ household: async () => FACTS, now: at,
      model: fake(() => ok({ ...NONE, roles: { decides: ["meera"], shops: ["Ravi"], quote: "I decide, Ravi our neighbour's son orders" } })) });
    await k.op("set_person", { name: "Meera", group: "adult" });
    const r = await k.op("update", { chat: [{ id: "m1", who: "Butler", text: "Who decides what's cooked each day, and who orders the groceries?" },
      { id: "m2", who: "Meera", text: "I decide, Ravi our neighbour's son orders" }] });
    expect(r.saved).toContain("Meera decides the meals; Ravi buys the groceries");
    expect(JSON.parse(k.rows("house")[0].roles)).toEqual({ decides: ["Meera"], shops: ["Ravi"] });
    const c = (await k.owner("GET", "/api/setup/checklist")).body;
    expect(c.coverage.find((x: any) => x.id === "roles").covered).toBe("structured");
    expect(c.missing.map((m: any) => m.id)).not.toContain("roles");
  });
});

describe("a read that could not run says what to do", () => {
  it("update: not read yet, with the planner's own words for the Butler", async () => {
    const k = await boot({ household: async () => FACTS, now: at, model: fake(() => down) });
    const r = await k.op("update", { chat: [{ id: "m1", who: "Meera", text: "Arjun can't have peanuts" }] });
    expect(r.not_read_yet).toBe(true);
    expect(r.say).toBe(NOT_READ_SAY);
    expect(r.say).toContain("you'll come back to it");
    expect(r.say).toContain("don't retry or wait this turn");
    expect(r.gaps.length).toBeGreaterThan(0);
  });

  it("feedback: not read yet, with its own words", async () => {
    const k = await boot({ household: async () => FACTS, now: at, model: fake(() => down) });
    const r = await k.op("feedback", { words: "swap the dal on Monday", who: "Meera" });
    expect(r.not_read_yet).toBe(true);
    expect(r.say).toBe(FEEDBACK_NOT_READ_SAY);
  });
});

// Live 2026-12-01: "i dont know this. ignore for now" to the dishes question looped ~20 calls; plan's no_dishes now says the one way on.
describe("the setup's plan with none of their dishes known", () => {
  it("no_dishes says: ask word for word; suggest some / don't know / leave it is plan { suggest_new: true }, once", async () => {
    const { noDishesSetupSay } = await import("./update");
    const say = noDishesSetupSay("I don't know your dishes for lunch yet. Or say \"suggest some\".");
    expect(say).toContain("I don't know your dishes for lunch yet.");
    expect(say).toContain("leave it for now: plan { suggest_new: true }, once");
  });
  it("plan takes suggest_new during setup, as true or false only", async () => {
    const k = await boot({ household: async () => FACTS, now: at });
    expect(JSON.stringify(await k.op("plan", { suggest_new: "yes" }))).toContain("suggest_new must be true or false");
    expect(JSON.stringify(await k.op("plan", { suggest_new: true }))).not.toContain("not a field");
  });
});
