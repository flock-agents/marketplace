import { useState } from "react";
import { Button, DayPlan, Empty, ErrorCard, Page, Skeleton, Tabs, kitFetch, useChat, useToast } from "../flock/ui";
import { dMon } from "../../server/format";
import { useApi } from "./shared";
import { BookCard } from "./BookCard";
import { activityActions, bookAside, choiceLabel, cityTabs, clashOf, daysItems, ideaActions, slotWindow, stopDays, type ApiLine, type Idea } from "./days-model";
import type { ViewRow } from "./route-model";

interface CityDays { stop: { id: string; place: string | null; from: string; to: string }; lines: ApiLine[]; ideas?: Idea[] }
type Choice = { day?: string; start: string; end: string; replaces?: string };
const PARTS = [{ id: "morning", label: "Morning" }, { id: "afternoon", label: "Afternoon" }, { id: "evening", label: "Evening" }] as const;

/** One idea not on a day yet: drawn dashed like a suggestion, with Add to a day (pick a day and part of it), Keep, Swap, Remove. */
function IdeaCard({ idea, stop, lines, call }: { idea: Idea; stop: CityDays["stop"]; lines: ApiLine[]; call: (path: string, body?: unknown, done?: string) => Promise<unknown> }) {
  const [adding, setAdding] = useState(false);
  const days = stopDays(stop.from, stop.to);
  const [day, setDay] = useState(days[1]?.day ?? days[0]?.day ?? stop.from);
  const [part, setPart] = useState<(typeof PARTS)[number]["id"]>("morning");
  const [taken, setTaken] = useState<{ say: string; choices: Choice[] } | null>(null);
  const id = encodeURIComponent(idea.id);
  const add = async (pick?: Choice) => {
    const r = (await call(`activities/${id}/move`, pick ? { day, part, start: pick.start, end: pick.end, ...(pick.replaces && { replaces: pick.replaces }), pick_day: pick.day ?? day } : { day, part })) as { ok?: boolean; say?: string; choices?: Choice[] } | undefined;
    if (r && r.ok === false) setTaken({ say: r.say ?? "That slot is taken.", choices: r.choices ?? [] });
    else { setTaken(null); setAdding(false); }
  };
  const acts = ideaActions(idea);
  return (
    <li className="tp-idea">
      <b>{idea.name}</b>
      {idea.why || idea.place ? <span className="tp-detail">{[idea.place, idea.why].filter(Boolean).join(" · ")}</span> : null}
      <div className="tp-idea-acts">
        {acts.includes("add") ? <Button size="sm" variant="soft" icon="plus" onClick={() => { setAdding(!adding); setTaken(null); }}>Add to a day</Button> : null}
        {acts.includes("keep") ? <Button size="sm" variant="ghost" icon="check" onClick={() => call(`activities/${id}/keep`)}>Keep</Button> : null}
        {acts.includes("swap") ? <Button size="sm" variant="ghost" onClick={() => call(`activities/${id}/swap`, {}, "Asked for another")}>Swap</Button> : null}
        {acts.includes("remove") ? <Button size="sm" variant="ghost" onClick={() => call(`activities/${id}/remove`)}>Remove</Button> : null}
      </div>
      {adding ? (
        <div className="tp-idea-pick">
          <select className="tp-select" aria-label="Day" value={day} onChange={(e) => { setDay(e.target.value); setTaken(null); }}>
            {days.map((d) => <option key={d.day} value={d.day}>{d.label}</option>)}
          </select>
          <select className="tp-select" aria-label="Part of the day" value={part} onChange={(e) => { setPart(e.target.value as typeof part); setTaken(null); }}>
            {PARTS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
          <Button size="sm" variant="app" onClick={() => add()}>Add</Button>
        </div>
      ) : null}
      {taken ? (
        <div className="tp-idea-pick">
          <p className="tp-detail">{taken.say}</p>
          {taken.choices.map((c, k) => <Button key={k} size="sm" variant="soft" onClick={() => add(c)}>{choiceLabel(c, day, lines)}</Button>)}
        </div>
      ) : null}
    </li>
  );
}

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
    try { const r = await post(path, body); if (done) toast.show({ message: done, tone: "success" }); await refetch(); return r; }
    catch (e) { toast.show({ message: sayOf(e), tone: "danger" }); }
    finally { setBusy(false); }
  };
  const ideas = data.ideas ?? [];
  const where = stop.place ?? "this stop";
  const lineOf = (id: string) => lines.find((l) => l.id === id);

  return (
    <>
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
    {ideas.length ? (
      <section className="tp-ideas" aria-label="Ideas not placed yet">
        <h3>Ideas not placed yet</h3>
        <ul>{ideas.map((i) => <IdeaCard key={i.id} idea={i} stop={stop} lines={lines} call={call} />)}</ul>
      </section>
    ) : null}
    </>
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
