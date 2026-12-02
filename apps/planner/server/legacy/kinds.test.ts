// The dish-kinds catalog (kinds.ts over kinds.json): matching a family's words to an item, sub-kind or kind; where a new item
// may be suggested (decided 18); what an item contains with its tag families; what may be suggested to a family of some cuisines;
// and a slot's kinds and templates: checked against the catalog, stored on the slot, the library's kind fields and the house's
// cuisine profile.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { CATALOG, PREPS, bareDish, catalogContains, prepOf, catalogItem, catalogSub, checkMealShape, isItemsPart, isKindPart, isLinkedPart, matchDish, mealKinds, plannerTags, regionalDish, regionalIn, regionalMeaning, regionalWordOf, suggestable, suggestMeals, type MealKind,
  type MealTemplate, tierRank } from "./kinds";
import { BASE_TAGS } from "./db/constants";
import { commit, getLibraryDish, getSlot, upsertLibrary, upsertSlot } from "./slotStore";
import { getHouse, houseView } from "./family";
import { house } from "./db/schema";

describe("the catalog", () => {
  it("is whole: every item's sub-kind is one of its kind's, and every sub-kind has meals", () => {
    for (const k of CATALOG.kinds) {
      expect(k.subs.length).toBeGreaterThan(0);
      for (const it of k.items) expect(k.subs.map((s) => s.name)).toContain(it.sub);
      for (const s of k.subs) expect(s.meals.length).toBeGreaterThan(0);
    }
  });
});

// H7: a kind alias that is a word of an item's names names that family of items ("uthappam": the uttapams), never the kind's
// bare dish ("dosa" is Plain dosa). Where a kind has a bare dish, its own other names are words of that dish or of no item.
describe("the catalog's kind aliases (H7)", () => {
  const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)).join(" ")} `;
  const holds = (names: string[], a: string) => names.some((n) => words(n).includes(words(a)));
  it("no kind alias names a family of its items", () => {
    const offenders: string[] = [];
    for (const k of CATALOG.kinds) {
      if (!k.bare) continue;
      const bares = new Set([k.bare, ...k.subs.map((s) => s.bare).filter((x): x is string => !!x)]);
      const namesOf = (it: (typeof k.items)[number]) => [it.name, ...(it.aka ?? [])];
      for (const a of k.aka) {
        if (k.items.some((it) => bares.has(it.name) && holds(namesOf(it), a))) continue;
        const fam = k.items.filter((it) => !bares.has(it.name) && holds(namesOf(it), a));
        if (fam.length) offenders.push(`${k.name}: "${a}" names ${fam.map((it) => it.name).join(", ")}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("matchDish", () => {
  it("an item first, by its name or other names, as said or as a singular", () => {
    expect(matchDish("Aloo gobi")).toEqual({ kind: "Sabzi", sub: "Sabzi", item: "Aloo gobi", by: "item" });
    expect(matchDish("rajma chawal")).toMatchObject({ kind: "Dal", sub: "Rajma/Chole", item: "Rajma" });
    expect(matchDish("Maacher jhol")).toMatchObject({ kind: "Fish & seafood", item: "Macher jhol" });
    expect(matchDish("idlis")).toMatchObject({ kind: "Idli", item: "Idli" });
  });
  it("then a sub-kind, by either half of its name or another name of it", () => {
    expect(matchDish("poriyal")).toEqual({ kind: "Sabzi", sub: "Poriyal/Thoran", item: null, by: "sub" });
    expect(matchDish("Thoran")).toMatchObject({ kind: "Sabzi", sub: "Poriyal/Thoran" });
    expect(matchDish("pappu")).toMatchObject({ kind: "Dal", sub: "Pappu", by: "sub" });
    expect(matchDish("aamti")).toMatchObject({ kind: "Dal", sub: "Amti/Varan", by: "sub" });
    expect(matchDish("Sambar")).toMatchObject({ kind: "Rice curry", sub: "Sambar", by: "sub" });
  });
  it("then a kind", () => {
    expect(matchDish("Dosa")).toEqual({ kind: "Dosa", sub: null, item: null, by: "kind" });
    expect(matchDish("dosey")).toMatchObject({ kind: "Dosa", by: "kind" });
    // A dish family's name is its item's (H7): uthappam is an uttapam, never the Dosa kind's word.
    expect(matchDish("uthappam")).toMatchObject({ kind: "Dosa", item: "Plain uttapam", by: "item" });
  });
  it("leaves to the model words that name two places, and words it does not know", () => {
    expect(matchDish("shaak")).toBeNull();          // a dry and a gravy vegetable
    expect(matchDish("Bhindi")).toBeNull();         // a vegetable, not a dish name
    expect(matchDish("Boiled chicken")).toBeNull();
  });
});

