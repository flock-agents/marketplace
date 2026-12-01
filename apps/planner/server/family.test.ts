// The family profile as the agent writes it: people, the cook and the shopping apps (the slots and rules are the slot model's
// own tables: slotStore.test.ts).
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { commit, upsertSlot } from "./slotStore";
import { house } from "./db/schema";
import { NAMED_ONLY } from "./family";

describe("set_person", () => {
  it("set_person upserts by name and keeps the family's words", async () => {
    const { op, rows } = await boot();
    await op("set_person", { name: "Agastya", relationship: "son", group: "child", portions: "2 rotis, small rice" });
    await op("set_person", { name: "agastya", group: "child", allergies: "peanuts" });
    expect(rows("people")).toHaveLength(1);
    expect(rows("people")[0]).toMatchObject({ name: "Agastya", relationship: "son", portions: "2 rotis, small rice", allergies: "peanuts" });
  });

  it("answers with the person, stamped as the agent's write", async () => {
    const { op } = await boot();
    const res = await op("set_person", { name: " Meera ", group: "adult", diet: "vegetarian" });
    expect(res.person).toMatchObject({ name: "Meera", group: "adult", diet: "vegetarian", active: 1, updated_by: "agent:meal-agent" });
  });

  it("set_person refuses a group outside child/adult/elder", async () => {
    expect((await (await boot()).op("set_person", { name: "X", group: "teen" })).code).toBe("APP_REFUSED");
  });

  it("refuses a new person with no name, and a field that is not text; a new person with no group is an adult", async () => {
    const { op, rows } = await boot();
    expect((await op("set_person", { group: "adult" })).code).toBe("APP_REFUSED");
    expect((await op("set_person", { name: "  ", group: "adult" })).code).toBe("APP_REFUSED");
    expect((await op("set_person", { name: "Dad", group: "elder", portions: 2 })).code).toBe("APP_REFUSED");
    expect(rows("people")).toHaveLength(0);
    // Typed tools work before any setup read (owner, "Setup progress and early saves"): a label is a person too.
    expect((await op("set_person", { name: "Parents", usually_home: false })).person).toMatchObject({ name: "Parents", group: "adult" });
  });

  it("changes one field of a person already there without a group, and clears a field given as null", async () => {
    const { op, rows } = await boot();
    await op("set_person", { name: "Dad", group: "elder", dislikes: "brinjal", diet: "no sugar" });
    expect((await op("set_person", { name: "dad", dislikes: null, targets: "60 g protein" })).person).toMatchObject({ group: "elder", dislikes: null, targets: "60 g protein" });
    expect(rows("people")[0]).toMatchObject({ name: "Dad", diet: "no sugar", dislikes: null });
  });

  it("remove takes the person out of the family without deleting them; setting them again brings them back", async () => {
    const { op, owner, rows } = await boot();
    await op("set_person", { name: "Nani", group: "elder", portions: "1 roti" });
    await op("set_person", { name: "Meera", group: "adult" });
    expect((await op("set_person", { name: "nani", remove: true })).person.active).toBe(0);
    expect((await owner("GET", "/api/family")).body.people.map((p: any) => p.name)).toEqual(["Meera"]);
    await op("set_person", { name: "Nani" });
    expect(rows("people").find((p) => p.name === "Nani")).toMatchObject({ active: 1, portions: "1 roti" });
    expect((await op("set_person", { name: "Nobody", remove: true })).status).toBe(404);
  });
});

