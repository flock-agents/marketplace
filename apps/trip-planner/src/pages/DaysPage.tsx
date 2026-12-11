import { useEffect, useRef, useState, type DragEvent } from "react";
import { Button, Empty, ErrorCard, Page, Skeleton, kitFetch, label, useApp, useChat, useToast } from "../flock/ui";
import { dMon } from "../../server/format";
import { useApi } from "./shared";
import { BookCard } from "./BookCard";
import { AskButton } from "./WaitButton";
import { askKey } from "./wait";
import { bookAside, choiceLabel, cityTabs, cityTitleCard, clashOf, dayCards, dayGroups, followEnd, moveByDrop, ideaActions, type DropAt, slotWindow, stopDays, timeEditor, type ApiLine, type DayCard, type Idea } from "./days-model";
import { CardImage, TripCard } from "./TripCard";
import { photoSrc } from "./photo";
import { DayMap } from "./DayMap";
import { personCurrency, type ViewRow } from "./route-model";
import { Building2, Coffee, Moon, Sun } from "lucide-react";
import { clearHandedCity, handedCity } from "./nav";

const FREE_ICON = { coffee: Coffee, sun: Sun, moon: Moon } as const;

interface CityDays { asks?: Record<string, string>; stop: { id: string; place: string | null; from: string; to: string; photo?: string | null; stay?: { name: string; lat: number; lng: number } | null }; lines: ApiLine[]; ideas?: Idea[] }
type Choice = { day?: string; start: string; end: string; replaces?: string };
const PARTS = [{ id: "morning", label: "Morning" }, { id: "afternoon", label: "Afternoon" }, { id: "evening", label: "Evening" }] as const;

/** One idea not on a day yet: drawn dashed like a suggestion, with Add to a day (pick a day and part of it), Keep, Swap, Remove. */
function IdeaCard({ idea, stop, lines, call, asks }: { asks?: Record<string, string>; idea: Idea; stop: CityDays["stop"]; lines: ApiLine[]; call: (path: string, body?: unknown, done?: string) => Promise<unknown> }) {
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
  const buttons = (
    <>
      {acts.includes("add") ? <Button size="sm" variant="soft" icon="plus" onClick={() => { setAdding(!adding); setTaken(null); }}>Add to a day</Button> : null}
      {acts.includes("keep") ? <Button size="sm" variant="soft" icon="check" onClick={() => call(`activities/${id}/keep`)}>Keep</Button> : null}
      {acts.includes("remove") ? <Button size="sm" variant="soft" onClick={() => call(`activities/${id}/remove`)}>Remove</Button> : null}
      {acts.includes("ideas") ? <AskButton action="ideas" size="sm" variant="soft" icon="sparkles" askedAt={asks?.[askKey.swap(idea.id)]} ask={() => call(`activities/${id}/swap`, {}, "Asked for another")}>Ideas</AskButton> : null}
    </>
  );
  return (
    <li>
      <TripCard size="day" dashed={idea.state === "suggested"} image={photoSrc(idea.photo)} title={idea.name} subtitle={idea.place} description={idea.why} actions={buttons} actionsInText>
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
      </TripCard>
    </li>
  );
}

