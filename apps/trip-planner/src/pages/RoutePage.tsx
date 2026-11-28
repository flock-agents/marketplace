import { useEffect, useRef, useState } from "react";
import { BookCard } from "./BookCard";
import { RouteMap } from "./RouteMap";
import { BigCard, Button, ErrorCard, Page, Route, Skeleton, kitFetch, useChat } from "../flock/ui";
import { dMon } from "../../server/format";
import { useApi } from "./shared";
import { clashChipCount, clashLine, confirmLead, confirmLines, findAsk as findAskOf, firstOpen, legDate, nightsBar, noAnswerAsk, noneFoundAsk, noSellersAsk, routeItems, sellerPicks, splitOptions, type NeedsYes, type StopSpans, type ViewOption, type ViewRow } from "./route-model";

interface RouteData { rows: ViewRow[]; stops: StopSpans; options: Record<string, ViewOption[]> }
/** What one row button's call said: done, or the person's confirm is needed first. */
type Reply = { ok: true } | { ok: false; needsConfirm: true; clashes: NeedsYes[] };
/** A choice or change waiting for the person's yes, asked once in place. */
interface Pending { rowId: string; what: "choose" | "change"; candidateId?: string; clashes: NeedsYes[] }

const TABLES = ["route_rows", "candidates", "bookings"];
const sayOf = (e: unknown) => ((e as { body?: { say?: string } })?.body?.say) || (e as Error)?.message || "Something went wrong";
const post = (path: string, body?: unknown) => kitFetch<Reply>(path, { method: "POST", ...(body !== undefined && { body: JSON.stringify(body) }) });

function AskRow({ text, button, onAsk }: { text: string; button: string; onAsk: () => void }) {
  return <div className="tp-ask"><span className="tp-detail">{text}</span><Button size="sm" variant="app" icon="sparkles" onClick={onAsk}>{button}</Button></div>;
}

const optionCaption = (o: ViewOption) => {
  const best = sellerPicks(o)[0];
  const at = o.trip?.depart_at ? dMon(o.trip.depart_at) + " " + o.trip.depart_at.slice(11, 16) : "";
  return [at, best?.price].filter(Boolean).join(" · ");
};

