// Exp.8 (owner: "model judgement first"): how a meal is had and who is at it are the model's word in the meal choice. The
// family's exceptions and a meal's usual days out reach the choice as findings on the meals they cover; a meal code reads as not
// cooked at home, or with no one at it, is asked too; the model's `served` and `people` are applied; with no answer, code's
// reading stands (the fallback). An occasional exception ("sometimes we order in") skips nothing. A fake model only.
import { describe, expect, it } from "bun:test";
import { boot } from "./testkit";
import { commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import { savePerson } from "./profiles";
import { saveExceptions, type Exception } from "./exceptions";
import { fakeScores, fakeChooseRange } from "./judge.fixture";
import { partsOf, readChoice, type ChoiceDay, type ChoiceInput } from "./judge/mealChoice";
import type { Week } from "./planChecks";
import type { ModelRequest, ModelResult } from "./model";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const NOW = () => new Date(2026, 10, 29, 10);
const parse = (req: ModelRequest) => { try { return JSON.parse(req.user); } catch { return {}; } };
const CHOOSE = "meal plan: choose dishes";
/** A choice answer's rows laid over the fake chooser's: `extra` by meal id (served, people, dishes). */
type Extra = Record<string, { served?: string; people?: string[]; dishes?: string[] }>;

async function home(extra: (user: any) => Extra = () => ({}), opts: { exceptions?: Exception[]; dinnerSkip?: { day: string; skip: string }[]; addon?: boolean } = {}) {
  const asked: any[] = [];
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const user = parse(req);
    if ((req.purpose ?? "").startsWith("meal plan: score ")) return ok(fakeScores(req.purpose!, user));
    if (req.purpose !== CHOOSE) return ok({});
    asked.push(user);
    const base = fakeChooseRange(user).meals as any[], more = extra(user);
    const rows = [...base.map((m) => ({ ...m, ...(more[m.id] ?? {}) })), ...Object.entries(more).filter(([id]) => !base.some((m) => m.id === id)).map(([id, x]) => ({ id, dishes: [], why: "test", ...x }))];
    return ok({ meals: rows });
  };
  const k = await boot({ model, now: NOW, strictModel: true });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    for (const n of ["Arun", "Nisha"]) savePerson(tx, { name: n }, "t", ch);
    upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] as never }, "t", ch);
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { kind: "Sabzi" }] }] as never, ...(opts.dinnerSkip ? { skip_days: opts.dinnerSkip as never } : {}) }, "t", ch);
    for (const n of ["Bhindi sabzi", "Lauki sabzi", "Aloo gobi"]) for (const slot of ["Lunch", "Dinner"]) upsertLibrary(tx, { name: n, slot, kind: "Sabzi", origin: "setup_named" }, "t", ch);
    if (opts.exceptions?.length) saveExceptions(tx, opts.exceptions, "t", ch);
    if (opts.addon) upsertSlot(tx, { name: "Arun's salad", kind: "addon", addon_of: "Dinner", order: 55, usual_people: ["Arun"], templates: [{ parts: [{ items: ["Cucumber salad", "Sprouts salad"] }] }] as never }, "t", ch);
  });
  return { k, asked };
}
const dinner = (k: Awaited<ReturnType<typeof home>>["k"], date: string) => listSlotDays(k.kit.db, { from: date, to: date }).find((d) => d.slot === "Dinner");
const dayOf = (asked: any[], id: string) => asked.flatMap((u) => u.days).find((d: any) => d.id === id);

