import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { coachRoutine } from "./routines";

type Wake = { message: string; data: unknown };
function context(result: { ok: true } | { ok: false; reason: string } = { ok: true }) {
  const wakes: Wake[] = [];
  return { wakes, ctx: { wakeAgent: async (message: string, data?: unknown) => { wakes.push({ message, data }); return result as never; } } };
}

describe("coachRoutine", () => {
  it("spends no model run until the app is set up", async () => {
    const { wakes, ctx } = context();
    await coachRoutine(() => false, "Time for today's plan.", () => "/a/fit/api")(ctx);
    expect(wakes).toEqual([]);
  });
  it("wakes the coach with the message and the app's API path once set up", async () => {
    const { wakes, ctx } = context();
    await coachRoutine(() => true, "Time for today's plan.", () => "/a/fit/api")(ctx);
    expect(wakes).toEqual([{ message: "Time for today's plan.", data: { api: "/a/fit/api" } }]);
  });
  it("fails the run when the coach cannot be woken", async () => {
    const { ctx } = context({ ok: false, reason: "agent_busy" });
    await expect(coachRoutine(() => true, "x", () => "/a/fit/api")(ctx)).rejects.toThrow("agent_busy");
  });
});

// Owner 2026-12-21: the app informs the agent; the agent decides whether, what and how to tell the person, and may say nothing.
describe("what the routines hand the coach", () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "flock.app.json"), "utf8"));
  for (const id of ["tracker-sync", "daily-plan", "weekly-review"])
    it(`${id}: whether, what and how to say it is the coach's, and quiet is an answer`, () => {
      const prompt = manifest.routines.find((r: { id: string }) => r.id === id).prompt as string;
      expect(prompt).toMatch(/what and how is yours to decide/);
      expect(prompt).toMatch(/the numbers (stay )?(exactly )?as (given|you read them|they are in the plan)/);
      expect(prompt).toContain("reply exactly NOTHING_NEW");
      expect(prompt).not.toMatch(/send (them|the person) one short/i);
    });
});
