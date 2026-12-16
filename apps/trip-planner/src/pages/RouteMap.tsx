import { useEffect, useMemo, useRef, useState } from "react";
import { L, type Leaflet } from "./leaflet";
import { useApi } from "./shared";
import { CITY_ZOOM, SPOT_ZOOM, missingLine, routeMapModel, routePinCard, type MapPlaces } from "./map-model";
import type { StopSpans, TimelineItem, ViewRow } from "./route-model";
import { MapPinCard, noHover } from "./MapPinCard";

/** Tiles come from the app itself (server/tiles.ts): the page may load images only from the app. */
const TILES = "./api/tiles/{z}/{x}/{y}.png";
const ATTRIBUTION = "© OpenStreetMap contributors";

const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const DASH = { solid: undefined, dashed: "4 8", "dotted-off": "1 8" } as const;

/** The route on a map, full width: numbered stops with a card (name, nights and dates), a line for each leg, and the city's
 *  places as small points from zoom 11. A stop's pin opens its city in the list (`onPick`); the open stop's pin is marked. */
export function RouteMap({ rows, spans, items, openId, onPick }: { rows: ViewRow[]; spans: StopSpans; items: TimelineItem[]; openId: string | null; onPick: (id: string) => void }) {
  const where = useApi<{ coords: MapPlaces["coords"]; spots?: MapPlaces["spots"] }>("map", ["route_rows", "places", "activities"]);
  const model = useMemo(() => routeMapModel(rows, spans, { coords: where.data?.coords ?? {}, spots: where.data?.spots ?? [] }), [rows, spans, where.data]);
  const missing = useMemo(() => rows.filter((r) => r.type === "stop" && r.place && !where.data?.coords[r.place.trim()]).map((r) => r.place!.trim()), [rows, where.data]);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const layer = useRef<Leaflet.LayerGroup | null>(null);
  const fitted = useRef<string | null>(null);
  const touched = useRef(false); // the person has moved or zoomed the map: it is theirs from then on
  const refit = useRef<() => void>(() => {});
  const pick = useRef(onPick); pick.current = onPick;
  const hasMap = model.pins.length > 0;
  // The city whose card shows over the map (hover, or a first tap on a phone), at its pin's point in the map's box.
  const [hover, setHover] = useState<{ id: string; x: number; y: number; w: number; h: number } | null>(null);
  const hoverRef = useRef(hover); hoverRef.current = hover;
  const markers = useRef<Record<string, Leaflet.Marker>>({});
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stay = () => { if (leaving.current) clearTimeout(leaving.current); leaving.current = null; };
  const leave = () => { stay(); leaving.current = setTimeout(() => setHover(null), 180); };
  const show = (id: string, lat: number, lng: number) => {
    const m = map.current; if (!m) return;
    stay();
    const p = m.latLngToContainerPoint([lat, lng]), s = m.getSize();
    setHover({ id, x: p.x, y: p.y, w: s.x, h: s.y });
  };

  // The map lives as long as the page; Leaflet measures its box again whenever the box changes (first layout, the side
  // chat opening, a phone turning), so no grey band is left where tiles were not drawn.
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { scrollWheelZoom: false });
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(m);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    fitted.current = null;
    m.setView([30, 20], 2);
    // The small points show from zoom 11 up (a class on the map's box, so no redraw is needed while zooming).
    const sync = () => el.current?.classList.toggle("tp-map-zoomed", m.getZoom() >= SPOT_ZOOM);
    m.on("zoomend", sync); sync();
    m.on("movestart zoomstart", () => setHover(null));
    touched.current = false;
    m.on("dragstart", () => { touched.current = true; });
    el.current.querySelector(".leaflet-control-zoom")?.addEventListener("click", () => { touched.current = true; });
    // A box that changes size (first layout, a phone turning) is fitted again until the person has moved the map.
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => { m.invalidateSize(); if (!touched.current) refit.current(); }) : null;
    ro?.observe(el.current);
    const t = setTimeout(() => m.invalidateSize(), 0);
    return () => { clearTimeout(t); ro?.disconnect(); m.remove(); map.current = null; layer.current = null; };
  }, [hasMap]);

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    markers.current = {};
    for (const l of model.legs) {
      const dash = DASH[l.style];
      L.polyline([l.from, l.to], { className: `tp-leg tp-leg-${l.style}`, weight: 2, lineCap: "round", interactive: false, ...(dash && { dashArray: dash }) }).addTo(g);
    }
    for (const x of model.points) {
      const icon = L.divIcon({ className: "tp-spot-wrap", html: `<span class="tp-spot"><i></i><b>${esc(x.name)}</b></span>`, iconSize: [10, 10], iconAnchor: [5, 5] });
      L.marker([x.lat, x.lng], { icon, title: x.name, interactive: false, keyboard: false }).addTo(g);
    }
    for (const p of model.pins) {
      // Names are escaped: they are the person's and the agent's words.
      const html = `<span class="tp-pin${p.rowId === openId ? " tp-pin-on" : ""}">${p.n}</span><span class="tp-pin-card"><b>${esc(p.name)}</b><span>${esc(p.sub)}</span></span>`;
      const icon = L.divIcon({ className: "tp-pin-wrap", html, iconSize: [30, 30], iconAnchor: [15, 15] });
      markers.current[p.rowId] = L.marker([p.lat, p.lng], { icon, title: p.name, zIndexOffset: 100 }).addTo(g)
        .on("mouseover", () => show(p.rowId, p.lat, p.lng)).on("mouseout", leave)
        // A phone has no hover: the first tap shows the card, a tap on it (or the pin again) opens the city in the list.
        .on("click", () => (noHover() && hoverRef.current?.id !== p.rowId ? show(p.rowId, p.lat, p.lng) : pick.current(p.rowId)));
    }
    // Zoom and pan are the person's own: fit only on the first draw and when the set of stops changes. The view is the
    // stops (never home); one stop at a city zoom.
    const key = model.pins.map((p) => `${p.rowId}@${p.lat},${p.lng}`).join("|");
    const fit = () => {
      if (!model.bounds) return;
      const [sw, ne] = model.bounds;
      m.invalidateSize();
      // The stops' cards sit to the right of their pins: leave room for them, less on a phone.
      const right = Math.min(190, m.getSize().x * 0.3);
      if (sw[0] === ne[0] && sw[1] === ne[1]) m.setView(sw, CITY_ZOOM);
      else m.fitBounds(model.bounds, { paddingTopLeft: [40, 40], paddingBottomRight: [right, 40], maxZoom: 12 });
    };
    refit.current = fit;
    if (model.bounds && fitted.current !== key) { fitted.current = key; fit(); }
  }, [model, hasMap, openId]);

  // The hovered pin's own name label hides under its card (no sliver of it shows below).
  useEffect(() => { for (const [id, mk] of Object.entries(markers.current)) mk.getElement()?.classList.toggle("tp-pin-hover", id === hover?.id); }, [hover, model]);
  const cardOf = (id: string) => routePinCard(items, id);
  return (
    <div className="tp-route-map">
      {hasMap ? (
        <div className="tp-map-box">
          <div ref={el} className="tp-map" role="region" aria-label="Route map" />
          {hover && cardOf(hover.id) ? <MapPinCard kind="city" card={cardOf(hover.id)!} at={hover} size={{ w: hover.w, h: hover.h }} onOpen={() => pick.current(hover.id)} onEnter={stay} onLeave={leave} /> : null}
        </div>
      ) : <div className="tp-map tp-map-empty"><span className="tp-detail">{where.data ? "The route's places show here once they're found." : ""}</span></div>}
      {missingLine(missing) ? <p className="tp-detail tp-map-note">{missingLine(missing)}</p> : null}
    </div>
  );
}
