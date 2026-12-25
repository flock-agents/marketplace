// apps/calendar-desk/tests/manifest.test.ts: the package itself (manifests, instructions), never copied into an app.
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { kindTable } from "../server/kinds";

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../flock.app.json"), "utf-8"));

describe("Calendar Desk manifest lifecycle", () => {
  test("initializes an account only after Email Desk has (its dated facts come from Email Desk's read)", () => {
    expect(manifest.lifecycle.initializeAfter).toEqual(["email-desk"]);
  });

  test("says why it is waiting, in plain words", () => {
    expect(manifest.lifecycle.waiting).toEqual({ title: "Calendar", message: "Waiting for your inbox to be read first" });
  });

  test("its hooks: no tick, there is no routine to run", () => {
    expect(manifest.lifecycle.initialize).toBe(true);
    expect(manifest.lifecycle.tick).toBeUndefined();
    expect(manifest.lifecycle.progress).toBe(true);
  });
});

const planning = readFileSync(join(import.meta.dir, "../planning-instructions.md"), "utf8");

describe("Flock prepares the events (3.2)", () => {
  test("declares an empty routine list, so Flock takes an older version's routines away, and wakes nobody", () => {
    expect(manifest.routines).toEqual([]);   // a missing list would leave them running
    expect(manifest.agentInterface.intents ?? []).toEqual([]);
  });
  test("still answers a plan or a meeting an older version handed over", () => {
    const d = (name: string) => manifest.agentInterface.operations.find((o: any) => o.name === name).description as string;
    for (const name of ["plan_events_done", "meeting_prep_done"]) expect(d(name)).toStartWith("Only to answer a");
    expect(d("plan_events_done")).toMatch(/event:'e1', ?type,/);
    expect(d("plan_events_done")).toMatch(/steps:\[\{key, ?kind, ?title/);
  });
  test("the planning rules kept for the evals show the kinds table as plan_events_done checks it", () => {
    expect(planning.match(/<!-- kinds -->\n([\s\S]*?)\n<!-- \/kinds -->/)![1]).toContain(kindTable());
  });
});

describe("Private Calendar 3.0 (event store, step 3)", () => {
  test("is a kit app (one shared build per version) and needs the Flock that prepares events, in flock.app.json and flock.marketplace.json", () => {
    const marketplace = JSON.parse(readFileSync(join(import.meta.dir, "../flock.marketplace.json"), "utf-8"));
    expect(manifest.assemble).toBe(true);
    expect(manifest.version).toBe(marketplace.version);
    expect(manifest.processConfig).toEqual({ command: "bun", args: ["server/index.js"], healthCheckPath: "/api/health" });
    expect(manifest.minFlockVersion).toBe("0.37.1-beta.9");
    expect(marketplace.minFlockVersion).toBe("0.37.1-beta.9");
  });
  test("is the Private Calendar, keeps the calendar-desk slug so existing copies upgrade, and declares the event store", () => {
    expect(manifest.name).toBe("Private Calendar");
    expect(manifest.slug).toBe("calendar-desk");
    expect(manifest.events).toBe(true);
    expect(manifest.visibility).toBe("headless");
    expect(manifest.description).toContain("Google Calendar into your calendar in Flock");
  });
  test("has no event tools: agents add, change and cancel events with Flock's own tools", () => {
    const names = manifest.agentInterface.operations.map((o: any) => o.name);
    for (const gone of ["add_event", "update_event", "cancel_event"]) expect(names).not.toContain(gone);
    const text = manifest.agentInterface.instructions as string;
    expect(text).not.toMatch(/add_event|update_event|cancel_event/);
    expect(text).toContain("event_put");
    expect(text).toContain("never writes to Google");
    expect(JSON.stringify(manifest)).not.toMatch(/set_private|list_private/);
  });
});
