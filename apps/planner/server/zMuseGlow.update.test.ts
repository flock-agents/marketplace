// Live run muse-glow-2882 (29 Nov, planner 4.3.0; spec docs/2026-11-29-setup-order-spec.md, lane B). Shiva's household as
// Flock sent it from the waitlist: Shiva Shankar, "spouse", "kid" (6), "parents", and a cook ticked. His voice notes, word for
// word, through update with a fake model answering the one read as a good read writes it (planner 4.5: each is the read's
// judgement now, readPrompt.ts; code applies the change set). What a family wants, and what the run did instead:
//   B1 a correction to a meal replaces it ("we make either one of them plus one dry sabzi": the six-curry lunch stayed);
//   B2 "when the cook is off" keeps the cook (the run saved "No cook.");
//   B3 the waitlist's spouse / kid / parents are Ankita, Agastya and dad: one person each, never two (the run had ten people,
//      and "Ekam" from a garbled line);
//   B4 a question is asked once, during setup only at the confirm step (the run asked a dozen "You said '…'" questions, and
//      "Does kid carry a box to school" every time);
//   B5 "sambar, rasam, kootu, vatakuzhambu et cetera, and dal" is one of them on a plate, not all of them;
//   B6 "when he doesn't like what we made (upma, cabbage sabzi) we make something else for him" is his own dish on those days,
//      never "plan upma for him 2–3 times a week";
//   B7 a breakfast box that is the family's breakfast is no box of its own; its fruit and soaked almonds are saved.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { getHouse } from "./family";
import { listRules, listSlots } from "./slotStore";
import { asksOf, markAsked, type OpenAsk } from "./updateState";
import { namedPeople } from "./setup";
import type { ModelRequest, ModelResult } from "./model";
import { readSystem } from "./readPrompt";

const NOW = () => new Date(2026, 10, 29, 10, 0);
const HOUSEHOLD = {
  "household.people": [{ name: "Shiva Shankar", relation: "self", group: "adult" }, { name: "spouse", relation: "spouse", group: "adult" },
    { name: "kid", relation: "kid", group: "child", age: 6 }, { name: "parents", relation: "parents", group: "elder" }],
  "household.speaker": "Shiva Shankar",
  "household.help": [{ role: "cook", days: ["daily"] }],
};

// The family's replies (turns.txt m2, m4, m6, m10 and the lunch correction), word for word.
const M2 = "Yeah, so Ankita goes to office, she does not carry her lunch. Uh, I take whatever is prepared in the home as my own lunch, and, uh, Agasti also carries his own, uh, tiffin box. His lunch is little separate. He has a paratha and whatever the sabzi that we make for the lunch. He takes that in his, uh, tiffin box, and my dad eats in the house. And Ekam also lunch Yeah";
const BREAKFAST_BOX = "So for Agastya, he takes a tiffin box for both his breakfast and for lunch. But for breakfast, whatever we make for our own breakfast, he just takes that. So there's nothing extra. He just has, uh, one fruit and, uh, dry fruits which are soaked, like almonds which were soaked, that he takes along with, uh, whatever breakfast that we make for our house.";
const LUNCH = "I take whatever lunch that we make in our house, which is rice plus some South Indian, uh, sambar, rasam, kootu, vatakuzhambu, et cetera, and, uh, dal.";
const COOK_OFF = "When the cook is off, like, uh, typically Ankita cooks or we order from outside. So Sunday dinner is almost always, um, ordering outside.";
const LUNCH_FIX = "we dont make sambar rasam and kootu every day. we make either one of them. for our lunch it is rice. between sambar rasam kootu kolambu et cetera one liquid item and then one dry sabji";
const DISLIKE = "breakfast & dinner - Agastya typically eats what we have in our house. On some days when he doesn't like what we have made for adults (like upma or cabbage sabji for dinner, etc) we make something else for him. Like Pancakes for dinner, roti + milk + banana for dinner.";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NONE = { people: [], profiles: [], stays: [], cooks: [], plates: [], dated: [] };
const MAINS = ["Breakfast", "Lunch", "Dinner"].map((name) => ({ name, kind: "main" }));
type Reads = { home?: Record<string, unknown>; rules?: unknown[]; dishes?: unknown[]; links?: unknown[]; meals?: unknown[] };
/** A fake model by purpose: the one read answers `read(new lines, user)`; apply_setup's old parts answer `reads` (its own route,
 *  kept for the eval's path); every other read is empty. */
