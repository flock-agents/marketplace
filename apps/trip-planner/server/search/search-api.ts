import type { SearchApi } from "./types";
import { adaptSearch } from "./sdk-adapter";

const UNAVAILABLE = { ok: false as const, code: "unavailable" as const, message: "search is not available on this Flock" };

/** The search API this Flock offers: lane F's platform.search through the adapter, or `unavailable` for every method on an older Flock. */
export function platformSearchApi(platform: any): SearchApi {
  if (platform?.search) return adaptSearch(platform.search);
  return { hotels: async () => UNAVAILABLE, flights: async () => UNAVAILABLE, web: async () => UNAVAILABLE, places: async () => UNAVAILABLE };
}
