import { useEffect, useState, type ReactNode } from "react";
import { Button, Empty, ErrorCard, Icon, Page, Skeleton, kitFetch, safeHref } from "../flock/ui";
import { useApi, dMon } from "./shared";
import { formatMoney } from "./route-model";
import { photoSrc } from "./photo";
import { ANSWER_DEADLINE_MIN, waitingFor } from "./wait";
import { byRating, topRated } from "./compare-model";

/** One stay option as the server's /api/compare gives it (server/compare.ts). */
interface Opt {
  id: string; name: string; chosen: boolean;
  site: string; site_label: string; url: string | null;
  price_total: number | null; price_per_night: number | null; currency: string | null;
  cancellation: string | null;
  rating: number | null; rating_site: string | null; reviews: number | null; rating_tier: string | null;
  photos: string[]; recent_reviews: { text: string; date?: string }[];
  room: string | null; highlights: string[];
  misses: string[]; not_listed: string[]; why: string | null;
  other_sites: { site: string; site_label: string; price_total: number | null; url: string | null }[];
}
interface Stop { row_id: string; place: string | null; check_in: string | null; check_out: string | null; nights: number | null; status: string; options: Opt[] }
interface Data { currency: string; asks?: Record<string, string>; stops: Stop[] }

const TABLES = ["route_rows", "candidates", "_settings"];
type Sort = "rank" | "price" | "rating";
const sayOf = (e: unknown) => ((e as { body?: { say?: string } })?.body?.say) || (e as Error)?.message || "Something went wrong";

/** A rating shown on the scale its site uses: Airbnb out of 5 (★), the others out of 10. */
function ratingText(o: Opt): { big: string; scale: string } | null {
  if (o.rating == null) return o.rating_tier ? { big: o.rating_tier.charAt(0).toUpperCase() + o.rating_tier.slice(1), scale: "" } : null;
  const fives = (o.rating_site ?? o.site) === "airbnb";
  return fives ? { big: `★ ${(o.rating / 2).toFixed(2)}`, scale: "/ 5" } : { big: o.rating.toFixed(1), scale: "/ 10" };
}
const money = (n: number | null, o: Opt, cur: string) => (n == null ? "—" : formatMoney(n, o.currency || cur));
const viewWord = (o: Opt) => `View on ${o.site_label}`;

