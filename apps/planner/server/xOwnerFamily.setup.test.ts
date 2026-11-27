// Live run x-owner-family (2026-11-27, e2e setup-scenarios): Yogesh, Kritika and Evani, vegetarian with eggs; his parents
// visit and eat no eggs. Their three replies and the plan feedback go through update with the real setup reader, a fake model
// answering the way the run's saved state shows the reads did. What went wrong: "uttapam or dosa every week" lost its weekly
// share and its words were joined twice, "rice maybe once a week" was lost, the chat notes were saved with no words and beside
// the profiles' own, and eggs were kept off by three rules (one with an unknown tag) where the family said one thing.
import { beforeAll, describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { listRules, listSlots, type Rule } from "./slotStore";
import { listProfiles } from "./profiles";
import { KNOWN_TAGS } from "./profiles";
import type { ModelRequest, ModelResult } from "./model";

const NOW = () => new Date(2026, 10, 27, 18, 45);
const HOUSEHOLD = { "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }, { name: "Kritika", relation: "wife", group: "adult" },
  { name: "Evani", relation: "daughter", group: "child", age: 5 }], "household.speaker": "Yogesh" };
const M1 = "yeah hi, so the main thing is just... the meal planning and grocery shopping gets chaotic, right? Kritika's doing it but it's a lot of back and forth. like we need to make sure we're eating healthy - low oil stuff, high protein for me and her - but Evani needs more calories and fat so she grows properly. and then the cook comes morning and evening so we need to plan around that. also we eat a lot of roti and sabzi, maybe rice once a week, and we do uttapam or dosa every week. oh and eggs are fine for us but my parents visit sometimes and they don't know we eat eggs so when they're here we can't have any egg dishes. so yeah if you can just help organize all that it would be great";
const M2 = "So we are three of us, me Yogesh, my wife Kritika and our daughter Evani, she's about five. We are vegetarian but we eat eggs. My parents come and stay sometimes, they don't eat eggs and they don't know we eat eggs, so no eggs when they are here. Mostly roti sabzi, North Indian, rice maybe once a week, and uttapam or dosa every week. For me and Kritika low oil and high protein, Evani needs more fat and calories. The cook comes in the morning around six and in the evening around five to six thirty, we help sometimes. Kritika decides what to make and does the shopping, Zepto, BigBasket, Swiggy, Blinkit and the local market.";
const M3 = "ok so weekdays - i work from office so i carry lunch, Kritika's usually home with Evani so they eat at home. my parents are coming next Friday actually, they'll be here for about 10 days. and for me and Kritika we usually just eat the family food but Kritika makes it with less oil for us, or sometimes she'll add extra protein like paneer or dal on the side. Evani gets the regular version with more ghee and all that. does that help?";
const FEEDBACK = "looks good! oh and just to confirm - my parents are coming next Friday for 10 days so we'll need to drop all the eggs from that week onwards.";

