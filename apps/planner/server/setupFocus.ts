// What Flock's Butler reads each setup turn (agentInterface.setup.status; design 05 "Core and app boundary"): { done, focus,
// act_now? }. `focus` is the whole instruction for this turn in plain text, written here: Flock adds it as it is and never
// reads inside it. Built from the planner's own checklist (setupStatus.ts); pure, no model.
import type { Gap, OpenAsk, SetupStatus, Step } from "./core/setup";
import { appName, GROCERY_QUESTION } from "./core/grocery";
import { CONNECT_OFFER } from "./setupQuestions";
import { joinerAppsQuestion, type JoinerStep } from "./core/joinerSetup";
import type { OpenQuestion } from "./dailyFacts";

export type SetupFocus = { done: boolean; focus: string; act_now?: true; usable?: boolean; share_with?: { name: string; relation: string }[] };

/** The most saved lines the focus names as known. */
export const KNOWN_MAX = 8;

/** What the planner would like to know, for the agent's own words. */
const toFindOut = (q: OpenQuestion): string => `What the Meal Planner would like to know (${q.id}): ${q.find_out}. Why: ${q.why}. Then: ${q.then}.`;

/** How the Butler asks, every asking turn (the same rules as the planner-setup skill). */
export const HOW_TO_ASK = [
  "You are told what to find out and why; the words are yours. Ask only what this focus gives, so a short yes or no has one meaning.",
  "How to ask: plain text, short and warm, the way a friend texts. Several questions: one message, numbered, merged into one natural question where they fit; invite a voice note.",
  "Never repeat back what they said or what is saved. A few words of thanks now and then (after a long answer or a voice note), never a list.",
  "When part of an answer was heard already, say so and ask only for what is missing.",
  "\"ok\", \"next\" or \"?\" means go on. Never end a turn on a promise: do it in the same turn.",
].join("\n");

/** A plan asked for before the questions are done never ends the setup (owner, 7 Dec: a "what should we make today?" was
 *  planned and the rest of the questions were never asked). */
export const PLAN_DURING_SETUP = "Setup ends only when this focus says so: you ask the Meal Planner's questions, and planning never takes their place. The ask that opened this setup (help with meals, a week's plan, the veggies or groceries to order, a child's food, in any words) is not such an ask: it is answered by asking the next question, never by a plan. When they ask for a plan or for today's meals later, before setup ends, call planner_plan { from, days } for just the days they asked for: its `facts` answer them, and its open question is whether to go on with the questions. Then wait for their answer.";

/** After a quick plan with the offer to go on: nothing is asked until they answer it. */
export const OFFERED = "You were given a quick plan for them, and whether to go on with the few setup questions left as the one thing to find out. Ask nothing else until they answer: pass their reply to planner_tell { lines } and do what its focus says. Setup is not finished: never say it is.";

/** They said not now to the questions: none is asked, nothing is offered by you. */
export const PAUSED = [
  "The setup questions are paused: they said not now. Ask none of them, and never offer them yourself. Help with what they ask; food and plan messages still go to planner_tell { lines }.",
  "When they ask for a plan, call planner_plan { from, days } for the days they asked for: its open question is whether to go on with the questions. When they say to go on with the questions, pass it to planner_tell and do what its focus says.",
  "Setup is not finished: never say it is.",
].join("\n");

/** "Anything special?" left open when their plan was made (core/setup.ts lateSpecial): the one thing still to find out. */
export const LATE_SPECIAL = "One question is still open since their plan was made, the only one you ask, and never beside another question: whether there is an allergy or anything someone can't eat. Answer what they said first; it never holds up what they ask for. When your chat shows you asked it already and they answered, do not ask again: pass that message of yours and their answer to planner_tell.";

/** What the Butler does with each reply while asking. */
export const AFTER_REPLY = [
  "After each reply: call planner_tell { lines } with their messages since your last call (each { id, text, who }; your own question before them too, who: your name, with butler: your name), word for word. \"Skip that\" or \"nothing to add\" goes there too.",
  "When planner_tell answers with `facts`, answer them from those first, as its `facts_say` says; then do what its focus says (it carries the next step).",
  "Grocery apps they name now are only saved; connecting them is offered in its own step.",
  PLAN_DURING_SETUP,
].join("\n");