describe("an occasional exception is context for the choice, never a skip", () => {
  it("\"sometimes we order in, it's random\": nothing skipped, each dinner's choice is told it", async () => {
    const quote = "sometimes we order in, it's random";
    const { k, asked } = await home(() => ({}), { exceptions: [{ id: "x1", kind: "order_in", meals: ["Dinner"], how_often: "sometimes", quote }] });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 3 });
    expect(r.ok).toBe(true);
    for (const date of ["2026-11-30", "2026-12-01", "2026-12-02"]) {
      expect(dinner(k, date)?.skip ?? null).toBeNull();
      expect(dinner(k, date)?.dishes.length).toBeGreaterThan(0);
      const day = dayOf(asked, `${date}|Dinner`);
      expect(day.served).toBeUndefined();
      expect(day.findings.join(" ")).toContain(quote);
      expect(day.findings.join(" ")).toContain("sometimes");
    }
    // Lunch is not the meal it is about.
    expect(dayOf(asked, "2026-11-30|Lunch").findings ?? []).toEqual([]);
  });
});

describe("a meal's usual day out reaches the choice; the model's answer is applied", () => {
  const skip = [{ day: "Tue", skip: "ordered_in" }];
  it("asked with `served` as noticed; with no answer for it, code's reading stands and no request is added", async () => {
    const { k, asked } = await home(() => ({}), { dinnerSkip: skip });
    const r = await k.op("make_plan", { from: "2026-11-30", days: 3 });
    expect(r.ok).toBe(true);
    const day = dayOf(asked, "2026-12-01|Dinner");
    expect(day.served).toBe("ordered_in");
    expect(day.findings.join(" ")).toContain("ordering in");
    expect(dinner(k, "2026-12-01")?.skip).toBe("ordered_in");
    expect(asked.length).toBe(1);
  });
  it("the model's \"eaten out\" is applied", async () => {
    const { k } = await home(() => ({ "2026-12-01|Dinner": { served: "eaten_out" } }), { dinnerSkip: skip });
    await k.op("make_plan", { from: "2026-11-30", days: 3 });
    expect(dinner(k, "2026-12-01")?.skip).toBe("eaten_out");
  });
  it("the model's \"cooked\" with dishes plans the meal", async () => {
    const { k } = await home(() => ({ "2026-12-01|Dinner": { served: "cooked", dishes: ["Roti", "Lauki sabzi"] } }), { dinnerSkip: skip });
    await k.op("make_plan", { from: "2026-11-30", days: 3 });
    const d = dinner(k, "2026-12-01");
    expect(d?.skip ?? null).toBeNull();
    expect(d?.dishes.map((x) => x.dish)).toContain("Lauki sabzi");
  });
  it("a meal code reads cooked, the model says eaten out: not cooked, no dishes", async () => {
    const { k } = await home(() => ({ "2026-11-30|Dinner": { served: "eaten_out" } }));
    await k.op("make_plan", { from: "2026-11-30", days: 3 });
    const d = dinner(k, "2026-11-30");
    expect(d?.skip).toBe("eaten_out");
    expect(d?.dishes).toEqual([]);
  });
});

describe("who is at a meal is the model's word", () => {
  const away: Exception = { id: "x2", kind: "away", days: ["Mon"], meals: ["Dinner"], who: ["Arun", "Nisha"], quote: "we are both out on Monday evenings" };
  it("a meal code reads no one is at goes to the choice; with no answer it goes", async () => {
    const { k, asked } = await home(() => ({}), { exceptions: [away] });
    await k.op("make_plan", { from: "2026-11-30", days: 3 });
    const day = dayOf(asked, "2026-11-30|Dinner");
    expect(day.served).toBe("skipped");
    expect(day.findings.join(" ")).toContain("no one is at this meal");
    expect(day.findings.join(" ")).toContain(away.quote);
    expect(dinner(k, "2026-11-30")).toBeUndefined();
  });
  it("the model says someone is home after all: the meal is planned for them", async () => {
    const { k } = await home(() => ({ "2026-11-30|Dinner": { served: "cooked", people: ["Nisha"], dishes: ["Roti", "Aloo gobi"] } }), { exceptions: [away] });
    await k.op("make_plan", { from: "2026-11-30", days: 3 });
    const d = dinner(k, "2026-11-30");
    expect(d?.people).toEqual(["Nisha"]);
    expect(d?.dishes.map((x) => x.dish)).toContain("Aloo gobi");
  });
  it("the model's people at a meal code reads cooked are saved", async () => {
    const { k } = await home(() => ({ "2026-12-01|Lunch": { people: ["Arun"] } }));
    await k.op("make_plan", { from: "2026-11-30", days: 3 });
    expect(listSlotDays(k.kit.db, { from: "2026-12-01", to: "2026-12-01" }).find((d) => d.slot === "Lunch")?.people).toEqual(["Arun"]);
  });
});

