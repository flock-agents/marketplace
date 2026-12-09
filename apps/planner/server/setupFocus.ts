// What Flock's Butler reads each setup turn (agentInterface.setup.status; design 05 "Core and app boundary"): { done, focus,
// act_now? }. `focus` is the whole instruction for this turn in plain text, written here: Flock adds it as it is and never
// reads inside it. Built from the planner's own checklist (setupStatus.ts); pure, no model.
import type { Gap, OpenAsk, PendingPlan, SetupStatus, Step } from "./core/setup";

export type SetupFocus = { done: boolean; focus: string; act_now?: true; usable?: boolean; share_with?: { name: string; relation: string }[] };

/** The most saved lines the focus names as known. */
export const KNOWN_MAX = 8;

/** How the Butler asks, every asking turn (the same rules as the planner-setup skill). */
export const HOW_TO_ASK = [
  "How to ask: plain text, short and warm, the way a friend texts. Several questions: one message, numbered, merged into one natural question where they fit; invite a voice note.",
  "Never repeat back what they said or what is saved. A few words of thanks now and then (after a long answer or a voice note), never a list.",
  "A question about something already heard is asked in its recall form (\"You mentioned ..., anything to add?\"), as worded.",
  "\"ok\", \"next\" or \"?\" means go on. Never end a turn on a promise: do it in the same turn.",
].join("\n");

/** A plan asked for before the questions are done never ends the setup (owner, 7 Dec: a "what should we make today?" was
 *  planned and the rest of the questions were never asked). */
export const PLAN_DURING_SETUP = "Setup ends only when this focus says so: you ask the Meal Planner's questions, and planning never takes their place. When they ask for a plan or for today's meals before then, call planner_plan { from, days } for just the days they asked for: its message answers them and asks whether to go on with the questions. Send it as it is, then wait for their answer.";

/** After a quick plan with the offer to go on: nothing is asked until they answer it. */
export const OFFERED = "The plan you sent them asks whether to go on with the setup questions. Ask nothing more until they answer: pass their reply to planner_tell { lines } and do what its focus says. Setup is not finished: never say it is.";

/** They said not now to the questions: none is asked, nothing is offered by you. */
export const PAUSED = [
  "The setup questions are paused: they said not now. Ask none of them, and never offer them yourself. Help with what they ask; food and plan messages still go to planner_tell { lines }.",
  "When they ask for a plan, call planner_plan { from, days } for the days they asked for: its message offers the questions again; send it as it is. When they say to go on with the questions, pass it to planner_tell and do what its focus says.",
  "Setup is not finished: never say it is.",
].join("\n");

/** What the Butler does with each reply while asking. */
export const AFTER_REPLY = [
  "After each reply: call planner_tell { lines } with their messages since your last call (each { id, text, who }; your own question before them too, who: your name, with butler: your name), word for word. \"Skip that\" or \"nothing to add\" goes there too.",
  "When planner_tell answers with a message, send that message first, word for word; then do what its focus says (it carries the next step).",
  "Grocery apps they name now are only saved: never start a sign-in during these questions.",
  PLAN_DURING_SETUP,
].join("\n");

