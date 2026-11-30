# Map card for chat and apps (design, owner-approved 2026-11-30)

## Why
Butler and other agents can't show places on a map in chat; only Trip Planner draws maps, inside its own pages. Owner: "lets add map as a component that can be used in chat/apps", "we should show line joining them and short note on each pin as well."

## What
A `Map` component in Flock's shared UI card library (flock-blocks / flock-ui, the same library as Chart and Table), usable:
- by any agent in chat (POST /api/blocks, as other cards);
- by any app in its own screens (the app UI kit).

**Props:**
```
Map {
  places: [{ id, label, lat, lng, note?, tone? }]   // 1–20 pins, numbered in order
  line?: boolean                                      // join the pins in order; default true when 2+ places
  title?, height?
}
```
- Each pin shows its number, label and short note: the note on the map's pin card, and next to the number in the list under the map.
- **The caller supplies the coordinates.** Flock only checks the shape (lat −90..90, lng −180..180, label present, ≤ 20 places), the same as other cards. No geocoding in Flock; an agent gets coordinates from its search tool or from app data.

## Rendering
- **App and chat UI:** a Leaflet map (as Trip Planner uses), fitted to the pins:
  - numbered pins;
  - a line joining them in order;
  - tapping a pin shows label and note;
  - a numbered list below with label · note;
  - works on phone width.
- **Tiles:** Flock serves OpenStreetMap tiles same-origin (`/api/tiles/{z}/{x}/{y}.png`). Move Trip Planner's server/tiles.ts logic (generic User-Agent, disk cache, size cap, 30-day cache header) into Flock. Trip Planner then uses Flock's tiles instead of its own.
- **WhatsApp / plain channels** (cards don't render there):
  - Flock renders a static PNG on the machine from the cached tiles (numbered pins, the joining line) and sends it as an image.
  - With it goes a text list "1. Label: note …".
  - For 1 place, or 2 places as from → to, it adds a Google Maps link (a place link or a directions link).
  - No third-party static map service.

## Out of scope
Areas or heatmaps, live location, more than 20 pins, editing on the map.

## Tests
- Block validation: shape refusals; the 20-pin cap.
- The web component: pins, the line, notes and the list render.
- The tiles route caching (port Trip Planner's tile tests).
- The WhatsApp projection: image plus list, plus a link for 1 or 2 places.
- Trip Planner works on Flock's tiles.