export function RoutePage() {
  const { data, error, loading, refetch } = useApi<RouteData>("route", TABLES);
  const people = useApi<{ trip?: { travellers?: number } }>("shortlist", ["brief"]).data?.trip?.travellers;
  const { openChat } = useChat();
  const [openId, setOpenId] = useState<string | null>(null);
  const [shown, setShown] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  /** The app's refusal of the last button, shown in the row it was for. */
  const [refusal, setRefusal] = useState<{ rowId: string; say: string } | null>(null);
  const opened = useRef(false);

  // One open row at a time: the first thing to choose, once, when the route first arrives.
  useEffect(() => {
    if (data && !opened.current) { opened.current = true; setOpenId(firstOpen(data.rows)); }
  }, [data]);

  if (loading && !data) return <Page width="narrow" title="Route"><Skeleton /></Page>;
  if (error && !data) return <Page width="narrow" title="Route"><ErrorCard message={error} onRetry={refetch} /></Page>;
  if (!data) return null;
  const { rows, stops, options } = data;
  const spans = Object.values(stops);
  const span = spans.length ? `${dMon(spans[0].from)} → ${dMon(spans[spans.length - 1].to)} · ${spans.reduce((n, s) => n + s.nights, 0)} nights` : undefined;

  /** One call to the app; a clash needing the person's yes comes back as `needsConfirm`. */
  const act = async (rowId: string, path: string, body: unknown, what?: Pending["what"], candidateId?: string) => {
    if (busy) return;
    setBusy(true);
    setRefusal(null);
    try {
      const r = await post(`route/${encodeURIComponent(rowId)}/${path}`, body);
      if (!r.ok && r.needsConfirm) setPending({ rowId, what: what ?? "choose", candidateId, clashes: r.clashes });
      else { setPending(null); await refetch(); }
    } catch (e) { setRefusal({ rowId, say: sayOf(e) }); }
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

  const card = (o: ViewOption, extra: { pick?: string; onPick?: (id: string) => void; label?: string } = {}) => (
    <div key={o.id} className={`tp-opt tp-cl-${Math.min(clashChipCount(o), 5)}`}>
      {extra.onPick
        ? <BigCard as="button" chosen={o.id === extra.pick} faded={o.id !== extra.pick} onClick={() => extra.onPick!(o.id)} title={o.name ?? "Option"} caption={optionCaption(o)} chips={o.chips} />
        : <BigCard as="button" disabled faded {...(extra.label !== "" && { label: extra.label ?? "for the old dates" })} title={o.name ?? "Option"} caption={optionCaption(o)} chips={o.chips} />}
    </div>
  );

  const body = (it: { id: string }) => {
    const i = rows.findIndex((r) => r.id === it.id);
    const row = rows[i];
    if (!row) return null;
    const list = options[row.id] ?? [];
    const { fresh, stale } = splitOptions(list);
    const chosen = list.find((o) => o.id === row.chosen_id);
    const oldCards = stale.length ? <div className="tp-options">{stale.map((o) => card(o))}</div> : null;
    const isLeg = row.type === "leg";
    const stay = stops[row.id];
    const date = isLeg ? legDate(rows, i, stops) : undefined;
    const findAsk = findAskOf({ isLeg, date, people, stay });
    const what = chosen ? `${chosen.name ?? row.place ?? ""} · ${optionCaption(chosen)}` : "";
    const find = () => act(row.id, "find", {});
    switch (row.status) {
      // Options found before (a migrated copy, or a leg changed since) still show, to look at: a stay is chosen once its legs are.
      case "later": return (
        <div className="tp-body">
          <p className="tp-detail">Stays are searched once the legs in and out are chosen: rooms depend on the dates.</p>
          {fresh.length ? <div className="tp-options">{fresh.map((o) => card(o, { label: "" }))}</div> : null}
          {oldCards}
        </div>
      );
      case "todo": {
        // The agent's find came back with nothing: what it said, and the same button to find again.
        const ask = row.none_found != null ? noneFoundAsk(row.none_found, findAsk) : findAsk;
        return <div className="tp-body"><AskRow text={ask.text} button={ask.button} onAsk={find} />{oldCards}</div>;
      }
      case "searching": return <div className="tp-body"><p className="tp-detail tp-asking">{isLeg ? "Searching in progress. Options will show here." : "Searching in progress. Stays will show here."}</p>{oldCards}</div>;
      case "options": {
        // Options for dates the row no longer has are shown as such and cannot be chosen: the row offers to find again.
        if (!fresh.length) return <div className="tp-body"><AskRow text={findAsk.text} button={findAsk.button} onAsk={find} />{oldCards}</div>;
        const pick = fresh.some((o) => o.id === shown[row.id]) ? shown[row.id] : fresh[0].id;
        const picked = fresh.find((o) => o.id === pick);
        return (
          <div className="tp-body">
            <div><Button size="sm" variant="soft" onClick={find}>Find more</Button></div>
            <div className="tp-options">{fresh.map((o) => card(o, { pick, onPick: (id) => setShown({ ...shown, [row.id]: id }) }))}</div>
            {oldCards}
            {picked ? <div><Button variant="app" size="sm" onClick={() => choose(row.id, picked.id)}>Choose {picked.name ?? "this"}</Button></div> : null}
            {confirmBar(row)}
          </div>
        );
      }
      case "book": case "no_answer":
        if (row.status === "no_answer" && !chosen) { const again = noAnswerAsk(findAsk); return <div className="tp-body"><AskRow text={again.text} button={again.button} onAsk={find} />{oldCards}</div>; }
        if (chosen && row.status === "book" && !sellerPicks(chosen).length) {
          const ask = noSellersAsk(findAsk);
          return <div className="tp-body"><p className="tp-detail">{what}</p><AskRow text={ask.text} button={ask.button} onAsk={find} /><div><Button size="sm" variant="ghost" onClick={() => change(row.id)}>Change</Button></div>{confirmBar(row)}</div>;
        }
        return chosen ? (
          <div className="tp-body">
            {row.status === "no_answer" ? <p className="tp-detail tp-asking">No answer yet.</p> : null}
            <BookCard picks={sellerPicks(chosen)} what={what} onBook={(seller) => act(row.id, "book", { seller })} onChange={() => change(row.id)} />
            {confirmBar(row)}
          </div>
        ) : null;
      case "booking": return <p className="tp-detail tp-asking">Booking in progress. The agent will ask you in the chat if it needs something.</p>;
      case "clash": return (
        <div className="tp-body">
          <div className="tp-clash">
            <p className="tp-detail">{clashLine(row, stops)}</p>
            <div className="tp-ask"><Button size="sm" variant="app" icon="sparkles" onClick={() => act(row.id, "fix", {})}>Ask the agent to fix</Button><Button size="sm" variant="ghost" onClick={() => change(row.id)}>Change</Button></div>
          </div>
          {confirmBar(row)}
        </div>
      );
      case "done": return (
        <div className="tp-body">
          <p className="tp-detail">{chosen ? `${what} · booked` : "Booked"}</p>
          <div><Button size="sm" variant="ghost" onClick={() => change(row.id)}>Change</Button></div>
          {confirmBar(row)}
        </div>
      );
    }
  };

  /** A pin opens its stop's row, as tapping the row does, and brings the row into view. */
  const openFromMap = (id: string) => {
    setPending(null);
    setOpenId(id);
    requestAnimationFrame(() => document.querySelector(`[data-row="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  };

  return (
    <Page width="wide" title="Route" subtitle={span}>
      <div className="tp-route-layout">
      <div className="tp-route-col">
      <div className="tp-nights" aria-label="Nights per city">
        {nightsBar(rows, stops).map((c, i) => (
          <div key={c.id} className={`tp-night tp-night-${i % 4}${c.draft ? " tp-night-draft" : ""}`} style={{ flexGrow: Math.max(c.n, 1) }} title={`${c.city}, ${c.n} nights`}>
            {/* On a phone the segment shows the stop's number on the route instead of its name: no cut-off names. */}
            <b>{c.city}</b><i className="tp-night-num" aria-hidden="true">{i + 1}</i><span>{c.n}n</span>
          </div>
        ))}
      </div>
      <Route items={routeItems(rows, stops, options)} openId={openId} onToggle={(id) => { setPending(null); setOpenId(openId === id ? null : id); }} body={(it) => <>{body(it)}{refusal?.rowId === it.id ? <p className="tp-detail tp-clash" role="alert">{refusal.say}</p> : null}</>} />
      <div className="tp-add"><Button size="sm" variant="soft" icon="plus" onClick={() => openChat({ message: "Add a stop to the trip" })}>+ Add a stop</Button></div>
      </div>
      <RouteMap rows={rows} openId={openId} onPick={openFromMap} />
      </div>
    </Page>
  );
}