const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Connecting the grocery apps: offered once, after the first plan's feedback; one yes connects at once, here in this chat
 *  (spec 2026-11-29 A4: the yes the staging run sent to another person's chat was lost). Who orders is never asked. */
export function connectRules(): string {
  return [
    "Offer once, in one short question, to connect them so you can read past orders and fill the cart. Never offer it again. They may ignore the offer: then go on.",
    "Pass their answer (a yes, a no, or not now) to planner_tell first.",
    "On a yes, connect it at once, here in this chat with the person you are talking to, in this same turn, without asking again. Once one is connected, never read or import its orders here: Flock reads them in a background step. Say one line (\"<App> is connected; I'm reading your past orders in the background\") and go on.",
    "Never ask who orders the groceries.",
  ].join("\n");
}

export const SEND_PLAN_RULE = "send its message as it is, only to the people in send_to, with nothing of your own before or after it";

/** Each planner_ tool is one of the app's operations, also reachable by its route when the tool is not there (a run where
 *  planner_plan was missing ended with no plan and the family told it was all set). */
export const OPS_ROUTE = "Each planner_X tool is the Meal Planner's operation X. When a planner_ tool is not there, send POST /api/apps/planner/ops/X with the same input as the JSON body.";
const planCall = (input: string) => `planner_plan ${input} (or POST /api/apps/planner/ops/plan with ${input} as the body)`;

/** The first plan is an action, and never said to be made before it is. */
export const FIRST_PLAN = `Everything the first plan needs is known. This is an action, not a question: call ${planCall("{}")} now, in this turn, without asking first, and ${SEND_PLAN_RULE}. Never say the plan is made or setup is done until it answers with the plan. If it fails, tell them the plan is coming shortly.`;

/** Nothing to do until they reply: never read as done. */
export const WAIT = "Waiting for their reply: setup is not finished. Never tell them it is done or that the plan is made. When they reply, pass their words to planner_tell { lines } and do what its focus says.";

const knownPart = (known: string[]): string => (known.length
  ? `Known so far (for you only, never read it back): ${known.slice(0, KNOWN_MAX).join("; ")}.`
  : "Nothing is saved yet.");

/** The next 1 to 3 questions, all of the first one's topic, so they merge into one natural question. */
export const nextQuestions = (gaps: Gap[]): Gap[] => gaps.filter((g) => g.topic === gaps[0]?.topic);

function askPart(gaps: Gap[], one?: string): string {
  const asks = nextQuestions(gaps);
  if (one) return `Ask next, as one question: ${one} (ids ${asks.map((g) => g.id).join(", ")})`;
  if (asks.length === 1) return `Ask next: ${asks[0].ask} (id ${asks[0].id})`;
  return [`Ask next, as one natural question short enough for one voice note:`, ...asks.map((g, i) => `${i + 1}. ${g.ask} (id ${g.id})`)].join("\n");
}

/** The confirms after the rounds (spec "Confirms"): only these, "anything special?" among them, in one message, each asked once. */
function confirmPart(asks: OpenAsk[]): string {
  const list = asks.length === 1 ? `Ask this in one message: ${asks[0].text}` : [`Ask these in one message:`, ...asks.map((a, i) => `${i + 1}. ${a.text}`)].join("\n");
  return [list,
    "Ask them as worded, warmer if you like; nothing else in the message, and nothing said or saved read back. An allergy, a health need or a fast needs their own clear answer: never take it as said.",
    "Their reply: planner_tell { lines }, then do what its focus says. Any reply closes these, also \"I already told you\". Never ask them again.",
  ].join("\n");
}

/** The plan's feedback turn: a plan they may not have seen is sent again first; one seen is asked about, once. The first plan
 *  is the whole week, so nothing more is planned after it in setup. */
function feedbackPart(pending: PendingPlan | undefined): string {
  const next = "Send what they say (an OK or what to swap, in one message or several) to planner_tell { lines } and send its message as it is; then do what its focus says.";
  if (pending && !pending.shown) return `The plan may not have reached them yet. Call ${planCall("{}")} now: it answers that plan again with a short ask; ${SEND_PLAN_RULE}. Plan nothing further until they answer.\n${next}`;
  return `The plan is with them. Ask one short question about it (does it work, what to swap). ${next} Plan nothing further until they answer.`;
}

/** This turn's instruction for a step. */
function stepPart(step: Step | undefined, s: SetupStatus): string {
  switch (step?.do) {
    case "ask": return [askPart(s.gaps, step.ask), HOW_TO_ASK, AFTER_REPLY].join("\n\n");
    case "confirm": return [confirmPart(step.asks), HOW_TO_ASK, ...(s.stage === "asking" ? [PLAN_DURING_SETUP] : [])].join("\n\n");
    case "first_plan": return FIRST_PLAN;
    case "ask_feedback": return [feedbackPart(step.pending), HOW_TO_ASK].join("\n\n");
    case "grocery_apps": return [
      "Ask which apps they order groceries on (Zepto, Blinkit, Instamart, BigBasket or Amazon). Naming them only saves them: pass the reply to planner_tell, save the apps with set_shopping_apps, and start no sign-in from it.",
      `In the turn they name them, once saved, offer to connect them:\n${connectRules()}`, HOW_TO_ASK].join("\n\n");
    case "connect_apps": return [`They order groceries on ${andList(step.apps)}, not connected yet.`, connectRules(), HOW_TO_ASK].join("\n\n");
    case "offered": return OFFERED;
    case "paused": return PAUSED;
    case "done": return s.next ?? "";
    case "wait":
    default: return WAIT;
  }
}

/** The focus for this turn, from the planner's checklist. */
export function setupFocus(s: SetupStatus): SetupFocus {
  const done = s.stage === "done";
  const focus = ["Meal Planner setup.", OPS_ROUTE, knownPart(s.known), stepPart(s.step, s)].join("\n\n");
  return { done, focus, ...(s.step?.do === "first_plan" ? { act_now: true as const } : {}), usable: s.usable, ...(s.shareWith ? { share_with: s.shareWith } : {}) };
}