const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** A connect offer while the setup questions are still open: a yes connects now, and the next question follows. The Meal
 *  Planner reads the past orders itself, in a background step: the Butler never reads or imports them during setup (5.6.1-beta.6:
 *  this said to import them here, against every other connect rule). */
export const CONNECT_DURING_INTERVIEW = "A yes connects now, in this turn. Never read or import its orders here: the Meal Planner reads them itself in a background step. Then the next question.";

/** Connecting the grocery apps: offered once; one yes connects at once, here in this chat (spec 2026-11-29 A4: the yes the
 *  staging run sent to another person's chat was lost). Who orders is never asked, and the orders are never read here.
 *  `interview`: offered while the setup questions are still open, where the next question follows. `offered`: the planner's own
 *  grocery question already offered it, so no offer of the Butler's own besides (final review M2). */
export function connectRules(interview = false, offered = false): string {
  return [
    ...(offered ? [] : [`The Meal Planner would like to know ${CONNECT_OFFER}. Ask it once, in your own words; never again. They may ignore it: then go on.`]),
    "Pass their answer (a yes, a no, or not now) to planner_tell first.",
    ...(interview ? [CONNECT_DURING_INTERVIEW,
      "On that yes, connect it here in this chat with the person you are talking to, without asking again; then call set_shopping_apps with signed_in { app, person: their name, relation } beside the apps as before. A no or \"later\" goes to planner_tell and the next question follows."]
    : ["On a yes, connect it at once, here in this chat with the person you are talking to, in this same turn, without asking again; then call set_shopping_apps with signed_in { app, person: their name, relation } beside the apps as before. Once one is connected, never read or import its orders here: the Meal Planner reads them itself in a background step. They may like to know it is connected and that their past orders are being read. Then go on."]),
    "An app other than Zepto, Swiggy Instamart, Blinkit, BigBasket or Amazon is set up by the Flock Assistant: on their yes, have it set up that app and connect it, in this chat and this turn (say \"set up <app> and connect it\", naming the app only).",
    "set_shopping_apps' connected lists only the apps signed in to for this person in this chat, never apps the house already has.",
    "Never ask who orders the groceries.",
  ].join("\n");
}

/** What their answer to the planner's grocery question does: the apps they name are the yes (no other offer, and the main app is
 *  never asked: it is the first they named, and becomes the one they order from most once their orders are read). */
export const GROCERY_ANSWER = "When they answer, first save the apps they name with set_shopping_apps { main: the first app they named, fallback: the second or null, connected: [] }, then pass the reply to planner_tell. Naming them is their yes: sign each in now, one at a time, as below. A no, or no app, goes to planner_tell, and nothing more is said about groceries.";

/** The grocery question, due once they answered the first plan (setup.ts groceryStep): the agent decides whether to ask it now and
 *  words it. It stays in the focus until question_asked, so its words never matter. */
export const GROCERY_DUE = `The first plan is settled and setup is complete. One thing the Meal Planner would like to know: ${GROCERY_QUESTION.find_out}. Why: ${GROCERY_QUESTION.why}. `
  + "It fits after what they said is answered, once; whether to ask it now is yours to decide. When you ask it, use your own words and call question_asked { id: \"grocery_apps\" } in that same turn; then it is never asked again. " + GROCERY_ANSWER;

/** After question_asked: it was asked, for certain, and is never asked again or reminded of (final review I1; owner, 17 Dec: with no
 *  reply, nothing more is said about groceries until they write). */
export const GROCERY_ASKED = "They were already asked whether they want help ordering groceries, and which apps they order on: never ask it again, never remind them of it, and send nothing about groceries until they write. " + GROCERY_ANSWER;

/** Each planning adult connects their own account (owner, 8 Dec), asked once: the spouse through the morning wake's open
 *  question (grocery.ts spouseAskDue), anyone else in a tell's focus, until question_asked. */
