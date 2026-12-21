// Grocery accounts: every planning adult connects their own (owner, 8 Dec: "it connected only Jaya's account. It didnt ask
// Navi … both of them should have connected their primary grocery accounts"). Who the planning adults are, who has connected
// which app, who has said for themselves, the question the planner sends itself (no nudge: owner, 17 Dec). Plumbing only: no
// meaning is read here, only the tree's ids, the speakers Flock names and the times lines were said.
import { appName as appNameOf, appOf, knownAppOf, type GroceryApp } from "../db/constants";
import { findPerson, relationWord } from "./edits";
import { ASSISTANT, type ChatLine, type Stored } from "./householdStore";
import type { OpenQuestion } from "../dailyFacts";

/** One app one person signed in to, by their tree id ("self", "husband", …). */
export type Connection = { app: GroceryApp; person: string };
/** The grocery step's own state, kept with the setup. */
export type GroceryState = {
  /** When the planner sent the grocery question itself (GROCERY_ASK): in a tell answer, or on the 9 am message (askedIn). */
  askedAt?: string | null;
  /** The morning message's key (reminder.ts) the grocery question went with, when it went there (setup.ts groceryMorningDue):
   *  the same message built again says it again. */
  askedIn?: string | null;
  /** When the old next-day nudge went (homes from before 5.6.1-beta.6; no nudge is sent any more: owner, 17 Dec). */
  nudgedAt?: string | null;
  /** When the morning message's connect question went (reminderAsks.ts connectQuestionDue), kept under that reminder's key: never a
   *  second time. Missing (a home from before it was kept) is as null: not yet said. */
  reofferedAt?: string | null;
  /** The planner's "This is what your home buys regularly" question waits for the next morning message: a read of a shop's orders
   *  ended with something to show (refill.ts afterRead). */
  refillAskDue?: boolean;
  /** When that question went: once per home. */
  refillAskedAt?: string | null;
  /** The morning message's key (reminder.ts) it went with: the same message built again says it again. */
  refillAskedIn?: string | null;
  /** Refill reminders (owner, 17 Dec): true once they said yes to that question (or set_refill_reminders on), false on a no.
   *  Missing is off: what is due by its buying cycle goes on no cart until they say yes (refill.ts refillOn). */
  refill?: boolean;
  /** The planning adults the connect ask went out to, by tree id, and when: kept by the routine wake that sent the spouse's ask
   *  into the planner's chat (spouseAskDue), or by the tell whose focus asked the writer, never by a status read; so their next
   *  line with a Flock id, in any chat, answers it. */
  offered?: Record<string, string>;
  /** The planning adults who replied to the ask, by tree id, and when their reply was said (its Flock id's time). A reply is
   *  not yet a no: a yes connects in that same turn (focus connect_own says so). Their next line after it, with no account of
   *  their own connected by then, settles it as said for themselves. */
  replied?: Record<string, string>;
  /** The planning adults who answered for themselves (a no, "use hers", a later, or a yes that then connected): never asked
   *  again. Undefined in a home from before answers were kept per person. */
  declined?: string[];
  /** The owner's spouse, once seen (a speaker Flock relays as husband / wife / spouse / partner): kept, so the check never
   *  depends on the last chat lines. */
  spouse?: Adult | null;
  /** Who writes through each caller (`agent:<id>`, one Butler per person): the planning adult whose lines it relays, "" when it
   *  relayed more than one (a group's). A connection saved through it with no
   *  `signed_in` is that adult's. */
  writers?: Record<string, string>;
  /** The callers (`agent:<id>`) each planning adult's lines came through, by tree id: the spouse has written in the planner's
   *  own chat only when their lines came through its paired agent (final review I2). */
  heard?: Record<string, string[]>;
};

/** The planner's own grocery question, in its words (owner, 17 Dec): asked once, after the first plan (setup.ts groceryStep):
 *  with the reply to their OK to it or to a change, kept as asked only once a tell shows it went; or, when the plan had no
 *  reply at all, on the next morning's 9 am message (GROCERY_QUESTION, setup.ts groceryMorningDue). Naming the apps is the yes: each gets its sign-in. */
