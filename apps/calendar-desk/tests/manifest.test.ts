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

  test("the hooks it declared before are unchanged", () => {
    expect(manifest.lifecycle.initialize).toBe(true);
    expect(manifest.lifecycle.tick).toBe(true);
    expect(manifest.lifecycle.progress).toBe(true);
  });
});

describe("Calendar Desk manifest planning", () => {
  test("the plan_events intent carries planning-instructions.md verbatim (run scripts/embed-instructions.ts after editing it)", () => {
    const intent = manifest.agentInterface.intents.find((i: any) => i.name === "plan_events");
    expect(intent.instructions).toBe(readFileSync(join(import.meta.dir, "../planning-instructions.md"), "utf8"));
    expect(intent.payloadSchema.required).toEqual(["planId", "events"]);
  });
  test("the prompt's kind table is rendered from kindTable(), in the .md and in the embedded copy", () => {
    const intent = manifest.agentInterface.intents.find((i: any) => i.name === "plan_events");
    const md = readFileSync(join(import.meta.dir, "../planning-instructions.md"), "utf8");
    for (const text of [md, intent.instructions]) {
      const m = text.match(/<!-- kinds -->\n([\s\S]*?)\n<!-- \/kinds -->/);
      expect(m).not.toBeNull();
      expect(m![1]).toContain(kindTable());
    }
  });
  test("the instructions never mention the retired question, and explain the place pattern (amendment 1)", () => {
    const text = manifest.agentInterface.intents.find((i: any) => i.name === "plan_events").instructions as string;
    expect(text).not.toMatch(/`asked`|"answered"|held back|one-time question|Calendar Desk's question|wants the reminder/);
    expect(text).toContain("`pattern`");
    expect(text).toMatch(/only when none of the above exist/);
    expect(text).not.toMatch(/—/);
  });
  test("the plan_events rules fit Flock's per-intent limit (64k from flock 9f17f6213; 20k before dropped them silently)", () => {
    const intent = manifest.agentInterface.intents.find((i: any) => i.name === "plan_events");
    expect(intent.instructions.length).toBeLessThanOrEqual(64_000);
  });
  test("the plan_events_done description names each event's type and each step's kind", () => {
    const d = manifest.agentInterface.operations.find((o: any) => o.name === "plan_events_done").description as string;
    expect(d).toMatch(/event:'e1', ?type,/);
    expect(d).toMatch(/steps:\[\{key, ?kind, ?title/);
  });
  test("declares the daily Plan upcoming events and meeting prep routines (no is-it-due-yet cron) and the plan_events_done operation", () => {
    expect(manifest.routines.find((r: any) => r.id === "event-planning")).toMatchObject({ name: "Plan upcoming events", trigger: { type: "schedule", cron: "10 6 * * *" }, executionMode: "app-relay" });
    expect(manifest.routines.find((r: any) => r.id === "meeting-prep")).toMatchObject({ name: "Prepare me before meetings", trigger: { type: "schedule", cron: "5 6 * * *" }, executionMode: "app-relay" });
    expect(manifest.agentInterface.operations.find((o: any) => o.name === "plan_events_done")).toMatchObject({ invoke: "ops/plan_events_done" });
  });
});

describe("Calendar Desk copies", () => {
  test("the instructions name the app by {{appId}}, never by a fixed id", () => {
    for (const intent of manifest.agentInterface.intents) {
      expect(intent.instructions ?? "").not.toContain("/api/apps/calendar-desk/");
      expect(intent.instructions ?? "").not.toMatch(/calendar-desk:</);
    }
    for (const name of ["meeting_prep", "plan_events"]) {
      const intent = manifest.agentInterface.intents.find((i: any) => i.name === name);
      expect(intent.instructions).toContain("/api/apps/{{appId}}/ops/");
    }
  });
});

describe("Private Calendar 3.0 (event store, step 3)", () => {
  test("is a kit app (one shared build per version) and needs the Flock with app jobs, in flock.app.json and flock.marketplace.json", () => {
    const marketplace = JSON.parse(readFileSync(join(import.meta.dir, "../flock.marketplace.json"), "utf-8"));
    expect(manifest.assemble).toBe(true);
    expect(manifest.version).toBe(marketplace.version);
    expect(manifest.processConfig).toEqual({ command: "bun", args: ["server/index.js"], healthCheckPath: "/api/health" });
    expect(manifest.minFlockVersion).toBe("0.32.0-beta.1");
    expect(marketplace.minFlockVersion).toBe("0.32.0-beta.1");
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
