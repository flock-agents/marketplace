// Leaflet for the trip's maps: the copy the component library keeps for its own Map (vendor/leaflet), so the app ships one
// Leaflet, not two. Its types come from @types/leaflet, as the library's own types cover only what its Map calls.
import type * as Leaflet from "leaflet";
import * as vendored from "../flock/ui/vendor/leaflet/leaflet.js";
import "../flock/ui/vendor/leaflet/leaflet.css";

export const L = vendored as unknown as typeof Leaflet;
export type { Leaflet };
