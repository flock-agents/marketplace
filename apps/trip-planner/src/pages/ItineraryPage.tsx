import { Empty, ErrorCard, Icon, Page, Row, RowList, Section, Skeleton, Value, label } from "../flock/ui";
import { KIND_ICON, STOP_LABELS, STOP_TONES, useApi, weekdayDMon, when, where, type Booking, type Gap, type Itinerary, type Stop } from "./shared";

type Line = { key: string; stop?: Stop; gap?: Gap };

/** A day's lines: each stop, with the gaps that follow it right under it; a gap tied to no stop of the day closes the day. */
function linesOf(stops: Stop[], gaps: Gap[]): Line[] {
  const ids = new Set(stops.map((s) => s.id));
  const lines: Line[] = [];
  for (const s of stops) {
    lines.push({ key: s.id, stop: s });
    gaps.forEach((g, i) => { if (g.after_stop_id === s.id) lines.push({ key: `gap-${s.id}-${i}`, gap: g }); });
  }
  gaps.forEach((g, i) => { if (!g.after_stop_id || !ids.has(g.after_stop_id)) lines.push({ key: `gap-${g.day}-${i}`, gap: g }); });
  return lines;
}

export function ItineraryPage() {
  const trip = useApi<Itinerary>("itinerary", ["stops"]);
  // Stops carry only their booking's id; the reference chip reads it from the bookings list.
  const books = useApi<{ bookings: Booking[] }>("bookings", ["stops", "bookings"]);
  const refOf = new Map((books.data?.bookings ?? []).map((b) => [b.id, b.ref]));
  const days = trip.data?.days ?? [];
  const count = days.reduce((n, d) => n + d.stops.length, 0);
  const gapCount = days.reduce((n, d) => n + d.gaps.length, 0);
  const subtitle = count ? `${count} ${count === 1 ? "stop" : "stops"} over ${days.length} ${days.length === 1 ? "day" : "days"}${gapCount ? `, ${gapCount} to sort out` : ""}` : undefined;
  return (
    <Page title={label("title.itinerary", "Itinerary")} subtitle={subtitle}>
      {trip.error && !trip.data ? <ErrorCard title="Couldn't load the itinerary" message={trip.error} onRetry={trip.refetch} />
        : trip.loading && !trip.data ? <Skeleton variant="card" lines={5} />
        : !days.length ? <Empty title="Nothing on the trip yet" hint="Share a ticket, booking email or PNR in the chat and it will show up here." object="plane" />
        : days.map((d) => (
          <Section key={d.day} title={weekdayDMon(d.day)}>
            <RowList<Line>
              rows={linesOf(d.stops, d.gaps)} rowKey={(l) => l.key}
              leading={(l) => l.gap
                ? <span className="tp-gap-icon"><Icon name="triangle-alert" size={16} /></span>
                : <span className="tp-kind-icon"><Icon name={KIND_ICON[l.stop!.kind] ?? "map-pin"} size={16} /></span>}
              title={(l) => l.gap
                ? <span className="tp-gap">{l.gap.say}</span>
                : <span className={l.stop!.status === "cancelled" ? "tp-cancelled" : undefined}>{l.stop!.title}</span>}
              meta={(l) => l.stop ? [when(l.stop), where(l.stop), l.stop.seat_status, l.stop.note].filter(Boolean).join(" · ") || null : null}
              trailing={(l) => {
                const s = l.stop;
                if (!s) return null;
                const ref = s.booking_id ? refOf.get(s.booking_id) : undefined;
                return (
                  <Row gap="xs" justify="end">
                    {ref ? <span className="tp-chip">{ref}</span> : null}
                    {s.status !== "planned" ? <Value kind="select" value={s.status} tones={STOP_TONES} labels={STOP_LABELS} /> : null}
                  </Row>
                );
              }}
            />
          </Section>
        ))}
    </Page>
  );
}
