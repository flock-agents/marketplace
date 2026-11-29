// A family's swaps are saved as rules (owner, 29 Nov: "rules missing is a crime"). From the 29 Nov staging run's chat (eval
// h19, word for word), what the family said and what must be saved:
//   1. "my dad takes, uh, two parathas, plain paratha. Ankita takes, uh, two rotis..." : Dad has plain paratha in place of roti
//      at dinner; Ankita's two rotis are the dinner's own roti, no rule.
//   2. "On some days when we make upma or something, he takes, uh, pancakes as well": Agastya has pancakes on the days
//      breakfast is upma.
//   3. "On some days when he doesn't like what we have made for adults (like upma or cabbage sabji for dinner, etc) we make
//      something else for him": Agastya's own dish on those days at dinner, every time (never a soft "sometimes").
// The whole-chat rules read left these out (eval h19 hard_rules 0/3): a swaps read, one reply at a time, reads them; code
// merges it into the rules read and checks structure only.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { checkRead, plainWords, familyLines, familySentences, householdOf, readOf, sameFoodSwap, saysMonthlyFast, swapChunks, withSwaps, SWAPS_READ, SETUP_PARTS } from "./setup";
import { listRules } from "./slotStore";
import { h19 } from "../evals/households/h19-muse-glow";
import type { ModelRequest, ModelResult } from "./model";

const HH = { ...h19.household, "household.speaker": h19.owner };
const TRANSCRIPT = h19.transcript!;
const DAD = "Raghavan";
const MAINS = ["Breakfast", "Lunch", "Dinner"].map((name) => ({ name, kind: "main" }));
const reply = (re: RegExp) => TRANSCRIPT.find((l) => l.startsWith("A") && re.test(l))!.replace(/^A\d*:\s*/, "");
const DAD_WORDS = "my dad takes, uh, two parathas, plain paratha";
const UPMA_WORDS = "On some days when we make upma or something, he takes, uh, pancakes as well";
const DISLIKE_WORDS = "On some days when he doesn't like what we have made for adults (like upma or cabbage sabji for dinner, etc) we make something else for him";

const DAD_SWAP = { who: DAD, items: ["roti"], to: "plain paratha", slots: ["Dinner"], quote: DAD_WORDS };
const UPMA_SWAP = { who: "Agastya", items: ["upma"], to: "pancakes", slots: ["Breakfast"], quote: UPMA_WORDS };
const DISLIKE_SWAP = { who: "Agastya", items: ["upma", "cabbage sabji"], to: "pancakes, or roti with milk and banana", slots: ["Dinner"], quote: DISLIKE_WORDS };

const hh = householdOf(HH), said = familyLines(TRANSCRIPT, HH), sentences = familySentences(TRANSCRIPT, HH);
const check = (rules: unknown[]) => checkRead(readOf({ slots: MAINS }, { rules }, {}), { household: hh, said, sentences });

describe("the swaps read: one reply at a time", () => {
  it("each reply with the question it answers; a short reply and one read before are not read again", () => {
    const chunks = swapChunks(TRANSCRIPT);
    // 8 replies, "Zepto" too short.
    expect(chunks).toHaveLength(7);
    expect(chunks.every((c) => /^Q: /.test(c) && /\nA1: /.test(c))).toBe(true);
    expect(chunks.some((c) => c.includes(DAD_WORDS))).toBe(true);
    expect(chunks.some((c) => c.endsWith("A1: Zepto"))).toBe(false);
    const before = new Set([plainWords(reply(/my dad takes/))]);
    expect(swapChunks(TRANSCRIPT, before).some((c) => c.includes(DAD_WORDS))).toBe(false);
  });

  it("is its own short part, teaching the three kinds of swap with the example family's words, none of this family's", () => {
    const sys = SWAPS_READ.system;
    expect(sys).toContain("Their own bread or rice where the others at that meal have another");
    expect(sys).toContain("Their own dish on the days another dish is made");
    expect(sys).toContain("Something else made for them when they do not like the family's dish");
    expect(sys).toContain("how many of the meal's own bread or rice someone takes");
    for (const w of ["in case we make", "when we make", "pancakes", "paratha", "cabbage", "agastya", "ankita", "what we make for", "sabji that we make", "breakfast box"]) expect(sys.toLowerCase(), w).not.toContain(w);
    // Not one of the five reads: they keep their prompts.
    expect(SETUP_PARTS.some((p) => p.purpose === SWAPS_READ.purpose)).toBe(false);
  });
});

