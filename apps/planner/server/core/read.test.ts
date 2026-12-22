// The read's prompt and schema: the wording the live-run fixes hold (docs/2026-12-02-v5-live-run-fixes.md §1, §2, §4 to §6).
import { describe, expect, it } from "bun:test";
import type { Ask } from "./ask";
import { applyChanges } from "./edits";
import { emptyHousehold } from "./householdStore";
import { LAYOUT_RULES, NEED_RULES, READ_SCHEMA, READ_SYSTEM, readPrompt, readStep, resolveTargets } from "./read";
import { targetOf } from "./shapes";

const TODAY = "2026-12-09";
const fake = (json: unknown): Ask => (async () => ({ ok: true, json })) as unknown as Ask;
const input = () => ({ household: emptyHousehold(), today: TODAY, lines: [{ who: "Parent A", text: "x" }], recent: [], planned: [], open: [] }) as unknown as Parameters<typeof readStep>[1];

describe("a person's age (live run 6)", () => {
  it("the read gives each node's age as a number when it is said; code keeps it beside the about line", () => {
    const node = (READ_SCHEMA.properties as any).tree.properties.upsert.items;
    expect(node.properties.age).toEqual({ type: ["number", "null"] });
    expect(READ_SYSTEM).toContain("age (a person): their age in years, as a number");
  });
});

describe("who is who for portions (owner, 16 Dec: portions by life stage and sex)", () => {
  it("the read gives a person's sex, whether someone with no age is clearly an adult, and their build or appetite words; code keeps them", () => {
    const node = (READ_SCHEMA.properties as any).tree.properties.upsert.items;
    expect(node.properties.sex).toEqual({ type: ["string", "null"], enum: ["man", "woman", null] });
    expect(node.properties.adult).toEqual({ type: ["boolean", "null"] });
    expect(node.properties.appetite).toEqual({ type: ["string", "null"] });
    const said = READ_SYSTEM.replace(/\s+/g, " ");
    expect(said).toContain("sex (a person): man or woman (a boy or a girl too)");
    expect(said).toContain("adult (a person): true when no age is said but they are clearly grown up");
    expect(said).toContain("appetite (a person): what the family said about their build or appetite, in their words");
  });
  // Portions leftover C (owner, 17 Dec): the setup read holds the same three rules as the upgrade's who-is-who call.
  it("the read holds the upgrade call's rules: whoever set up the planner and anyone married is an adult, a grandparent, a parent-in-law or an adult's own parent with no age is an elder, a school year is an age", () => {
    const node = (READ_SCHEMA.properties as any).tree.properties.upsert.items;
    expect(node.properties.elder).toEqual({ type: ["boolean", "null"] });
    const said = READ_SYSTEM.replace(/\s+/g, " ");
    expect(said).toContain("whoever set up the planner and anyone married");
    expect(said).toContain("elder (a person): true when no age is said and they are a grandparent, a parent-in-law or an adult's own parent");
    expect(said).toContain("A school year said is an age: class or grade N is about N + 5 years");
    for (const name of ["Viru", "Ekta", "Priya", "Meera", "Appa"]) expect(READ_SYSTEM).not.toContain(name);
  });
});

describe("a person's id is their relation", () => {
  it("is the relation to whoever set up the planner when said or clear, else the name, and never renamed", () => {
    expect(READ_SYSTEM).toContain("A person node's id is their relation to whoever set up the planner");
    expect(READ_SYSTEM).toContain('from the husband, "my dad" is "father-in-law", "my wife" is "self"');
    expect(READ_SYSTEM).toContain("goes on their own entry, never on the one who set up the planner");
    expect(READ_SYSTEM).toContain("An id saved is never renamed.");
    expect(READ_SYSTEM).toContain("the node's name becomes that name; its id stays.");
  });
});