const CONNECT_YES = "On a yes, connect it at once, here in this chat with them, in this same turn, without asking again; then call set_shopping_apps with signed_in { app, person: their name, relation } beside the apps as before. Once connected, never read or import its orders here: the Meal Planner reads them itself in a background step. They may like to know it is connected and that their past orders are being read. Then go on.";
/** A yes: the Butler signs them in itself, in the person's own turn, with Flock's phone sign-in for the app's catalog
 *  connector (POST /api/internal/agent-browser/mcp-sign-in, any agent for itself; live 10 Dec: connector-handoffs refused
 *  zepto-mcp as an unknown skill, and the Butler then delegated it). The service texts a one-time code to their phone; in a
 *  group they say the number and the code there (owner, 10 Dec: a trusted group, the code is one-time). */
/** Flock's connector id of each grocery app it has one for (Flock types/mcp.ts MCP catalog). Blinkit, BigBasket and Amazon have
 *  none: their sign-in is the plain connect (CONNECT_YES). */
const CONNECTORS: Record<string, string> = { zepto: "zepto-mcp", "swiggy instamart": "swiggy-instamart-mcp", instamart: "swiggy-instamart-mcp" };
export const connectorOf = (app: string): string | null => CONNECTORS[app.trim().toLowerCase()] ?? null;
/** `anotherAccount: true` makes it their own new account: without it Flock answers already_connected with the account the
 *  Butler already holds (Jaya's, in a Butler-first home), and no sign-in is made. */
export const mcpSignIn = (name: string, app: string, catalogId: string): string => [
  `On a yes, sign ${name} in to ${app} yourself, at once, in this same turn, without asking again: call POST /api/internal/agent-browser/mcp-sign-in with {"agentId": "$FLOCK_AGENT_ID", "sessionId": "$FLOCK_SESSION_ID", "catalogId": "${catalogId}", "anotherAccount": true}. It is ${name}'s own new account, never the one already connected. Never delegate this to the Flock Assistant, and never pass it to ${name}'s Personal Assistant.`,
  `Its answer is ${app}'s own sign-in page in your window: drive it, and ask ${name}, by name, here in this chat (a group too), for the phone number their ${app} account is on, then for the code ${app} texts them. Flock connects it when the code goes in.`,
].join("\n");
const connectYes = (name: string, app: string, catalogId: string): string => [
  mcpSignIn(name, app, catalogId),
  `Once ${name} has signed in, call set_shopping_apps with signed_in { app: "${app}", person: "${name}", relation } beside the apps as before. Never read or import its orders here: the Meal Planner reads them itself in a background step.`,
].join("\n");
/** A joiner's own sign-in (their setup's connect step, owner 10 Dec): in the group, as the owner's own are, always a new account of
 *  theirs (even of an app the house already has: both accounts count for the pantry), kept as theirs by set_shopping_apps'
 *  signed_in alone: the house's main and fallback apps never change. */
export const JOINER_CONNECT_WHY = "their own account counts even when the family already has the app";
export function joinerConnectYes(name: string, app: string): string {
  const catalogId = connectorOf(app);
  const record = `Once ${name} has signed in, call set_shopping_apps with only signed_in { app: "${app}", person: "${name}" }: no main, fallback or connected. Never read or import its orders here: the Meal Planner reads them itself in a background step.`;
  if (!catalogId) return [`${app}: on a yes, connect ${name}'s own ${app} account at once, here in this chat with ${name}, in this same turn, without asking again.`, record].join("\n");
  return [`${app}: ${mcpSignIn(name, app, catalogId)}`, record].join("\n");
}

function connectOwnPart(step: Extract<Step, { do: "connect_own" }>, interview = false): string {
  const who = step.name || "the person you are talking to";
  const skillId = step.app ? connectorOf(step.app) : null;
  const plain = step.name && step.app && skillId ? connectYes(step.name, step.app, skillId) : CONNECT_YES;
  // During the setup questions the next question follows the yes (CONNECT_DURING_INTERVIEW); the orders are never read here.
  const yes = interview ? `${plain}\n${CONNECT_DURING_INTERVIEW}` : plain;
  if (step.replied) return [`${who} answered whether to connect their own grocery account. ${yes}`,
    "On a no (or \"use hers\", or not now), say nothing more about it. Never ask it again, and never ask anyone else in the family about it."].join("\n");
  return [
    step.asked
      ? `${who} was already asked whether to connect their own grocery account. Never ask it again yourself, and never ask anyone else in the family about it.`
      : `${toFindOut(step.question)} It fits after what they said is answered, once; whether to ask it now is yours to decide. When you ask it, call question_asked { id: "${step.question.id}" } in that same turn; then it is never asked again.`,
    "Pass their answer (a yes, a no, \"use hers\", or not now) to planner_tell first.",
    yes,
  ].join("\n");
}

