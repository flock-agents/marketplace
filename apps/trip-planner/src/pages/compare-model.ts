// How the Compare stays page orders stays by rating. A rating is on its site's own scale, and each site's guests rate
// differently (Airbnb stays sit near 4.9 of 5, Booking.com's near 8.5 of 10), so a rating is compared with the others of
// its site, never across sites.

export interface Rated { id: string; site: string; rating_site: string | null; rating: number | null }

/** The site a stay's rating is from: its rating's own site, else the site of the price shown. */
export const ratingSite = (o: Rated): string => o.rating_site || o.site || "";

/** Each site's stays together (sites in the order they first appear), best rated first within a site, unrated last. */
export function byRating<T extends Rated>(list: readonly T[]): T[] {
  const sites: string[] = [];
  for (const o of list) if (!sites.includes(ratingSite(o))) sites.push(ratingSite(o));
  return [...list].sort((a, b) => sites.indexOf(ratingSite(a)) - sites.indexOf(ratingSite(b)) || (b.rating ?? -1) - (a.rating ?? -1));
}

/** The best-rated stay of each site that has two or more rated stays: { stay id: its rating's site }. */
export function topRated(list: readonly Rated[]): Record<string, string> {
  const best: Record<string, { o: Rated; n: number }> = {};
  for (const o of list) {
    if (o.rating == null) continue;
    const site = ratingSite(o), had = best[site];
    best[site] = { o: !had || o.rating > had.o.rating! ? o : had.o, n: (had?.n ?? 0) + 1 };
  }
  return Object.fromEntries(Object.entries(best).filter(([, b]) => b.n > 1).map(([site, b]) => [b.o.id, site]));
}