describe("withSwaps: the swaps read laid on the rules read", () => {
  it("a swap the rules read left out is added, hard", () => {
    const out = withSwaps({ rules: [{ hard: false, what: "note", who: "Ankita", quote: "Ankita does not eat lunch" }] }, [{ swaps: [DAD_SWAP] }, { swaps: [UPMA_SWAP] }]) as any;
    expect(out.rules).toContainEqual({ hard: true, what: "swap", ...DAD_SWAP });
    expect(out.rules).toContainEqual({ hard: true, what: "swap", ...UPMA_SWAP });
    expect(out.rules).toContainEqual({ hard: false, what: "note", who: "Ankita", quote: "Ankita does not eat lunch" });
  });
  it("a note in the same words, or a dislike read soft with no meal, gives way to the swap; read twice it is one", () => {
    const note = { hard: false, what: "note", who: "Agastya", frequency: "sometimes", quote: DISLIKE_WORDS };
    expect((withSwaps({ rules: [note] }, [{ swaps: [DISLIKE_SWAP] }]) as any).rules).toEqual([{ hard: true, what: "swap", ...DISLIKE_SWAP }]);
    const soft = { hard: false, what: "swap", who: "Agastya", items: ["upma", "cabbage_sabji"], to: "Pancakes for dinner", frequency: "sometimes", quote: DISLIKE_WORDS };
    expect((withSwaps({ rules: [soft] }, [{ swaps: [DISLIKE_SWAP] }, { swaps: [DISLIKE_SWAP] }]) as any).rules).toEqual([{ hard: true, what: "swap", ...DISLIKE_SWAP }]);
  });
  it("a soft swap of a wish stays as the rules read wrote it", () => {
    const wish = { hard: false, what: "swap", who: "Lalitha", items: ["white_rice"], to: "brown rice", frequency: "sometimes", quote: "Brown rice is better for her" };
    expect((withSwaps({ rules: [wish] }, [{ swaps: [{ who: "Lalitha", items: ["white_rice"], to: "brown rice", quote: "Brown rice is better for her" }] }]) as any).rules).toEqual([wish]);
  });
  it("a swaps answer missing who, items, to or quote adds nothing; no answer changes nothing", () => {
    expect((withSwaps({ rules: [] }, [{ swaps: [{ ...DAD_SWAP, to: "" }, { ...DAD_SWAP, items: [] }, { ...DAD_SWAP, who: undefined }] }, null]) as any).rules).toEqual([]);
    expect((withSwaps(null, []) as any).rules).toEqual([]);
  });
});

