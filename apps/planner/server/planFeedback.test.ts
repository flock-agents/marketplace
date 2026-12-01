// Plan feedback edits the plan (update.ts runFeedback, judge/planEdit.ts, planEdits.ts; owner, exp.5: "why should every comment
// lead to a change? ... this kind of feedback should have led to an exchange of dish from one of the days and then rescoring").
// A fake model answers the one edit read; code checks every edit like a plan choice, saves the edits in one write, scores the
// week again and plans again only what the edits made worse; the reply lists every changed meal, why the rest stays, and the
// question if any.
import { describe, expect, it } from "bun:test";
import { readSystem } from "./readPrompt";
import { boot } from "./testkit";
import { commit, listSlotDays, upsertLibrary, upsertSlot } from "./slotStore";
import type { ModelRequest, ModelResult } from "./model";
import { clearSaveRefusals, saveRefusals } from "./route/savePoint";
import { pendingRange, recordRange } from "./setupRanges";
import { ACTION_PLAN_SYSTEM, readActionPlan } from "./judge/feedbackPlan";
import { datesText } from "./planEdits";

const NOW = () => new Date(2026, 10, 30, 22, 0);
const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const READ_TAGS = ["egg", "meat", "fish", "onion_garlic", "nuts", "peanut", "sugar", "white_rice", "dairy"];
const HOUSEHOLD = { "household.people": [{ name: "Shiva", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
  { name: "Agastya", relation: "son", group: "child" }], "household.speaker": "Shiva" };

type Fake = { edit?: (u: any, n: number) => unknown; read?: (u: any) => unknown; plan?: (u: any) => unknown; check?: (u: any, n: number) => unknown; choose?: (u: any) => unknown };
function fake(a: Fake) {
  const calls: { purpose: string; user: any }[] = [];
  const n = (p: string) => calls.filter((c) => c.purpose.includes(p)).length;
  const model = async (req: ModelRequest): Promise<ModelResult> => {
    const purpose = req.purpose ?? "", user = (() => { try { return JSON.parse(req.user); } catch { return req.user; } })();
    calls.push({ purpose, user });
    if (purpose.includes("feedback action plan") && a.plan) return ok(a.plan(user));
    // (The points of a feedback message are requirements of its re-plan: the scores' requirements section answers them.)
    if (purpose === "meal plan: score requirements" && a.check) return ok(a.check(user, n("score requirements") - 1));
    if (purpose === "meal plan: choose dishes" && a.choose) return ok(a.choose(user));
    if (purpose.includes("plan feedback")) return ok(a.edit ? a.edit(user, n("plan feedback") - 1) : { edits: [], remember: [], no_change: [] });
    if (purpose === "update: read the new lines") return ok(a.read ? a.read(user) : {});
    if (purpose.includes("contain")) return ok(Object.fromEntries((user.dishes ?? []).map((d: string) => [d, Object.fromEntries((user.tags ?? []).map((t: string) => [t, false]))])));
    return { ok: false, code: "unavailable", message: `no fake for ${purpose}` };
  };
  return { model, calls, n };
}

const LUNCH = ["Rajma", "Sambar", "Drumstick sambar", "Steamed rice", "Toor dal", "Bhindi sabzi"];
const DINNER = ["Chapati", "Chole", "Aloo gobi", "Bhindi sabzi", "Palak dal", "Moong dal"];
const BREAKFAST = ["Dosa", "Uttapam", "Idli", "Poha"];
/** A home with rice and a curry at lunch, chapati and a sabzi or dal at dinner, and a South Indian breakfast. */
async function home(a: Fake) {
  const f = fake(a);
  const k = await boot({ model: f.model, now: NOW, household: async () => HOUSEHOLD });
  for (const name of ["Shiva", "Ankita", "Agastya"]) await k.op("set_person", { name });
  commit(k.kit.db, k.kit.emitChange, (tx, ch) => {
    upsertSlot(tx, { name: "Breakfast", kind: "main", order: 10, templates: [{ parts: [{ items: BREAKFAST }] }] }, "app", ch);
    upsertSlot(tx, { name: "Lunch", kind: "main", order: 30, templates: [{ parts: [{ kind: "Rice" }, { items: ["Rajma", "Sambar", "Drumstick sambar", "Toor dal", "Bhindi sabzi"] }] }] }, "app", ch);
    upsertSlot(tx, { name: "Dinner", kind: "main", order: 50, templates: [{ parts: [{ kind: "Roti" }, { items: ["Chole", "Aloo gobi", "Bhindi sabzi", "Palak dal", "Moong dal"] }] }] }, "app", ch);
    for (const [slot, names] of [["Lunch", LUNCH], ["Dinner", DINNER], ["Breakfast", BREAKFAST]] as const)
      for (const name of names) upsertLibrary(tx, { name, slot, origin: "setup_named", contains: [], contains_read: READ_TAGS }, "app", ch);
  });
  k.plan([
    { date: "2026-12-01", slot: "Breakfast", dishes: [{ name: "Dosa" }] }, { date: "2026-12-01", slot: "Lunch", dishes: [{ name: "Rajma" }, { name: "Steamed rice" }] },
    { date: "2026-12-01", slot: "Dinner", dishes: [{ name: "Palak dal" }, { name: "Chapati" }] },
    { date: "2026-12-02", slot: "Breakfast", dishes: [{ name: "Dosa" }] }, { date: "2026-12-02", slot: "Lunch", dishes: [{ name: "Drumstick sambar" }, { name: "Steamed rice" }] },
    { date: "2026-12-02", slot: "Dinner", dishes: [{ name: "Chole" }, { name: "Chapati" }] },
    { date: "2026-12-03", slot: "Breakfast", dishes: [{ name: "Idli" }] }, { date: "2026-12-03", slot: "Lunch", dishes: [{ name: "Rajma" }, { name: "Steamed rice" }] },
    { date: "2026-12-03", slot: "Dinner", dishes: [{ name: "Moong dal" }, { name: "Chapati" }] },
  ]);
  // Everyone at every meal, as a plan saves them.
  k.kit.sqlite.query(`UPDATE slot_days SET people = '["Shiva","Ankita","Agastya"]'`).run();
  return { ...k, f };
}
const plateAt = (k: Awaited<ReturnType<typeof home>>, date: string, slot: string) =>
  listSlotDays(k.kit.db, { from: date, to: date }).find((d) => d.slot === slot)!.dishes.map((x) => x.dish).sort();
const snapshot = (k: Awaited<ReturnType<typeof home>>) => listSlotDays(k.kit.db, { from: "2026-12-01" }).map((d) => `${d.date} ${d.slot}: ${d.dishes.map((x) => x.dish).sort().join(", ")}`);

const RAJMA_MSG = "looks good mostly, but rajma twice in three days is a bit much no? and Wednesday dinner - chole is fine but can we do something with a sabji instead, like aloo gobi or bhindi? also just to confirm, Lakshmi comes at 7:30 actually, not 7";

describe("feedback edits the plan", () => {
  it("a repeat pointed out moves one of its days, a sabji asked for goes in, the cook's time goes through update; the rest stays", async () => {
    clearSaveRefusals();
    const k = await home({
      edit: () => ({ edits: [
        { meal: "2026-12-03|Lunch", dishes: ["Sambar", "Steamed rice"], why: "Sambar on Thursday, so rajma isn't twice in three days", words: "rajma twice in three days is a bit much no?" },
        { meal: "2026-12-02|Dinner", dishes: ["Aloo gobi", "Chapati"], why: "Aloo gobi in place of chole", words: "Wednesday dinner - chole is fine but can we do something with a sabji instead, like aloo gobi or bhindi?" }],
        remember: [{ words: "Lakshmi comes at 7:30 actually, not 7" }], no_change: [{ words: "looks good mostly", reason: "" }] }),
      read: () => ({ cooks: [{ op: "add", name: "Lakshmi", visits: [{ days: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], at: "07:30", meals: ["Breakfast", "Lunch"] }], quote: "Lakshmi comes at 7:30 actually, not 7" }] }),
    });
    const before = snapshot(k);
    const r = await k.op("feedback", { words: RAJMA_MSG, who: "Shiva" });
    expect(r.ok).toBe(true);
    // The edit read saw the whole plan with each meal's candidates.
    const u = k.f.calls.find((c) => c.purpose.includes("plan feedback"))!.user;
    expect(u.meals.map((m: any) => m.id)).toContain("2026-12-03|Lunch");
    expect(u.candidates.Dinner.map((c: any) => c.dish)).toContain("Aloo gobi");
    // One rajma day changed, Wednesday dinner changed; everything else as it was.
    expect(plateAt(k, "2026-12-03", "Lunch")).toEqual(["Sambar", "Steamed rice"]);
    expect(plateAt(k, "2026-12-01", "Lunch")).toEqual(["Rajma", "Steamed rice"]);
    expect(plateAt(k, "2026-12-02", "Dinner")).toEqual(["Aloo gobi", "Chapati"]);
    const changedNow = snapshot(k).filter((l) => !before.includes(l));
    expect(changedNow.sort()).toEqual(["2026-12-02 Dinner: Aloo gobi, Chapati", "2026-12-03 Lunch: Sambar, Steamed rice"]);
    // The cook's time went through update, as their words.
    const read = k.f.calls.find((c) => c.purpose === "update: read the new lines");
    expect(JSON.stringify(read?.user.new)).toContain("7:30");
    expect(k.rows("cooks").map((c) => JSON.parse(c.visits)[0].at)).toContain("07:30");
    // Every changed meal in the reply, with why.
    expect(r.message).toContain("Updated the plan:");
    expect(r.message).toContain("Wednesday Dinner: Aloo gobi, Chapati");
    expect(r.message).toContain("Thursday Lunch: Sambar, Steamed rice\n");
    // The model's why is never in the reply.
    expect(r.message).not.toContain("so rajma isn't twice in three days");
    expect(r.meals).toEqual(expect.arrayContaining([{ date: "2026-12-02", slot: "Dinner" }, { date: "2026-12-03", slot: "Lunch" }]));
    expect(r.confirm).toEqual([]);
    expect(saveRefusals()).toEqual([]);
    // The edited meals are the family's now (never planned over by a later change).
    expect(listSlotDays(k.kit.db, { from: "2026-12-03", to: "2026-12-03" }).find((d) => d.slot === "Lunch")!.edited).toBe(true);
  });

  it("a named swap and a pick left to the planner: one dal dinner changed, no question", async () => {
    const MSG = "can we do uttapam or dosa for breakfast on wednesday instead? we usually have that once or twice a week and dosa is already there tuesday. oh and maybe swap one of the dals, we don't usually have three dals in a row like that.";
    const k = await home({ edit: () => ({ edits: [
      { meal: "2026-12-02|Breakfast", dishes: ["Uttapam"], why: "Uttapam, since dosa is on Tuesday", words: "can we do uttapam or dosa for breakfast on wednesday instead?" },
      { meal: "2026-12-03|Dinner", dishes: ["Bhindi sabzi", "Chapati"], why: "A sabzi in place of the third dal", words: "maybe swap one of the dals" }], remember: [], no_change: [] }) });
    const r = await k.op("feedback", { words: MSG, who: "Shiva" });
    expect(plateAt(k, "2026-12-02", "Breakfast")).toEqual(["Uttapam"]);
    expect(plateAt(k, "2026-12-03", "Dinner")).toEqual(["Bhindi sabzi", "Chapati"]);
    expect(plateAt(k, "2026-12-01", "Dinner")).toEqual(["Chapati", "Palak dal"]);
    expect(r.message).toContain("Wednesday Breakfast: Uttapam");
    expect(r.message.split("\n").filter((l: string) => l.endsWith("?"))).toEqual([]);
    expect(r.confirm).toEqual([]);
  });

  it("a comment that needs no change: nothing edited, the reason said back", async () => {
    const k = await home({ edit: () => ({ edits: [], remember: [], no_change: [{ words: "looks good, the sambar is great", reason: "Glad you like it! The sambar stays on Wednesday." }] }) });
    const before = snapshot(k);
    const r = await k.op("feedback", { words: "looks good, the sambar is great", who: "Shiva" });
    expect(snapshot(k)).toEqual(before);
    expect(r.message).toContain("Glad you like it! The sambar stays on Wednesday.");
    expect(r.message).not.toContain("Updated the plan");
    expect(r.meals).toEqual([]);
    expect(k.f.n("read the new lines")).toBe(0);
  });

  it("an edit against a hard rule is asked about once with what code noticed; the model moves it to no change, and nothing is saved", async () => {
    clearSaveRefusals();
    const k = await home({ edit: (u, n) => n === 0
      ? { edits: [{ meal: "2026-12-02|Dinner", dishes: ["Chapati", "Paneer butter masala"], why: "Paneer", words: "paneer butter masala on wednesday" }], remember: [], no_change: [] }
      : { edits: [], remember: [], no_change: [{ words: "paneer butter masala on wednesday", reason: `Paneer is off the menu at home, so Wednesday stays ${u.findings?.length ? "as it is" : "?"}.` }] } });
    await k.op("set_rule", { hard: true, what: "avoid", items: ["paneer"], quote: "no paneer at home" });
    const r = await k.op("feedback", { words: "paneer butter masala on wednesday", who: "Shiva" });
    expect(k.f.n("plan feedback")).toBe(2);
    const again = k.f.calls.filter((c) => c.purpose.includes("plan feedback"))[1].user;
    expect(again.findings[0].meal).toBe("2026-12-02|Dinner");
    expect(again.findings[0].findings.join(" ")).toContain("Paneer butter masala");
    expect(plateAt(k, "2026-12-02", "Dinner")).toEqual(["Chapati", "Chole"]);
    expect(r.message).toContain("Paneer is off the menu at home, so Wednesday stays as it is.");
    expect(saveRefusals()).toEqual([]);
  });

  it("a truly unclear one: exactly one question, in the reply, and the setup plan is not confirmed by it", async () => {
    const k = await home({ edit: () => ({ edits: [], remember: [], no_change: [], question: "Which day did you mean for the change?" }) });
    recordRange(k.kit.db, { from: "2026-12-01", to: "2026-12-03", text: { title: "Plan", days: [] } as any, send_to: [] });
    const r = await k.op("feedback", { words: "change that one", who: "Shiva" });
    expect(r.message.split("\n").filter((l: string) => l.endsWith("?"))).toEqual(["Which day did you mean for the change?"]);
    expect(r.message).toContain("Which day did you mean for the change?");
    expect(r.confirm).toEqual([]);
    expect(pendingRange(k.kit.db, "2026-11-30")).not.toBeNull();
  });

  it("feedback on the setup plan confirms it once its edits are saved", async () => {
    const k = await home({ edit: () => ({ edits: [{ meal: "2026-12-02|Dinner", dishes: ["Aloo gobi", "Chapati"], why: "", words: "aloo gobi on wednesday" }], remember: [], no_change: [] }) });
    recordRange(k.kit.db, { from: "2026-12-01", to: "2026-12-03", text: { title: "Plan", days: [] } as any, send_to: [] });
    await k.op("feedback", { words: "aloo gobi on wednesday", who: "Shiva" });
    expect(pendingRange(k.kit.db, "2026-11-30")).toBeNull();
  });

  it("a dish of theirs from another meal is a candidate and taken: off a meal's usual list is no refusal", async () => {
    const k = await home({ edit: (u) => ({ edits: [{ meal: "2026-12-02|Dinner", dishes: ["Chapati", u.candidates.Dinner.find((c: any) => c.dish === "Toor dal").dish], why: "", words: "something else on wednesday" }], remember: [], no_change: [] }) });
    await k.op("feedback", { words: "something else on wednesday", who: "Shiva" });
    expect(plateAt(k, "2026-12-02", "Dinner")).toEqual(["Chapati", "Toor dal"]);
    expect(k.f.n("plan feedback")).toBe(1);
  });

  it("a kind of dish named as a dish is asked about once; the model's second answer is applied", async () => {
    const k = await home({ edit: (_u, n) => (n === 0 ? { edits: [{ meal: "2026-12-02|Dinner", dishes: ["Chapati", "Sabzi"], why: "", words: "a sabzi on wednesday" }], remember: [], no_change: [] }
      : { edits: [{ meal: "2026-12-02|Dinner", dishes: ["Chapati", "Bhindi sabzi"], why: "", words: "a sabzi on wednesday" }], remember: [], no_change: [] }) });
    await k.op("feedback", { words: "a sabzi on wednesday", who: "Shiva" });
    expect(k.f.n("plan feedback")).toBe(2);
    expect(plateAt(k, "2026-12-02", "Dinner")).toEqual(["Bhindi sabzi", "Chapati"]);
  });

  it("the facts that are no edit go through their own code: a rating is kept", async () => {
    const k = await home({ edit: () => ({ edits: [], remember: [], no_change: [], rating: [{ dish: "Rajma", rating: "good", words: "the rajma was lovely" }] }) });
    const r = await k.op("feedback", { words: "the rajma was lovely", who: "Shiva" });
    expect(r.changed).toContain("Rajma: noted");
  });

  it("a person's own dish on the meal stays theirs when the family's plate changes", async () => {
    const k = await home({ edit: () => ({ edits: [{ meal: "2026-12-03|Breakfast", dishes: ["Poha"], why: "", words: "poha on thursday" }], remember: [], no_change: [] }) });
    k.plan([{ date: "2026-12-03", slot: "Breakfast", dishes: [{ name: "Idli" }, { name: "Uttapam" }] }]);
    k.kit.sqlite.query(`UPDATE slot_days SET people = '["Shiva","Ankita","Agastya"]'`).run();
    k.kit.sqlite.query(`UPDATE slot_dishes SET for_people = '["Agastya"]' WHERE dish = 'Uttapam'`).run();
    await k.op("feedback", { words: "poha on thursday", who: "Shiva" });
    const d = listSlotDays(k.kit.db, { from: "2026-12-03", to: "2026-12-03" }).find((x) => x.slot === "Breakfast")!;
    expect(d.dishes.map((x) => [x.dish, x.for_people])).toEqual(expect.arrayContaining([["Poha", []], ["Uttapam", ["Agastya"]]]));
    expect(d.dishes.some((x) => x.dish === "Idli")).toBe(false);
  });

  it("no finding ends the op: a meal not planned, a kind of dish and a made meal are asked about once, then the reply is honest", async () => {
    const k = await home({ edit: () => ({ edits: [
      { meal: "2026-12-20|Lunch", dishes: ["Rajma"], why: "", words: "rajma on the 20th" },
      { meal: "2026-12-02|Lunch", dishes: ["Steamed rice", "Sabzi"], why: "", words: "rice and sabzi on wednesday" },
      { meal: "2026-12-01|Dinner", dishes: ["Chole", "Chapati"], why: "", words: "chole on tuesday" }], remember: [], no_change: [] }) });
    k.kit.sqlite.query(`UPDATE slot_days SET status = 'confirmed' WHERE date = '2026-12-01' AND slot = 'Dinner'`).run();
    clearSaveRefusals();
    const r = await k.op("feedback", { words: "rajma on the 20th, rice and sabzi on wednesday, chole on tuesday", who: "Shiva" });
    expect(r.ok).toBe(true);
    expect(k.f.n("plan feedback")).toBe(2);
    const again = k.f.calls.filter((c) => c.purpose.includes("plan feedback"))[1].user.findings.flatMap((x: any) => x.findings).join(" ");
    expect(again).toContain("2026-12-20|Lunch is not a planned meal.");
    expect(again).toContain("reads like a kind of dish");
    expect(saveRefusals()).toEqual([]);
  });

  // Owner, exp.6: "the action and final decision should fall on the model, not on the code". Visitors who keep "no eggs" at a
  // breakfast: what code notices goes to the model, and the model's decision is what is saved.
  describe("a stay with no eggs: the model decides, its decision is applied", () => {
    const withVisitors = async (edit: Fake["edit"]) => {
      const k = await home({ edit });
      for (const name of ["Nani", "Nana"]) await k.op("set_person", { name });
      commit(k.kit.db, k.kit.emitChange, (tx, ch) => upsertLibrary(tx, { name: "Egg bhurji", slot: "Breakfast", origin: "setup_named", contains: ["egg"], contains_read: READ_TAGS }, "app", ch));
      for (const who of ["Nani", "Nana"]) await k.op("set_rule", { hard: true, what: "avoid", who, items: ["egg"], quote: "no eggs at all" });
      k.kit.sqlite.query(`UPDATE slot_days SET people = '["Shiva","Ankita","Agastya","Nani","Nana"]' WHERE date = '2026-12-02' AND slot = 'Breakfast'`).run();
      return k;
    };
    const breakfast = (k: Awaited<ReturnType<typeof home>>) => listSlotDays(k.kit.db, { from: "2026-12-02", to: "2026-12-02" }).find((x) => x.slot === "Breakfast")!;
    const rows = (k: Awaited<ReturnType<typeof home>>) => breakfast(k).dishes.map((x) => [x.dish, [...x.for_people].sort(), [...x.not_for].sort()]);

    it("the read sees who code noticed the egg dish may go against, as a finding", async () => {
      const k = await withVisitors(() => ({ edits: [], remember: [], no_change: [] }));
      await k.op("feedback", { words: "egg bhurji on wednesday", who: "Shiva" });
      const u = k.f.calls.find((c) => c.purpose.includes("plan feedback"))!.user;
      expect(u.meals.find((m: any) => m.id === "2026-12-02|Breakfast").not_for["Egg bhurji"]).toEqual(["Nani", "Nana"]);
      expect(k.f.calls.find((c) => c.purpose.includes("plan feedback"))!.user.findings).toBeUndefined();
    });

    it("kept for the others, the visitors given their own: applied as the model said, in one read", async () => {
      const k = await withVisitors(() => ({ edits: [{ meal: "2026-12-02|Breakfast", dishes: ["Egg bhurji"], own: [{ who: "Nani", dishes: ["Poha"] }, { who: "Nana", dishes: ["Poha"] }],
        not_for: [{ dish: "Egg bhurji", who: ["Nani", "Nana"] }], why: "egg bhurji for the family, poha for the visitors", words: "egg bhurji on wednesday" }], remember: [], no_change: [] }));
      await k.op("feedback", { words: "egg bhurji on wednesday", who: "Shiva" });
      expect(k.f.n("plan feedback")).toBe(1);
      expect(rows(k)).toEqual(expect.arrayContaining([["Egg bhurji", [], ["Nana", "Nani"]]]));
      expect(breakfast(k).dishes.some((x) => x.dish === "Poha" && ["Nani", "Nana"].every((p) => x.for_people.includes(p)))).toBe(true);
      expect(saveRefusals()).toEqual([]);
    });

    it("swapped for a dish everyone eats: applied", async () => {
      const k = await withVisitors(() => ({ edits: [{ meal: "2026-12-02|Breakfast", dishes: ["Poha"], why: "poha suits everyone", words: "something everyone eats on wednesday" }], remember: [], no_change: [] }));
      await k.op("feedback", { words: "something everyone eats on wednesday", who: "Shiva" });
      expect(k.f.n("plan feedback")).toBe(1);
      expect(breakfast(k).dishes.some((x) => x.dish === "Poha" && !x.for_people.length)).toBe(true);
      expect(breakfast(k).dishes.some((x) => x.dish === "Dosa")).toBe(false);
    });

    it("a plate that leaves the visitors nothing is asked about once with what code noticed; the second answer is applied", async () => {
      const k = await withVisitors((u, n) => (n === 0
        ? { edits: [{ meal: "2026-12-02|Breakfast", dishes: ["Egg bhurji"], why: "", words: "egg bhurji on wednesday" }], remember: [], no_change: [] }
        : { edits: [{ meal: "2026-12-02|Breakfast", dishes: ["Egg bhurji"], own: [{ who: "Nani", dishes: ["Idli"] }, { who: "Nana", dishes: ["Idli"] }], why: u.findings?.length ? "idli for them" : "", words: "egg bhurji on wednesday" }],
          remember: [], no_change: [] }));
      await k.op("feedback", { words: "egg bhurji on wednesday", who: "Shiva" });
      expect(k.f.n("plan feedback")).toBe(2);
      const again = k.f.calls.filter((c) => c.purpose.includes("plan feedback"))[1].user;
      expect(again.findings[0].findings.join(" ")).toContain("Nani has no dish here that code reads as fitting their rules.");
      expect(breakfast(k).dishes.some((x) => x.dish === "Idli" && x.for_people.includes("Nani"))).toBe(true);
    });

    it("the model keeps a dish code reads as against a visitor's rule: no refusal, no second read, its edit is saved and the finding logged", async () => {
      const k = await withVisitors(() => ({ edits: [{ meal: "2026-12-02|Breakfast", dishes: ["Egg bhurji", "Poha"], not_for: [], why: "they said eggs are fine this once", words: "egg bhurji for all on wednesday" }],
        remember: [], no_change: [] }));
      clearSaveRefusals();
      const r = await k.op("feedback", { words: "egg bhurji for all on wednesday", who: "Shiva" });
      expect(r.ok).toBe(true);
      expect(k.f.n("plan feedback")).toBe(1);
      expect(saveRefusals()).toEqual([]);
      expect(breakfast(k).edited).toBe(true);
    });
  });
});

