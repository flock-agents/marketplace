import { useEffect, useMemo, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { dayMapModel } from "./map-model";
import { dayGroups, type ApiLine } from "./days-model";

/** Tiles come from the app itself (server/tiles.ts), as on the route map. */
const TILES = "./api/tiles/{z}/{x}/{y}.png";
const ATTRIBUTION = "© OpenStreetMap contributors";
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A city's days on a map: the stay, and each day's places numbered in order, coloured by day, joined by a line from the stay.
 *  Everything comes from the days API (the stay and each activity's point); nothing is looked up here. */
export function DayMap({ where, stay, lines }: { where: string; stay: { name: string; lat: number; lng: number } | null; lines: ApiLine[] }) {
  const model = useMemo(() => {
    const days = dayGroups(lines);
    const places: Record<string, { lat: number; lng: number }> = {};
    const when: Record<string, string> = {};
    for (const d of days) for (const l of d.lines) if (l.type === "activity") { when[l.id] = l.end ? `${l.time} → ${l.end}` : l.time; if (l.lat != null && l.lng != null) places[l.id] = { lat: l.lat, lng: l.lng }; }
    return { ...dayMapModel({ stay }, days, places), when };
  }, [stay, lines]);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const touched = useRef(false);
  const has = model.points.length > 0 || !!model.stay;

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { scrollWheelZoom: false });
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(m);
    map.current = m; layer.current = L.layerGroup().addTo(m);
    m.setView([30, 20], 2);
    m.on("dragstart", () => { touched.current = true; });
    const t = setTimeout(() => m.invalidateSize(), 0);
    return () => { clearTimeout(t); m.remove(); map.current = null; layer.current = null; };
  }, [has]);

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    for (const l of model.lines) L.polyline([[l.from.lat, l.from.lng], [l.to.lat, l.to.lng]], { color: l.color, weight: 2, interactive: false }).addTo(g);
    if (model.stay) {
      const html = `<span class="tp-stay"></span><span class="tp-spot"><b>${esc(stay?.name || "Stay")}</b></span>`;
      L.marker([model.stay.lat, model.stay.lng], { icon: L.divIcon({ className: "tp-pin-wrap tp-stay-wrap", html, iconSize: [20, 20], iconAnchor: [10, 10] }), title: stay?.name, interactive: false }).addTo(g);
    }
    for (const p of model.points) {
      const html = `<span class="tp-pin" style="background:${p.color}">${p.n}</span><span class="tp-pin-card"><b>${esc(p.name)}</b><span>${esc(model.when[p.id] ?? "")}</span></span>`;
      L.marker([p.lat, p.lng], { icon: L.divIcon({ className: "tp-pin-wrap", html, iconSize: [30, 30], iconAnchor: [15, 15] }), title: p.name, zIndexOffset: 100 }).addTo(g);
    }
    const pts: [number, number][] = [...model.points.map((p): [number, number] => [p.lat, p.lng]), ...(model.stay ? [[model.stay.lat, model.stay.lng] as [number, number]] : [])];
    const fit = () => {
      if (!pts.length || touched.current) return;
      m.invalidateSize();
      const right = Math.min(190, m.getSize().x * 0.3);
      if (pts.every((q) => q[0] === pts[0][0] && q[1] === pts[0][1])) m.setView(pts[0], 14);
      else m.fitBounds(pts, { paddingTopLeft: [40, 40], paddingBottomRight: [right, 40], maxZoom: 15 });
    };
    fit();
    const ro = typeof ResizeObserver === "function" && el.current ? new ResizeObserver(() => { m.invalidateSize(); fit(); }) : null;
    if (ro && el.current) ro.observe(el.current);
    return () => ro?.disconnect();
  }, [model, has, stay]);

  return has
    ? <div ref={el} className="tp-map tp-daymap" role="region" aria-label={`Map of ${where}`} />
    : <div className="tp-map tp-map-empty"><span className="tp-detail">The places of {where} show here once they are found. The list has them all.</span></div>;
}
