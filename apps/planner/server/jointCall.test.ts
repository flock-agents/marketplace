// Several narrow questions in one model call (owner: "merge multiple llm calls into one"): each keeps its own instructions,
// input and answer shape in its own section, and each caller reads back what it would have read asking alone.
import { describe, expect, it } from "bun:test";
import { byParts, jointAsk, jointRequest, partsOf, splitAnswer } from "./jointCall";
import { callsSince, counted, modelStats, type ModelRequest, type ModelResult } from "./model";
import { itemCalls, QUESTIONS_PER_CALL, type ScoreItem } from "./score/sections";

const ok = (json: unknown): ModelResult => ({ ok: true, json, model: "fake" });
const req = (purpose: string, user: object, tier: ModelRequest["tier"] = "fast"): ModelRequest =>
  ({ tier, task: "plan", purpose, system: `Answer ${purpose}.`, schema: { type: "object" }, maxTokens: 1000, user: JSON.stringify(user) });

describe("a joint call", () => {
  it("keeps each question's instructions, input and answer shape in its own section, and splits the answer back", () => {
    const parts = [{ id: "a", req: req("a", { x: 1 }) }, { id: "b", req: req("b", { y: 2 }, "balanced") }];
    const joint = jointRequest(parts, "both");
    expect(joint.tier).toBe("balanced");
    expect(joint.maxTokens).toBe(2000);
    expect(partsOf(joint)!.map((p) => [p.id, p.req.system, JSON.parse(p.req.user)])).toEqual([["a", "Answer a.", { x: 1 }], ["b", "Answer b.", { y: 2 }]]);
    const back = splitAnswer(parts, ok({ sections: { a: { n: 1 } } }));
    expect(back[0]).toEqual({ ok: true, json: { n: 1 }, model: "fake" });
    expect(back[1]).toMatchObject({ ok: false, code: "invalid_output" });
    expect(splitAnswer(parts, { ok: false, code: "timeout", message: "late" }).every((r) => !r.ok && r.code === "timeout")).toBe(true);
  });

  it("asks the questions queued before it is sent in one call, one question alone as it is, and one after it alone", async () => {
    const seen: string[] = [];
    const fake = byParts(async (r) => ok({ asked: r.purpose }));
    const ask = async (r: ModelRequest) => { seen.push(r.purpose!); return fake(r); };
    const j = jointAsk(ask, "together");
    const a = j.ask(req("first", {})), b = j.ask(req("second", {}));
    await j.send();
    expect([(await a), (await b)].map((r) => r.ok && r.json)).toEqual([{ asked: "first" }, { asked: "second" }]);
    expect(await j.ask(req("late", {}))).toEqual(ok({ asked: "late" }));
    expect(seen).toEqual(["together", "late"]);
    const one = jointAsk(ask, "together"), c = one.ask(req("alone", {}));
    await one.send();
    expect((await c).ok).toBe(true);
    expect(seen.at(-1)).toBe("alone");
  });

  it("is counted once, by its own purpose", async () => {
    const before = { ...modelStats.byPurpose };
    const j = jointAsk(counted(byParts(async () => ok({}))), "counted together");
    j.ask(req("x", {}));
    j.ask(req("y", {}));
    await j.send();
    expect(callsSince(before)).toEqual({ "counted together": 1 });
  });
});

describe("the scores' requests", () => {
  const atom = (day: string, n: number): ScoreItem => ({ kind: "plates", key: `${day}:${n}`, at: `${day}:${n}`, input: {}, day });
  it("hold whole days together, split by days only past the cap", () => {
    const small = [atom("2026-12-02", 0), atom("2026-12-01", 0), atom("2026-12-01", 1)];
    expect(itemCalls(small).map((c) => c.length)).toEqual([3]);
    const half = Math.ceil(QUESTIONS_PER_CALL / 2) + 1;
    const big = ["2026-12-01", "2026-12-02", "2026-12-03"].flatMap((d) => Array.from({ length: half }, (_, i) => atom(d, i)));
    expect(itemCalls(big).map((c) => [...new Set(c.map((x) => x.day))].length)).toEqual([1, 1, 1]);
    expect(itemCalls(Array.from({ length: QUESTIONS_PER_CALL + 1 }, (_, i) => atom("2026-12-01", i))).map((c) => c.length)).toEqual([QUESTIONS_PER_CALL, 1]);
  });
});