export const GROCERY_ASK = "Want me to help you order groceries for this plan? Even if not, connect your home's grocery accounts and I'll remind you when things need a refill. Which apps do you order on?";
/** The grocery question on the 9 am message after a first plan that had no reply (owner, 18 Dec; reminder.ts), as the agent gets it. */
export const GROCERY_QUESTION: OpenQuestion = { id: "grocery_apps",
  find_out: "whether they want help ordering groceries for this plan, and which apps they order on",
  why: "their week is planned; with their grocery accounts connected you can fill the cart, and remind them when things need a refill even if they order themselves",
  then: "pass the question as you asked it, as your own line ({ who: \"Butler\" }), then their reply, to tell { lines }; apps they name are connected as its answer says" };
const words = (t: string): string => ` ${t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
/** Does a line carry the planner's grocery question (its first sentence, as the Butler sent it word for word)? */
export const carriesGroceryAsk = (text: string): boolean => words(text).includes(words(GROCERY_ASK.split("?")[0]));
/** The words a family uses for the grocery apps (constants.ts SHOP_APPS, APP_NAMES). Never a food or shopping app's bare name
 *  ("swiggy", "zomato", "amazon"): "we order dinner on Zomato" names no grocery app. */
const APP_WORDS = ["zepto", "instamart", "swiggy instamart", "blinkit", "bigbasket", "big basket", "amazon fresh"];
/** Words that open or fill a sentence, never an app's name, when a reply to the grocery question is read for one. */
const NOT_AN_APP = new Set(["i", "we", "our", "my", "us", "the", "a", "an", "yes", "yeah", "no", "not", "none", "nope", "mostly", "mainly", "also", "and", "or", "but", "so", "now", "just", "only", "then", "sometimes", "usually", "all", "both", "any", "other", "apps", "app", "order", "use", "get", "sure", "okay", "ok", "later", "thanks", "thank", "hello", "hi", "maybe", "nothing", "swiggy", "amazon"]);
/** A word a reply spells like a name (capitalised), that no sentence-filler word is: a candidate for an app the planner does not know. */
const nameLike = (w: string): boolean => /^[A-Z][A-Za-z0-9]*('[A-Za-z]+)?$/.test(w) && !NOT_AN_APP.has(w.toLowerCase()) && !!appOf(w);
/** Does a line name a grocery app? A known app's word always does. A line `answering` the grocery question also does when it
 *  names any app appOf accepts ("we mostly use Example Greens"); elsewhere an unknown name counts for nothing (every word would).
 *  This only guides: the read decides. */
export const namesShopApp = (text: string, answering = false): boolean =>
  APP_WORDS.some((w) => words(text).includes(` ${w} `)) || (answering && text.split(/\s+/).map((w) => w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "").replace(/[\u2019]/g, "'")).some(nameLike));

/** Whom a house-level connection from before connections were kept per person is attributed to, when nothing says who. */
export const OWNER_ID = "self";
const OWNER_IDS = ["self", "me", "owner", "i"];
const SPOUSE_IDS = ["wife", "husband", "spouse", "partner", "hubby"];

/** Someone else's connection put to a planning adult who has none (owner, 8 Dec: Navi was never asked). */
export const connectOwnAsk = (by: string, app: string): string => `${by}'s ${app} is connected. Want to connect your own ${app} too?`;
/** The connect ask to a planning adult when no one's account is connected yet and the home's first offer was already made. */
export const connectNamedAsk = (apps: string[]): string =>
  `Want to connect your own ${apps.length > 1 ? `${apps.slice(0, -1).join(", ")} or ${apps[apps.length - 1]}` : apps[0]} account, so I can see your orders and fill your cart?`;
/** An app's name for the family: a known app's own, else as the family wrote it (`names`: the house's app_names), else its id. */
export const appName = (app: string, names: Readonly<Record<string, string>> = {}): string => appNameOf(app, names[app]);

/** set_shopping_apps' answer for an app the planner does not know that is not connected: the Flock Assistant sets it up. */
export const SET_UP_UNKNOWN_SAY = (name: string): string => `I'll set up ${name}. Sign in when I send the link.`;
export const SET_UP_UNKNOWN_NEXT = (name: string): string =>
  `On their yes, have the Flock Assistant set up ${name} and connect it, in this chat and this turn (say "set up ${name} and connect it", naming the app only). Tell the family: "${SET_UP_UNKNOWN_SAY(name)}" Once it reports ${name} connected, call set_shopping_apps again with signed_in.`;