describe("the person speaking is a person", () => {
  it("their own meals put them in the tree (id self until named), never on the household", () => {
    expect(READ_SYSTEM).toContain('Whoever is speaking ("I", "me", "my lunch") is a person of their own as soon as they say something of their own meals');
    expect(READ_SYSTEM).toContain('else id "self" and name "Me"; their where and needs go on');
    expect(READ_SYSTEM).toContain("When they later give their name, the node's name becomes it; its id stays.");
  });
});

describe("plan_ok wording", () => {
  it("accepts the plan for now, with a question, and asks nothing of the family's words", () => {
    expect(READ_SYSTEM).toContain("looks good to go");
    expect(READ_SYSTEM).toContain("go with this for now");
    expect(READ_SYSTEM).toContain("we'll decide on Saturday");
  });
  it("has a plan_range with from and to", () => {
    const p = (READ_SCHEMA.properties as Record<string, { properties?: Record<string, unknown> }>).plan_range;
    expect(p.properties).toHaveProperty("from");
    expect(p.properties).toHaveProperty("to");
    expect(READ_SYSTEM).toContain('"plan_range"');
  });
  it("plan_ok is in the read's shape; a read that leaves it out is read as not an approval, never dropped", () => {
    expect((READ_SCHEMA.properties as Record<string, unknown>).plan_ok).toBeDefined();
  });
});

/** The "Feedback on the plan" paragraph, up to the next field of the household. */
const feedback = () => READ_SYSTEM.slice(READ_SYSTEM.indexOf("- Feedback on the plan:"), READ_SYSTEM.indexOf("- weights:"));

describe("need rules", () => {
  it("never saves a shopping fact as a need", () => {
    expect(NEED_RULES).toContain("how often something is bought");
    expect(NEED_RULES).toContain("running low");
    expect(NEED_RULES).toContain("order history");
    expect(NEED_RULES).toContain("Milk comes about every day");
  });
  it("a wish about a planned meal is a touch, a need only when the words say always or from now on", () => {
    expect(feedback()).toContain("thepla with aloo sabzi on Thursday");
    expect(feedback()).toContain("touch only");
    expect(feedback()).toContain("always");
    expect(feedback()).toContain("from now on");
  });
  it("changes the need that is already there, never a second one beside it", () => {
    expect(feedback()).toContain("upsert that need's id");
    expect(feedback()).toContain("never a second need for the same people, meal and days");
  });
  it("a lasting change to a fixed meal replaces the earlier need, in the read", () => {
    expect(feedback()).toContain("A lasting change replaces");
    expect(feedback()).toContain("never a second need beside it");
    expect(feedback()).toContain("will also eat what we make");
    expect(feedback()).toContain("the later words win");
    expect(feedback()).toContain("A one-time change (\"just this Saturday\") leaves the lasting need as it is.");
  });
  // Owner, 20 Dec: the read says which planned meals a request is about, in plain words; no per-case rules (live 18 t5 lines gone).
  it("says which planned meals a request is about, from what they said and the assistant's line just before", () => {
    const said = READ_SYSTEM.replace(/\s+/g, " ");
    expect(said).toContain("\"touches\" lists the planned meals from today on that the new lines ask to change, each { date, meal, want }: what the family wants at that meal now, in plain words. Which meals, from their words:");
    expect(said).toContain("A short reply to the assistant is about the meals the assistant's message just before named.");
    // beta.27: one ordered list; the old hooks that pulled a plain ask onto every such meal are gone.
    expect(said).not.toContain("or every meal that has the dish");
    expect(said).not.toContain("list each planned meal it names or falls on");
    expect(said).not.toContain("never left to the planner");
    expect(said).not.toContain("A lasting swap of one dish");
    expect(said).toContain("- A complaint about what the plan holds: each meal that holds it (below).");
  });
  // Owner, 21 Dec (beta.25): every day, always or daily has to be said; only then a dish asked for at a meal touches every such
  // meal and is lasting. Otherwise the next such meal only, this time, nothing saved (live 22 t5 and the beta.23 replay: a plain
  // "X for her at dinner" touched every dinner).
  it("a dish asked for at a meal touches every such meal, lasting, only when they say every day, always or daily; else the next one", () => {
    const said = READ_SYSTEM.replace(/\s+/g, " ");
    expect(said).toContain("- A meal named with no day (\"for dinner\", \"at lunch\"), to add a dish, swap one or change it: only the next one of that meal still ahead: today's when it has not been eaten yet (its time, else Breakfast 09:00, Lunch 13:00, Dinner 20:00, against the time now), else tomorrow's. One touch, this time only, and nothing lasting is saved.");
    expect(said).toContain("- Days, dates or a span they name (\"Tuesday and Wednesday\", \"this week\"), even every day planned: those meals only, this time only.");
    expect(said).toContain("- The words every day, always or daily: each such meal, from now on, and it is a lasting need of that meal.");
    // beta.28: a dish asked for at a meal is never taken for a person's usual dish, and named meals, days or dates are this time.
    expect(said).toContain("A person's usual dish at a meal, in words that say it is usual (\"my mother mostly has oats in the morning\"), is a need of that person at that meal: their own dish, beside the family's. A dish asked for at a meal is a touch, never this.");
    expect(said).toContain('A meal named with no day, or days and dates they name, is "this_time".');
    expect(said).toContain("- A stay or a fast: each planned meal it falls on.");
    // beta.26 (owner: code checks only explicit hard rules; whether a change is lasting is the read's): no line says code holds a
    // need back or asks about it, and only a from-now-on touch saves one.
    expect(said).toContain('Only a "from_now" touch also saves a need; any other touch saves none.');
    expect(said).toContain('a touch with keep "unclear", and nothing lasting is saved;');
    expect(said).not.toContain("code holds it back");
    expect(said).not.toContain("code asks whether it holds");
  });
  it("asks one question on a clash, and saves neither part", () => {
    expect(feedback()).toContain("Saturday dinner is saved as phulka with matar masala. Should Saturday dinner be something different instead, from now on?");
    expect(feedback()).toContain("save neither part");
  });
  it("a line not about food changes nothing", () => {
    expect(READ_SYSTEM).toContain("class timetables");
    expect(READ_SYSTEM).toContain("(no changes, no touches, no question)");
    expect(READ_SYSTEM).toContain("A person's school, daycare, office or age still goes in their about; a school app, its address and class times");
  });
});