describe("checkRead: the family's swaps saved as they said them", () => {
  it("Dad: plain paratha in place of roti at dinner, by his saved name whatever the reply calls him", () => {
    for (const who of [DAD, "Dad"]) {
      const [r] = check([{ hard: true, what: "swap", ...DAD_SWAP, who }]).read.rules;
      expect(r).toMatchObject({ hard: true, what: "swap", who: DAD, items: ["roti"], slots: ["Dinner"], frequency: null });
      expect(r.targets).toEqual([{ type: "kind", kind: "Roti" }]);
      expect(r.gives).toEqual({ type: "item", item: "Plain paratha", kind: "Paratha" });
    }
  });
  it("Dad's words read as Agastya's swap too: they name Dad and Ankita, not Agastya, so not his", () => {
    const quote = "my dad takes, uh, two parathas, plain paratha. Ankita takes, uh, two rotis";
    const c = check([{ hard: true, what: "swap", who: "Agastya", items: ["roti"], to: "paratha", slots: ["Dinner"], quote }, { hard: true, what: "swap", ...DAD_SWAP, quote }]);
    expect(c.read.rules.map((r) => r.who)).toEqual([DAD]);
    // A "he" names nobody: his swap stands.
    expect(check([{ hard: true, what: "swap", ...UPMA_SWAP }]).read.rules).toHaveLength(1);
  });
  it("Dad's parathas read with their count are still plain paratha: how many is his portion", () => {
    const [r] = check([{ hard: true, what: "swap", ...DAD_SWAP, to: "two parathas" }]).read.rules;
    expect(r).toMatchObject({ who: DAD, to: "parathas", gives: { type: "item", item: "Plain paratha", kind: "Paratha" } });
  });
  it("Agastya: pancakes on the days breakfast is upma", () => {
    const [r] = check([{ hard: true, what: "swap", ...UPMA_SWAP }]).read.rules;
    expect(r).toMatchObject({ hard: true, what: "swap", who: "Agastya", items: ["upma"], slots: ["Breakfast"] });
    expect(r.targets).toEqual([{ type: "kind", kind: "Upma" }]);
    expect(r.gives).toMatchObject({ type: "item", item: "Pancakes" });
  });
  it("Agastya's dislikes: his own dish every time at dinner, even read soft with a how-often", () => {
    const c = check([{ hard: false, what: "swap", ...DISLIKE_SWAP, frequency: "sometimes" }]);
    const [r] = c.read.rules;
    expect(r).toMatchObject({ hard: true, what: "swap", who: "Agastya", items: ["upma", "cabbage_sabji"], slots: ["Dinner"], frequency: null });
    expect(r.targets).toContainEqual({ type: "kind", kind: "Upma" });
    expect(c.incomplete).toEqual([]);
  });
  it("Ankita's two rotis are no swap: read as roti to two rotis it is dropped; read as a note it stays a note", () => {
    const portion = { hard: true, what: "swap", who: "Ankita", items: ["roti"], to: "two rotis", slots: ["Dinner"], quote: "Ankita takes, uh, two rotis" };
    const c = check([portion, { hard: true, what: "swap", ...DAD_SWAP }]);
    expect(c.read.rules.filter((r) => r.who === "Ankita")).toEqual([]);
    expect(c.read.rules.filter((r) => r.who === DAD)).toHaveLength(1);
    expect(check([{ hard: false, what: "note", who: "Ankita", slots: ["Dinner"], quote: "Ankita takes, uh, two rotis" }]).read.rules)
      .toMatchObject([{ what: "note", who: "Ankita", hard: false }]);
    expect(sameFoodSwap(["roti"], "two rotis")).toBe(true);
    expect(sameFoodSwap(["roti"], "plain paratha")).toBe(false);
  });
});

describe("a fast by the moon or the month is never a weekly fast", () => {
  const H = { "household.people": [{ name: "Kiran", group: "adult" }, { name: "Padma", group: "elder", nicknames: [{ name: "Amma", by: "Kiran" }] }], "household.speaker": "Kiran" };
  const T = ["Q: Any fasts?", "A: Amma fasts on Ekadashi, twice a month, only fruit. She also fasts on Saturdays till sunset."];
  const run = (rules: unknown[]) => checkRead(readOf({ slots: MAINS }, { rules }, {}), { household: householdOf(H), said: familyLines(T, H), sentences: familySentences(T, H) });
  const ALL = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  it("Ekadashi read with every weekday is a note in their words, no days", () => {
    const [r] = run([{ hard: true, what: "fasting", who: "Padma", days: ALL, fast: "food", fasting_food: ["fruit"], quote: "Amma fasts on Ekadashi, twice a month, only fruit" }]).read.rules;
    expect(r).toMatchObject({ what: "note", who: "Padma", hard: false, days: null, quote: "Amma fasts on Ekadashi, twice a month, only fruit" });
    expect(saysMonthlyFast("twice a month")).toBe(true);
  });
  it("a fast on a weekday keeps its day", () => {
    const [r] = run([{ hard: true, what: "fasting", who: "Padma", days: ["Sat"], slots: ["Breakfast", "Lunch"], fast: "total", quote: "She also fasts on Saturdays till sunset" }]).read.rules;
    expect(r).toMatchObject({ what: "fasting", who: "Padma", days: ["Sat"] });
  });
});