const low = (v: string | undefined | null) => (v ?? "").trim().toLowerCase();
const first = (v: string) => low(v).split(/\s+/)[0] ?? "";
/** A name that is only a relation word, or the id written as a name ("Wife" on a node "wife"): no one known by name. */
const unnamed = (n: { id: string; name: string }) => !n.name.trim() || !!relationWord(n.name) || low(n.name) === low(n.id);

export type Adult = { id: string; name: string };

/** The planning adults (owner, 8 Dec): the owner (the tree's "self", known as such even before the tree has them) and their
 *  spouse. The spouse is the one person Flock relays as the owner's husband / wife / spouse / partner (a speaker in the setup
 *  chat with that relation), else a person node whose id is that relation and who is known by a name. Children, parents,
 *  grandparents, siblings, cooks, visitors and a spouse known only by the word ("Wife") are not asked. */
export function planningAdults(stored: Stored): Adult[] {
  const { tree, routine } = stored.household;
  const cooks = routine.cooks.map((c) => low(c.cook));
  const people = tree.filter((n) => n.kind === "person" && n.presence?.usuallyHome !== false && n.id !== "cook" && !cooks.includes(low(n.name)) && !cooks.includes(low(n.id)));
  const ownerNode = people.find((n) => OWNER_IDS.includes(low(n.id)));
  const owner: Adult = ownerNode ? { id: ownerNode.id, name: ownerNode.name } : { id: OWNER_ID, name: "" };
  const kept = stored.setup.grocery?.spouse;
  if (kept && kept.id !== owner.id) return [owner, kept];
  const spokeAs = [...stored.setup.chat].reverse().filter((l) => l.who !== ASSISTANT && SPOUSE_IDS.includes(relationWord(l.relation)));
  const fromChat = spokeAs.map((l): Adult => {
    const n = findPerson(tree, { name: l.who, relation: relationWord(l.relation) });
    return n && people.includes(n) ? { id: n.id, name: unnamed(n) ? l.who : n.name } : { id: relationWord(l.relation), name: l.who };
  });
  const fromTree = people.filter((n) => SPOUSE_IDS.includes(low(n.id)) && !unnamed(n)).map((n) => ({ id: n.id, name: n.name }));
  const spouse = [...fromChat, ...fromTree].find((a) => a.id !== owner.id);
  return spouse ? [owner, spouse] : [owner];
}

/** The planning adult a speaker is, or null (a child, a grandparent, someone not known). `who` is a name or a relation as Flock
 *  gives it. */
export function adultOf(stored: Stored, who: { name?: string | null; relation?: string | null }): Adult | null {
  const adults = planningAdults(stored);
  const name = low(who.name), rel = relationWord(who.relation);
  if (rel && SPOUSE_IDS.includes(rel)) return adults.find((a) => !OWNER_IDS.includes(low(a.id))) ?? null;
  if (rel === "self" || low(who.relation) === "self" || low(who.relation) === "owner") return adults[0]!;
  if (!name) return null;
  const hit = adults.find((a) => low(a.id) === name || (!!a.name && (low(a.name) === name || first(a.name) === first(name))));
  if (hit) return hit;
  const node = findPerson(stored.household.tree, { name: who.name ?? "", relation: rel || relationWord(who.name) });
  if (node) return adults.find((a) => a.id === node.id) ?? null;
  // Someone with no relation the tree does not know, while the owner is not known by name: the owner (Flock gives everyone
  // else their relation to the owner).
  return !rel && !adults[0]!.name ? adults[0]! : null;
}

/** Who is talking: the person Flock names, else the last family line's speaker; the owner when nothing names anyone (a
 *  status asked before anyone wrote). Null when the speaker is no planning adult. */
export function talkerOf(stored: Stored, person?: string): Adult | null {
  if (person?.trim()) return adultOf(stored, { name: person, relation: relationWord(person) || null });
  const last = [...stored.setup.chat].reverse().find((l) => l.who && l.who !== ASSISTANT);
  return last ? adultOf(stored, { name: last.who, relation: last.relation }) : planningAdults(stored)[0]!;
}

