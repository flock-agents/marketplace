/** A photo link as the page loads it: through the app's own ./api/photo (relative: the app is served under its own path) (the page may load images only from the app), or null. */
export function photoSrc(url: string | null | undefined): string | null {
  if (!url) return null;
  try { const p = new URL(url).protocol; if (p !== "https:" && p !== "http:") return null; } catch { return null; }
  return `./api/photo?u=${encodeURIComponent(url)}`;
}
