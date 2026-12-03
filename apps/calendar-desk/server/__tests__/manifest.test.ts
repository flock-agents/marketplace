// apps/calendar-desk/server/__tests__/manifest.test.ts
import { describe, test, expect } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import { kindTable } from "../kinds";

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../../flock.app.json"), "utf-8"));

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
    expect(intent.instructions).toBe(readFileSync(join(import.meta.dir, "../../planning-instructions.md"), "utf8"));
    expect(intent.payloadSchema.required).toEqual(["planId", "events"]);
  });
  test("the prompt's kind table is rendered from kindTable(), in the .md and in the embedded copy", () => {
    const intent = manifest.agentInterface.intents.find((i: any) => i.name === "plan_events");
    const md = readFileSync(join(import.meta.dir, "../../planning-instructions.md"), "utf8");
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
  test("declares the hourly Plan upcoming events routine and the plan_events_done operation", () => {
    expect(manifest.routines.find((r: any) => r.id === "event-planning")).toMatchObject({ name: "Plan upcoming events", trigger: { type: "schedule", cron: "30 * * * *" }, executionMode: "app-relay" });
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

describe("Calendar Desk own events (final review I2, I3, M2)", () => {
  const op = (name: string) => manifest.agentInterface.operations.find((o: any) => o.name === name).description as string;
  test("needs the Flock that routes events to it (0.26.0-beta.1), in flock.app.json and flock.marketplace.json", () => {
    const marketplace = JSON.parse(readFileSync(join(import.meta.dir, "../../flock.marketplace.json"), "utf-8"));
    expect(manifest.minFlockVersion).toBe("0.26.0-beta.1");
    expect(marketplace.minFlockVersion).toBe("0.26.0-beta.1");
  });
  test("cancel_event describes reason handed_over; add_event and update_event describe HANDED_OVER and endDate", () => {
    expect(op("cancel_event")).toContain("reason");
    expect(op("cancel_event")).toContain("handed_over");
    for (const name of ["add_event", "update_event"]) {
      expect(op(name)).toContain("HANDED_OVER");
      expect(op(name)).toContain("send_event_to_group");
      expect(op(name)).toContain("endDate");
    }
  });
  test("update_event names REF_HELD, not CONFLICT", () => {
    expect(op("update_event")).toContain("REF_HELD");
    expect(op("update_event")).not.toContain("CONFLICT");
  });
  test("the Calendar updates instructions leave the hand-over cancel to Flock, forward a HANDED_OVER update, and say nothing of marking private", () => {
    const text = manifest.agentInterface.instructions as string;
    expect(text).not.toContain("reason handed_over");
    expect(text).toContain("do not cancel_event");
    expect(text).toContain("HANDED_OVER");
    expect(text).not.toContain("set_private");
    expect(JSON.stringify(manifest)).not.toMatch(/set_private|list_private/);
  });
  test("cancel_event tells the PA never to call it after send_event_to_group (Flock does)", () => {
    expect(op("cancel_event")).toContain("Never call this after send_event_to_group");
  });
});
