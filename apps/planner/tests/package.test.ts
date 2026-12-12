// The package itself, beside the app: the marketplace manifest is never copied into an app, so the check that it names the
// same version and Flock as flock.app.json runs here, not in the app's server tests.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

const json = (f: string) => JSON.parse(readFileSync(join(import.meta.dir, "..", f), "utf8"));

describe("planner package", () => {
  it("the marketplace manifest names the same version and Flock as flock.app.json", () => {
    const manifest = json("flock.app.json"), market = json("flock.marketplace.json");
    expect(market.version).toBe(manifest.version);
    expect(market.minFlockVersion).toBe(manifest.minFlockVersion);
  });
});
