// The owner's manual test /tmp/sfe2e-manual-BGt4AM on 4.6.2-exp.3 (30 Nov, 16:10-16:25 UTC), replayed from its read log
// (zReplayManualBGt4.reads.fixture.json) with a fake model. Setup in five messages, Tuesday to Thursday planned (its message
// never reached them), then three more answers (who someone is with two festival fasts, the pasta dinner, what goes with it), and
// the next days asked for. Failures: the next days were planned with the first plan never seen nor confirmed; "All week: Festival
// fast on Teej, Festival fast on Chhath" under a week neither is in; the pasta plate asked again after it was answered.
import { describe, expect, it } from "bun:test";
import { withJudges } from "./judge.fixture";
import { linesOf, type LoggedRead } from "./replay.fixture";
import { runReplay, type Replay } from "./zReplayR16.fixture";
import { setupRanges } from "./setupRanges";
import { platesAsked } from "./updateState";
import { plateIdsOf } from "./makePlan";
import { datedInRange } from "./notes";
import { withDeliver } from "./agentOps";
import { listLibrary, listSlotDays, listSlots } from "./slotStore";
import type { ModelCall, ModelRequest } from "./model";
import READS from "./zReplayManualBGt4.reads.fixture.json";

const logged = READS as LoggedRead[];
/** The family's OK of the plan, as the read answers it (the model's judgement, given here). */
const LOOKS_GOOD: LoggedRead = { at: "2026-11-30T16:22:00.000Z", lines: ["0. Yogesh: looks good, go ahead"], answer: { plan_reply: { reply: "ok", quote: "looks good, go ahead" } } };
const reads = [...logged, LOOKS_GOOD];
const HOUSEHOLD = { "household.people": [{ name: "Yogesh", relation: "self", group: "adult" }], "household.speaker": "Yogesh" };
const SWAP_WED = "can we have rajma chawal on wednesday lunch instead";
const FEEDBACK: Record<string, unknown[]> = { [SWAP_WED]: [{ kind: "swap", date: "2026-12-02", slot: "Lunch", dish: "", to: ["Rajma", "Rice"], words: SWAP_WED }] };
/** The run's clock: IST (UTC 16:10 is 21:40). */
const at = (h: number, m: number) => () => new Date(2026, 10, 30, h, m);
const say = (r: LoggedRead, id: string) => linesOf(r, "Yogesh", id);
const NEXT = { from: "2026-12-04", days: 4 };
const nextDays = (r: Replay) => listSlotDays(r.k.kit.db, { from: "2026-12-04", to: "2026-12-07" }).filter((d) => d.dishes.length || d.skip);
/** The live model found a pasta dinner short on its side (the full-plate gate failed with garlic bread on it): so does this one. */
const pastaShort = (m: ModelCall): ModelCall => async (req: ModelRequest) => {
  if (req.purpose !== "meal plan: score full_plate") return m(req);
  const u = JSON.parse(req.user) as { items: { id: string; plate?: string[] }[] };
  return { ok: true, model: "fake", json: { items: u.items.map((x) => ({ id: x.id, score: (x.plate ?? []).some((p) => /pasta/i.test(p)) ? 1 : 9, why: "as the run judged" })) } };
};

/** The setup and the first plan, as the run had them; `then` goes on from there. */
type Step = Parameters<Parameters<typeof runReplay>[1]>[0]["step"];
const setup = (then: (step: Step, first: any) => Promise<void>) =>
  runReplay({ reads, feedback: FEEDBACK, household: HOUSEHOLD, start: at(21, 40), wrap: (m) => pastaShort(withJudges(m)) }, async ({ step }) => {
    const times = [40, 40, 41, 43, 44];
    for (let i = 0; i <= 4; i++) await step(`setup ${i}`, "update", at(21, times[i]), say(reads[i], `s${i}`));
    await then(step, await step("first plan (Tue-Thu)", "plan", at(21, 44), {}));
  });