function fake(read: (lines: string[], u: any) => Record<string, unknown> = () => ({}), reads: (transcript: string) => Reads = () => ({})) {
  const calls: { purpose: string; user: any }[] = [];
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
    calls.push({ purpose: p, user });
    if (p === "update: read the new lines") return ok(read((user.new ?? []).filter((l: string) => !l.startsWith("Q:")), user));
    if (p.includes("people, profiles")) return ok(NONE);
    const r = reads(String(user.transcript ?? ""));
    if (p.startsWith("setup: the home")) return ok({ slots: MAINS, ...r.home });
    if (p.startsWith("setup: the food rules")) return ok({ rules: r.rules ?? [], unplaced: [] });
    if (p.startsWith("setup: the dishes")) return ok({ library: r.dishes ?? [], links: r.links ?? [] });
    if (p.startsWith("setup: the meals")) return ok({ meals: r.meals ?? [] });
    if (p.includes("often")) return ok({ often: [] });
    if (p.includes("contains")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    if (p.includes("kinds")) return ok({ dishes: (user.dishes ?? []).map((d: { name: string; meal: string }) => ({ name: d.name, meal: d.meal, kind: d.name, own: true, named: "dish" })) });
    return { ok: false, code: "unavailable", message: `no fake for ${p}` };
  };
  return { model, calls };
}
let n = 0;
/** One exchange: the Butler's question and Shiva's reply. */
const turn = (q: string, a: string) => ({ butler: "Butler", chat: [{ id: `q${++n}`, who: "Butler", text: q }, { id: `a${n}`, who: "Shiva", text: a }] });
const start = (f: ReturnType<typeof fake>) => boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
const people = (k: Awaited<ReturnType<typeof start>>) => k.rows("people").filter((p) => p.active !== 0).map((p) => p.name).sort();
const open = (k: Awaited<ReturnType<typeof start>>): OpenAsk[] => asksOf(k.kit.db).filter((a) => !a.closed_at);
const has = (l: string[], w: string) => l.some((x) => x.includes(w));
const COOK = { op: "add", visits: [{ meals: ["Breakfast", "Lunch"] }], quote: "The cook makes breakfast and lunch" };

describe("B2: a passing word about the cook keeps the cook", () => {
  it("\"when the cook is off, Ankita cooks or we order\" is her days off, never no cook", async () => {
    expect(readSystem()).toContain("never for a day off (\"when the cook is off, I cook\")");
    const k = await start(fake((l) => (has(l, "The cook makes") ? { cooks: [COOK] }
      : has(l, "When the cook is off") ? { family_cooks: [{ person: "Ankita", days: [], quote: "typically Ankita cooks" }], meals: [{ op: "change", name: "Dinner", skip_days: [{ day: "Sun", skip: "ordered_in" }], quote: "Sunday dinner is almost always, um, ordering outside" }] } : {})));
    await k.op("update", turn("Who cooks at home?", "The cook makes breakfast and lunch, we manage dinner."));
    const was = getHouse(k.kit.db).cook_days;
    expect(was).not.toBeNull();
    await k.op("update", turn("On the cook's days off, who cooks?", COOK_OFF));
    expect(getHouse(k.kit.db).cook_days).toBe(was);
    expect(listSlots(k.kit.db).find((s) => s.name === "Dinner")!.skip_days).toEqual([{ day: "Sun", skip: "ordered_in" }]);
  });

  it("\"we don't have a cook any more\" does end it", async () => {
    const k = await start(fake((l) => (has(l, "The cook makes") ? { cooks: [COOK] } : has(l, "don't have a cook") ? { cooks: [{ op: "remove", quote: "we don't have a cook any more" }] } : {})));
    await k.op("update", turn("Who cooks at home?", "The cook makes breakfast and lunch, we manage dinner."));
    await k.op("update", turn("Anything else?", "Actually we don't have a cook any more, Ankita cooks everything now."));
    const h = getHouse(k.kit.db);
    expect(h.cook_days ?? null).toBeNull();
    expect(h.cook_name ?? null).toBeNull();
    expect(k.rows("cooks")).toEqual([]);
  });
});

