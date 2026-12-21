// The one rule on what the agent does with the planner's facts (owner, 21 Dec: "Apps should not force a content ever. The app or
// routine informs the agent and the agent should decide what/how to share something (if at all)."). Guidance only: nothing
// checks what the agent sends.
export const SHARE_RULE = "Whether to tell them, what and how is yours to decide: use your own words, or say nothing when there is no need. "
  + "When you do share a day's meals, include every meal of that day and every dish in it, a box and a dish made for one person too: "
  + "a dropped dish means someone goes without. An order placed or money spent is always worth telling them, even one they need do nothing "
  + "about: each item with its quantity, and the amount. Never change a name, a day, a quantity or a price.";
/** How the planner's own questions are given, wherever `open_questions` is. */
export const OPEN_QUESTIONS_SAY = "`open_questions`: what the Meal Planner would like to know (`find_out`, `why`), one at a time; ask it in your own words, and do `then` with the answer. "
  + "Beside another question or an open cart, word it so that a plain yes can mean only one of the two. ";
/** What a meal's `limits` and `notes` are, wherever meals are given. */
export const PLATE_NOTES_SAY = "a meal's `limits` are what someone at it must not have (an allergy, a health or religious rule, a diet): firm, so never drop or soften one when it matters to what you say; "
  + "its `notes` are for one person's plate: one that is not among the `limits` is a wish, and a wish that is the same every day (less oil) seldom needs saying";
