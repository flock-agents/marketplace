import { useEffect, useMemo, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Empty, ErrorCard, Page, Skeleton, label } from "../flock/ui";
import { useApi } from "./shared";
import { buildRouteMap, missingLine, type Point } from "./map-model";
import type { ViewRow } from "./route-model";

/** Tiles come from the app itself (server/tiles.ts): the page may load images only from the app. */
const TILES = "./api/tiles/{z}/{x}/{y}.png";
const ATTRIBUTION = "© OpenStreetMap contributors";

export function MapPage() {
  const route = useApi<{ rows: ViewRow[] }>("route", ["route_rows"]);
  const where = useApi<{ coords: Record<string, Point | null> }>("map", ["route_rows", "places"]);
  const rows = route.data?.rows ?? [];
  const model = useMemo(() => buildRouteMap(rows, where.data?.coords ?? {}), [route.data, where.data]);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef<string | null>(null);
  const hasMap = model.pins.length > 0;

  // The map lives as long as the page; the pins and lines are redrawn into a layer.
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { scrollWheelZoom: false });
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(m);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    fitted.current = null;
    m.setView([30, 20], 2);
    return () => { m.remove(); map.current = null; layer.current = null; };
  }, [hasMap]);

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    for (const l of model.lines) {
      L.polyline([l.from, l.to], { className: `tp-leg${l.chosen ? "" : " tp-leg-open"}`, weight: 3, ...(!l.chosen && { dashArray: "6 8" }) }).addTo(g);
    }
    for (const p of model.pins) {
      // The number is made from a count, so it is safe as html; the place's name goes in only as text.
      const html = p.kind === "stop" ? `<span class="tp-pin">${p.n}</span>` : `<span class="tp-pin tp-pin-end"></span>`;
      const size = p.kind === "stop" ? 28 : 16;
      const icon = L.divIcon({ className: "tp-pin-wrap", html, iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
      const marker = L.marker([p.lat, p.lng], { icon, title: p.title, keyboard: true }).addTo(g);
      const pop = document.createElement("div");
      pop.textContent = p.title;
      marker.bindPopup(pop);
    }
    // Zoom and pan are the person's own: fit only on the first draw and when the set of places changes.
    const key = model.pins.map((p) => `${p.id}@${p.lat},${p.lng}`).join("|");
    if (model.bounds && fitted.current !== key) { fitted.current = key; m.fitBounds(model.bounds, { padding: [36, 36], maxZoom: 10 }); }
  }, [model, hasMap]);

  const failed = route.error && !route.data;
  const note = missingLine(model.missing);
  return (
    <Page title={label("title.map", "Map")}>
      {failed ? <ErrorCard title="Couldn't load the map" message={route.error!} onRetry={route.refetch} />
        : (route.loading && !route.data) || (where.loading && !where.data) ? <Skeleton variant="card" lines={5} />
        : !rows.length ? <Empty title="No route yet" hint="Tell the chat where you're going and the route will show here." object="plane" />
        : (
          <>
            {hasMap ? <div ref={el} className="tp-map" role="region" aria-label="Map of the route" /> : <Empty title="Nothing on the map yet" hint="The route's places show here once they're found." object="plane" />}
            {note ? <p className="tp-detail">{note}</p> : null}
          </>
        )}
    </Page>
  );
}