describe("the house", () => {
  // Owner, 23 Nov: a soft wish is kept some times a week; a hard rule (allergy, veg, avoid, a fast, "no sugar") every time.
  it("set_cook fills the one house row", async () => {
    const { op, rows } = await boot();
    await op("set_cook", { name: "Lakshmi", days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], arrival: "07:30", makes_well: "dosa, sambar" });
    await op("set_cook", { name: "Lakshmi", note: "off on festival days" });
    const h = rows("house"); expect(h).toHaveLength(1);
    expect(h[0].cook_arrival).toBe("07:30");
    expect(h[0]).toMatchObject({ cook_name: "Lakshmi", cook_makes_well: "dosa, sambar", cook_note: "off on festival days" });
    expect(JSON.parse(h[0].cook_days)).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  });

  it("set_cook takes visits as arrival (sim runs 9-11: every 7:30 correction sent as visits was lost)", async () => {
    const { op, rows } = await boot();
    await op("set_cook", { name: "Lakshmi", days: ["Mon"], arrival: "07:00" });
    const r = await op("set_cook", { name: "Lakshmi", visits: [{ at: "07:30", meals: ["Breakfast", "Lunch"] }, { at: "18:00", meals: ["Dinner"] }] });
    expect(r.code).toBeUndefined();
    expect(JSON.parse(rows("house")[0].cook_arrival)[0].at).toBe("07:30");
  });

  it("set_cook refuses an arrival that is not HH:MM", async () => {
    const { op, rows } = await boot();
    for (const arrival of ["7.30am", "7:30", "24:00", "07:60", 730, undefined])
      expect((await op("set_cook", { name: "Lakshmi", days: ["Mon"], arrival })).code).toBe("APP_REFUSED");
    expect(rows("house").every((h) => h.cook_name === null)).toBe(true);
  });

  it("set_cook takes a cook who comes twice a day, each visit with the meals it makes; one visit stays a plain time", async () => {
    const { op, rows, owner, kit } = await boot();
    // The meals a visit makes are the house's slots (the main ones until any is saved).
    commit(kit.db, kit.emitChange, (tx, ch) => [["Breakfast", 10], ["Agastya's tiffin", 20], ["Lunch", 30], ["Dinner", 50]]
      .forEach(([name, order]) => upsertSlot(tx, { name: name as string, kind: name === "Agastya's tiffin" ? "custom" : "main", order: order as number }, "app", ch)));
    const twice = await op("set_cook", { name: "Lakshmi", days: ["Mon"], arrival: [{ at: "16:30", meals: ["dinner"] }, { at: "06:00", meals: ["Breakfast", "Lunch", "agastya's tiffin"] }] });
    // Earliest first, the meals by their own names; cook_arrival stays the first visit for whoever reads one time.
    expect(twice.house).toMatchObject({ cook_arrival: "06:00", cook_visits: [{ at: "06:00", meals: ["Breakfast", "Lunch", "Agastya's tiffin"] }, { at: "16:30", meals: ["Dinner"] }] });
    expect((await owner("GET", "/api/family")).body.house.cook_visits).toHaveLength(2);
    // Times alone are visits too; another field leaves them as they are.
    expect((await op("set_cook", { name: "Lakshmi", arrival: ["06:00", "16:30"] })).house.cook_visits).toEqual([{ at: "06:00" }, { at: "16:30" }]);
    expect((await op("set_cook", { name: "Lakshmi", note: "off on festival days" })).house.cook_visits).toEqual([{ at: "06:00" }, { at: "16:30" }]);
    // One visit without meals is kept as the plain time, the shape every earlier row has.
    expect((await op("set_cook", { name: "Lakshmi", arrival: ["07:30"] })).house).toMatchObject({ cook_arrival: "07:30", cook_visits: [{ at: "07:30" }] });
    expect(rows("house")[0].cook_arrival).toBe("07:30");
    for (const arrival of [["6:00", "16:30"], "06:00 and 16:30", ["06:00", "06:00"], [{ at: "06:00", meals: ["Brunch"] }], [{ at: "06:00", meals: "Breakfast" }], [{ meals: ["Dinner"] }]])
      expect((await op("set_cook", { name: "Lakshmi", arrival })).code, JSON.stringify(arrival)).toBe("APP_REFUSED");
    expect((await op("set_cook", { name: "Lakshmi", arrival: "6:00 and 16:30" })).error).toContain('[{ at: "06:00", meals: ["Breakfast", "Lunch"] }');
    expect(rows("house")[0].cook_arrival).toBe("07:30");
  });

  it("set_cook refuses a missing name and a day that is not a weekday; it reads weekdays however they are written", async () => {
    const { op } = await boot();
    expect((await op("set_cook", { days: ["Mon"], arrival: "07:30" })).code).toBe("APP_REFUSED");
    expect((await op("set_cook", { name: "Lakshmi", days: ["Someday"], arrival: "07:30" })).code).toBe("APP_REFUSED");
    expect((await op("set_cook", { name: "Lakshmi", days: ["Monthly"], arrival: "07:30" })).code).toBe("APP_REFUSED");
    expect((await op("set_cook", { name: "Lakshmi", days: "Mon", arrival: "07:30" })).code).toBe("APP_REFUSED");
    const { house } = await op("set_cook", { name: "Lakshmi", days: ["monday", "TUES", "Wednesday"], arrival: "07:30", note: "off on festival days" });
    expect(house).toMatchObject({ cook_name: "Lakshmi", cook_days: ["Mon", "Tue", "Wed"], cook_note: "off on festival days" });
  });

  it("a cook setup saved without a name or times is shown and edited as she is: nameless, her untimed visits kept (F5 follow-on)", async () => {
    const { op, owner, rows, kit } = await boot();
    await op("set_cook", { name: "Lakshmi", days: ["Mon"], arrival: "07:30" });
    // As apply_setup saves a cook the family never named, whose visits were said by their meals.
    kit.db.update(house).set({ cook_name: null, cook_days: JSON.stringify(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]),
      cook_arrival: JSON.stringify([{ meals: ["Breakfast", "Lunch"] }, { meals: ["Dinner"] }]) }).run();
    // The Family page's cook form, as it sends a blank name and a blank arrival.
    const cook = async (body: object) => { const r = await owner("POST", "/api/family/cook", body); expect(r.status).toBe(200); return r.body.house; };
    expect(await cook({ name: "", days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], arrival: "", note: "off on festival days" }))
      .toMatchObject({ cook_name: null, cook_visits: [], cook_meal_visits: [["Breakfast", "Lunch"], ["Dinner"]], cook_note: "off on festival days" });
    // No name sent leaves her nameless; times typed replace the visits; an empty arrival clears the times.
    expect(await cook({ arrival: ["07:00", "18:00"] })).toMatchObject({ cook_name: null, cook_visits: [{ at: "07:00" }, { at: "18:00" }], cook_meal_visits: [] });
    expect(await cook({ arrival: [] })).toMatchObject({ cook_name: null, cook_arrival: null, cook_visits: [] });
    expect(rows("house")[0].cook_days).toBe(JSON.stringify(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]));
    // Named later: her name. A new cook still needs one (the test above).
    expect((await cook({ name: "Lakshmi" })).cook_name).toBe("Lakshmi");
  });

  // The interview runner (3.4.0): each setup answer saves only the rules it said, and the rules are read back from `said`.
  it("set_shopping_apps saves main and fallback as settings and the connected apps exactly as given; names or ids", async () => {
    const k = await boot();
    const heard: string[] = [];
    k.kit.ctx.events.subscribe((e) => { if (e.table === "_settings") heard.push(`${e.id} by ${e.by}`); });
    const r = await k.op("set_shopping_apps", { main: "Zepto", fallback: "BigBasket", connected: ["Blinkit", "amazon fresh"] });
    expect(r).toMatchObject({ main: "zepto", fallback: "bigbasket", order_without_asking: false });
    expect(r.connected).toEqual(["zomato-blinkit", "amazon"]);   // only what the call says: choosing an app is not signing in to it
    expect((await k.owner("GET", "/api/_app")).body.settings).toMatchObject({ grocery_app: "zepto", fallback_app: "bigbasket", order_without_asking: false });
    // The pages hear of the settings as of any setting, stamped as the agent's.
    expect(heard.sort()).toEqual(["fallback_app by agent:meal-agent", "grocery_app by agent:meal-agent"]);
    expect((await k.owner("GET", "/api/family")).body).toMatchObject({ shopping: { main: "zepto", fallback: "bigbasket" }, house: { connected_apps: ["zomato-blinkit", "amazon"] } });
    // The live case: a main app and a fallback, neither signed in to yet.
    const none = await k.op("set_shopping_apps", { main: "zepto", fallback: "swiggy-instamart", connected: [] });
    expect(none).toMatchObject({ main: "zepto", fallback: "swiggy-instamart", connected: [], house: { connected_apps: [] } });
    // Naming an app only saves it: the answer says so, and that a sign-in waits for the one offer's yes.
    expect(none.next).toBe(NAMED_ONLY);
    expect(none.next).toContain("start a sign-in only on that yes");
    expect((await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["zepto"] })).next).toBeUndefined();
    expect((await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: [] })).fallback).toBeNull();
    expect((await k.owner("GET", "/api/_app")).body.settings.fallback_app).toBe("none");
    expect((await k.op("set_shopping_apps", { main: "dmart", fallback: null, connected: [] })).error).toContain("zepto");
    expect((await k.op("set_shopping_apps", { main: "zepto", fallback: "zepto", connected: [] })).code).toBe("APP_REFUSED");
    expect((await k.op("set_shopping_apps", { main: "zepto", fallback: null, connected: ["dmart"] })).code).toBe("APP_REFUSED");
    expect((await k.op("set_shopping_apps", { main: "zepto", fallback: null })).code).toBe("APP_REFUSED");
    // A refused call changes nothing.
    expect((await k.owner("GET", "/api/_app")).body.settings.grocery_app).toBe("zepto");
  });

  it("set_cook holds what the cook does not make, the cook's time and whether they try new recipes; only what is sent changes", async () => {
    const { op } = await boot();
    expect((await op("set_cook", { name: "Lakshmi", wont_make: "non-veg" })).code).toBe("APP_REFUSED");   // a first cook needs days and arrival
    await op("set_cook", { name: "Lakshmi", days: ["Mon", "Tue"], arrival: "07:30", makes_well: "dosa" });
    const { house } = await op("set_cook", { name: "Lakshmi", wont_make: "non-veg, baking", time_limit: "leaves at 9 for the next house: a dish or two in the morning", new_recipes: "set_menu" });
    expect(house).toMatchObject({ cook_name: "Lakshmi", cook_days: ["Mon", "Tue"], cook_arrival: "07:30", cook_makes_well: "dosa", cook_wont_make: "non-veg, baking",
      cook_time_limit: "leaves at 9 for the next house: a dish or two in the morning", cook_new_recipes: "set_menu" });
    expect((await op("set_cook", { name: "Lakshmi", new_recipes: "maybe" })).error).toContain("open, set_menu");
    expect((await op("set_cook", { name: "Lakshmi", new_recipes: null })).house.cook_new_recipes).toBeNull();
  });

  it("an operation names its fields when it is sent one it does not take, or misses one it needs", async () => {
    const { op, rows } = await boot();
    const r = await op("set_cook", { name: "Lakshmi", days: ["Mon"], arrival: "07:30", specialty: "dosa" });
    expect(r.code).toBe("APP_REFUSED");
    expect(r.error).toBe("set_cook does not take specialty. Its fields: name, days, arrival, makes_well, wont_make, time_limit, new_recipes, note. Send it again with those only.");
    expect((await op("set_cook", { name: "Lakshmi", days: ["Mon"], arrival: "07:30", make_well: "dosa" })).error).toContain("(did you mean makes_well?)");
    expect(rows("house").every((h) => h.cook_name === null)).toBe(true);
    const dish = await op("get_dish", { dish: "Dal", slot: "Lunch" });
    expect(dish.error).toBe("get_dish does not take slot. Its fields: dish. Send it again with those only.");
    expect((await op("set_person", { group: "adult" })).error).toContain("set_person needs name.");
  });

  it("an operation the app does not have is answered with the closest one and its fields", async () => {
    const { unknownOperation } = await import("./agentOps");
    expect(unknownOperation("save_person").error).toBe(`save_person is not an operation of this app. Did you mean set_person? Its fields: name, relationship, group, portions, diet, allergies, dislikes, targets, usually_home, home, label, note, remove. The operations: ${Object.keys((await import("./agentOps")).FIELDS).join(", ")}.`);
    expect(unknownOperation("add_cook").error).toContain("Did you mean set_cook?");
    // The old plan operations are gone (the slot model): an agent that still calls one is pointed at make_plan.
    // "plan" is the setup's first plan now (update.ts), an operation of its own.
    expect(unknownOperation("plan_week").error).toMatch(/Did you mean (make_)?plan\?/);
    expect(unknownOperation("zzzz").error).not.toContain("Did you mean");
  });

  it("a Butler tool name (planner_plan) points at its operation (plan)", async () => {
    const { unknownOperation } = await import("./agentOps");
    expect(unknownOperation("planner_plan").error).toContain("Did you mean plan? Its fields: from, days.");
    expect(unknownOperation("planner_set_slot_day").error).toContain("Did you mean set_slot_day?");
    expect(unknownOperation("planner_save_person").error).toContain("Did you mean set_person?");
  });

  it("on an install paired with Flock the settings are written with the app's own token", async () => {
    const { op, owner } = await boot({ token: "app-secret" });
    // The kit's settings route refuses a caller without the token; the operation holds it.
    expect((await owner("PATCH", "/api/_app/settings", { grocery_app: "bigbasket" })).status).toBe(401);
    expect((await op("set_shopping_apps", { main: "Blinkit", fallback: null, connected: [] })).main).toBe("zomato-blinkit");
    expect((await owner("GET", "/api/family")).body.shopping.main).toBe("zomato-blinkit");
  });

  it("GET /api/family gives the people at home, the house with its lists read, and the shopping apps", async () => {
    const { op, owner, rows } = await boot();
    expect((await owner("GET", "/api/family")).body).toMatchObject({ people: [], house: { cook_days: [], cook_name: null, connected_apps: [], history_synced: {} },
      shopping: { main: "zepto", fallback: null, connected: [], order_without_asking: false } });
    await op("set_person", { name: "Meera", group: "adult" });
    await op("set_cook", { name: "Lakshmi", days: ["Mon"], arrival: "07:30" });
    await owner("PATCH", "/api/_app/settings", { grocery_app: "bigbasket" });
    const { body } = await owner("GET", "/api/family");
    expect(body.people.map((p: any) => p.name)).toEqual(["Meera"]);
    expect(body.house).toMatchObject({ cook_name: "Lakshmi", cook_days: ["Mon"], cook_arrival: "07:30" });
    expect(body.shopping.main).toBe("bigbasket");
    expect(rows("house")).toHaveLength(1);
  });
});
