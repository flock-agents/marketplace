// An option's operator logo (owner 2026-11-29, task 18): an airline's from its IATA code (pics.avs.io), a train or bus operator's
// from Wikipedia (the lead picture of its article, photo-find.ts). Each is checked once and kept on disk. pics.avs.io answers an
// unknown code with a generic plane (or another airline's logo for a reused code), so each code's PNG is fetched once and the
// placeholder (learned from a code no airline has) or a 404 counts as none. The page loads a logo through the app's /api/photo
// proxy (raster only); none or a failed one shows the way of travel's icon there, never a broken image.
import { createHash } from "crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname } from "path";
import { findPhoto } from "./photo-find";
import { PHOTO_USER_AGENT } from "./photos";

/** An airline's two-character IATA code, only from a service number ("KL 1401", "6E 6125", "FR-8341"); none for a bare number. */
export function airlineCode(number: string | null | undefined): string | null {
  const m = /^([A-Z0-9]{2})[\s-]?\d{1,4}[A-Z]?$/.exec((number ?? "").trim().toUpperCase());
  return m && /[A-Z]/.test(m[1]) ? m[1] : null;
}
export const airlineLogoUrl = (code: string) => `https://pics.avs.io/200/200/${code}.png`;
/** A code no airline holds: what pics.avs.io sends for it is its placeholder. */
const BOGUS_CODE = "YY";
/** That placeholder's SHA-256 as fetched on 2026-11-29 (a generic blue plane, 1289 bytes), used until it is learned again. */
const KNOWN_PLACEHOLDER = "118951a9d7d1228860274be8d5c350e0548303dc317067958e8c2188691a31f1";

/** "iata:KL" (an airline code) or "op:Eurostar" (an operator) → its logo link, "" for none, undefined when not checked yet. */
export interface OperatorLogos { get(key: string): string | null | undefined; soon(keys: string[], ms?: number): Promise<void> }

/** Which logo an option has: a flight's airline code (from its service number only); else its operator when that is a name (the
 *  agent named the carrier, or the name carries a service number), never a phrase like "Night bus via Brussels". */
export function logoKeyFor(o: { kind: string; trip?: { number?: string | null } | null }, op: { operator: string; sure: boolean }): string | null {
  const code = o.kind === "flight" ? airlineCode(o.trip?.number) : null;
  if (code) return `iata:${code}`;
  return op.sure && op.operator.trim() ? `op:${op.operator.trim()}` : null;
}
/** The option's logo link, or null (none, or not checked yet). */
export function logoFor(o: { kind: string; trip?: { number?: string | null } | null }, op: { operator: string; sure: boolean }, logos?: OperatorLogos): string | null {
  const key = logoKeyFor(o, op);
  return (key && logos?.get(key)) || null;
}

const PARALLEL = 3;
const TIMEOUT_MS = 6000;
const sha = (b: ArrayBuffer) => createHash("sha256").update(new Uint8Array(b)).digest("hex");

/** The lookups, kept in `file` (JSON). A lookup that failed (a host not answering) is not kept, so it is tried again. */
export function operatorLogos(file: string | null, fetcher: typeof fetch = fetch): OperatorLogos {
  let known: Record<string, string> = {};
  try { if (file && existsSync(file)) known = JSON.parse(readFileSync(file, "utf8")) ?? {}; } catch { known = {}; }
  const running = new Map<string, Promise<void>>();
  const save = () => {
    if (!file) return;
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(known)); renameSync(`${file}.tmp`, file); } catch { /* kept in memory */ }
  };
  /** The PNG's hash for a code; "" for a 404 or a non-image; null when it could not be asked. */
  const pngHash = async (code: string): Promise<string | null> => {
    try {
      const res = await fetcher(airlineLogoUrl(code), { headers: { "User-Agent": PHOTO_USER_AGENT }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.status === 404) return "";
      if (!res.ok) return null;
      if (!(res.headers.get("content-type") ?? "").startsWith("image/png")) return "";
      return sha(await res.arrayBuffer());
    } catch { return null; }
  };
  let placeholder: Promise<string | null> | null = null;
  const placeholderHash = () => (placeholder ??= pngHash(BOGUS_CODE).then((h) => { if (h === null) placeholder = null; return h; }));
  const lookup = async (key: string): Promise<string | null> => {
    if (key.startsWith("iata:")) {
      const code = key.slice(5);
      const [h, ph] = await Promise.all([pngHash(code), placeholderHash()]);
      if (h === null) return null;
      return !h || h === ph || h === KNOWN_PLACEHOLDER ? "" : airlineLogoUrl(code);
    }
    // An operator's picture must be its own article (photo-find's checks: the title, no disaster image, not a person).
    if (key.startsWith("op:")) return findPhoto(key.slice(3), fetcher, { name: key.slice(3) });
    return "";
  };
  const look = (key: string) => {
    let p = running.get(key);
    if (!p) {
      p = (async () => { const found = await lookup(key); if (found !== null) { known[key] = found; save(); } })().finally(() => running.delete(key));
      running.set(key, p);
    }
    return p;
  };
  return {
    get: (key) => (Object.hasOwn(known, key) ? known[key] : undefined),
    async soon(keys, ms = 2500) {
      const todo = [...new Set(keys.filter((k) => k && !Object.hasOwn(known, k)))];
      if (!todo.length) return;
      const all = (async () => { for (let i = 0; i < todo.length; i += PARALLEL) await Promise.all(todo.slice(i, i + PARALLEL).map(look)); })();
      await Promise.race([all, new Promise((r) => setTimeout(r, ms))]);
    },
  };
}
