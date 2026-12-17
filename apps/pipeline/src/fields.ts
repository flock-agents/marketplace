import { label, defineTableFields, type ColumnSpec } from "./flock/ui";
import { STAGES } from "../server/db/constants";

export interface Deal {
  id: string; title: string; stage: string; owner: string | null; value: number | null; next_step: string | null; due: string | null;
  created_at: string; updated_at: string; updated_by: string | null;
}

/** The stages come from server/db/constants.ts; change the tones here when they change. */
const STAGE_TONES = { Lead: "muted", Talking: "info", Proposal: "accent", Won: "success", Lost: "danger" } as const;

/** What one row is called (label noun.one, default deal): the first column reads in the pipeline's own words. */
const one = () => label("noun.one", "deal");
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The words shown for a stage (label stage.<Value>); the stored value never changes, so agents and rows keep using STAGES. A call per
 *  stage, each a literal key, because labels are checked against flock.app.json. Read at render time (labels load with the app info). */
function stageLabel(s: string): string {
  switch (s) {
    case "Lead": return label("stage.Lead", "Lead");
    case "Talking": return label("stage.Talking", "Talking");
    case "Proposal": return label("stage.Proposal", "Proposal");
    case "Won": return label("stage.Won", "Won");
    case "Lost": return label("stage.Lost", "Lost");
    default: return s;
  }
}

/** Every field of a deal, named once: the page's blocks, the row page and any page the owner adds read them. */
defineTableFields<Deal>("deals", (): ColumnSpec<Deal>[] => [
  { key: "title", label: cap(one()), width: "wide" },
  { key: "stage", label: "Stage", kind: "select", options: [...STAGES], tones: STAGE_TONES, labels: Object.fromEntries(STAGES.map((s) => [s, stageLabel(s)])) },
  { key: "owner", label: "Owner", kind: "person" },
  { key: "value", label: "Value", kind: "money", align: "end" },
  { key: "next_step", label: "Next step", width: "wide" },
  { key: "due", label: "Due", kind: "date" },
]);