/** The connections per person, from the house row's `connections` (JSON) beside its `connected_apps`. An app the house lists
 *  that no one is kept for (a connection from before they were kept per person) is the owner's: nothing kept says who
 *  connected it. A connection to an app the house no longer lists is gone. */
export function connectionsOf(connectedApps: readonly string[], json: string | null, ownerId = OWNER_ID): Connection[] {
  let kept: unknown = [];
  try { kept = json ? JSON.parse(json) : []; } catch { /* unreadable: as none kept */ }
  const apps = connectedApps.map(appOf).filter((a): a is GroceryApp => !!a);
  const out: Connection[] = [];
  for (const c of Array.isArray(kept) ? kept : []) {
    const app = appOf(c?.app), person = typeof c?.person === "string" ? c.person.trim() : "";
    if (app && person && apps.includes(app) && !out.some((x) => x.app === app && x.person === person)) out.push({ app, person });
  }
  for (const app of apps) if (!out.some((c) => c.app === app)) out.push({ app, person: ownerId });
  return out;
}

const isOwnerId = (id: string) => OWNER_IDS.includes(low(id));
/** A connection counts for this adult: theirs by id (the owner's under any owner id). */
const mine = (a: Adult, c: Connection) => c.person === a.id || (isOwnerId(a.id) && isOwnerId(c.person));

/** The planning adults with no connected primary app (one of the apps the family named; any app when none is named) who have
 *  not said for themselves. A home from before offers were kept per person, whose connect offer was answered, counts that
 *  answer as the owner's. Tree ids. */
export function adultsToConnect(stored: Stored, connections: readonly Connection[], named: readonly string[]): string[] {
  const g = stored.setup.grocery ?? {};
  const said = new Set(g.declined ?? []);
  if (g.declined === undefined && stored.setup.answered.includes("connectLater")) said.add(planningAdults(stored)[0]!.id);
  const primary = named.map(appOf).filter((a): a is GroceryApp => !!a);
  return planningAdults(stored).filter((a) => !said.has(a.id)
    && !connections.some((c) => mine(a, c) && (!primary.length || primary.includes(c.app)))).map((a) => a.id);
}

/** Someone else's connection an adult's own ask names: one to a primary app (one the family named) first. */
const othersConnection = (adult: Adult, connections: readonly Connection[], named: readonly string[]): Connection | undefined => {
  const others = connections.filter((c) => !mine(adult, c));
  const primary = named.map(appOf).filter((a): a is GroceryApp => !!a);
  return others.find((x) => primary.includes(x.app)) ?? others[0];
};

/** The app an adult's own ask is about, by its name ("Zepto"): the one someone else connected (ownAsk), else the first app the
 *  family named. Null when neither. */
export function askedApp(adult: Adult, connections: readonly Connection[], named: readonly string[], names: Readonly<Record<string, string>> = {}): string | null {
  const c = othersConnection(adult, connections, named);
  if (c) return appName(c.app, names);
  const app = named.map(appOf).find((a): a is GroceryApp => !!a);
  return app ? appName(app, names) : null;
}

/** The spouse is in the chat the planner is attached to: among the people its own messages go to (sendTo.ts, from Flock's
 *  household), and they have written there, their lines relayed by its paired agent (`attached`, `agent:<id>`). Flock's
 *  household list alone is no chat's members (final review I2: a planner in the owner's own chat said the ask there), and Flock
 *  tells the app nothing of its chat's members. When not, the spouse is asked on their own first line, through their own Butler. */
export function spouseReached(stored: Stored, sendTo: readonly string[], attached: string | null): boolean {
  const spouse = planningAdults(stored)[1];
  if (!spouse?.name || !attached || !sendTo.some((n) => low(n) === low(spouse.name) || first(n) === first(spouse.name))) return false;
  return (stored.setup.grocery?.heard?.[spouse.id] ?? []).includes(attached);
}

/** The question to the spouse about their own account, for the agent of the chat the planner is attached to (owner, 9 Dec:
 *  "shouldnt the planner send to the chat it is attached to?"). Due once someone else's account is connected and the spouse,
 *  known by name and reached there, has neither connected, nor said for themselves, nor been asked. Null when not due. */
