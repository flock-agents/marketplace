// The due-reminders routine: what came due since the last run is handed to the agent with the words to send, once. 3.0: no
// "evening before" (the 9 pm brief covers tomorrow), a deadline is spoken of a week before, a cancelled event never.
import { describe, it, expect } from "bun:test";
import { boot } from "./testkit";
import { DUE_PROMPT, dueBetween, dueReminders, REMINDED_KEY } from "./routines";
import { getMeta } from "./calendar";

const at = (day: number, hour: number, min = 0) => new Date(2026, 10, day, hour, min);

/** The family's week as add_events put it there, a fee due by a day, and a routine run as Flock makes it. */
async function start() {
  const k = await boot({ now: () => at(20, 17, 30) });
  await k.op("add_events", { events: [
    // A weekly class is nudged only when the call asks (3.1.1: a weekly routine has no nudge by default).
    { title: "Skating class", who: "Agastya", weekdays: ["Tue", "Thu"], start_time: "16:00", end_time: "17:30", notes: "Gowri Shankar drops and picks up", reminder: 30 },
    { title: "School", who: "Agastya", weekdays: ["Mon", "Tue", "Wed", "Thu", "Fri"], start_time: "07:30", end_time: "15:00" },
    { title: "Keyboard class", who: "Agastya", weekdays: ["Sat"], start_time: "16:00", location: "Music school", reminder: 60 },
    { title: "Art class", who: "Agastya", weekdays: ["Fri"], start_time: "17:00", reminder: null },
    { title: "Grandma's birthday", date: "1950-11-28", repeat: "yearly" },
    { title: "School fee due", date: "2026-12-03", kind: "deadline", who: "Shiva" }] });
  const wakes: { message: string; data: any }[] = [];
  let ok = true;
  const ctx = { kit: k.kit, wakeAgent: async (message: string, data?: unknown) => { if (ok) wakes.push({ message, data }); return ok ? { ok: true } : { ok: false, reason: "busy" }; } };
  return Object.assign(k, { ctx, wakes, run: (now: Date) => dueReminders(ctx, now), fail: (v: boolean) => { ok = !v; }, state: () => getMeta(k.kit.sqlite, REMINDED_KEY) });
}

describe("due-reminders", () => {
  it("a timed event is nudged its minutes before (30 unless it says), once; nothing the evening before", async () => {
    const k = await start();
    await k.run(at(23, 18, 45));
    await k.run(at(23, 19, 0));                       // Monday 7 pm: once the evening before Tuesday's skating, now nothing
    expect(k.wakes).toEqual([]);
    await k.run(at(24, 15, 30));                      // Tuesday 3:30 pm: skating at 4
    expect(k.wakes).toEqual([{ message: DUE_PROMPT, data: { reminders: [
      { who: "Agastya", text: "Skating class: today, 4 pm to 5:30 pm. Gowri Shankar drops and picks up" }] } }]);
    await k.run(at(24, 15, 45));
    expect(k.wakes).toHaveLength(1);
    expect(k.state()).toEqual({ until: "2026-11-24T15:45" });
  });

  it("a weekly routine (school) is never nudged: it is only on the calendar (owner 2026-11-24)", async () => {
    const k = await start();
    await k.run(at(23, 6, 45));
    await k.run(at(23, 7, 30));                       // Monday morning: school at 7:30, nothing sent
    expect(k.wakes).toEqual([]);
  });

  it("an hour before when it says so; none when it says none; a yearly all-day event has no nudge", async () => {
    const k = await start();
    await k.run(at(21, 15, 0));                       // Saturday 3 pm: keyboard at 4
    expect(k.wakes[0].data.reminders).toEqual([{ who: "Agastya", text: "Keyboard class: today, 4 pm, Music school" }]);
    await k.run(at(27, 16, 30));                      // Friday: art class at 5 has no nudge
    await k.run(at(27, 19, 0));
    expect(JSON.stringify(k.wakes)).not.toContain("Art class");
    expect(JSON.stringify(k.wakes)).not.toContain("birthday");
  });

  it("a deadline is spoken of a week before, at 9 in the morning, for the one it is for", async () => {
    const k = await start();
    await k.run(at(26, 8, 45));
    await k.run(at(26, 9, 0));                        // Thursday 26 Nov: the fee is due Thursday 3 Dec
    expect(k.wakes.map((w) => w.data.reminders)).toEqual([[{ who: "Shiva", text: "School fee due: due in a week, on Thu Dec 3" }]]);
  });

  it("a trip over several days is nudged before its first day only, and says its last", async () => {
    const k = await start();
    await k.op("add_events", { events: [{ title: "Goa trip", date: "2026-12-20", end_date: "2026-12-23", start_time: "09:00" }] });
    expect(dueBetween(k.kit.db, "2026-12-20T08:15", "2026-12-20T08:30")).toEqual([{ who: null, text: "Goa trip: today to Wed Dec 23, 9 am", at: "2026-12-20T08:30" }]);
    for (const d of ["21", "22", "23"]) expect(dueBetween(k.kit.db, `2026-12-${d}T08:15`, `2026-12-${d}T08:30`)).toEqual([]);
  });

  it("a cancelled event is never spoken of", async () => {
    const k = await start();
    k.kit.sqlite.run("UPDATE events SET status = 'cancelled' WHERE title = 'Keyboard class'");
    await k.run(at(21, 15, 0));
    expect(k.wakes).toEqual([]);
  });

  it("a wake that did not go is a failed run and is tried again; a long stop sends no backlog", async () => {
    const k = await start();
    await k.run(at(24, 15, 15));
    k.fail(true);
    await expect(k.run(at(24, 15, 30))).rejects.toThrow("the agent was not woken: busy");
    expect(k.state()).toEqual({ until: "2026-11-24T15:15" });
    k.fail(false);
    await k.run(at(24, 15, 45));
    expect(k.wakes.map((w) => w.data.reminders.length)).toEqual([1]);
    // Stopped for two days: only the last hour is looked at.
    await k.run(at(26, 15, 30));
    expect(k.wakes[1].data.reminders).toEqual([{ who: "Agastya", text: "Skating class: today, 4 pm to 5:30 pm. Gowri Shankar drops and picks up" }]);
    expect(dueBetween(k.kit.db, "2026-11-26T15:30", "2026-11-26T15:45")).toEqual([]);
  });
});