describe("suggestMeals: where a NEW item may be suggested (decided 18)", () => {
  it("a sub-kind's meals, an item's own where it differs", () => {
    expect(suggestMeals({ kind: "Gravy" })).not.toContain("breakfast");
    expect(suggestMeals({ kind: "Gravy", item: "Vegetable stew" })).not.toContain("breakfast");
    expect(suggestMeals({ kind: "Rice curry", sub: "Sambar" })).toEqual(expect.arrayContaining(["breakfast", "lunch", "dinner"]));
    expect(suggestMeals({ kind: "Rice curry", sub: "Rasam" })).toEqual(["lunch", "dinner"]);
    expect(suggestMeals({ kind: "Khichdi", item: "Ven pongal" })).toContain("breakfast");
    expect(suggestMeals({ kind: "Khichdi", item: "Moong dal khichdi" })).not.toContain("breakfast");
    expect(suggestMeals({ kind: "Halwa", item: "Rava kesari" })).toContain("breakfast");
    expect(suggestMeals({ kind: "Halwa", item: "Gajar halwa" })).not.toContain("breakfast");
    expect(suggestMeals({ kind: "No such kind" })).toEqual([]);
  });
});

describe("catalogContains", () => {
  it("an item's tags with their families; null for a dish not in the catalog", () => {
    expect(catalogContains("Chicken curry")).toEqual(expect.arrayContaining(["chicken", "meat"]));
    expect(catalogContains("Macher jhol")).toEqual(expect.arrayContaining(["fish", "seafood"]));
    expect(catalogContains("Idli")).toEqual(["white_rice"]);
    expect(catalogContains("Grandma's special")).toBeNull();
  });
});

describe("plannerTags: an item's contents in the planner's tags (setup prefills them)", () => {
  it("meats are meat (mutton, pork and beef red meat too), seafood is the planner's fish, peanuts are nuts", () => {
    expect(plannerTags("Chicken curry")!.contains.sort()).toEqual(["chicken", "meat", "onion_garlic", "root_veg"]);
    expect(plannerTags("Prawn masala")!.contains).toEqual(expect.arrayContaining(["prawn", "fish"]));
    expect(plannerTags("Macher jhol")!.contains).toContain("fish");
    expect(plannerTags("Macher jhol")!.contains).not.toContain("seafood");
    expect(plannerTags("Mutton curry")!.contains).toEqual(expect.arrayContaining(["mutton", "meat", "red_meat"]));
    expect(plannerTags("Lemon rice")!.contains.sort()).toEqual(["nuts", "peanut", "white_rice"]);
    expect(plannerTags("Grandma's special")).toBeNull();
  });
  it("answers every base tag: what an item does not list, it does not have", () => {
    const t = plannerTags("Idli")!;
    expect(t.contains).toEqual(["white_rice"]);
    for (const tag of BASE_TAGS) expect(t.read).toContain(tag);
  });
});

describe("catalogSub", () => {
  it("a kind's sub-kind by either half of its name or another name; null when it is not that kind's", () => {
    expect(catalogSub("Sabzi", "thoran")).toBe("Poriyal/Thoran");
    expect(catalogSub("Rice curry", "Sambar")).toBe("Sambar");
    expect(catalogSub("Dal", "Sambar")).toBeNull();
    expect(catalogSub("No such kind", "Sambar")).toBeNull();
  });
});

