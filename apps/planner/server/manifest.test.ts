// What the agent reads to use the app: the manifest's operations and instructions, and the guide. Every operation declared
// has a handler, nothing of Meal Planner 2.0 is left in the text, and both stay short enough to be read whole.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { FIELDS, OPERATION_NAMES, ROUTES } from "./agentOps";
import { PLAN_SYSTEM } from "./core/plan";
import { READ_SYSTEM } from "./core/read";
import { SCORE_SYSTEM } from "./core/score";
import { DELIVER_PROMPT, FESTIVAL_PROMPT, NEWS_PROMPT } from "./routines/weekly-plan";
import { REMINDER_PROMPT } from "./routines/reminders";

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
const guide = readFileSync(join(import.meta.dir, "..", "skills", "planner", "instructions.md"), "utf8");
const instructions: string = manifest.agentInterface.instructions;
const operations: { name: string; description: string }[] = manifest.agentInterface.operations;
type Target = { operation?: string; setting?: string; preference?: string };
type SetupQ = { id: string; ask?: string; recall?: string; reask?: string; clarify?: string; fallback?: string; help?: string; when?: string; fixed?: boolean; multi?: boolean; fills?: string[]; after?: string[]; default?: unknown;
  action?: string; args?: unknown; answer?: Target | Target[]; show?: Record<string, { operation: string; field: string }> };
const setup: SetupQ[] = manifest.setup;
/** A question's answer targets, as a list (3.4.0: `answer` may be a list). */
const targetsOf = (t: Target | Target[] | undefined): Target[] => (t === undefined ? [] : Array.isArray(t) ? t : [t]);
const targets = (q: SetupQ): string[] => targetsOf(q.answer).map((t) => t.operation ?? t.setting ?? t.preference ?? "");

// The operations the onboarding plan calls by name, plus the ones this app has always had.
const FIXED = ["status", "tell", "plan", "set_shopping_apps", "set_subscription", "import_order_history"];
// The old plan operations, gone with the slot model and then with the household model (5.0): no adapters.
/** Operations folded into tell and plan (v5): never declared or routed. */
const FOLDED = ["update", "feedback", "apply_setup", "set_answered", "make_plan", "set_setting", "record_feedback", "rate_dishes", "get_dish", "set_regular", "guide"];
const GONE = ["set_meal", "set_dish", "set_family_dishes", "set_slots", "set_house_rules", "set_cooking_days", "plan_week", "plan_menu",
  "set_person", "set_cook", "set_slot", "set_slot_day", "add_dish", "set_rule", "record_made"];

describe("the routines start when the planner is ready", () => {
  it("each routine says what it starts with, and the manifest needs the Flock that starts them", () => {
    const said: Record<string, string> = { "weekly-plan": "Starts once your first week of meals is planned", "afternoon-reminder": "Starts once your first week of meals is planned",
      "evening-reminder": "Starts once you connect a grocery app or plan your first week", "order-clock": "Starts with your first order" };
    // Flock 0.32.0-beta.1 is the release with platform.jobs (the order and shop-read jobs) and agent-job.ended.
    expect(manifest.minFlockVersion).toBe("0.32.0-beta.1");
    expect(manifest.version).toBe("5.7.0-beta.3");
    // The planner is not customizable: every copy runs exactly this code, and Flock puts it back over any change.
    expect(manifest.customizable).toBe(false);
    expect(manifest.routines.map((r: { id: string }) => r.id).sort()).toEqual(Object.keys(said).sort());
    for (const r of manifest.routines) expect(r.startsWhen, r.id).toBe(said[r.id]);
  });
});

