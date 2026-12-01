// The tier table (modelTiers.ts): one place for every call's tier; a purpose not in it is asked on balanced and logged, never a
// failure. A second check only reports the purposes the code asks with that the table does not name (never fails).
import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_TIER, TIERS, tierOf } from "./modelTiers";
import { clearRuleImpacts, ruleImpacts } from "./ruleImpact";
import { SECTION_PURPOSE } from "./score/sections";
import { REQUIREMENTS_PURPOSE } from "./requirements";
import { DIAGNOSE_PURPOSE } from "./planLoop";
import { CHECK_PURPOSES } from "./factChecks";

describe("the tier table", () => {
  it("a purpose not in the table is asked on balanced and logged, never thrown", () => {
    clearRuleImpacts();
    expect(tierOf("meal plan: something new")).toBe(DEFAULT_TIER);
    expect(DEFAULT_TIER).toBe("balanced");
    expect(ruleImpacts("tier.default").map((e) => e.quote)).toEqual(["meal plan: something new"]);
  });
  it("no best model for now (the rare, high-impact calls on balanced); a batch number never changes a tier", () => {
    expect(Object.values(TIERS).filter((t) => t === "best")).toEqual([]);
    expect([tierOf(DIAGNOSE_PURPOSE), tierOf(REQUIREMENTS_PURPOSE), tierOf("update: feedback action plan")]).toEqual(["balanced", "balanced", "balanced"]);
    expect(tierOf("setup: contains 2/3")).toBe(TIERS["setup: contains"]);
    expect([tierOf(SECTION_PURPOSE.plates), tierOf(SECTION_PURPOSE.variety), tierOf(SECTION_PURPOSE.requirements), tierOf(SECTION_PURPOSE.activities)]).toEqual(["balanced", "balanced", "balanced", "fast"]);
    for (const p of Object.values(CHECK_PURPOSES)) expect(tierOf(p)).toBe("balanced");
  });
  it("report: purposes the code asks with that the table does not name (never fails)", () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name))
      : e.name.endsWith(".ts") && !/\.(test|fixture)\.ts$/.test(e.name) ? [join(dir, e.name)] : []));
    const said = new Set(files(import.meta.dir).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/(?:purpose|tierOf)\(?:?\s*"((?:meal plan|update|setup): [^"]+)"/g)].map((m) => m[1])));
    const missing = [...said].filter((p) => !TIERS[p]);
    if (missing.length) console.log(`[tiers] purposes not in the table (asked on ${DEFAULT_TIER}): ${missing.join("; ")}`);
    expect(Array.isArray(missing)).toBe(true);
  });
});