describe("shapes, fills and unplanned slots", () => {
  it("prompt states shapes only on hard needs from firm words", () => {
    expect(NEED_RULES).toContain('"mostly"');
    expect(NEED_RULES).toContain("When unsure, no shape");
    expect(READ_SYSTEM).toContain("When unsure, no shape");
  });
  it("resolveTargets turns the family's words into targets code knows", () => {
    const r = resolveTargets({ include: [{ dish: "fruit" }, { kind: "zzz" }, { dish: "boiled egg", count: 4 }], count: 2 }) as { include: unknown[] };
    expect(r.include[0]).toEqual(targetOf("fruit"));
    expect(r.include[1]).toEqual({ dish: "zzz" });
    const e = resolveTargets({ exclude: [{ dish: "egg curry" }, { dish: "eggs" }] }) as { exclude: unknown[] };
    expect(e.exclude[0]).toEqual({ dish: "egg curry" });
    expect(e.exclude[1]).toEqual({ kind: "Egg" });
    // "don't give him paneer": the food itself, never the kind of dish the catalog also calls by that word.
    expect(resolveTargets({ exclude: [{ dish: "paneer" }, { kind: "paneer" }] })).toEqual({ exclude: [{ dish: "paneer" }, { dish: "paneer" }] });
    expect(r.include[2]).toEqual({ dish: "boiled egg", count: 4 });
    const f = resolveTargets({ from: { meal: "Breakfast", when: [{ dish: "dosa" }] }, always: [{ group: "nonsense" }] }) as { from: { when: unknown[] }; always: unknown[] };
    expect(f.from.when[0]).toEqual(targetOf("dosa"));
    expect(f.always[0]).toEqual({ dish: "nonsense" });
  });
  it("resolves own and when.then/not, keeps a rejected kind's count, lifts a lone include count", () => {
    const f = resolveTargets({ own: [{ dish: "dosa" }], from: { meal: "Breakfast" } }) as { own: unknown[] };
    expect(f.own[0]).toEqual(targetOf("dosa"));
    const w = resolveTargets({ when: { has: [{ dish: "upma" }], then: [{ dish: "fruit" }], not: [{ kind: "zzz" }] } }) as { when: { then: unknown[]; not: unknown[] } };
    expect(w.when.then[0]).toEqual(targetOf("fruit"));
    expect(w.when.not[0]).toEqual({ dish: "zzz" });
    expect(resolveTargets({ always: [{ kind: "zzz", count: 3 }] })).toEqual({ always: [{ dish: "zzz", count: 3 }] });
    expect(resolveTargets({ include: [{ dish: "boiled egg", count: 4 }] })).toEqual({ include: [{ dish: "boiled egg" }], count: 4 });
    expect(resolveTargets({ include: [{ dish: "a", count: 4 }, { dish: "b" }] })).toEqual({ include: [{ dish: "a", count: 4 }, { dish: "b" }] });
  });
  it("a slot fill and planned false reach the household", async () => {
    const r = await readStep(fake({ routine: { slots: { upsert: [
      { name: "School box", for: ["child"], fill: { from: { meal: "Breakfast" }, always: [{ dish: "fruit" }, { dish: "almond", count: 5 }] } },
      { name: "Lunch", planned: false }] } } }), input());
    if (!r.ok) throw new Error("read failed");
    const h = applyChanges(emptyHousehold(), r.json.changes, TODAY);
    const box = h.routine.meals.find((m) => m.name === "School box");
    expect(box?.fill?.from?.meal).toBe("Breakfast");
    expect(box?.fill?.always?.length).toBe(2);
    expect(h.routine.meals.find((m) => m.name === "Lunch")?.planned).toBe(false);
  });
  it("an OK that also saves a rule or changes a meal is feedback, not the OK", async () => {
    const need = { node: "household", text: "The box has a fruit on school days", hard: false, scope: "plate" };
    const saved = await readStep(fake({ plan_ok: true, needs: { upsert: [need] } }), input());
    const touched = await readStep(fake({ plan_ok: true, touches: [{ date: TODAY, meal: "Dinner", want: "rajma" }] }), input());
    const plain = await readStep(fake({ plan_ok: true }), input());
    if (!saved.ok || !touched.ok || !plain.ok) throw new Error("read failed");
    expect([saved.json.planOk, touched.json.planOk, plain.json.planOk]).toEqual([false, false, true]);
  });
  it("a pairing read as when/not is saved with its when words", async () => {
    const r = await readStep(fake({ needs: { upsert: [{ node: "household", text: "When there is biryani, no egg curry", hard: true, scope: "plate", when: ["biryani"],
      shape: { when: { has: [{ dish: "biryani" }], not: [{ dish: "egg curry" }] } } }] } }), input());
    if (!r.ok) throw new Error("read failed");
    const n = applyChanges(emptyHousehold(), r.json.changes, TODAY).tree.flatMap((t) => t.needs ?? [])[0];
    expect(n?.when).toEqual(["biryani"]);
    expect(n?.shape).toEqual({ when: { has: [targetOf("biryani")], not: [{ dish: "egg curry" }] } });
  });
  it("a box with its own items is a slot", () => {
    expect(LAYOUT_RULES).toContain("A box is a slot of\n    its own when it takes only a share of a meal");
    expect(NEED_RULES).toContain("then: what goes on their plate instead or as well; not: what comes off it,");
    expect(LAYOUT_RULES).toContain("depends on what\n    the other meal has, is never in a fill");
  });
});