/** A photo, large, with the others as thumbnails under it; tapping the large one opens them full screen. */
function Gallery({ o, onOpen, onBad }: { o: Opt; onOpen: (i: number) => void; onBad: (photo: string) => void }) {
  const [at, setI] = useState(0);
  const i = Math.min(at, Math.max(0, o.photos.length - 1));   // a photo that failed has left the list
  const src = photoSrc(o.photos[i]);
  if (!o.photos.length) return <div className="tp-cmp-photo tp-cmp-nophoto"><Icon name="image-off" size={22} /><span>No photos yet</span></div>;
  return (
    <div className="tp-cmp-gallery">
      <button type="button" className="tp-cmp-photo" onClick={() => onOpen(i)} aria-label={`Open the photos of ${o.name}`}>
        {src ? <img src={src} alt={`${o.name}, photo ${i + 1}`} loading="lazy" onError={() => onBad(o.photos[i])} /> : null}
        <span className="tp-cmp-count"><Icon name="images" size={13} /> {i + 1} / {o.photos.length}</span>
      </button>
      {o.photos.length > 1 ? (
        <div className="tp-cmp-thumbs" role="group" aria-label="More photos">
          {o.photos.map((p, k) => (
            <button key={p} type="button" aria-pressed={k === i} onClick={() => setI(k)} aria-label={`Photo ${k + 1}`}>
              <img src={photoSrc(p) ?? undefined} alt="" loading="lazy" onError={() => onBad(p)} />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Every photo of one stay, full screen, with arrows (and the keyboard). */
function Lightbox({ o, start, onClose, onBad }: { o: Opt; start: number; onClose: () => void; onBad: (photo: string) => void }) {
  const [i, setI] = useState(start);
  const n = o.photos.length;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowRight") setI((x) => (x + 1) % n);
      if (e.key === "ArrowLeft") setI((x) => (x - 1 + n) % n);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [n, onClose]);
  return (
    <div className="tp-cmp-lightbox" role="dialog" aria-modal="true" aria-label={`Photos of ${o.name}`} onClick={onClose}>
      <div className="tp-cmp-lb-inner" onClick={(e) => e.stopPropagation()}>
        <div className="tp-cmp-lb-head">
          <b>{o.name}</b><span>{i + 1} / {n} · {o.site_label}</span>
          <button type="button" onClick={onClose} aria-label="Close"><Icon name="x" size={20} /></button>
        </div>
        <img src={photoSrc(o.photos[i]) ?? undefined} alt={`${o.name}, photo ${i + 1}`} onError={() => { onBad(o.photos[i]); onClose(); }} />
        {n > 1 ? <>
          <button type="button" className="tp-cmp-lb-prev" onClick={() => setI((i - 1 + n) % n)} aria-label="Previous photo"><Icon name="chevron-left" size={28} /></button>
          <button type="button" className="tp-cmp-lb-next" onClick={() => setI((i + 1) % n)} aria-label="Next photo"><Icon name="chevron-right" size={28} /></button>
        </> : null}
      </div>
    </div>
  );
}

function Reviews({ o }: { o: Opt }) {
  const [all, setAll] = useState(false);
  if (!o.recent_reviews.length) return <p className="tp-detail tp-cmp-noreviews">No guest reviews read yet.</p>;
  const list = all ? o.recent_reviews : o.recent_reviews.slice(0, 2);
  return (
    <div className="tp-cmp-reviews">
      <h4>What guests say</h4>
      {list.map((r) => <blockquote key={r.text}><p>“{r.text}”</p>{r.date ? <cite>{r.date}</cite> : null}</blockquote>)}
      {o.recent_reviews.length > 2 ? <button type="button" className="tp-cmp-link" onClick={() => setAll(!all)}>{all ? "Show fewer" : `All ${o.recent_reviews.length} reviews`}</button> : null}
    </div>
  );
}

function StayCard({ o, stop, cur, best, onPhotos, onPick, onBad, busy }: { o: Opt; stop: Stop; cur: string; best: { price?: string; rated: Record<string, string> }; onPhotos: (i: number) => void; onPick: () => void; onBad: (photo: string) => void; busy: boolean }) {
  const r = ratingText(o);
  const href = safeHref(o.url);
  return (
    <article className={`tp-cmp-card${o.chosen ? " tp-cmp-chosen" : ""}`} aria-label={o.name}>
      <Gallery o={o} onOpen={onPhotos} onBad={onBad} />
      <div className="tp-cmp-body">
        <div className="tp-cmp-tags">
          <span className={`tp-cmp-site tp-cmp-site-${o.site || "other"}`}>{o.site_label}</span>
          {best.price === o.id ? <span className="tp-cmp-best">Lowest price</span> : null}
          {best.rated[o.id] ? <span className="tp-cmp-best">Top rated on {o.site_label}</span> : null}
          {o.chosen ? <span className="tp-cmp-best tp-cmp-best-on"><Icon name="check" size={12} /> Chosen</span> : null}
        </div>
        <h3 className="tp-cmp-name">{o.name}</h3>
        {o.room ? <p className="tp-cmp-room"><Icon name="bed-double" size={14} /> {o.room}</p> : null}
        <div className="tp-cmp-score">
          {r ? <span className="tp-cmp-rating"><b>{r.big}</b>{r.scale ? <span> {r.scale}</span> : null}</span> : <span className="tp-detail">No rating yet</span>}
          {o.reviews != null ? <span className="tp-detail">{o.reviews.toLocaleString("en-IN")} reviews</span> : null}
        </div>
        <div className="tp-cmp-price">
          <span className="tp-cmp-pn"><b>{money(o.price_per_night, o, cur)}</b> / night</span>
          <span className="tp-detail">{money(o.price_total, o, cur)} for {stop.nights ?? "?"} night{stop.nights === 1 ? "" : "s"}</span>
        </div>
        {o.cancellation ? <p className="tp-cmp-cancel"><Icon name="shield-check" size={14} /> {o.cancellation}</p> : null}
        {o.highlights.length || o.misses.length || o.not_listed.length ? (
          <div className="tp-cmp-chips">
            {o.highlights.map((h) => <span key={h} className="tp-chip">{h}</span>)}
            {[...o.misses, ...o.not_listed.map((x) => `${x} not listed`)].map((m) => <span key={m} className="tp-chip tp-cmp-miss">{m}</span>)}
          </div>
        ) : null}
        {o.why ? <p className="tp-cmp-why">{o.why}</p> : null}
        <Reviews o={o} />
        {o.other_sites.length ? (
          <p className="tp-detail tp-cmp-also">Also on {o.other_sites.map((s, k) => {
            const h = safeHref(s.url);
            const t = `${s.site_label}${s.price_total != null ? ` (${money(s.price_total, o, cur)})` : ""}`;
            return <span key={k}>{k ? ", " : ""}{h ? <a href={h} target="_blank" rel="noopener noreferrer">{t}</a> : t}</span>;
          })}</p>
        ) : null}
        <div className="tp-cmp-acts">
          {href ? <a className="tp-cmp-view" href={href} target="_blank" rel="noopener noreferrer"><Icon name="external-link" size={15} /> {viewWord(o)}</a> : null}
          {o.chosen ? null : <Button size="sm" variant="soft" disabled={busy} onClick={onPick}>Pick this stay</Button>}
        </div>
      </div>
    </article>
  );
}

/** The at-a-glance table: one column per stay, the things a family weighs as rows. */
function Glance({ stop, list, cur, onBad }: { stop: Stop; list: Opt[]; cur: string; onBad: (photo: string) => void }) {
  const rows: { label: string; cell: (o: Opt) => ReactNode }[] = [
    { label: "Site", cell: (o) => { const h = safeHref(o.url); return h ? <a href={h} target="_blank" rel="noopener noreferrer">{o.site_label} ↗</a> : o.site_label; } },
    { label: "Per night", cell: (o) => <b>{money(o.price_per_night, o, cur)}</b> },
    { label: `Total, ${stop.nights ?? "?"} nights`, cell: (o) => money(o.price_total, o, cur) },
    { label: "Rating", cell: (o) => { const r = ratingText(o); return r ? `${r.big}${r.scale ? ` ${r.scale}` : ""}` : "—"; } },
    { label: "Reviews", cell: (o) => (o.reviews != null ? o.reviews.toLocaleString("en-IN") : "—") },
    { label: "Room", cell: (o) => o.room ?? "—" },
    { label: "Cancellation", cell: (o) => o.cancellation ?? "—" },
    { label: "Watch out", cell: (o) => [...o.misses, ...o.not_listed.map((x) => `${x} not listed`)].join("; ") || "—" },
  ];
  return (
    <div className="tp-cmp-glance" role="region" aria-label="At a glance" tabIndex={0}>
      <table>
        <thead><tr><th />{list.map((o) => <th key={o.id} scope="col">
          {o.photos[0] ? <img src={photoSrc(o.photos[0]) ?? undefined} alt="" loading="lazy" onError={() => onBad(o.photos[0])} /> : null}
          <span>{o.name}</span>
        </th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={r.label}><th scope="row">{r.label}</th>{list.map((o) => <td key={o.id}>{r.cell(o)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function ComparePage() {
  const { data, error, loading, refetch } = useApi<Data>("compare", TABLES);
  const [sort, setSort] = useState<Sort>("rank");
  const [view, setView] = useState<"cards" | "table">("cards");
  const [photos, setPhotos] = useState<{ o: Opt; i: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [say, setSay] = useState<{ row: string; text: string } | null>(null);
  const [asking, setAsking] = useState<string | null>(null);
  // A photo whose address does not load is dropped from its stay for this visit: a card never shows a broken picture.
  const [bad, setBad] = useState<ReadonlySet<string>>(new Set());
  const onBad = (photo: string) => setBad((had) => (had.has(photo) ? had : new Set([...had, photo])));
  const [, tick] = useState(0);
  // A page left open lets go of "Reading the listings…" at the deadline.
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 60_000); return () => clearInterval(t); }, []);

  if (loading && !data) return <Page width="full" title="Compare stays"><Skeleton /></Page>;
  if (error && !data) return <Page width="full" title="Compare stays"><ErrorCard message={error} onRetry={refetch} /></Page>;
  if (!data) return null;
  const stops = data.stops.filter((s) => s.options.length)
    .map((s) => (bad.size ? { ...s, options: s.options.map((o) => ({ ...o, photos: o.photos.filter((x) => !bad.has(x)) })) } : s));
  if (!stops.length) {
    return <Page width="full" title="Compare stays"><Empty title="No stays to compare yet" hint="Find stays for a stop on the Route page; they show here side by side." object="plane" /></Page>;
  }

  const pick = async (s: Stop, o: Opt) => {
    if (busy) return;
    setBusy(true); setSay(null);
    try { await kitFetch(`route/${encodeURIComponent(s.row_id)}/choose`, { method: "POST", body: JSON.stringify({ candidate_id: o.id }) }); await refetch(); }
    catch (e) { setSay({ row: s.row_id, text: sayOf(e) }); }
    finally { setBusy(false); }
  };
  const details = async (s: Stop, all: boolean) => {
    setAsking(s.row_id); setSay(null);
    try { await kitFetch(`compare/${encodeURIComponent(s.row_id)}/details`, { method: "POST", body: JSON.stringify(all ? { all: true } : {}) }); await refetch(); }
    catch (e) { setSay({ row: s.row_id, text: sayOf(e) }); }
    finally { setAsking(null); }
  };
  const sorted = (list: Opt[]) => sort === "price" ? [...list].sort((a, b) => (a.price_total ?? Infinity) - (b.price_total ?? Infinity))
    : sort === "rating" ? byRating(list) : list;   // within a site: the sites rate on different scales (compare-model.ts)

  return (
    <Page width="full" title="Compare stays" subtitle="Every stay found, side by side: photos, ratings, guest reviews and where to book it."
      actions={<div className="tp-cmp-controls">
        <div role="group" aria-label="View" className="tp-seg">
          <button type="button" aria-pressed={view === "cards"} onClick={() => setView("cards")}>Cards</button>
          <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")}>Table</button>
        </div>
        <div role="group" aria-label="Sort" className="tp-seg">
          <button type="button" aria-pressed={sort === "rank"} onClick={() => setSort("rank")}>Best fit</button>
          <button type="button" aria-pressed={sort === "price"} onClick={() => setSort("price")}>Price</button>
          <button type="button" aria-pressed={sort === "rating"} onClick={() => setSort("rating")}>Rating</button>
        </div>
      </div>}>
      {stops.map((s) => {
        const list = sorted(s.options);
        const priced = s.options.filter((o) => o.price_total != null);
        const best = {
          price: priced.length > 1 ? priced.reduce((a, b) => (b.price_total! < a.price_total! ? b : a)).id : undefined,
          rated: topRated(s.options),
        };
        const missing = s.options.filter((o) => o.photos.length < 3 || (!o.recent_reviews.length && o.rating == null)).length;
        const reading = waitingFor(data.asks, `details:${s.row_id}`, new Date()) || asking === s.row_id;
        const by = data.asks?.[`details:${s.row_id}`] ? new Date(Date.parse(data.asks[`details:${s.row_id}`]) + ANSWER_DEADLINE_MIN * 60_000) : null;
        return (
          <section key={s.row_id} className="tp-cmp-stop" aria-label={`Stays in ${s.place ?? "this stop"}`}>
            <header className="tp-cmp-head">
              <div>
                <h2>{s.place ?? "Stay"}</h2>
                <p className="tp-detail">{s.check_in && s.check_out ? `${dMon(s.check_in)} → ${dMon(s.check_out)} · ` : ""}{s.nights ?? "?"} nights · {s.options.length} options</p>
              </div>
              <div className="tp-cmp-head-acts">
                {reading
                  ? <p className="tp-finding" role="status"><span className="fl-spin" aria-hidden="true" />Reading each listing for photos and reviews…{by ? <span className="tp-finding-by"> back by {by.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span> : null}</p>
                  : <Button size="sm" variant={missing ? "app" : "ghost"} icon="images" onClick={() => details(s, !missing)}>{missing ? `Get photos & reviews (${missing})` : "Refresh photos & reviews"}</Button>}
              </div>
            </header>
            {say?.row === s.row_id ? <p className="tp-detail tp-clash" role="alert">{say.text}</p> : null}
            {view === "table" ? <Glance stop={s} list={list} cur={data.currency} onBad={onBad} /> : (
              <div className="tp-cmp-grid">
                {list.map((o) => <StayCard key={o.id} o={o} stop={s} cur={data.currency} best={best} busy={busy} onPhotos={(i) => setPhotos({ o, i })} onPick={() => pick(s, o)} onBad={onBad} />)}
              </div>
            )}
          </section>
        );
      })}
      {photos ? <Lightbox o={photos.o} start={photos.i} onClose={() => setPhotos(null)} onBad={onBad} /> : null}
    </Page>
  );
}
