// What Flock's Butler reads each setup turn (agentInterface.setup.status; design 05 "Core and app boundary"): { done, focus,
// act_now? }. `focus` is the whole instruction for this turn in plain text, written here: Flock adds it as it is and never
// reads inside it. Built from the planner's own checklist (setupStatus.ts); pure, no model.
import type { Gap, OpenAsk, PendingPlan, SetupStatus, Step } from "./core/setup";
import { appName, GROCERY_ASK, REOFFER_ASK } from "./core/grocery";
import { JOINER_APPS_ASK, type JoinerStep } from "./core/joinerSetup";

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
export const PLAN_DURING_SETUP = "Setup ends only when this focus says so: you ask the Meal Planner's questions, and planning never takes their place. When they ask for a plan or for today's meals before then, call planner_plan { from, days } for just the days they asked for: its `view` answers them and its `ask` asks whether to go on with the questions. Send the view as it is and ask that, then wait for their answer.";

/** After a quick plan with the offer to go on: nothing is asked until they answer it. */
export const OFFERED = "The plan you sent them asks whether to go on with the setup questions. Ask nothing more until they answer: pass their reply to planner_tell { lines } and do what its focus says. Setup is not finished: never say it is.";

/** They said not now to the questions: none is asked, nothing is offered by you. */
export const PAUSED = [
  "The setup questions are paused: they said not now. Ask none of them, and never offer them yourself. Help with what they ask; food and plan messages still go to planner_tell { lines }.",
  "When they ask for a plan, call planner_plan { from, days } for the days they asked for: its `ask` offers the questions again: send its `view` as it is and ask that. When they say to go on with the questions, pass it to planner_tell and do what its focus says.",
  "Setup is not finished: never say it is.",
].join("\n");

/** What the Butler does with each reply while asking. */
export const AFTER_REPLY = [
  "After each reply: call planner_tell { lines } with their messages since your last call (each { id, text, who }; your own question before them too, who: your name, with butler: your name), word for word. \"Skip that\" or \"nothing to add\" goes there too.",
  "When planner_tell answers with a `view`, send it as it is, as its own message; ask its `ask` in your words; then do what its focus says (it carries the next step).",
  "Grocery apps they name now are only saved; connecting them is offered in its own step.",
  PLAN_DURING_SETUP,
].join("\n");

const andList = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

/** During the setup questions the connect offer is the interview's own step (owner, 9 Dec): a yes connects and its orders
 *  are read before who cooks is asked. */
export const CONNECT_DURING_INTERVIEW = "A yes connects now, in this turn; then read their past orders with import_order_history before the next question.";

/** Connecting the grocery apps: offered once, the setup's first step (owner, 9 Dec: before who cooks); one yes connects at once,
 *  here in this chat (spec 2026-11-29 A4: the yes the staging run sent to another person's chat was lost). Who orders is never
 *  asked. `interview`: offered during the setup questions, where the orders are read before the next question. */
export function connectRules(interview = false, reoffer = false): string {
  return [
    // The re-offer sends the planner's own words (REOFFER_ASK) only: no offer of the Butler's own besides (final review M2).
    ...(reoffer ? [] : ["Offer once, in one short question, to connect them so you can read past orders and fill the cart. Never offer it again. They may ignore the offer: then go on."]),
    "Pass their answer (a yes, a no, or not now) to planner_tell first.",
    ...(interview ? [CONNECT_DURING_INTERVIEW,
      "On that yes, connect it here in this chat with the person you are talking to, without asking again; then call set_shopping_apps with signed_in { app, person: their name, relation } beside the apps as before. A no or \"later\" goes to planner_tell and the next question follows."]
    : ["On a yes, connect it at once, here in this chat with the person you are talking to, in this same turn, without asking again; then call set_shopping_apps with signed_in { app, person: their name, relation } beside the apps as before. Once one is connected, never read or import its orders here: Flock reads them in a background step. Say one line (\"<App> is connected; I'm reading your past orders in the background\") and go on."]),
    "An app other than Zepto, Swiggy Instamart, Blinkit, BigBasket or Amazon is set up by the Flock Assistant: on their yes, have it set up that app and connect it, in this chat and this turn (say \"set up <app> and connect it\", naming the app only).",
    "set_shopping_apps' connected lists only the apps signed in to for this person in this chat, never apps the house already has.",
    "Never ask who orders the groceries.",
  ].join("\n");
}

/** The grocery question is the Meal Planner's own message (owner, 8 Dec: left to the Butler, it was never asked): the Butler
 *  never asks it too, so the family gets one question, not two. */
/** Until a tell shows the planner's question went out, every status read says to send it, word for word (a read never keeps it
 *  as asked: final review C1), and the keeper has the Butler act on it now (act_now). Once sent, it reaches planner_tell with
 *  the turn's lines (the Butler's own, or Flock's forward at the turn's end) and is kept as asked. */
export const GROCERY_SEND = `Send this question now, word for word, as its own message: "${GROCERY_ASK}" Nothing else in the message. Then pass it to planner_tell { lines, butler: your name } as your own line (who: your name), so it is kept as asked. When they answer, save the apps they name with set_shopping_apps first, then pass the reply to planner_tell; the offer to connect them follows.`;

