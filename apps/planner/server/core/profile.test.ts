// M1, the profile: the setup chat of real eval conversations goes through update, the read step's answer (a fake model's, as a
// good read gives it) is saved exactly as given, and the read's prompt carries what the model needs (today, a calendar with
// weekday names, the household, the new lines, the open setup questions). One model call per update, nothing planned.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { conversation, fakeModel, familyLines } from "./fakeModel.fixture";
import { readPrompt } from "./read";
import { emptyHousehold } from "./householdStore";

const NOW = () => new Date("2026-12-01T10:00:00");
const said = (quote: string, by = "Shiva") => ({ quote, by });

/** Shiva's family (shiva-exp25): what a good read of the whole setup chat returns. */
const SHIVA_READ = {
  tree: { upsert: [
    { id: "household", kind: "household", name: "Household", said: [said("we're all veg, no eggs at home and nobody eats mushrooms")] },
    { id: "shiva", kind: "person", name: "Shiva", presence: { usuallyHome: true }, said: [] },
    { id: "ankita", kind: "person", name: "Ankita", presence: { usuallyHome: true }, said: [] },
    { id: "appa", kind: "person", name: "Appa", presence: { usuallyHome: true }, said: [said("appa is diabetic like i said so less rice for him, no sugar, less salt, millets are good")] },
    { id: "agastya", kind: "person", name: "Agastya", about: ["6 years old"], presence: { usuallyHome: true }, said: [said("agastya's school is nut free so nothing with nuts in his tiffin, and keep his food less spicy")] },
  ] },
  routine: {
    slots: { upsert: [{ name: "Breakfast", usual: "idli, dosa, sometimes poha or upma, sandwich some days; parathas on weekends" },
      { name: "Lunch", usual: "rice, sambar, sabzi, curd; rajma chawal about twice a week; Saturday bisi bele bath" },
      { name: "Dinner", usual: "chapati with dal or a sabzi: palak dal, bhindi, aloo gobi; chole once a week" }] },
    where: { upsert: [{ who: "shiva", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "packed" }, { who: "ankita", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "packed" },
      { who: "agastya", meal: "Lunch", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], where: "packed" }, { who: "appa", meal: "Lunch", weekdays: [], where: "home" }] },
    cooks: { upsert: [{ cook: "Lakshmi", days: "Mon to Sat", at: "07:30", meals: ["Breakfast", "Lunch"], time: "about an hour in the morning" },
      { cook: "Lakshmi", days: "Mon to Sat", at: "18:00", meals: ["Dinner"] }, { cook: "Ankita", days: "Sunday", meals: ["Breakfast", "Dinner"], time: "something quick" }] },
    words: { add: ["Sunday lunch: eat out", "Saturday dinner: order in from Swiggy"] },
  },
  needs: { upsert: [
    { node: "household", text: "vegetarian, no eggs at home", meals: [], hard: true, said: said("no eggs at home") },
    { node: "household", text: "no mushrooms", meals: [], hard: true, said: said("nobody eats mushrooms") },
    { node: "appa", text: "diabetic: less rice, no sugar, less salt, millets are good", meals: [], hard: true, said: said("appa is diabetic like i said so less rice for him, no sugar, less salt, millets are good") },
    { node: "appa", text: "two phulkas and no rice at dinner", meals: ["Dinner"], hard: true, said: said("at night just two phulkas no rice") },
    { node: "appa", text: "fasts till evening on Thursdays, then a light dinner", meals: ["Breakfast", "Lunch"], days: "Thursdays", hard: true, said: said("he fasts on thursdays till evening, then something light for dinner") },
    { node: "agastya", text: "nothing with nuts in his school tiffin", meals: ["Lunch"], days: "school days", hard: true, said: said("agastya's school is nut free so nothing with nuts in his tiffin") },
    { node: "agastya", text: "less spicy food", meals: [], hard: false, said: said("keep his food less spicy") },
    { node: "household", text: "rajma chawal about twice a week", meals: ["Lunch"], hard: false, said: said("rajma chawal maybe twice a week") },
  ] },
  touches: [], answered: ["cook", "otherDays", "lunchWhere", "familyBreakfast", "familyLunch", "familyDinner", "special"], saved: ["Vegetarian home, no eggs."],
};