describe("hard rules from worked examples", () => {
  it("the read has one worked example per kind of hard rule", () => {
    // Owner (round 8): a count a person has is a portion, never a count rule, so no worked example teaches one.
    expect(READ_SYSTEM).not.toContain("a count: ");
    expect(READ_SYSTEM).not.toContain("count 3");
    expect(READ_SYSTEM.replace(/\s+/g, " ")).toContain('How many pieces or how much of a dish one person has, also said with "only" or "just": that is their portion (nutrition.portions), never a need or a shape.');
    expect(READ_SYSTEM).toContain('a pairing: "when there is rajma, no extra potato"');
    expect(READ_SYSTEM).toContain('a limit: "lunch is never more than three things"');
    expect(READ_SYSTEM).toContain('a never: "Mira never eats mushroom"');
    expect(READ_SYSTEM).toContain('an only: "only soup at night for Nanaji"');
    expect(READ_SYSTEM).toContain('a box\'s fixed items: "her gym box is a banana and two dates every time"');
    expect(READ_SYSTEM).toContain('{ from: { meal: "Lunch" }, always: [{ dish: "roti", count: 2 }] }');
  });
  it("an optional list or object written as null is absent, never the loss of the whole shape or fill", () => {
    expect(resolveTargets({ exclude: [{ dish: "mushroom" }], include: null })).not.toHaveProperty("include");
    expect(resolveTargets({ from: null, always: [{ dish: "date", count: 2 }] })).toEqual({ always: [{ dish: "date", count: 2 }] });
    const h = applyChanges(emptyHousehold(), { needs: { upsert: [{ node: "household", text: "x", hard: false, scope: "plate", when: null, days: ["Mon"] }] } } as never, TODAY);
    const n = h.tree[0].needs[0];
    expect(n.days).toBe("Mon");
    expect(n.when).toBeUndefined();
  });
});

