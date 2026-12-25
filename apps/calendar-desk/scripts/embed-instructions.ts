// Renders the kinds table (server/kinds.ts) into planning-instructions.md, which the evals read; the app sends it no more.
// Run after editing the kinds: `bun run scripts/embed-instructions.ts`. manifest.test.ts fails when they drift.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { kindTable } from "../server/kinds";

const root = join(import.meta.dir, "..");
// The kinds table is rendered from server/kinds.ts, the list the validator uses; the .md shows it too.
const mdPath = join(root, "planning-instructions.md");
const markers = /<!-- kinds -->[\s\S]*?<!-- \/kinds -->/;
const source = readFileSync(mdPath, "utf8");
if (!markers.test(source)) throw new Error("planning-instructions.md has no <!-- kinds --> marker pair");
const rendered = source.replace(markers, () => `<!-- kinds -->\n${kindTable()}\n<!-- /kinds -->`);
writeFileSync(mdPath, rendered);