describe("B3: the waitlist's placeholders are the people named in the chat", () => {
  /** The read of M2 as it should read: each name with the household person it is, where the words make it clear; "Ekam" asked. */
  const READ_M2 = (l: string[]) => (has(l, "Ankita goes to office") ? { people: [
    { op: "add", name: "Ankita", household_person: "spouse", quote: "Ankita goes to office" },
    { op: "add", name: "Agasti", household_person: "kid", group: "child", quote: "Agasti also carries his own, uh, tiffin box" },
    { op: "add", name: "dad", household_person: "parents", relationship: "father", quote: "my dad eats in the house" }],
    asks: [{ kind: "who", about: "Ekam", text: "Just to check: who is Ekam to you, and is that the right spelling?" }] }
    : has(l, "for Agastya") ? { people: [{ op: "change", name: "Agastya", was: "Agasti", quote: "So for Agastya" }] } : {});

  it("spouse, kid and parents are renamed Ankita, Agasti and dad: three people beside Shiva, no placeholder left", async () => {
    const k = await start(fake(READ_M2));
    await k.op("update", turn("Who eats at home on weekdays?", M2));
    expect(people(k)).toEqual(["Agasti", "Ankita", "Shiva Shankar", "dad"]);
    const agasti = k.rows("people").find((p) => p.name === "Agasti");
    expect(agasti.group).toBe("child");
    expect(k.rows("people").find((p) => p.name === "Ankita").relationship).toBe("spouse");
    expect(namedPeople(k.kit.db)).toMatchObject({ spouse: "Ankita", kid: "Agasti" });
    // The next read is given the household by those names, and never makes the placeholders again.
    await k.op("update", turn("Anything else?", "no"));
    expect(people(k)).toEqual(["Agasti", "Ankita", "Shiva Shankar", "dad"]);
  });

  it("\"Ekam\", a name the read cannot place, is a who question, never a person", async () => {
    const k = await start(fake(READ_M2));
    await k.op("update", turn("Who eats at home on weekdays?", M2));
    expect(people(k)).not.toContain("Ekam");
    expect(open(k).filter((a) => a.kind === "who").map((a) => a.text)).toEqual(["Just to check: who is Ekam to you, and is that the right spelling?"]);
  });

  it("Agastya said after one \"Agasti\" is the same child, renamed", async () => {
    const k = await start(fake(READ_M2));
    await k.op("update", turn("Who eats at home on weekdays?", M2));
    await k.op("update", turn("What's in the boxes?", `${BREAKFAST_BOX} For lunch, Agastya takes a tiffin box. Agastya takes two rotis.`));
    expect(people(k)).toEqual(["Agastya", "Ankita", "Shiva Shankar", "dad"]);
  });

  it("a placeholder's slot follows the rename: the kid's tiffin is Agasti's, for Agasti", async () => {
    const k = await start(fake((l, u) => ({ ...READ_M2(l), ...(has(l, "Agasti also carries") ? {
      meals: [{ op: "add", name: "Agasti's tiffin", kind: "custom", instead_of: "Lunch", usual_people: ["Agasti"], quote: "Agasti also carries his own, uh, tiffin box" }],
      plates: [{ op: "add", meal: "Agasti's tiffin", parts: [{ kind: "Paratha", dishes: ["Plain paratha"] }, { from: "Lunch", kind: "Sabzi" }], quote: "He has a paratha and whatever the sabzi" }] } : {}), _u: u })));
    await k.op("update", turn("Who eats at home on weekdays?", M2));
    const slots = listSlots(k.kit.db);
    expect(slots.flatMap((s) => s.usual_people)).not.toContain("kid");
    const box = slots.find((s) => s.name === "Agasti's tiffin")!;
    expect(box.usual_people).toEqual(["Agasti"]);
    expect(box.templates![0].parts).toEqual([{ kind: "Paratha", words: "plain paratha", dish: "Plain paratha" }, { from: "Lunch", kind: "Sabzi" }]);
  });
});

