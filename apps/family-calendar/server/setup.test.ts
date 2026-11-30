// The calendar's setup, as the person picks "Reminders for the kids' school and activities" in the Butler's opening (owner
// 2026-11-30): how the school sends updates, a sign-in for a school app, then classes and activities outside school. One
// question at a time, the kids' names and ages from the sign-up page never asked again.
import { describe, it, expect } from "bun:test";
import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { boot } from "./testkit";

const ROOT = join(import.meta.dir, "..");
const manifest = JSON.parse(readFileSync(join(ROOT, "flock.app.json"), "utf8"));
const opNames: string[] = manifest.agentInterface.operations.map((o: { name: string }) => o.name);

const HOW = "How does the school send updates: a WhatsApp group, a school app (which one?), email or SMS?";
const ACTIVITIES = "Any classes or activities outside school, like swimming or music? Tell me whose, the day and the time.";
const KIDS = { "household.people": [{ name: "Agastya", relation: "kid", group: "child", age: 8 }, { name: "Mira", relation: "kid", group: "child", age: 5 }, { name: "spouse", relation: "spouse", group: "adult" }] };

describe("the setup in the manifest", () => {
  it("offers \"Reminders for the kids' school and activities\", second", () => {
    expect(manifest.agentInterface.offer).toEqual({ label: "Reminders for the kids' school and activities", order: 2 });
  });

  it("declares a setup: status, the calendar-setup skill, and its tools, each an operation the app declares", () => {
    const setup = manifest.agentInterface.setup;
    expect(setup).toEqual({ status: "status", skill: "calendar-setup", tools: ["status", "school_updates", "setup_answered", "add_events", "get_events"] });
    for (const op of [setup.status, ...setup.tools]) expect(opNames, op).toContain(op);
  });

  it("publishes the skill with setup: true and ships its instructions", () => {
    expect(manifest.publishedSkills.find((s: { id: string }) => s.id === "calendar-setup")).toMatchObject({ id: "calendar-setup", setup: true });
    expect(existsSync(join(ROOT, "skills", "calendar-setup", "instructions.md"))).toBe(true);
  });

  it("the skill holds the three questions word for word, and never asks the kids' names or ages", () => {
    const skill = readFileSync(join(ROOT, "skills", "calendar-setup", "instructions.md"), "utf8");
    expect(skill).toContain(HOW);
    expect(skill).toContain(ACTIVITIES);
    expect(skill).toContain("Never ask the kids' names or ages");
    expect(skill).not.toContain("—");
  });
});

