import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";
import { seedBody } from "@flock/app-kit";
import { items } from "./schema";

/** An ISO date `days` from today, so the sample rows never look stale. */
export const inDays = (days: number, from = new Date()): string => {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** Sample rows: a home renovation, one row per vendor. Replace them with the owner's real ones. */
export const sampleItems = (from = new Date()) => [
  { title: "Sharma Electricals — rewiring quote", status: "Waiting", owner: "Maya", due: inDays(4, from), priority: "High", notes: "Visited Saturday. Wants to replace the old aluminium wiring in the two bedrooms. Quote promised by email." },
  { title: "Kapoor Interiors — modular kitchen", status: "In progress", owner: "Priya", due: inDays(9, from), priority: "High", notes: "Second round of drawings is in. Asked them to move the chimney 30 cm left and quote the quartz counter separately." },
  { title: "Joshi Plumbing — bathroom fittings", status: "New", owner: "Ravi", due: inDays(7, from), priority: "Normal", notes: "Needs a site visit to measure the shower wall before he can quote." },
  { title: "Asian Paints Colour Studio — shade matching", status: "In progress", owner: "Priya", due: inDays(2, from), priority: "Normal", notes: "Living room shortlisted to Warm Linen or Sage Mist. Test patches go up on Friday." },
  { title: "Gupta Carpentry — wardrobe in the master bedroom", status: "Waiting", owner: "Maya", due: inDays(-3, from), priority: "Normal", notes: "Sent the dimensions three days ago and have not heard back. Nudge before the end of the week." },
  { title: "Reddy Waterproofing — terrace", status: "Done", owner: "Ravi", due: inDays(-6, from), priority: "Low", notes: "Finished and paid. Ten year guarantee card is in the blue folder." },
];

/** One second apart and all in the past, so the rows keep this order instead of tying on created_at. */
export const staggered = (from = new Date()) => {
  const rows = sampleItems(from);
  return rows.map((r, i) => ({ ...r, created_at: new Date(from.getTime() - (rows.length - i) * 1000).toISOString() }));
};

/** Sample bodies, by the row's title: what a row's own page holds beyond its fields. */
export const sampleBodies: Record<string, unknown[]> = {
  "Kapoor Interiors — modular kitchen": [
    { type: "Heading", props: { level: 3, children: "Changes asked for" } },
    { type: "Checklist", props: { style: "task", items: [
      { id: "chimney", label: "Move the chimney 30 cm left", done: true },
      { id: "quartz", label: "Quote the quartz counter separately", done: false },
      { id: "handles", label: "Show two handle finishes", done: false },
    ] } },
    { type: "Markdown", props: { text: "Showroom on 100 Feet Road, open till 8 pm. Ask for Neha." } },
  ],
  "Sharma Electricals — rewiring quote": [
    { type: "Markdown", props: { text: "Both bedrooms still have the old aluminium wiring. He suggested new MCBs for the whole flat while the walls are open." } },
    { type: "Callout", props: { tone: "info", title: "Before saying yes", children: "Check that the quote names the wire brand and gauge." } },
  ],
};

export async function seed(db: BunSQLiteDatabase<any>) {
  const made = db.insert(items).values(staggered()).returning({ id: items.id, title: items.title }).all();
  for (const r of made) if (sampleBodies[r.title]) seedBody(db, "items", r.id, sampleBodies[r.title]!);
}
