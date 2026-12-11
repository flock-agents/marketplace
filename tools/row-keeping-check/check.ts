// bun tools/row-keeping-check/check.ts [app ...]   (FLOCK_DIR=<Flock checkout>; no app names: every kit app with a schema)
// Fails when an app's current version would lose rows of any released version's data (how: lib.ts; reviewed exceptions: exceptions.json).
import { existsSync } from "fs";
import { join } from "path";
import { REPO, checkApp, kitAppsWithSchema } from "./lib";

const flockDir = process.env.FLOCK_DIR;
if (!flockDir || !existsSync(join(flockDir, "flock-app", "packages", "app-kit"))) {
  console.error("Set FLOCK_DIR to a Flock checkout (it supplies the app kit, as for test:apps).");
  process.exit(2);
}
const apps = process.argv.slice(2).length ? process.argv.slice(2) : kitAppsWithSchema();
let failed = 0;
for (const slug of apps) {
  const { checked, failures } = await checkApp(slug, join(REPO, "apps", slug), flockDir);
  console.log(`${failures.length ? "FAIL" : "ok  "} ${slug}: ${checked.length} released versions checked`);
  for (const f of failures) console.log(`     ${f}`);
  if (failures.length) failed++;
}
process.exit(failed ? 1 : 0);
