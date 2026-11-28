import { useEffect, useMemo, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useApi } from "./shared";
import { buildRouteMap, mapFocus, missingLine, pinOpens, type Point } from "./map-model";
import type { ViewRow } from "./route-model";

/** Tiles come from the app itself (server/tiles.ts): the page may load images only from the app. */
const TILES = "./api/tiles/{z}/{x}/{y}.png";
const ATTRIBUTION = "© OpenStreetMap contributors";

/** The route on a map, beside the Route rows: a stop's pin opens its row (`onPick`), the open stop's pin is marked. */
export function RouteMap({ rows, openId, onPick }: { rows: ViewRow[]; openId: string | null; onPick: (id: string) => void }) {
  const where = useApi<{ coords: Record<string, Point | null> }>("map", ["route_rows", "places"]);
  const model = useMemo(() => buildRouteMap(rows, where.data?.coords ?? {}), [rows, where.data]);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef<string | null>(null);
  const pick = useRef(onPick); pick.current = onPick;
  const hasMap = model.pins.length > 0;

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
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => m.invalidateSize()) : null;
    ro?.observe(el.current);
    const t = setTimeout(() => m.invalidateSize(), 0);
    return () => { clearTimeout(t); ro?.disconnect(); m.remove(); map.current = null; layer.current = null; };
  }, [hasMap]);

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    for (const l of model.lines) {
      // A leg to or from the start or end runs dotted off the edge toward it; between stops, dashed until chosen.
      const dash = l.origin ? "1 8" : l.chosen ? undefined : "6 8";
      L.polyline([l.from, l.to], { className: `tp-leg${l.chosen ? "" : " tp-leg-open"}${l.origin ? " tp-leg-origin" : ""}`, weight: 3, lineCap: "round", interactive: false, ...(dash && { dashArray: dash }) }).addTo(g);
    }
    for (const p of model.pins) {
      const opens = pinOpens(p);
      // The number is made from a count, so it is safe as html; the place's name goes in only as text (the marker's title).
      const html = p.kind === "stop" ? `<span class="tp-pin${p.id === openId ? " tp-pin-on" : ""}">${p.n}</span>` : `<span class="tp-pin tp-pin-end"></span>`;
      const size = p.kind === "stop" ? 28 : 16;
      const icon = L.divIcon({ className: "tp-pin-wrap", html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
      const marker = L.marker([p.lat, p.lng], { icon, title: p.title, keyboard: !!opens, interactive: !!opens, zIndexOffset: p.kind === "stop" ? 100 : 0 }).addTo(g);
      if (opens) marker.on("click", () => pick.current(opens));
    }
    // Zoom and pan are the person's own: fit only on the first draw and when the set of places changes. The view is the
    // stops (never the start or end place); one place at a city zoom.
    const key = model.pins.map((p) => `${p.id}@${p.lat},${p.lng}`).join("|");
    const focus = mapFocus(model);
    if (focus && fitted.current !== key) {
      fitted.current = key;
      m.invalidateSize();
      if ("bounds" in focus) m.fitBounds(focus.bounds, { padding: [32, 32], maxZoom: 12 });
      else m.setView(focus.centre, focus.zoom);
    }
  }, [model, hasMap, openId]);

  const note = missingLine(model.missing);
  return (
    <div className="tp-route-map">
      {hasMap ? <div ref={el} className="tp-map" role="region" aria-label="Map of the route" /> : <div className="tp-map tp-map-empty"><span className="tp-detail">{where.data ? "The route's places show here once they're found." : ""}</span></div>}
      {note ? <p className="tp-detail tp-map-note">{note}</p> : null}
    </div>
  );
}
