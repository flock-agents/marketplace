import { useState } from "react";
import { Button, Card, Confirm, Empty, ErrorCard, Icon, Page, PropertyChips, RowList, Section, Skeleton, Stack, KitError, Value, kitFetch, label, useToast } from "../flock/ui";
import { BOOKING_LABELS, BOOKING_TONES, KIND_ICON, STOP_LABELS, STOP_TONES, liveLine, useApi, weekdayDMon, when, where, type Booking, type Stop } from "./shared";

export function BookingsPage() {
  const list = useApi<{ bookings: Booking[] }>("bookings", ["stops", "bookings"]);
  const toast = useToast();
  const [asking, setAsking] = useState<Booking | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const bookings = list.data?.bookings ?? [];

  const remove = async (b: Booking) => {
    setAsking(null);
    setRemoving(b.id);
    try {
      await kitFetch(`bookings/${encodeURIComponent(b.id)}`, { method: "DELETE" });
      toast.show({ message: `Removed ${b.provider} ${b.ref}`, tone: "success" });
    } catch (e) {
      toast.show({ message: e instanceof KitError && typeof e.body?.say === "string" ? e.body.say : "Couldn't remove the booking", tone: "danger" });
    } finally {
      setRemoving(null);
      void list.refetch();   // private rows: no event names them for sure, so read the list again
    }
  };

  return (
    <Page title={label("title.bookings", "Bookings")} subtitle={bookings.length ? `${bookings.length} ${bookings.length === 1 ? "booking" : "bookings"}` : undefined}>
      {list.error && !list.data ? <ErrorCard title="Couldn't load the bookings" message={list.error} onRetry={list.refetch} />
        : list.loading && !list.data ? <Skeleton variant="card" lines={4} />
        : !bookings.length ? <Empty title="No bookings yet" hint="Share a ticket, booking email or PNR in the chat and it will show up here." object="plane" />
        : (
          <Section>
            <Stack gap="md">
              {bookings.map((b) => (
                <Card
                  key={b.id} title={b.provider} meta={`${b.kind === "flight" || b.kind === "train" ? "PNR" : "Ref"} ${b.ref}`}
                  actions={<Button variant="ghost" size="sm" icon="trash-2" loading={removing === b.id} onClick={() => setAsking(b)}>Remove</Button>}
                >
                  <Stack gap="sm">
                    <PropertyChips items={[
                      { label: "Status", value: BOOKING_LABELS[b.status as keyof typeof BOOKING_LABELS] ?? b.status, kind: "select", tones: BOOKING_TONES },
                      { label: "Travellers", value: b.travellers.join(", ") || "—" },
                    ]} />
                    {b.stops.length ? (
                      <RowList<Stop>
                        rows={b.stops}
                        leading={(s) => <span className="tp-kind-icon"><Icon name={KIND_ICON[s.kind] ?? "map-pin"} size={16} /></span>}
                        title={(s) => <span className={s.status === "cancelled" ? "tp-cancelled" : undefined}>{s.title}</span>}
                        // The seat and live status from Flock's checks when there are some; else as the trip's own checks left them.
                        meta={(s) => [weekdayDMon(s.day), when(s), where(s), s.live?.seat ?? s.seat_status, liveLine(s)].filter(Boolean).join(" · ")}
                        trailing={(s) => s.status !== "planned" ? <Value kind="select" value={s.status} tones={STOP_TONES} labels={STOP_LABELS} /> : null}
                      />
                    ) : null}
                  </Stack>
                </Card>
              ))}
            </Stack>
          </Section>
        )}
      <Confirm
        open={asking !== null} tone="danger" confirmLabel="Remove"
        title={asking ? `Remove ${asking.provider} ${asking.ref}?` : "Remove this booking?"}
        body="Its stops leave the itinerary and the map too."
        onConfirm={() => { if (asking) void remove(asking); }} onCancel={() => setAsking(null)}
      />
    </Page>
  );
}