describe("the agent's interface", () => {
  it("declares every fixed operation and every declared one has a handler", () => {
    const declared = operations.map((o) => o.name);
    for (const n of FIXED) expect(declared).toContain(n);
    expect([...declared].sort()).toEqual([...OPERATION_NAMES].sort());
    for (const n of GONE) expect(declared, n).not.toContain(n);
    for (const n of GONE) expect(OPERATION_NAMES as readonly string[], n).not.toContain(n);
    for (const n of FOLDED) { expect(declared, n).not.toContain(n); expect(OPERATION_NAMES as readonly string[], n).not.toContain(n); }
  });

  it("the old plan operations and tables are named nowhere the agent reads, and no setup question answers to them", () => {
    const all = JSON.stringify(manifest) + guide;
    for (const n of [...GONE, "plan_meals", "dish_items", "dish_book"]) expect(all, n).not.toMatch(new RegExp(`\\b${n}\\b`));
  });

  it("every operation says what it does and what it takes", () => {
    for (const o of operations) {
      expect(typeof o.description === "string" && o.description.trim().length > 0, o.name).toBe(true);
      expect(o.description, o.name).toContain("{");
    }
  });

  it("names no 2.0 operation or table anywhere in the guide or instructions", () => {
    for (const old of ["save_meal", "set_meal_recipes", "write_recipe", "household.profile", "diners", "get_draft"])
      expect(guide + instructions).not.toContain(old);
  });

  it("says nothing of the 2.0 ordering rules: no yes before placing, and a placed order can be let go", () => {
    for (const old of ["explicit yes", "record_yes", "can't be cancelled here"]) {
      expect(guide + instructions).not.toContain(old);
      for (const o of operations) expect(o.description, o.name).not.toContain(old);
    }
  });

  it("names no 3.0 ordering rule anywhere: nothing is bought from the plan, nothing is placed without a yes", () => {
    const all = [guide, instructions, manifest.description, ...operations.map((o) => o.description), ...manifest.useCases.for, ...manifest.useCases.notFor].join("\n");
    for (const old of ["ask_low_or_out", "place_order", "add_to_order", "without waiting for a yes", "Saturday", "long-life"]) expect(all, old).not.toContain(old);
  });

  it("no em dash in the guide, the instructions, the description or any operation description", () => {
    expect(guide).not.toContain("\u2014");
    expect(instructions).not.toContain("\u2014");
    expect(manifest.description).not.toContain("\u2014");
    for (const o of operations) expect(o.description, o.name).not.toContain("\u2014");
  });

  it("set_cart_line says only a lower qty changes the cart being ordered", () => {
    const d = operations.find((o) => o.name === "set_cart_line")!.description;
    expect(d).toContain("lower");
    expect(d).not.toContain("change or take off a line of the cart being ordered");
  });

  it("the interview uses the weekly pattern the lunch question is built from", () => {
    const uses: string[] = manifest.setupOptions.uses;
    expect(uses).toContain("household.weekly");
    for (const f of ["household.people", "household.children", "household.elders", "household.help"]) expect(uses, f).toContain(f);
    for (const f of ["household.mealsBy", "household.groceriesBy"]) expect(uses, f).not.toContain(f);
    expect(uses.filter((f) => f.startsWith("household.school"))).toEqual([]);
  });

  it("the Pantry page has its label and the cook is never he or she", () => {
    expect(manifest.labels["nav.pantry"]).toBe("Pantry");
    expect(manifest.labels["title.pantry"]).toBe("Pantry");
    for (const text of [guide, instructions, manifest.description, ...operations.map((o) => o.description)]) expect(text).not.toMatch(/\b(he|she|his|her|him)\b/i);
  });

  it("has no Settings page of its own: how the house orders is a settings group on Flock's Settings tab", () => {
    // Flock's AppShell adds the owner's Settings tab itself; a page of the app's own named settings made two.
    expect(manifest.pages).toEqual(["week", "shopping", "pantry", "recipes"]);
    expect(Object.keys(manifest.labels).filter((k) => k.endsWith(".settings"))).toEqual([]);
    const settings: { key: string; label: string; group?: string; help?: string }[] = manifest.settings;
    expect(settings.map((s) => s.key)).toEqual(["grocery_app", "fallback_app", "order_without_asking", "new_dishes_per_week"]);
    for (const s of settings) {
      expect(s.group, s.key).toBe(s.key === "new_dishes_per_week" ? "How we plan" : "How we order");
      expect(s.label.trim().length > 0 && (s.help ?? "").trim().length > 0, s.key).toBe(true);
    }
  });

  it("the grocery app settings take any grocery app by name: text, not a closed list", () => {
    for (const key of ["grocery_app", "fallback_app"]) {
      const s: { type: string; options?: string[] } = manifest.settings.find((x: { key: string }) => x.key === key);
      expect(s.type, key).toBe("string");
      expect(s.options, key).toBeUndefined();
    }
  });

  it("the app is changed only through its operations: no row write is taught", () => {
    for (const method of ["PATCH", "DELETE"]) expect(guide + instructions).not.toContain(method);
    expect(guide + instructions).not.toContain("_app/settings");
    expect(guide).toContain("set_shopping_apps { main, fallback, connected }");
  });

  // 23 Nov (owner-approved, "model reads, code writes; the app owns its setup"): Flock no longer writes each reply's answer
  // targets. Each reply is read only into its facts (fills: the interview's when conditions and Flock's own read-backs), and
  // at the end Flock calls the app's setupApply operation once with the household facts and the transcript; the app reads it
  // and saves it in code, and its `said` read-back replaces the mid-chat ones (slots, rules). Flock refuses a help over 800
  // characters; a help now teaches only the facts a reply fills.
  it("tell, plan and update_plan may run up to 15 minutes; every other operation keeps Flock's default", () => {
    for (const o of operations) expect((o as { timeoutMs?: number }).timeoutMs, o.name).toBe(["tell", "plan", "update_plan"].includes(o.name) ? 900000 : undefined);
  });

  it("no setupApply: each reply goes to tell; each help is only the reply's facts", () => {
    expect(manifest.setupApply).toBeUndefined();
    const { joiner: _joiner, ...ownerSetup } = manifest.agentInterface.setup;
    expect(ownerSetup).toEqual({ status: "status", skill: "planner-setup", update: "tell", tools: ["status", "tell", "plan", "update_plan", "set_tracking", "import_order_history", "set_shopping_apps", "set_reminder_time"] });
    // Open in setup (live replay 9 Dec): set_shopping_apps, so the apps named at the first question are saved and the connect
    // offer follows; set_reminder_time, because the 7 pm reminder runs before the setup is done (a connected app, no plan yet)
    // and asks it: the reply "send it at 8" was refused (403 setup_tools).
    const ids = setup.map((q) => q.id);
    for (const gone of ["slotsConfirm", "rulesReadBack"]) expect(ids).not.toContain(gone);
    expect(setup.filter((q) => q.show).map((q) => q.id)).toEqual(["orderFindings"]);
    for (const q of setup) expect((q.help ?? "").length, q.id).toBeLessThanOrEqual(800);
    const about: string = manifest.setupOptions.about;
    expect(about.length).toBeLessThanOrEqual(800);
    expect(about).toContain("tell");
  });


  // 5.4.0-beta.2 (joiner app setup): a joiner's setup is the app's own (core/joinerSetup.ts), read from status with Flock's
  // joiner headers; the old setupJoiner questions are gone, and Flock's greeting carries the intro.
  it("a joiner's setup is the app's own: setup.joiner with status and joiner_apps, no update, no setupJoiner", () => {
    expect(manifest.setupJoiner).toBeUndefined();
    expect(manifest.agentInterface.setup.joiner).toEqual({ tools: ["status", "joiner_apps"] });
    expect(manifest.agentInterface.setup.joiner.update).toBeUndefined();
    expect(operations.map((o) => o.name)).toContain("joiner_apps");
    expect(manifest.version).toBe("5.7.0-beta.3");
  });

  // 3.4.0: Flock's interview runner sends every setup line as written and a model reads each reply into the facts and each
  // target's payload, reading `help`. So an ask is the line a person reads, and a help speaks to that reader, not the Butler.
  it("every setup line is the exact line a person reads, and every help is how to read the reply", () => {
    const FLOCK_VALUES = ["firstName", "inviter", "sharedApps", "appLink", "appId", "appName", "plannerId", "offerLink", "sharedAppLink", "shareQuestion", "said", "menu", "householdPeople", "householdCook", "householdMeals", "you", "cookName", "children", "lunchKnown", "undecided"];
    for (const q of setup) {
      if (q.action) continue;
      expect(q.fixed, q.id).toBe(true);
      const ask = q.ask ?? "";
      expect(ask.trim().length > 0, q.id).toBe(true);
      expect(ask, q.id).not.toMatch(/\((the|what|every|a |an )/);
      expect(ask, q.id).not.toMatch(/^(Send|Ask|Say|Tell them)\b/);
      for (const [, name] of ask.matchAll(/\{\{(\w+)\}\}/g)) expect([...FLOCK_VALUES, ...Object.keys(q.show ?? {})], `${q.id} {{${name}}}`).toContain(name);
      for (const [name, from] of Object.entries(q.show ?? {})) {
        expect(ask, `${q.id} shows ${name}`).toContain(`{{${name}}}`);
        expect(operations.some((o) => o.name === from.operation) && typeof from.field === "string", `${q.id} ${name}`).toBe(true);
      }
    }
    for (const q of setup)
      for (const butler of ["yourself", "end the turn", "end your turn", "Flock asks", "never start", "Delegate", "family_members", "send the how-to", "Then the next question"])
        expect(q.help ?? "", `${q.id}: ${butler}`).not.toContain(butler);
    // Each target is an operation the app has, named once.
    for (const q of setup) {
      const t = targets(q);
      expect(new Set(t).size, q.id).toBe(t.length);
      for (const n of t) expect(OPERATION_NAMES as readonly string[], `${q.id} ${n}`).toContain(n);
    }
    // Owner rules that stay: connectors first, past-week meals in detail, never brands or pack sizes, the final plan last.
    const ids = setup.map((q) => q.id);
    // 30 Nov (owner): who does the cooking is asked first, before the hardest part of meals.
    expect(ids.slice(0, 4)).toEqual(["whoCooks", "pain", "apps", "mainApp"]);
    for (const id of ["familyBreakfast", "familyLunch", "familyDinner", "childMeals"]) expect(setup.find((q) => q.id === id)!.multi, id).toBe(true);
    for (const q of setup) expect(q.ask ?? "", q.id).not.toMatch(/\b(brand|pack size)/i);
    const final = setup[setup.length - 1];
    expect([final.id, final.action, final.args]).toEqual(["final", "plan", {}]);
  });

  // 4.0.2 (code-worded questions): Flock sends every line as written. An unclear reply gets "Sorry, I didn't quite get
  // that." and the question's simpler `reask`; a line whose {{value}} comes back empty sends its `fallback` instead. Both are
  // generic ("the cook", "the children"): Flock puts the family's names in at send time. No literal brackets in any line a
  // person reads, since Flock's guard takes "(...)" for an unfilled placeholder. An older Flock ignores these keys.
  it("every asking question has a re-ask, every line with a value that can be empty has a fallback, and no line has brackets", () => {
    for (const q of [...setup]) {
      for (const k of ["reask", "clarify", "fallback"] as const) if (q[k] !== undefined) {
        expect(typeof q[k], `${q.id}.${k}`).toBe("string");
        expect(q[k]!.trim().length > 0, `${q.id}.${k}`).toBe(true);
        expect(q[k]!, `${q.id}.${k}`).not.toMatch(/\{\{|[()]/);
      }
      if (q.action) { expect(q.reask, q.id).toBeUndefined(); continue; }
      expect(q.reask, `${q.id} (${q.when ?? "always"}) needs a reask`).toBeTruthy();
      expect(q.ask ?? "", q.id).not.toMatch(/[()]/);
      expect(Boolean(q.fallback), `${q.id} (${q.when ?? "always"}) fallback iff its ask has a value`).toBe(/\{\{\w+\}\}/.test(q.ask ?? ""));
    }
    expect(setup.find((q) => q.id === "cook")!.reask).toBe("Which meals does your cook make, and on which days does she come?");
    expect(setup.find((q) => q.id === "orderFindings")!.fallback).toBe("Is there anything your home buys every week that I should know about?");
  });

  // Lane B (2026-11-23): the cook's limits are not a setup question.
  it("no cook-limits question", () => {
    expect(setup.some((q) => q.id === "cookLimits")).toBe(false);
  });
  // 26 Nov (one meaning model, spec §6.1, §10): the meal questions are the contract's, in its order.
  const askedIds = (): string[] => [...new Set(setup.map((q) => q.id))];
  const first = (id: string) => setup.find((q) => q.id === id)!;
  it("the meal questions are the contract's, in its order", () => {
    expect(askedIds()).toEqual(["whoCooks", "pain", "apps", "mainApp", "lunchWhere", "cook", "prepHabit", "otherDays", "roles", "childSame", "familyBreakfast", "familyLunch", "familyDinner",
      "childMeals", "differently", "ownDish", "special", "subscriptions", "connectLater", "orderFindings", "final"]);
    for (const gone of ["people", "cookingDays", "kidsBreakfast", "kidsLunch", "kidsDinner", "adultsBreakfast", "adultsLunch", "adultsDinner", "diet", "elders", "rules", "orderIn"])
      expect(askedIds(), gone).not.toContain(gone);
    expect(first("pain").ask).toBe("What's the hardest part of meals for you? Or something else.");
  });

  it("each fact is the contract's, each help names what it fills, and every meal question is read in their words", () => {
    const fills: Record<string, string[]> = {
      lunchWhere: ["lunchWhere:text"], cook: ["cook:text"], prepHabit: ["prepHabit:text"], otherDays: ["otherDays:text"],
      childSame: ["childSame:text", "childDiffers:list"], familyBreakfast: ["pastWeek.breakfast:text"], familyLunch: ["pastWeek.lunch:text"],
      familyDinner: ["pastWeek.dinner:text"], childMeals: ["childMeals:text"], differently: ["differently:text"],
    };
    for (const [id, f] of Object.entries(fills)) for (const q of setup.filter((x) => x.id === id)) {
      expect(q.fills, id).toEqual(f);
      expect(targets(q), `${id} writes nothing: tell does`).toEqual([]);
      expect(q.help ?? "", id).toContain("in their words");
    }
    expect(first("childSame").help).toContain("person, meals");
    for (const id of ["familyBreakfast", "familyLunch", "familyDinner"]) expect(first(id).help, id).toContain("extra meal");
    for (const q of setup) expect(targets(q), `${q.id} writes no person`).not.toContain("set_person");
  });

  it("childSame asks only with children; childMeals only when one differs", () => {
    expect(first("childSame").when).toBe("household.children");
    expect(first("childMeals").when).toBe("childDiffers");
  });

  it("the approved wording, word for word", () => {
    const ask = (id: string, when?: string) => setup.find((q) => q.id === id && q.when === when)!;
    expect(first("lunchWhere").ask).toBe("{{lunchKnown}} Who carries lunch from home, and who eats out?");
    // Owner, 11 Dec: the cook's days and meals only, no time; the prep question takes the cook's time's place.
    expect(first("cook").ask).toBe("Which meals does {{cookName}} make, and on which days does she come?");
    expect(first("prepHabit").ask).toBe("Some dishes need work the night before. Dosa batter and sprouts: do you make them at home or buy them ready?");
    expect(setup.some((q) => q.id === "cookTime")).toBe(false);
    expect(ask("otherDays", "household.help has cook").ask).toBe("On her days off, who cooks? And do you ever eat out or order in? On set days, or now and then?");
    expect(setup.filter((q) => q.id === "otherDays").at(-1)!.ask).toBe("Who cooks at home? And do you ever eat out or order in? On set days, or now and then?");
    expect(first("childSame").ask).toBe("For {{children}}: the family's food, or something else at some meals? And a box for school?");
    // Owner, exp.5: what they generally eat first, the last few days as examples.
    for (const [id, meal] of [["familyBreakfast", "breakfast"], ["familyLunch", "lunch"]])
      expect(first(id).ask).toBe(`What do you generally eat for ${meal}? Recall what you had in the last few days too.`);
    // Dinner's one question carries ordering in and special days.
    expect(first("familyDinner").ask).toBe("What do you generally eat for dinner, and any day you have something special? Recall what you had in the last few days too.");
    // Round one's "who takes care of the cooking": never who orders the groceries (A1).
    expect(first("roles").ask).toBe("Who takes care of the cooking, deciding what's made each day?");
    for (const q of setup) expect(`${q.ask} ${q.reask ?? ""}`, q.id).not.toMatch(/orders the groceries|buys the groceries/);
    // Allergies, fasts and the rest are "anything special", asked with the confirms after the four rounds (A1); nothing read back.
    expect(first("special").ask).toBe("Anything special, like something someone doesn't eat, an allergy, a fast, a health need, or anyone who eats differently?");
    for (const id of ["differently", "ownDish"]) expect(first(id).required, id).toBe("later");
    expect(first("childMeals").ask).toBe("What's on the plate for {{children}} at those meals, and what goes in the box?");
    expect(first("differently").ask).toBe("Does anyone eat differently: something they don't eat, an allergy, less spice or salt, a fasting day, or something extra on their plate?");
  });

  it("the child questions read right for one child or several: no verb agrees with {{children}}", () => {
    const texts = [first("childSame").ask, first("childSame").recall, first("childMeals").ask].map((t) => t ?? "");
    expect(first("childSame").recall).toBe("You said: {{heard}}. Anything else about meals for {{children}}?");
    for (const t of texts) {
      expect(t).not.toMatch(/\b[Dd]oes \{\{children\}\}/);
      expect(t).not.toMatch(/\{\{children\}\} eats/);
      for (const names of ["Aditi and Ishaan", "Agastya"]) {
        const filled = t.replace(/\{\{children\}\}/g, names).replace("{{heard}}", "idli");
        expect(filled).not.toMatch(new RegExp(`[Dd]oes ${names}|${names} eats`));
      }
    }
  });

  it("otherDays gates only on facts that something fills: two variants, the cook's presence", () => {
    const days = setup.filter((q) => q.id === "otherDays");
    expect(days.map((q) => q.when)).toEqual(["household.help has cook", "household.people and !whoCooks"]);
    for (const q of setup) expect(q.when ?? "", `${q.id} gates on cook.days, which nothing fills`).not.toMatch(/cook\.(days|visits|name)/);
    expect(setup.some((q) => (q.fills ?? []).some((f) => f.startsWith("cook.")))).toBe(false);
  });

  // Flock asks the FIRST variant whose `when` holds (engine/spec.ts), so variant 2 catches every home without a cook.
  it("for a household with only a maid, or no help, exactly the no-cook otherDays is asked; with a cook, the cook's", () => {
    // The same reading of a `when` as Flock's engine/facts.ts: terms joined by " and "; name; !name; name has word.
    const holds = (when: string, facts: Record<string, unknown>): boolean => when.split(/\s+and\s+/).every((raw) => {
      const m = raw.trim().match(/^(!?)([\w.]+)(?:\s+has\s+(.+))?$/)!;
      const v = facts[m[2]];
      const ok = m[3] === undefined ? (Array.isArray(v) ? v.length > 0 : !!v)
        : Array.isArray(v) && v.some((x) => (x && typeof x === "object" ? Object.values(x) : [x]).some((f) => String(f).toLowerCase() === m[3].toLowerCase()));
      return m[1] ? !ok : ok;
    });
    const askedFor = (facts: Record<string, unknown>) => setup.filter((q) => q.id === "otherDays").find((q) => !q.when || holds(q.when, facts))?.ask;
    const people = [{ name: "Ankita", relation: "self" }];
    expect(askedFor({ "household.people": people, "household.help": [{ role: "maid" }] })).toStartWith("Who cooks at home");
    expect(askedFor({ "household.people": people })).toStartWith("Who cooks at home");
    expect(askedFor({ "household.people": people, "household.help": [{ role: "maid" }, { role: "cook", days: "Mon-Sat" }] })).toStartWith("On her days off");
  });

  it("a question that names the cook asks only when there is a cook", () => {
    const namesCook = /\{\{cookName\}\}|\bcook\b|\b(she|her)\b/i;
    for (const q of setup) {
      if (!namesCook.test([q.ask, q.recall, q.reask, q.fallback].filter(Boolean).join(" "))) continue;
      // Who does the cooking asks whether there is a cook: only when the facts name none.
      if (q.id === "whoCooks") { expect(q.when).toBe("!household.help has cook"); continue; }
      expect(q.when ?? "", `${q.id} names the cook`).toMatch(/(^|\band\s+)household\.help has cook\b/);
    }
    // The variant that does not name the cook is the one for a home with no help.
    expect(setup.filter((q) => q.id === "otherDays").at(-1)!.when).toBe("household.people and !whoCooks");
  });

  it("a recall carries what was heard and nothing else; {{children}} only where there are children", () => {
    const recalls = setup.filter((q) => q.recall !== undefined);
    expect(recalls.map((q) => q.id)).toEqual(["lunchWhere", "cook", "otherDays", "otherDays", "childSame", "familyBreakfast", "familyLunch", "familyDinner", "childMeals", "differently"]);
    for (const q of recalls) {
      const r = q.recall!;
      expect(r, q.id).toMatch(/\{\{heard\}\}/);
      for (const [, name] of r.matchAll(/\{\{(\w+)\}\}/g)) {
        if (name === "heard") continue;
        expect(name, `${q.id} recall`).toBe("children");
        expect(q.when, `${q.id} recall names the children`).toContain("household.children");
      }
      expect(r, q.id).not.toMatch(/[()\[\]]/);
    }
    expect(first("prepHabit").recall).toBeUndefined();
  });

  it("no meal question calls a child he, she or their, and each asks what they generally eat, the last few days too", () => {
    for (const id of ["childSame", "childMeals"]) for (const q of setup.filter((x) => x.id === id))
      for (const k of ["ask", "recall", "reask", "fallback"] as const) expect(q[k] ?? "", `${id}.${k}`).not.toMatch(/\b(he|she|his|her|him|their|they|them)\b/i);
    for (const q of setup.filter((x) => /^family(Breakfast|Lunch|Dinner)$/.test(x.id))) {
      expect(q.ask).toContain("generally eat");
      expect(q.ask).toContain("last few days");
      for (const k of ["ask", "recall", "reask"] as const) expect(q[k] ?? "", `${q.id}.${k}`).not.toMatch(/something different/);
    }
  });

  it("the instructions fit in 1,200 characters and the guide in 150 lines", () => {
    expect(instructions.length).toBeLessThanOrEqual(1200);
    expect(guide.trimEnd().split("\n").length).toBeLessThanOrEqual(150);
  });

  // 5.1.1 (Butler 1.13.0: its SOUL is personality only): dietary awareness and numbered cart lines moved here.
  it("food needs are per person: an item a stored need rules out is checked gently, never blocked; a cart is numbered", () => {
    const g = guide.replace(/\s+/g, " ");
    expect(g).toContain("**Each person's food needs:** the needs the family told the app are per person");
    expect(g).toContain("When someone asks for an item a stored need rules out for the people it is for, check gently, then do what they answer");
    expect(g).toContain("Never block it.");
    expect(g).toContain('**A cart in a message** is a numbered list, one line per item, so the family can say "take off 3".');
  });

  it("a line the app does not have today moves to the fallback app (guide and the sync-cart ask)", () => {
    const sync = manifest.agentInterface.intents.find((i: { name: string }) => i.name === "sync-cart").instructions as string;
    for (const text of [guide, sync]) {
      expect(text).toContain("in_stock");
      expect(text).toContain("set_cart_line { item, qty, app: <fallback> }");
      expect(text).toContain("leave it marked");
    }
  });

  it("import_order_history is taught at most about 8 orders and 80 items a call, one app a call, and that fits", () => {
    const d = operations.find((o) => o.name === "import_order_history")!.description;
    for (const text of [guide, d]) for (const said of ["8 orders", "80 items", "one app a call", "oldest", "delivered or paid"]) expect(text).toContain(said);
    for (const text of [guide, d]) expect(text).not.toContain("most recent");
    // 8 orders of 10 items in the shape asked for at its longest (60-character product names, group given) fit Flock's
    // 16,384 bytes for an operation's body.
    const item = (i: number) => ({ item: `toned milk ${i}`, group: "few_days", product: `Amul Taaza Toned Fresh Milk Pouch Homogenised Pasteurise ${i}`.padEnd(60, "x"),
      pack: "500 ml", count: 2 });
    expect(item(0).product).toHaveLength(60);
    const history = { app: "swiggy-instamart", orders: Array.from({ length: 8 }, (_, k) => ({
      date: `2026-11-${String(k + 1).padStart(2, "0")}`, order_ref: `ORD-2026-11-${String(k + 1).padStart(2, "0")}-000123456`,
      items: Array.from({ length: 10 }, (_, i) => item(i)) })) };
    expect(Buffer.byteLength(JSON.stringify(history), "utf8")).toBeLessThan(16_384);
  });

  it("naming a grocery app only saves it: the skill, the guide and set_shopping_apps say connecting waits for the one offer", () => {
    const skill = readFileSync(join(import.meta.dir, "..", "skills", "planner-setup", "instructions.md"), "utf8").replace(/\s+/g, " ");
    expect(skill).toContain("Naming the apps only saves them (`set_shopping_apps`): never start a sign-in because someone named an app.");
    expect(skill).toContain("offer once to connect them");
    expect(skill).toContain("pass their answer to `planner_tell`");
    expect(skill).toContain("On a yes, connect it at once, here in this chat, in that same turn: no second yes.");
    expect(skill).toContain("Never ask who orders the groceries.");
    const shopping = operations.find((o) => o.name === "set_shopping_apps")!.description;
    expect(shopping).toContain("Naming an app only saves it: start no sign-in from this call; connecting is offered once, and starts at once on that yes, in the chat you are in.");
    // Spec 2026-11-29 A4: no "whoever orders connects in their own chat" anywhere (the staging run lost the yes that way).
    for (const text of [skill, shopping, guide, manifest.agentInterface.instructions]) for (const gone of ["their own chat", "someone else's ordering", "this person's account"]) expect(text, gone).not.toContain(gone);
    // Round 4: tell answers facts; the reply is the Butler's own words, a view is sent unchanged, then the Butler goes on.
    expect(skill).toContain("Its answer is facts (`saved`, `changed`, `still_short`, `ask`, `view`): your reply is your own words from them.");
    expect(skill).not.toContain("word for word, as its own");
    // Round 14 (owner, 19 Dec: "Let it say it's not possible"): still_short is one fact a person and target, said once, plainly,
    // never per day and never as progress; each day's reason is its Still short line in the view.
    const planner = guide.replace(/\s+/g, " ");
    expect(planner).toContain("one entry a person and target");
    expect(planner).toContain("say its `fact` once, plainly");
    expect(planner).toContain("never per day");
    expect(planner).toContain("never say a target moved up, closer or improved");
    expect(planner).toContain("nothing retries it, so never say it is coming or on its way");
    // Owner 15 Dec: the focus's next question is never dropped for a later topic, and the Butler's own lines are only what it sent.
    expect(skill).toContain("Never drop it, never swap it for a later topic.");
    expect(skill).toContain("Your own lines are only messages you really sent");
    expect(skill).not.toContain("message_sent");
    expect(operations.find((o) => o.name === "tell")!.description).toContain("Answers facts, never a message to send");
    // Live run 8 bug 9: the view is copied exactly, never retyped ("906 kcal" came out as "906 g").
    expect(operations.find((o) => o.name === "tell")!.description).toContain("send view as its own message exactly as given (copied character for character, never retyped)");
    expect(guide).toContain("Naming an app only saves it: connecting is offered once, and starts at once on that yes");
    // The offer itself stays one question, answered once: a no is final.
    expect(setup.find((q) => q.id === "connectLater")!.help).toContain("Asked once; a no is final.");
  });

  it("the Butler writes the reply from tell's facts and sends its view unchanged, asks tell about the plan in any chat, and never reads the planner's data", () => {
    const setupSkill = readFileSync(join(import.meta.dir, "..", "skills", "planner-setup", "instructions.md"), "utf8").replace(/\s+/g, " ");
    const g = guide.replace(/\s+/g, " ");
    // Round 4 (owner, 15 Dec): the planner no longer writes the chat reply; no "send its message word for word" for a chat turn.
    for (const text of [g, setupSkill]) expect(text).not.toContain("answers with a `message`, send it");
    expect(g).toContain("**Its answer is facts; the reply is yours.**");
    expect(g).toContain("Send `view` as its own message, exactly as given, character for character (a line with only `---` between your words and it): copy it, never retype or reformat it");
    expect(g).toContain("you may send fewer WHOLE days");
    expect(g).toContain("never change, add or drop a dish, a number or a line inside a day you send. Never send Still short lines as a message of their own. Dish names and numbers only from this answer, never from earlier in the chat");
    expect(g).toContain("if it has no number for what was asked, say so rather than estimate");
    expect(g).toContain("Nothing changed and nothing short: say so in your own words.");
    expect(g).toContain("never stay silent on a question.");
    expect(setupSkill).toContain("A `view` is sent exactly as given, copied character for character and never retyped (every number keeps its own unit), as its own message (a line with only `---` between it and your words), in that turn, even when the turn is about something else.");
    expect(g).toContain("(the cart and orders go to `planner_get_cart` and `planner_get_reminder`), in any chat (the Butler DM or the Family group), goes to `planner_tell`.");
    expect(g).toContain("(only the household read below is allowed), and never write a plan in your own words; operations are fine.");
    expect(g).not.toContain("api/_data");
    expect(setupSkill).not.toMatch(/who else eats/i);
  });

  it("the instructions and the guide name only operations the app has", () => {
    const known = new Set<string>(OPERATION_NAMES);
    // Written like an operation (a verb, then "_"), and not one: the app's tables, and a tool of Zepto's own connection.
    const notOurs = new Set<string>([...manifest.tables, "get_payment_methods", "list_order_history", "get_order_detail", "get_orders", "set_menu", "plan_update"]);   // set_menu: a value of set_cook's new_recipes
    // plan_update: a field of tell's answer (the meals update_plan takes), not an operation.
    const verb = /^(set|plan|save|import|place|ask|add|record|cancel|remember|get|list|answer|edit|move|skip|ack|search|write|remove|have)_[a-z_]+$/;
    for (const text of [guide, instructions])
      for (const [word] of text.matchAll(/\b[a-z]+_[a-z_]+\b/g))
        if (verb.test(word) && !notOurs.has(word)) expect(known.has(word), word).toBe(true);
  });

  it("the guide covers what the agent is asked to do", () => {
    expect(guide.startsWith("# Meal Planner")).toBe(true);
    for (const n of Object.keys(ROUTES)) expect(guide, n).toContain(n);
    for (const said of ["NEEDS_NAME", "get_reminder", "Order my", "sync_cart", "import_order_history", "record_order", "`messages`", "Never send a block", "ONE call",
      "Remove any, or say order", "`order_cart { app }` FIRST"]) expect(guide, said).toContain(said);
    for (const gone of ["answer_running_low", "STOCK_REPLIES", "taken_off", "fine for a week", "`group`"]) expect(guide, gone).not.toContain(gone);
    for (const n of Object.keys(ROUTES)) expect(operations.map((o) => o.name), n).toContain(n);
    expect(guide).toContain("every food or plan message from the family goes to tell");
  });

  it("the Butler hands nutrition to the planner: never says tracking is on, never offers another tracker (owner, 15 Dec)", () => {
    const g = guide.replace(/\s+/g, " ");
    for (const said of ["Anything else about tracking, a nutrition target or how much someone eats goes to `tell` as the family said it",
      "tracking is one switch for the whole family", "goes to `planner_set_tracking { on, who: the sender's name }`, never to `tell`: it plans nothing",
      "except one that only starts or stops nutrition tracking for the family, \"stop tracking\", \"track our food again\": `planner_set_tracking`", "at least N g",
      "never say tracking is on yourself", "never offer or build another tracker or app for it", "any number is a firm target", "no number: a need like any other"]) expect(g, said).toContain(said);
    for (const gone of ["an aim: dishes lean toward it", "give me nutrition info"]) expect(g, gone).not.toContain(gone);
    // Round 6: the same exception in tell's own text and in the setup skill, so no reader sends a tracking switch to tell.
    const tell = operations.find((o: { name: string }) => o.name === "tell") as { description: string; use: string };
    expect(tell.description).toContain("except a message that only starts or stops nutrition tracking for the family: that goes to set_tracking");
    expect(tell.use).toContain("except one that only starts or stops nutrition tracking for the family (set_tracking)");
    // Owner, 16 Dec: one family-level switch; set_tracking names no person.
    const st = operations.find((o: { name: string }) => o.name === "set_tracking") as { description: string; input: { properties: object; required: string[] } };
    expect([Object.keys(st.input.properties), st.input.required]).toEqual([["on", "who"], ["on"]]);
    expect(st.description).toContain("Starts or stops nutrition tracking for the family");
    const setupSkill = readFileSync(join(import.meta.dir, "..", "skills", "planner-setup", "instructions.md"), "utf8").replace(/\s+/g, " ");
    expect(setupSkill).toContain("except one that only starts or stops nutrition tracking for the family: `planner_set_tracking { on, who }`, which plans nothing");
    // Prompts stay generic (fix round I1): no live run's own numbers.
    for (const text of [guide, JSON.stringify(manifest)]) expect(text).not.toContain("75 g");
  });

  it("the operations' fields are the code's: each description and every call written in the skill name exactly those", () => {
    expect(Object.keys(FIELDS).sort()).toEqual([...OPERATION_NAMES].sort());
    /** The field names at the top level of the "{ ... }" that starts at `at`: nested lists and objects are not looked into. */
    const keysAt = (text: string, at: number): string[] => {
      let depth = 0, top = "";
      for (let i = at; i < text.length; i++) {
        const ch = text[i];
        if (ch === "{" || ch === "[" || ch === "(") { depth++; if (depth === 1) continue; }
        if (ch === "}" || ch === "]" || ch === ")") { depth--; if (depth === 0) break; }
        if (depth === 1) top += ch; else if (depth > 1 && top.slice(-1) !== " ") top += " ";
      }
      const words = top.replace(/"[^"]*"/g, " ").split(/[,;]/).map((part) => /^\s*(?:or\s+)?([a-z_]+)\??\s*(?::|$)/.exec(part)?.[1]).filter((w): w is string => !!w && w !== "null");
      return words.flatMap((w) => (w === "date" && /date and slot/.test(top) ? ["date", "slot"] : [w]));
    };
    for (const o of operations) {
      const at = o.description.indexOf("{");
      const keys = keysAt(o.description, at);
      expect(new Set(keys), o.name).toEqual(new Set(FIELDS[o.name].fields));
    }
    for (const [, op, rest] of guide.matchAll(/`([a-z_]+) (\{[^`]*\})`/g)) {
      if (!FIELDS[op]) continue;
      for (const k of keysAt(rest, 0)) expect(FIELDS[op].fields, `${op} ${k} in the guide`).toContain(k);
    }
  });

  // Owner, 23 Nov: the test family's names and lines (the simulated runs' family) are in no text a model reads, so a model
  // copying an example cannot pass as having read the family. Tests may keep them; every model-facing string may not.
  it("no model-facing text names the test family or its lines", () => {
    const texts = [JSON.stringify(manifest), guide, PLAN_SYSTEM, READ_SYSTEM, SCORE_SYSTEM, NEWS_PROMPT, DELIVER_PROMPT, FESTIVAL_PROMPT("2026-11-30"),
      REMINDER_PROMPT("afternoon"), REMINDER_PROMPT("evening")];
    for (const t of texts) for (const word of [/shiva/i, /ankita/i, /agastya/i, /gowri/i, /lakshmi/i, /nut-free/i, /fasts thursday/i])
      expect(t, String(word)).not.toMatch(word);
  });
});

// Owner 2026-12-12: an order import carries only each order's date and ref, and each item's short name, the shop's product
// name (60 characters at most), pack, count and group: no images, no product ids. An old caller's are still accepted.
describe("an order import asks for no images or product ids", () => {
  const op = (manifest.agentInterface.operations as any[]).find((o) => o.name === "import_order_history");
  it("its description names neither", () => {
    expect(op.description).not.toContain("image");
    expect(op.description).not.toContain("product_id");
    expect(op.description).toContain("60 characters");
  });
  it("its input still takes them from an old caller, each marked to leave out", () => {
    const props = op.input.properties.orders.items.properties.items.items.properties;
    for (const k of ["image", "product_id"]) expect(props[k].description).toMatch(/^Leave out/);
  });
  it("the Grocery shop skill's past-orders job asks for neither", () => {
    const skill = readFileSync(join(import.meta.dir, "..", "skills", "grocery-shop", "instructions.md"), "utf8");
    const row = skill.split("\n").find((l) => l.startsWith("| Past orders"))!;
    expect(row).not.toContain("`image`");
    expect(row).not.toContain("product_id");
    expect(row).toContain("no images, no product ids");
    const job = skill.slice(skill.indexOf("**Past orders.**"), skill.indexOf("**Search.**"));
    expect(job).not.toContain("`image` is");
    expect(job).not.toContain("product_id");
    expect(job).toContain("no images or product ids");
  });
});

describe("Grocery shop skill", () => {
  const skill = readFileSync(join(import.meta.dir, "..", "skills", "grocery-shop", "instructions.md"), "utf8");
  it("is published, and its instructions name the jobs' outputs", () => {
    expect(manifest.publishedSkills.map((s: { id: string }) => s.id)).toContain("grocery-shop");
    for (const w of ["import_order_history", "sync_cart", "outside_lines", "Pay ₹", "show-payment-qr.sh", "api/internal/payments/preference", "\"payment\": true"]) expect(skill).toContain(w);
  });
  it("names no shop outside the five known apps: the tests' made-up shop never reaches the agent's texts", () => {
    expect(JSON.stringify(manifest.agentInterface.operations.find((o: { name: string }) => o.name === "set_shopping_apps"))).not.toMatch(/example ?greens/i);
    expect(guide).not.toMatch(/example ?greens/i);
  });
  // Live 11 Dec: the Butler said "<App> is connected" right after its own sign-in, before Flock had finished the shop profile.
  it("a shop whose profile is not ready is never called connected: Flock's sign-in reply says so, and the Flock Assistant says when it is", () => {
    const setupSkill = readFileSync(join(import.meta.dir, "..", "skills", "planner-setup", "instructions.md"), "utf8");
    // The planner's guide sends a read to read_orders now: the planner reads a shop's orders itself (shopReads.ts).
    for (const [name, text] of [["grocery-shop", skill], ["planner-setup", setupSkill]] as const) {
      const t = text.replace(/\s+/g, " ");
      expect(t, name).toContain("signed in but not connected yet");
      expect(t, name).toContain("finishing setting up <App> and will say when it's ready");
      expect(t, name).toContain("The Flock Assistant says \"<App> is connected.\" when");
      expect(t, name).toMatch(/set_shopping_apps/);
    }
  });
  // Live 11 Dec: asked to read a shop's past orders, the Butler handed it to a thread of itself that browsed the history in
  // one long turn and saved nothing. A site profile's orders are read by Flock's small background jobs.
  it("a shop profile's past orders are read through Flock's read-orders route, never browsed in the chat turn", () => {
    const setupSkill = readFileSync(join(import.meta.dir, "..", "skills", "planner-setup", "instructions.md"), "utf8");
    // The planner's guide sends a read to read_orders now: the planner reads a shop's orders itself (shopReads.ts).
    for (const [name, text] of [["grocery-shop", skill], ["planner-setup", setupSkill]] as const) {
      const t = text.replace(/\s+/g, " ");
      expect(t, name).toContain("POST /api/internal/grocery/read-orders");
      expect(t, name).toMatch(/never browse (its orders|them) yourself/);
      expect(t, name).toContain("hand");
      expect(t, name).toContain("`say` line");
      expect(t, name).toContain('state: "sign_in"');
    }
  });
  it("set_shopping_apps takes any app, not only five", () => {
    const d = operations.find((o) => o.name === "set_shopping_apps")!.description;
    expect(d).not.toContain("main: zepto | swiggy-instamart");
    expect(d).toContain("any grocery app");
  });
});

describe("the shops' orders are the planner's to read (shopReads.ts)", () => {
  const setup = readFileSync(join(import.meta.dir, "..", "skills", "planner-setup", "instructions.md"), "utf8").replace(/\s+/g, " ");
  it("the guide sends a read to read_orders and teaches no shop's way of reading", () => {
    const flat = guide.replace(/\s+/g, " ");
    for (const s of ["read_orders", "read_status", "never read orders yourself"]) expect(flat, s).toContain(s);
    for (const s of ["list_order_history", "get_order_detail", "view-order-history", "track-order", "get_orders", "read-orders"]) expect(flat, s).not.toContain(s);
  });
  it("shop_connected is Flock's alone", () => {
    expect(operations.find((o) => o.name === "shop_connected")!.description).toStartWith("Flock only");
  });
  it("a setup question never rides on a reply about other work", () => {
    expect(setup).toContain("Never add a setup question to a reply about other work; ask it on its own once that work is done.");
  });
});