/** The grocery question in a tell's own answer (its `ask`, grocery_apps; round 4: the planner no longer posts it): the Butler asks it
 *  in this turn, as worded; from then on it was asked (GROCERY_ASKED). */
export const GROCERY_IN_ANSWER = "Ask the grocery_apps question in this answer's `ask` now, in this turn, word for word, as its own message (a line with only --- between it and your words); it is kept as asked, so never ask it again after this, and ask nothing else about grocery apps. When they answer, save the apps they name with set_shopping_apps first, then pass the reply to planner_tell; the offer to connect them follows.";

/** After a confirmed send: it was asked, and is never asked again (final review I1). */
export const GROCERY_ASKED = "The Meal Planner has already asked them which apps they order groceries on: never ask it again, and ask nothing else about grocery apps. When they answer, save the apps they name with set_shopping_apps first, then pass the reply to planner_tell; the offer to connect them follows.";

/** Each planning adult connects their own account (owner, 8 Dec), asked once in code's words: the spouse by the planner's own
 *  routine message in its chat (owner, 9 Dec), anyone else by the Butler in the tell whose focus asks it. */
const CONNECT_YES = "On a yes, connect it at once, here in this chat with them, in this same turn, without asking again; then call set_shopping_apps with signed_in { app, person: their name, relation } beside the apps as before. Once connected, never read or import its orders here: Flock reads them in a background step. Say one line (\"<App> is connected; I'm reading your past orders in the background\") and go on.";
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
  `Once ${name} has signed in, call set_shopping_apps with signed_in { app: "${app}", person: "${name}", relation } beside the apps as before. Never read or import its orders here: Flock reads them in a background step.`,
].join("\n");
/** A joiner's own sign-in (their setup's connect step, owner 10 Dec): in the group, as the owner's own are, always a new account of
 *  theirs (even of an app the house already has: both accounts count for the pantry), kept as theirs by set_shopping_apps'
 *  signed_in alone: the house's main and fallback apps never change. */
export const JOINER_CONNECT_WHY = "their own account counts even when the family already has the app";
export function joinerConnectYes(name: string, app: string): string {
  const catalogId = connectorOf(app);
  const record = `Once ${name} has signed in, call set_shopping_apps with only signed_in { app: "${app}", person: "${name}" }: no main, fallback or connected. Never read or import its orders here: Flock reads them in a background step.`;
  if (!catalogId) return [`${app}: on a yes, connect ${name}'s own ${app} account at once, here in this chat with ${name}, in this same turn, without asking again.`, record].join("\n");
  return [`${app}: ${mcpSignIn(name, app, catalogId)}`, record].join("\n");
}

function connectOwnPart(step: Extract<Step, { do: "connect_own" }>, interview = false): string {
  const who = step.name || "the person you are talking to";
  const skillId = step.app ? connectorOf(step.app) : null;
  const plain = step.name && step.app && skillId ? connectYes(step.name, step.app, skillId) : CONNECT_YES;
  // During the setup questions the orders are read before the next question (CONNECT_DURING_INTERVIEW), never left to Flock.
  const yes = interview ? `${plain.replace(/,? ?(Once connected, n|N)ever read or import its orders here: Flock reads them in a background step\.( Say one line \("<App> is connected; I'm reading your past orders in the background"\) and go on\.)?/g, "").trim()}\n${CONNECT_DURING_INTERVIEW}` : plain;
  if (step.replied) return [`${who} answered whether to connect their own grocery account. ${yes}`,
    "On a no (or \"use hers\", or not now), say nothing more about it. Never ask it again, and never ask anyone else in the family about it."].join("\n");
  return [
    step.asked
      ? `${who} has been asked whether to connect their own grocery account. Never ask it again yourself, and never ask anyone else in the family about it.`
      : `Ask it once, as worded: "${step.ask}" Ask no one else in the family about it.`,
    "Pass their answer (a yes, a no, \"use hers\", or not now) to planner_tell first.",
    yes,
  ].join("\n");
}

export const SEND_PLAN_RULE = "send its `view` as it is, only to the people in send_to, then ask its `ask` (whether the plan looks right) in one short line of your own, and nothing else";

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

/** The plan's feedback turn: a plan they may not have seen is sent again first; one seen already ends with its own short ask
 *  (does it look right, the rest of the week follows), so nothing more is asked. The rest of the setup week is planned by
 *  planner_tell once they OK or change it (cycle.ts), never by a plan call. */
function feedbackPart(pending: PendingPlan | undefined): string {
  const next = "Send what they say (an OK or what to swap, in one message or several) to planner_tell { lines } and send its `view` as it is: once they OK or change the plan, that view carries the rest of the week. Then do what its focus says.";
  if (pending && !pending.shown) return `The plan may not have reached them yet. Call ${planCall("{}")} now: it answers that plan again with its ask; ${SEND_PLAN_RULE}. Plan nothing further until they answer.\n${next}`;
  return `The plan is with them, and you already asked whether it looks right: ask nothing more about it. ${next} Never call planner_plan for the rest of the week.`;
}

