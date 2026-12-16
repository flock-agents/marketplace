import { useEffect, useMemo, useRef, useState } from "react";
import { L, type Leaflet } from "./leaflet";
import { dayMapModel, dayPinCard } from "./map-model";
import { MapPinCard, noHover } from "./MapPinCard";
import { dayGroups, type ApiLine } from "./days-model";

/** Tiles come from the app itself (server/tiles.ts), as on the route map. */
const TILES = "./api/tiles/{z}/{x}/{y}.png";
const ATTRIBUTION = "© OpenStreetMap contributors";
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** A city's days on a map: the stay, and each day's places numbered in order, coloured by day, joined by a line from the stay.
 *  Everything comes from the days API (the stay and each activity's point); nothing is looked up here. */
export function DayMap({ where, stay, lines, onPick }: { where: string; stay: { name: string; lat: number; lng: number } | null; lines: ApiLine[];
  /** A place's pin (or its card) clicked: show that card in the city's list. */ onPick: (id: string) => void }) {
  const model = useMemo(() => {
    const days = dayGroups(lines);
    const places: Record<string, { lat: number; lng: number }> = {};
    const when: Record<string, string> = {};
    for (const d of days) for (const l of d.lines) if (l.type === "activity") { when[l.id] = l.end ? `${l.time} → ${l.end}` : l.time; if (l.lat != null && l.lng != null) places[l.id] = { lat: l.lat, lng: l.lng }; }
    return { ...dayMapModel({ stay }, days, places), when };
  }, [stay, lines]);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<Leaflet.Map | null>(null);
  const layer = useRef<Leaflet.LayerGroup | null>(null);
  const touched = useRef(false);
  const markers = useRef<Record<string, Leaflet.Marker>>({});
  const [sel, setSel] = useState<string | null>(null); // the one pin whose card is open (hover and focus show it too)
  const has = model.points.length > 0 || !!model.stay;
  const pick = useRef(onPick); pick.current = onPick;
  // The place whose card shows over the map (hover, or a first tap on a phone), at its pin's point in the map's box.
  const [hover, setHover] = useState<{ id: string; x: number; y: number; w: number; h: number } | null>(null);
  const hoverRef = useRef(hover); hoverRef.current = hover;
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keep = () => { if (leaving.current) clearTimeout(leaving.current); leaving.current = null; };
  const leave = () => { keep(); leaving.current = setTimeout(() => setHover(null), 180); };
  const show = (id: string, lat: number, lng: number) => {
    const m = map.current; if (!m) return;
    keep();
    const p = m.latLngToContainerPoint([lat, lng]), s = m.getSize();
    setHover({ id, x: p.x, y: p.y, w: s.x, h: s.y });
  };

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { scrollWheelZoom: false });
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(m);
    map.current = m; layer.current = L.layerGroup().addTo(m);
    m.setView([30, 20], 2);
    m.on("click", () => { setSel(null); setHover(null); });
    m.on("movestart zoomstart", () => setHover(null));
    m.on("dragstart", () => { touched.current = true; });
    const t = setTimeout(() => m.invalidateSize(), 0);
    return () => { clearTimeout(t); m.remove(); map.current = null; layer.current = null; };
  }, [has]);

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    markers.current = {};
    for (const l of model.lines) L.polyline([[l.from.lat, l.from.lng], [l.to.lat, l.to.lng]], { color: l.color, weight: 2, interactive: false }).addTo(g);
    if (model.stay) {
      const html = `<span class="tp-stay"></span><span class="tp-spot"><b>${esc(stay?.name || "Stay")}</b></span>`;
      L.marker([model.stay.lat, model.stay.lng], { icon: L.divIcon({ className: "tp-pin-wrap tp-stay-wrap", html, iconSize: [20, 20], iconAnchor: [10, 10] }), title: stay?.name, interactive: false, zIndexOffset: 500 }).addTo(g);
    }
    for (const p of model.points) {
      const html = `<span class="tp-pin" style="background:${p.color}">${p.n}</span><span class="tp-pin-card"><b>${esc(p.name)}</b><span>${esc(model.when[p.id] ?? "")}</span></span>`;
      const mk = L.marker([p.lat, p.lng], { icon: L.divIcon({ className: "tp-pin-wrap", html, iconSize: [30, 30], iconAnchor: [15, 15] }), title: p.name, zIndexOffset: 100 }).addTo(g)
        .on("mouseover", () => show(p.id, p.lat, p.lng)).on("mouseout", leave)
        .on("click", () => (noHover() && hoverRef.current?.id !== p.id ? show(p.id, p.lat, p.lng) : pick.current(p.id)));
      markers.current[p.id] = mk;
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

  // The open pin's card: a class on its marker, and raised above the others.
  useEffect(() => {
    for (const [id, mk] of Object.entries(markers.current)) { mk.getElement()?.classList.toggle("tp-pin-open", id === sel); mk.setZIndexOffset(id === sel ? 1000 : 100); }
  }, [sel, model]);
  useEffect(() => { for (const [id, mk] of Object.entries(markers.current)) mk.getElement()?.classList.toggle("tp-pin-hover", id === hover?.id); }, [hover, model]);
  const open = (id: string) => { setSel(id); const p = model.points.find((x) => x.id === id); if (p) map.current?.panTo([p.lat, p.lng]); };

  return has ? (
    <div className="tp-route-map">
      <div className="tp-map-box">
        <div ref={el} className="tp-map tp-daymap" role="region" aria-label={`Map of ${where}`} />
        {hover && dayPinCard(lines, hover.id) ? <MapPinCard kind="place" card={dayPinCard(lines, hover.id)!} at={hover} size={{ w: hover.w, h: hover.h }} onOpen={() => pick.current(hover.id)} onEnter={keep} onLeave={leave} /> : null}
      </div>
      {model.points.length ? (
        <ol className="tp-daymap-list" aria-label={`Places in ${where}`}>
          {model.points.map((p) => (
            <li key={p.id}><button type="button" aria-pressed={p.id === sel} onClick={() => open(p.id)}>
              <span className="tp-pin tp-pin-sm" style={{ background: p.color }}>{p.n}</span>
              <b>{p.name}</b><span className="tp-detail">{model.when[p.id] ?? ""}</span>
            </button></li>
          ))}
        </ol>
      ) : null}
    </div>
  ) : (
    <div className="tp-map tp-map-empty"><span className="tp-detail">The places of {where} show here once they are found. The list has them all.</span></div>
  );
}