describe("B3 in the setup read itself (apply_setup, as the eval runs it): the home read names the placeholders", () => {
  it("names from the home read: Ankita, Agastya and dad saved, the kid's box named for Agastya, no placeholder left", async () => {
    const home = { slots: [...MAINS, { name: "kid's tiffin", kind: "custom", instead_of: "Lunch", home_meal: "a_part", home_part: "sabzi", usual_people: ["kid"], quote: "Agasti also carries his own, uh, tiffin box" }],
      weekday_lunch: [{ person: "Ankita", lunch: "away", quote: "Ankita goes to office, she does not carry her lunch" }, { person: "dad", lunch: "home", quote: "my dad eats in the house" }],
      names: [{ name: "Ankita", household_person: "spouse", quote: "Ankita goes to office" }, { name: "Agasti", household_person: "kid", quote: "Agasti also carries" },
        { name: "Agastya", household_person: "kid", quote: "So for Agastya" }, { name: "Ekam", household_person: "parents", quote: "And Ekam also lunch" }] };
    const k = await start(fake(undefined, () => ({ home, dishes: [["Paratha", "kid's tiffin", "He has a paratha and whatever the sabzi"]], links: [["kid's tiffin", "Lunch", "sabzi", "whatever the sabzi that we make for the lunch"]] })));
    const r = await k.op("apply_setup", { household: HOUSEHOLD, transcript: [`Q: Who eats at home on weekdays?`, `A: ${M2}`, "Q: And the boxes?", `A: ${BREAKFAST_BOX} Agastya takes two rotis.`] });
    expect(r.ok).toBe(true);
    // "Ekam" is said in no reply as "parents"' name the words make clear: the read's "dad" names them.
    expect(people(k)).toEqual(["Agastya", "Ankita", "Shiva Shankar", "dad"]);
    expect(listSlots(k.kit.db).map((s) => s.name)).toContain("Agastya's tiffin");
    expect(listSlots(k.kit.db).flatMap((s) => s.usual_people)).not.toContain("kid");
  });
});

describe("D1's save side: a portion note keeps the item it counts", () => {
  it("\"Ankita takes, uh, two rotis\" is a note on roti for Ankita (the spouse); a note with no count, or a food the catalog lacks, keeps none", async () => {
    const DINNER = "At dinner Ankita takes, uh, two rotis. Dad has one burger on Fridays. Less spice for dad.";
    const home = { names: [{ name: "Ankita", household_person: "spouse", quote: "Ankita takes" }] };
    const rules = [{ hard: false, what: "note", who: "Ankita", slots: ["Dinner"], quote: "Ankita takes, uh, two rotis" },
      { hard: false, what: "note", who: "dad", slots: ["Dinner"], quote: "Dad has one burger on Fridays" },
      { hard: false, what: "note", who: "dad", quote: "Less spice for dad" }];
    const k = await start(fake(undefined, () => ({ home, rules })));
    const r = await k.op("apply_setup", { household: HOUSEHOLD, transcript: ["Q: What did the family have for dinner?", `A: ${DINNER}`] });
    expect(r.ok).toBe(true);
    const notes = listRules(k.kit.db).filter((x) => x.what === "note" && !x.source);
    expect(notes.find((x) => x.quote === "Ankita takes, uh, two rotis")).toMatchObject({ who: "Ankita", items: ["roti"] });
    for (const quote of ["Dad has one burger on Fridays", "Less spice for dad"]) {
      const n = notes.find((x) => x.quote === quote);
      expect(n, quote).toBeDefined();
      expect(n!.items ?? [], quote).toEqual([]);
    }
  });
});

