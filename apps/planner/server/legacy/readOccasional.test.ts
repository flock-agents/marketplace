// The read's occasional exceptions, plates "usually A, sometimes with B", groups kept as groups, and rule `who` (exp.8): a fake
// model answers as a real read did on two homes' words (neutral names); what code does with each answer is checked, and the
// prompt is checked to say the right thing.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { listLibrary, listRules, listSlots } from "./slotStore";
import { listProfiles, listStays } from "./profiles";
import { openAsks } from "./updateState";
import { datesOf, exceptionIn, exceptionLine, holdsOn, howOftenOf, listExceptions, skipOf, type Exception } from "./exceptions";
import { SETUP_ASK_KINDS } from "./read";
import { readSystem, READ_SCHEMA } from "./readPrompt";
import { HABITS_SYSTEM } from "./habits";
import { PLAN_STYLE_READ } from "./score/setupStyle";
import type { ModelRequest, ModelResult } from "./model";

const NOW = () => new Date(2026, 10, 27, 10, 0);
const HOUSEHOLD = { "household.people": [{ name: "Asha", relation: "self", group: "adult" }, { name: "Ravi", group: "adult" }] };
const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });

/** A home whose read answers each message from `read` (given what the read is given and the message's number). */
async function home(read: (user: any, n: number) => unknown) {
  const inputs: any[] = [];
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const user = (() => { try { return JSON.parse(req.user); } catch { return req.user; } })();
    if (req.purpose === "update: read the new lines") { inputs.push(user); return ok(read(user, inputs.length) ?? {}); }
    if ((req.purpose ?? "").includes("contains")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    return { ok: false, code: "unavailable", message: `no fake for ${req.purpose}` };
  };
  const k = await boot({ model, now: NOW, household: async () => HOUSEHOLD });
  let n = 0;
  const say = (text: string) => { n++; return k.op("update", { chat: [{ id: `m${n}`, who: "Asha", text }] }); };
  return { k, say, inputs };
}
const people = (k: Awaited<ReturnType<typeof home>>["k"]) => k.rows("people").filter((p) => p.active !== 0);

describe("an occasional exception: how often, no days, context for the plan", () => {
  const occasional: Exception = { id: "x1", kind: "order_in", how_often: "unplanned", quote: "sometimes we order in, it's random" };
  it("is in shape with how_often and no days or dates; with none of them it is none", () => {
    expect(exceptionIn({ kind: "order_in", how_often: "unplanned", quote: "q" }, { from: "", to: "" }, "a")).toMatchObject({ kind: "order_in", how_often: "unplanned", days: null, from: null });
    expect(exceptionIn({ kind: "order_in", quote: "q" }, { from: "", to: "" }, "a")).toBeNull();
    expect(exceptionIn({ kind: "order_in", days: ["Fri"], quote: "q" }, { from: "", to: "" }, "a")).not.toHaveProperty("how_often");
  });
  it("how_often is one of its forms; other words are sometimes", () => {
    expect([howOftenOf("unplanned"), howOftenOf("2/week"), howOftenOf("Sometimes"), howOftenOf("when we're late"), howOftenOf(""), howOftenOf(undefined)])
      .toEqual(["unplanned", "2/week", "sometimes", "sometimes", null, null]);
  });
  it("holds on no date and skips no meal", () => {
    expect(holdsOn(occasional, "2026-12-04", "Dinner")).toBe(false);
    expect(datesOf(occasional, "2026-11-30", "2026-12-06")).toEqual([]);
    expect(skipOf([occasional], "2026-12-04", "Dinner")).toBeNull();
    expect(holdsOn({ ...occasional, days: ["Fri"] }, "2026-12-04", "Dinner")).toBe(false);
    // A set day still holds as before.
    expect(holdsOn({ id: "x2", kind: "order_in", days: ["Fri"], quote: "q" }, "2026-12-04", "Dinner")).toBe(true);
  });
  it("reads in plain words", () => {
    expect(exceptionLine(occasional)).toBe("order in, now and then, no set day");
    expect(exceptionLine({ ...occasional, how_often: "1/week", meals: ["Dinner"] })).toBe("order in at dinner, once a week");
    expect(exceptionLine({ id: "x", kind: "away", who: ["Ravi"], days: ["Mon"], quote: "q" })).toBe("Ravi: away, on Mon");
    for (const e of [occasional, { ...occasional, how_often: "3/week" }]) expect(exceptionLine(e)).not.toMatch(/[—–]/);
  });

  it("replay (a): \"sometimes we order in, it's random\": no skip_days, one occasional exception, reported as saved", async () => {
    const { k, say } = await home(() => ({ exceptions: [{ op: "add", kind: "order_in", how_often: "unplanned", quote: "sometimes we order in, it's random" }] }));
    const r = await say("Asha cooks. Sometimes we order in, it's random");
    expect(r.ok).toBe(true);
    expect(listSlots(k.kit.db).every((s) => !s.skip_days.length)).toBe(true);
    const xs = listExceptions(k.kit.db);
    expect(xs.length).toBe(1);
    expect(xs[0]).toMatchObject({ kind: "order_in", how_often: "unplanned", days: null, from: null, to: null });
    expect(r.saved).toContain("order in, now and then, no set day.");
  });
});

