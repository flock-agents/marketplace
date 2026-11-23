import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Empty, ErrorCard, Page, Skeleton, kitFetch, label, safeHref } from "../flock/ui";
import { useApi, weekdayDMon, type Itinerary } from "./shared";
import { buildMapModel, buildPricePins, withPricePins, type StayOptions } from "./map-model";

const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = "© OpenStreetMap contributors";
const DASH: Record<string, string | undefined> = { air: "8 8", rail: undefined, road: "2 6" };

export function MapPage() {
  const trip = useApi<Itinerary>("itinerary", ["stops"]);
  const [picked, setDay] = useState<string>("all");
  const days = trip.data?.days ?? [];
  // A day that has gone from the trip (a live update) falls back to all days.
  const day = picked === "all" || days.some((d) => d.day === picked) ? picked : "all";
  const model = useMemo(() => buildMapModel(days, day), [trip.data, day]);
  // The latest stay search's finalists, as price pins beside the trip's own.
  const options = useApi<StayOptions>("shortlist", ["search_runs", "candidates", "brief"]);
  const prices = useMemo(() => buildPricePins(options.data), [options.data]);
  const bounds = useMemo(() => withPricePins(model, prices), [model, prices]);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const fitted = useRef<string | null>(null);
  // True from dragstart until the new position is saved: a live update must not redraw (and destroy) the marker in hand.
  const dragging = useRef(false);
  const [settled, setSettled] = useState(0);
  const [moveError, setMoveError] = useState<string | null>(null);
  const hasMap = model.pins.length > 0 || model.legs.length > 0 || prices.length > 0;

  useEffect(() => { if (picked !== day) setDay("all"); }, [picked, day]);
  useEffect(() => {
    setMoveError(null);
  }, [day]);
  useEffect(() => {
    if (!moveError) return;
    const t = setTimeout(() => setMoveError(null), 6000);
    return () => clearTimeout(t);
  }, [moveError]);

  // The map lives as long as the page; the pins and legs are redrawn into a layer.
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current);
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(m);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    fitted.current = null;
    m.setView([20, 0], 2);
    return () => { m.remove(); map.current = null; layer.current = null; };
  }, [hasMap]);

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g || dragging.current) return;
    g.clearLayers();
    for (const l of model.legs) L.polyline([l.from, l.to], { className: `tp-leg tp-leg-${l.style}`, weight: 3, dashArray: DASH[l.style] }).addTo(g);
    for (const p of model.pins) {
      const icon = L.divIcon({ className: "tp-pin-wrap", html: `<span class="tp-pin${p.approximate ? " tp-pin-approx" : ""}">${p.n}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] });
      const marker = L.marker([p.lat, p.lng], { icon, draggable: true }).addTo(g);
      const pop = document.createElement("div");
      pop.textContent = p.approximate ? `${p.title} (approx.)` : p.title;
      marker.bindPopup(pop);
      let start = marker.getLatLng();
      marker.on("dragstart", () => { dragging.current = true; start = marker.getLatLng(); });
      marker.on("dragend", () => {
        const { lat, lng } = marker.getLatLng();
        kitFetch(`_data/stops/${encodeURIComponent(p.stop_id)}`, { method: "PATCH", body: JSON.stringify({ lat, lng, coord: "exact" }) })
          .then(() => setMoveError(null))
          .catch(() => { setMoveError("Couldn't save the new position"); marker.setLatLng(start); })
          .finally(() => { dragging.current = false; setSettled((n) => n + 1); });
      });
    }
    for (const p of prices) {
      // The price text is made from a number (map-model.ts), so it is safe as html; the name goes in only as text.
      const icon = L.divIcon({ className: "tp-pin-wrap", html: `<span class="tp-price${p.shortlisted ? " tp-price-picked" : ""}">${p.price}</span>`, iconSize: [0, 0], iconAnchor: [0, 0] });
      const marker = L.marker([p.lat, p.lng], { icon, title: `${p.name}, ${p.price} a night` }).addTo(g);
      const pop = document.createElement("div");
      pop.append(`${p.name} · ${p.price}/night`);
      if (p.url && safeHref(p.url)) {
        const a = document.createElement("a");
        a.href = safeHref(p.url)!; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = "Open listing";
        pop.append(document.createElement("br"), a);
      }
      marker.bindPopup(pop);
    }
    // Zoom and pan are the person's own: fit only on the first draw and when the day or the set of places changes, not when a pin merely moves.
    const key = `${day}|${model.pins.map((p) => p.stop_id).join(",")}|${model.legs.length}|${prices.map((p) => p.id).join(",")}`;
    if (bounds && fitted.current !== key) { fitted.current = key; m.fitBounds(bounds, { padding: [32, 32], maxZoom: 14 }); }
  }, [model, prices, bounds, hasMap, day, settled]);

  return (
    <Page title={label("title.map", "Map")}>
      {trip.error && !trip.data ? <ErrorCard title="Couldn't load the map" message={trip.error} onRetry={trip.refetch} />
        : trip.loading && !trip.data ? <Skeleton variant="card" lines={5} />
        : !days.length ? <Empty title="Nothing on the map yet" hint="Share a ticket or booking in the chat and its places will show here." object="plane" />
        : (
          <>
            <div className="tp-map-bar">
              <select className="tp-map-day" aria-label="Day" value={day} onChange={(e) => setDay(e.target.value)}>
                <option value="all">All days</option>
                {days.map((d) => <option key={d.day} value={d.day}>{weekdayDMon(d.day)}</option>)}
              </select>
              {moveError ? <span className="tp-gap">{moveError}</span> : null}
            </div>
            {hasMap ? <div ref={el} className="tp-map" /> : <Empty title="No places to show" hint="Stops without a place on the map are left out. Ask in the chat to add one." object="plane" />}
          </>
        )}
    </Page>
  );
}