describe("suggestable", () => {
  it("suggest items of the kind or sub-kind; a regional one only to a family of its cuisine; nothing for a staple", () => {
    const names = (xs: { name: string }[]) => xs.map((x) => x.name);
    expect(names(suggestable("Idli"))).toContain("Ragi idli");
    expect(names(suggestable("Idli"))).not.toContain("Thatte idli");   // recognised only
    expect(suggestable("Roti")).toEqual([]);
    expect(names(suggestable("Fish & seafood", { sub: "Fish curry" }))).not.toContain("Macher jhol");
    expect(names(suggestable("Fish & seafood", { sub: "Fish curry", cuisines: ["bengal"] }))).toContain("Macher jhol");
    expect(suggestable("Dal", { sub: "Pappu" }).every((i) => i.sub === "Pappu")).toBe(true);
  });
  it("how common (owner, 28 Nov): a rare vegetable is never suggested, a dish a young child does not eat never at a child's meal", () => {
    const names = (xs: { name: string }[]) => xs.map((x) => x.name);
    for (const rare of ["Tinda sabzi", "Kundru sabzi", "Suran sabzi", "Parwal sabzi", "Arbi sabzi", "Karela sabzi"]) expect(names(suggestable("Sabzi")), rare).not.toContain(rare);
    expect(names(suggestable("Chicken", { cuisines: ["tamil"] }))).toContain("Chettinad chicken");
    expect(names(suggestable("Chicken", { cuisines: ["tamil"], child: true }))).not.toContain("Chettinad chicken");
    expect(tierRank(catalogItem("Aloo gobi")!.item)).toBeLessThan(tierRank(catalogItem("Turai sabzi")!.item));
  });
});

describe("checkMealShape", () => {
  const ctx = { slot: "Lunch", slots: ["Breakfast", "Lunch", "Dinner"] };
  it("templates of kinds, sub-kinds and the family's fixed dishes", () => {
    const t: MealTemplate[] = [
      { parts: [{ kind: "Rice" }, { kind: "Rice curry", sub: "Sambar" }, { kind: "Rice curry", sub: "Rasam" }, { kind: "sabzi", sub: "Poriyal/Thoran" }, { kind: "Curd" }] },
      { parts: [{ kind: "Rice" }, { kind: "Rice curry", sub: "Rasam" }, { kind: "Curd" }], share: "1/week", said: "rasam rice once a week" },
      { parts: [{ kind: "Appam" }, { items: ["Vegetable stew"] }], days: ["Sat", "Sun"] },
    ];
    expect(checkMealShape(t, ctx)).toEqual([]);
  });
  it("names what is wrong", () => {
    expect(checkMealShape([{ parts: [{ kind: "Rice curry", sub: "Pappu" }] }], ctx)).toEqual(["template 1: Pappu is not a sub-kind of Rice curry"]);
    expect(checkMealShape([{ parts: [] }, { parts: [{ items: [] }] }, { parts: [{ kind: "Rice" }], share: "often" as never }], ctx)).toEqual([
      "template 1: has no parts", "template 2: a part of items needs their dishes' names",
      "template 3: share often is not usually, sometimes, rarely, daily, fortnightly, monthly or \"<n>/week\""]);
  });
  it("a kind part may carry the family's words and a dish of that kind", () => {
    expect(checkMealShape([{ parts: [{ kind: "Dosa", dish: "Plain dosa", words: "dosa" }] }], ctx)).toEqual([]);
    expect(checkMealShape([{ parts: [{ kind: "Dosa", dish: "Rava upma" }] }], ctx).join("; ")).toContain("Rava upma is not a Dosa");
  });
  it("a linked part names another meal of the house, never its own", () => {
    const c = { slot: "Agastya's lunch box", slots: ["Breakfast", "Lunch", "Dinner", "Agastya's lunch box"] };
    expect(checkMealShape([{ parts: [{ from: "Lunch", kind: "Sabzi" }] }], c)).toEqual([]);
    expect(checkMealShape([{ parts: [{ from: "Snack" }] }], c).join("; ")).toContain("Snack is not a meal");
    expect(checkMealShape([{ parts: [{ from: "Agastya's lunch box" }] }], c).join("; ")).toContain("links to itself");
  });
  it("a whole-plate link is the template's only part", () => {
    expect(checkMealShape([{ parts: [{ from: "Breakfast" }, { items: ["Fruit"] }] }], ctx).join("; ")).toContain("whole plate");
    expect(checkMealShape([{ parts: [{ from: "Breakfast" }] }], ctx)).toEqual([]);
  });
  it("a kind no catalog has is the family's own kind; a sub-kind must be the kind's", () => {
    expect(checkMealShape([{ parts: [{ kind: "Pancakes" }] }], ctx)).toEqual([]);
    expect(checkMealShape([{ parts: [{ kind: "Sabzi", sub: "Sambar" }] }], ctx).length).toBe(1);
  });
  it("the part guards tell the three shapes apart", () => {
    expect([isKindPart({ kind: "Rice" }), isItemsPart({ items: ["x"] }), isLinkedPart({ from: "Lunch", kind: "Sabzi" }), isKindPart({ from: "Lunch", kind: "Sabzi" })]).toEqual([true, true, true, false]);
  });
});

