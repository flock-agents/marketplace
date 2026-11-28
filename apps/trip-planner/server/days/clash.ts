// Booked things to do that no longer fit the route: worked out with the route's own `consequences`, never a second rule.
import type { Kit } from "@flock/app-kit";
import { consequences } from "../route/deps";
import { tripSpan } from "../route/nights";
import { bookedItems } from "../route/routes";
import { routeRowsOf } from "./data";
import { spansOf } from "../route/held";
import { activities } from "../search/schema";
import { and, isNotNull } from "drizzle-orm";

const sayDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).replace(",", "");

export type ActivityClash = { say: string; /** the stops either side of the leg whose times cause it */ stopIds: string[] };

/** For each booked activity that clashes with a leg's current times (its day no longer in that city, or before the arrival): the say. Never throws. */
export function activityClashes(kit: Kit): Map<string, ActivityClash> {
  const out = new Map<string, ActivityClash>();
  try {
    const rows = routeRowsOf(kit);
    const { to } = tripSpan(rows);
    if (!to) return out;
    if (bookedItems(kit, rows).some((b) => b.kind === "activity")) rows.forEach((l, i) => {
      if (l.type !== "leg" || !l.depart_at || !l.arrive_at || !l.mode) return;
      try {
        // The route's question, asked of what is now: with this leg's times as the option, against the plan before it (its times let go).
        const planned = rows.map((r) => (r.id === l.id ? { ...r, depart_at: null, arrive_at: null } : r));
        const booked = bookedItems(kit, planned).filter((b) => b.kind === "activity");
        const option = { depart_at: l.depart_at, arrive_at: l.arrive_at, from_place: rows[i - 1]?.place ?? "", to_place: rows[i + 1]?.place ?? "", mode: l.mode };
        const stopIds = [rows[i - 1], rows[i + 1]].filter((r) => r?.type === "stop").map((r) => r!.id);
        for (const x of consequences(planned, booked, { legId: l.id, option }, to)) {
          if (x.kind === "clash" && x.booked.kind === "activity" && !out.has(x.booked.id)) out.set(x.booked.id, { say: x.say, stopIds });
        }
      } catch { /* a leg that cannot be checked shows no clash */ }
    });
    // A booked activity with its own stop whose day that stop no longer has (its nights or the trip start moved, with no
    // leg chosen to say so): the same words as the route's day_gone.
    const spans = spansOf(rows);
    const ms = (d: string) => Date.parse(`${d}T00:00:00Z`);
    /** The stop whose days hold `day`, else the one nearest to it. */
    const nearestStop = (day: string) => Object.entries(spans).map(([id, s]) => ({ id, far: day < s.from ? ms(s.from) - ms(day) : day > s.to ? ms(day) - ms(s.to) : 0 })).sort((x, y) => x.far - y.far)[0]?.id;
    for (const a of kit.db.select().from(activities).where(and(isNotNull(activities.booked), isNotNull(activities.stop_id))).all() as any[]) {
      if (!a.day || a.status === "rejected") continue;
      const s = spans[a.stop_id];
      // Safety net: its stop is no longer on the route. It shows by its day, and says so whatever else clashes.
      if (!s) { const near = nearestStop(a.day); out.set(a.id, { say: "Its city is no longer on the route.", stopIds: near ? [near] : [] }); continue; }
      if (out.has(a.id) || (a.day >= s.from && a.day <= s.to)) continue;
      out.set(a.id, { say: `${a.name} is booked ${sayDay(a.day)}${a.start ? ` ${a.start}` : ""}`, stopIds: [a.stop_id] });
    }
  } catch { /* the days still show without clashes */ }
  return out;
}
