// The morning digest informs the agent; whether, what and how to tell the owner is the agent's (owner 2026-12-21).
import { expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";

test("morning-digest: the agent decides whether, what and how, and a quiet morning says nothing", () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "..", "flock.app.json"), "utf8"));
  const prompt = manifest.routines.find((r: { id: string }) => r.id === "morning-digest").prompt as string;
  expect(prompt).toContain("Whether to tell them, what and how is yours to decide; names, dates, times and links stay exactly as given.");
  expect(prompt).toContain("reply exactly NOTHING_NEW");
  expect(prompt).not.toMatch(/say so in one line|give the owner a/i);
});
