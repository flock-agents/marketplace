import { useEffect, useMemo, useRef } from "react";
import { L, type Leaflet } from "./leaflet";
import { safeHref } from "../flock/ui";
import { photoSrc } from "./photo";
import { formatMoney } from "./route-model";

/** What the map needs of one stay option (a slice of the Compare page's option). */
export interface MapStay {
  id: string; name: string; site_label: string; url: string | null; chosen: boolean; currency: string | null;
  price_per_night: number | null; price_total: number | null;
  rating: number | null; rating_site: string | null; site: string; reviews: number | null;
  photos: string[]; lat: number | null; lng: number | null; location: string | null; loc_approx: boolean;
}

/** Tiles come from the app itself (server/tiles.ts), as on the route and day maps. */
const TILES = "./api/tiles/{z}/{x}/{y}.png";
const ATTRIBUTION = "© OpenStreetMap contributors";
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** "₹6.3k" on a pin: short enough to read at a glance, the whole price in the pin's card. */
export function shortPrice(n: number | null, currency: string): string {
  if (n == null) return "?";
  const sym = currency === "INR" ? "₹" : currency === "EUR" ? "€" : currency === "USD" ? "$" : currency === "GBP" ? "£" : "";
  const v = n >= 1000 ? `${(Math.round(n / 100) / 10).toString()}k` : String(Math.round(n));
  return sym ? `${sym}${v}` : `${v} ${currency}`;
}

/** Stays at the very same point (several placed on one area) are spread a little around it, so each pin can be tapped. */
export function spread(stays: { id: string; lat: number; lng: number }[]): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  const groups = new Map<string, { id: string; lat: number; lng: number }[]>();
  for (const s of stays) { const k = `${s.lat.toFixed(5)},${s.lng.toFixed(5)}`; groups.set(k, [...(groups.get(k) ?? []), s]); }
  for (const g of groups.values()) {
    g.forEach((s, i) => {
      if (g.length === 1) { out[s.id] = [s.lat, s.lng]; return; }
      const a = (2 * Math.PI * i) / g.length, r = 0.004; // about 400 m
      out[s.id] = [s.lat + r * Math.sin(a), s.lng + r * Math.cos(a)];
    });
  }
  return out;
}

function ratingWord(s: MapStay): string {
  if (s.rating == null) return "";
  return (s.rating_site ?? s.site) === "airbnb" ? `★ ${(s.rating / 2).toFixed(2)}` : `${s.rating.toFixed(1)}/10`;
}

/** One stay's card in its pin's popup: photo, name, site, price, rating, where, and the link to the listing. */
function popupHtml(s: MapStay, nights: number | null, money: (n: number | null) => string): string {
  const img = photoSrc(s.photos[0]);
  const href = safeHref(s.url);
  const rating = ratingWord(s);
  return `<div class="tp-smap-pop">
    ${img ? `<img src="${esc(img)}" alt="" />` : ""}
    <div class="tp-smap-pop-body">
      <span class="tp-cmp-site tp-cmp-site-${esc(s.site || "other")}">${esc(s.site_label)}</span>
      <b class="tp-smap-pop-name">${esc(s.name)}</b>
      <span class="tp-smap-pop-price"><b>${esc(money(s.price_per_night))}</b> / night · ${esc(money(s.price_total))} for ${nights ?? "?"} nights</span>
      ${rating ? `<span class="tp-smap-pop-rating">${esc(rating)}${s.reviews != null ? ` · ${s.reviews} reviews` : ""}</span>` : ""}
      ${s.location ? `<span class="tp-smap-pop-where">${esc(s.location)}${s.loc_approx ? " (area, not the exact spot)" : ""}</span>` : s.loc_approx ? `<span class="tp-smap-pop-where">Area only, not the exact spot</span>` : ""}
      ${href ? `<a class="tp-cmp-view" href="${esc(href)}" target="_blank" rel="noopener noreferrer">View on ${esc(s.site_label)} ↗</a>` : ""}
    </div>
  </div>`;
}

