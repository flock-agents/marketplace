// What Flock's Butler reads each setup turn (agentInterface.setup.status; design 05 "Core and app boundary"): { done, focus,
// act_now? }. `focus` is the whole instruction for this turn in plain text, written here: Flock adds it as it is and never
// reads inside it. Built from the planner's own checklist (setupStatus.ts); pure, no model.
import type { Gap, SetupStatus, Step } from "./setupStatus";

export type SetupFocus = { done: boolean; focus: string; act_now?: true };

/** The most saved lines the focus names as known. */
export const KNOWN_MAX = 8;

/** How the Butler asks, every asking turn (the same rules as the planner-setup skill). */
export const HOW_TO_ASK = [
  "How to ask: plain text, short and warm, the way a friend texts. Several questions: one message, numbered, merged into one natural question where they fit; invite a voice note.",
  "Never repeat back what they said or what is saved. A few words of thanks now and then (after a long answer or a voice note), never a list.",
  "A question about something already heard is asked in its recall form (\"You mentioned ..., anything to add?\"), as worded.",
  "\"ok\", \"next\" or \"?\" means go on. Never end a turn on a promise: do it in the same turn.",
].join("\n");

/** What the Butler does with each reply while asking. */
export const AFTER_REPLY = [
  "After each reply: call planner_update { chat } with the setup chat since your last update, and ask what it answers (its confirm first, then its gaps).",
  "Answered with nothing to save: planner_set_answered { ids }. They want to leave it for now: planner_set_answered { ids, skipped: true }.",
  "When planner_update answers with no gaps left, call planner_plan {} in this same turn and send its message as it is.",
  "Grocery apps they name now are only saved: never start a sign-in during these questions.",
].join("\n");

const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** Connecting the grocery apps: offered once, after the first plan; one yes is enough; another person's ordering is theirs. */
export function connectRules(shoppers: string[]): string {
  const who = shoppers.length ? `${andList(shoppers)} ${shoppers.length > 1 ? "buy" : "buys"} the groceries. ` : "";
  return [
    "Offer once, in one short question, to connect them so you can read past orders and fill the cart. Never offer it again.",
    "Record the answer first: a yes or a no, planner_set_answered { ids: [\"connectLater\"] }; not now, the same with skipped: true.",
    "On a yes, connect it at once, in this same turn, without asking again. Once one is connected, read its past orders with that app's connector and give them to planner_import_order_history.",
    `${who}If someone other than the person you are talking to orders, offer to connect it with that person, in their own chat. Never sign in this person's account for someone else's ordering.`,
  ].join("\n");
}

const SEND_PLAN = "send its message as it is, only to the people in send_to, with nothing of your own before or after it";

const knownPart = (known: string[]): string => (known.length
  ? `Known so far (for you only, never read it back): ${known.slice(0, KNOWN_MAX).join("; ")}.`
  : "Nothing is saved yet.");

/** The next 1 to 3 questions, all of the first one's topic, so they merge into one natural question. */
export const nextQuestions = (gaps: Gap[]): Gap[] => gaps.filter((g) => g.topic === gaps[0]?.topic);

function askPart(gaps: Gap[]): string {
  const asks = nextQuestions(gaps);
  if (asks.length === 1) return `Ask next: ${asks[0].ask} (id ${asks[0].id})`;
  return [`Ask next, as one natural question short enough for one voice note:`, ...asks.map((g, i) => `${i + 1}. ${g.ask} (id ${g.id})`)].join("\n");
}

/** This turn's instruction for a step. */
function stepPart(step: Step | undefined, s: SetupStatus): string {
  switch (step?.do) {
    case "ask": return [askPart(s.gaps), HOW_TO_ASK, AFTER_REPLY].join("\n\n");
    case "first_plan": return `Everything the first plan needs is known. Call planner_plan {} now, in this turn, without asking first, and ${SEND_PLAN}.`;
    case "ask_feedback": return `The first plan is with them. Ask one short question about it (what to swap, what they would like more of). Send what they say to planner_feedback { words, who } and send its message as it is.\n\n${HOW_TO_ASK}`;
    case "plan_rest": return `Plan the rest of the week now: planner_plan { from: "${step.from}", days: ${step.days} }, and ${SEND_PLAN}.`;
    case "grocery_apps": return [
      "Ask which apps they order groceries on (Zepto, Blinkit, Instamart, BigBasket or Amazon). Naming them only saves them: pass the reply to planner_update { chat }, and start no sign-in from it.",
      `In the turn they name them, once saved, offer to connect them:\n${connectRules(step.shoppers ?? [])}`, HOW_TO_ASK].join("\n\n");
    case "connect_apps": return [`They order groceries on ${andList(step.apps)}, not connected yet.`, connectRules(step.shoppers), HOW_TO_ASK].join("\n\n");
    case "done": return s.next ?? "";
    default: return `Nothing to ask now. When food comes up, pass their words to planner_update { chat }.`;
  }
}

/** The focus for this turn, from the planner's checklist. */
export function setupFocus(s: SetupStatus): SetupFocus {
  const done = s.stage === "done";
  const focus = ["Meal Planner setup.", knownPart(s.known), stepPart(s.step, s)].join("\n\n");
  return { done, focus, ...(s.step?.do === "first_plan" ? { act_now: true as const } : {}) };
}
