import { useEffect, useRef, useState } from "react";
import { TripCard } from "./TripCard";
import { Timeline, modeIcon } from "./Timeline";
import { RouteMap } from "./RouteMap";
import { Button, ErrorCard, Icon, Page, Skeleton, kitFetch, label, useApp, useChat } from "../flock/ui";
import { useApi } from "./shared";
import { AskButton } from "./WaitButton";
import { ANSWER_DEADLINE_MIN, askKey, waitingFor, type WaitAction } from "./wait";
import { backBy, byRoad, formatMoney, confirmLead, confirmLines, findAsk as findAskOf, firstOpenId, legDate, personCurrency, modeGroups, modeOfKind, noAnswerAsk, noneFoundAsk, noSellersAsk, splitOptions, timelineItems, tripSubtitle, tripTitle, type NeedsYes, type OptionCard, type StopSpans, type TimelineItem, type ViewOption, type ViewRow } from "./route-model";
import { openCityDays } from "./nav";
import { LegOptionCard } from "./LegOptionCard";
import { staySummary, staysHash } from "./stays-model";

/** A stop's stays for its dates, each with its lowest price a night (the whole-stay price over the nights). */
function nightly(list: ViewOption[], nights: number | undefined): { price_per_night: number | null }[] {
  return splitOptions(list).fresh.map((o) => ({
    price_per_night: o.offers.length && nights ? Math.round(Math.min(...o.offers.map((x) => x.price_total)) / nights) : null,
  }));
}

interface RouteData { /** The trip's name (task 24), worked out by the server. */ title?: string; asks?: Record<string, string>; rows: ViewRow[]; stops: StopSpans; options: Record<string, ViewOption[]> }
/** What one row button's call said: done, or the person's confirm is needed first. */
type Reply = { ok: true } | { ok: false; needsConfirm: true; clashes: NeedsYes[] };
/** A choice or change waiting for the person's yes, asked once in place. */
interface Pending { rowId: string; what: "choose" | "change"; candidateId?: string; clashes: NeedsYes[] }

// _settings: a rename in Settings (the trip's name) shows without a reload (review M2).
const TABLES = ["route_rows", "candidates", "bookings", "_settings"];
const sayOf = (e: unknown) => ((e as { body?: { say?: string } })?.body?.say) || (e as Error)?.message || "Something went wrong";
const post = (path: string, body?: unknown) => kitFetch<Reply>(path, { method: "POST", ...(body !== undefined && { body: JSON.stringify(body) }) });

function AskRow({ text, button, action, onAsk }: { text: string; button: string; action: WaitAction; onAsk: () => Promise<unknown> | void }) {
  return <div className="tp-ask"><span className="tp-detail">{text}</span><AskButton action={action} size="sm" variant="app" icon="sparkles" ask={onAsk}>{button}</AskButton></div>;
}

/** Find more is out: the options stay, and this line says the agent is looking (until the answer lands or the deadline, when the
 *  route is read again so the server's "No more found" shows at once). */
function FindingMore({ askedAt, onDone }: { askedAt: string; onDone: () => void }) {
  const due = Date.parse(askedAt) + ANSWER_DEADLINE_MIN * 60_000;
  useEffect(() => { const t = setTimeout(onDone, Math.max(0, due - Date.now() + 50)); return () => clearTimeout(t); }, [due, onDone]);
  const by = backBy(new Date(due).toISOString());
  return <p className="tp-finding" role="status"><span className="fl-spin" aria-hidden="true" />Finding more…{by ? <span className="tp-finding-by"> back by {by}</span> : null}</p>;
}

const VIEW_KEY = "tp-route-view";
const readView = (): "list" | "map" => { try { return localStorage.getItem(VIEW_KEY) === "map" ? "map" : "list"; } catch { return "list"; } };
const saveView = (v: "list" | "map") => { try { localStorage.setItem(VIEW_KEY, v); } catch { /* no storage: the view just is not remembered */ } };