describe("B4: each question asked once, and during setup only at the confirm step", () => {
  const BOXES = "Agastya carries a box for breakfast and for lunch.";
  const BOX_ASK = { kind: "box", about: "Agastya boxes", text: "What goes in Agastya's breakfast and lunch boxes?" };
  const people1 = { people: [{ op: "add", name: "Agastya", household_person: "kid", quote: "Agastya" }] };
  it("during setup update's confirm is empty: the questions are kept as asks, each with its kind and key", async () => {
    const k = await start(fake(() => ({ ...people1, asks: [BOX_ASK] })));
    const r = await k.op("update", turn("Do the kids carry a box?", BOXES));
    expect(r.confirm).toEqual([]);
    const asks = open(k);
    expect(asks.length).toBeGreaterThan(0);
    for (const a of asks) {
      expect(typeof a.key).toBe("string");
      expect(a.text.length).toBeGreaterThan(0);
      expect(["box", "who", "word", "plate", "allergy", "fast", "health", "visit", "feedback", "fallback", "held"]).toContain(a.kind);
    }
    expect(asks.some((a) => a.kind === "box" && a.text.includes("Agastya"))).toBe(true);
  });

  it("\"tiffin\", \"box\" and \"lunch box\" for the same child are one question: the read names what it is about once", async () => {
    const k = await start(fake((l) => ({ ...people1, asks: [{ ...BOX_ASK, text: has(l, "tiffin") ? "What goes in Agastya's tiffin?" : "And his lunch box?" }] })));
    await k.op("update", turn("Lunch?", "Agastya carries a tiffin to school."));
    await k.op("update", turn("Breakfast?", "Agastya takes a box for breakfast too. His lunch box is the same."));
    expect(asksOf(k.kit.db).filter((a) => a.kind === "box").length).toBe(1);
  });

  it("once asked and replied to, a question is closed and never asked again, even when the reply does not answer it", async () => {
    const k = await start(fake(() => ({ ...people1, asks: [BOX_ASK] })));
    await k.op("update", turn("Do the kids carry a box?", BOXES));
    const box = open(k).find((a) => a.kind === "box")!;
    markAsked(k.kit.db, [box.key]);
    expect(asksOf(k.kit.db).find((a) => a.key === box.key)?.asked_at).toBeTruthy();
    await k.op("update", turn(box.text, "I already told you."));
    const after = asksOf(k.kit.db).find((a) => a.key === box.key)!;
    expect(after.closed_at).toBeTruthy();
    // A later read asks the same thing again: the question stays closed, and no second one is made of it.
    await k.op("update", turn("What else?", `${BOXES} Also we have dosa sometimes.`));
    expect(asksOf(k.kit.db).filter((a) => a.kind === "box").map((a) => !!a.closed_at)).toEqual([true]);
  });
});

describe("B5 + B1: a list of curries is one of them on a plate, and a correction replaces the plate", () => {
  const RC = (sub: string, words: string) => ({ kind: "Rice curry", sub, words });
  const lunchOf = (k: Awaited<ReturnType<typeof start>>) => listSlots(k.kit.db).find((s) => s.name === "Lunch")!.templates ?? [];
  const curries = (t: { parts: any[] }) => t.parts.filter((p) => p.kind === "Rice curry").length;
  const CURRY = [RC("Sambar", "sambar"), RC("Rasam", "rasam"), RC("Kootu", "kootu"), RC("Kuzhambu/Pulusu", "vatakuzhambu")];

  it("B5: the read makes one plate per curry (options, never all on one); each is saved as said", async () => {
    expect(readSystem()).toContain("A list of single dishes for a meal is a list of options");
    const k = await start(fake(() => ({ plates: CURRY.map((c) => ({ op: "add", meal: "Lunch", parts: [{ kind: "Rice", words: "rice" }, c, { kind: "Dal", sub: "Dal", words: "dal" }], quote: LUNCH })) })));
    await k.op("update", turn("What did you have for lunch this past week?", LUNCH));
    const ts = lunchOf(k);
    expect(ts.length).toBe(4);
    for (const t of ts) expect(curries(t)).toBe(1);
  });

  it("B1: \"we make either one of them … one liquid item and one dry sabji\" changes each saved lunch plate to that shape", async () => {
    expect(readSystem()).toContain("A meal-shape instruction");
    const k = await start(fake((l, u) => (has(l, "one liquid item")
      ? { plates: u.saved.meals.find((m: any) => m.name === "Lunch").plates.map((pl: any, i: number) => ({ op: "change", meal: "Lunch", n: pl.n,
        parts: [{ kind: "Rice", words: "rice" }, CURRY[i], { kind: "Sabzi", sub: "Sabzi", words: "dry sabji" }], quote: "one liquid item and then one dry sabji" })) }
      : { plates: CURRY.map((c) => ({ op: "add", meal: "Lunch", parts: [{ kind: "Rice", words: "rice" }, c, { kind: "Dal", sub: "Dal", words: "dal" }], quote: LUNCH })) })));
    await k.op("update", turn("What did you have for lunch this past week?", LUNCH));
    await k.op("update", turn("Anything to change?", LUNCH_FIX));
    const ts = lunchOf(k);
    expect(ts.length).toBe(4);
    for (const t of ts) {
      expect(curries(t)).toBe(1);
      expect(t.parts.some((p: any) => p.kind === "Sabzi")).toBe(true);
      expect(t.parts.some((p: any) => p.kind === "Dal")).toBe(false);
    }
  });

  it("B1: a new meal that adds (\"we also have biryani on Sundays\") keeps the saved plates", async () => {
    const k = await start(fake((l) => (has(l, "biryani") ? { plates: [{ op: "add", meal: "Lunch", parts: [{ kind: "Biryani", words: "biryani", dishes: ["Veg biryani"] }], days: ["Sun"], quote: "we also have veg biryani on Sundays" }] }
      : { plates: [{ op: "add", meal: "Lunch", parts: [{ kind: "Rice", words: "rice" }, RC("Sambar", "sambar"), { kind: "Sabzi", sub: "Sabzi", words: "sabzi" }], quote: "rice, sambar and a sabzi" }] })));
    await k.op("update", turn("Lunch?", "rice, sambar and a sabzi"));
    const was = lunchOf(k).length;
    await k.op("update", turn("Anything else?", "we also have veg biryani on Sundays"));
    expect(lunchOf(k).length).toBe(was + 1);
  });
});

