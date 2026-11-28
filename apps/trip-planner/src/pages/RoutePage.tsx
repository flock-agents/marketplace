import { useEffect, useRef, useState } from "react";
import { BigCard, Button, Card, ErrorCard, Page, Route, Skeleton, kitFetch, useChat, useToast } from "../flock/ui";
import { dMon } from "../../server/format";
import { useApi } from "./shared";
import { clashChipCount, clashLine, confirmLead, confirmLines, firstOpen, nightsBar, routeItems, sellerPicks, splitOptions, type NeedsYes, type StopSpans, type ViewOption, type ViewRow } from "./route-model";

interface RouteData { rows: ViewRow[]; stops: StopSpans; options: Record<string, ViewOption[]> }
/** What one row button's call said: done, or the person's confirm is needed first. */
type Reply = { ok: true } | { ok: false; needsConfirm: true; clashes: NeedsYes[] };
/** A choice or change waiting for the person's yes, asked once in place. */
interface Pending { rowId: string; what: "choose" | "change"; candidateId?: string; clashes: NeedsYes[] }

const TABLES = ["route_rows", "candidates", "bookings"];
const sayOf = (e: unknown) => ((e as { body?: { say?: string } })?.body?.say) || (e as Error)?.message || "Something went wrong";
const post = (path: string, body?: unknown) => kitFetch<Reply>(path, { method: "POST", ...(body !== undefined && { body: JSON.stringify(body) }) });

/** The seller pick list and the one button that asks the agent to book there (the agent books it itself; no link out). */
function BookBox({ option, what, again, onBook, onChange }: { option: ViewOption; what: string; again?: boolean; onBook: (seller: string) => void; onChange: () => void }) {
  const picks = sellerPicks(option);
  const [pick, setPick] = useState(0);
  const at = picks[pick];
  return (
    <Card title="Book it" meta={what} actions={<Button size="sm" variant="ghost" onClick={onChange}>Change</Button>}>
      {picks.length > 1 ? (
        <div className="tp-seller-pick" role="radiogroup" aria-label="Where to book">
          {picks.map((p, i) => (
            <button key={p.seller} type="button" role="radio" aria-checked={i === pick} className={`tp-seller${i === pick ? " tp-seller-on" : ""}`} onClick={() => setPick(i)}>
              <span>{p.seller}</span><b>{p.price}</b>
            </button>
          ))}
        </div>
      ) : null}
      {at ? <Button size="sm" variant="app" icon="sparkles" onClick={() => onBook(at.seller)}>{again ? "Book again on" : "Book on"} {at.seller} · {at.price}</Button> : null}
    </Card>
  );
}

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
  const toast = useToast();
  const [openId, setOpenId] = useState<string | null>(null);
  const [shown, setShown] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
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
    try {
      const r = await post(`route/${encodeURIComponent(rowId)}/${path}`, body);
      if (!r.ok && r.needsConfirm) setPending({ rowId, what: what ?? "choose", candidateId, clashes: r.clashes });
      else { setPending(null); await refetch(); }
    } catch (e) { toast.show({ message: sayOf(e), tone: "danger" }); }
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

  const card = (o: ViewOption, extra: { pick?: string; onPick?: (id: string) => void } = {}) => (
    <div key={o.id} className={`tp-opt tp-cl-${Math.min(clashChipCount(o), 5)}`}>
      {extra.onPick
        ? <BigCard as="button" chosen={o.id === extra.pick} faded={o.id !== extra.pick} onClick={() => extra.onPick!(o.id)} title={o.name ?? "Option"} caption={optionCaption(o)} chips={o.chips} />
        : <BigCard as="button" disabled faded label="for the old dates" title={o.name ?? "Option"} caption={optionCaption(o)} chips={o.chips} />}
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
    const prevStop = rows.slice(0, i).reverse().find((r) => r.type === "stop");
    const date = isLeg ? (prevStop ? stops[prevStop.id]?.to : spans[0]?.from) : undefined;
    const findAsk = isLeg
      ? { text: `No options yet for ${date ? dMon(date) : "this leg"}${people ? `, ${people} ${people === 1 ? "person" : "people"}` : ""}.`, button: "Find options" }
      : { text: `No stays yet for ${stay ? `${dMon(stay.from)} – ${dMon(stay.to)}` : "these nights"}.`, button: "Find stays" };
    const what = chosen ? `${chosen.name ?? row.place ?? ""} · ${optionCaption(chosen)}` : "";
    const find = () => act(row.id, "find", {});
    switch (row.status) {
      case "later": return <p className="tp-detail">Stays are searched once the legs in and out are chosen: rooms depend on the dates.</p>;
      case "todo": return <div className="tp-body"><AskRow text={findAsk.text} button={findAsk.button} onAsk={find} />{oldCards}</div>;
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
        if (row.status === "no_answer" && !chosen) return <div className="tp-body"><AskRow text="No answer yet." button="Find again" onAsk={find} />{oldCards}</div>;
        return chosen ? (
          <div className="tp-body">
            {row.status === "no_answer" ? <p className="tp-detail tp-asking">No answer yet.</p> : null}
            <BookBox option={chosen} what={what} again={row.status === "no_answer"} onBook={(seller) => act(row.id, "book", { seller })} onChange={() => change(row.id)} />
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

  return (
    <Page width="narrow" title="Route" subtitle={span}>
      <div className="tp-nights" aria-label="Nights per city">
        {nightsBar(rows, stops).map((c, i) => (
          <div key={c.id} className={`tp-night tp-night-${i % 4}${c.draft ? " tp-night-draft" : ""}`} style={{ flexGrow: Math.max(c.n, 1) }}>
            <b>{c.city}</b><span>{c.n}n</span>
          </div>
        ))}
      </div>
      <Route items={routeItems(rows, stops)} openId={openId} onToggle={(id) => { setPending(null); setOpenId(openId === id ? null : id); }} body={body} />
      <div className="tp-add"><Button size="sm" variant="soft" icon="plus" onClick={() => openChat({ message: "Add a stop to the trip" })}>+ Add a stop</Button></div>
    </Page>
  );
}
