import { useState } from "react";
import { Button, DayPlan, Empty, ErrorCard, Page, Skeleton, Tabs, kitFetch, useChat, useToast } from "../flock/ui";
import { dMon } from "../../server/format";
import { useApi } from "./shared";
import { BookCard } from "./BookCard";
import { activityActions, bookAside, cityTabs, clashOf, daysItems, slotWindow, type ApiLine } from "./days-model";
import type { ViewRow } from "./route-model";

interface CityDays { stop: { id: string; place: string | null; from: string; to: string }; lines: ApiLine[] }

const sayOf = (e: unknown) => ((e as { body?: { say?: string } })?.body?.say) || (e as Error)?.message || "Something went wrong";
const post = (path: string, body?: unknown) => kitFetch(path, { method: "POST", ...(body !== undefined && { body: JSON.stringify(body) }) });

/** One city's days, all in one timeline. The page only calls the days API: placements, travel times and the agent's asks are the server's. */
function CityTimeline({ stopId }: { stopId: string }) {
  const { data, error, loading, refetch } = useApi<CityDays>(`days/${encodeURIComponent(stopId)}`, ["activities", "route_rows", "bookings"]);
  const { openChat } = useChat();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (loading && !data) return <Skeleton />;
  if (error && !data) return <ErrorCard message={error} onRetry={refetch} />;
  if (!data) return null;
  const { stop, lines } = data;
  if (!lines.length) return <Empty title="No days here yet" hint="They show once this stop has its dates." object="calendar" />;

  const call = async (path: string, body?: unknown, done?: string) => {
    if (busy) return;
    setBusy(true);
    try { await post(path, body); if (done) toast.show({ message: done, tone: "success" }); await refetch(); }
    catch (e) { toast.show({ message: sayOf(e), tone: "danger" }); }
    finally { setBusy(false); }
  };
  const where = stop.place ?? "this stop";
  const lineOf = (id: string) => lines.find((l) => l.id === id);

  return (
    <DayPlan
      items={daysItems(lines)}
      aside={(it) => {
        const l = lineOf(it.id);
        const a = l && bookAside(l);
        if (!l || !a) return null;
        if (a.state === "booking") return <p className="tp-detail tp-asking">Booking in progress. The agent will ask you in the chat if it needs something.</p>;
        return (
          <>
            {a.state === "no_answer" ? <p className="tp-detail tp-asking">No answer yet.</p> : null}
            <BookCard picks={a.picks} what={l.type === "activity" ? l.title : ""}
              onBook={(seller) => call(`activities/${encodeURIComponent(l.id)}/book`, { seller }, "Asked the agent to book it")} />
          </>
        );
      }}
      actions={(it) => {
        const l = lineOf(it.id);
        const say = l && clashOf(l);
        if (say) return (
          <div className="tp-clash">
            <p className="tp-detail">{say}</p>
            <Button size="sm" variant="app" icon="sparkles" onClick={() => call(`activities/${encodeURIComponent(it.id)}/fix`, {}, "Asked the agent to fix it")}>Ask the agent to fix</Button>
          </div>
        );
        if (it.type === "slot") {
          const w = slotWindow(lines, it.id, stop.from);
          return (
            <>
              <Button size="sm" variant="soft" icon="plus" onClick={() => openChat({ message: `Add something in ${where}${w ? ` on ${dMon(w.day)}` : ""} at ${it.time}` })}>Add something</Button>
              {w ? <Button size="sm" variant="ghost" icon="sparkles" onClick={() => call(`days/${encodeURIComponent(stop.id)}/ideas`, w, "Asked for ideas")}>Ideas</Button> : null}
            </>
          );
        }
        const buttons = l ? activityActions(l) : [];
        if (buttons.length) {
          const id = encodeURIComponent(it.id);
          // Keep and Remove are the person's own edits (change_log only); Swap asks the agent.
          return (
            <>
              {buttons.includes("keep") ? <Button size="sm" variant="soft" icon="check" onClick={() => call(`activities/${id}/keep`)}>Keep</Button> : null}
              {buttons.includes("swap") ? <Button size="sm" variant="ghost" onClick={() => call(`activities/${id}/swap`, {}, "Asked for another")}>Swap</Button> : null}
              {buttons.includes("remove") ? <Button size="sm" variant="ghost" onClick={() => call(`activities/${id}/remove`)}>Remove</Button> : null}
            </>
          );
        }
        return null;
      }}
    />
  );
}

export function DaysPage() {
  const { data, error, loading, refetch } = useApi<{ rows: ViewRow[] }>("route", ["route_rows"]);
  const [picked, setPicked] = useState<string | null>(null);
  if (loading && !data) return <Page width="narrow" title="Places & days"><Skeleton /></Page>;
  if (error && !data) return <Page width="narrow" title="Places & days"><ErrorCard message={error} onRetry={refetch} /></Page>;
  const tabs = cityTabs(data?.rows ?? []);
  if (!tabs.length) return <Page width="narrow" title="Places & days"><Empty title="No stops yet" hint="Tell the agent where you are going and the days show here." object="map" /></Page>;
  const city = tabs.some((t) => t.id === picked) ? picked! : tabs[0].id;
  return (
    <Page width="narrow" title="Places & days">
      <Tabs value={city} onChange={setPicked} tabs={tabs} />
      <CityTimeline key={city} stopId={city} />
    </Page>
  );
}