/** The stays of one stop as price pins on a map (owner 2026-11-30: "how these options are laid out on a map"). */
export function StayMap({ stays, nights, currency, where, selected, onSelect }: {
  stays: MapStay[]; nights: number | null; currency: string; where: string;
  selected: string | null; onSelect: (id: string | null) => void;
}) {
  // Keyed on what the pins show, so a re-render with the same stays (a new sort, a pick) keeps the map and its open card.
  const sig = JSON.stringify(stays.map((s) => [s.id, s.lat, s.lng, s.price_per_night, s.price_total, s.chosen, s.rating, s.reviews, s.photos[0], s.location, s.loc_approx, s.url]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const placed = useMemo(() => stays.filter((s): s is MapStay & { lat: number; lng: number } => s.lat != null && s.lng != null), [sig]);
  const points = useMemo(() => spread(placed), [placed]);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const layer = useRef<Leaflet.LayerGroup | null>(null);
  const markers = useRef<Record<string, Leaflet.Marker>>({});
  const pick = useRef(onSelect); pick.current = onSelect;
  const has = placed.length > 0;

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { scrollWheelZoom: false });
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(m);
    map.current = m; layer.current = L.layerGroup().addTo(m);
    m.setView([11.6, 76.1], 10);
    m.on("popupclose", () => pick.current(null));
    const t = setTimeout(() => m.invalidateSize(), 0);
    return () => { clearTimeout(t); m.remove(); map.current = null; layer.current = null; };
  }, [has]);

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    markers.current = {};
    for (const s of placed) {
      const p = points[s.id];
      const html = `<span class="tp-smap-pin${s.chosen ? " tp-smap-pin-chosen" : ""}${s.loc_approx ? " tp-smap-pin-approx" : ""}">${esc(shortPrice(s.price_per_night, currency))}</span>`;
      const mk = L.marker(p, { icon: L.divIcon({ className: "tp-smap-wrap", html, iconSize: [64, 28], iconAnchor: [32, 14] }), title: s.name, keyboard: true, riseOnHover: true })
        .bindPopup(popupHtml(s, nights, (n) => (n == null ? "-" : formatMoney(n, s.currency || currency))), { maxWidth: 280, minWidth: 240, closeButton: true, autoPanPadding: [20, 20] })
        .on("click", () => pick.current(s.id))
        .addTo(g);
      markers.current[s.id] = mk;
    }
    const pts = Object.values(points);
    const fit = () => {
      if (!pts.length) return;
      m.invalidateSize();
      if (pts.length === 1) m.setView(pts[0], 13);
      else m.fitBounds(pts, { padding: [50, 50], maxZoom: 14 });
    };
    fit();
  }, [placed, points, nights, currency]);

  // A stay picked in the list opens its pin's card.
  useEffect(() => {
    for (const [id, mk] of Object.entries(markers.current)) mk.getElement()?.classList.toggle("tp-smap-on", id === selected);
    const mk = selected ? markers.current[selected] : null;
    if (mk && !mk.isPopupOpen()) mk.openPopup();
  }, [selected, placed]);

  const missing = stays.filter((s) => s.lat == null || s.lng == null);
  return (
    <div className="tp-smap">
      {has ? <div ref={el} className="tp-map tp-smap-map" role="region" aria-label={`Map of the stays in ${where}`} />
        : <div className="tp-map tp-map-empty"><span className="tp-detail">The stays show here once their locations are read from each listing.</span></div>}
      <ol className="tp-smap-list" aria-label={`Stays in ${where}`}>
        {stays.map((s) => (
          <li key={s.id}>
            <button type="button" aria-pressed={s.id === selected} disabled={s.lat == null} onClick={() => onSelect(s.id)}>
              <span className={`tp-smap-pin tp-smap-pin-sm${s.chosen ? " tp-smap-pin-chosen" : ""}`}>{shortPrice(s.price_per_night, currency)}</span>
              <span className="tp-smap-list-text">
                <b>{s.name}</b>
                <span className="tp-detail">{s.site_label}{ratingWord(s) ? ` · ${ratingWord(s)}` : ""}{s.lat == null ? " · not on the map yet" : s.loc_approx ? " · area only" : ""}</span>
              </span>
            </button>
          </li>
        ))}
      </ol>
      {missing.length && has ? <p className="tp-detail">{missing.length} of {stays.length} not on the map yet.</p> : null}
    </div>
  );
}
