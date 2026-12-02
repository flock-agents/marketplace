// Live run x-owner-family (2026-11-27, e2e setup-scenarios): Yogesh, Kritika and Evani, vegetarian with eggs; his parents
// visit and eat no eggs. Their three replies and the plan feedback go through update, a fake model answering each reply's change
// set as a good read writes it (planner 4.5: the new lines only). What went wrong in the run: "uttapam or dosa every week" lost
// its weekly share and its words were joined twice, "rice maybe once a week" was lost, the chat notes were saved with no words
// and beside the profiles' own, and eggs were kept off by three rules (one with an unknown tag) where the family said one thing.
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

const part = (kind: string, more: Record<string, unknown> = {}) => ({ kind, words: kind.toLowerCase(), ...more });
const DOSA = { kind: "Dosa", dishes: ["Uttapam", "Dosa"], words: "uttapam or dosa" };
const note = (who: string | null, quote: string) => ({ op: "add", hard: false, what: "note", ...(who ? { who } : {}), quote });
/** The one read, per reply: what that reply adds to what is saved, as a good read writes it (the change set only, never the
 *  whole chat again). "rice maybe once a week" is a lunch of rice with its dal; the visit's no eggs one rule that waits for them. */
const READ: Record<number, unknown> = {
  1: { people: [{ op: "add", name: "my parents", label: "my parents", home: "visits", quote: "my parents visit sometimes" }],
    profiles: [{ who: "house", diet: "veg_egg", quote: "eggs are fine for us" }, { who: "Yogesh", health: ["low_oil"], goals: ["high_protein"], quote: "low oil stuff - high protein for me and her" },
      { who: "Kritika", health: ["low_oil"], goals: ["high_protein"], quote: "low oil stuff - high protein for me and her" }, { who: "Evani", goals: ["high_calorie"], quote: "Evani needs more calories and fat so she grows properly" }],
    cooks: [{ op: "add", visits: [{ at: "06:00", meals: ["Breakfast", "Lunch"] }, { at: "17:00", meals: ["Dinner"] }], quote: "the cook comes morning and evening" }],
    plates: [{ op: "add", meal: "Lunch", parts: [part("Roti"), part("Sabzi")], frequency: "usually", often: "a lot of", quote: "we eat a lot of roti and sabzi" },
      { op: "add", meal: "Dinner", parts: [part("Roti"), part("Sabzi")], frequency: "usually", often: "a lot of", quote: "we eat a lot of roti and sabzi" },
      { op: "add", meal: "Lunch", parts: [part("Rice"), part("Dal")], frequency: "1/week", often: "maybe once a week", quote: "maybe rice once a week" },
      { op: "add", meal: "Breakfast", parts: [DOSA], frequency: "1/week", often: "every week", quote: "we do uttapam or dosa every week" }],
    rules: [{ op: "add", hard: true, what: "avoid", items: ["egg"], when_present: ["my parents"], quote: "when they're here we can't have any egg dishes" }] },
  2: { profiles: [{ who: "my parents", never: ["eggs"], quote: "they don't eat eggs" }], roles: { decides: ["Kritika"], shops: ["Kritika"], quote: "Kritika decides what to make and does the shopping" } },
  3: { stays: [{ who: ["my parents"], from: "2026-12-04", to: "2026-12-14", quote: "my parents are coming next Friday actually" }],
    weekday_lunch: [{ person: "Yogesh", lunch: "carries", quote: "i work from office so i carry lunch" }],
    rules: [note("Yogesh", "extra protein like paneer or dal on the side"), note("Kritika", "extra protein like paneer or dal on the side"), note("Evani", "more ghee and all that")] },
  // The feedback says again what is saved (no eggs while they are here): nothing to change.
  4: {},
};

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
/** The fake model: the one read answers for the reply being read (`turn`). */
function fake(turn: () => number) {
  return async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    if (p === "update: read the new lines") return ok(READ[turn()]);
    if (p.includes("plan feedback")) return ok({ edits: [], no_change: [{ words: "looks good!", reason: "" }],
      remember: [{ words: "my parents are coming next Friday for 10 days so we'll need to drop all the eggs from that week onwards." }] });
    if (p.includes("contains")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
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
