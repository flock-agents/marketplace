// What the agent reads to use the app: the manifest's operations and instructions, and the guide. Every operation declared
// has a handler, nothing of Meal Planner 2.0 is left in the text, and both stay short enough to be read whole.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { FIELDS, OPERATION_NAMES, ROUTES } from "./agentOps";
import { PLAN_SYSTEM } from "./core/plan";
import { READ_SYSTEM } from "./core/read";
import { factsSay, SEND_PLAN } from "./core/routes";
import { SEND_PLAN_RULE } from "./setupFocus";
import { FESTIVAL_PROMPT, NEWS_PROMPT, WEEK_PROMPT } from "./routines/weekly-plan";
import { REMINDER_PROMPT } from "./routines/reminders";
import { PREP_EARLIEST, PREP_LATEST } from "./reminderAsks";

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
const guide = readFileSync(join(import.meta.dir, "..", "skills", "planner", "instructions.md"), "utf8");
const instructions: string = manifest.agentInterface.instructions;
const operations: { name: string; description: string; input: { type: string; properties: Record<string, { description?: string }> } }[] = manifest.agentInterface.operations;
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
    const said: Record<string, string> = { "weekly-plan": "Starts once your first week of meals is planned",
      "evening-reminder": "Starts once you connect a grocery app or plan your first week", "evening-prep": "Starts once your first week of meals is planned",
      "order-clock": "Starts with your first order" };
    // The Flock that moves a routine's time by its `timeMoves`, reads `offer.tipSolo` and words `kept` itself (owner
    // 18 Dec: this planner never installs on an older Flock). Flock 0.32.0-beta.1 brought platform.jobs and agent-job.ended.
    // Flock 0.37.2-beta.23 gives an agent with no operation tools each operation's input, which the descriptions no longer say.
    expect(manifest.minFlockVersion).toBe("0.37.2-beta.23");
    expect(manifest.version).toBe("5.9.1-beta.2");
    // The planner is not customizable: every copy runs exactly this code, and Flock puts it back over any change.
    expect(manifest.customizable).toBe(false);
    expect(manifest.routines.map((r: { id: string }) => r.id).sort()).toEqual(Object.keys(said).sort());
    for (const r of manifest.routines) expect(r.startsWhen, r.id).toBe(said[r.id]);
  });

  it("each routine says how far Flock may move its time: the prep only within its evening window, the order clock never", () => {
    const moves = Object.fromEntries(manifest.routines.map((r: { id: string; timeMoves?: unknown }) => [r.id, r.timeMoves]));
    expect(moves).toEqual({ "weekly-plan": "free", "evening-reminder": "free", "evening-prep": { from: PREP_EARLIEST, to: PREP_LATEST }, "order-clock": "fixed" });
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

  it("every operation says what it does, and its input says what it takes: every tool goes with every chat, so a thing is said once", () => {
    for (const o of operations) {
      expect(typeof o.description === "string" && o.description.trim().length > 0, o.name).toBe(true);
      expect(o.input.type, o.name).toBe("object");
      // orders_page is only for the planner's own page jobs, whose brief it answers: it keeps its shape.
      if (o.name !== "orders_page") expect(o.description, o.name).not.toMatch(/\{ \w+\?[:,]|Answers \{/);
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
  it("tell, plan, update_plan and search_meal_options may run up to 15 minutes; every other operation keeps Flock's default", () => {
    for (const o of operations) expect((o as { timeoutMs?: number }).timeoutMs, o.name).toBe(["tell", "plan", "update_plan", "search_meal_options"].includes(o.name) ? 900000 : undefined);
  });

  it("no setupApply: each reply goes to tell; each help is only the reply's facts", () => {
    expect(manifest.setupApply).toBeUndefined();
    const { joiner: _joiner, ...ownerSetup } = manifest.agentInterface.setup;
    expect(ownerSetup).toEqual({ status: "status", skill: "planner-setup", update: "tell", tools: ["status", "tell", "plan", "set_tracking", "import_order_history", "set_shopping_apps", "set_reminder_time"] });
    // Open in setup (live replay 9 Dec): set_shopping_apps, so the apps named at the first question are saved and the connect
    // offer follows; set_reminder_time, because the morning message runs before the setup is done (a connected app, no plan yet)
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
    expect(manifest.version).toBe("5.9.1-beta.2");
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
    // 17 Dec (owner): who does the cooking is no longer asked; the hardest part of meals and the grocery apps lead the list.
    // 17 Dec (owner): the main app is never asked (the first app named; the one ordered from most once orders are read).
    // 18 Dec (owner): the batter and sprouts question is gone; the habit is learned from the 7 pm message or the orders.
    expect(ids.slice(0, 3)).toEqual(["pain", "apps", "familyBreakfast"]);
    for (const id of ["familyBreakfast", "familyLunch", "familyDinner"]) expect(setup.find((q) => q.id === id)!.multi, id).toBe(true);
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
    // The refill question goes only when there is something to show (refill.ts): its fallback is the question alone.
    expect(setup.find((q) => q.id === "orderFindings")!.fallback).toBe("Do you want me to remind you when things might be running out?");
  });

  // Lane B (2026-11-23): the cook's limits are not a setup question.
  it("no cook-limits question", () => {
    expect(setup.some((q) => q.id === "cookLimits")).toBe(false);
  });
  // 26 Nov (one meaning model, spec §6.1, §10): the meal questions are the contract's, in its order.
  const askedIds = (): string[] => [...new Set(setup.map((q) => q.id))];
  const first = (id: string) => setup.find((q) => q.id === id)!;
  it("the meal questions are the contract's, in its order", () => {
    // 17 Dec (owner): who cooks, the cook, her days off, who decides, who eats where and the children's food and box are not asked.
    expect(askedIds()).toEqual(["pain", "apps", "familyBreakfast", "familyLunch", "familyDinner",
      "subscriptions", "connectLater", "orderFindings", "final"]);
    for (const gone of ["differently", "ownDish", "special", "whoCooks", "cook", "otherDays", "roles", "lunchWhere", "childSame", "childMeals", "people", "cookingDays", "kidsBreakfast", "kidsLunch", "kidsDinner", "adultsBreakfast", "adultsLunch", "adultsDinner", "diet", "elders", "rules", "orderIn", "prepHabit"])
      expect(askedIds(), gone).not.toContain(gone);
    expect(first("pain").ask).toBe("What's the hardest part of meals for you? Or something else.");
  });

  it("each fact is the contract's, each help names what it fills, and every meal question is read in their words", () => {
    const fills: Record<string, string[]> = {
      familyBreakfast: ["pastWeek.breakfast:text"], familyLunch: ["pastWeek.lunch:text"],
      familyDinner: ["pastWeek.dinner:text"],
    };
    for (const [id, f] of Object.entries(fills)) for (const q of setup.filter((x) => x.id === id)) {
      expect(q.fills, id).toEqual(f);
      expect(targets(q), `${id} writes nothing: tell does`).toEqual([]);
      expect(q.help ?? "", id).toContain("in their words");
    }
    for (const id of ["familyBreakfast", "familyLunch", "familyDinner"]) expect(first(id).help, id).toContain("extra meal");
    for (const q of setup) expect(targets(q), `${q.id} writes no person`).not.toContain("set_person");
  });


  it("the approved wording, word for word", () => {
    expect(setup.some((q) => q.id === "cookTime")).toBe(false);
    // Owner, 17 Dec: what they usually eat, the last few days as examples, a voice note invited (asked as one question: setup.ts mealsAsk).
    for (const [id, meal] of [["familyBreakfast", "breakfast"], ["familyLunch", "lunch"], ["familyDinner", "dinner"]])
      expect(first(id).ask).toBe(`What do you usually eat for ${meal}? Recall what you had in the last few days too. A voice note works best.`);
    for (const q of setup) expect(`${q.ask} ${q.reask ?? ""}`, q.id).not.toMatch(/orders the groceries|buys the groceries/);
  });




  it("no setup question names the cook: who cooks and the cook's days are not asked (owner, 17 Dec)", () => {
    const namesCook = /\{\{cookName\}\}|\bcook\b|\b(she|her)\b/i;
    for (const q of setup) expect([q.ask, q.recall, q.reask, q.fallback].filter(Boolean).join(" "), q.id).not.toMatch(namesCook);
  });

  it("a recall carries what was heard and nothing else; {{children}} only where there are children", () => {
    const recalls = setup.filter((q) => q.recall !== undefined);
    expect(recalls.map((q) => q.id)).toEqual(["familyBreakfast", "familyLunch", "familyDinner"]);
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
  });

  it("each meal question asks what they usually eat, the last few days too, and invites a voice note", () => {
    for (const q of setup.filter((x) => /^family(Breakfast|Lunch|Dinner)$/.test(x.id))) {
      expect(q.ask).toContain("usually eat");
      expect(q.ask).toContain("A voice note works best.");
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
    expect(g).toContain('**A cart you list** is easier to answer numbered, one line per item: the family can say "take off 3".');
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
    // The planner's own grocery question is the one place naming the apps is the yes (owner, 17 Dec).
    expect(skill).toContain("naming the apps is their yes, so sign each in. Apps named any other time only save them; connecting them is then offered once, when the focus says");
    expect(skill).toContain("pass their answer to `planner_tell`");
    expect(skill).toContain("On a yes, connect it at once, here in this chat, in that same turn: no second yes.");
    expect(skill).toContain("Never ask who orders the groceries.");
    const shopping = operations.find((o) => o.name === "set_shopping_apps")!.description;
    expect(shopping).toContain("Naming an app only saves it: start no sign-in from this call; connecting is offered once, and starts at once on that yes, in the chat you are in.");
    // Spec 2026-11-29 A4: no "whoever orders connects in their own chat" anywhere (the staging run lost the yes that way).
    for (const text of [skill, shopping, guide, manifest.agentInterface.instructions]) for (const gone of ["their own chat", "someone else's ordering", "this person's account"]) expect(text, gone).not.toContain(gone);
    // A5: tell's message is sent first, word for word, then the Butler goes on.
    expect(skill).toContain("Its `message`, when there is one, is sent first, word for word, as its own");
    // Round 14 (owner, 19 Dec: "Let it say it's not possible"): still_short is one fact a person and target, said once, plainly,
    // never per day and never as progress.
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
    expect(operations.find((o) => o.name === "tell")!.description).toContain("A message (the first plan's answers, before then) is sent exactly as written, as its own message");
    expect(guide).toContain("Naming an app only saves it: connecting is offered once, and starts at once on that yes");
    // The offer itself stays one question, answered once: a no is final.
    expect(setup.find((q) => q.id === "connectLater")!.help).toContain("Asked once; a no is final.");
  });

  it("the Butler sends every tell message as written, answers its facts in its own words, asks tell about the plan in any chat, and never reads the planner's data", () => {
    const setupSkill = readFileSync(join(import.meta.dir, "..", "skills", "planner-setup", "instructions.md"), "utf8").replace(/\s+/g, " ");
    const g = guide.replace(/\s+/g, " ");
    expect(setupSkill).toContain("Whenever `planner_tell` answers with a `message`, send it in that turn, word for word, even when the turn is about something else.");
    expect(g).toContain("Send it in that turn, exactly as written, as its own message, even when the turn is about something else");
    // Owner, 21 Dec: plan questions go to the read-only get_plan.
    expect(g).toContain("**Reading:** the plan, a day, a week, the numbers or what is saved: `planner_get_plan`.");
    expect(g).toContain("Never write a table or read the planner's pages with `api` to answer about the plan");
    // Owner 19 Dec: after the first plan everything is dynamic: facts answered in the Butler's own words, as facts_say says.
    for (const text of [g, setupSkill]) expect(text).toContain("`facts_say`");
    expect(g).toContain("**Once the first plan is made, everything is yours to say:**");
    expect(setupSkill).toContain("Their OK: say the rest of the week is planned and send the Week page link from `week_link`; never list the days one by one.");
    // 5.7 (owner 20 Dec): no plan text of code's own after the first plan, so no view to copy anywhere.
    for (const text of [g, setupSkill, JSON.stringify(manifest)]) { expect(text).not.toContain("`view`"); expect(text).not.toContain("Stage 5.6.2's text"); }
    expect(g).not.toContain("api/_data");
    expect(setupSkill).not.toMatch(/who else eats/i);
  });

  it("the Butler gives nutrition numbers only as the facts give them (owner, 20 Dec)", () => {
    const g = guide.replace(/\s+/g, " ");
    expect(g).toContain("`nutrition` (each tracked person's day totals)");
    // Owner, 21 Dec: what the planner left out is a fact as it wrote it; code turns nothing into choices.
    expect(g).toContain("`left_out`: what the planner could not fit and why, with the day totals");
    expect(g).not.toContain("in_the_way");
    expect(g).toContain("Each plate and its numbers stay on the Week page.");
    expect(manifest.agentInterface.instructions).toContain("numbers only as the facts give them");
  });

  it("a yes orders only when it is clear that it is for the cart: said once, over every open question, and with order_cart", () => {
    const replies = guide.slice(guide.indexOf("## What the family replies"), guide.indexOf("## The cart and ordering"));
    expect(replies).toStartWith("## What the family replies\n\n**When it is not clear what a yes is for, nothing is ordered until they say.**");
    expect(replies).not.toMatch(/"order" or "yes"/);
    expect(operations.find((o) => o.name === "order_cart")!.description).toContain("When it is not clear what a yes was for, do not call this: ask what they meant.");
    // A question counts as asked only by its id, in the turn it was asked.
    for (const text of [guide, operations.find((o) => o.name === "question_asked")!.description]) expect(text).toMatch(/(in that same turn|in the turn you ask it)/);
  });

  it("no prompt says how or where a message is delivered: that is Flock's", () => {
    const setupSkill = readFileSync(join(import.meta.dir, "..", "skills", "planner-setup", "instructions.md"), "utf8");
    const prompts = [guide, setupSkill, JSON.stringify(operations), SEND_PLAN, factsSay({ numbers: true, short: true, leftOut: true }), SEND_PLAN_RULE];
    for (const text of prompts) expect(text).not.toMatch(/send_to|same in every chat|only `?---|Flock sends each part/i);
  });

  it("the instructions and the guide name only operations the app has", () => {
    const known = new Set<string>(OPERATION_NAMES);
    // Written like an operation (a verb, then "_"), and not one: the app's tables, and a tool of Zepto's own connection.
    const notOurs = new Set<string>([...manifest.tables, "get_payment_methods", "list_order_history", "get_order_detail", "get_orders", "set_menu"]);   // set_menu: a value of set_cook's new_recipes
    const verb = /^(set|plan|save|import|place|ask|add|record|cancel|remember|get|list|answer|edit|move|skip|ack|search|write|remove|have)_[a-z_]+$/;
    for (const text of [guide, instructions])
      for (const [word] of text.matchAll(/\b[a-z]+_[a-z_]+\b/g))
        if (verb.test(word) && !notOurs.has(word)) expect(known.has(word), word).toBe(true);
  });

  it("the guide covers what the agent is asked to do", () => {
    expect(guide.startsWith("# Meal Planner")).toBe(true);
    for (const n of Object.keys(ROUTES)) expect(guide, n).toContain(n);
    for (const said of ["NEEDS_NAME", "get_reminder", "Order my", "sync_cart", "import_order_history", "record_order", "`facts_say`", "every dish in them", "ONE call",
      "`order_cart { app }` FIRST"]) expect(guide, said).toContain(said);
    for (const gone of ["answer_running_low", "STOCK_REPLIES", "taken_off", "fine for a week", "`group`", "`messages`", "`said`", "Remove any, or say order"]) expect(guide, gone).not.toContain(gone);
    for (const n of Object.keys(ROUTES)) expect(operations.map((o) => o.name), n).toContain(n);
    expect(guide).toContain("- `planner_tell`: only what lasts.");
    for (const text of [guide, JSON.stringify(manifest)]) expect(text).not.toContain("plan_update");
  });

  it("the Butler hands nutrition to the planner: never says tracking is on, never offers another tracker (owner, 15 Dec)", () => {
    const g = guide.replace(/\s+/g, " ");
    for (const said of ["A daily number someone states goes to `planner_tell` as a `target`, with the number they said, never one you work out; a wish with no number is a `wish`.",
      "tracking is one switch for the whole family", "goes to `planner_set_tracking { on, who: the sender's name }`: it plans nothing",
      "never say tracking is on yourself", "never offer or build another tracker or app for it"]) expect(g, said).toContain(said);
    for (const gone of ["an aim: dishes lean toward it", "give me nutrition info"]) expect(g, gone).not.toContain(gone);
    // Round 6: the same exception in tell's own text and in the setup skill, so no reader sends a tracking switch to tell.
    const tell = operations.find((o: { name: string }) => o.name === "tell") as { description: string; use: string };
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

  it("the operations' fields are the code's: each input and every call written in the skill name exactly those", () => {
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
    for (const o of operations) expect(new Set(Object.keys(o.input.properties)), o.name).toEqual(new Set([...FIELDS[o.name].fields, ...(FIELDS[o.name].flock ?? [])]));
    for (const [, op, rest] of guide.matchAll(/`([a-z_]+) (\{[^`]*\})`/g)) {
      if (!FIELDS[op]) continue;
      for (const k of keysAt(rest, 0)) expect(FIELDS[op].fields, `${op} ${k} in the guide`).toContain(k);
    }
  });

  // Owner, 21 Dec: the app never says a line in the chat itself, and what these answer is facts, never text to send.
  it("the planner posts nothing in the chat itself; the daily message, an order and the settings answer facts", () => {
    expect(manifest.chat.say).toBeUndefined();
    for (const name of ["get_reminder", "order_cart", "set_reminder_time", "set_refill_reminders"])
      expect(operations.find((o) => o.name === name)!.description, name).not.toMatch(/word for word|as written|`said`|`messages?`|answers \{[^}]*\b(said|messages?)\b/i);
  });

  // Owner, 23 Nov: the test family's names and lines (the simulated runs' family) are in no text a model reads, so a model
  // copying an example cannot pass as having read the family. Tests may keep them; every model-facing string may not.
  it("no model-facing text names the test family or its lines", () => {
    const texts = [JSON.stringify(manifest), guide, PLAN_SYSTEM, READ_SYSTEM, NEWS_PROMPT, WEEK_PROMPT, FESTIVAL_PROMPT("2026-11-30"),
      REMINDER_PROMPT("morning"), REMINDER_PROMPT("prep")];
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
    for (const w of ["import_order_history", "sync_cart", "outside_lines", "Pay ₹", "payments guide"]) expect(skill).toContain(w);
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

// Fix round 5 (live 15 t9): "Change Tuesday dinner" was answered "what would you like instead?". Owner, 21 Dec: a meal named with
// no dish goes to update_plan and the Meal Planner picks; a meal with no day is the next one; only an unclear who or meal is asked.
describe("a change naming no dish", () => {
  it("the skill sends it to update_plan with its meals, never asking what instead; update_plan takes the request and the meals only", () => {
    const g = guide.replace(/\s+/g, " ");
    expect(g).toContain("A meal with no day said is the next one ahead, and only that one. A meal named with no dish is clear: the planner picks. When it is unclear who it is for, which meal, or whether it lasts, ask them first, one short question, then call the tool it needs.");
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    const op = manifest.agentInterface.operations.find((o: { name: string }) => o.name === "update_plan");
    expect(Object.keys(op.input.properties)).toEqual(["change", "meals"]);
    expect(op.input.required).toEqual(["change", "meals"]);
  });
});
