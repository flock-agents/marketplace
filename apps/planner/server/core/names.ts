// How a person is named to the family (owner, 17 Dec): a person with no name of their own (their saved name is only a relation
// or a child word, "Husband", "my little one", or their id) is said as the owner says them, lower case mid-sentence: "your
// husband", "your little one", "the kids"; never the bare word as if it were a name ("One bread omelette for Husband"). Words
// are the owner's: a person on Flock who writes is named by Flock (edits.ts nameSpeakers), so whoever is still unnamed is
// someone who has not written. The model's own view keeps the saved name (context.ts nameOf). No imports: edits, render, keep
// and shapes all use it.
import type { TreeNode } from "./types";

/** A person known only by one of these is unnamed: a spouse word or a child's word or description (the owner's list, 17 Dec).
 *  Parent and sibling words are left as they are: "Dad", "Mum", "Nani" read as names in the family's own messages ("two phulkas
 *  for Dad"), and "your dad" would be wrong in a message a husband reads. */
const SINGLE: Record<string, string> = {
  spouse: "spouse", partner: "partner", husband: "husband", hubby: "husband", wife: "wife",
  child: "child", kid: "kid", toddler: "toddler", baby: "baby", son: "son", boy: "boy", daughter: "daughter", girl: "girl",
  "little-one": "little one", infant: "baby", newborn: "baby",
};
/** A group known only by one of these: "the kids". */
const GROUP_THE = new Set(["kids", "children", "boys", "girls"]);
const OWNER_IDS = ["self", "me", "myself", "owner", "i"];

/** A name or id as one word: "my little one" → "little-one", "Husband" → "husband", "son-2" → "son". */
const wordOf = (v: string): string => v.trim().toLowerCase().replace(/^(my|our|your|the|their|his|her)\s+/, "").replace(/[.!?]+$/, "")
  .replace(/[\s_]+/g, "-").replace(/-\d+$/, "");

/** The owner's words for a placeholder ("husband" → "your husband", "kids" → "the kids"); null when it is no placeholder
 *  ("Meera", "Nani", "Dad": a word the family uses as a name is a name). */
export function placeholderWords(v: string): string | null {
  const w = wordOf(v);
  if (SINGLE[w]) return `your ${SINGLE[w]}`;
  if (GROUP_THE.has(w)) return `the ${w}`;
  return null;
}

/** The owner's words for a node with no name of its own, else null (it has one). The owner's own node is never one: it is
 *  named from the chat (render.ts namedTree). */
export function unnamedWords(n: Pick<TreeNode, "id" | "name">): string | null {
  if (OWNER_IDS.includes(n.id.trim().toLowerCase())) return null;
  const name = n.name.trim();
  if (name) {
    const said = placeholderWords(name);
    if (said || wordOf(name) !== wordOf(n.id)) return said;
  }
  return placeholderWords(n.id);
}

/** A person (or group) as the family is told them: their name, the owner's words for one with none, "everyone" for the
 *  household. Mid-sentence (lower case): `capital` it at the start of a line. */
export function chatName(tree: readonly Pick<TreeNode, "id" | "name">[], id: string): string {
  if (id === "household") return "everyone";
  const n = tree.find((x) => x.id === id);
  if (!n) return placeholderWords(id) ?? id;
  return unnamedWords(n) ?? n.name;
}

export const capital = (s: string): string => (s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}` : s);

const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A pattern for a node's placeholder forms in a text ("Husband", "my husband", "the little one"), whole words; never followed by an
 *  in-law ("son-in-law" stays). Null when it has no form to match. */
function formsOf(n: Pick<TreeNode, "id" | "name">): RegExp | null {
  const forms = [...new Set([n.name, n.id].map(wordOf).filter((w) => w && (SINGLE[w] || GROUP_THE.has(w))))];
  if (!forms.length) return null;
  const alt = forms.sort((a, b) => b.length - a.length).map((f) => escape(f).replace(/-/g, "[-\\s]")).join("|");
  return new RegExp(`\\b(?:(?:my|our|your|the)\\s+)?(?:${alt})\\b(?![-\\s]in[-\\s]law)`, "gi");
}

/** A stored line (a need's words) with each unnamed person's placeholder said as the family is told it ("Husband doesn't eat
 *  onion" → "your husband doesn't eat onion"). Rendering only: nothing stored changes. */
export function sayPeople(text: string, tree: readonly Pick<TreeNode, "id" | "name" | "kind">[]): string {
  let out = text;
  for (const n of tree) {
    if (n.kind === "household") continue;
    const say = unnamedWords(n), re = say ? formsOf(n) : null;
    if (say && re) out = out.replace(re, say);
  }
  return out;
}

/** A stored line with an unnamed person's placeholder (as `was` held it) put as their new name: run when the node gets its
 *  name (edits.ts applyTree), on the needs' words only (the family's own quotes stay as said). */
export function renamedIn(text: string, was: Pick<TreeNode, "id" | "name">, name: string): string {
  const re = formsOf(was);
  return re ? text.replace(re, name) : text;
}