describe("nutrition in the read", () => {
  // Dad is saved: a count or target on no one is dropped (knownNutrition).
  const withDad = () => ({ ...input(), household: applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "dad", kind: "person", name: "Dad" }] } } as never, TODAY) }) as Parameters<typeof readStep>[1];
  const raw = { nutrition: {
    track: true,
    targets: { upsert: [
      { node: "dad", nutrient: "protein_g", min: 60, level: "firm", said: { quote: "the doctor says 60 g protein" } },
      { node: "dad", nutrient: "kcal", max: 1800, said: { quote: "about 1800 kcal" } },
      { node: "dad", nutrient: "sugar_g", max: 20, said: { quote: "20 g sugar" } },
      { node: "dad", nutrient: "fibre_g", said: { quote: "more fibre" } }] },
    portions: { upsert: [
      { node: "dad", dish: "paratha", count: 2, unit: "piece", said: { quote: "Dad has 2 parathas" } },
      { node: "dad", dish: "rice", count: 0 }, { node: "dad", dish: "rice", count: 1, unit: "mug" }, { node: "dad", count: 1 },
      { node: "dad", kind: "rice", count: 1, unit: "cup", meal: "Dinner" }] },
    dishes: [{ dish: "dal", per: { protein_g: 14 }, quote: "our dal has paneer" }, { dish: "x", per: {}, quote: "q" }] } };
  it("parses every target with a number the same way, with no level, and drops one with an unknown nutrient or no number (owner, 15 Dec)", async () => {
    const r = await readStep(fake(raw), withDad());
    if (!r.ok) throw new Error("read failed");
    const n = r.json.changes.nutrition!;
    expect(n.track).toBe(true);
    expect(n.targets!.upsert!.map((t) => [t.nutrient, t.min ?? null, t.max ?? null])).toEqual([["protein_g", 60, null], ["kcal", null, 1800]]);
    for (const t of n.targets!.upsert!) expect(t).not.toHaveProperty("level");
  });
  // Round 7 C3: code no longer drops a need naming a target's number; the prompt says a number is saved once (test below).
  it("a need beside a target is kept as the read gave it", async () => {
    const r = await readStep(fake({ needs: { upsert: [{ node: "dad", text: "120 g carbs max, and no sweets at dinner", hard: false, said: { quote: "120 g carbs max, no sweets at dinner" } }] },
      nutrition: { targets: { upsert: [{ node: "dad", nutrient: "carbs_g", max: 120, said: { quote: "120 g carbs max" } }] } } }), withDad());
    if (!r.ok) throw new Error("read failed");
    expect(r.json.changes.needs!.upsert!.map((u) => u.text)).toEqual(["120 g carbs max, and no sweets at dinner"]);
    expect(r.json.changes.nutrition!.targets!.upsert).toHaveLength(1);
  });
  it("a need about something else from the same line is kept, though its quote names the target's number", async () => {
    const line = "Dad needs 70 g protein, and add more paneer to his lunches";
    const r = await readStep(fake({ needs: { upsert: [{ node: "dad", text: "More paneer at lunch", hard: false, said: { quote: line } }] },
      nutrition: { targets: { upsert: [{ node: "dad", nutrient: "protein_g", min: 70, said: { quote: line } }] } } }), withDad());
    if (!r.ok) throw new Error("read failed");
    expect(r.json.changes.needs!.upsert!.map((u) => u.text)).toEqual(["More paneer at lunch"]);
  });
  it("the read prompt: any number is a target, no number is a need, never both", () => {
    const t = READ_SYSTEM.replace(/\s+/g, " ");
    expect(t).toContain("A number is saved once, here only, and never in a need's text: \"keep fat below 45 g a day\" is one target and no needs upsert.");
    // Owner: a reason said with the number stays with its one target (its quote), never a need of its own.
    expect(t).toContain("is that target's reason: it stays in the target's quote, with the number, and is never a need of its own nor a need's nutrients: \"she has a fatty liver, keep her fat below 45 g a day\" is the one target, its quote the whole sentence, and no needs upsert.");
    expect(t).not.toContain("is the need \"Fatty liver\"");
    expect(JSON.stringify(READ_SCHEMA)).toContain("Never a number a nutrition target holds: that number is the target's only.");
    expect(t).toContain("Words with no number (\"more protein\", \"less carbs\", \"lighter dinners\") are a need on the person, as before, never a target; a dish they ask for is never such a wish, whatever it is rich in; its nutrients lists the ones it is about");
    expect(t).not.toContain("guidance");
    expect(JSON.stringify(READ_SCHEMA)).not.toContain("guidance");
  });
  it("a soft wish keeps the nutrients the read tagged it with (round 7 S7)", async () => {
    const r = await readStep(fake({ needs: { upsert: [{ node: "dad", text: "Less sugar", hard: false, scope: "range", nutrients: ["carbs_g", "sugar"], said: { quote: "less sugar for dad" } }] } }), withDad());
    if (!r.ok) throw new Error("read failed");
    const h = applyChanges(withDad().household, r.json.changes, TODAY);
    expect(h.tree.find((n) => n.id === "dad")!.needs.map((n) => n.nutrients)).toEqual([["carbs_g"]]);
  });
  it("keeps valid counts only and a dish with a number", async () => {
    const r = await readStep(fake(raw), withDad());
    if (!r.ok) throw new Error("read failed");
    const n = r.json.changes.nutrition!;
    // A row with no dish (the old food-kind shape) is dropped with the bad counts (round 6).
    expect(n.portions!.upsert!.map((p) => [p.dish, p.count, p.unit ?? null, p.meal ?? null])).toEqual([["paratha", 2, "piece", null]]);
    expect(n.dishes).toEqual([{ dish: "dal", per: { protein_g: 14 }, stated: false, quote: "our dal has paneer" }]);
  });
  it("a count is a row for that dish only, never for every dish of its sort (owner, 16 Dec)", async () => {
    const r = await readStep(fake({ nutrition: { portions: {
      upsert: [
        { node: "dad", dish: "Aloo paratha", count: 3, unit: "piece", said: { quote: "he eats 3 parathas" } },
        { node: "dad", dish: "rice", extra: "ghee", count: 1, unit: "tsp" }],
      remove: [{ node: "dad", dish: "Chapati" }, { node: "dad", kind: "bread" }] } } }), withDad());
    if (!r.ok) throw new Error("read failed");
    const n = r.json.changes.nutrition!;
    expect(n.portions!.upsert!.map((p) => [p.dish, p.extra ?? null, p.count, p.unit])).toEqual([["Aloo paratha", null, 3, "piece"], ["rice", "ghee", 1, "tsp"]]);
    expect(n.portions!.remove).toEqual([{ node: "dad", dish: "Chapati" }]);
    const { servingsOf } = await import("./nutrition");
    const h = applyChanges(applyChanges(emptyHousehold(), { tree: { upsert: [{ id: "dad", kind: "person", name: "Dad" }] }, nutrition: { track: true } }, TODAY), { nutrition: { portions: { upsert: n.portions!.upsert } } }, TODAY);
    const dad = h.tree.find((x) => x.id === "dad")!;
    const bread = { unit: "piece" as const, per: { kcal: 70, protein_g: 2, carbs_g: 14, fat_g: 1, fibre_g: 2 }, from: "model" as const };
    expect(["Aloo paratha", "Aloo parathas", "Phulka", "Methi paratha"].map((d) => servingsOf(d, bread, "Dinner", dad, []))).toEqual([3, 3, null, null]);
    expect(READ_SYSTEM).toContain("never one row for");
    // Round 8: a stated count is a portion, never a need; "a portion" is gone from the need scope list.
    expect(READ_SYSTEM.replace(/\s+/g, " ")).toContain(`"<person> has just 2 tofu wraps at dinner" is a portion on that dish for that person at that meal, never a need`);
    expect(READ_SYSTEM).not.toContain("an allergy, a portion,");
    // Round 8 item 4: "don't give X", with a reason or not, is its own hard "No X" need.
    expect(READ_SYSTEM.replace(/\s+/g, " ")).toContain(`is a hard need "No X" on that person, its own need, never folded into a soft wish.`);
    // A dish's numbers and contents name a planned or kept dish exactly (round 7 S1), the kept ones listed for the read.
    expect(READ_SYSTEM.replace(/\s+/g, " ")).toContain("is written exactly as one of the planned dishes or their kept dishes");
    expect(READ_SYSTEM.replace(/\s+/g, " ")).toContain("A dish correction (dish_contents, nutrition.dishes) gets no line here: code says whether it was kept.");
    expect(readPrompt({ ...withDad(), dishes: ["Moong dal", "Lemon rice"] }).user).toContain("Their kept dishes:\nMoong dal; Lemon rice");
  });
  it("a dish's numbers carry the unit they are for; an unknown unit is left out (final review I3)", async () => {
    const r = await readStep(fake({ nutrition: { dishes: [{ dish: "dal", unit: "cup", per: { kcal: 200 }, quote: "about 200 kcal a cup" }, { dish: "tea", unit: "mug", per: { kcal: 90 }, quote: "q" }] } }), withDad());
    if (!r.ok) throw new Error("read failed");
    expect(r.json.changes.nutrition!.dishes).toEqual([{ dish: "dal", unit: "cup", per: { kcal: 200 }, stated: false, quote: "about 200 kcal a cup" }, { dish: "tea", per: { kcal: 90 }, stated: false, quote: "q" }]);
  });
  it("a dish's numbers keep the read's stated and the names its words fit, as the read gave them (round 7 S1, S3)", async () => {
    const r = await readStep(fake({ nutrition: { dishes: [{ dish: "our curry", fits: ["Egg curry", "Chana curry"], unit: "katori", per: { kcal: 200 }, stated: true, quote: "two hundred calories a bowl" }] },
      dish_contents: [{ dish: "Egg curry", fits: [], has: ["peas"], not: [], quote: "it has peas" }] }), withDad());
    if (!r.ok) throw new Error("read failed");
    expect(r.json.changes.nutrition!.dishes).toEqual([{ dish: "our curry", fits: ["Egg curry", "Chana curry"], unit: "katori", per: { kcal: 200 }, stated: true, quote: "two hundred calories a bowl" }]);
    expect(r.json.contents).toEqual([{ dish: "Egg curry", meal: null, has: ["pea"], not: [], quote: "it has peas", by: null }]);
    expect(JSON.stringify(READ_SCHEMA)).toContain('"unit":{"type":"string","enum":["piece","katori","big bowl","glass","cup","tbsp","tsp"]},"per"');
  });
  it("a read with no nutrition has none, and the prompt stays generic", async () => {
    const r = await readStep(fake({ nutrition: { track: null } }), withDad());
    if (!r.ok) throw new Error("read failed");
    expect(r.json.changes).not.toHaveProperty("nutrition");
    expect(READ_SYSTEM).toContain("- nutrition:");
  });
});