describe("apply_setup on the staging run's chat: the three swaps saved, the portions not", () => {
  // The rules read as the eval's: the dislike as a soft swap with "sometimes" and no meal, the rest left out. The swaps read
  // answers by the reply it is given, as it read them.
  const fake = () => {
    const calls: { purpose: string; user: any }[] = [];
    const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
    const model = async (req: ModelRequest): Promise<ModelResult> => {
      const p = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return {}; } })();
      calls.push({ purpose: p, user });
      const t = String(user.transcript ?? "");
      if (p === SWAPS_READ.purpose) return ok({ swaps: [...(t.includes("my dad takes") ? [{ ...DAD_SWAP, who: "Dad" }] : []), ...(t.includes("upma or something") ? [UPMA_SWAP] : []),
        ...(t.includes("doesn't like") ? [DISLIKE_SWAP] : [])] });
      if (p.startsWith("setup: the home")) return ok({ slots: MAINS });
      if (p.startsWith("setup: the food rules")) return ok({ rules: [{ hard: false, what: "swap", who: "Agastya", items: ["upma", "cabbage_sabji"], to: "Pancakes for dinner, roti + milk + banana for dinner", frequency: "sometimes", quote: DISLIKE_WORDS },
        { hard: false, what: "note", who: "Ankita", slots: ["Dinner"], quote: "Ankita takes, uh, two rotis" }] });
      if (p.startsWith("setup: the dishes")) return ok({ library: [["Idli", "Breakfast", "idli"], ["Upma", "Breakfast", "upma"], ["Roti", "Dinner", "two rotis"], ["Paneer bhurji", "Dinner", "paneer bhurji"]], links: [] });
      if (p.startsWith("setup: the meals")) return ok({ meals: [] });
      if (p.includes("often")) return ok({ often: [] });
      if (p.includes("contains")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((x: string) => [x, false]))])));
      if (p.includes("kinds")) return ok({ dishes: (user.dishes ?? []).map((d: { name: string; meal: string }) => ({ name: d.name, meal: d.meal, own: true, named: "dish" })) });
      if (p.includes("lint")) return ok({ dishes: [] });
      return ok({});
    };
    return { model, calls };
  };

  it("Dad's paratha, Agastya's pancakes on upma days and his own dinner when he doesn't like it: hard swaps; no rule from a portion", async () => {
    const f = fake();
    const k = await boot({ model: f.model });
    expect((await k.op("apply_setup", { household: HH, transcript: TRANSCRIPT })).ok).toBe(true);
    // One swaps read per reply long enough to say one.
    expect(f.calls.filter((c) => c.purpose === SWAPS_READ.purpose)).toHaveLength(7);
    const rules = listRules(k.kit.db);
    const swaps = rules.filter((r) => r.what === "swap");
    expect(swaps.find((r) => r.who === DAD)).toMatchObject({ hard: true, items: ["roti"], slots: ["Dinner"], gives: { type: "item", item: "Plain paratha", kind: "Paratha" } });
    expect(swaps.find((r) => r.who === "Agastya" && r.slots?.includes("Breakfast"))).toMatchObject({ hard: true, items: ["upma"], gives: { type: "item", item: "Pancakes" } });
    const dislike = swaps.find((r) => r.who === "Agastya" && r.slots?.includes("Dinner"));
    expect(dislike).toMatchObject({ hard: true, items: ["upma", "cabbage_sabji"], slots: ["Dinner"] });
    expect(dislike!.frequency ?? null).toBeNull();
    expect(swaps).toHaveLength(3);
    expect(rules.some((r) => r.who === "Ankita" && r.what === "swap")).toBe(false);
  });

  it("on a later reply only that reply is read for swaps", async () => {
    const f = fake();
    const k = await boot({ model: f.model });
    const first = TRANSCRIPT.slice(0, 4);
    await k.op("apply_setup", { household: HH, transcript: first });
    const n = f.calls.filter((c) => c.purpose === SWAPS_READ.purpose).length;
    expect(n).toBe(2);
    await k.op("apply_setup", { household: HH, transcript: TRANSCRIPT.slice(0, 6) });
    const again = f.calls.filter((c) => c.purpose === SWAPS_READ.purpose).slice(n);
    expect(again).toHaveLength(1);
    expect(again[0].user.transcript).toContain(UPMA_WORDS);
    expect(listRules(k.kit.db).find((r) => r.who === DAD && r.what === "swap")).toBeTruthy();
  });
});