let unseen: Promise<Replay & { answers: Record<string, any> }> | null = null;
/** The run as it went: the plan never seen; three answers about other things; the next days asked for; then their OK. */
const replay = () => (unseen ??= (async () => {
  const answers: Record<string, any> = {};
  const r = await setup(async (step) => {
    answers.update5 = await step("who someone is, two festival fasts", "update", at(21, 45), say(reads[5], "s5"));
    answers.update6 = await step("the pasta dinner", "update", at(21, 47), say(reads[6], "s6"));
    answers.update7 = await step("what goes with the pasta", "update", at(21, 47), say(reads[7], "s7"));
    answers.pending = await step("next days asked for, first plan unconfirmed", "plan", at(21, 50), NEXT);
    answers.ok = await step("looks good", "update", at(21, 52), say(LOOKS_GOOD, "ok"));
    answers.next = await step("next days asked for again", "plan", at(21, 53), NEXT);
  });
  return { ...r, answers };
})());

describe("manual test BGt4AM replayed: the next days wait for the first plan's confirmation", () => {
  it("the first plan is kept as a setup range, not confirmed", async () => {
    const r = await replay();
    const first = setupRanges(r.k.kit.db)[0];
    expect({ from: first.from, to: first.to }).toEqual({ from: "2026-12-01", to: "2026-12-03" });
  });

  it("answers about other things do not confirm it", async () => {
    const r = await replay();
    const before = r.steps.findIndex((s) => s.name === "next days asked for, first plan unconfirmed");
    expect(before).toBeGreaterThan(0);
    expect(r.answers.pending.pending).toBe(true);
  });

  it("asking for the next days while it is unconfirmed answers that plan again with a short ask, and plans nothing new", async () => {
    const r = await replay();
    const p = r.answers.pending;
    expect(p.pending).toBe(true);
    expect({ from: p.from, to: p.to }).toEqual({ from: "2026-12-01", to: "2026-12-03" });
    expect(p.message).toContain("Tuesday to Thursday is planned.");
    expect(p.message).toMatch(/Say ok, or tell me what to swap/);
    expect(p.message).not.toContain("—");
    expect(p.deliver).toEqual([{ text: p.message.slice(0, p.message.lastIndexOf("\n\n")), key: "week-plan:2026-12-01" }]);
    const s = r.steps.find((x) => x.name === "next days asked for, first plan unconfirmed")!;
    expect(s.changed).toEqual([]);
  });

  it("the status never moves on to the next days while it is unconfirmed", async () => {
    const r = await replay();
    const k = r.k;
    // The status as the Butler reads it at the time the next days were asked for: no plan of the rest.
    expect(r.steps.filter((s) => s.kind === "plan" && s.name.includes("unconfirmed")).length).toBe(1);
    const focus = (await k.op("status", {})).focus as string;
    expect(focus).not.toMatch(/planner_plan \{ from:/);
  });

  it("the family's OK confirms it, and the next days are planned then", async () => {
    const r = await replay();
    expect(setupRanges(r.k.kit.db)[0].confirmed_at).toBeTruthy();
    expect(r.answers.next.pending).toBeUndefined();
    expect({ from: r.answers.next.from, to: r.answers.next.to }).toEqual({ from: "2026-12-04", to: "2026-12-07" });
    expect(nextDays(r).length).toBeGreaterThan(0);
  });

  it("the plan answers carry deliver with their message's text", async () => {
    const r = await replay();
    for (const a of [r.answers.next, ...[r.answers.update5, r.answers.update6, r.answers.update7].filter((x) => typeof x?.message === "string" && x.message)])
      expect(a.deliver?.[0]?.text).toBe(a.message);
  });

  it("a festival fast with no dates known is never printed under a plan", async () => {
    const r = await replay();
    const plans = r.steps.filter((s) => s.kind === "plan").map((s) => s.message).join("\n");
    expect(plans).not.toMatch(/Teej|Chhath/);
  });

  it("the pasta plate, asked once, is not asked again under a plan", async () => {
    const r = await replay();
    expect([...platesAsked(r.k.kit.db)].filter((id) => /\|Pasta$/.test(id)).length).toBeGreaterThan(0);
    const after = r.steps.slice(r.steps.findIndex((s) => s.name === "the pasta dinner")).map((s) => s.message).join("\n");
    expect(after).not.toMatch(/with the [^?]*pasta[^?]*\?/i);
  });

  it("a planned pasta dinner is the same plate question the setup asked", async () => {
    const r = await replay();
    const db = r.k.kit.db, asked = platesAsked(db);
    const ids = plateIdsOf({ slot: "Dinner", dishes: ["Pesto pasta", "Garlic bread"] }, listSlots(db), listLibrary(db));
    expect(ids.some((id) => asked.has(id))).toBe(true);
  });
});

describe("manual test BGt4AM replayed: a plan the Butler sent, then feedback on its days", () => {
  let run: Promise<Replay & { answers: Record<string, any> }> | null = null;
  const sent = () => (run ??= (async () => {
    const answers: Record<string, any> = {};
    const r = await setup(async (step, first) => {
      answers.reported = await step("the Butler's own line carries the plan", "update", at(21, 45), { butler: "Butler", chat: [{ id: "b1", who: "Butler", text: first.message }] });
      answers.unrelated = await step("who someone is, two festival fasts", "update", at(21, 46), say(reads[5], "s5"));
      answers.pending = await step("next days asked for", "plan", at(21, 47), NEXT);
      answers.swap = await step("feedback on Wednesday lunch", "feedback", at(21, 48), { words: SWAP_WED, who: "Yogesh" });
      answers.next = await step("next days asked for again", "plan", at(21, 49), NEXT);
    });
    return { ...r, answers };
  })());
  it("a plan seen and not confirmed answers the short ask alone, with nothing to deliver", async () => {
    const r = await sent();
    const p = r.answers.pending;
    expect(p.pending).toBe(true);
    expect(p.message).toMatch(/^Before I plan the next days: does the plan for Tuesday to Thursday work for you\?/);
    expect(p.deliver).toBeUndefined();
    expect(setupRanges(r.k.kit.db)[0].shown_at).toBeTruthy();
  });

  it("feedback on its days confirms it, and the next days are planned", async () => {
    const r = await sent();
    expect(setupRanges(r.k.kit.db)[0].confirmed_at).toBeTruthy();
    expect(r.answers.next.pending).toBeUndefined();
    expect(nextDays(r).length).toBeGreaterThan(0);
    if (r.answers.swap?.message) expect(r.answers.swap.deliver?.[0]?.text).toBe(r.answers.swap.message);
  });
});

describe("the pieces", () => {
  it("a note of an occasion is said only when its dates fall in the planned days; dates unknown: never", () => {
    expect(datedInRange({ occasion: "Teej" }, "2026-12-01", "2026-12-07")).toBe(false);
    expect(datedInRange({ occasion: "Teej", from_date: "2027-08-26", to_date: "2027-08-26" }, "2026-12-01", "2026-12-07")).toBe(false);
    expect(datedInRange({ occasion: "Teej", from_date: "2026-12-03", to_date: "2026-12-03" }, "2026-12-01", "2026-12-07")).toBe(true);
    expect(datedInRange({}, "2026-12-01", "2026-12-07")).toBe(true);
  });

  it("plan and change answers carry deliver with their message; a pending ask and other answers do not", () => {
    expect(withDeliver("plan", { message: "Friday to Monday is planned.", from: "2026-12-04" }).deliver).toEqual([{ text: "Friday to Monday is planned.", key: "week-plan:2026-12-04" }]);
    expect(withDeliver("update", { message: "Updated the plan:" }).deliver).toEqual([{ text: "Updated the plan:", key: "changes" }]);
    expect(withDeliver("feedback", { message: "Updated the plan:" }).deliver).toEqual([{ text: "Updated the plan:", key: "changes" }]);
    expect(withDeliver("plan", { pending: true, message: "Before I plan the next days: does it work?" }).deliver).toBeUndefined();
    expect(withDeliver("get_reminder", { message: "Tomorrow: idli" }).deliver).toBeUndefined();
    expect(withDeliver("update", { saved: [] }).deliver).toBeUndefined();
  });
});