/** Each planner_ tool is one of the app's operations, also reachable by its route when the tool is not there (a run where
 *  planner_plan was missing ended with no plan and the family told it was all set). */
export const OPS_ROUTE = "Each planner_X tool is the Meal Planner's operation X. When a planner_ tool is not there, send POST /api/apps/planner/ops/X with the same input as the JSON body.";
const planCall = (input: string) => `planner_plan ${input} (or POST /api/apps/planner/ops/plan with ${input} as the body)`;

/** The first plan is an action, and never said to be made before it is. */
export const FIRST_PLAN = `Everything the first plan needs is known. This is an action, not a question: call ${planCall("{}")} now, in this turn, without asking first. It answers the plan as facts, which they have not seen, and what to find out about it: answer from them as its facts_say says. Never say the plan is made or setup is done until it answers with the plan. If it fails, tell them the plan is coming shortly.`;

/** Nothing to do until they reply: never read as done. */
export const WAIT = "Waiting for their reply: setup is not finished. Never tell them it is done or that the plan is made. When they reply, pass their words to planner_tell { lines } and do what its focus says.";

const knownPart = (known: string[]): string => (known.length
  ? `Known so far (for you only, never read it back): ${known.slice(0, KNOWN_MAX).join("; ")}.`
  : "Nothing is saved yet.");

/** The next 1 to 3 questions, all of the first one's topic, so they merge into one natural question. */
export const nextQuestions = (gaps: Gap[]): Gap[] => gaps.filter((g) => g.topic === gaps[0]?.topic);

function askPart(gaps: Gap[], one?: string): string {
  const asks = nextQuestions(gaps);
  const why = [...new Set(asks.map((g) => g.why).filter(Boolean))].map((w) => ` Why: ${w}.`).join("");
  if (one) return `To find out next, as one question: ${one} (ids ${asks.map((g) => g.id).join(", ")}).${why}`;
  if (asks.length === 1) return `To find out next: ${asks[0].ask} (id ${asks[0].id}).${why}`;
  return ["To find out next, as one natural question short enough for one voice note:", ...asks.map((g, i) => `${i + 1}. ${g.ask} (id ${g.id})`), ...(why ? [why.trim()] : [])].join("\n");
}

/** The confirms after the rounds (spec "Confirms"): only these, "anything special?" among them, in one message, each asked once. */
function confirmPart(asks: OpenAsk[]): string {
  const line = (a: OpenAsk) => `${a.text} Why: ${a.why}.`;
  const list = asks.length === 1 ? `To find out, in one message: ${line(asks[0])}` : ["To find out, in one message:", ...asks.map((a, i) => `${i + 1}. ${line(a)}`)].join("\n");
  return [list,
    "Nothing else is asked in the message, and nothing said or saved is read back. An allergy, a health need or a fast needs their own clear answer: never take it as said.",
    "Their reply: planner_tell { lines }, with your own message that asked before it, then do what its focus says. Any reply closes these, also \"I already told you\". Never ask them again.",
  ].join("\n");
}

/** After the 3-day first plan (owner, 17 Dec): setup is complete and nothing is asked. Their answer to the plan (an OK, a change)
 *  still goes to planner_tell, which plans the rest of the week on an OK; anything else is ordinary chat. From the first plan on
 *  tell answers facts, never plan text (owner 19 Dec: "After the first plan is made, everything is dynamic"). */
export const AFTER_PLAN_FOCUS = [
  "The first plan is with them and setup is complete: there is nothing more to ask, and nothing to remind them of; whether the plan looks right came with it.",
  "When they answer the plan (an OK, or what to change) or say anything about food or the plan, pass it to planner_tell { lines } and answer from its facts in your own words, as its facts_say says: on an OK its facts say the rest of the week is planned and give the Week page link; say so and send the link, never the days one by one. Never call planner_plan for the rest of the week.",
  "Anything else is ordinary chat: help with it as you always do.",
].join("\n");