export function RoutePage() {
  const { data, error, loading, refetch } = useApi<RouteData>("route", TABLES);
  const trip = useApi<{ trip?: { travellers?: number; adults?: number | null; children_ages?: number[] } }>("shortlist", ["brief"]).data?.trip;
  const people = trip?.travellers;
  const { openChat } = useChat();
  const [openId, setOpenId] = useState<string | null>(null);
  const [shown, setShown] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  /** The app's refusal of the last button, shown in the row it was for. */
  const [refusal, setRefusal] = useState<{ rowId: string; say: string } | null>(null);
  const opened = useRef(false);
  const app = useApp();
  const [view, setView] = useState<"list" | "map">(readView);
  /** The person's currency (setting, INR unless set): prices with no currency of their own are in it. */
  const currency = personCurrency(app.settings);
  /** The way of travel shown for each open leg's options (its tab); the first group until one is picked. */
  const [modeTab, setModeTab] = useState<Record<string, string>>({});

  // One open card at a time: the next decision, once, when the route first arrives.
  useEffect(() => {
    if (data && !opened.current) { opened.current = true; setOpenId(firstOpenId(timelineItems(data.rows, data.stops, data.options, people, currency))); }
  }, [data, people]);

  if (loading && !data) return <Page width="narrow" title={label("title.route", "Route")}><Skeleton /></Page>;
  if (error && !data) return <Page width="narrow" title={label("title.route", "Route")}><ErrorCard message={error} onRetry={refetch} /></Page>;
  if (!data) return null;
  const { rows, stops, options } = data;
  const items = timelineItems(rows, stops, options, people, currency);

  /** One call to the app; a clash needing the person's yes comes back as `needsConfirm`. */
  const act = async (rowId: string, path: string, body: unknown, what?: Pending["what"], candidateId?: string) => {
    if (busy) return false;
    setBusy(true);
    setRefusal(null);
    try {
      const r = await post(`route/${encodeURIComponent(rowId)}/${path}`, body);
      if (!r.ok && r.needsConfirm) setPending({ rowId, what: what ?? "choose", candidateId, clashes: r.clashes });
      else { setPending(null); await refetch(); }
    } catch (e) { setRefusal({ rowId, say: sayOf(e) }); return false; }
    finally { setBusy(false); }
  };
  const choose = (rowId: string, candidateId: string, confirm = false) => act(rowId, "choose", { candidate_id: candidateId, ...(confirm && { confirm: true }) }, "choose", candidateId);
  const change = (rowId: string, confirm = false) => act(rowId, "change", confirm ? { confirm: true } : {}, "change");

  const confirmBar = (row: ViewRow) => pending && pending.rowId === row.id ? (
    <div className="tp-clash" role="alert">
      <p className="tp-detail">{confirmLead(pending.clashes, pending.what)} {confirmLines(pending.clashes, rows).join(". ")}. {pending.what === "choose" ? "Choose anyway?" : "Change anyway?"}</p>
      <div className="tp-ask">
        <Button size="sm" variant="app" onClick={() => (pending.what === "choose" ? choose(row.id, pending.candidateId!, true) : change(row.id, true))}>{pending.what === "choose" ? "Choose anyway" : "Change anyway"}</Button>
        <Button size="sm" variant="ghost" onClick={() => setPending(null)}>Cancel</Button>
      </div>
    </div>
  ) : null;

  /** One option or seller card. A seller card (Book) carries Change beside its Book when `withChange` (the first seller): task 19. */
  const optionCard = (row: ViewRow, o: OptionCard, withChange = false) => {
    const book = <AskButton action="book" size="sm" variant="app" ask={() => act(row.id, "book", { seller: o.seller })}>{o.action}</AskButton>;
    const btn = o.action === "Book"
      ? (withChange ? <span className="tp-book-acts"><Button size="sm" variant="ghost" onClick={() => change(row.id)}>Change</Button>{book}</span> : book)
      : <Button size="sm" variant="soft" disabled={busy} onClick={() => choose(row.id, o.id)}>{o.action}</Button>;
    if (o.leg) return <LegOptionCard key={o.id} o={o} icon={modeIcon(o.mode ?? row.mode)} tint={`tp-mode-${o.mode ?? row.mode ?? "other"}`} action={btn} />;
    return (
      <TripCard key={o.id} size="option" image={o.image} icon={row.type === "leg" ? modeIcon(o.mode ?? row.mode) : undefined} title={o.title} subtitle={o.subtitle}
        description={o.description} tone={o.clash ? "risk" : "default"} imageClass={row.type === "leg" ? `tp-mode-${o.mode ?? row.mode ?? "other"}` : undefined}
        actions={o.price ? <span className="tp-price-col"><span className="tp-price">{o.price}</span>{btn}</span> : btn} />
    );
  };
  /** A leg's options under tabs by way of travel ("Trains 4 · Flights 2"); one way of travel needs no tabs. */
  const optionList = (row: ViewRow, opts: OptionCard[]) => {
    const groups = row.type === "leg" && opts.every((o) => o.action.startsWith("Choose")) ? modeGroups(opts) : [];
    if (groups.length < 2) return <div className="tp-options">{opts.map((o, k) => optionCard(row, o, k === 0 && o.action === "Book"))}</div>;
    const cur = groups.find((g) => g.mode === modeTab[row.id]) ?? groups[0];
    return (
      <>
        <div role="group" aria-label="Way of travel" className="tp-seg tp-mode-tabs">
          {groups.map((g) => <button key={g.mode} type="button" aria-pressed={g === cur} onClick={() => setModeTab({ ...modeTab, [row.id]: g.mode })}>{g.label}</button>)}
        </div>
        <div className="tp-options">{cur.items.map((o) => optionCard(row, o))}</div>
      </>
    );
  };
  /** Options found for dates the row no longer has: shown faded, to look at, never to choose. */
  const oldCards = (list: ViewOption[]) => {
    const { stale } = splitOptions(list);
    return stale.length ? <div className="tp-old"><p className="tp-detail">Found for the old dates</p>{stale.map((o) => <TripCard key={o.id} size="option" icon={o.kind === "stay" ? undefined : modeIcon(modeOfKind(o.kind))} title={o.name ?? "Option"} />)}</div> : null;
  };

  /** What an open card shows under it: its options (indented), its one ask, Change, the confirm. */
  const body = (it: TimelineItem) => {
    const i = rows.findIndex((r) => r.id === it.id);
    const row = rows[i];
    if (!row) return null;
    const list = options[row.id] ?? [];
    const isLeg = row.type === "leg";
    const date = isLeg ? legDate(rows, i, stops) : undefined;
    const findAsk = findAskOf({ isLeg, date, people, stay: stops[row.id] });
    const find = () => act(row.id, "find", {});
    const opts = it.options ?? [];
    // A stop's stays to choose from are one line here; the Stays page lists them (owner 2026-11-30).
    const staysLine = row.type === "stop" && row.status === "options" && opts.length ? staySummary(nightly(list, stops[row.id]?.nights), currency) : null;
    // The stays the family hearted on the Stays page, under the line (owner 2026-11-30).
    const saved = staysLine ? splitOptions(list).fresh.filter((o) => o.saved) : [];
    const changeBtn = <Button size="sm" variant="ghost" onClick={() => change(row.id)}>Change</Button>;
    let ask: { text: string; button: string } | null = null;
    if (byRoad(row)) ask = null;
    else if (row.status === "todo") ask = row.none_found != null ? noneFoundAsk(row.none_found, findAsk) : findAsk;
    else if (row.status === "options" && !opts.length) ask = findAsk;
    else if (row.status === "no_answer") ask = row.chosen_id ? null : noAnswerAsk(findAsk);
    else if (row.status === "book" && !opts.length && row.chosen_id) ask = noSellersAsk(findAsk);
    return (
      <div className="tp-body">
        {opts.length ? (staysLine ? <p className="tp-stays-line">{staysLine}</p> : optionList(row, opts)) : null}
        {staysLine && saved.length ? (
          <ul className="tp-stays-saved" aria-label={`Shortlisted stays in ${row.place ?? "this stop"}`}>
            {saved.map((o) => {
              const total = o.offers.length ? Math.min(...o.offers.map((x) => x.price_total)) : null, n = stops[row.id]?.nights;
              return <li key={o.id}><a href={staysHash(row.id)}><Icon name="heart" size={15} /><b>{o.name}</b>{total != null && n ? <span>{formatMoney(Math.round(total / n), currency)} a night</span> : null}</a></li>;
            })}
          </ul>
        ) : null}
        {row.status === "options" && opts.length ? (waitingFor(data.asks, askKey.more(row.id), new Date())
          ? <FindingMore askedAt={data.asks![askKey.more(row.id)]} onDone={refetch} />
          : <div className="tp-more-row">
              {data.asks?.[askKey.nomore(row.id)] ? <span className="tp-detail">No more found.</span> : null}
              {row.type === "stop" ? <Button size="sm" variant="soft" icon="bed-double" onClick={() => { location.hash = staysHash(row.id); }}>See all stays</Button> : null}
              <AskButton action="more" size="sm" variant="ghost" ask={find}>Find more</AskButton>
            </div>) : null}
        {ask ? <AskRow text={ask.text} button={ask.button} action={isLeg ? "find" : "stays"} onAsk={find} /> : null}
        {row.status === "clash" ? <div className="tp-ask"><Button size="sm" variant="app" icon="sparkles" onClick={() => act(row.id, "fix", {})}>Ask the agent to fix</Button>{changeBtn}</div> : null}
        {/* Change sits beside Book on the seller card; alone only when there is no seller card to put it on. */}
        {(row.status === "book" || row.status === "done" || (row.status === "no_answer" && row.chosen_id)) && !opts.some((o) => o.action === "Book") ? <div>{changeBtn}</div> : null}
        {oldCards(list)}
        {confirmBar(row)}
        {refusal?.rowId === row.id ? <p className="tp-detail tp-clash" role="alert">{refusal.say}</p> : null}
      </div>
    );
  };

  /** A pin opens its city in the list, as tapping its card does. */
  const openFromMap = (id: string) => {
    setPending(null);
    setOpenId(id);
    setView("list");
    setTimeout(() => document.querySelector(`[data-row="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
  };
  const pickView = (v: "list" | "map") => { setView(v); saveView(v); };

  return (
    <Page width={view === "map" ? "wide" : "narrow"} title={data.title || tripTitle(rows, typeof app.settings?.destination === "string" ? app.settings.destination : null, typeof app.settings?.trip_name === "string" ? app.settings.trip_name : null, Object.values(stops).map((s) => s.from).sort()[0]) || label("title.route", "Route")} subtitle={tripSubtitle(rows, stops, trip?.adults != null ? trip : null)}
      actions={<div role="group" aria-label="View" className="tp-seg">
        <button type="button" aria-pressed={view === "list"} onClick={() => pickView("list")}>List</button>
        <button type="button" aria-pressed={view === "map"} onClick={() => pickView("map")}>Map</button>
      </div>}>
      {view === "map" ? <RouteMap rows={rows} spans={stops} items={items} openId={openId} onPick={openFromMap} /> : (
        <>
          <Timeline items={items} openId={openId} onToggle={(id) => { setPending(null); setOpenId(openId === id ? null : id); }} body={body}
            cityActions={(id) => <Button size="sm" variant="soft" icon="map-pin" onClick={() => openCityDays(id)}>View places</Button>} />
          <div className="tp-add"><Button size="sm" variant="soft" icon="plus" onClick={() => openChat({ message: "Add a stop to the trip" })}>Add a stop</Button></div>
        </>
      )}
    </Page>
  );
}
