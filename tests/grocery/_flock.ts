// What the grocery tests borrow from a Flock checkout (FLOCK_APP_DIR=<flock>/flock-app).
//
// The grocery skills' scripts import Flock's shared skill helpers as `../../_shared/<name>`: an
// installed skill sits next to Flock's own `skills/_shared/`, which this repo does not have. With
// FLOCK_APP_DIR set, those imports are pointed at `<FLOCK_APP_DIR>/skills/_shared/` (the Bun plugin
// below), and the page tests drive Chromium with that checkout's playwright-core. Without it, every
// test that imports a script is skipped (the file checks still run) and the reason is printed once.
import { plugin } from "bun";
import { existsSync, readFileSync } from "fs";
import { join } from "path";

export const appDir = process.env.FLOCK_APP_DIR || "";
export const sharedDir = appDir ? join(appDir, "skills", "_shared") : "";
/** Flock's shared skill helpers, as the grocery scripts need them (real input arrived in Flock 0.24.0). */
export const hasShared = !!sharedDir && existsSync(join(sharedDir, "_realInput.ts"));
export const playwrightPath = appDir ? join(appDir, "node_modules", "playwright-core") : "";
export const canBrowse = hasShared && existsSync(playwrightPath);

/** A skill script's import of Flock's shared helpers: `"../../_shared/<name>"`. */
const SHARED_IMPORT = /(["'])(?:\.\.\/)+_shared\//g;
/** This repo's skill scripts. */
const SKILL_SCRIPT = /\/skills\/[^/]+\/scripts\/[^/]+\.ts$/;

if (hasShared) {
  // Bun's runtime plugins do not re-resolve a relative import, so each skill script is loaded with
  // its `../../_shared/` imports pointed at the checkout's `skills/_shared/`.
  plugin({
    name: "flock-skills-shared",
    setup(build) {
      build.onLoad({ filter: SKILL_SCRIPT }, ({ path }) => ({
        contents: readFileSync(path, "utf8").replace(SHARED_IMPORT, `$1${sharedDir}/`),
        loader: "ts",
      }));
    },
  });
}

/**
 * Flock's `flock-mark` selector engine (flock-app/server/src/browser/page-marks.ts), as Flock registers it before any
 * browser starts: from Flock 0.35.1 a script's marks are kept on Flock's own `window.__flockMarks`, out of the page's
 * sight, and a click step names one as `flock-mark=<name>`. A checkout before that marks with attributes and needs none.
 */
export async function registerFlockMarks(selectors: { register(name: string, script: () => unknown, options?: { contentScript?: boolean }): Promise<void> }): Promise<void> {
  if (!readFileSync(join(sharedDir, "_realInput.ts"), "utf8").includes("flock-mark=")) return;
  await selectors.register("flock-mark", () => {
    const markOf = (name: string): Element | null => {
      const e = (window as any).__flockMarks?.[name];
      return e && e.isConnected ? e : null;
    };
    return {
      query: (_root: Element, name: string) => markOf(name),
      queryAll: (_root: Element, name: string) => { const e = markOf(name); return e ? [e] : []; },
    };
  }, { contentScript: true });
}

let told = false;
/** Says once why the script tests are skipped. */
export function sayWhySkipped(): void {
  if (told) return;
  told = true;
  if (!hasShared) console.warn(`[tests/grocery] script tests skipped: ${appDir ? `${sharedDir} has no _realInput.ts (needs Flock 0.24.0 or later)` : "FLOCK_APP_DIR is not set"}. Run: FLOCK_APP_DIR=<flock>/flock-app bun test ./tests/grocery`);
  else if (!canBrowse) console.warn(`[tests/grocery] page tests skipped: no playwright-core in ${appDir}/node_modules (run bun install there).`);
}