describe("exceptions have ids and are added, changed and removed like rules", () => {
  it("listed in saved with their ids; a change by id replaces it, a remove by id drops it", async () => {
    const { k, say, inputs } = await home((user, n) => {
      const id = user.saved?.exceptions?.[0]?.id;
      if (n === 1) return { exceptions: [{ op: "add", kind: "eat_out", how_often: "sometimes", meals: ["Dinner"], quote: "we eat out sometimes" }] };
      if (n === 2) return { exceptions: [{ op: "change", id, kind: "eat_out", days: ["Sat"], meals: ["Dinner"], quote: "actually every Saturday dinner" }] };
      return { exceptions: [{ op: "remove", id, kind: "eat_out", quote: "we stopped eating out" }] };
    });
    await say("we eat out sometimes");
    const id = listExceptions(k.kit.db)[0].id;
    const changed = await say("actually every Saturday dinner");
    expect(inputs[1].saved.exceptions).toEqual([expect.objectContaining({ id, kind: "eat_out", how_often: "sometimes", meals: ["Dinner"], quote: "we eat out sometimes" })]);
    expect(listExceptions(k.kit.db)).toEqual([expect.objectContaining({ id, kind: "eat_out", days: ["Sat"], meals: ["Dinner"] })]);
    expect(listExceptions(k.kit.db)[0].how_often).toBeUndefined();
    expect([...changed.saved, ...(changed.changed ?? [])].join(" ")).toContain("eat out at dinner, on Sat");
    await say("we stopped eating out");
    expect(listExceptions(k.kit.db)).toEqual([]);
  });
  it("a change or remove of an id not saved: a change is added, a remove does nothing", async () => {
    const { k, say } = await home((_u, n) => n === 1
      ? { exceptions: [{ op: "remove", id: "nope", kind: "eat_out", quote: "no more eating out" }] }
      : { exceptions: [{ op: "change", id: "nope", kind: "rushed", days: ["Mon"], meals: ["Breakfast"], quote: "Monday mornings are a rush" }] });
    await say("no more eating out");
    expect(listExceptions(k.kit.db)).toEqual([]);
    await say("Monday mornings are a rush");
    expect(listExceptions(k.kit.db)).toEqual([expect.objectContaining({ kind: "rushed", days: ["Mon"] })]);
  });
});