// 3.2: the trip-offer routine asks Butler, in a wake of its own after plan-prep, to offer a trip dashboard once for each offer
// that is due; the family's answer is stored on the offer with trip_offer_answer and is final.
import { readFileSync } from "fs";
import { join } from "path";
import { planPrep } from "./calendar";
import { tripOfferRoutine } from "./routines";

describe("trip-offer", () => {
  const LINE = "Your flight to Goa on 14 Jan is on the calendar. Want a trip dashboard for it?";
  async function offered() {
    const k = await boot({ now: () => new Date(2026, 10, 22, 10, 0) });
    await k.op("import_events", { source: "email:shiva", label: "Shiva's email", items: [{ ref: "f1", title: "Flight to Goa, IndiGo 6E 512", date: "2027-01-14", start_time: "07:10", location: "Kempegowda International Airport" },
      { ref: "s1", title: "Stay at Taj Fort Aguada", date: "2027-01-14", end_date: "2027-01-17", match: ["TAJ7781"] }] });
    let plan: any = null;
    await planPrep(k.cal, async (_m, d) => { plan = d; return { ok: true }; });
    await k.op("plan_done", { planId: plan.planId, events: plan.events.map((e: any) => ({ event: e.ref, type: e.title.startsWith("Stay") ? "stay" : "journey", steps: [] })) });
    // 3.3.0 (live 35871): the app posts each offer line itself, with chat.say into its own chat (the family group); Butler is
    // never woken to post it.
    const said: string[] = [], wakes: unknown[] = [];
    let answer: (text: string) => unknown = () => ({ ok: true, delivered: "now" });
    let platform: any = { chat: { say: async (text: string) => { const r: any = answer(text); if (r?.ok) said.push(text); return r; } } };
    const ctx = { kit: k.kit, get platform() { return platform; }, state: { get: () => null, set: () => {} }, wakeAgent: async (message: string, data?: unknown) => { wakes.push({ message, data }); return { ok: true }; } };
    const offerId = k.rows("trip_offers")[0].id as string;
    return Object.assign(k, { said, wakes, offerId, run: () => tripOfferRoutine(ctx as any),
      refuse: (code: string | null) => { answer = code ? () => ({ ok: false, code, message: code }) : () => ({ ok: true, delivered: "now" }); },
      noSay: () => { platform = {}; } });
  }

  it("3.3.0: the app posts the exact line itself with chat.say, marked asked once it is taken; Butler is never woken", async () => {
    const k = await offered();
    await k.run();
    expect(k.said).toEqual([LINE]);
    expect(k.wakes).toEqual([]);
    expect(k.rows("trip_offers")[0]).toMatchObject({ state: "asked" });
    expect(k.rows("trip_offers")[0].asked_at).toBeNumber();
  });

  it("3.3.0: a refused line (rate limit, not plain) or a Flock with no chat.say leaves the offer due, never woken", async () => {
    for (const code of ["rate_limited", "not_plain", "daily_budget"]) {
      const k = await offered();
      k.refuse(code);
      await k.run();
      expect(k.said).toEqual([]);
      expect(k.rows("trip_offers")[0]).toMatchObject({ state: "due", asked_at: null });
    }
    const k = await offered();
    k.noSay();
    await k.run();
    expect(k.rows("trip_offers")[0]).toMatchObject({ state: "due", asked_at: null });
    expect(k.wakes).toEqual([]);
  });

  it("a refused line stays due and goes on the next run", async () => {
    const k = await offered();
    k.refuse("rate_limited");
    await k.run();
    expect(k.rows("trip_offers")[0]).toMatchObject({ state: "due", asked_at: null });
    k.refuse(null);
    await k.run();
    expect(k.said).toHaveLength(1);
    expect(k.rows("trip_offers")[0].state).toBe("asked");
  });

  it("a trip push lands after plan_done → the offer is withdrawn, no ask, and cannot be answered", async () => {
    const k = await offered();
    await k.op("import_events", { source: "trip:trip-goa", label: "Trip: Goa", items: [{ ref: "trip:trip-goa:booking:b1:0", match: ["TAJ7781"], kind: "event", title: "Stay at Taj Fort Aguada", date: "2027-01-14", end_date: "2027-01-17" }] });
    await k.run();
    expect(k.said).toEqual([]);
    expect(k.rows("trip_offers")[0]).toMatchObject({ state: "void", asked_at: null });
    expect(await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "yes" })).toMatchObject({ code: "APP_REFUSED", status: 409 });
  });

  it("flight cancelled before :35 → no ask for it: the stay left is asked about; all cancelled, no ask at all", async () => {
    const k = await offered();
    await k.op("import_events", { source: "email:shiva", label: "Shiva's email", items: [{ ref: "f1", title: "Flight to Goa, IndiGo 6E 512", date: "2027-01-14", cancelled: true }] });
    await k.run();
    expect(k.said).toEqual(["Your stay at Taj Fort Aguada on 14 Jan is on the calendar. Want a trip dashboard for it?"]);
    expect(JSON.parse(k.rows("trip_offers")[0].event_ids)).toHaveLength(1);
    const j = await offered();
    await j.op("import_events", { source: "email:shiva", label: "Shiva's email", items: [{ ref: "f1", title: "Flight to Goa, IndiGo 6E 512", date: "2027-01-14", cancelled: true },
      { ref: "s1", title: "Stay at Taj Fort Aguada", date: "2027-01-14", end_date: "2027-01-17", cancelled: true }] });
    await j.run();
    expect(j.said).toEqual([]);
    expect(j.rows("trip_offers")[0].state).toBe("void");
  });

  it("an asked offer is never posted again, answered or not", async () => {
    const k = await offered();
    await k.run();
    await k.run();
    expect(k.said).toHaveLength(1);
    expect(await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "no" })).toEqual({ offer_id: k.offerId, state: "no" });
    await k.run();
    expect(k.said).toHaveLength(1);
  });

  it("trip_offer_answer stores yes/no; a second answer is refused; a wrong one says what it takes", async () => {
    const k = await offered();
    await k.run();
    // Live run 5: after yes Butler said the trips were "being set up" and never made the apps. The answer says the next step.
    expect(await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "yes" })).toEqual({ offer_id: k.offerId, state: "yes",
      next: 'Now make its trip app: member_choose_help { app: "trip-planner", new_copy: true, name: "<trip name>" } in this chat. Say nothing about it until the app\'s setup asks.' });
    expect(k.rows("trip_offers")[0]).toMatchObject({ state: "yes" });
    expect(k.rows("trip_offers")[0].answered_at).toBeNumber();
    const again = await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "no" });
    expect(again).toMatchObject({ code: "APP_REFUSED", status: 409 });
    expect(again.error).toContain("already answered yes");
    expect(k.rows("trip_offers")[0].state).toBe("yes");
    expect(await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "maybe" })).toMatchObject({ code: "APP_REFUSED", status: 400 });
    expect(await k.op("trip_offer_answer", { offer_id: "nope", answer: "yes" })).toMatchObject({ code: "APP_REFUSED", status: 404 });
  });

  it("trip_offer_events gives each event's own changed_at (zoned), for add_booking; null when its source said none", async () => {
    const k = await offered();
    await k.op("import_events", { source: "email:shiva", label: "Shiva's email", items: [{ ref: "f1", title: "Flight to Goa, IndiGo 6E 512", date: "2027-01-14", start_time: "07:10",
      location: "Kempegowda International Airport", changed_at: "2026-11-20T09:30:00+05:30" }] });
    const r = await k.op("trip_offer_events", { offer_id: k.offerId });
    const byTitle = Object.fromEntries(r.events.map((e: any) => [e.title, e.changed_at]));
    expect(byTitle["Flight to Goa, IndiGo 6E 512"]).toBe("2026-11-20T04:00:00.000Z");
    expect(byTitle["Stay at Taj Fort Aguada"]).toBeNull();
  });

  it("trip_offer_events also gives the trip's travel that came after the ask (the train back), never a cancelled one", async () => {
    const k = await offered();
    await k.run(); // asked: later travel of this trip no longer joins the offer
    await k.op("import_events", { source: "email:shiva", label: "Shiva's email", items: [
      { ref: "t2", title: "Train to Bengaluru", date: "2027-01-17", start_time: "21:00", match: ["PNR4411"] },
      { ref: "t0", title: "Train to Goa", date: "2027-01-13", cancelled: true },
      { ref: "far", title: "Flight to Delhi", date: "2027-02-10" }] });
    let plan: any = null;
    await planPrep(k.cal, async (_m, d) => { plan = d; return { ok: true }; });
    if (plan) await k.op("plan_done", { planId: plan.planId, events: plan.events.map((e: any) => ({ event: e.ref, type: "journey", steps: [] })) });
    expect(JSON.parse(k.rows("trip_offers")[0].event_ids)).toHaveLength(2);
    const r = await k.op("trip_offer_events", { offer_id: k.offerId });
    expect(r.events.map((e: any) => [e.title, e.status])).toEqual([
      ["Stay at Taj Fort Aguada", "active"], ["Flight to Goa, IndiGo 6E 512", "active"], ["Train to Bengaluru", "active"]]);
  });

  it("trip_offers lists the offers the family was asked about, with their ids, so an answer in another chat finds its offer", async () => {
    const k = await offered();
    expect((await k.op("trip_offers", {})).offers).toEqual([]); // due, not yet asked
    await k.run();
    expect((await k.op("trip_offers", {})).offers).toEqual([{ offer_id: k.offerId, state: "asked", line: LINE, first_date: "2027-01-14", last_date: "2027-01-17" }]);
    await k.op("trip_offer_answer", { offer_id: k.offerId, answer: "yes" });
    expect((await k.op("trip_offers", {})).offers.map((o: any) => o.state)).toEqual(["yes"]);
    expect(await k.op("trip_offers", { offer_id: "x" })).toMatchObject({ code: "APP_REFUSED" });
  });

  it("trip_offer_events answers the offer's events with times, places and their sources' match ids", async () => {
    const k = await offered();
    const r = await k.op("trip_offer_events", { offer_id: k.offerId });
    expect(r).toMatchObject({ offer_id: k.offerId, state: "due", line: LINE });
    expect(r.events.map((e: any) => [e.title, e.type, e.date, e.end_date, e.start_time])).toEqual([
      ["Stay at Taj Fort Aguada", "stay", "2027-01-14", "2027-01-17", null], ["Flight to Goa, IndiGo 6E 512", "journey", "2027-01-14", null, "07:10"]]);
    expect(r.events[1]).toMatchObject({ location: "Kempegowda International Airport", status: "active", sources: [{ source: "email:shiva", label: "Shiva's email", match: [] }] });
    expect(r.events[0].sources[0].match).toEqual(["TAJ7781"]);
    expect(await k.op("trip_offer_events", { offer_id: "nope" })).toMatchObject({ code: "APP_REFUSED", status: 404 });
  });

  it("3.3.0: the manifest's trip-offer routine runs the handler daily at 9:35 (4.3.1: right after plan_done too), wakes nobody (no prompt), and the app may say its lines", () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dir, "..", "flock.app.json"), "utf8"));
    const r = manifest.routines.find((x: any) => x.id === "trip-offer");
    expect(r).toMatchObject({ handler: "trip-offer", executionMode: "app-relay", trigger: { type: "schedule", cron: "35 9 * * *" } });
    expect(r.prompt).toBeUndefined();
    expect(manifest.chat).toEqual({ say: true, placement: "side" });
  });
});
