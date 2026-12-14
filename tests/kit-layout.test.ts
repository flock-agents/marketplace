// Every kit app's pages follow the kit's layout rules (Flock's COMPONENTS.md "Layout": no box inside a box, spacing from the
// scale, never an inline margin, padding or gap). The check is Flock's own (findLayout in app-kit/check/check-app.ts), the one a
// redeploy is held to. It reads a package as a kit app only once src/flock is assembled into it, so here each package is read
// through a view of its src/ with that marker added. Needs FLOCK_DIR=<Flock checkout>, as row-keeping-check does.
import { afterAll, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const flockDir = process.env.FLOCK_DIR;
if (!flockDir) throw new Error("Set FLOCK_DIR to a Flock checkout (it supplies the app kit, as for test:apps).");
const { findLayout, formatFindings } = await import(join(flockDir, "flock-app/packages/app-kit/check/check-app.ts"));

const APPS = join(import.meta.dir, "..", "apps");
/** The packages assembled on the kit that carry pages of their own. */
const kitApps = readdirSync(APPS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  .filter((app) => existsSync(join(APPS, app, "src")) && JSON.parse(readFileSync(join(APPS, app, "flock.app.json"), "utf8")).assemble === true);

const views = mkdtempSync(join(tmpdir(), "kit-layout-"));
afterAll(() => rmSync(views, { recursive: true, force: true }));

/** A folder whose src/ links each entry of the package's src/ and adds src/flock/VERSION, as an assembled app has it. */
function kitView(app: string): string {
  const view = join(views, app);
  mkdirSync(join(view, "src", "flock"), { recursive: true });
  for (const entry of readdirSync(join(APPS, app, "src"))) if (entry !== "flock") symlinkSync(join(APPS, app, "src", entry), join(view, "src", entry));
  writeFileSync(join(view, "src", "flock", "VERSION"), "0.0.0\n");
  return view;
}

describe("kit apps follow the layout rules", () => {
  it("finds the kit apps", () => expect(kitApps.length).toBeGreaterThan(0));
  for (const app of kitApps) {
    it(`${app}: no layout problem in its pages`, () => {
      const found = findLayout(kitView(app));
      expect(found.length ? formatFindings(found) : "").toBe("");
    });
  }
});