describe("replay (b): \"breakfast is usually eggs, sometimes with roti\"", () => {
  it("two plates: the egg part usually, egg with roti sometimes; \"eggs\" is the part's words, no dish", async () => {
    const { k, say } = await home(() => ({ plates: [
      { op: "add", meal: "Breakfast", parts: [{ kind: "Egg", words: "eggs" }], frequency: "usually", quote: "breakfast is usually eggs" },
      { op: "add", meal: "Breakfast", parts: [{ kind: "Egg", words: "eggs" }, { kind: "Roti", words: "roti" }], frequency: "sometimes", quote: "sometimes with roti" },
    ] }));
    await say("breakfast is usually eggs, sometimes with roti");
    const ts = listSlots(k.kit.db).find((s) => s.name === "Breakfast")!.templates!;
    expect(ts.map((t) => [t.parts.map((p: any) => p.kind), t.share])).toEqual([[["Egg"], "usually"], [["Egg", "Roti"], "sometimes"]]);
    expect(ts.flatMap((t) => t.parts).some((p: any) => !!p.dish)).toBe(false);
    expect(listLibrary(k.kit.db).some((d) => /^eggs?$/i.test(d.name))).toBe(false);
  });
  it("even when a read names \"Eggs\" as a dish, no library dish is made of the category word", async () => {
    const { k, say } = await home(() => ({ plates: [
      { op: "add", meal: "Breakfast", parts: [{ kind: "Egg", dishes: ["Eggs"] }], frequency: "usually", quote: "breakfast is usually eggs" }] }));
    await say("breakfast is usually eggs");
    expect(listLibrary(k.kit.db).some((d) => /^eggs?$/i.test(d.name))).toBe(false);
  });
  it("the prompt says it: two plates, no days needed; food words are a part's words, dishes are named preparations", () => {
    const p = readSystem();
    expect(p).toContain("\"Usually A, sometimes with B\" is two plates: A usually, and A with B sometimes.");
    expect(p).toContain("with no days unless they name them");
    expect(p).not.toContain("A part had only on some days is a plate of its own with those days.");
    expect(p).toContain("A food word (\"eggs\", \"sabzi\", \"dal\", \"rice\") is a part's words, never a dish: a dish is a named preparation");
  });
});

describe("replay (c): \"my parents visit but not regularly\"", () => {
  it("one guest group with its needs, home visits, no invented person, no stay; the visits are an occasional exception", async () => {
    const line = "My parents visit but not regularly. They are vegetarian, no onion or garlic.";
    const { k, say } = await home(() => ({
      people: [{ op: "add", name: "Parents", label: "Parents", relationship: "parents", group: "elder", home: "visits", quote: "My parents visit" }],
      profiles: [{ who: "Parents", diet: "veg", never: ["onion", "garlic"], quote: "They are vegetarian, no onion or garlic" }],
      exceptions: [{ op: "add", kind: "guest", who: ["Parents"], how_often: "unplanned", quote: "My parents visit but not regularly" }],
    }));
    await say(line);
    const ps = people(k);
    expect(ps.map((p) => p.name).sort()).toEqual(["Asha", "Parents", "Ravi"]);
    expect(ps.find((p) => p.name === "Parents")).toMatchObject({ label: "Parents", usually_home: 0 });
    expect(listProfiles(k.kit.db).find((p) => p.who === "Parents")).toMatchObject({ diet: "veg" });
    expect(listStays(k.kit.db)).toEqual([]);
    expect(listExceptions(k.kit.db)).toEqual([expect.objectContaining({ kind: "guest", who: ["Parents"], how_often: "unplanned", days: null, from: null })]);
  });
  it("the prompt keeps a group as a group, a member split out only when needed, and asks no name only to have one", () => {
    const p = readSystem();
    expect(p).not.toContain("is one person with that label as name and label");
    expect(p).toContain("is one entry, the group");
    expect(p).toContain("only when something is said of that one member alone");
    expect(p).toContain("never ask a name only to have one");
  });
});