export function spouseAskDue(stored: Stored, connections: readonly Connection[], named: readonly string[], sendTo: readonly string[], attached: string | null, names: Readonly<Record<string, string>> = {}): { person: string; question: OpenQuestion } | null {
  const spouse = planningAdults(stored)[1];
  const g = stored.setup.grocery ?? {};
  if (!spouse?.name || !stored.setup.feedbackAt || !spouseReached(stored, sendTo, attached)) return null;
  if (g.offered?.[spouse.id] || g.replied?.[spouse.id] || !adultsToConnect(stored, connections, named).includes(spouse.id)) return null;
  const c = othersConnection(spouse, connections, named);
  if (!c) return null;
  const app = appName(c.app, names), owner = connectedBy(stored, c);
  return { person: spouse.id, question: { id: "own_account", find_out: `from ${spouse.name}, by name: whether they want to connect their own ${app} account too`,
    why: `${owner ? `${owner}'s` : "the family's"} ${app} is connected; ${spouse.name}'s own orders count for the home as well`,
    then: "pass their reply to tell; its answer says how to connect. Ask no one else about it" } };
}

/** Whose connection it is, by the name the family uses; "" when no one is known by name. */
function connectedBy(stored: Stored, c: Connection): string {
  const by = planningAdults(stored).find((a) => a.id === c.person || (isOwnerId(a.id) && isOwnerId(c.person)));
  const node = stored.household.tree.find((n) => n.id === c.person);
  return by?.name || (node && !unnamed(node) ? node.name : "");
}

/** What the connect step says to an adult who has none, when someone else's is connected: "Jaya's Zepto is connected. Want to
 *  connect your own Zepto too?" Null when no one else has one. */
export function ownAsk(stored: Stored, adult: Adult, connections: readonly Connection[], named: readonly string[], names: Readonly<Record<string, string>> = {}): string | null {
  const c = othersConnection(adult, connections, named);
  if (!c) return null;
  const name = connectedBy(stored, c);
  const label = appName(c.app, names);
  return name ? connectOwnAsk(name, label) : `Your family's ${label} is connected. Want to connect your own ${label} too?`;
}

/** A person as a sign-in names them: the planning adult they are (by name or relation, as the chat resolves speakers), else a
 *  person of the tree, else their relation word; null when none of these. */
export function personOf(stored: Stored, person: string, relation = ""): string | null {
  const rel = relationWord(relation) || relationWord(person);
  const a = adultOf(stored, { name: person, relation: rel || relation || null });
  if (a && (rel || low(a.name) === low(person) || first(a.name) === first(person) || low(a.id) === low(person))) return a.id;
  const n = findPerson(stored.household.tree, { name: person, relation: rel });
  if (n) return n.id;
  if (rel) return rel;
  return OWNER_IDS.includes(low(person)) ? OWNER_ID : null;
}

/** What these lines teach about who is who: the spouse, once a speaker is relayed as one; and the caller (`by`) as the planning
 *  adult whose lines it relays, "" once it relayed two. Null when nothing new. */
export function noteSpeakers(stored: Stored, lines: readonly ChatLine[], by: string): GroceryState | null {
  const g = stored.setup.grocery ?? {};
  const family = lines.filter((l) => l.who !== ASSISTANT);
  let spouse = g.spouse ?? null;
  if (!spouse) {
    const said = family.find((l) => SPOUSE_IDS.includes(relationWord(l.relation)));
    if (said) {
      const owner = planningAdults(stored)[0]!;
      const n = findPerson(stored.household.tree, { name: said.who, relation: relationWord(said.relation) });
      const node = n && n.kind === "person" && !OWNER_IDS.includes(low(n.id)) ? n : null;
      const a = node ? { id: node.id, name: unnamed(node) ? said.who : node.name } : { id: relationWord(said.relation), name: said.who };
      if (a.id !== owner.id) spouse = a;
    }
  }
  const withSpouse: Stored = spouse && spouse !== g.spouse ? { ...stored, setup: { ...stored.setup, grocery: { ...g, spouse } } } : stored;
  let writers = g.writers;
  let heard = g.heard;
  if (by && by !== "app") for (const l of family) {
    const id = adultOf(withSpouse, { name: l.who, relation: l.relation })?.id;
    if (id && !(heard?.[id] ?? []).includes(by)) heard = { ...heard, [id]: [...(heard?.[id] ?? []), by] };
  }
  if (by && by !== "app" && family.length) {
    const ids = [...new Set(family.map((l) => adultOf(withSpouse, { name: l.who, relation: l.relation })?.id ?? ""))];
    const id = ids.length === 1 ? ids[0]! : "";
    const had = g.writers?.[by];
    const next = had === undefined ? id : had === id ? had : "";
    if (next !== had) writers = { ...g.writers, [by]: next };
  }
  if (spouse === (g.spouse ?? null) && writers === g.writers && heard === g.heard) return null;
  return { ...g, ...(spouse ? { spouse } : {}), ...(writers ? { writers } : {}), ...(heard ? { heard } : {}) };
}

