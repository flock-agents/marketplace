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

describe("directory phones and drawings", () => {
  // The kit's phone check (app-kit src/shape/values.ts): digits with spaces, hyphens, dots or brackets and a leading +; 3 to 15 digits.
  const isPhone = (v: string) => /^\+?[0-9 ()\-.]{3,30}$/.test(v) && /^\d{3,15}$/.test(v.replace(/\D/g, ""));
  it("every sample phone passes the phone field's check", () => {
    for (const p of sampleEntries().map((r) => r.phone).filter((x): x is string => !!x)) expect(isPhone(p.trim())).toBe(true);
  });
  it("every suggested kind but Other has a drawing the app carries", async () => {
    const page = await Bun.file(new URL("../../pages/gallery.json", import.meta.url)).json();
    const manifest = await Bun.file(new URL("../../flock.app.json", import.meta.url)).json();
    const pictures = page[0].props.view.placeholder.pictures as Record<string, string>;
    for (const k of KINDS.filter((x) => x !== "Other")) expect(pictures[k]).toBeTruthy();
    for (const o of [...Object.values(pictures), page[0].props.view.placeholder.default]) expect(manifest.objects).toContain(o);
  });
});
