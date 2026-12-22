import { useEffect, useState, type MouseEvent } from "react";
import { Button, Empty, ErrorCard, Icon, Page, Skeleton, kitFetch, label, safeHref, useBackClose, useNow } from "../flock/ui";
import { useApi, dMon } from "./shared";
import { formatMoney } from "./route-model";
import { photoSrc } from "./photo";
import { ANSWER_DEADLINE_MIN, waitingFor } from "./wait";
import { topRated } from "./compare-model";
import { StayMap } from "./StayMap";
import {
  NO_FILTERS, filterStays, filtersOn, mustHaveFacet, pickStop, priceBands, siteFacet, sortStays, staysHash, stopFromHash, stopTabs,
  type Facet, type LabelledBand, type RatingChoice, type StaySort,
} from "./stays-model";

/** One stay option as the server's /api/compare gives it (server/compare.ts). */
interface Opt {
  id: string; name: string; chosen: boolean; saved: boolean;
  site: string; site_label: string; url: string | null;
  price_total: number | null; price_per_night: number | null; currency: string | null;
  cancellation: string | null;
  rating: number | null; rating_site: string | null; reviews: number | null; rating_tier: string | null;
  photos: string[]; recent_reviews: { text: string; date?: string }[];
  room: string | null; highlights: string[];
  lat: number | null; lng: number | null; location: string | null; loc_approx: boolean;
  misses: string[]; not_listed: string[]; why: string | null;
  other_sites: { site: string; site_label: string; price_total: number | null; url: string | null }[];
}
interface Stop { row_id: string; place: string | null; check_in: string | null; check_out: string | null; nights: number | null; status: string; options: Opt[] }
interface Data { currency: string; asks?: Record<string, string>; stops: Stop[] }
/** The filters as the panel holds them: the price band by its id, the rest as the model takes them. */
interface Picked { band: string | null; sites: string[]; must: string[]; rating: RatingChoice }

const TABLES = ["route_rows", "candidates", "_settings"];
const NONE: Picked = { band: null, sites: [], must: [], rating: "any" };
const sayOf = (e: unknown) => ((e as { body?: { say?: string } })?.body?.say) || (e as Error)?.message || "Something went wrong";
const nightsWord = (n: number | null) => `${n ?? "?"} night${n === 1 ? "" : "s"}`;

/** A rating shown on the scale its site uses: Airbnb out of 5 (★), the others out of 10. */
function ratingText(o: Opt): { big: string; scale: string } | null {
  if (o.rating == null) return o.rating_tier ? { big: o.rating_tier.charAt(0).toUpperCase() + o.rating_tier.slice(1), scale: "" } : null;
  const fives = (o.rating_site ?? o.site) === "airbnb";
  return fives ? { big: `★ ${(o.rating / 2).toFixed(2)}`, scale: "/ 5" } : { big: o.rating.toFixed(1), scale: "/ 10" };
}
const money = (n: number | null, o: Opt, cur: string) => (n == null ? "-" : formatMoney(n, o.currency || cur));