describe("a box, an add-on or someone's own meal is chosen in the same call, the fill's plate its proposal", () => {
  // Arun's own dish of dinner is folded into the dinner, for him (plates.ts).
  const salad = (k: Awaited<ReturnType<typeof home>>["k"], date: string) => ({ dishes: (dinner(k, date)?.dishes ?? []).filter((x) => x.for_people.includes("Arun")) });
  it("asked with the fill's plate as `proposed`; left out of the answer, that plate stands and no request is added", async () => {
    const { k, asked } = await home(() => ({}), { addon: true });
    expect((await k.op("make_plan", { from: "2026-11-30", days: 3 })).ok).toBe(true);
    const day = dayOf(asked, "2026-11-30|Arun's salad");
    expect(day.proposed.length).toBeGreaterThan(0);
    expect(salad(k, "2026-11-30")?.dishes.map((x) => x.dish)).toEqual(day.proposed);
    expect(asked.length).toBe(1);
  });
  it("the model's plate for it is placed", async () => {
    const { k, asked } = await home((user) => { const d = user.days.find((x: any) => x.id === "2026-11-30|Arun's salad");
      return d ? { [d.id]: { dishes: [["Cucumber salad", "Sprouts salad"].find((n) => !d.proposed.includes(n))!] } } : {}; }, { addon: true });
    await k.op("make_plan", { from: "2026-11-30", days: 3 });
    const was = dayOf(asked, "2026-11-30|Arun's salad").proposed;
    const now = salad(k, "2026-11-30")?.dishes.map((x) => x.dish) ?? [];
    expect(now.length).toBe(1);
    expect(was).not.toContain(now[0]);
  });
});

describe("the choice's served answer, read (judge/mealChoice.ts)", () => {
  const day = (id: string, date: string, served?: ChoiceDay["served"]): ChoiceDay => ({ id, date, weekday: "", meal: "Dinner", people: [{ name: "A", needs: [] }], guests: [], why: [], not_for: {}, cook: null, ...(served ? { served } : {}) });
  const input = (days: ChoiceDay[]): ChoiceInput => ({ meals: [{ meal: "Dinner", words: [], plates: [], candidates: [], last_week: [] }], days, planned_around: {}, new_allowed: 0 });
  it("a meal noticed not cooked and left out of the answer is taken as noticed, never unanswered", () => {
    const r = readChoice({} as Week, input([day("a", "2026-12-01", "eaten_out")]), ok({ meals: [] }));
    expect(r.unanswered.size).toBe(0);
    expect(r.chosen.get("a")?.served).toBeNull();
  });
  it("a served answer needs no dishes", () => {
    const r = readChoice({} as Week, input([day("a", "2026-12-01")]), ok({ meals: [{ id: "a", dishes: [], served: "ordered_in", people: ["A"] }] }));
    expect(r.chosen.get("a")).toMatchObject({ served: "ordered_in", people: ["A"] });
  });
  it("meals not cooked never add a request nor move the split by days", () => {
    const cooked = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].map((d) => day(`${d}|c`, d));
    const parts = partsOf([...cooked, day("x", "2026-12-02", "eaten_out"), day("y", "2026-12-06", "skipped")]);
    expect(parts.map((p) => p.map((d) => d.id))).toEqual([[...cooked.slice(0, 4).map((d) => d.id), "x"], [cooked[4].id, "y"]]);
    expect(partsOf([day("x", "2026-12-02", "eaten_out")])).toEqual([]);
  });
});