/** Does a line answer the connect ask: a yes or a no in its own words ("yes please", "not now", "use hers"), or the ask's own
 *  option (connecting, an account, a grocery app named). Any other line (a dinner remark, a plan change) is no answer (final
 *  review I2: the spouse's next unrelated line was taken as the answer). */
const ANSWER = /^\s*(?:yes|yeah|yea|yep|yup|ya|sure|ok|okay|k|fine|alright|go ahead|please|do it|haan|han|ha|haa|ji|theek|no|nope|nah|na|nahi|not now|not yet|later|maybe later|skip|leave it|don'?t|do not|never mind|no need|use (?:hers|his|hers'|theirs|the same|that one|my wife'?s|my husband'?s))\b/i;
const ABOUT_IT = /\b(?:connect\w*|account|sign(?:ed)? ?in|log ?in|login|own one|use (?:hers|his|the same))\b/i;
export function answersAsk(text: string): boolean {
  const t = String(text ?? "").trim();
  if (!t) return false;
  if (ANSWER.test(t) || ABOUT_IT.test(t)) return true;
  return t.toLowerCase().split(/[^a-z]+/).some((w) => w.length > 2 && !!knownAppOf(w));
}

/** The offers these family lines answer: a planning adult's line after the ask went out answers it for them. The ask is kept
 *  as sent only in a tell answer, after that call's lines were in the chat: a fresh line is later in the chat than it, unless
 *  its Flock id says it was said before (Flock forwarding a turn's earlier lines). `closedLater`: the home's first offer
 *  (connectLater, worded by the Butler) was closed by these lines: the first family line said after it was handed out
 *  answers it for its speaker. */
export function answerOffers(stored: Stored, fresh: readonly ChatLine[], closedLater = false): GroceryState | null {
  const g = stored.setup.grocery ?? {};
  const offered = { ...g.offered }, replied = { ...g.replied }, declined = new Set(g.declined ?? []);
  let changed = false;
  for (const l of fresh) {
    if (l.who === ASSISTANT) continue;
    const t = flockTime(l);
    if (t === null) continue;
    const a = adultOf(stored, { name: l.who, relation: l.relation });
    if (!a) continue;
    // Their next line after a reply: whatever the reply was, a yes would have connected by now. Said for themselves.
    if (replied[a.id] && t > Date.parse(replied[a.id]!)) { declined.add(a.id); delete replied[a.id]; changed = true; continue; }
    // Their reply to the ask: kept, still open, so a yes connects in this same turn.
    const at = offered[a.id] ? Date.parse(offered[a.id]!) : NaN;
    if (!Number.isNaN(at) && t >= at && answersAsk(l.text)) { replied[a.id] = new Date(t).toISOString(); delete offered[a.id]; changed = true; }
  }
  if (closedLater) {
    const at = stored.setup.handedAt?.connectLater ? Date.parse(stored.setup.handedAt.connectLater) : NaN;
    const l = Number.isNaN(at) ? undefined : fresh.find((x) => x.who !== ASSISTANT && (flockTime(x) ?? -1) >= at);
    const a = l ? adultOf(stored, { name: l.who, relation: l.relation }) : null;
    if (a) { declined.add(a.id); changed = true; }
  }
  if (!changed) return null;
  return { ...g, offered, replied, declined: [...declined] };
}

/** When a line was said by its Flock id (ms); null for a line with none: such a line never answers an ask, since nothing says
 *  it came after it (a Butler may relay a line said before the ask arrived). */
export const flockTime = (l: ChatLine): number | null => { const m = /^(\d{12,})-/.exec(l.id ?? ""); return m ? Number(m[1]) : null; };
