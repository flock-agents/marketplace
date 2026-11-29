// An option's operator logo (owner 2026-11-29, task 18): an airline's from its IATA code (pics.avs.io serves a PNG for any
// two-letter code), a train or bus operator's from Wikipedia (the lead picture of its article, photo-find.ts), looked up once per
// operator and kept on disk. The page loads either through the app's own /api/photo proxy (raster only); a missing or failed
// one falls back to the way of travel's icon there, never a broken image.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname } from "path";
import { findPhoto } from "./photo-find";

/** An airline's two-character IATA code from its service number ("KL 1401", "6E 6125", "FR-8341"); none for a bare number. */
export function airlineCode(number: string | null | undefined): string | null {
  const m = /^([A-Z0-9]{2})[\s-]?\d{1,4}[A-Z]?$/.exec((number ?? "").trim().toUpperCase());
  return m && /[A-Z]/.test(m[1]) ? m[1] : null;
}
export const airlineLogoUrl = (code: string) => `https://pics.avs.io/200/200/${code}.png`;

/** Operator name → its picture link, "" when it has none, undefined when not looked up yet. */
export interface OperatorLogos { get(name: string): string | null | undefined; soon(names: string[], ms?: number): Promise<void> }

/** The logo link for an option, or null: a flight with an airline code its logo, else its operator's looked-up picture. */
export function logoFor(o: { kind: string; trip?: { number?: string | null } | null }, operator: string, logos?: OperatorLogos): string | null {
  const code = o.kind === "flight" ? airlineCode(o.trip?.number) : null;
  if (code) return airlineLogoUrl(code);
  const found = operator.trim() ? logos?.get(operator.trim()) : null;
  return found || null;
}

const PARALLEL = 3;

/** The per-operator lookup, kept in `file` (JSON). A lookup that failed (Wikipedia not answering) is not kept, so it is tried again. */
export function operatorLogos(file: string | null, fetcher: typeof fetch = fetch): OperatorLogos {
  let known: Record<string, string> = {};
  try { if (file && existsSync(file)) known = JSON.parse(readFileSync(file, "utf8")) ?? {}; } catch { known = {}; }
  const running = new Map<string, Promise<void>>();
  const save = () => {
    if (!file) return;
    try { mkdirSync(dirname(file), { recursive: true }); writeFileSync(`${file}.tmp`, JSON.stringify(known)); renameSync(`${file}.tmp`, file); } catch { /* kept in memory */ }
  };
  const look = (name: string) => {
    let p = running.get(name);
    if (!p) {
      p = (async () => { const found = await findPhoto(name, fetcher); if (found !== null) { known[name] = found; save(); } })().finally(() => running.delete(name));
      running.set(name, p);
    }
    return p;
  };
  return {
    get: (name) => (Object.hasOwn(known, name) ? known[name] : undefined),
    async soon(names, ms = 2500) {
      const todo = [...new Set(names.map((n) => n.trim()).filter((n) => n && !Object.hasOwn(known, n)))];
      if (!todo.length) return;
      const all = (async () => { for (let i = 0; i < todo.length; i += PARALLEL) await Promise.all(todo.slice(i, i + PARALLEL).map(look)); })();
      await Promise.race([all, new Promise((r) => setTimeout(r, ms))]);
    },
  };
}