describe("mealKinds", () => {
  it("the kinds a meal has are those its templates name", () => {
    expect(mealKinds([{ parts: [{ kind: "Rice" }, { kind: "Rice curry", sub: "Sambar" }, { from: "Lunch", kind: "Sabzi" }] }]))
      .toEqual([{ name: "Rice", staple: true }, { name: "Rice curry", subs: ["Sambar"] }]);
    expect(mealKinds([{ parts: [{ kind: "Pancakes" }] }, { parts: [{ kind: "Rice curry", sub: "Sambar" }] }, { parts: [{ kind: "Rice curry", sub: "Rasam" }, { items: ["Fruit"] }] }]))
      .toEqual([{ name: "Pancakes", own: true }, { name: "Rice curry", subs: ["Sambar", "Rasam"] }]);
  });
});

describe("stored", () => {
  it("a slot's templates; a wrong shape is refused and nothing changes", async () => {
    const { kit } = await boot();
    const templates: MealTemplate[] = [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }, { parts: [{ kind: "Roti" }, { kind: "Dal" }, { kind: "Sabzi" }], share: "2/week", said: "dal twice a week" }];
    commit(kit.db, kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates }, "app", ch));
    expect(getSlot(kit.db, "Dinner")).toMatchObject({ templates });
    expect(() => commit(kit.db, kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Dinner", templates: [{ parts: [{ kind: "Rice", sub: "Pappu" }] }] }, "app", ch)))
      .toThrow("Dinner: template 1: Pappu is not a sub-kind of Rice");
    expect(getSlot(kit.db, "Dinner")!.templates).toEqual(templates);
    // A slot from before keeps null: not read yet.
    commit(kit.db, kit.emitChange, (tx, ch) => upsertSlot(tx, { name: "Lunch", kind: "main", order: 30 }, "app", ch));
    expect(getSlot(kit.db, "Lunch")).toMatchObject({ templates: null });
  });

  it("a library dish's kind, sub-kind and catalog item; the house's cuisine profile", async () => {
    const { kit } = await boot();
    commit(kit.db, kit.emitChange, (tx, ch) => {
      upsertLibrary(tx, { name: "Beans poriyal", slot: "Lunch", kind: "Sabzi", sub: "Poriyal/Thoran", catalog_item: "Beans poriyal" }, "app", ch);
      upsertLibrary(tx, { name: "Boiled chicken", slot: "Breakfast", kind: "Boiled chicken" }, "app", ch);
      upsertLibrary(tx, { name: "Paati's kuzhambu", slot: "Lunch" }, "app", ch);
    });
    expect(getLibraryDish(kit.db, "beans poriyal", "Lunch")).toMatchObject({ kind: "Sabzi", sub: "Poriyal/Thoran", catalog_item: "Beans poriyal" });
    expect(getLibraryDish(kit.db, "Boiled chicken", "Breakfast")).toMatchObject({ kind: "Boiled chicken", sub: null, catalog_item: null });
    expect(getLibraryDish(kit.db, "Paati's kuzhambu", "Lunch")).toMatchObject({ kind: null, sub: null, catalog_item: null });

    expect(houseView(getHouse(kit.db)).cuisines).toBeNull();
    kit.db.update(house).set({ cuisines: JSON.stringify(["tamil", "south"]) }).run();
    expect(houseView(getHouse(kit.db)).cuisines).toEqual(["tamil", "south"]);
  });
});

