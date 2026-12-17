/**
 * NO EM DASHES IN SHIPPED TEXT (owner rule). Nothing a person or an agent sees at runtime carries an em dash: prompts,
 * skills, app UI strings, templates and catalogs. Write a comma, colon, full stop or parentheses instead
 * (never an en dash or "--"). Code that must still read an em dash in incoming text writes it as "\u2014".
 * Comment lines in code, scripts and pages (//, /*, *, #, <!-- and block comments) are not shipped text and are skipped.
 */
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join, resolve } from "path";

const REPO = resolve(import.meta.dir, "..");
const EM_DASH = "\u2014";
const JSON_ESCAPE = "\\" + "u2014";

const SCOPE = ["apps", "skills", "templates", "catalog.json"];
const TEXT_FILE = /\.(ts|tsx|js|mjs|cjs|md|mdx|json|html)$/;
const NOT_SHIPPED =
  /(^|\/)(__tests__|tests?|evals?|fixtures?|scripts|_archived|docs|node_modules)\/|\.(test|spec)\.[jt]sx?$|\.fixture\.json$|(^|\/)(CHANGELOG|README|DESIGN|SPEC|AGENTS|CLAUDE)\.md$|\.(DESIGN|SPEC)\.md$/;
const CODE_FILE = /\.(ts|tsx|js|mjs|cjs|html|sh|py)$/;
const SCRIPT_FILE = /\.(sh|py)$/;

function shippedFiles(): string[] {
  const r = Bun.spawnSync(["git", "ls-files", "-z", "--", ...SCOPE], { cwd: REPO });
  return r.stdout.toString().split("\0").filter((p) => p && TEXT_FILE.test(p) && !NOT_SHIPPED.test(p));
}

/** The lines of a code file that are not comments, with their line numbers. */
function codeLines(text: string, hashComments: boolean): [number, string][] {
  const out: [number, string][] = [];
  let inBlock = false;
  text.split("\n").forEach((line, i) => {
    const t = line.trim();
    if (inBlock) { inBlock = !line.includes("*/"); return; }
    if (t.startsWith("//") || t.startsWith("*") || t.startsWith("<!--") || (hashComments && t.startsWith("#"))) return;
    if (t.startsWith("/*") || t.startsWith("{/*")) { inBlock = !t.includes("*/"); return; }
    out.push([i + 1, line.replace(/\/\*.*?\*\//g, "").replace(/\s\/\/\s.*$/, "")]);
  });
  return out;
}

/** A JSON file's text with its escaped em dashes decoded, so they count as the character they ship as. */
const decoded = (path: string, text: string): string => (path.endsWith(".json") ? text.replaceAll(JSON_ESCAPE, EM_DASH) : text);

function hits(path: string): string[] {
  const text = decoded(path, readFileSync(join(REPO, path), "utf8"));
  if (!text.includes(EM_DASH)) return [];
  const lines: [number, string][] = CODE_FILE.test(path) ? codeLines(text, SCRIPT_FILE.test(path)) : text.split("\n").map((l, i) => [i + 1, l]);
  return lines.filter(([, l]) => l.includes(EM_DASH)).map(([n, l]) => `${path}:${n}: ${l.trim().slice(0, 120)}`);
}

describe("shipped text", () => {
  test("has no em dash", () => {
    expect(shippedFiles().flatMap(hits)).toEqual([]);
  });
});
