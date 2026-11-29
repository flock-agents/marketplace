/** Opening one city's Places & days from another page (the Route card's View places): the city is handed over in session
 *  storage (a module copy when storage is blocked) and the hash moves to the days page; DaysPage reads it, then clears it. */
const KEY = "tp-days-city";
let handed: string | null = null;

export function openCityDays(stopId: string) {
  handed = stopId;
  try { sessionStorage.setItem(KEY, stopId); } catch { /* the module copy still carries it */ }
  location.hash = "#/days";
}

/** The city handed over by openCityDays, if any (read on the days page's first render). */
export function handedCity(): string | null {
  try { return sessionStorage.getItem(KEY) ?? handed; } catch { return handed; }
}
/** Done with it: the next visit to the days page opens as usual. */
export function clearHandedCity() {
  handed = null;
  try { sessionStorage.removeItem(KEY); } catch { /* storage blocked */ }
}