describe("usal (decided 16, 18)", () => {
  it("bare usal is the Rajma/Chole sub-kind of Dal; usal pav stays a Misal", async () => {
    const { matchDish } = await import("./kinds");
    expect(matchDish("Usal")).toMatchObject({ kind: "Dal", sub: "Rajma/Chole" });
    expect(matchDish("Usal pav")).toMatchObject({ kind: "Pav meal", sub: "Misal" });
  });
});

// Owner, 26 Nov (decided 20): "curry means dry sabji even in Tamil Nadu and generally South India: it's actually kari";
// "pachadi" is a chutney in Andhra and Telangana but a curd dish (raita-like) in Kerala and Tamil Nadu.
describe("regional words (decided 20)", () => {
  const curry = regionalWordOf("curry")!, pachadi = regionalWordOf("pachadi")!;
  const at = (w: typeof curry, cs: string[]) => { const m = regionalMeaning(w, cs); return m ? [m.kind, m.sub] : null; };
  it("are never matched plainly: the word alone is no kind until the family's region says which", () => {
    expect(matchDish("curry")).toBeNull();
    expect(matchDish("pachadi")).toBeNull();
    expect(regionalWordOf("a kura")?.word).toBe("curry");
    expect(regionalWordOf("kari")?.word).toBe("curry");
    expect(regionalWordOf("sabzi")).toBeNull();
  });
  it("curry: a dry vegetable dish in South India (a vepudu in Andhra, a poriyal or thoran in Tamil Nadu, Kerala, Karnataka); a gravy elsewhere", () => {
    expect(at(curry, ["tamil", "south"])).toEqual(["Sabzi", "Poriyal/Thoran"]);
    expect(at(curry, ["kerala"])).toEqual(["Sabzi", "Poriyal/Thoran"]);
    expect(at(curry, ["andhra", "south"])).toEqual(["Sabzi", "Vepudu"]);
    expect(at(curry, ["south"])).toEqual(["Sabzi", "Poriyal/Thoran"]);
    expect(at(curry, ["punjab", "north"])).toEqual(["Gravy", "Curry"]);
    expect(at(curry, ["bengal", "east"])).toEqual(["Gravy", "Curry"]);
  });
  it("pachadi: a chutney in Andhra, Telangana and Karnataka; a curd dish in Kerala and Tamil Nadu", () => {
    expect(at(pachadi, ["andhra", "south"])).toEqual(["Chutney", null]);
    expect(at(pachadi, ["karnataka"])).toEqual(["Chutney", null]);
    expect(at(pachadi, ["tamil", "south"])).toEqual(["Raita", null]);
    expect(at(pachadi, ["kerala"])).toEqual(["Raita", null]);
  });
  it("a region that is not clear (none, South India alone for pachadi, or two regions that disagree) settles nothing", () => {
    expect(at(curry, [])).toBeNull();
    expect(at(pachadi, ["south"])).toBeNull();
    expect(at(curry, ["tamil", "andhra", "south"])).toBeNull();
  });
  it("a dish named with one is placed by its vegetable and the word's meaning; a dish of another kind is not", () => {
    const place = (name: string, cs: string[]) => { const r = regionalIn(name)!; const m = regionalMeaning(r.word, cs); return m ? regionalDish(r.base, m) : null; };
    expect(place("Dondakaya curry", ["andhra"])).toMatchObject({ kind: "Sabzi", sub: "Vepudu" });
    expect(place("Beans curry", ["tamil"])).toMatchObject({ kind: "Sabzi", sub: "Poriyal/Thoran" });
    expect(place("Tomato pachadi", ["andhra"])).toMatchObject({ kind: "Chutney" });
    expect(place("Cucumber pachadi", ["kerala"])).toMatchObject({ kind: "Raita" });
    expect(place("Aloo curry", ["north"])).toMatchObject({ kind: "Gravy", sub: "Curry" });
    expect(place("Paneer curry", ["tamil"])).toBeNull();
    expect(matchDish("Chicken curry")?.kind).toBe("Chicken");
  });
});

