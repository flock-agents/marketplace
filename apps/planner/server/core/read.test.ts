// The read's prompt and schema: the wording the live-run fixes hold (docs/2026-12-02-v5-live-run-fixes.md §1, §2).
import { describe, expect, it } from "bun:test";
import { READ_SCHEMA, READ_SYSTEM } from "./read";

describe("plan_ok wording", () => {
  it("accepts the plan for now, with a question, and asks nothing of the family's words", () => {
    expect(READ_SYSTEM).toContain("looks good to go");
    expect(READ_SYSTEM).toContain("go with this for now");
    expect(READ_SYSTEM).toContain("we'll decide on Saturday");
  });
  it("has a plan_range with from and to", () => {
    const p = (READ_SCHEMA.properties as Record<string, { properties?: Record<string, unknown> }>).plan_range;
    expect(p.properties).toHaveProperty("from");
    expect(p.properties).toHaveProperty("to");
    expect(READ_SYSTEM).toContain('"plan_range"');
  });
});
