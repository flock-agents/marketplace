// Renders the step-kinds table (server/kinds.ts, the list plan_done checks against) into server/plan-prep-prompt.md. Run after
// editing the kinds: `bun tests/embed-prompt.ts`. server/manifest.test.ts fails when they drift.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { kindTable } from "../server/kinds";

const root = join(import.meta.dir, "..");
const mdPath = join(root, "server", "plan-prep-prompt.md");
const markers = /<!-- kinds -->[\s\S]*?<!-- \/kinds -->/;
const source = readFileSync(mdPath, "utf8");
if (!markers.test(source)) throw new Error("plan-prep-prompt.md has no <!-- kinds --> marker pair");
const rendered = source.replace(markers, () => `<!-- kinds -->\n${kindTable()}\n<!-- /kinds -->`);
writeFileSync(mdPath, rendered);