/** A placed thing's time, edited in its card (task 19): day, start and end (the length stays unless the end is changed). */
function TimeEditor({ init, onSave, onCancel, refusal }: { init: NonNullable<ReturnType<typeof timeEditor>>; onSave: (v: { day: string; start: string; end?: string }) => void; onCancel: () => void; refusal?: string }) {
  const [day, setDay] = useState(init.day);
  const [start, setStart] = useState(init.start);
  const [end, setEnd] = useState(init.end);
  const [endTouched, setEndTouched] = useState(false);
  return (
    <div className="tp-time-edit" role="group" aria-label="Change the time">
      <div className="tp-idea-pick">
        <select className="tp-select" aria-label="Day" value={day} onChange={(e) => setDay(e.target.value)}>
          {init.days.map((d) => <option key={d.day} value={d.day}>{d.label}</option>)}
        </select>
        <input className="tp-select tp-time-input" type="time" aria-label="Start" value={start} step={300} onChange={(e) => { const v = e.target.value; setEnd(followEnd({ start, end }, v, endTouched)); setStart(v); }} />
        <span className="tp-detail">to</span>
        <input className="tp-select tp-time-input" type="time" aria-label="End" value={end} step={300} onChange={(e) => { setEnd(e.target.value); setEndTouched(true); }} />
      </div>
      {refusal ? <p className="tp-detail tp-gap" role="alert">{refusal}</p> : null}
      <div className="tp-idea-pick">
        <Button size="sm" variant="app" onClick={() => onSave({ day, start, ...(endTouched && { end }) })}>Save</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

/** Drag a card to another time on a desktop only (a mouse or trackpad); a phone edits the time instead. */
const canDrag = () => typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;

const sayOf = (e: unknown) => ((e as { body?: { say?: string } })?.body?.say) || (e as Error)?.message || "Something went wrong";
const post = (path: string, body?: unknown) => kitFetch(path, { method: "POST", ...(body !== undefined && { body: JSON.stringify(body) }) });

/** One city's days, all in one timeline. The page only calls the days API: placements, travel times and the agent's asks are the server's. */
function CityTimeline({ stopId, view, pickView }: { stopId: string; view: "list" | "map"; pickView: (v: "list" | "map") => void }) {
  const { data, error, loading, refetch } = useApi<CityDays>(`days/${encodeURIComponent(stopId)}`, ["activities", "route_rows", "bookings"]);
  const { openChat } = useChat();
  const toast = useToast();
  const currency = personCurrency(useApp().settings);
  const [busy, setBusy] = useState(false);
  /** The card whose time editor is open, and the sentence a refused move left on a card. */
  const [editing, setEditing] = useState<string | null>(null);
  const [refused, setRefused] = useState<{ id: string; say: string } | null>(null);
  /** The card being dragged, and the drop place under the pointer. */
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  // Task 21: the dragged card is read from a ref (the drop handlers are attached all the time, never inserted mid-drag), and its
  // state is set after dragstart returns: changing the page inside dragstart makes Chrome end the drag at once, so nothing moved.
  const dragRef = useRef<string | null>(null);
  if (loading && !data) return <Skeleton />;
  if (error && !data) return <ErrorCard message={error} onRetry={refetch} />;
  if (!data) return null;
  const { stop, lines } = data;
  if (!lines.length) return <Empty title="No days here yet" hint="They show once this stop has its dates." object="calendar" />;

  const call = async (path: string, body?: unknown, done?: string) => {
    if (busy) return false;
    setBusy(true);
    try { const r = await post(path, body); if (done) toast.show({ message: done, tone: "success" }); await refetch(); return r; }
    catch (e) { toast.show({ message: sayOf(e), tone: "danger" }); return false; }
    finally { setBusy(false); }
  };
  const ideas = data.ideas ?? [];
  const asks = data.asks ?? {};
  const where = stop.place ?? "this stop";
  const lineOf = (id: string) => lines.find((l) => l.id === id);

  const title = cityTitleCard(stop);
  /** One op for both the editor and a drop (task 19): the server checks the fit; a refusal stays on the card, a ticket warning is said. */
  const moveTo = async (id: string, v: { day: string; start: string; end?: string }) => {
    try {
      const r = (await kitFetch(`activities/${encodeURIComponent(id)}/at`, { method: "POST", body: JSON.stringify(v) })) as { warning?: string };
      setRefused(null); setEditing(null);
      if (r?.warning) toast.show({ message: r.warning, tone: "warning" });
      await refetch();
    } catch (e) { setRefused({ id, say: sayOf(e) }); }
  };
  const dropOn = async (at: DropAt) => {
    const id = dragRef.current;
    dragRef.current = null;
    setDragging(null); setOver(null);
    if (!id) return;
    const r = await moveByDrop({ lines, from: stop.from, dragged: id, at, refetch,
      post: (path, body) => kitFetch(path, { method: "POST", body: JSON.stringify(body) }) });
    if (!r) return;
    if (!r.ok) { setRefused({ id, say: r.say }); return; }
    setRefused(null);
    if (r.warning) toast.show({ message: r.warning, tone: "warning" });
  };
  const dropZone = (key: string, at: DropAt) => ({
    onDragOver: (e: DragEvent) => { if (!dragRef.current) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (over !== key) setOver(key); },
    onDragLeave: () => { if (over === key) setOver(null); },
    onDrop: (e: DragEvent) => { e.preventDefault(); void dropOn(at); },
  });
  const startDrag = (e: DragEvent, id: string) => {
    e.dataTransfer.setData("text/plain", id);
    e.dataTransfer.effectAllowed = "move";
    dragRef.current = id;
    setTimeout(() => { setDragging(id); setRefused(null); }, 0);
  };
  const endDrag = () => { dragRef.current = null; setDragging(null); setOver(null); };
  /** A map pin clicked: the list, scrolled to that place's card. */
  const showInList = (id: string) => {
    pickView("list");
    setTimeout(() => document.querySelector(`[data-card="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
  };
  // One card's buttons, and what goes under it (the Book card, booking in progress, a clash): the same endpoints as before.
  const buttons = (c: DayCard) => {
    const id = encodeURIComponent(c.id);
    if (c.kind === "free") {
      const w = slotWindow(lines, c.id, stop.from);
      return (
        <>
          <Button size="sm" variant="soft" icon="plus" onClick={() => openChat({ message: `Add something in ${where}${w ? ` on ${dMon(w.day)}` : ""} at ${c.time.split(" → ")[0]}` })}>Add something</Button>
          {w ? <AskButton action="ideas" size="sm" variant="soft" icon="sparkles" askedAt={asks[askKey.ideas(stop.id, w)]} ask={() => call(`days/${encodeURIComponent(stop.id)}/ideas`, w, "Asked for ideas")}>Ideas</AskButton> : null}
        </>
      );
    }
    if (!c.actions.length) return null;
    // Keep and Remove are the person's own edits (change_log only); Ideas asks the agent for another for this time.
    return (
      <>
        <Button size="sm" variant="soft" icon="check" onClick={() => call(`activities/${id}/keep`)}>Keep</Button>
        <Button size="sm" variant="soft" onClick={() => call(`activities/${id}/remove`)}>Remove</Button>
        <AskButton action="ideas" size="sm" variant="soft" icon="sparkles" askedAt={asks[askKey.swap(c.id)]} ask={() => call(`activities/${id}/swap`, {}, "Asked for another")}>Ideas</AskButton>
      </>
    );
  };
  const under = (c: DayCard) => {
    const l = lineOf(c.id);
    if (!l) return null;
    const say = clashOf(l);
    if (say) return (
      <div className="tp-clash">
        <p className="tp-detail">{say}</p>
        <Button size="sm" variant="app" icon="sparkles" onClick={() => call(`activities/${encodeURIComponent(c.id)}/fix`, {}, "Asked the agent to fix it")}>Ask the agent to fix</Button>
      </div>
    );
    const a = bookAside(l, currency);
    if (!a) return null;
    if (a.state === "booking") return <p className="tp-detail tp-asking">Booking in progress. The agent will ask you in the chat if it needs something.</p>;
    return (
      <>
        {a.state === "no_answer" ? <p className="tp-detail tp-asking">No answer yet.</p> : null}
        <BookCard picks={a.picks} what={l.type === "activity" ? l.title : ""}
          onBook={(seller) => call(`activities/${encodeURIComponent(l.id)}/book`, { seller }, "Asked the agent to book it")} />
      </>
    );
  };

  return (
    <>
      <article className="tp-city-title">
        <CardImage image={title.image} className="tp-city-cover" icon={<Building2 size={40} strokeWidth={1.4} />} />
        <div className="tp-city-text">
          <h2>{title.title}</h2>
          <p className="tp-city-sub">{title.subtitle}</p>
          {title.description ? <p className="tp-city-desc">{title.description}</p> : null}
        </div>
      </article>
      <div className="tp-days-switch">
        <div role="group" aria-label="View" className="tp-seg">
          <button type="button" aria-pressed={view === "list"} onClick={() => pickView("list")}>List</button>
          <button type="button" aria-pressed={view === "map"} onClick={() => pickView("map")}>Map</button>
        </div>
      </div>
      {view === "map" ? <DayMap where={where} stay={stop.stay ?? null} lines={lines} onPick={showInList} /> : (
        <section className={`tp-days${dragging ? " tp-days-dragging" : ""}`} aria-label={`${where} days`}>
          {dayGroups(lines).map((d) => (
            <div key={d.id} className="tp-day">
              {d.title ? <h3 className="tp-day-title">{d.title}{d.caption ? <span className="tp-day-cap">, {d.caption}</span> : null}</h3> : null}
              {dayCards(d.lines).map((c, k, all) => {
                const placed = c.kind === "activity" || c.kind === "suggestion";
                const firstPlaced = placed && all.findIndex((x) => x.kind === "activity" || x.kind === "suggestion") === k;
                const drag = placed && canDrag();
                const ed = editing === c.id ? timeEditor(lines, c.id, stop.from, stop.to) : null;
                return (
                  <div key={c.id} className="tp-day-slot">
                    <div className={`tp-day-row tp-day-${c.kind}${dragging === c.id ? " tp-dragging" : ""}${over === `onto:${c.id}` ? " tp-drop-on" : ""}`} data-card={c.id}
                      {...(drag && { draggable: true, onDragStart: (e: DragEvent) => startDrag(e, c.id), onDragEnd: endDrag })}
                      {...(c.kind === "free" && dropZone(`onto:${c.id}`, { onto: c.id }))}>
                      <span className="tp-day-time">{c.time.split(" → ")[0]}</span>
                      {c.kind === "travel" ? <div className="tp-day-line">{c.title}</div> : (
                        <TripCard size="day" dashed={c.kind !== "activity"} image={c.image} title={c.title}
                          icon={c.icon ? (() => { const I = FREE_ICON[c.icon]; return <I size={24} strokeWidth={1.6} />; })() : undefined} subtitle={c.subtitle} description={c.description}
                          booked={c.booked} actions={buttons(c)} actionsInText onSubtitle={placed ? () => { setEditing(editing === c.id ? null : c.id); setRefused(null); } : undefined}>
                          {c.ticketNote ? <p className="tp-detail tp-gap">{c.ticketNote}</p> : null}
                          {ed ? <TimeEditor init={ed} onSave={(v) => moveTo(c.id, v)} onCancel={() => { setEditing(null); setRefused(null); }} refusal={refused?.id === c.id ? refused.say : undefined} /> : null}
                          {!ed && refused?.id === c.id ? <p className="tp-detail tp-gap" role="alert">{refused.say}</p> : null}
                          {under(c)}
                        </TripCard>
                      )}
                    </div>
                    {/* Drop places before a day's first card and after every placed card: always there (no layout shift when a drag
                        starts), overlaid between the rows, live only while a card is dragged. */}
                    {placed && firstPlaced ? <div className={`tp-drop tp-drop-before${over === `before:${c.id}` ? " tp-drop-on" : ""}`} aria-hidden="true" {...dropZone(`before:${c.id}`, { before: c.id })} /> : null}
                    {placed ? <div className={`tp-drop tp-drop-after${over === `after:${c.id}` ? " tp-drop-on" : ""}`} aria-hidden="true" {...dropZone(`after:${c.id}`, { after: c.id })} /> : null}
                  </div>
                );
              })}
            </div>
          ))}
        </section>
      )}
      {view === "list" && ideas.length ? (
        <section className="tp-ideas" aria-label="Ideas not placed yet">
          <h3>Ideas not placed yet</h3>
          <ul>{ideas.map((i) => <IdeaCard key={i.id} idea={i} stop={stop} lines={lines} call={call} asks={asks} />)}</ul>
        </section>
      ) : null}
    </>
  );
}

const VIEW_KEY = "tp-days-view";
const readView = (): "list" | "map" => { try { return localStorage.getItem(VIEW_KEY) === "map" ? "map" : "list"; } catch { return "list"; } };
const saveView = (v: "list" | "map") => { try { localStorage.setItem(VIEW_KEY, v); } catch { /* no storage: the view just is not remembered */ } };

export function DaysPage() {
  const { data, error, loading, refetch } = useApi<{ rows: ViewRow[] }>("route", ["route_rows"]);
  // A city handed over by the Route card's View places opens first.
  const [picked, setPicked] = useState<string | null>(handedCity);
  useEffect(() => clearHandedCity(), []);
  const [view, setView] = useState<"list" | "map">(readView);
  const pickView = (v: "list" | "map") => { setView(v); saveView(v); };
  if (loading && !data) return <Page width="narrow" title={label("title.days", "Places & days")}><Skeleton /></Page>;
  if (error && !data) return <Page width="narrow" title={label("title.days", "Places & days")}><ErrorCard message={error} onRetry={refetch} /></Page>;
  const tabs = cityTabs(data?.rows ?? []);
  if (!tabs.length) return <Page width="narrow" title={label("title.days", "Places & days")}><Empty title="No stops yet" hint="Tell the agent where you are going and the days show here." object="map" /></Page>;
  const city = tabs.some((t) => t.id === picked) ? picked! : tabs[0].id;
  return (
    <Page width="narrow" title={label("title.days", "Places & days")}>
      <div role="group" aria-label="Cities" className="tp-cities">
        {tabs.map((t) => <button key={t.id} type="button" aria-pressed={t.id === city} onClick={() => setPicked(t.id)}>{t.label}</button>)}
      </div>
      <CityTimeline key={city} stopId={city} view={view} pickView={pickView} />
    </Page>
  );
}
