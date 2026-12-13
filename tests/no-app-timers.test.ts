// Apps never poll (Flock spec 2026-12-13 apps-event-based-no-polling, section 4): no app keeps a recurring timer of its own, and
// no declared routine runs more often than hourly ("is anything due yet?" loops belong in platform.jobs). The timer check is the
// app build's own (findAppTimers in Flock's app-build-tools). Needs FLOCK_DIR=<Flock checkout>, as row-keeping-check does.
import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "fs";
import { join } from "path";

const flockDir = process.env.FLOCK_DIR;
if (!flockDir) throw new Error("Set FLOCK_DIR to a Flock checkout (it supplies the app build tools, as for test:apps).");
const { findAppTimers, appTimersError } = await import(join(flockDir, "flock-app/packages/app-build-tools/lib/bundle-server.ts"));

const APPS = join(import.meta.dir, "..", "apps");
/** Every app folder (a .gitkeep or other file beside them is not an app). */
const appDirs = readdirSync(APPS, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();

interface DeclaredRoutine { id?: string; schedule?: string; trigger?: { type?: string; cron?: string } }
const cronOf = (r: DeclaredRoutine): string | undefined => r.schedule ?? (r.trigger?.type === "schedule" ? r.trigger.cron : undefined);

/** A cron runs at most once an hour when its minute field names one minute. */
const fasterThanHourly = (cron: string): boolean => !/^\d{1,2}$/.test(cron.trim().split(/\s+/)[0] ?? "");

describe("fasterThanHourly", () => {
  it("passes one minute per hour or less often", () => {
    for (const c of ["0 7 * * *", "30 6-22 * * *", "17 * * * *", "0 9 * * 1-5"]) expect(fasterThanHourly(c)).toBe(false);
  });
  it("flags every-n-minutes, lists and ranges of minutes", () => {
    for (const c of ["*/15 * * * *", "* * * * *", "0,30 * * * *", "0-59/20 * * * *"]) expect(fasterThanHourly(c)).toBe(true);
  });
});

describe("apps never poll", () => {
  it("finds the apps", () => expect(appDirs.length).toBeGreaterThan(0));

  for (const app of appDirs) {
    it(`${app}: no recurring timer in its own source`, () => {
      const hits = findAppTimers(join(APPS, app));
      expect(hits.length ? appTimersError(hits) : "").toBe("");
    });

    it(`${app}: no declared routine runs more often than hourly`, () => {
      const manifest = join(APPS, app, "flock.app.json");
      if (!existsSync(manifest)) return;
      const routines: DeclaredRoutine[] = JSON.parse(readFileSync(manifest, "utf8")).routines ?? [];
      const fast = routines.filter((r) => { const cron = cronOf(r); return cron !== undefined && fasterThanHourly(cron); })
        .map((r) => `${r.id}: ${cronOf(r)}`);
      expect(fast).toEqual([]);
    });
  }
});