// Round 7 S4: whose "I" or "my" it is, is the read's to say (the line's speaker); code keeps the node the read wrote and only drops
// an entry on no one, never moving it onto the owner (final review I6).
describe("nutrition said of oneself: the read's node, else dropped", () => {
  const tree = (withOwner: boolean) => applyChanges(emptyHousehold(), { tree: { upsert: [
    ...(withOwner ? [{ id: "self", kind: "person", name: "Rohan" }] : []), { id: "wife", kind: "person", name: "Kavya" }, { id: "father", kind: "person", name: "Appa" }] } } as never, TODAY);
  const run = async (h: ReturnType<typeof tree>, nutrition: object, line = { who: "Kavya", relation: "wife", text: "mera protein track karo" }) => {
    const logs: string[] = [];
    const r = await readStep(fake({ nutrition }), { ...input(), household: h, lines: [line], log: (l: string) => logs.push(l) } as never);
    if (!r.ok) throw new Error("read failed");
    return { n: r.json.changes.nutrition, logs };
  };
  it("the speaker's node as the read wrote it is kept; tracking is the family's switch, on no one", async () => {
    const { n } = await run(tree(true), { track: true, targets: { upsert: [{ node: "Kavya", nutrient: "protein_g", min: 50, said: { quote: "50 g" } }] } });
    expect(n!.track).toBe(true);
    expect(n!.targets!.upsert!.map((t) => t.node)).toEqual(["Kavya"]);
    expect(READ_SYSTEM.replace(/\s+/g, " ")).toContain(`"I", "me" or "my" is that line's speaker, in any language, never whoever set up the planner`);
  });
  it("on no one: logged and dropped, never put on the owner", async () => {
    const { n, logs } = await run(tree(false), { portions: { upsert: [{ node: "self", dish: "Phulka", count: 3 }] } }, { who: "Ravi", relation: "brother", text: "I eat 3 phulkas" });
    expect(n!.portions!.upsert).toEqual([]);
    expect(logs).toEqual(['nutrition count for "self" is on no one: dropped']);
    const { n: n2 } = await run(tree(true), { portions: { upsert: [{ node: "father", dish: "Phulka", count: 2 }] } }, { who: "Rohan", text: "Appa eats 2 phulkas" });
    expect(n2!.portions!.upsert!.map((p) => p.node)).toEqual(["father"]);
  });
  it("the prompt reads any tracking ask as the family's one switch (owner, 16 Dec)", () => {
    const flat = READ_SYSTEM.replace(/\s+/g, " ");
    expect(flat).toContain("track: one switch for the whole family: true when they ask to track nutrition (for anyone: it is always for everyone), false when they ask to stop tracking; left out otherwise.");
    expect(flat).not.toContain("track <person>");
    expect(JSON.stringify(READ_SCHEMA)).toContain('"track":{"type":["boolean","null"]');
  });
});

// Round 14 (eat-lighter eval): "Viru wants to eat a bit lighter" was saved with no nutrients on 3 of 9 reads, so his plates were
// not held and the wish had no baseline to be judged against. Every need now answers its nutrients ([] when none).
describe("a need always answers its nutrients", () => {
  it("nutrients is required on a need, [] when none", () => {
    const need = (READ_SCHEMA as any).properties.needs.properties.upsert.items;
    expect(need.required).toContain("nutrients");
    expect(need.properties.nutrients.description).toContain("[] when none");
  });
});