describe("B6: a dish someone does not like is their own dish on those days", () => {
  it("read as a swap (his dislikes to something else), it is saved as one: his own dish when upma or cabbage sabzi is on the plate; no how often on him", async () => {
    expect(readSystem()).toContain("something made for them when they don't like the family's dish");
    const k = await start(fake(() => ({ people: [{ op: "add", name: "Agastya", household_person: "kid", quote: "Agastya" }],
      rules: [{ op: "add", hard: true, what: "swap", who: "Agastya", items: ["upma", "cabbage sabji"], to: "pancakes, or roti with milk and banana", meals: ["Breakfast", "Dinner"],
        quote: "when he doesn't like what we have made for adults (like upma or cabbage sabji for dinner, etc) we make something else for him" }] })));
    const r = await k.op("update", turn("Do the kids eat the family's food?", DISLIKE));
    const swap = listRules(k.kit.db).find((x) => x.who === "Agastya" && x.what === "swap");
    expect(swap).toBeTruthy();
    expect(swap!.frequency ?? null).toBeNull();
    expect([...r.confirm, ...asksOf(k.kit.db).map((a) => a.text)].some((t) => /should i plan/i.test(t))).toBe(false);
  });
});

describe("B7: a box that is the family's meal is no box; its extras are saved", () => {
  it("the family's breakfast and nothing of its own: no box slot, Agastya at breakfast", async () => {
    expect(readSystem()).toContain("A box that is the home meal as it is made (\"he takes what we make\") is no meal of its own");
    const k = await start(fake(() => ({ people: [{ op: "add", name: "Agastya", household_person: "kid", quote: "So for Agastya" }] })));
    await k.op("update", turn("What goes in the boxes?", "So for Agastya, for breakfast, whatever we make for our own breakfast, he just takes that. We have idli."));
    const slots = listSlots(k.kit.db);
    expect(slots.map((s) => s.name)).toEqual(["Breakfast", "Lunch", "Dinner"]);
    expect(slots.find((s) => s.name === "Breakfast")!.usual_people).toEqual([]);
  });

  it("the family's breakfast with a fruit and soaked almonds: an extras add-on of breakfast for him, its own plate", async () => {
    const k = await start(fake(() => ({ people: [{ op: "add", name: "Agastya", household_person: "kid", quote: "So for Agastya" }],
      meals: [{ op: "add", name: "Agastya's breakfast box", kind: "addon", addon_of: "Breakfast", extras: true, usual_people: ["Agastya"], quote: "he takes along with, uh, whatever breakfast that we make for our house" }],
      plates: [{ op: "add", meal: "Agastya's breakfast box", parts: [{ kind: "Fruit", words: "one fruit" }, { kind: "own", dishes: ["Soaked almonds"] }], quote: "He just has, uh, one fruit and, uh, dry fruits which are soaked, like almonds which were soaked" }] })));
    await k.op("update", turn("What goes in the boxes?", BREAKFAST_BOX));
    const slots = listSlots(k.kit.db);
    expect(slots.filter((s) => s.kind === "custom")).toEqual([]);
    const box = slots.find((s) => s.kind === "addon" && s.addon_of === "Breakfast" && s.usual_people.includes("Agastya"))!;
    expect(box.extras).toBe(true);
    const saved = JSON.stringify([box.templates, k.rows("library").filter((d) => d.slot === box.name).map((d) => d.name)]).toLowerCase();
    expect(saved).toContain("fruit");
    expect(saved).toContain("almond");
    expect(box.templates?.some((t) => t.parts.some((p: any) => p.from))).toBe(false);
  });
});