/** The owner's family (owner-exp25): a read of the first feedback, with the parents' stay as the model resolved "next Friday". */
const OWNER_FEEDBACK_READ = {
  tree: { upsert: [{ id: "parents", kind: "group", name: "Parents", presence: { usuallyHome: false, stays: [{ from: "2026-12-11", to: "2026-12-20", meals: [] }] },
    said: [said("my parents are coming next friday for 10 days, they dont eat eggs", "Yogesh")] }] },
  needs: { upsert: [
    { node: "parents", text: "vegetarian, no eggs", meals: [], hard: true, said: said("they dont eat eggs", "Yogesh") },
    { node: "parents", text: "no egg dishes for anyone while they are here", everyone: true, meals: [], from: "2026-12-11", to: "2026-12-20", hard: true, said: said("no egg stuff while theyre here", "Yogesh") },
    { node: "household", text: "lunch is roti and one sabzi, no dal", meals: ["Lunch"], hard: false, said: said("just roti and one sabzi for lunch, dal at night is fine", "Yogesh") },
  ] },
  touches: [], answered: [], saved: ["Parents visit 11 to 20 Dec; no eggs then."],
};

describe("the read's prompt", () => {
  it("carries today, a 21-day calendar with weekday names, the household, the new lines and the open questions", () => {
    const p = readPrompt({ household: emptyHousehold(), today: "2026-12-01", lines: [{ who: "Yogesh", text: "parents come next friday" }],
      recent: [{ who: "Assistant", text: "Anything special?" }], planned: [], open: [{ id: "special", ask: "Anything special?" }] });
    expect(p.user).toContain("Today: 2026-12-01");
    expect(p.user).toContain("2026-12-01 Tuesday (today)");
    expect(p.user).toContain("2026-12-11 Friday");
    expect(p.user).toContain("2026-12-21 Monday");
    expect(p.user).not.toContain("2026-12-22");
    expect(p.user).toContain("Yogesh: parents come next friday");
    expect(p.user).toContain("- special: Anything special?");
    expect(p.system).toContain("work every date out yourself");
  });

  it("names a speaker's relation from Flock in the line's header, and a line without one as before", () => {
    const p = readPrompt({ household: emptyHousehold(), today: "2026-12-01", lines: [{ who: "Viru", relation: "spouse", text: "I'll have soup for dinner" }, { who: "Ekta", text: "rice for me" }],
      recent: [], planned: [], open: [] });
    expect(p.user).toContain("Viru (spouse): I'll have soup for dinner");
    expect(p.user).toContain("Ekta: rice for me");
    expect(p.system).toContain("their relation to whoever set up the planner");
  });
});