describe("status: one question at a time", () => {
  it("first asks how the school sends updates, word for word, with the kids from the sign-up page", async () => {
    const k = await boot();
    k.tasks.setHousehold(KIDS);
    const s = await k.op("status", { person: "Shiva" });
    expect(s.done).toBe(false);
    expect(s.focus).toContain(HOW);
    expect(s.focus).toContain("Agastya (8)");
    expect(s.focus).toContain("Mira (5)");
    expect(s.focus).not.toContain("spouse");
    expect(s.focus).toContain("never ask their names or ages");
    expect(s.focus).not.toContain(ACTIVITIES);
  });

  it("works with no household facts (an older Flock) and says nothing about kids it does not know", async () => {
    const k = await boot();
    const s = await k.op("status", {});
    expect(s.done).toBe(false);
    expect(s.focus).toContain(HOW);
    expect(s.focus).not.toContain("Kids at home");
  });

  it("a school app named: the next step signs them in with the browser's sign_in, then the activities question", async () => {
    const k = await boot();
    const r = await k.op("school_updates", { channels: ["app"], app: "MyClassBoard", words: "They use MyClassBoard" });
    expect(r.ok).toBe(true);
    expect(r.say).toBeUndefined();
    let s = await k.op("status", {});
    expect(s.done).toBe(false);
    expect(s.focus).toContain("MyClassBoard");
    expect(s.focus).toContain("action sign_in");
    expect(s.focus).toContain("setup_answered { item: \"sign_in\" }");
    expect(s.focus).not.toContain(HOW);
    expect(s.focus).not.toContain(ACTIVITIES);
    // The address they gave goes in the sign-in step.
    await k.op("school_updates", { app_url: "https://tcis.myclassboard.com" });
    s = await k.op("status", {});
    expect(s.focus).toContain("https://tcis.myclassboard.com");
    expect((await k.op("setup_answered", { item: "sign_in" })).ok).toBe(true);
    s = await k.op("status", {});
    expect(s.focus).toContain(ACTIVITIES);
    expect(s.focus).not.toContain("action sign_in");
  });

  it("a sign-in they would rather leave is skipped, and the setup goes on", async () => {
    const k = await boot();
    await k.op("school_updates", { channels: ["app"], app: "Entab" });
    await k.op("setup_answered", { item: "sign_in", skipped: true });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
  });

  it("WhatsApp and email: no sign-in step; the save says in one line how each reaches the calendar (the PA's WhatsApp, Connect Gmail)", async () => {
    const k = await boot();
    const r = await k.op("school_updates", { channels: ["whatsapp", "email"], words: "class group on WhatsApp, and emails" });
    expect(r.ok).toBe(true);
    expect(r.say).toContain("WhatsApp");
    expect(r.say).toContain("Personal Assistant");
    expect(r.say).toContain("Connect Gmail");
    const s = await k.op("status", {});
    expect(s.focus).toContain(ACTIVITIES);
    expect(s.focus).not.toContain("sign_in");
  });

  it("SMS: they are asked to forward the school's messages", async () => {
    const k = await boot();
    const r = await k.op("school_updates", { channels: ["sms"] });
    expect(r.say).toContain("forward");
  });

  it("refuses a way the school sends updates that is not one of the four, and a school app with no name", async () => {
    const k = await boot();
    const bad = await k.op("school_updates", { channels: ["fax"] });
    expect(bad).toMatchObject({ code: "APP_REFUSED", status: 400 });
    expect(bad.error).toContain("whatsapp, app, email, sms");
    const noName = await k.op("school_updates", { channels: ["app"] });
    expect(noName).toMatchObject({ code: "APP_REFUSED", status: 400 });
    expect((await k.op("status", {})).focus).toContain(HOW);
  });

  it("the activities they name go on the calendar weekly, and setup_answered closes the setup", async () => {
    const k = await boot({ now: () => new Date(2026, 10, 30, 10, 0) });
    k.tasks.setHousehold(KIDS);
    await k.op("school_updates", { channels: ["whatsapp"] });
    const s = await k.op("status", {});
    expect(s.focus).toContain("add_events");
    expect(s.focus).toContain("weekdays");
    const added = await k.op("add_events", { events: [{ title: "Swimming", who: "Agastya", weekdays: ["tue"], start_time: "17:00" }] });
    expect(added.error).toBeUndefined();
    expect(k.rows("events").filter((e) => e.title === "Swimming").map((e) => [e.who, e.repeat, e.start_time])).toEqual([["Agastya", "weekly", "17:00"]]);
    expect((await k.op("setup_answered", { item: "activities" })).ok).toBe(true);
    const done = await k.op("status", {});
    expect(done.done).toBe(true);
    expect(done.focus).toContain("Nothing to ask");
  });

  it("skipping the first question goes straight to activities; none at all closes it", async () => {
    const k = await boot();
    await k.op("setup_answered", { item: "updates", skipped: true });
    expect((await k.op("status", {})).focus).toContain(ACTIVITIES);
    await k.op("setup_answered", { item: "activities" });
    expect((await k.op("status", {})).done).toBe(true);
  });

  it("refuses an item that is not the setup's", async () => {
    const k = await boot();
    const r = await k.op("setup_answered", { item: "kids" });
    expect(r).toMatchObject({ code: "APP_REFUSED", status: 400 });
    expect(r.error).toContain("updates, sign_in, activities");
  });
});