/** They asked to do the setup again: one message with what is saved, in a short outline, and one ask. Never "already saved". */
function reviewPart(known: string[]): string {
  return [
    "They asked to start the setup again, so you start it again; never tell them the setup is done or that nothing is needed.",
    known.length ? `What is saved: ${known.slice(0, KNOWN_MAX).join("; ")}. To find out: what of it is wrong, or missing. They can only say so when they see it, so give it as a short outline with the question.` : "Nothing is saved yet: say you are starting again.",
    "Their reply: planner_tell { lines }, then do what its focus says. Any reply closes this; whatever they correct replaces what it contradicts.",
  ].join("\n");
}

/** This turn's instruction for a step. */
function stepPart(step: Step | undefined, s: SetupStatus): string {
  switch (step?.do) {
    case "ask": return [askPart(s.gaps, step.ask), HOW_TO_ASK, AFTER_REPLY].join("\n\n");
    case "confirm": return step.late ? [s.stage === "asking" ? PAUSED : s.next ?? "", LATE_SPECIAL, confirmPart(step.asks), HOW_TO_ASK].filter(Boolean).join("\n\n") : [confirmPart(step.asks), HOW_TO_ASK, ...(s.stage === "asking" ? [PLAN_DURING_SETUP] : [])].join("\n\n");
    case "review": return [reviewPart(step.known), HOW_TO_ASK, AFTER_REPLY].join("\n\n");
    case "first_plan": return FIRST_PLAN;
    case "after_plan": return AFTER_PLAN_FOCUS;
    case "grocery_apps": return [s.groceryDue ? GROCERY_DUE : GROCERY_ASKED, connectRules(s.stage === "asking", true), HOW_TO_ASK].join("\n\n");
    case "connect_apps": return [`They order groceries on ${andList(step.apps.map((a) => step.names?.[a] ?? a))}, not connected yet.`, connectRules(s.stage === "asking"), HOW_TO_ASK].join("\n\n");
    case "connect_own": return connectOwnPart(step, s.stage === "asking");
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
  // act_now: the keeper wakes the Butler once to do it now, without waiting for the family: the first plan.
  return { done, focus, ...(s.step?.do === "first_plan" ? { act_now: true as const } : {}), usable: s.usable, ...(s.shareWith ? { share_with: s.shareWith } : {}) };
}

/** A joiner's own setup (core/joinerSetup.ts): one question, their grocery apps, asked of them by name in the group; the
 *  household's setup questions are never theirs. `name`: their name as Flock gave it in status's person. */
export function joinerFocus(step: JoinerStep, name: string | null): SetupFocus {
  const who = name || "the person who just joined";
  const head = [`Meal Planner setup for ${who}, who just joined the family. Only ${who} answers it: their own grocery apps, nothing about the household.`,
    "Never ask the household's Meal Planner questions (the meals, the food rules), never call planner_tell for this, never plan, and call set_shopping_apps only to record a sign-in of theirs (signed_in alone).",
    OPS_ROUTE].join("\n");
  if (step.step === "apps") return { done: false, focus: [head,
    `${toFindOut(joinerAppsQuestion(who))} Ask it once, in your own words.`,
  ].join("\n\n") };
  if (step.step === "connect") {
    const names = step.apps.map((a) => appName(a));
    return { done: false, focus: [head,
      `The Meal Planner would like to know from ${who}, by name: whether to connect their own ${andList(names)}, so their orders are read too (${JOINER_CONNECT_WHY}). Ask it once, in your own words; never again.`,
      `When ${who} answers (a yes, a no or not now), first call planner_joiner_apps { connect_offered: true }. A no or "later" ends it: nothing more about it.`,
      ...names.map((app) => joinerConnectYes(who, app)),
      `More than one yes: start them one at a time, the next once the one before is signed in or put off.`,
    ].join("\n\n") };
  }
  return { done: true, focus: `Meal Planner setup for ${who} is done. Ask ${who} nothing more about it.` };
}