const plate = (...kinds: (string | { kind: string; dishes?: string[]; words?: string })[]) => kinds.map((k) => (typeof k === "string" ? { kind: k, words: k.toLowerCase() } : k));
const DOSA = { kind: "Dosa", dishes: ["Uttapam", "Dosa"], words: "uttapam or dosa" };
/** The meals read, per reply: the run's plates, with the how-often words a read writes when it strays from "<n>/week". */
const MEALS: Record<number, unknown> = {
  1: { meals: [
    { slot: "Lunch", plate: plate("Roti", "Sabzi"), frequency: "usually", often: "a lot of", quote: "we eat a lot of roti and sabzi" },
    { slot: "Dinner", plate: plate("Roti", "Sabzi"), frequency: "usually", often: "a lot of", quote: "we eat a lot of roti and sabzi" },
    { slot: "Lunch", plate: plate("Rice"), frequency: "once a week", often: "maybe once a week", quote: "maybe rice once a week" },
    { slot: "Breakfast", plate: [DOSA], frequency: "weekly", often: "every week", quote: "we do uttapam or dosa every week" }] },
  2: { meals: [
    { slot: "Lunch", plate: plate("Roti", "Sabzi"), frequency: "usually", often: "Mostly", quote: "Mostly roti sabzi" },
    { slot: "Lunch", plate: plate("Rice"), frequency: "1/week", often: "maybe once a week", quote: "rice maybe once a week" },
    { slot: "Breakfast", plate: [DOSA], frequency: "1/week", often: "every week", quote: "uttapam or dosa every week" }] },
  3: { meals: [] }, 4: { meals: [] },
};
const note = (who: string | null, quote: string) => ({ hard: false, what: "note", ...(who ? { who } : {}), quote });
const VISIT_RULE = (items: string[], quote: string) => ({ hard: true, what: "avoid", items, when_present: ["my parents"], quote });
/** The rules read, per reply: each read again sees the whole chat and writes what it holds. */
const RULES: Record<number, unknown[]> = {
  1: [{ hard: true, what: "egg", quote: "eggs are fine for us" }, VISIT_RULE(["egg dishes"], "when they're here we can't have any egg dishes"),
    note(null, "low oil stuff"), note("Yogesh", "high protein for me and her"), note("Kritika", "high protein for me and her"), note("Evani", "Evani needs more calories and fat")],
  2: [{ hard: true, what: "veg", quote: "We are vegetarian but we eat eggs" }, VISIT_RULE(["eggs"], "so no eggs when they are here"),
    { hard: true, what: "avoid", who: "my parents", items: ["eggs"], quote: "they don't eat eggs" },
    note("Yogesh", "low oil and high protein"), note("Kritika", "low oil and high protein"), note("Evani", "Evani needs more fat and calories")],
  3: [{ hard: true, what: "veg", quote: "We are vegetarian but we eat eggs" }, VISIT_RULE(["egg"], "so no eggs when they are here"),
    note("Yogesh", "low oil and high protein"), note("Kritika", "low oil and high protein"), note("Evani", "Evani needs more fat and calories"),
    note("Yogesh", "less oil for us"), note("Kritika", "less oil for us"),
    note("Yogesh", "extra protein like paneer or dal on the side"), note("Kritika", "extra protein like paneer or dal on the side"), note("Evani", "more ghee and all that")],
};
RULES[4] = RULES[3];
const NONE = { people: [], profiles: [], stays: [], cooks: [], plates: [], dated: [] };
const STAY = { who: ["my parents"], from: "2026-12-04", to: "2026-12-14", quote: "my parents are coming next Friday" };
/** The profile read, per reply: the run's saved profiles, the stay, and the dated rows it wrote (an occasion, then dates). */
const PROFILE: Record<number, unknown> = {
  1: { ...NONE, people: [{ name: "my parents", label: "my parents", home: "visits", quote: "my parents visit sometimes" }],
    profiles: [{ who: "house", diet: "veg_egg", health: ["low_oil"], quote: "eggs are fine for us" }, { who: "Yogesh", goals: ["high_protein"], quote: "high protein for me and her" },
      { who: "Kritika", goals: ["high_protein"], quote: "high protein for me and her" }, { who: "Evani", goals: ["high_calorie"], quote: "Evani needs more calories and fat so she grows properly" }],
    dated: [{ avoid: ["egg dishes"], occasion: "when my parents visit", quote: "when they're here we can't have any egg dishes" }] },
  2: { ...NONE, profiles: [{ who: "Yogesh", health: ["low_oil"], goals: ["high_protein"], quote: "For me and Kritika low oil and high protein" },
    { who: "Kritika", health: ["low_oil"], goals: ["high_protein"], quote: "For me and Kritika low oil and high protein" },
    { who: "Evani", goals: ["high_calorie"], quote: "Evani needs more fat and calories" }, { who: "my parents", never: ["eggs"], quote: "they don't eat eggs" }] },
  3: { ...NONE, stays: [STAY] },
  4: { ...NONE, stays: [STAY], dated: [{ avoid: ["eggs"], from: "2026-12-04", to: "2026-12-14", occasion: "my parents visiting", quote: "drop all the eggs from that week onwards" }] },
};

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
/** The fake model: each read answers for the reply being read (`turn`). */
function fake(turn: () => number) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (p.includes("people, profiles")) return ok(PROFILE[turn()]);
    if (p.includes("plan feedback")) return ok({ items: [{ kind: "preference", words: FEEDBACK }] });
    if (p === "setup: the home") return ok({ slots: ["Breakfast", "Lunch", "Dinner"].map((name) => ({ name, kind: "main" })),
      cook: { visits: [{ at: "06:00", meals: ["Breakfast", "Lunch"] }, { at: "17:00", meals: ["Dinner"] }], quote: "the cook comes morning and evening" } });
    if (p === "setup: the food rules") return ok({ rules: RULES[turn()], unplaced: [] });
    if (p === "setup: the meals") return ok(MEALS[turn()]);
    if (p === "setup: the dishes") return ok({ library: [] });
    if (p.includes("often")) return ok({ often: [] });
    if (p.includes("contains")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if (p.includes("kinds")) return ok({ dishes: [] });
    return { ok: false, code: "unavailable", message: `no fake for ${p}` };
  };
}

