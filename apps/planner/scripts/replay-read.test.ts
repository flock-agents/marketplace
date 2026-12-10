// replay-read on local lines (--lines): each saved shape is printed next to its line's number, never the line's words.
import { describe, expect, it } from "bun:test";
import { fakeModel } from "../server/core/fakeModel.fixture";
import { QUESTIONS } from "../server/setupQuestions";
import { replayRead } from "./replay-read";

describe("replay-read --lines", () => {
  it("reports the shapes each line saved by its number, without the line's words", async () => {
    const fake = fakeModel({ read: [
      { answered: QUESTIONS.map((q) => q.id), touches: [], saved: ["noted"] },
      { answered: [], touches: [], saved: ["saved"], needs: { upsert: [{ node: "household", text: "no meat or fish", hard: true, scope: "plate", shape: { exclude: [{ group: "meat" }] } }] } },
    ] });
    const lines = [{ who: "Parent A", text: "hello there, secret words" }, { who: "Parent A", text: "we are vegetarian, secret words" }];
    const { report } = await replayRead("x", { model: fake as never, now: new Date("2026-12-01T10:00:00"), local: { lines, src: [11, 27], facts: {} } });
    expect(report).toContain("- line 11: (nothing saved)");
    expect(report).toMatch(/- line 27: \n  - household \[\]: \{"exclude":\[\{"group":"meat"\}\]\}/);
    expect(report).not.toContain("secret words");
  });
});
