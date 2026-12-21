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

/** tell, then update_plan when it answered a plan_update, as the Butler does in one turn: the change in the family's words (the
 *  lines' text) and `meals`, the dated meals the line names (none by default: fix round 31, code reads no meal out of the words);
 *  both answers' facts together (update_plan's first) and update_plan's view when it has one. */
export async function tellTurn(k: { op: (name: string, payload?: object) => Promise<any> }, payload: { lines?: { text: string; [k: string]: unknown }[] }, meals: { date: string; meal: string; want?: string; remove?: string[] }[] = []): Promise<any> {
  const told = await k.op("tell", payload);
  if (!told?.plan_update) return told;
  const change = (payload.lines ?? []).map((l) => l.text).join(" ");
  const done = await k.op("update_plan", { ...told.plan_update, change, meals });
  const both = (f: string) => [...(done?.[f] ?? []), ...(told[f] ?? [])];
  return { ...told, view: done?.view ?? told.view, saved: both("saved"), notes: both("notes"), still_short: both("still_short"), ask: both("ask"),
    changed: done?.changed ?? [], update: done };
}