const eggRules = (rules: Rule[]) => rules.filter((r) => r.what === "avoid" && (r.targets ?? []).some((t) => t.type === "ingredient" && t.tag === "egg"));
const notesOf = (rules: Rule[], who: string) => rules.filter((r) => r.what === "note" && r.who === who && !r.source).map((r) => r.quote);

describe("live run x-owner-family: three replies and the plan feedback, saved as the family said them", () => {
  let k: Awaited<ReturnType<typeof boot>>;
  beforeAll(async () => {
    let turn = 0;
    k = await boot({ model: fake(() => turn), now: NOW, household: async () => HOUSEHOLD });
    for (const [n, text] of [M1, M2, M3].entries()) {
      turn = n + 1;
      const r = await k.op("update", { butler: "Butler", chat: [{ id: `m${n + 1}`, who: "Yogesh", text }] });
      expect(r.not_read_yet).toBeUndefined();
    }
    turn = 4;
    await k.op("feedback", { who: "Yogesh", words: FEEDBACK });
  });

  it("uttapam or dosa every week is one breakfast at 1/week, its words said once", () => {
    const breakfast = listSlots(k.kit.db).find((s) => s.name === "Breakfast")!.templates!;
    expect(breakfast).toHaveLength(1);
    expect(breakfast[0].parts).toEqual([expect.objectContaining({ kind: "Dosa", words: "uttapam or dosa" })]);
    expect(breakfast[0].share).toBe("1/week");
  });

  it("rice maybe once a week is a lunch of its own, rice and dal at 1/week, beside the usual roti and sabzi", () => {
    const lunch = listSlots(k.kit.db).find((s) => s.name === "Lunch")!.templates!;
    const kinds = lunch.map((t) => [t.parts.map((p) => ("kind" in p ? p.kind : "")), t.share]);
    expect(kinds).toContainEqual([["Rice", "Dal"], "1/week"]);
    expect(kinds).toContainEqual([["Roti", "Sabzi"], "usually"]);
  });

  it("eggs at the table while my parents are here is one rule; their own no eggs is their profile's", () => {
    const eggs = eggRules(listRules(k.kit.db));
    const visit = eggs.filter((r) => !r.source);
    expect(visit).toHaveLength(1);
    expect(visit[0]).toMatchObject({ who: null, when_present: ["my parents"] });
    expect(visit[0].occasion ?? visit[0].from_date ?? null).toBeNull();
    expect(eggs.filter((r) => r.source).map((r) => [r.who, r.source])).toEqual([["my parents", "profile:my parents:never"]]);
    expect(k.rows("stays").map((s) => [s.from_date, s.to_date])).toEqual([["2026-12-04", "2026-12-14"]]);
  });

  it("every food a rule keeps off is a tag the catalog knows, or a dish of it", () => {
    for (const r of listRules(k.kit.db)) for (const t of r.targets ?? []) if (t.type === "ingredient") expect(KNOWN_TAGS.has(t.tag)).toBe(true);
  });

  it("every chat note carries its words and who said them; the family's own words beyond the profile stay, once each", () => {
    const rules = listRules(k.kit.db);
    for (const r of rules.filter((x) => !x.source)) expect(r.said).toMatchObject({ quote: r.quote, said_by: "Yogesh" });
    expect(rules.filter((r) => r.what === "note" && !r.quote.trim())).toEqual([]);
    for (const who of ["Yogesh", "Kritika"]) expect(notesOf(rules, who)).toEqual(["extra protein like paneer or dal on the side"]);
    expect(notesOf(rules, "Evani")).toContain("more ghee and all that");
    expect(listProfiles(k.kit.db).find((p) => p.who === "Evani")!.goals).toEqual(["high_calorie"]);
  });

  it("a note that only says a goal the profile holds is the profile's: Evani's more fat and calories is said once", () => {
    expect(notesOf(listRules(k.kit.db), "Evani")).toEqual(["more ghee and all that"]);
  });
});