/** The rest of the setup week is planned by planner_tell itself once they OK or change the plan: never a plan call of its own. */
export const REST_BY_TELL = "They are answering the first plan; the rest of the week comes with planner_tell, once they OK it. Send what they say next to planner_tell { lines } and send its `view` as it is. Never call planner_plan for the rest of the week.";

/** They asked to do the setup again: one message with what is saved, in a short outline, and one ask. Never "already saved". */
function reviewPart(known: string[]): string {
  return [
    "They asked to start the setup again, so you start it again; never tell them the setup is done or that nothing is needed.",
    known.length ? `Send one message: a short outline of what is saved, as plain lines (${known.slice(0, KNOWN_MAX).join("; ")}), then ask: "What's wrong or missing?"` : "Send one message that you are starting again, and ask: \"What's wrong or missing?\"",
    "Their reply: planner_tell { lines }, then do what its focus says. Any reply closes this; whatever they correct replaces what it contradicts.",
  ].join("\n");
}

/** This turn's instruction for a step. */
function stepPart(step: Step | undefined, s: SetupStatus): string {
  switch (step?.do) {
    case "ask": return [askPart(s.gaps, step.ask), HOW_TO_ASK, AFTER_REPLY].join("\n\n");
    case "confirm": return [confirmPart(step.asks), HOW_TO_ASK, ...(s.stage === "asking" ? [PLAN_DURING_SETUP] : [])].join("\n\n");
    case "review": return [reviewPart(step.known), HOW_TO_ASK, AFTER_REPLY].join("\n\n");
    case "first_plan": return FIRST_PLAN;
    case "ask_feedback": return [feedbackPart(step.pending), HOW_TO_ASK].join("\n\n");
    case "plan_rest": return [REST_BY_TELL, HOW_TO_ASK].join("\n\n");
    case "grocery_apps": return [s.groceryAsk ? GROCERY_SEND : GROCERY_ASKED,
      `In the turn they name them, once saved, offer to connect them:\n${connectRules(s.stage === "asking")}`, HOW_TO_ASK].join("\n\n");
    case "connect_apps": if (s.reoffer) return [`The first plan is made and no grocery app is connected. Send this now, word for word, as its own message: "${REOFFER_ASK}" Nothing else in the message. Then pass it to planner_tell { lines, butler: your name } as your own line (who: your name), so it is kept as sent. A yes connects it here in this chat (${andList(step.apps.map((a) => appName(a, step.names)))}); a later or no is final, never offer it again.`, connectRules(s.stage === "asking", true), HOW_TO_ASK].join("\n\n");
      return [`They order groceries on ${andList(step.apps.map((a) => step.names?.[a] ?? a))}, not connected yet.`, connectRules(s.stage === "asking"), HOW_TO_ASK].join("\n\n");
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
  // act_now: the keeper wakes the Butler once to do it now, without waiting for the family: the first plan, and the planner's
  // own grocery question and the re-offer, each until a tell shows it went (final review C1).
  return { done, focus, ...(s.step?.do === "first_plan" || s.groceryAsk || s.reoffer ? { act_now: true as const } : {}), usable: s.usable, ...(s.shareWith ? { share_with: s.shareWith } : {}) };
}

/** A joiner's own setup (core/joinerSetup.ts): one question, their grocery apps, asked of them by name in the group; the
 *  household's setup questions are never theirs. `name`: their name as Flock gave it in status's person. */
export function joinerFocus(step: JoinerStep, name: string | null): SetupFocus {
  const who = name || "the person who just joined";
  const head = [`Meal Planner setup for ${who}, who just joined the family. Only ${who} answers it: their own grocery apps, nothing about the household.`,
    "Never ask the household's Meal Planner questions (who cooks, the meals, the food rules), never call planner_tell for this, never plan, and call set_shopping_apps only to record a sign-in of theirs (signed_in alone).",
    OPS_ROUTE].join("\n");
  if (step.step === "apps") return { done: false, focus: [head,
    `Ask ${who}, by name, this question word for word as its own message: "${JOINER_APPS_ASK}"`,
    `When ${who} answers, call planner_joiner_apps { apps } with the apps they named (by name), or [] for none, "I don't order the groceries" or a skip. Naming them only saves them: start no sign-in. Then call planner_status and do what it says.`,
  ].join("\n\n") };
  if (step.step === "connect") {
    const names = step.apps.map((a) => appName(a));
    return { done: false, focus: [head,
      `Offer ${who} once, in one short question, to connect their own ${andList(names)} so the planner reads their orders too (${JOINER_CONNECT_WHY}). Never offer it again.`,
      `When ${who} answers (a yes, a no or not now), first call planner_joiner_apps { connect_offered: true }. A no or "later" ends it: say one short line and nothing more about it.`,
      ...names.map((app) => joinerConnectYes(who, app)),
      `More than one yes: start them one at a time, the next once the one before is signed in or put off.`,
    ].join("\n\n") };
  }
  return { done: true, focus: `Meal Planner setup for ${who} is done. Ask ${who} nothing more about it.` };
}
