// What a planner answer says, for an eval to show or judge (round 4: tell, update_plan and plan answer facts and a view, never a
// message; the Butler words the reply from them). Read with no model call.

type Short = { person: string; what: string; day?: string; have: string; aim: string; fact?: string };
type Changed = { day: string; meal: string; from: string[]; to: string[] };

/** The answer's facts as one text, in the order a reply would use them: saved, notes, asks, what is still short, what changed,
 *  then the view (sent as its own message) and the sources. An older answer's `message`/`say` is read when it has no facts. */
export function answerText(r: any): string {
  const a = r?.body ?? r;
  if (!a) return "";
  if (!("saved" in a) && !("view" in a)) return String(a.message ?? a.say ?? "");
  // One plain fact a person and target (round 14); an older per-day entry reads as before.
  const short = (a.still_short ?? []).map((s: Short) => s.fact ?? `${s.person === "you" ? "You are" : `${s.person} is`} short of ${s.what} on ${s.day}: ${s.have}, aim ${s.aim}.`);
  const changed = (a.changed ?? []).map((c: Changed) => `Changed ${c.day} ${c.meal}: ${c.from.join(", ") || "nothing"} → ${c.to.join(", ") || "nothing"}.`);
  return [...(a.saved ?? []), ...(a.notes ?? []), ...(a.ask ?? []).map((x: { text: string }) => x.text), ...short, ...changed, a.view, a.sources]
    .filter(Boolean).join("\n\n");
}

/** One family turn as the Butler sends it (owner, 21 Dec 2026): a line that names dated meals is a change now, sent to update_plan
 *  as the family's words with those meals; any other line goes to tell as lines (the setup, or the app's own question). A
 *  lasting preference goes to tell as fields; an eval that wants that calls `tell { who, meals, what, kind }` itself. The answer
 *  read flat: update_plan's facts at the top level, as an older tell answer had them. */
export async function tellTurn(k: { op: (name: string, payload?: object) => Promise<any> }, payload: { lines?: { text: string; [k: string]: unknown }[] }, meals: { date: string; meal: string }[] = []): Promise<any> {
  if (!meals.length) return k.op("tell", payload);
  const change = (payload.lines ?? []).map((l) => l.text).join(" ");
  const done = await k.op("update_plan", { change, meals: meals.map((m) => ({ date: m.date, meal: m.meal })) });
  const f = done?.facts ?? {};
  return { ...done, saved: [], notes: f.notes ?? [], still_short: f.still_short ?? [], ask: f.ask ?? [], left_out: f.left_out ?? [], changed: f.changed ?? [], update: done };
}
