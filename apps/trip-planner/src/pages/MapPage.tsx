import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Empty, ErrorCard, Page, Skeleton, kitFetch, label } from "../flock/ui";
import { useApi, weekdayDMon, type Itinerary } from "./shared";
import { buildMapModel } from "./map-model";

const TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = "© OpenStreetMap contributors";
const DASH: Record<string, string | undefined> = { air: "8 8", rail: undefined, road: "2 6" };

export function MapPage() {
  const trip = useApi<Itinerary>("itinerary", ["stops"]);
  const [day, setDay] = useState<string>("all");
  const days = trip.data?.days ?? [];
  const model = useMemo(() => buildMapModel(days, day), [trip.data, day]);
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const hasMap = model.pins.length > 0 || model.legs.length > 0;

  // The map lives as long as the page; the pins and legs are redrawn into a layer.
  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current);
    L.tileLayer(TILES, { attribution: ATTRIBUTION, maxZoom: 19 }).addTo(m);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    m.setView([20, 0], 2);
    return () => { m.remove(); map.current = null; layer.current = null; };
  }, [hasMap]);

  useEffect(() => {
    const m = map.current, g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    for (const l of model.legs) L.polyline([l.from, l.to], { className: `tp-leg tp-leg-${l.style}`, weight: 3, dashArray: DASH[l.style] }).addTo(g);
    for (const p of model.pins) {
      const icon = L.divIcon({ className: "tp-pin-wrap", html: `<span class="tp-pin${p.approximate ? " tp-pin-approx" : ""}">${p.n}</span>`, iconSize: [28, 28], iconAnchor: [14, 14] });
      const marker = L.marker([p.lat, p.lng], { icon, draggable: true }).addTo(g);
      const pop = document.createElement("div");
      pop.textContent = p.approximate ? `${p.title} (approx.)` : p.title;
      marker.bindPopup(pop);
      marker.on("dragend", () => {
        const { lat, lng } = marker.getLatLng();
        kitFetch(`_data/stops/${encodeURIComponent(p.stop_id)}`, { method: "PATCH", body: JSON.stringify({ lat, lng, coord: "exact" }) })
          .then(() => setMoveError(null))
          .catch(() => { setMoveError("Couldn't save the new position"); marker.setLatLng([p.lat, p.lng]); });
      });
    }
    if (model.bounds) m.fitBounds(model.bounds, { padding: [32, 32], maxZoom: 14 });
  }, [model, hasMap]);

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