// Owner, exp.9: "the agent should first create a plan of action and then act on it". The plan of action names every point, its
// dates and meals; the edit read acts on it; exp.10: each point is a requirement of the one re-plan, whose loop makes the plan do it
// (or asks one question); nothing is acted on twice; the reply is the saved plan, never the model's reasons.
describe("feedback is planned, acted on, and its points kept by the plan's loop", () => {
  const point = (id: string, quote: string, actions: string[], meals: string[] = [], dates: string[] = []) => ({ id, quote, means: quote, actions, meals, dates, keep: [] });
  const allDone = (u: any) => ({ items: u.requirements.map((p: any) => ({ id: p.id, met: true, why: "kept", meals: [] })) });

  it("every point gets an entry; the act reads the plan; the reply is each changed meal as saved and nothing of the model's reasons", async () => {
    const MSG = "looks good, but aloo gobi on wednesday dinner please";
    const k = await home({
      plan: () => ({ points: [point("p1", "looks good", ["no_change"]), point("p2", "aloo gobi on wednesday dinner please", ["edit"], ["2026-12-02|Dinner"])] }),
      edit: () => ({ edits: [{ meal: "2026-12-02|Dinner", dishes: ["Aloo gobi", "Chapati"], why: "Aloo gobi instead of chole, as you asked", words: "aloo gobi on wednesday dinner please", point: "p2" }],
        remember: [], no_change: [{ words: "looks good", reason: "", point: "p1" }] }),
      check: allDone });
    const before = snapshot(k);
    const r = await k.op("feedback", { words: MSG, who: "Shiva" });
    const order = k.f.calls.map((c) => c.purpose).filter((p) => /feedback/.test(p));
    expect(order).toEqual(["update: feedback action plan", "update: plan feedback"]);
    const planIn = k.f.calls.find((c) => c.purpose.includes("action plan"))!.user;
    expect(planIn.weekday).toBe("Monday");
    expect(planIn.calendar).toContainEqual({ date: "2026-12-11", weekday: "Friday" });
    expect(planIn.candidates).toBeUndefined();
    expect(k.f.calls.find((c) => c.purpose.includes("plan feedback"))!.user.action_plan.map((p: any) => p.id)).toEqual(["p1", "p2"]);
    expect(k.f.calls.find((c) => c.purpose === "meal plan: score requirements")!.user.requirements.map((x: any) => x.id)).toEqual(["point-p1", "point-p2"]);
    expect(snapshot(k).filter((l) => !before.includes(l))).toEqual(["2026-12-02 Dinner: Aloo gobi, Chapati"]);
    expect(r.message.split("\n").slice(0, 3)).toEqual(["Updated the plan:", "Wednesday Dinner: Aloo gobi, Chapati", ""]);
    expect(r.message).not.toMatch(/as you asked|already/i);
  });

  it("\"next Friday\" goes on as the dates the plan resolved, the week after this one", async () => {
    const MSG = "my parents are coming next Friday for 10 days";
    const days = Array.from({ length: 10 }, (_, i) => `2026-12-${String(11 + i).padStart(2, "0")}`);
    const k = await home({ plan: () => ({ points: [point("p1", MSG, ["remember"], [], days)] }),
      edit: () => ({ edits: [], remember: [{ words: MSG, point: "p1" }], no_change: [] }), check: allDone });
    const r = await k.op("feedback", { words: MSG, who: "Shiva" });
    const read = k.f.calls.find((c) => c.purpose === "update: read the new lines")!.user;
    expect(JSON.stringify(read.new)).toContain(`${MSG} (Friday 11 Dec to Sunday 20 Dec)`);
    // Said back with its dates (live run exp23: the visit was asked about three times, never confirmed), and the read is told the
    // bracketed dates are the dates (its own judgement; no code reads them).
    expect(r.message).toContain("Noted: my parents are coming next Friday for 10 days (Friday 11 Dec to Sunday 20 Dec).");
    expect(readSystem()).toContain("those are the dates, from and to exactly as given, never starts");
    expect(ACTION_PLAN_SYSTEM).toContain("\"next\" weekday is that weekday in the week after this one");
  });

  it("a point the plan still does not do is never acted on twice: the loop asks one question about it, never claims it done", async () => {
    const MSG = "toor dal at wednesday lunch please";
    const k = await home({ plan: () => ({ points: [point("p1", MSG, ["edit"], ["2026-12-02|Lunch"])] }),
      edit: () => ({ edits: [], remember: [], no_change: [{ words: MSG, reason: "Wednesday lunch already has toor dal", point: "p1" }] }),
      check: (u) => ({ items: u.requirements.map((p: any) => ({ id: p.id, met: false, why: "no toor dal at Wednesday lunch", meals: ["2026-12-02|Lunch"] })) }) });
    const before = snapshot(k);
    const r = await k.op("feedback", { words: MSG, who: "Shiva" });
    expect(k.f.n("plan feedback")).toBe(1);
    expect(snapshot(k)).toEqual(before);
    expect(r.message).toMatch(/Wednesday lunch/i);
    expect(r.message).not.toContain("already has toor dal");
    expect(r.message).not.toContain("couldn't get this in yet");
    expect(r.message.split("\n").filter((l) => /\?\s*$/.test(l))).toHaveLength(1);
  });

  it("a point the edit missed is made by the loop: the meal it names chosen again until the plan does it, nothing said as not done", async () => {
    const MSG = "toor dal at wednesday lunch please";
    const hasDal = (u: any) => u.meals.some((m: any) => m.id === "2026-12-02|Lunch" && m.dishes.includes("Toor dal"));
    const k = await home({ plan: () => ({ points: [point("p1", MSG, ["edit"], ["2026-12-02|Lunch"])] }),
      edit: () => ({ edits: [], remember: [], no_change: [] }),
      check: (u) => ({ items: u.requirements.map((p: any) => ({ id: p.id, met: hasDal(u), why: hasDal(u) ? "kept" : "no toor dal yet", meals: ["2026-12-02|Lunch"] })) }),
      choose: (u) => ({ meals: u.days.map((d: any) => ({ id: d.id, dishes: d.id === "2026-12-02|Lunch" ? ["Toor dal", "Steamed rice"] : d.chosen_before ?? [], why: "the point" })) }) });
    const r = await k.op("feedback", { words: MSG, who: "Shiva" });
    expect(k.f.n("plan feedback")).toBe(1);
    expect(plateAt(k, "2026-12-02", "Lunch").sort()).toEqual(["Steamed rice", "Toor dal"]);
    expect(r.message).toContain("Wednesday Lunch:");
    expect(r.message).not.toContain("couldn't get");
  });

  it("an edit of a meal the plan names for no point is asked about once; kept as it was, only the planned meal changes", async () => {
    const MSG = "aloo gobi on wednesday dinner please";
    const k = await home({ plan: () => ({ points: [point("p1", MSG, ["edit"], ["2026-12-02|Dinner"])] }),
      edit: (_u, n) => (n === 0 ? { edits: [{ meal: "2026-12-02|Dinner", dishes: ["Aloo gobi", "Chapati"], words: MSG, point: "p1" },
        { meal: "2026-12-03|Lunch", dishes: ["Sambar", "Steamed rice"], words: MSG, point: "p1" }], remember: [], no_change: [] }
        : { edits: [{ meal: "2026-12-03|Lunch", dishes: ["Rajma", "Steamed rice"], words: MSG, point: "p1" }], remember: [], no_change: [] }),
      check: allDone });
    const before = snapshot(k);
    await k.op("feedback", { words: MSG, who: "Shiva" });
    const again = k.f.calls.filter((c) => c.purpose.includes("plan feedback"))[1].user.findings;
    expect(again).toEqual([{ meal: "2026-12-03|Lunch", dishes: ["Sambar", "Steamed rice"], findings: ["The plan of action names no point that changes this meal."] }]);
    expect(snapshot(k).filter((l) => !before.includes(l))).toEqual(["2026-12-02 Dinner: Aloo gobi, Chapati"]);
  });

  it("with no plan of action (its read failed) the act reads alone and no point is a requirement", async () => {
    const k = await home({ edit: () => ({ edits: [{ meal: "2026-12-02|Dinner", dishes: ["Aloo gobi", "Chapati"], words: "aloo gobi wednesday" }], remember: [], no_change: [] }) });
    const r = await k.op("feedback", { words: "aloo gobi wednesday", who: "Shiva" });
    expect(k.f.calls.find((c) => c.purpose.includes("plan feedback"))!.user.action_plan).toBeUndefined();
    expect(k.f.n("score requirements")).toBe(0);
    expect(r.message).toContain("Wednesday Dinner: Aloo gobi, Chapati");
  });

  it("the plan read in shape: ids made unique, dates only as dates; dates said as a run or each", () => {
    expect(readActionPlan({ points: [{ id: "p1", quote: "a", means: "a", actions: ["edit", "x"], dates: ["2026-12-11", "Friday"] }, { id: "p1", quote: "b", means: "b", actions: [] }] })
      .map((p) => [p.id, p.actions, p.dates])).toEqual([["p1", ["edit"], ["2026-12-11"]], ["p2", [], []]]);
    expect(datesText(["2026-12-11", "2026-12-12", "2026-12-13"])).toBe("Friday 11 Dec to Sunday 13 Dec");
    expect(datesText(["2026-12-04", "2026-12-11"])).toBe("Friday 4 Dec, Friday 11 Dec");
  });
});