describe("bare words", () => {
  it("a bare dosa is Plain dosa; upma, sabzi, gravy and rice curry are categories", () => {
    expect(bareDish("Dosa")).toBe("Plain dosa");
    expect(bareDish("Upma")).toBeNull();
    expect(bareDish("Sabzi")).toBeNull();
    expect(bareDish("Gravy")).toBeNull();
    expect(bareDish("Rice curry")).toBeNull();
    expect(bareDish("Rice curry", "Sambar")).toBeNull();
  });
  it("the decided words each mean one dish", () => {
    expect(bareDish("Idli")).toBe("Idli");
    expect(bareDish("Paratha")).toBe("Plain paratha");
    expect(bareDish("Thepla")).toBe("Plain thepla");
    expect(bareDish("Puttu")).toBe("Rice puttu");
    expect(bareDish("Khichdi", "Pongal")).toBe("Ven pongal");
    expect(bareDish("Khichdi")).toBe("Moong dal khichdi");
    expect(bareDish("Pulao")).toBe("Vegetable pulao");
    expect(bareDish("Kheer")).toBe("Rice kheer");
    expect(bareDish("Rice curry", "Rasam")).toBe("Tomato rasam");
    expect(bareDish("Rice curry", "Kootu")).toBe("Mixed vegetable kootu");
    expect(bareDish("Porridge")).toBe("Rice kanji");
  });
  it("every other non-staple kind is a category, and an unknown kind has none", () => {
    for (const w of ["Poha", "Biryani", "Raita", "Salad", "Chutney", "Halwa", "Pasta", "Noodles", "Sandwich", "Toast", "Egg"]) expect(bareDish(w)).toBeNull();
    expect(bareDish("Rice curry", "Kadhi")).toBeNull();
    expect(bareDish("Dal")).toBeNull();
    expect(bareDish("Nonsense")).toBeNull();
  });
  it("every bare dish is an item of its own kind (and sub-kind)", () => {
    let seen = 0;
    for (const k of CATALOG.kinds) {
      if (k.bare) { seen++; expect(catalogItem(k.bare)!.kind.name).toBe(k.name); }
      for (const sb of k.subs) if (sb.bare) { seen++; const h = catalogItem(sb.bare)!; expect(h.kind.name).toBe(k.name); expect(h.item.sub).toBe(sb.name); }
    }
    expect(seen).toBeGreaterThan(10);
  });
  it("staples have no bare dish", () => {
    for (const k of CATALOG.kinds.filter((x) => x.staple)) { expect(k.bare).toBeNull(); for (const sb of k.subs) expect(sb.bare).toBeNull(); expect(bareDish(k.name)).toBeNull(); }
  });
  it("the new items exist and the plain paratha is its own dish, not Lachha's other name", () => {
    expect(catalogItem("Plain paratha")?.kind.name).toBe("Paratha");
    expect(catalogItem("Mixed vegetable kootu")?.item.sub).toBe("Kootu");
    expect(catalogItem("Rice kanji")?.kind.name).toBe("Porridge");
    expect(matchDish("plain paratha")).toMatchObject({ item: "Plain paratha" });
  });
});

describe("prep: what a dish needs the night before (design C6)", () => {
  it("the catalog marks the obvious dishes only, each with a known step", () => {
    expect(catalogItem("Rajma")!.item.prep).toBe("soak_overnight");
    expect(catalogItem("Idli")!.item.prep).toBe("ferment_overnight");
    expect(catalogItem("Tandoori chicken")!.item.prep).toBe("marinate");
    for (const instant of ["Rava idli", "Rava dosa", "Khaman dhokla", "Moong dal", "Poha"]) expect(catalogItem(instant)?.item.prep).toBeUndefined();
    for (const k of CATALOG.kinds) for (const it of k.items) if (it.prep) expect(PREPS).toContain(it.prep);
  });
  it("a library dish takes its own prep, else its catalog item's, else its exact name's", () => {
    expect(prepOf({ name: "Mom's beans", catalog_item: "Rajma" })).toBe("soak_overnight");
    expect(prepOf({ name: "Rajma" })).toBe("soak_overnight");
    expect(prepOf({ name: "Rajma", prep: "marinate" })).toBe("marinate");
    expect(prepOf({ name: "Aloo gobi", prep: "" })).toBeNull();
    expect(prepOf({ name: "Our special curry" })).toBeNull();
  });
});
