// Booked things to do that no longer fit the route: worked out with the route's own `consequences`, never a second rule.
import type { Kit } from "@flock/app-kit";
import { consequences } from "../route/deps";
import { tripSpan } from "../route/nights";
import { bookedItems } from "../route/routes";
import { routeRowsOf } from "./data";

export type ActivityClash = { say: string; /** the stops either side of the leg whose times cause it */ stopIds: string[] };

/** For each booked activity that clashes with a leg's current times (its day no longer in that city, or before the arrival): the say. Never throws. */
export function activityClashes(kit: Kit): Map<string, ActivityClash> {
  const out = new Map<string, ActivityClash>();
  try {
    const rows = routeRowsOf(kit);
    const { to } = tripSpan(rows);
    if (!to) return out;
    if (!bookedItems(kit, rows).some((b) => b.kind === "activity")) return out;
    rows.forEach((l, i) => {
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
  } catch { /* the days still show without clashes */ }
  return out;
}