/** The stop in the address ("#/stays/<row_id>"), followed as the address changes. */
function useHashStop(): string | null {
  const [id, setId] = useState(() => stopFromHash(location.hash));
  useEffect(() => {
    const on = () => setId(stopFromHash(location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return id;
}

/** A row's photo with arrows to the others and "2 / 12". */
function RowPhoto({ o, onBad }: { o: Opt; onBad: (photo: string) => void }) {
  const [at, setI] = useState(0);
  const n = o.photos.length;
  if (!n) return <div className="tp-stay-photo tp-stay-nophoto"><Icon name="image-off" size={22} /><span>No photos yet</span></div>;
  const i = Math.min(at, n - 1);   // a photo that failed has left the list
  const src = photoSrc(o.photos[i]);
  return (
    <div className="tp-stay-photo">
      {src ? <img src={src} alt={`${o.name}, photo ${i + 1}`} loading="lazy" onError={() => onBad(o.photos[i])} /> : null}
      {n > 1 ? <>
        <button type="button" className="tp-stay-prev" onClick={() => setI((i - 1 + n) % n)} aria-label={`Previous photo of ${o.name}`}><Icon name="chevron-left" size={18} /></button>
        <button type="button" className="tp-stay-next" onClick={() => setI((i + 1) % n)} aria-label={`Next photo of ${o.name}`}><Icon name="chevron-right" size={18} /></button>
      </> : null}
      <span className="tp-stay-count">{i + 1} / {n}</span>
    </div>
  );
}

/** Every photo of one stay, full screen, with arrows (and the keyboard). */
function Lightbox({ o, start, onClose, onBad }: { o: Opt; start: number; onClose: () => void; onBad: (photo: string) => void }) {
  const [i, setI] = useState(start);
  const n = o.photos.length;
  useBackClose(true, onClose);   // shown only while open: Back closes the photos, never the app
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

/** What an opened row shows under it: every photo, every review, and the rest of what is known. */
function StayMore({ o, cur, onPhotos, onBad }: { o: Opt; cur: string; onPhotos: (i: number) => void; onBad: (photo: string) => void }) {
  return (
    <div className="tp-stay-more" id={`tp-stay-more-${o.id}`}>
      {o.photos.length ? (
        <div className="tp-stay-thumbs" role="group" aria-label={`All photos of ${o.name}`}>
          {o.photos.map((p, k) => (
            <button key={p} type="button" onClick={() => onPhotos(k)} aria-label={`Open photo ${k + 1} of ${o.photos.length}`}>
              <img src={photoSrc(p) ?? undefined} alt="" loading="lazy" onError={() => onBad(p)} />
            </button>
          ))}
        </div>
      ) : null}
      {o.why ? <p className="tp-stay-why">{o.why}</p> : null}
      {o.recent_reviews.length ? (
        <div className="tp-cmp-reviews">
          <h4>What guests say</h4>
          {o.recent_reviews.map((r) => <blockquote key={r.text}><p>“{r.text}”</p>{r.date ? <cite>{r.date}</cite> : null}</blockquote>)}
        </div>
      ) : <p className="tp-detail">No guest reviews read yet.</p>}
      {o.other_sites.length ? (
        <p className="tp-detail tp-stay-also">Also on {o.other_sites.map((s, k) => {
          const h = safeHref(s.url);
          const t = `${s.site_label}${s.price_total != null ? ` (${money(s.price_total, o, cur)})` : ""}`;
          return <span key={k}>{k ? ", " : ""}{h ? <a href={h} target="_blank" rel="noopener noreferrer">{t}</a> : t}</span>;
        })}</p>
      ) : null}
    </div>
  );
}

/** One stay as a row of the list: photo, what it is, and its price and actions; a click on the row opens it in place. */
function StayRow({ o, stop, cur, best, open, onToggle, onPhotos, onPick, onSave, onFetch, reading, onBad, busy }: {
  o: Opt; stop: Stop; cur: string; best: { price?: string; rated: Record<string, string> }; open: boolean;
  onToggle: () => void; onPhotos: (i: number) => void; onPick: () => void; onBad: (photo: string) => void; busy: boolean;
  /** The heart: on or off the stop's shortlist. */ onSave: () => void; /** This listing's photos and reviews, read by the agent. */ onFetch: () => void; reading: boolean;
}) {
  // Read before: it has its photos and a rating or reviews (what the header's count goes by).
  const read = o.photos.length >= 3 && (o.recent_reviews.length > 0 || o.rating != null);
  const r = ratingText(o);
  const href = safeHref(o.url);
  const snippet = o.recent_reviews[0]?.text;
  const flags = [...o.misses, ...o.not_listed.map((x) => `${x} not listed`)];
  // The whole row opens it, but never a click meant for one of its own buttons or links.
  const rowClick = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest("a, button, input")) onToggle(); };
  return (
    <article className={`tp-stay-card${o.chosen ? " tp-stay-chosen" : ""}${open ? " tp-stay-open" : ""}`} aria-label={o.name}>
      <div className="tp-stay-row" onClick={rowClick}>
        <div className="tp-stay-photowrap">
          <RowPhoto o={o} onBad={onBad} />
          <button type="button" className="tp-stay-heart" aria-pressed={o.saved} disabled={busy} onClick={onSave}
            aria-label={o.saved ? `Take ${o.name} off the shortlist` : `Add ${o.name} to the shortlist`} title={o.saved ? "On the shortlist" : "Add to shortlist"}>
            <Icon name="heart" size={18} />
          </button>
        </div>
        <div className="tp-stay-main">
          {best.price === o.id || best.rated[o.id] || o.chosen ? (
            <div className="tp-stay-tags">
              {o.chosen ? <span className="tp-cmp-best tp-cmp-best-on"><Icon name="check" size={12} /> Chosen</span> : null}
              {best.price === o.id ? <span className="tp-cmp-best">Lowest price</span> : null}
              {best.rated[o.id] ? <span className="tp-cmp-best">Top rated on {o.site_label}</span> : null}
            </div>
          ) : null}
          <h3 className="tp-stay-name">
            {href ? <a href={href} target="_blank" rel="noopener noreferrer" title={`Open on ${o.site_label}`}><span>{o.name}</span><Icon name="external-link" size={15} /></a> : <span>{o.name}</span>}
            <button type="button" aria-expanded={open} aria-controls={`tp-stay-more-${o.id}`} aria-label={open ? `Show less of ${o.name}` : `Show more of ${o.name}`} onClick={onToggle}>
              <Icon name={open ? "chevron-up" : "chevron-down"} size={16} />
            </button>
          </h3>
          <p className="tp-stay-where">
            <span className={`tp-cmp-site tp-cmp-site-${o.site || "other"}`}>{o.site_label}</span>
            {o.location ? <span>{o.location}</span> : null}
          </p>
          <p className="tp-stay-score">
            {r ? <span className="tp-cmp-rating"><b>{r.big}</b>{r.scale ? <span> {r.scale}</span> : null}</span> : <span className="tp-detail">No rating yet</span>}
            {o.reviews != null ? <span className="tp-detail">{o.reviews.toLocaleString("en-IN")} reviews</span> : null}
          </p>
          {o.room ? <p className="tp-stay-room"><Icon name="bed-double" size={14} /> {o.room}</p> : null}
          {o.highlights.length || flags.length ? (
            <div className="tp-stay-chips">
              {o.highlights.map((h) => <span key={h} className="tp-chip">{h}</span>)}
              {flags.map((m) => <span key={m} className="tp-chip tp-cmp-miss">{m}</span>)}
            </div>
          ) : null}
          {snippet && !open ? <p className="tp-stay-snippet">“{snippet}”</p> : null}
        </div>
        <div className="tp-stay-side">
          <p className="tp-stay-price"><b>{money(o.price_per_night, o, cur)}</b><span>a night</span></p>
          <p className="tp-detail">{money(o.price_total, o, cur)} for {nightsWord(stop.nights)}</p>
          {o.cancellation ? <p className="tp-stay-cancel"><Icon name="shield-check" size={14} /> {o.cancellation}</p> : null}
          <div className="tp-stay-acts">
            {href && !read ? <Button size="sm" variant="ghost" icon="images" disabled={reading} onClick={onFetch}>{reading ? "Reading…" : "Fetch reviews"}</Button> : null}
            {o.chosen ? null : <Button size="sm" variant="soft" disabled={busy} onClick={onPick}>Pick this stay</Button>}
          </div>
        </div>
      </div>
      {open ? <StayMore o={o} cur={cur} onPhotos={onPhotos} onBad={onBad} /> : null}
    </article>
  );
}

/** The filters of one stop's stays: price a night, site, must-haves, rating. Only what its stays can be told apart by. */
function Filters({ bands, sites, musts, rated, picked, set }: {
  bands: LabelledBand[]; sites: Facet[]; musts: Facet[]; rated: boolean; picked: Picked; set: (p: Picked) => void;
}) {
  const siteOn = (label: string) => !picked.sites.length || picked.sites.includes(label);
  const toggleSite = (label: string) => {
    const now = sites.map((s) => s.label).filter((l) => (l === label ? !siteOn(l) : siteOn(l)));
    set({ ...picked, sites: now.length === sites.length ? [] : now });   // every site (or none left) = no site filter
  };
  const toggleMust = (label: string) => set({ ...picked, must: picked.must.includes(label) ? picked.must.filter((m) => m !== label) : [...picked.must, label] });
  return (
    <form className="tp-stays-filters" aria-label="Filters" onSubmit={(e) => e.preventDefault()}>
      {bands.length ? (
        <fieldset>
          <legend>Price a night</legend>
          <label><input type="radio" name="tp-f-price" checked={picked.band == null} onChange={() => set({ ...picked, band: null })} /> Any</label>
          {bands.map((b) => <label key={b.id}><input type="radio" name="tp-f-price" checked={picked.band === b.id} onChange={() => set({ ...picked, band: b.id })} /> {b.label}</label>)}
        </fieldset>
      ) : null}
      {sites.length > 1 ? (
        <fieldset>
          <legend>Site</legend>
          {sites.map((s) => <label key={s.label}><input type="checkbox" checked={siteOn(s.label)} onChange={() => toggleSite(s.label)} /> {s.label} <span className="tp-stays-n">{s.count}</span></label>)}
        </fieldset>
      ) : null}
      {musts.length ? (
        <fieldset>
          <legend>Must have</legend>
          {musts.map((m) => <label key={m.label}><input type="checkbox" checked={picked.must.includes(m.label)} onChange={() => toggleMust(m.label)} /> {m.label} <span className="tp-stays-n">{m.count}</span></label>)}
        </fieldset>
      ) : null}
      {rated ? (
        <fieldset>
          <legend>Rating</legend>
          <label><input type="radio" name="tp-f-rating" checked={picked.rating === "any"} onChange={() => set({ ...picked, rating: "any" })} /> Any</label>
          <label><input type="radio" name="tp-f-rating" checked={picked.rating === "top"} onChange={() => set({ ...picked, rating: "top" })} /> Top half of its site</label>
        </fieldset>
      ) : null}
    </form>
  );
}

export function StaysPage() {
  const { data, error, loading, refetch } = useApi<Data>("compare", TABLES);
  const asked = useHashStop();
  const [sort, setSort] = useState<StaySort>("rank");
  const [view, setView] = useState<"list" | "map">("list");
  const [picked, setPicked] = useState<Picked>(NONE);
  const [panel, setPanel] = useState(false);   // the filter panel, at phone width
  const [openId, setOpenId] = useState<string | null>(null);
  const [pin, setPin] = useState<string | null>(null);
  const [photos, setPhotos] = useState<{ id: string; i: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [say, setSay] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  // A photo whose address does not load is dropped from its stay for this visit: a row never shows a broken picture.
  const [bad, setBad] = useState<ReadonlySet<string>>(new Set());
  const onBad = (photo: string) => setBad((had) => (had.has(photo) ? had : new Set([...had, photo])));
  // A page left open lets go of "Reading the listings…" at the deadline: the page's clock moves each minute.
  const now = useNow();

  const stopId = data ? pickStop(data.stops, asked) : null;
  // Another stop: its own filters (the price bands and sites are that stop's), nothing open; the sort and the view stay.
  useEffect(() => { setPicked(NONE); setOpenId(null); setPin(null); setSay(null); setPanel(false); }, [stopId]);

  if (loading && !data) return <Page width="full" title={label("title.stays", "Stays")}><Skeleton /></Page>;
  if (error && !data) return <Page width="full" title={label("title.stays", "Stays")}><ErrorCard message={error} onRetry={refetch} /></Page>;
  if (!data) return null;
  const found = data.stops.find((x) => x.row_id === stopId);
  if (!found) {
    return <Page width="full" title={label("title.stays", "Stays")}><Empty title="No stays yet" hint="Find stays for a stop on the Route page; they are listed here with their photos, ratings and prices." object="plane" /></Page>;
  }
  const s: Stop = bad.size ? { ...found, options: found.options.map((o) => ({ ...o, photos: o.photos.filter((x) => !bad.has(x)) })) } : found;
  const cur = data.currency;
  const tabs = stopTabs(data.stops);

  const post = (path: string, body: unknown) => kitFetch(path, { method: "POST", body: JSON.stringify(body) });
  const pick = async (o: Opt) => {
    if (busy) return;
    setBusy(true); setSay(null);
    try { await post(`route/${encodeURIComponent(s.row_id)}/choose`, { candidate_id: o.id }); await refetch(); }
    catch (e) { setSay(sayOf(e)); }
    finally { setBusy(false); }
  };
  const save = async (o: Opt) => {
    if (busy) return;
    setBusy(true); setSay(null);
    try { await post(`compare/${encodeURIComponent(s.row_id)}/save`, { id: o.id, saved: !o.saved }); await refetch(); }
    catch (e) { setSay(sayOf(e)); }
    finally { setBusy(false); }
  };
  const details = async (body: { all?: boolean; want?: "location"; id?: string }) => {
    setAsking(true); setSay(null);
    try { await post(`compare/${encodeURIComponent(s.row_id)}/details`, body); await refetch(); }
    catch (e) { setSay(sayOf(e)); }
    finally { setAsking(false); }
  };

  const bands = priceBands(s.options, cur);
  const sites = siteFacet(s.options), musts = mustHaveFacet(s.options);
  const rated = s.options.some((o) => o.rating != null);
  const filters = { ...NO_FILTERS, price: bands.find((b) => b.id === picked.band) ?? null, sites: picked.sites, must: picked.must, rating: picked.rating };
  const on = filtersOn(filters);
  const list = sortStays(filterStays(s.options, filters), sort);
  const hasFilters = bands.length > 0 || sites.length > 1 || musts.length > 0 || rated;
  const priced = s.options.filter((o) => o.price_per_night != null);
  const best = {
    price: priced.length > 1 ? priced.reduce((a, b) => (b.price_per_night! < a.price_per_night! ? b : a)).id : undefined,
    rated: topRated(s.options),
  };
  const missing = s.options.filter((o) => o.photos.length < 3 || (!o.recent_reviews.length && o.rating == null)).length;
  const unplaced = s.options.filter((o) => o.url && (o.lat == null || o.lng == null)).length;
  const askedAt = data.asks?.[`details:${s.row_id}`];
  const reading = waitingFor(data.asks, `details:${s.row_id}`, new Date(now)) || asking;
  const by = askedAt ? new Date(Date.parse(askedAt) + ANSWER_DEADLINE_MIN * 60_000) : null;
  const shown = photos ? s.options.find((o) => o.id === photos.id) : null;
  const clear = <button type="button" className="tp-cmp-link" onClick={() => setPicked(NONE)}>Clear filters</button>;
  const count = `${s.options.length} stay${s.options.length === 1 ? "" : "s"}`;

  return (
    <Page width="full" title={label("title.stays", "Stays")}>
      {tabs.length > 1 ? (
        <nav className="tp-stays-tabs" aria-label="Stops">
          {tabs.map((t) => (
            <a key={t.row_id} href={staysHash(t.row_id)} aria-current={t.row_id === s.row_id ? "page" : undefined} aria-label={`${t.label} stays${t.chosen ? ", stay chosen" : ""}`}>
              {t.chosen ? <Icon name="check" size={14} /> : null}
              <b>{t.place}</b>{t.nights ? <span>{t.nights}</span> : null}<span className="tp-stays-n">{t.count}</span>
            </a>
          ))}
        </nav>
      ) : null}
      <section className={`tp-stays${tabs.length > 1 ? " tp-stays-tabbed" : ""}`} aria-label={`Stays in ${s.place ?? "this stop"}`}>
        <header className="tp-stays-head">
          <div>
            <h2>{s.place ?? "Stay"}</h2>
            <p className="tp-detail">
              {s.check_in && s.check_out ? `${dMon(s.check_in)} – ${dMon(s.check_out)} · ` : ""}{nightsWord(s.nights)} · {on ? `${list.length} of ${count}` : count}
              {on ? <> · {clear}</> : null}
            </p>
          </div>
          <div className="tp-stays-head-acts">
            {reading
              ? <p className="tp-finding" role="status"><span className="fl-spin" aria-hidden="true" />Reading each listing for photos and reviews…{by ? <span className="tp-finding-by"> back by {by.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span> : null}</p>
              : <>
                  {view === "map" && unplaced ? <Button size="sm" variant="ghost" icon="map-pin" onClick={() => details({ want: "location" })}>Find them on the map ({unplaced})</Button> : null}
                  {missing > 1 ? <Button size="sm" variant="ghost" icon="images" onClick={() => details({})}>Fetch all reviews ({missing})</Button> : null}
                </>}
          </div>
        </header>
        <div className="tp-stays-bar">
          {hasFilters ? <button type="button" className={`tp-stays-filterbtn${on ? " tp-stays-filterbtn-on" : ""}`} aria-expanded={panel} aria-controls="tp-stays-panel" onClick={() => setPanel(!panel)}><Icon name="sliders-horizontal" size={15} /> <span>Filters{on ? " (on)" : ""}</span></button> : null}
          <div role="group" aria-label="Sort" className="tp-seg">
            <button type="button" aria-pressed={sort === "rank"} onClick={() => setSort("rank")}>Best fit</button>
            <button type="button" aria-pressed={sort === "price"} onClick={() => setSort("price")}>Price</button>
            <button type="button" aria-pressed={sort === "rating"} onClick={() => setSort("rating")}>Rating</button>
          </div>
          <div role="group" aria-label="View" className="tp-seg tp-stays-view">
            <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")}>List</button>
            <button type="button" aria-pressed={view === "map"} onClick={() => setView("map")}>Map</button>
          </div>
        </div>
        {say ? <p className="tp-detail tp-clash" role="alert">{say}</p> : null}
        <div className={`tp-stays-body${hasFilters ? "" : " tp-stays-nofilters"}`}>
          {hasFilters ? (
            <aside id="tp-stays-panel" className={`tp-stays-panel${panel ? " tp-stays-panel-open" : ""}`}>
              <Filters bands={bands} sites={sites} musts={musts} rated={rated} picked={picked} set={setPicked} />
            </aside>
          ) : null}
          <div className="tp-stays-results">
            {!list.length ? <p className="tp-stays-none">No stay fits these filters. {clear}</p>
              : view === "map" ? <StayMap stays={list} nights={s.nights} currency={cur} where={s.place ?? "this stop"} selected={pin} onSelect={setPin} />
              : (
                <div className="tp-stays-list">
                  {list.map((o) => <StayRow key={o.id} o={o} stop={s} cur={cur} best={best} busy={busy} open={openId === o.id}
                    onToggle={() => setOpenId(openId === o.id ? null : o.id)} onPhotos={(i) => setPhotos({ id: o.id, i })} onPick={() => pick(o)} onSave={() => save(o)} onFetch={() => details({ id: o.id })} reading={reading} onBad={onBad} />)}
                </div>
              )}
          </div>
        </div>
      </section>
      {shown && shown.photos.length ? <Lightbox o={shown} start={Math.min(photos!.i, shown.photos.length - 1)} onClose={() => setPhotos(null)} onBad={onBad} /> : null}
    </Page>
  );
}
