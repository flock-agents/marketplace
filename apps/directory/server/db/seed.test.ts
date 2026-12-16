import { describe, it, expect } from "bun:test";
import { sampleBodies, sampleEntries, staggered } from "./seed";
import { KINDS } from "./schema";

describe("directory sample entries", () => {
  const rows = sampleEntries();
  it("are realistic, use only the suggested kinds, and carry no tags", () => {
    expect(rows.length).toBe(8);
    for (const r of rows) {
      expect(KINDS as readonly string[]).toContain(r.kind);
      expect(Object.keys(r)).not.toContain("tags");
      expect(r.name.toLowerCase()).not.toContain("lorem");
    }
  });
  it("covers several kinds, so the filter has something to filter", () => {
    expect(new Set(rows.map((r) => r.kind)).size).toBeGreaterThanOrEqual(6);
  });
  it("created_at strictly increases, so the seed order survives", () => {
    const at = staggered(new Date(2026, 9, 8, 10, 0, 0)).map((r) => r.created_at);
    for (let i = 1; i < at.length; i++) expect(at[i] > at[i - 1]).toBe(true);
  });
});

describe("directory sample bodies", () => {
  it("belong to sample entries", () => {
    const names = new Set(sampleEntries().map((r) => r.name));
    for (const n of Object.keys(sampleBodies)) expect(names.has(n)).toBe(true);
  });
});