describe("M1: the profile from a real setup chat", () => {
  it("Shiva's family: one read, saved as given, nothing planned", async () => {
    const model = fakeModel({ read: [SHIVA_READ] });
    const k = await boot({ model, now: NOW });
    const chat = conversation("shiva-exp25").slice(0, 12).map((l, i) => ({ id: `m${i}`, who: l.who, text: l.text }));
    const r = await k.op("tell", { lines: chat, butler: "Butler" });
    expect(r.ok).toBe(true);
    expect(model.purposes()).toEqual(["read", "verify"]);
    // The Butler's lines are the assistant's, the family's are theirs.
    expect(model.calls[0].user).toContain("Assistant: Hi Shiva!");
    expect(model.calls[0].user).toContain("Shiva: ya so we're all veg");
    const h = k.planner.week.households.load().household;
    const appa = h.tree.find((n) => n.id === "appa")!;
    expect(appa.needs.map((x) => x.text).join(" ")).toContain("diabetic");
    const fast = appa.needs.find((x) => x.text.startsWith("fasts"))!;
    expect(fast).toMatchObject({ meals: ["Breakfast", "Lunch"], days: "Thursdays", hard: true });
    const box = h.tree.find((n) => n.id === "agastya")!.needs.find((x) => x.text.includes("nuts"))!;
    expect(box).toMatchObject({ days: "school days", hard: true });
    expect(h.tree.find((n) => n.id === "agastya")!.about).toEqual(["6 years old"]);
    expect(h.routine.where.find((w) => w.who === "agastya")).toMatchObject({ where: "packed", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"] });
    // The family's quote and who said it are kept, with the day it was said.
    expect(fast.said).toMatchObject({ quote: "he fasts on thursdays till evening, then something light for dinner", by: "Shiva", on: "2026-12-01" });
    expect(k.rows("slot_days")).toHaveLength(0);
  });

  it("a speaker Flock names as the spouse takes the saved \"husband\" node: no second person, the read sees them by name", async () => {
    const husband = { tree: { upsert: [{ id: "self", kind: "person", name: "Ekta" }, { id: "husband", kind: "person", name: "husband", said: [said("I live with my husband", "Ekta")] }] } };
    const soup = { tree: { upsert: [{ id: "husband", said: [said("I'll have soup for dinner", "Viru")] }] }, touches: [], answered: [], saved: ["Viru will have soup for dinner."] };
    const model = fakeModel({ read: [husband, soup] });
    const k = await boot({ model, now: NOW });
    await k.op("tell", { lines: [{ id: "e1", who: "Ekta", text: "I live with my husband and our 2 year old toddler" }] });
    await k.op("tell", { lines: [{ id: "g1", who: "Viru", text: "I'll have soup for dinner", relation: "spouse" }] });
    const second = model.calls.filter((c) => c.purpose === "read")[1].user;
    expect(second).toContain("Viru (spouse): I'll have soup for dinner");
    expect(second).toContain('"id":"husband"');
    expect(second).toContain('"name":"Viru"');
    const people = k.planner.week.households.load().household.tree.filter((n) => n.kind === "person");
    expect(people.map((n) => [n.id, n.name])).toEqual([["self", "Ekta"], ["husband", "Viru"]]);
  });

  it("a second update with the same chat ids makes no call", async () => {
    const model = fakeModel({ read: [SHIVA_READ] });
    const k = await boot({ model, now: NOW });
    const chat = [{ id: "a", who: "Shiva", text: "we're all veg" }];
    await k.op("tell", { lines: chat });
    await k.op("tell", { lines: chat });
    expect(model.purposes()).toEqual(["read", "verify"]);
  });

  it("only the Butler's own lines: no call", async () => {
    const model = fakeModel({ read: [SHIVA_READ] });
    const k = await boot({ model, now: NOW });
    await k.op("tell", { lines: [{ id: "b1", who: "Butler", text: "What do you eat?" }], butler: "Butler" });
    expect(model.purposes()).toEqual([]);
  });

  it("the owner's parents: the stay and the no-egg rule keep the model's own dates and scope (no code date maths, no demotion)", async () => {
    const model = fakeModel({ read: [OWNER_FEEDBACK_READ] });
    const k = await boot({ model, now: NOW });
    const line = familyLines(conversation("owner-exp25")).find((l) => l.text.includes("parents are coming next friday"))!;
    await k.op("tell", { lines: [{ id: "f1", who: "Yogesh", text: line.text }] });
    const h = k.planner.week.households.load().household;
    const parents = h.tree.find((n) => n.name === "Parents")!;
    expect(parents.presence).toMatchObject({ usuallyHome: false, stays: [{ from: "2026-12-11", to: "2026-12-20" }] });
    expect(parents.needs.map((x) => x.text)).toContain("vegetarian, no eggs");
    // The household itself is not made egg-free: the rule is scoped to the stay's dates.
    const eggs = parents.needs.find((x) => x.everyone)!;
    expect(eggs).toMatchObject({ from: "2026-12-11", to: "2026-12-20", hard: true });
    expect(h.tree.find((n) => n.id === "household")!.needs.map((x) => x.text).join(" ")).not.toContain("egg");
  });

  it("a question when unsure is kept beside what was saved, and asked in the confirms before the first plan", async () => {
    const model = fakeModel({ read: [{ ...SHIVA_READ, answered: [...SHIVA_READ.answered, "whoCooks", "roles", "childSame", "childMeals"], question: "Which days does Agastya have school?" }] });
    const household = async () => ({ "household.people": [{ name: "Shiva" }, { name: "Agastya", age: 6 }] });
    const k = await boot({ model, now: NOW, household });
    // The grocery apps were asked first (groceryFirst.test.ts); the batter question too (shivaRun8.test.ts).
    k.planner.week.households.save({ ...k.planner.week.households.load(), setup: { ...k.planner.week.households.load().setup, answered: ["apps", "prepHabit"] } }, "test");
    await k.op("tell", { lines: [{ id: "x", who: "Shiva", text: "all the setup answers" }] });
    expect(k.planner.week.households.load().household.tree.flatMap((n) => n.needs)).toHaveLength(8);
    const s = await k.op("status", {});
    expect(s.focus).toContain("Which days does Agastya have school?");
  });
});

describe("the special question before the first plan", () => {
  it("a read cannot close 'anything special?': the first plan waits until it is asked and answered", async () => {
    const all = ["whoCooks", "cook", "prepHabit", "otherDays", "roles", "lunchWhere", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "childMeals", "special", "differently"];
    const model = fakeModel({ read: [{ touches: [], answered: all, saved: [] }] });
    const household = async () => ({ "household.people": [{ name: "Asha" }, { name: "Ravi" }], "household.help": [{ role: "cook" }] });
    const k = await boot({ model, now: NOW, household });
    // The grocery apps were asked first (groceryFirst.test.ts).
    k.planner.week.households.save({ ...k.planner.week.households.load(), setup: { ...k.planner.week.households.load().setup, answered: ["apps"] } }, "test");
    await k.op("tell", { lines: [{ id: "a", who: "Asha", text: "lunch is rice and dal, dinner roti sabzi" }] });
    const s = await k.op("status", {});
    expect(s.act_now).toBeUndefined();
    expect(s.focus).toContain("a health need, or anyone who eats differently?");
    await k.op("tell", { lines: [{ id: "b", who: "Asha", text: "no allergies, nothing special" }] });
    expect((await k.op("status", {})).act_now).toBe(true);
  });
});