describe("replay (d): a rule for someone no one saved", () => {
  it("makes no person: the rule is the house's with their word in it; a hard one asks who they are once", async () => {
    const { k, say } = await home((_u, n) => n === 1
      ? { people: [{ op: "add", name: "Parents", label: "Parents", relationship: "parents", group: "elder", home: "visits", quote: "my parents visit" }] }
      : { rules: [
        { op: "add", what: "avoid", hard: true, who: "Papa", items: ["sugar"], quote: "papa never has sugar" },
        { op: "add", what: "note", hard: false, who: "Mummy", words: "less oil", quote: "mummy likes less oil" }] });
    await say("my parents visit");
    await say("papa never has sugar, mummy likes less oil");
    expect(people(k).map((p) => p.name).sort()).toEqual(["Asha", "Parents", "Ravi"]);
    const rs = listRules(k.kit.db).filter((r) => !r.source);
    expect(rs.map((r) => [r.what, r.who, r.words])).toEqual([["avoid", null, "papa never has sugar (for Papa)"], ["note", null, "less oil (for Mummy)"]]);
    const who = openAsks(k.kit.db).filter((a) => a.kind === "who");
    expect(who.map((a) => a.text)).toEqual(["Just to check: who is Papa to you, and is that the right spelling?"]);
  });
  it("a rule for a saved group by its name is the group's", async () => {
    const { k, say } = await home((_u, n) => n === 1
      ? { people: [{ op: "add", name: "Parents", label: "Parents", group: "elder", home: "visits", quote: "my parents visit" }] }
      : { rules: [{ op: "add", what: "avoid", hard: true, who: "Parents", items: ["onion"], quote: "they never have onion" }] });
    await say("my parents visit");
    await say("they never have onion");
    expect(listRules(k.kit.db).filter((r) => !r.source).map((r) => r.who)).toEqual(["Parents"]);
  });
  it("the prompt names a group member by the group, never a name no one has", () => {
    expect(readSystem()).toContain("Someone of a saved group with no entry of their own (\"my father\" with saved \"Parents\") is that group's name");
  });
});

describe("rules are soft by default; hard is always given", () => {
  it("the schema requires hard, and the prompt says when it is true", () => {
    const rule = (READ_SCHEMA.properties.rules as any).items;
    expect(rule.required).toContain("hard");
    const p = readSystem();
    expect(p).toContain("hard (every rule has it): false by default");
    expect(p).toContain("true only when their words say never or always");
    expect(p).not.toContain("hard: true for what holds every time");
  });
});

describe("setup asks and the other prompts", () => {
  it("an unsure item may be left out for the plan; a meal's missing base may be asked during setup", () => {
    const p = readSystem();
    expect(p).toContain("Leave it out when the plan can settle it");
    expect(p).toContain("ask once (asks kind plate), during setup too");
    expect(p).not.toContain("a dish, a plate or a word is never asked then");
    expect(SETUP_ASK_KINDS).toContain("plate");
  });
  it("a plate ask during setup is kept", async () => {
    const { k, say } = await home(() => ({ asks: [{ kind: "plate", about: "dinner base", text: "What do you have the dal with at dinner, roti or rice?" }] }));
    await say("dinner is mostly dal and some vegetable");
    expect(openAsks(k.kit.db).some((a) => a.kind === "plate")).toBe(true);
    // A dish question during setup is still never asked.
    const h2 = await home(() => ({ asks: [{ kind: "word", about: "x", text: "What is x?" }] }));
    await h2.say("we have x");
    expect(openAsks(h2.k.kit.db).some((a) => a.kind === "word")).toBe(false);
  });
  it("the exceptions schema has op, id and how_often; loose words are never days", () => {
    const ex = (READ_SCHEMA.properties.exceptions as any).items;
    expect(Object.keys(ex.properties)).toEqual(expect.arrayContaining(["op", "id", "how_often"]));
    const p = readSystem();
    expect(p).toContain("loose words are never days");
    expect(p).toContain("now and then, with no set day, is an exception with how_often, never skip_days");
  });
  it("effort tied to days is a rushed exception on those days", () => {
    expect(PLAN_STYLE_READ).toContain("\"simple on weekdays\", it is the exceptions' rushed on those days");
  });
  it("a habit may come at every meal when the family did not limit it", () => {
    expect(HABITS_SYSTEM).toContain("where it may come; all of them when the family did not limit it to some");
  });
});
