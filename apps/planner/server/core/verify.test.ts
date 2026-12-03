// The read's one check (read.ts verifyStep): after a read that saved something, one call sees the lines and what was saved and
// returns corrections, applied once through the same edit path; a read that saved nothing has no check; a check that does not
// answer leaves the lines unread (never saved unchecked). And the reply sees the family's earlier answers and saved needs.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel } from "./fakeModel.fixture";
import { NEED_RULES, READ_SYSTEM, VERIFY_SYSTEM } from "./read";
import { replyPrompt } from "./reply";

const NOW = () => new Date("2026-12-01T10:00:00");
const LINE = [{ id: "a", who: "Yogesh", text: "evani likes extra ghee on her chapati" }];
const BLANKET = { needs: { upsert: [{ node: "evani", text: "extra ghee", hard: false, scope: "plate", said: { quote: "extra ghee on her chapati", by: "Yogesh" } }] },
  touches: [], answered: [], saved: ["Evani likes extra ghee"] };

describe("the read's check", () => {
  it("corrects what the read saved once: a blanket need becomes the conditional one", async () => {
    const model = fakeModel({ read: [BLANKET], verify: [(req: { user: string }) => {
      expect(req.user).toContain("New lines:\nYogesh: evani likes extra ghee on her chapati");
      expect(req.user).toContain("What the read saved from them:");
      return { needs: { remove: ["extra-ghee"], upsert: [{ node: "evani", text: "When there is roti or chapati, add ghee to hers", hard: false, scope: "plate", when: ["roti", "chapati"] }] } };
    }] });
    const k = await boot({ model, now: NOW });
    await k.op("tell", { lines: LINE });
    expect(model.purposes()).toEqual(["read", "verify"]);
    expect(model.calls[1].tier).toBe("fast");
    const evani = k.planner.week.households.load().household.tree.find((n) => n.id === "evani")!;
    expect(evani.needs.map((x) => [x.text, x.when])).toEqual([["When there is roti or chapati, add ghee to hers", ["roti", "chapati"]]]);
  });

  it("no check when the read saved nothing", async () => {
    const model = fakeModel({ read: [{ touches: [], answered: [], saved: [] }] });
    const k = await boot({ model, now: NOW });
    await k.op("tell", { lines: [{ id: "b", who: "Yogesh", text: "ok thanks" }] });
    expect(model.purposes()).toEqual(["read"]);
  });

  it("a check that does not answer saves nothing: the lines are read again next time", async () => {
    const model = fakeModel({ read: [BLANKET], verify: [] });
    const k = await boot({ model, now: NOW });
    const r = await k.op("tell", { lines: LINE });
    expect(JSON.stringify(r)).toContain("not_read_yet");
    expect(k.planner.week.households.load().household.tree.find((n) => n.id === "evani")).toBeUndefined();
  });

  it("the read and its check share the need rules: dish conditions, split needs, patterns, no duplicates", () => {
    for (const system of [READ_SYSTEM, VERIFY_SYSTEM]) expect(system).toContain(NEED_RULES);
    expect(NEED_RULES).toContain("A preference about a dish holds only when that dish is in the meal");
    expect(NEED_RULES).toContain("Break a mixed need into its parts");
    expect(READ_SYSTEM).toContain("A visit already saved is changed by its id, never saved again");
  });
});

describe("the reply's question", () => {
  it("sees the family's earlier answers and their saved needs, and asks only an open choice", () => {
    const p = replyPrompt({ asked: [], understood: [], planQuestion: null, changed: "", plan: "(plan)", unresolved: ["Tuesday breakfast: eggs"], readQuestion: null,
      earlier: ["Yogesh: breakfast is mostly eggs"], needs: "- breakfast-eggs (Household): breakfast is mostly eggs", questionsAsked: [] });
    expect(p.user).toContain("What the family already answered (earlier lines):\nYogesh: breakfast is mostly eggs");
    expect(p.user).toContain("Their saved needs:\n- breakfast-eggs (Household): breakfast is mostly eggs");
    expect(p.system).toContain("never about something they already answered");
  });
});
