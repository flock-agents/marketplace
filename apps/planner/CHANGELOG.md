# Changelog

## 5.9.3-beta.1

- `get_plan` and `get_cart` say that they only look something up (`lookup` in `flock.app.json`), so Flock can look by itself and a routine with nothing to say doesn't wake its agent. An older Flock ignores it.

## 5.9.2

- The first plan has breakfast, lunch and dinner, except a meal the family left out, does not eat or eats out. A family that asks for one meal only ("planning dinner meals") gets that one. Before, a meal the setup did not read as theirs was never planned.
- A wish for something at a meal the family does not have adds that meal: "I want something light for evening snack" is an evening snack every day for that person, "for us" is for everyone, "a light snack today" is today only, "no evening snack" adds nothing. `tell` only saves it and lists it in `added` with the days to plan; `update_plan` then plans it, and nothing else. A meal saved for one day that they now want every day is every day. A meal left out at the start comes back the same way.

## 5.9.1

- Shorter tool descriptions: what an operation takes is said by its input alone, and the fields of an answer are not listed when the answer shows them. No operation, input or rule changed. Needs Flock 0.37.2 or later, which lists each operation's input for an agent that does not have it as a tool.
- Paying for a grocery cart: after the yes the agent finishes the payment itself, and asks in the chat when it is stuck instead of handing over the page.

## 5.9.0

- A shop's past orders are read the way the shop's own connector says: with its functions or tools when it has them, else on its website, with the pages it names and what to do when one is missing. Before, BigBasket, Blinkit and Amazon were read by the "Grocery shop" skill, which does not know them.
- A read that could not be done is no longer kept as "no orders". A missing page, an expired sign-in or an error is reported with `orders_page { failed }`: the read is `stopped` with its reason and is tried again before the next morning message. Only the shop itself saying there are none ends a read with no orders. Reads already kept as done with no orders are read again the same way, 3 months back.
- One order or page that cannot be read no longer holds up the rest: the other orders are imported, how far the shop is read stays before the one left out, and that one is tried again the next day; failing then too, it is passed. An order already in the planner is not opened again.
- A later page that could not be read is tried once more at once, and that job is told why the first one failed; not when the first one says a second try cannot help (`retry: false`, a shop that is signed out).
- A page with only cancelled orders no longer ends the list, and a shop not read for over 90 days is read again from 90 days back. A read still takes 10 pages at most: orders beyond them are not read.

## 5.9.0-beta.1

- The Week page shows next week again: a "Next week" button opens Monday to Sunday of next week, "This week" goes back, and a Plates page opened from next week returns to it.
- A meal can be left out of the plan for any reason. "Not planned" is the only state ("Ordered in", "Eating out" and the rest are now its note, a few words of why), set on the Week page or by telling the Butler. The mark plans nothing and works for any day ahead, planned yet or not; the meal's dishes come off, and come back when it is planned again. One with no dishes to bring back is planned straight away.
- Two new Butler tools: `skip_meals { from, to?, weekdays?, meals?, reason?, undo? }` for meals not to plan (one day, a stretch, or a weekday from now on), and `set_eating { who, eating, from, to?, meals? }` for one person home for, or away from, meals on some dates (a child on holiday who has lunch at home).
- The daily and weekly runs fill only the meals with nothing planned, on days that are partly planned too, and leave meals marked not planned alone.

## 5.8.0
- Release of the betas below as a plain version. Needs Flock 0.35.1 or later.

## 5.8.0-beta.17

- Ingredient numbers come from two bundled tables only: USDA FoodData Central (public domain) and the UK's CoFID 2021 (McCance and Widdowson's Composition of Foods Integrated Dataset, Open Government Licence v3.0), which holds the Indian foods a UK kitchen buys (paneer, the dals, chapati flour, gram flour). The IFCT 2017 and Indian Nutrient Databank table is gone, with every value and name taken from it (IFCT's copyright forbids electronic reproduction for a product; the INDB repository carries no licence). Indian kitchen words ("toor dal", "besan", "atta", "jeera", "dahi") still find their food, through the app's own short list of other names. The catalog's numbers were built again from the two tables: recipe dishes from their recipes, the other dishes' ingredients picked again (a few mis-picks set by hand: bread is white bread, goat is lamb, pointed gourd is parwal); paneer dishes rise (CoFID's paneer is 328 kcal and 26 g protein per 100 g) and dal fibre rises (USDA's whole-seed fibre stands in where CoFID gives none).

## 5.8.0-beta.16

- The Week page is stage's week list again, always for today and the next six days (both weeks read when the range crosses a Monday; no week stepper): Today and Tomorrow big, later days compact, empty days folded, a meal opening in place to edit. Today's meals already over by the viewer's clock (Breakfast after 10 am, Lunch and the Snack box after 2 pm, Dinner after 8 pm) are greyed. With nutrition on, a Plates row under each day's meals (the people's names, a chevron) opens that day's Plates page (`#/plates?date=…`, "‹ Week" back): the per-person view as before (Menu and a tab per person, the numbers card, the drawn plate per meal, portion steppers, the add sheet), without the day strip; every meal of the day shows there, those already over too (only the Week page greys them).

## 5.8.0-beta.15

- search_meal_options offers up to 6 dishes, at most 2 per meal, richest in the nutrient first (lightest for an at-most limit, as found with no target); the find call names about 3 dishes for each meal asked (live 33: 3 dishes, one per meal, and the plan put the one new breakfast at 4 breakfasts).

## 5.8.0-beta.14

- The first time the planner's answer says a person's target is short (never said before), facts_say tells the Butler to call search_meal_options for that person and need now, offer its dishes in the same reply, and on a yes keep them and update that person's planned meals ahead (live 32 t4, t5: told "not reachable", the Butler never searched). Nothing when the shortfall was said before, or when it already searched for that person this turn.

## 5.8.0-beta.13

- New Butler tool search_meal_options { who, need, meals? }: a web search and one model call name new dishes for a need; code drops any a saved rule keeps off the people it is for, works out their numbers from the ingredient path and answers the top 3 (richest for an at-least target, lightest for an at-most one). It saves nothing; on a yes, `keep` makes the chosen ones the family's own dishes and the Butler calls update_plan.

## 5.8.0-beta.12

- The plan prompt drops the weekly spread line and the pairing line (replay 32: a person's own meal habits held in every run without them; dishes repeat more).

## 5.8.0-beta.11

- The plan prompt tells a one-off from a lasting ask: a one-off request for some people changes only their plates, while a lasting need, wish, liking or target (also when a request repeats it) shapes the shared dishes, cooked once and one the rest of the household would enjoy too.

## 5.8.0-beta.10

- The Butler is told in planner_tell, planner_update_plan and planner_plan themselves that a wish or target for how someone eats changes their planned meals ahead (update_plan over every planned day ahead for a daily target, never a week replan), and never to say meals changed unless update_plan changed them. The plan prompt puts a person's own habit or wish for a meal before a complete plate, what a dish is eaten with and variety, and a request for some people changes only their plates.

## 5.8.0-beta.9

- The planner plans with GPT-6.2 Sol (the best tier, medium thinking) on a prompt rewritten from first principles, with a weekly spread line (no dish more than twice in a week unless the family asks) and a pairing line (each dish with what it is eaten with). Nothing scores, revises or finds dishes for its plan any more: the plan goes out as planned, and code's findings on it go to the log only. update_plan no longer offers found dishes, and planner_tell no longer takes keep_dishes.

## 5.8.0-beta.8

- A lasting wish about how much someone eats is already in their portions, so planning their meal again keeps those portions; a portion moves a small step only for what the request asks or for a target they are over (no more trimming the same soup on every replan).

## 5.8.0-beta.7

- The Butler now tells the planner what to do in its own plain words (who, which meals, what to change), keeping the family's words for what they named. Asked to change a meal with no dish named, it asks for a different dish there, so a change is never only a portion trim.

## 5.8.0-beta.6

- update_plan offers at most 3 of the dishes it found and did not use: for someone's target the scorer failed, the 3 richest in that nutrient per serving (for a limit only, the 3 lightest in it); otherwise the first 3 found. Every found dish is still kept in the dish book.

## 5.8.0-beta.5

- When the scorer fails a plan because the options ran out, it says what dishes are missing; the planner then finds about 8 to 12 dishes that fit the family, before its one revise. Their numbers are read (the catalog first), any a hard rule keeps off are left out, and the rest are kept in the dish book as suggestions. The revise may use them. The dishes it did not use are listed in update_plan's answer with their numbers; the Butler offers them once, and a yes keeps them as the family's own (planner_tell keep_dishes).
- A target still short is counted over every planned day ahead, not only the days a change touched (live 28: "short on all 5 days" when all 9 were short). A change that does not move it says nothing new.
- The scorer: a meal the family asked to change gets a different dish, so a portion trim alone does not pass (live 28 t9). A side put on every plate for the request is cooked once for all, and is no fault (live 28 t3: curd on every dinner plate).
- A dish the numbers read does not know gets one web search for its recipe, by its name only, and is read again with what was found.

## 5.8.0-beta.4

- The plan prompt: what the family asks for in a request is made also past the week's new dishes; that count limits only what the planner chooses itself.
- A failing ask sends every meal the request named back to the revise, not only the meals the scorer listed (live 27: "a protein-rich dish or snack every day" could change only the dinners). Other failing items keep their meals.
- The Butler's skill: a liking alone is only saved, with nothing offered for it; a meal named with no dish goes straight to update_plan, never "what instead"; a target still short is said once in the chat, after that only when asked.

## 5.8.0-beta.3

- The Butler's skill: how someone should eat (a target, eating lighter, more or less of something) is saved when it lasts and then also changes the meals already planned, through update_plan; a liking alone is only saved. An answer to the Butler's own offer to change meals is a request to change them. A target still short is said once, when new.

## 5.8.0-beta.2

- A change's first plan is again given each meal's portions now, as the revise is, so "eat a bit lighter" can trim a portion on the first try. `left_out` after a revise is only the revise's, never the first plan's.

## 5.8.0-beta.1

The chat path after the setup is simpler (design: docs/specs/2026-12-21-simple-chat-path-design.md). The Butler picks one of three tools for each message, and nothing in the app reads its chat lines after the setup.

- `planner_tell` now only saves what lasts: the family's words say always, every day, daily, never or from now on. The Butler sends who it is for, the meals it is about, what it is and its kind: a wish, always, never, or a daily target. The app saves it exactly as sent and changes no meal. The answer lists any planned meals that a hard rule saved now goes against, as information only. To drop something saved, the Butler sends `remove` with its id from `get_plan`. During the setup, tell still reads the family's messages as before.
- `planner_update_plan` takes the family's request in their words and the dated meals it names, and changes only those meals. A request no longer arrives as a plan_update from tell. The app no longer adds meals to a change: not ones a new rule breaks, and not ones it reads out of the words.
- The new `planner_get_plan` is read only. It answers a question about the plan with the planned meals, each tracked person's day totals, and every saved rule, wish and target with its id.
- The plan is scored once. When something fails, the failing meals it was given are revised once, and that revise goes out without a second scoring. The second revise round and the keep-the-better-round rule are gone.
- A hard rule code finds broken on a plate is now a strong note for the scorer, not an automatic fail.
- What the planner left out reaches the Butler as `left_out`, in the planner's own words, with code's day totals where it names a person, a nutrient and a meal. The old `in_the_way` choices and the "all together" line are gone.
- The planner prompt no longer has the rule for where a liked dish goes when no meal is named, or the "every meal only when they say every day" rule. The planner is given only the meals to change.
- Evals and replay scripts use the new shapes. A line that names meals goes to update_plan with them, and the revise-rounds setting is gone.

## 5.7.0-beta.31

- The Butler now hands update_plan every meal a change names, one per date and meal, and the Meal Planner changes only those. The app no longer reads a weekday and meal out of the change's words itself. A change that names no dish goes on as it is and the Meal Planner picks the dish; a day named with no date is the next one ahead, and the Butler no longer asks which one or what instead.
- What stands in the way of a target still short is now a fact for the Butler to put in its own words: the app no longer tells it to offer these as choices. Each change's "about X–Y g a day" now counts only the days that change alters, and with more than one change there is one more line with the day totals when all of them are made together.
- In a change, a plate nobody asked about stays as it is unless a hard rule breaks on it, and the check no longer fails such a plate for a saved wish.
- When the check finds that meals the request named were left out, it can now name them even if they were not checked, and the next try fixes them.
- A try with as many problems as the kept plan is now kept when it fixes one the kept plan had; only when it fixes none does the higher quality decide.
- Evals: update_plan is called with the change and the meals it names, as the Butler does, and the nutrition plan and like evals read the answer's facts.

## 5.7.0-beta.30

- A one-time ask no longer changes a saved need; only lasting words (every day, always, daily, from now on) change what a saved need says.

## 5.7.0-beta.29

- A dish the family asks for is no longer read as a nutrition wish (a lasting "more protein" style need), whatever it is rich in.

## 5.7.0-beta.28

- A dish asked for at a meal is no longer read as that person's usual dish (a lasting rule): a usual dish needs words that say it is usual. A meal named with no day, or days and dates the family names (even every day planned), changes those meals this time only; only the words every day, always or daily make it lasting.

## 5.7.0-beta.27

- The Meal Planner's reading of which planned meals a message changes is now one ordered list: a meal named with no day is the next one only; days or a span they name are those meals; every day, always or daily is each such meal, lasting; a stay or fast is each meal it falls on; a complaint is each meal that holds it. The old text said this three times with hooks that sent a plain "X at dinner" to every dinner.

## 5.7.0-beta.26

- Whether a change is lasting is now only the Meal Planner's reading of the family's words: code no longer holds back a rule it read, and no longer asks "Just this Saturday, or every Saturday?" (or "every time the dish is made?") by itself. A lasting rule is saved only when the family says so (every day, always, daily, never, from now on); a plain ask changes this week's meal and saves nothing. The reading's own lines that told it to write a rule for code to hold back and ask about are reworded.

## 5.7.0-beta.25

- A dish asked for at a meal without saying every day, always or daily is for the next such meal only, one meal, and nothing lasting is saved for it. With those words it goes on every such meal and is saved. This replaces beta.24's "a couple of meals" in the reading, the planner and the check. A daily number target is unchanged: its choices stay varied dishes over the short days, and a picked choice lands where it says.

## 5.7.0-beta.24

- A dish the family asks for goes on every such meal only when they say every day, always or daily. Otherwise it goes on the meals they named, or on a couple of meals in the week. This now holds from the first reading of their message, not only in the planner and the check.
- The choices offered for a target still short are varied dishes spread over the short days, never one dish on every meal. A pick of a choice is written in the choice's own words, every day only when the choice says so. The check no longer holds a target's pick to every short day.

## 5.7.0-beta.23

- A dish the family asks to add, not to reach a daily target and without saying they want it every time, now goes on a couple of meals in the plan, as variety allows, not on every meal. The check no longer fails such a change for not being on every meal; it does only when the family asked for it every time.
- A daily target is meant to be met every day: a choice the planner offers for a short target covers every short day, and may use a few different dishes across those days for variety. The check judges a change made for a target against those days.

## 5.7.0-beta.22

- The Meal Planner's reading of a message now only says whether the plan needs a change; it no longer suggests the change's words or meals. The Butler writes the whole change itself. Meals a newly saved hard rule breaks are still planned again.
- When a daily target stays short, the planner itself now says which of the family's rules is in the way and the change it would make if allowed: who, which meals on which days, the dish, and what it replaces. These are offered as choices with the day totals they would reach; the separate model call that wrote them is gone. A plain question about the numbers gives the numbers and the shortfall only, with no new choices.

## 5.7.0-beta.21

- The Butler now writes the whole change itself when it asks the Meal Planner to update the plan: who it is for, which meals, and what it adds or replaces, in the family's words where it can. What the Meal Planner's reading of the message suggests is only a hint, no longer passed on word for word.

## 5.7.0-beta.20

- The Meal Planner now works out which planned meals a request is about (just one meal, one day, one person's plates, or every meal with that dish) from what the family said and what the Butler said just before, and a dish asked for instead of another is a swap, never both. The narrower rules added in beta.19 are gone.

## 5.7.0-beta.19

- When the family picks a choice that puts one dish in place of another, the Meal Planner now changes every planned meal where that person has the replaced dish, not just one, and a saved rule that holds the dish changes only that dish, keeping the rest of the family's words.

## 5.7.0-beta.18

- When the family picks one of the choices the Butler showed (by its number or a few of its words), the Butler now passes its whole message on with their answer, so the Meal Planner reads the full choice they picked, including what it replaces.

## 5.7.0-beta.17

- When the family picks a dish in place of another, the new dish now replaces that one on the plate. The old dish comes off; the new one is no longer added on top of it.

## 5.7.0-beta.16

- When a review round fixes a meal the change touched, it now sees what that meal was before the request and may put it back exactly as it was. What the family asked is then kept for a later plan instead of being forced in as a new dish nobody asked for.

## 5.7.0-beta.15

- A review round that fails as many checks as the plan it would replace is kept only when its meals score strictly higher overall. Fewer failing checks still wins; more never does.
- The variety check now gets a plain count from the plan's own days: each dish that comes at the same meal more than once, with its days ("Stew: 4 dinners (Thu, Sat, Mon, Wed)"). The checker still judges variety itself.

## 5.7.0-beta.14

Took out the checking machinery added in the last few fix rounds. The checker's instructions now carry those rules.

- Took out code's repeat counting: the repeat lists, the staple test, the variety verdicts carried between rounds, the list of meals variety may name, and the extra whole-week variety round on a new plan. The checker now sees the plan once, day by day, with the family's recent days, and judges variety itself. A repeat it blames on a meal outside this run is ignored.
- Took out the tie rule and the quality tie-break: a review round is kept only when it has fewer failing checks than the plan it would replace.
- Took out the target add-ons: carried target verdicts, the days code sent back for a target, the rule limiting what a target may ask to change, and the per-day wish line. A target still shows each day's numbers (before and now on a change), and the checker judges it.
- Took out planning again when the change asked for was not made. A failing ask that names a meal in this run sends that meal back like any other check; one that names none ends the run as not done.
- The next review round is told, in plain text, which checks failed in the round just dropped, with the checker's reasons. A meal keeps its verdict only when the round left it exactly as it was.
- "Plan next week" now fills only the days with no plan yet. "Redo the week" still plans the week again, keeping its locked meals; the Butler now asks for that only when the family asks to redo days already planned.
- What is in the way of a target: the answer may now name the person or the nutrient in words. Before, every answer that did was dropped, so the family never got the choices. The question also lists the ids and nutrients it may answer. When there are no choices, the Butler says the plan can't reach the target and offers nothing of its own. A "yes" to an offer the Butler made up saves nothing.
- "Change Tuesday dinner" is the planner's pick: it no longer comes back asking what instead or for how long.
- A shortfall already said is not said again when a day moves closer to the target. Only a new low on an "at least" target, or a new high on an "at most" one, is new.

## 5.7.0-beta.13

Fixes from the fourth rounds eval and its judges.

- A wish about a nutrient ("eat a bit lighter") is now checked day by day against the plan before the change, not only by the week's average. A change that undoes most of the wish on one day is an objection, even if the week's average still looks fine.
- A dish added for one person's like goes at a meal where the family eats that kind of dish, and takes the place of a dish of the same kind on the plate. Two bases (or two mains) stacked on one plate is an objection. A dish one person likes is still made for everyone unless someone strongly dislikes it. The planner is told the same.
- On a new plan, variety is always checked by the checker, never passed by code, and over the whole week in every review round. The checker sees the week as a grid of days and meals, so a cycle of the same two or three meals shows, and any meal of a repeat it names may be changed. Changes to an existing plan still check only the repeats the change brought.
- Daily targets: for an "at most" target, a day under the limit or lower than before is never a miss. For a target the family aims at ("about 1800 calories"), days far under count as well as days far over. The checker sees the family's own words for each target.
- A failing target's "what to change" names only meals that are sent back for fixing, and the meals the checker names for a target are sent back along with the days over the limit.
- A meal scored at the bar (2 of 4) passes; below 2 fails. Before, some meals at 2 were marked failing.
- The checker's own pass or fail for a meal always decides. The checker is told a meal fails only below 2, and a broken hard rule always fails at 0. If its score and its pass or fail disagree, its pass or fail is kept and a warning is logged.
- A meal set on the Week page can now be changed by naming it in chat ("Change Tuesday dinner"). A re-plan that does not name it still leaves it as the family set it. Past meals stay as they are.

## 5.7.0-beta.12

Fixes from live run 15.

- A new or changed daily number target ("80 g a day") now re-plans, like a new like. The plan spreads it over the day within the family's rules and never raises a portion for it. If the target is still short after the review rounds, the answer says so once and lists what is in the way as choices. Nothing changes until the family picks one.
- What is in the way now always has something to offer: it also sees each person's share of the family's portions and the portions the family set for them, as well as their wishes and how each meal usually goes.
- "Change Tuesday dinner" on a dinner set on the Week page now passes that dinner on, and the answer says it stays as the family set it. Before, it went as no meal at all and nothing changed. An update that comes with no meals but whose words name a weekday and a meal plans that meal.
- The Butler no longer asks "what instead" when a change names no dish. It sends the change straight on and the Meal Planner picks.
- In the meal editor, taking a dish off and adding one in the same edit is a swap: the added dish goes only onto the plates that had the removed dish. A plate whose only dish was removed now gets just the added dish, not every other dish of the meal. Undoing it the same way puts that person's dish back.
- A shortfall already said is not said again when a later answer shows a day inside the weeks already said. The Butler is told not to repeat a shortfall said before.
- A meal's facts list each person's plate when the plates differ, with shared dishes marked as shared. The Butler answers for everyone eating unless asked about one person.
- A question about someone's numbers on a day ("how much protein did Ekta get today") is read as a question about that day's meals, so the answer carries that day's whole-day numbers.

## 5.7.0-beta.11

The last dead ends in the plan loop, from the third rounds eval and its judges.

- When the change asked fails, the plan call runs again with the change and the checker's reason, once in a run, whether or not the checker named a meal. The meals it named are among the ones the plan may change. A change that failed in a dropped round counts too.
- Anyone whose numbers are tracked can have their portion changed at a meal that may change, not only people with a target or a wish about how much they eat.
- In a revise, variety only fails repeats that involve a meal the revise changed. Repeats among meals it left alone belong to the kept plan and keep its verdict. Variety only sends back meals of the repeat it names.
- When two rounds fail the same number of checks, the new round is kept if it fixed one of the old round's failing checks and added no new failing rule or target. If a target fails in both, the round closer to the target is kept. Otherwise the better score wins, then the old plan.
- A failing target sends back every meal that may change on each day over the limit, or lowered noticeably, worked out again from the kept plan each round.
- A target keeps its verdict while its day numbers do not change, like an unchanged meal does.
- The checker judges a pairing by how the family's own cuisine serves that dish, the same way for every cuisine. A stated limit fails when it is passed by more than about 5% on two or more days, or about 10% on any day. Less than that is minor.

## 5.7.0-beta.10

Fixes to the planner and the revise loop, from the second rounds eval and its judges.

- A revise round learns from the rounds before it. When a round is dropped, the next revise or plan-again is told what that round changed, which checks it made fail and why. Two rounds never get the same prompt after a drop.
- A meal that has not changed keeps its verdict for the rest of the run. Only the meals that changed, the change asked, variety and the targets are checked again. Rounds are compared on the same verdicts, so a different answer about an unchanged meal can no longer drop a better round.
- Targets are checked day by day. Each day shows its number against the target, and, on a change or a revise, before and now. A day over a stated limit by more than a little fails. A day this change took about a tenth of the target further away fails. A new plan's first version is checked against the target itself, not against itself. Being short of a minimum the family was told is out of reach does not fail. The old average rule is now one fact among the others.
- A revise and a plan-again are told each person's target days, and that a fix may not lower a day or push one over a limit. The checker's "what to change" follows the same rule.
- A first plan rotates each meal through its options about as much as the family's own recent weeks do. A two-option cycle only comes when their own weeks show one.
- In a change, variety only fails repeats the change brought or made worse. Repeats that were there before are background. A meal changed because variety, a target or the meal's own check asked for it is never counted against the change asked.
- A like may be left out only when the planner says which rule or target every meal it could go in would break. The checker judges that reason. A dish added to a plate takes the place of part of it, so the plate stays about that person's usual size.
- A light meal is smaller and simpler, but still a full meal of the family's usual kind. A simple staple with a lentil dish is fine on its own.
- A like counts as placed only when its dish is on a changed meal. Otherwise it is saved for the next plan, whatever else changed.
- When the change asked was not made, the plan call runs again at most once in a run. If it is still not made, the answer says it could not be fitted.
- The evals no longer print the old decision-call counts.

## 5.7.0-beta.9

Fixes from the second code review.

- A hard rule saved now is checked against the plan ahead straight away. A meal that breaks it is planned again, with the family's own words as the change, even when the read said no re-plan. A re-plan with no change words uses the family's own lines.
- When the scorer says the change asked was not made and names no meal, the plan call runs again with the scorer's reason, instead of a revise of every meal. If it still cannot be done and no meal changed, the answer says it could not be fitted, never that the plan already fits.
- A change only revises the meals that change touched. The scorer sees the rest of the plan for variety and context, but cannot rewrite those meals. A fresh plan still checks every meal.
- A failed plan update now says "ask me again in a few minutes". It no longer promises a retry that nothing makes.
- Plate notes stay, such as "no rice" or "less spicy". The examples no longer suggest a portion as a note, and the change summary says a note changes no amount.
- A leftovers meal counts as a part day, never a silent 0, in every day total: the gaps, the nutrition facts, the days checked and the target notes.
- What tell kept (needs saved, likes, what was kept) now travels inside `plan_update`. The planner holds nothing between tell and update_plan. The Butler passes `plan_update` exactly as it is, every field.
- "What stands in the way" of a target only offers soft wishes and the routine's own words. It never offers a hard rule, and it drops any change whose plate would break one.
- Nutrition facts are whole-day totals for each date listed, even when the question was about one meal.
- A like that fits no meal is saved for the next plan, even when another meal changed for something else.
- A meal the family named that cannot change (past, or set on the Week page) gets a fact saying why.
- No answer carries an empty `message`.
- "Redo the week" with every meal of it locked says nothing could be planned again.
- Dead code removed: the old decision-model hook, the scorer's cooking-session question, and the dish offer and snack offer fields.
- Upgrade 5.7.13 closes a dish offer or snack offer a 5.7 beta left open, so a "yes" to it no longer does nothing. Two older changes are left as they are, with no upgrade: a home from 5.6 or an earlier 5.7 beta with a plan update still owed loses it on its first save, so that re-plan never runs; and a home whose short targets were said before this record kept their wording is told each short target once more.
- Tests now boot with the production scorer (the plan scorer). The fake model translates older answer shapes for it.

## 5.7.0-beta.8

A new plan scorer, rebuilt from the rounds eval and the judge's verdicts (owner, 20 Dec: "teach the scorer on what is good").

- One question behind every check: would this family object? One model call answers every item, each with pass or fail, the reason and what to change in the same answer. Items are keyed by ids code gives them, so a reason is never lost to a name the model writes; an item left out is asked once more, then counted as a pass with a warning in the log. Minor issues are overlooked.
- The items: one per meal (a hard rule broken; a plate against what that person said, a part the family always has at that meal by their own recent days, dishes their cuisine would not serve together, a portion far from their usual; empty and leftovers meals too), the change asked (not made, far bigger than their words, or other people's food changed when it did not need to), variety, and one per person with a target (their day went down because of this change, by code's margin: 4 g of protein a mean day or 10 g on one day, other nutrients by the same share of their target; or a target they were told is out of reach chased with oversized or odd plates; being short when told is fine).
- Gone: the cooking-session item, the per-person plate items, the 0 to 4 bars, the separate reasons call and the per-meal "unasked change" item. A 0 to 4 quality per meal only breaks ties. Every round is scored on the whole plan.
- Revise gets each failing item's reason and what to change.
- Code's findings: "what changed" compares with the plan before the request and shows portions; variety counts only the plan's days, skips the family's staples and reads the history only for a dish right after they had it; a leftovers meal makes that day not fully counted instead of a silent 0; a plate note with no portion row (such as "smaller portion") is dropped, and the finding says the amount did not change. A change about how much someone eats may now carry a portion row in the plan call too.
- Calibrated on 27 judged plans (evals/scorer-calib.ts, which scores a saved plan through the same loop with no plan call): a meal item names who is away from it by the routine; the variety item judges repeats at the same meal and lets a base or side repeat; a family's meal words describe a kind of meal, not a closed list; a wish about a nutrient with no number is met over the day, not each meal; a null quality on a plan item no longer refuses the whole answer.
- Scorer fix round 2: staples (a dish the meal's own words name, a catalog base or side) never appear in variety findings, and findings are facts to weigh, not verdicts; pairing judges only a main dish with a base it is not eaten with; being short of a target alone never fails, and a drop is a mean over the plan's days of 5% of the target (no single-day rule); a failed scoring call is asked once more, a revise round still unscored is dropped and a first plan still unscored is kept with a warning, so the run never fails for its scoring; the prompt says the family once and each meal's dishes once (about a third shorter); scoring moves to balanced-reasoning (GPT-6.1 Terra low: on 27 judged plans, 19 agreed at a median 12 s, against DeepSeek V4.1 Flash's 22 at a median 67 s).
- A newly saved like re-plans, with the family's own words as the change. When no meal changes for it, the answer says it is saved for the next plan (`next_plan`, with a `facts_say` line).
- The plan and revise prompts end on one rule: change only the meals this needs and leave every other meal as it is.
- Facts: the days of changed meals carry each tracked person's day totals; still-short targets name the person (never "you"); a dish not counted yet is said in a short note.
- The setup skill no longer says the plan is coming shortly when it failed: it says plainly the plan did not get made.

## 5.7.0-beta.7

Stage's answers, as the owner chose (20 Dec), with nutrition facts added.

- After the first plan, tell, update_plan, plan and set_tracking answer `facts` (changed, meals, rules, notes, failed, sources, week_link) with `facts_say`, never plan text of code's own. The Butler answers in its own words; the plates and numbers stay on the Week page. Before the first plan, the plan's `message` is still sent word for word.
- The grocery question after the first plan is the planner's own `message` again, sent as written.
- No "saved" line: what a message kept is `kept` with `kept_say`, acknowledged in the Butler's own words.
- update_plan failing answers `say` (before the first plan) or `facts.failed` (after it).
- "Plan next week" and "redo the week" (`plan { week_start }`) plan the week again, keeping meals that are past, edited on the page or too close to cook. `plan { from, days }` still fills only the days nobody has planned.
- The rules list ends with "Say which to remove."
- Nutrition facts: with tracking on, `facts.nutrition` has each person's day totals for the meals in `meals` (kcal to the nearest 10, grams whole); a target still short comes only when new or asked; when the last round left it short, its `in_the_way` lists the changes that would lift it, each with the total it reaches. Saying them as choices is now in `facts_say`, not in the fact. A short target is said only for the days the facts show, and a day with nothing counted yet gives no totals (never a 0).
- The skills, tool descriptions and instructions carry stage's text again, plus one line on nutrition numbers; the "kept until the owner decides" markers are gone.

## 5.7.0-beta.6

A slimmer plan cycle (owner, 20 Dec): the model plans, code finds, the scorer decides.

- The read says whether a message needs a re-plan, and the change in the family's words. tell hands update_plan that change and the meals they named, through the Butler as it is; nothing is kept between the two calls. A need said again word for word still re-plans nothing.
- The plan sees the whole plan ahead with the change and returns only the meals it changes. The scope step is gone (who a change is about, held plates, plates put back as they were, re-checks of the plan, the "owed" list). Meals the family edited, past meals and today's meals less than four hours away stay as they are; code drops any the model returns.
- Every code check is now a finding the scorer reads on the plate it is about: a broken rule, a removed dish still there, a target's day totals with the totals before the change, a slot rule, the week's new dishes past the allowance, and each changed meal as it was before. The scorer also checks that each changed meal changed nothing nobody asked for.
- A round is kept when fewer scorer items fail, then by the higher total. A revise gets only the failing meals and why. Two revise rounds by default (PLANNER_MAX_ROUNDS or the run's own setting can change it; the evals use 4), and the result keeps the plan after each round.
- Plan and revise are told: a portion is never raised for a target; a liked dish with no meal named goes into a meal or two this week for everyone, where it costs the targets least; a target the family was told is out of reach is neither chased nor lowered. They see the family's own dishes by protein per 100 kcal.
- A target still short after the last round: one call names what is in the way (the family's own rules, each as a plate change), and code works out the day totals each would reach. The fact carries them as choices; nothing changes until the family picks one. It is said once: again only when the numbers change, a new week is planned, or the family asks about that person.
- Removed: the light snack offer, the dish search and offer for a target, the 3% rule for a wish that did not move, and code's own round ranking.

Merged stage (5.6.2): its planner changes are in, on 5.7's answers. Open for the owner: how answers reach the family after the first plan (see ARCHITECTURE.md, "Merged with stage 5.6.2").

- From stage: a short setup (two questions) that is done the moment the 3-day first plan goes; at most two questions a turn; a reply closes a question only when it answers it; the grocery question after the first plan (with the reply to their OK or a change, else on the next 9 am message), never before it, and no reoffer; two daily messages (9 am plan and cart, 7 pm prep only on a prep day); refill reminders off until the family says yes; unnamed people said as "your husband"; the prep statement and its clarify line, and no prep setup question; an opening ask is never quick-planned; minFlockVersion 0.35.0.
- Kept from 5.7: tell, update_plan and plan answer facts beside one code-made `view`, sent unchanged; the grocery question goes in `ask` as worded, not as a posted `message`; `saved` lines stay. Stage's `facts_say`, `kept`/`kept_say` and `facts.meals` are not returned. The skills and tool descriptions carry both texts, marked, until the owner decides.
- Upgrades: stage's 5.6.1 (refill reminders kept for connected homes) and 5.6.1.1 (two daily messages) run in order for a home from 5.6.x; a home on a 5.7 beta gets them once as 5.7.11 and 5.7.12, which change nothing on a home that had them. A new home gets no household row from the upgrades and starts at the newest version (5.7.12).
- No em dashes in shipped text (stage's guard): the plan step's "what they say they have" lines and the Week page's "Adds 8 g protein" line use a comma.

## 5.7.0-beta.4

Fixes from the owner's test (live run 14). A target gets its review rounds once, then the planner stops chasing it (owner, 19 Dec: "do the 4 rounds of review that we do today and then call it quits after that").

- A re-plan changes only what the request is about: a like for one person, another person's wish or a dish change elsewhere no longer re-plans the week to chase someone's target, and no longer moves the portions of people the request is not about. The target is tried again on a new week's plan, or when the family asks about that person's own target or meals.
- A target already said to be out of reach is not said again on later, unrelated answers; it is said once more only when the request is about that person (or on a new week's plan). The Butler says nothing about a target when the answer has no entry for it.
- Portion trims for a person's own wish ("eat a bit lighter") stay when the plan changes for something else: a meal re-planned keeps a person's portion of a dish still on their plate, and a review round that would undo a wish the plan met is not kept.
- When a requested dish could not be fitted ("Anay likes pasta"), the answer says plainly it was not done.
- Dishes offered for a target go to a meal the family said nothing about for that person, before a meal whose dishes they described (a light dinner of "one roti with a sabzi" was offered a curry beside it).
- One snack slot: a yes to the snack offer reuses a slot of that name the same reply saved for that person, instead of adding "Evening snack for Ekta" beside an empty "Evening snack". The add button reads "Add to Ekta's evening snack". Homes with the empty twin lose it on update (5.7.10).
- On the Week page, removing a dish and adding another in one edit is a swap: the new dish goes only onto the plates that lost one.
- A packed plate or a meal eaten away gets a dish only when it fits how that meal is packed and eaten.
- A portion a review round changed sits on the measure's step (¾ big bowl, never "0.9", shown as 1); existing rows move to the step on update (5.7.10). A family dish named with its measure ("One bowl tomato soup") is read in that measure (a bowl is a katori).

## 5.7.0-beta.3

The last fixes before the owner's test (live run 13).

- A target the family's meals can't reach is said plainly (owner, 19 Dec: "Keep it as it is. Let it say it's not possible."): no bigger portion for a person with a target and no snack added without asking. The planner's answer carries one fact a person and target, never one a day: "Ekta's target of at least 80 g protein a day is not reachable with the family's current meals: 58–78 g a day, short on all 9 days" (or the days it misses, with the range on those days). The Butler says it once and never says a target moved up or closer.
- Each short day's line now reaches the plan message, at the end of its own day: the message lists at most five days, and a plan of nine placed none (live run 13). A day past the message has no line; the one fact covers it.
- A target never raises a portion, in the revise as in the plan (the revise could raise one): a raise it returns for someone with a target is dropped. An "at most" target may lower a portion a small step, and a person's own wish about how much they eat ("eat a bit lighter") moves their portion the asked way.
- A revise round that is dropped no longer ends the re-plan early: when every failing meal was in dropped rounds, they are tried again, up to the last round. A revise or score call that fails is asked again once; two failures in a row keep the last plan.
- The list of dishes rich in a nutrient is ranked by the numbers alone, and only dishes denser than the person's day (else than the catalog's middle) are listed: the family's own low dishes (a roti, a paratha) are no longer listed first as "rich in protein"; theirs are marked.
- Dishes offered for a target keep what the family said about that person's meals: the search for them is given those words (live run 13 offered two heavy dishes for a dinner the family keeps light).
- A family dish keeps its own name: a re-plan that writes it without its amount words ("Tomato soup" for the family's "One bowl tomato soup") gets the family's name back, and a planner dish with that bare name is never added beside it. The prompts say a family dish keeps its name word for word.
- "Eat a bit lighter" with no number is judged steadily: while the person's day is where it was before the wish, it is never kept, whatever the scorer says, so their own plates are re-planned (their portions or a lighter dish of theirs); when nothing could be changed, the answer says so plainly. The scorer is shown their numbers before the wish and now.
- A wish with no number is always saved with what it is about: "wants to eat a bit lighter" was sometimes saved about nothing, so the others' plates were not held for it and it could not be judged.
- A plan that could not be made is no longer promised ("on its way", live run 13: it never came): nothing retries it, so the answer says nothing was planned and the Butler asks them to send it again. The Sunday message says the same.

## 5.7.0-beta.2

Plates and nutrition (v2): each person's day as plates you can change, and measures by the type of food.

- A person's tab shows the day's calories as one number, protein, carbs, fat and fibre as tiles, and a bar only for a number the family stated: amber when short ("6 g short of her 80 g"), green when met. The rings are gone, and so is the Everyone tab: on a phone, Menu and one tab per person; on a desktop, the week on the left and the person tabs on the right.
- Each meal is a card with its plate drawn, and a row per dish with that person's portion, its calories and protein, and − and + on the row. A change holds every time they have that dish ("Ekta's rice is now ¾ big bowl everywhere"), with Undo. A meal eaten out says "Eating out · not counted"; an infant gets plates but no numbers.
- "+ Add to Ekta's dinner": search the family's dishes, then more dishes, or type any dish; pick the amount and the measure and see the numbers before adding. An added dish is for that meal only, shows who added it, can be changed or removed (with Undo), counts in their numbers, stays when the plan changes, and puts its ingredients on the shopping list (taken off again when it is removed). A typed dish's numbers are marked estimated.
- Measures follow the food: a katori (150 ml) for dals, curries and sabzis, a big bowl (300 ml) for rice dishes, a glass (250 ml) for buttermilk and drinks, a cup (200 ml), a piece, a tablespoon or a teaspoon; − and + step half a piece, a quarter of a katori, glass or big bowl, and one spoon. A home's saved numbers and portions move to the new measures once, on update (5.7.7), with the same amounts.
- A meal is cooked once (owner, 19 Dec: "share the paneer bhurji and cook once"): the people at a meal share the same dishes, and a plate differs only where that person's own words or rules ask for it. A dish added or swapped in for one person's nutrition target goes on everyone's plate at that meal unless it breaks someone's rule (live run 13: five dishes for three at one dinner, the dense dish on her plate only); the same for a wish about a nutrient with no number ("Ekta needs more protein"); a wish about one person's amount (eat lighter, lose weight, hunger, a count) still changes only their plate. On the Week page, a dish only added goes on every plate but one kept to its person's own words for that meal (a soup-only dinner), and a swap reaches only the plates that had the dish taken off.

## 5.7.0-beta.1

Nutrition for the families who want it.

- Tracking is one switch for the whole family (owner, 16 Dec). After you OK your first plan, the planner offers "Want me to track protein, carbs and calories for the family?"; you can also say "track our food" any time ("track me" turns it on for everyone too). On, everyone's portions and numbers are shown; only people who state a target or a wish are held to it: everyone else is told their numbers and never gets a "still short" line or a re-plan. Off: nothing changes.
- Each dish's calories, protein, carbs, fat and fibre per serving are estimated once and kept, so a dish gives the same numbers every day and on every page. Say so when one is off ("our dal has paneer in it") and it is corrected for good: "our dal" is the one dal on your plan, and its numbers are estimated again with what you said. When several dishes fit you are asked which, and nothing is changed until you say.
- Portions are saved per person per dish, for everyone, tracked or not, from what anyone says ("I eat 3 parathas"): that count is for that dish only, never for other breads. For tracked people the planner assumes a usual portion for their age of each dish on their plates that has none, in the same call that estimates the dishes' numbers (when tracking turns on and when a plan is made or changed); an assumed portion never re-plans anything. A dish with no portion yet is "not counted yet", never guessed as one, and is asked again the next time. The first plan changes dishes, never portions.
- A count a family said before portions went per dish ("I eat 3 rotis at dinner", kept as a count for a kind of food) still counts: it is that many of every dish of that kind at that meal, and it no longer stops the planner (live run 5: every plan failed on such a row). A count said for one dish still comes first.
- Homes that had the earlier 5.7.1 data step get the family's tracking switch from a new step, 5.7.2, which also names each old kind count for the catalog kind it was said about. It changes nothing on a home that already has both.
- Undo on the Week page's portion stepper puts that dish's portion back exactly as it was: an assumed portion stays assumed, and a dish that had none has none again. It no longer leaves the change marked as set by the family (live run 5).
- A catalog dish new to your dish book reads the catalog's numbers at once, with no numbers call (live run 5: Adai and Tomato chutney were read again). A plan's bare kind name reads its kind's dish: "Dosa" is Plain dosa, "Poha" Kanda poha. Nothing is kept for such a dish until it is read or you say how you make it.
- An ingredient spelt a letter apart from a food in the tables ("yoghurt", "panner") finds that food instead of going to a web search.
- Turning tracking on re-plans nothing, even the first time in a home that never had the switch: nobody's rules change, it only shows everyone's numbers (live run 5: it owed all 21 meals of the week). Asked through tell or set_tracking, the answer's view is the read-back of assumed portions and tomorrow's plates; someone whose portions could not be read yet is not said to have them assumed, and their dishes say "not counted yet".
- Turning tracking on gives every tracked person a portion of each dish on their plates (live run 6: nobody had one on tomorrow's plates). With several people asked at once, the numbers call left out every portion; it must now give them on every dish, a portion missing from its answer is asked once more, and what is still missing is logged by name. The read-back says someone has portions assumed only for the portions on the plates it shows, and takes the stage word from those.
- A person's age said in setup or later ("my four year old Anay") is kept as a number beside their notes, so their life stage is known to the planner: a catalog dish then takes the catalog's usual portion for that stage with no model call, and the family's own portions still come first (live run 6: Anay's age was only in his notes, so he got adult-sized bowls from the model). A data step, 5.7.3, gives existing homes the age from a plain "N years old" in a person's own notes.
- A target that pulls against what the family said about a person or a meal ("at least 80 g protein" and "a light dinner") is planned for both: light dishes rich in that nutrient, a swap before an added dish, a portion raised only within reason, and a meal they said is light never made heavy to close the gap (owner, 16 Dec; live run 6 doubled one person's food). What still can't be met stays short, and `still_short` says why (`why`), so the Butler can say it couldn't reach it on those days without making that meal heavy.
- A meal the family described for someone (light, small, simple) is judged against that description: the plan's check no longer fails it as too light (live run 6: a stated light dinner failed with no target set, which pushed rounds toward heavier dinners). Only a number the family stated makes a meal short of something.
- "Plan next week" (or some days) plans only the days not planned yet: the planned ones stay as they are, and a change to them goes through tell (live run 6: the setup's Mon to Wed were planned again). With every day planned, plan answers `already_planned`.
- Upgrade 5.7.4: every dish book row only a planner read wrote (no rating, video, "not again", how often, or contents or numbers of the family's) is the planner's own (`planner_made`), whether or not the plan step called it new (live run 6: 5.7 marked one of three made-up soups). A row the family kept stays theirs.
- The Week page shows a slot only on the days it happens (and wherever a meal is saved at it): no "Snack box · Nothing planned" on a weekend the school box never happens (live run 6). Each day of the week read carries `slots`.
- On a phone, a long dish name on the Week page wraps inside its chip, so the page stays the screen's width and Ask Butler stays in view (live run 5: it was 438 px wide at 390).
- Measures are a piece, a bowl (150 ml), a cup (200 ml), a tablespoon or a teaspoon.
- Indian ingredients are valued from a second bundled food table beside USDA's (UK CoFID since 5.8.0-beta.17): paneer is paneer, poha is poha, jaggery is jaggery (owner, 16 Dec). The one call that matches an ingredient sees both tables, and each Indian food's other names ("atta", "maida", "toor dal"). Plain "wheat flour" or "atta" is whole wheat flour, never refined flour; a dish's flour is named by how it is milled (whole wheat flour, all-purpose flour). A food the tables give no fibre value for is never counted as 0 fibre: another match of the same food is preferred, else the match call's estimate of its fibre, else the closest USDA food's.
- The 727 dishes of the planner's catalog come with their numbers and a man's usual portion (`server/catalog-numbers.json`, built by `scripts/build-catalog-numbers.ts`): a catalog dish costs no model call. A dish's measure is how it is served: rice dishes (biryani, pulao too) by the bowl, breads and filled breads by the piece, a curry eaten with bread (pav bhaji, keema pav, chole bhature) by the bowl with its bread counted in, drinks by the cup, chutneys and pickles by the tablespoon, about 2 tablespoons for an adult (before: a 150 ml bowl of chutney each).
- 334 of the catalog's dishes, the everyday ones and more, now take their numbers from 1-3 real home recipes each, read once as the dish-numbers eval's key is (owner, 16 Dec): the median grams per serving across the recipes, valued from the bundled food tables, no model call. The recipes' links and how each yield became one serving are kept in `server/catalog-recipes.json`; each catalog dish says whether its numbers are from recipes or the model, and the other 393 keep the model's. After an audit (16 Dec), 32 of them were corrected: greens keep their cooking water (Haak was 2.3x too dense), idiyappam dishes count cooked idiyappam as ~35% rice flour, water the method adds is counted, frying oil is what the food takes up (not the whole pan, and no longer left out), bone-in dishes weigh their bones as served, phirni is reduced further; and an adult's portion of a large piece is smaller (Aloo tikki 1.5, Aloo samosa 2, Sambar idli 3, Vegetable adai, Kanchipuram idli and Kallappam 2).
- Dish numbers are read with general home-kitchen rules (catalog review, 16 Dec): grams are raw or dry as bought, never cooked rice (a flavoured or fried rice is about 40-45 g raw rice a bowl); a bowl of dal, whole beans, chickpeas or dried peas alike holds about 20-25 g of dry pulse, as the home recipes of the dish-numbers key do (a butter-and-cream dal about 20 g with 5 g each of butter and cream), a sprouted-bean curry or a tamarind vegetable-and-lentil stew about 15 g, a gram-flour curry 10-15 g and gram flour cooked thick as its own dish about 10 g; a dal, legume curry, rice-and-lentil one-pot or gram-flour dish takes 2-5 g of fat a bowl; a rice-and-lentil one-pot or a semolina porridge 25-30 g of grain and pulses together (with both, about 15 g each); a bowl of a rice-and-meat dish about 30-35 g raw rice and 35-40 g meat; a tablespoon of a ground chutney about 5 g of coconut, nuts or pulses; a curry with bread is a bowl with all its bread counted; a dried pulse is valued dried, not as the fresh vegetable; goat or mutton is domestic goat or lamb, never game meat; no beef or pork unless the dish's name or region says so; an adult eats several small fried or steamed pieces, not 1; the specific dal, never plain "lentils"; soya chunks are defatted soy flour and a flatbread's corn flour is maize flour, not starch. 220 catalog dishes were read again with them, and the 106 dal, legume, gram-flour, sambar, rasam, kootu, kadhi and khichdi dishes once more after the pulse grams were set to the key.
- A catalog dish your family already had, with numbers from the planner's older whole-dish estimate, now takes the catalog's numbers. Numbers or portions your family gave always stay.
- When someone is short of a target, the plan's fix may use up to 8 catalog dishes rich in what they are short of that keep the house's food rules; the planner chooses, nothing is forced.
- Targets only as you state them. Any number is a target the planner works to meet by changing dishes (and, when fixing a plan, one person's portion at a meal): "at least 70 g protein", "try to keep carbs under 120" and "about 1800 kcal" all count the same. Words with no number ("more protein", "lighter dinners") are a wish like any other ("more paneer"), and the planner may use the numbers to judge it. A number is saved once, as the target. Nothing is ever marked as failed.
- Meals away from home are not counted.
- An amount in a dish's name ("100 g roasted soybeans", "2 cups poha") is never a number of servings. A count of servings in a name ("Four boiled eggs") is judged by the numbers estimate, which counts one of them and puts the count in each tracked person's portion; "Five spice chicken" is one dish. The planner no longer puts amounts in dish names.
- Every new dish counts against your new dishes a week, not only the ones found for a target. The planner says which dishes it planned are new to your family; a dish in your dish book or plan history by name is always yours. The first two weeks from your first plan are not held to it.
- Turning tracking back on ("track our food again") reads the family's portions back again, and changes no meals when your target and portions are the same.
- When tracking turns on, the planner reads back what it assumed, once for the whole house, from tomorrow's plates: "I have assumed adult portion sizes for you and Ravi, child for Anu, and elder for Paati, correct me if I am wrong." (the life stage from Flock's age, else the one the estimate sized the portions for; anyone with neither is listed first, without one), then each meal with one line a person, "Breakfast:" then "You: Aloo paratha 2 · Curd ½ bowl". Your own as "you", others by name. When tomorrow has no home meal, the next planned day, named. Anyone away for a meal is left out of it.
- A number said once is kept once, as the target: the planner is told never to save it again as a wish. A wish beside it in the same words ("about 1800 kcal and more fibre", "120 g carbs max, and no sweets at dinner") is kept whole.
- A wish with no number ("more protein") is judged against where the person was when they said it.
- Where someone is on a target is said to them as "you", and only in the reply to the message that caused it.
- The Butler can pass on a note of its own (`from: "butler"`); the planner reads it for context and never saves it as anyone's words.
- When your own dishes can't meet a target, the planner looks for a few real dishes that would (one web search for the message, built only from the meal's time, the nutrient and the foods you avoid; your cuisine and diet are judged from your rules and words by the model that picks dishes, never sent to the search; the nutrient: never names, ages or health reasons), drops any your rules keep off, and may use them within your new dishes a week. It then tells you plainly where the person is ("… is at about 52 g protein on most days (aim ≥70 g)."), never "The plan already fits that.", and offers the ones it didn't use once ("Want me to add … to …'s breakfasts?"). Say yes and they are your dishes for later plans. The app now declares `"search": true`; on a Flock with no search it suggests from the model's own knowledge.
- Every planned day is in the plan message. A week planned from tomorrow lost its last day (a Tuesday) when the message was sent on a Tuesday with nothing left planned that day.
- Shown as one line per tracked person per day in the plan message and at `GET /api/plan/nutrition`, which now also lists the house's people with who is tracked and their aims.
- A new Week page. On a computer: every day down the left with its Breakfast, Lunch and Dinner, and the day you pick on the right with its nutrition. On a phone: the seven days as a strip at the top, the day's meals, then its nutrition. Each meal has Edit: take a dish off with ×, add one with +, then Done.
- The Week page's nutrition is one panel with a tab per person of the house (owner, 16 Dec; mockup "Week page — person tabs"): their bird and name, with a red dot on a day they are off an aim they stated (green when they meet it). A tab is that person's day: one ring set, calories outside and protein inside, split into a part per meal, with the numbers beside it. Someone with an aim sees "67 g of ≥80 g" and "13 g short" in red or "Aim met" in green; someone with none sees the number and "No aim · split by meal", never red or green. A day with a meal eaten out (or ordered in, or away) shows "Home meals only" and is not judged. Under the rings, "Adult portions assumed · tap a dish to change", then a plate per meal with that person's own dishes ("Own dish: vegetable pulao instead of the soup") and their portions as chips ("1 bowl paneer bhurji", "2 toast"), each meal's kcal and protein on its line; a meal eaten out is the hotel bell, not counted. Tap a chip for − and + (half a piece at a time, quarters of a bowl, cup or spoon; a chip shows a bowl's quarters, ¾ or 1¾, and a piece's halves): each tap saves it as their portion of that dish at every meal from now, the rings follow at once, and a toast offers Undo. A dish with no portion yet says "not counted" and is set the same way. The Details table is gone. On a phone: the date strip, then tabs "Menu" (the day's meals for the house, with Edit) and one per person. The header says "Nutrition on for the whole family"; with nutrition off the page shows the meals only. Under a meal in the week, who has a dish of their own ("Anay: vegetable pulao"). The dish panel keeps whole-house edits only. `POST /api/plan/portions { who, dish, count, unit? }` keeps a portion (no model call); `GET /api/plan/nutrition` now gives each plate dish by dish (the person's count, the measure and that portion's numbers), their own dishes and whether it is packed, and each person's life stage.
- The planner no longer writes the chat reply. `planner_tell`, `planner_update_plan` and `planner_plan` answer facts (`saved`, `changed`, `still_short`, `ask`, `notes`) and one `view` of the plan (or of someone's portions) that the Butler sends unchanged; the Butler writes the reply in its own words. No canned lines ("The plan already fits that.", "Updated the plan:", "Great, here's the rest of the week"), and no reply model call. Nothing in a chat turn's answer is posted by Flock word for word.
- A message said again is read again: a second "yes" or "show me this week's plan" was dropped as already read because lines were known by their words. Lines are now known by their message id; only a line with no id is known by its words, for 10 minutes (a retried call).
- Starting or stopping nutrition tracking for the family is its own quick step (`planner_set_tracking { on, who? }`): nothing is planned again. Turned on, everyone's portions of the plan's dishes are assumed for their age where they have none and read back at once; a tracking ask with a target ("track my protein, at least 75 g") still goes to the planner's usual read.
- Upgrade 5.7.1: a home where anyone was tracked has the family's switch on; targets, wishes and portions are kept.
- When fixing a plan for a target, the planner may change one person's portion of a dish at one meal ("4 boiled eggs at breakfast, usually 2") as well as dishes (owner, 16 Dec). Its size is the planner's judgement, told to keep a portion a real person of that age would eat and to prefer another dish over an oversized one; no limit in code. A count the family set always wins. It is that person's portion at that meal only, shown on the Week page like any portion and editable there, and the answer's `changed` says it in plain words (`portions` on the meal). Dish names still never carry a count.
- "He is diabetic, keep his carbs under N g" is saved as the need "Diabetic" and the target, no longer as a need that repeats the number.
- A wish said again (when it is already saved, sent back as saved), or tracking turned off in a message, no longer plans the whole week again: nothing changes and nothing is owed. A wish said in other words is a change.
- Only dishes on the plan you get are kept in your dish book: the dishes of a try the planner threw away no longer are.
- No more food kinds (bread, rice, dal and so on): a portion said for one dish no longer stands for every dish of its sort, and a plain staple (roti, rice) is new to a family like any other dish until they have had it.
- The model judges what words mean; code computes and stores (owner: few code checks, they make the planner rigid across families). A dish correction ("our curry has peas") names a planned or kept dish exactly, or asks which; what a dish has in it, whose "I" or "my" it is, which nutrients a wish is about and a person's life stage are read by the model in any language, not matched against English or regional word lists. Plans rank a hard food rule first, always: a plan that breaks an allergy, diet, faith or "No X" rule never beats one that keeps it, whatever the numbers. Where someone is on a target is said for the days the plan shows and for the people the message was about.
- Portions by life stage and sex (owner, 16 Dec): each catalog dish holds one portion, a man's, and everyone else has a share of it: a woman or a teen girl ¾, a teen boy 1, an elder ⅔, a child (4-12) ½, a toddler (1-3) ⅓, rounded to the nearest ½ piece or ¼ bowl, never 0 (a teen or an adult whose sex is not known: ⅞). Besan chilla and paratha are 3 for a man, 2 for a woman; roti, phulka, chapati and idli 4; a bowl of dal, rice, sabzi or curd 1. 84 piece dishes had their portion checked against home eating (chillas 1 → 3, parathas 1 → 3, puri 3 → 4, bhatura 1 → 2, sandwiches and toast 1 → 2 and more). An infant is not planned: shown, never counted. A person the family said something about their build or appetite ("eats a lot", "small eater") still has their portions judged from their stage's usual count.
- Who is who for portions: the read keeps each person's sex (man or woman, a boy or a girl too), whether someone whose age was not said is clearly an adult, and what the family said about their build or appetite, from the family's own words ("my wife Ekta", "my four year old son Anay"), beside their age. Homes set up before get them from upgrade 5.7.5: one small model call over each person's saved notes and relation, filling only what is missing; if the call fails nothing changes (portions as before) and it is tried again at the next start or plan. The call is told who set up the planner and how everyone relates to them, and who said each quote, so "his wife" makes him a man (live run 7: the owner was left with no sex and got an adult's ⅞). Whoever set up the planner and anyone married is an adult; a grandparent or parent-in-law whose age was not said is an elder; a school year counts as an age (class N is about N + 5). Upgrade 5.7.6 runs the same fill again for homes that already had 5.7.5 (only what is still missing; no second call when both run together).
- A dish not in the catalog is sized for each person's own stage (a woman, a teen boy), not just "adult" (live run 7: Paneer tikka got a woman 4 pieces). A portion a revise raises at one meal keeps the dish's measure and the person's stage, like their other portions.
- A portion raised to meet a target stays near that person's usual portion: a small step up or down, never one for a bigger eater; a bigger gap gets a different dish rich in what is short, or stays short (live run 6 fixes eval: a woman's breakfast went to 4 besan chilla and her lunch to 2 bowls of rajma).

## 5.6.3-beta.6

- Whether a grocery app is connected is now checked with your Flock each time the planner needs it, so it is always right. An app that was signed out no longer counts as connected, and one connected by anyone in the family counts for the whole home.
- What the planner asks about connecting grocery apps, and when, is as before. Whose account each app is also comes from your Flock, so a partner who connected their own is not asked again.
- For agents: nothing changes in the operations. `set_shopping_apps` still saves the apps named; `connected` and `signed_in` no longer decide what is connected or whose it is. Needs Flock 0.35.1 (an app's connector list names the shops granted to it, and whose each ready account is).

## 5.6.3-beta.5

- The planner no longer asks "Anything special, like something someone doesn't eat, an allergy, ...", during setup or after it. Setup is one question about what you usually eat, then your first plan. A home where that question was still open simply goes on.
- An allergy, a diet or a fast you mention yourself is saved and followed as before.

## 5.6.3-beta.3

Your assistant decides what to tell you (owner, 21 Dec: the app informs, the agent decides what and how to share, if at all).

- The morning message, the evening prep, Sunday's week and an order being placed are no longer texts the planner writes. The planner hands your assistant every fact (each meal with every dish and whom it is for, the cart with quantities and prices, the prep) and your assistant tells you in its own words, or says nothing when there is no need. When it shares a day it shares all of it, and names and quantities stay as they are. A dish made for one person is always in its own meal, even when their box holds it too.
- Prices before an order are given as estimates ("about ₹95"), and as unknown where only the app's checkout knows them. The amount you pay is the checkout's.
- The planner's questions (the message's time, refill reminders, connecting a grocery app, the groceries after the first plan) come as what it would like to know and why; your assistant asks in its own words. At most one comes with a message, and it counts as asked only once your assistant really asked it; until then it comes again, on two mornings at most. When you say yes to the first plan and go quiet, the grocery question comes with a morning message. When it is not clear what your "yes" was for, nothing is ordered until you say. The planner no longer writes in the chat itself: the question whether your partner wants to connect their own account comes the same way.
- For agents: `get_reminder` answers `facts` and `facts_say` (no `messages`, `meals`, `cart_items`, `tomorrow`, `delivery_gap`, `prep` or `ordered` beside them); the weekly wake carries `facts`; new `question_asked { id }`; tell never carries the grocery question in `message` (it is in the focus, for the agent's own words); `order_cart` answers `app_name`, `lines` with `price_estimate` and `total_estimate`, no `message`; `set_reminder_time` and `set_refill_reminders` answer no `said`. Works on Flock 0.35.0.
- Fixed: something saved while the planner was reading a message (refill reminders turned on, a question marked as asked) could be lost.
- When next week could not be planned, the Sunday note names that week. A meal only one person eats says who it is for.
- The first plan and setup are as before.

## 5.6.3-beta.2

- "Anything special, like something someone doesn't eat, an allergy, ..." is no longer passed over. Before your first plan it now closes only when you were really asked and replied, or when you gave the answer yourself. Before, two replies to other messages, or two messages the planner could not read, closed it, and the first plan could be made without anyone asking about allergies.
- When you told your assistant to go ahead and plan with that question still open, the plan is made and the question comes after it in the chat, twice at most, and only when nothing else is being asked. Homes that already have their plan get it too, unless a food someone can never have is already saved.
- It is still asked twice at most: say no, or leave it twice, and your plan follows.
- A message the planner could not read no longer counts as your answer to any setup question; it is read again, and the question is not put to you a second time in that same reply.
- The same short answer given twice ("no" to one question, then "no" to the next) is read both times, however long ago the first was.

## 5.6.3-beta.1

- "This is what your home buys regularly: ... Do you want me to remind you when things might be running out?" now comes at the end of the next morning message, once, instead of the moment your orders were read, in the middle of whatever you were talking about.
- That question, the ones about your grocery apps and the message's time are asked only by the morning message itself. Asking your assistant about tomorrow's message in a chat never uses one up, and with the morning message turned off they are not asked.
- The weekly, morning and evening routines give your assistant only what to say. Where it goes is Flock's to decide, so `send_to` and every line about how or where to send are gone from their data, the planner's answers, its operations and its skills.

## 5.6.2
- Release of the betas below as a plain version. Needs Flock 0.35.0 or later.

## 5.6.2-beta.1

After the first plan, everything is dynamic (owner, 19 Dec).

- Once your first plan is made, the planner no longer writes the reply you get. It tells the Butler what it did or found, and the Butler answers in its own words: a small change can be one line saying it is done, "what's for dinner?" gets the dinner, and "show me the plan" gets the days ahead with the Week page link.
- Saying OK to the first plan plans the rest of the week as before; you now get a short line that it is planned, with the Week page link, instead of every day in the chat.
- The question about which apps you order groceries on is unchanged: it is still the planner's own words, sent as written, as its own message.
- For Flock: after the first plan, tell, update_plan and plan answer `facts` { changed?, meals?, rules?, notes?, failed?, sources?, week_link? } with one instruction, `facts_say`, and no `message` or `post_message`, except the grocery question, which comes alone in `message` with `post_message: true`. tell's `next` for an owed plan update says to call update_plan in the same turn and answer from its facts. `kept` is acknowledged in the same reply. The first plan, plans before it, the 9 am and 7 pm messages, cart and order messages, the Sunday note and the setup questions are unchanged.
- No reply-writer model call for a question about the plan, for update_plan or for days already planned. It is still called for a change and for days planned, only for its question about a clash of your own rules (asked as `confirm`).
- The app's skills and its operation descriptions say the same.

Two daily messages.

- Needs Flock 0.34.4-beta.1 or later (the Flock that moves these routines by their time rules and words what was kept).

- A setup question is only closed by a reply to it. Answering "anything special?" with something else entirely (like "can you plan my son's birthday party?") no longer counts as your answer, so the 3-day plan no longer goes out on top of that conversation: the question is still waiting. "No", "nothing special" or "that's it" are answers and the plan follows as before. The same holds for the planner's own follow-up questions, a child's name and the grocery apps question.
- Setup is done as soon as your 3-day plan is sent. You no longer have to reply to it first, so nothing else waits on it. Saying OK still plans the rest of your week, and asking for a change still changes the plan. If you never reply to the plan, the question about which apps you order groceries on comes once, with the next morning's 9 am message (even on a morning with nothing else to say), and your reply to it is your answer.
- During setup the batter or sprouts answer is no longer confirmed with its own "Saved: ..." message: the next question (or the plan) follows straight away.
- Setup no longer asks whether you make batter or sprouts at home, so your 3-day plan comes one question sooner. Until you say, the planner assumes you make them at home, and it learns the answer from your reply to the 7 pm prep message or from your orders. If you mention it yourself during setup, it is still kept.
- No "Saved: ..." or "Saved for ..." line in chat anywhere any more (owner 18 Dec: it was there to confirm what gets saved, but it adds noise). What is kept is unchanged. A reply that has something else to say (a plan, a changed day, an added option, a question) just loses the line; a plan update opens with "Updated the plan:"; the planner words no acknowledgement of its own either (owner 18 Dec: "Planner should send to Butler and Butler can use its judgement to answer in its own words"): tell's answer (or, with a plan update owed, update_plan's) carries `kept` { facts: each thing kept in plain words with its scope ("for this Friday only", "every Friday from now on", "whenever that dish is made"), plan: "already fits" | "changed" | null } and `kept_say`, and the Butler answers in one short line of its own, never "saved", no list read back, never a second message beside a `message`. update_plan answers an empty `message` (no more "The plan already fits that.") when nothing changed. Before the first plan nothing is noted: the next setup question or the plan follows. The saved rules list now opens "Your rules for ...:".
- The menu offer has a `tipSolo` for someone who lives alone ("...a week of meals you already eat, with the grocery list ready. Want that?"); Flock says it instead of `tip` to them.

- Every morning at 9 am: tomorrow's meals, then tomorrow's cart when a grocery app is connected ("Tomorrow's cart on Zepto: ... Remove any, or say order."). The cart is built in the morning, so you have the day to order; a change to tomorrow's meals during the day still updates it. With Order without asking on, it orders then. The first one says "I send this every day at 9 am. Want a different time? Just tell me the time." once.
- Every evening at 7 pm, only when something needs doing tonight for the meals ahead: the prep sentence ("Tonight: soak the rajma for tomorrow's lunch.") and, while a batter or sprouts habit is only assumed, "If you buy batter ready, tell me and I'll add it to the cart instead.". Nothing else, and nothing at all on a day without prep.
- The 3 pm "Tonight's dinner" message is gone. Sunday's note and the order clock are as before.
- "Send it at 8" moves the morning message, to any time of day. "Send the prep at 9 pm" moves the prep message, only between 5 pm and 10 pm; any other time is answered "I can send the prep reminder only in the evening, between 5 pm and 10 pm. Tell me a time in that range.". set_reminder_time takes `which: morning | prep` (none: the morning one).
- Both at the same time are one message: the plan, the prep, then the cart. Set apart again, they are two again.
- The grocery connect line now says "every morning" ("Then I can tell you every morning what is running low.").
- Homes from before (data upgrade 5.6.1.1): the 7 pm message becomes the 9 am morning message and the 3 pm one stops. A home that had chosen its own time keeps it for the morning message; its prep message goes at 7 pm, or, when that time is between 5 pm and 10 pm, at that same time (one message). The first morning message after the update says once "From today I send tomorrow's meals in the morning, and only the prep reminder in the evening." (only when it does go in the morning); new homes never see it.
- get_reminder takes `which: morning | prep` (an old `evening` is the morning one). Routines: `evening-reminder` is now "Tomorrow's meals and cart" at 9:00 (same id, so Flock moves an installed home's row and keeps a time the family chose), `evening-prep` "Tonight's prep" at 19:00 is new, `afternoon-reminder` is removed (Flock removes its row on update).
- Setup's "how it works" names the two messages.
- The app builds again: a type guard in the prep line (`prepClarifyLine`) that `tsc` refused.

A shorter setup.

- Setup starts with one question: "What do you usually eat for breakfast, lunch and dinner? Recall what you had in the last few days too. A voice note works best." A meal you skip drops out of it.
- Then "Anything special?" (a diet, an allergy, a special need), and, as before, any follow-up the planner has, the prep question and a child's name. Then your first plan.
- Who cooks, the cook's days, days off, who decides, who eats where, a child's food and school box, and the grocery apps are no longer asked before the plan. When you mention any of it yourself, it is still saved; a box is planned only when you mention one.
- No setup question is asked more than twice: after the second time with no answer, it is left and setup moves on. A meal question left this way is still planned from what is known.
- A setup that was waiting on one of the dropped questions goes on with the new ones. Starting the setup again follows the new order.
- The Butler never reads or imports your past orders during setup: the Meal Planner reads them itself.
- Groceries come after the plan. With the reply to your OK to the 3-day plan (after the rest of the week), or to a change you ask for in it (after the changed plan): "Want me to help you order groceries for this plan? Even if not, connect your home's grocery accounts and I'll remind you when things need a refill. Which apps do you order on?" It no longer waits for an earlier "later". If the plan has no reply 16 hours after it went, the question goes then, led by "Your week is planned: <week page link>.", in place of asking about the plan again. Asked once: any reply closes it (a reply naming apps still connects them); with no reply, nothing more is said about groceries until you write (no nudge, no evening "connect your grocery app?" line). The old "connect once more" offer is gone.
- Naming your apps is the yes: each gets its sign-in. "Which is your main app?" is never asked: the first app you name is the main one, and once your orders are read it becomes the app you order from most. set_shopping_apps no longer needs `main` the first time.
- The 3-day plan completes the setup: after it nothing is asked as setup and nothing is held open (no confirm, prep or "rest of the week" step; the Butler is never told setup is unfinished). Setup reports done (`done: true`) when you answer the grocery question (or the plan, with nothing left to send), or at the latest from 16 hours after the plan went, after the "Your week is planned" message when one is owed, silently otherwise. After "Not now" with no grocery app connected, how it works names no cart and no ordering.
- The menu offer (`agentInterface.offer`) has a `tip`: the line Flock's guide says once, word for word, to offer this app ("Btw, I can take 'what do we cook tomorrow?' off your plate: ..."), led by what it does for you, not by setting up an app.
- The 3 pm and 7 pm meal messages no longer end with "Do you want to change any of this? Or let's go ahead with this as plan?": they end after the meals (and the prep). A reply that changes a meal, or says ok, works as before. The first 3-day plan still asks "Does this look right?".
- The 7 pm prep is one sentence: "Tonight: soak the rajma for tomorrow's lunch and set the dosa batter to ferment for tomorrow's breakfast." While we don't know whether you make batter or sprouts at home, a line under it (and under Sunday's "Night-before prep") says "If you buy batter ready, tell me and I'll add it to the cart instead.", every time until you say either way. "We buy it" puts it on the cart and stops the reminder; "we make it at home" keeps the reminder and drops the line.
- Batter, sprouts, marinated meat or canned chole in your grocery orders, or one you ask to add to the cart, is taken to mean you buy it ready (nothing is said). What you tell us always wins over this.
- Someone you have not named yet is said as you say them: "Bread omelette for your husband", "Ragi porridge for your little one", "the kids", never "for Husband". The Week page lists them as "Your husband". Parents keep the word you use ("Dad", "Appa").
- When you give their name later, in any reply, the same person is renamed: no second person is added, and saved rules that named them by the word ("Husband doesn't eat onion") now use the name. Your own words as you said them are kept. When it is unclear which person a name is for (two unnamed children), nothing is guessed.
- Refill reminders are off until you say yes. When the first read of a shop's orders finds things your home buys regularly, the Meal Planner asks once: "This is what your home buys regularly: … Do you want me to remind you when things might be running out?" (new operation set_refill_reminders). Nothing found, or a read that failed or stopped: nothing is said. Until a yes, nothing due by its buying cycle goes on tomorrow's cart, shows as Due on the Pantry, and "Order without asking" leaves those lines out (it still orders the rest); what the plan's meals need, and ordering when you ask, work either way. Homes that connected a shop before this version keep refill reminders on (data upgrade 5.6.1).

## 5.6.1

- A new home opens empty again: the 5.6 data upgrade no longer makes a household row on a home with nothing in it. A household row made fresh starts at data version 5.6, so it is never upgraded again.
- The plan notes the planner writes (removed dishes, broken rules) use no long dashes: a colon or comma instead.

- The starting-rows schema and the catalogue list "out" as an event kind again: 5.6.0 added it to the kinds but never regenerated them, so a plan that marked someone out could be refused before it was made.
- The app builds again: the read's raw answer type names `cannot`, which 5.6.1-beta.3 reads but never declared (`tsc` refused the build).

- A complaint about the plan you were shown ("why is there X?", "so many X") changes every planned meal that has it, also when it names no day. A plain question about the plan still changes nothing.
- A dish someone gets only when something else is made (pancakes on upma days) stays their own; it is never what their box always holds.

- Each setup question of the planner's own is asked, and counts as asked only once it was sent.
- Something the planner cannot do is said plainly; it is never saved or promised.
- The Butler sends the planner's message as its own message, word for word, then says anything else it has to add.

- Meals are planned 7 days ahead as soon as your first plan is made, even before you answer it. Before, nothing after the first plan was planned until you answered it, or until its week was over.
- When you say OK to your first plan, the rest of the week is shown as it was planned, with the Week page link. If you change something in the first plan, you see the first plan again, as before.
- While your first plan is waiting for your answer, there is still no Sunday message.

## 5.6.0-beta.2

A simpler cart.

- The Sunday message is now a short summary: next week is planned, with the Week page link, "Want to change anything?", and the night-before prep for the week. The meals of each day are on the Week page.
- The 3 pm reminder is only tonight's dinner. Nothing about shopping is said then.
- At 7 pm you get one shopping message: "Tomorrow's cart on Zepto: milk, curd, onions, about ₹412. Remove any, or say order." Each item is said once, the evening it goes on the cart. Anything still there from before is named after it: "Still on it from before: milk, curd." When nothing new goes on, nothing is said.
- No more questions about what is in stock. An item goes on tomorrow's cart by itself when it is due, once you have bought it three times (or told us how often you buy it), and only if it runs out within a month.
- What a planned meal needs goes on tomorrow's cart, even if you have never bought it.
- The cart is kept until you order it. Only what a meal needed goes by itself: once that meal is over, or when the plan no longer needs it.
- Adding something yourself means it has run out: the pantry shows it due, and buying it starts its count again, whatever the pack size.
- Something bought another way (an order in your shop's history, or "I bought onions") comes off the cart.
- Taking something off the cart means you still have it: it is left alone for one more cycle. Taking off something you added yourself just undoes the add.
- Only paid orders count as bought, on the day they are delivered. An order found in your shop's order history counts as paid.
- An order not paid in 24 hours is marked not paid, and its items go back on your cart. Nothing is said.
- Zepto and Instamart carts are copied in the evening. Blinkit, BigBasket and Amazon carts are built only when you say order.
- Saying order or yes starts the order straight away, before anything about payment.
- On upgrade, old cart lines and the old stock questions are cleared, and every item is worked out again from paid orders. Nothing is said to you.
- Once you have answered your first plan, the rest of your first week is planned with the daily plan, even if it was not planned before.

## 5.5.1-beta.4

- `ARCHITECTURE.md`: the app's own schema decides about its data; a removed or renamed table or column goes at the next start (no approval step any more), so settle the shape before real rows exist.

## 5.5.1-beta.3

- The Meal Planner now comes ready-made: how it works stays just as we built it, and any changes made to it go back on its next update. Your meals, lists, settings and reminders stay just as they are.

## 5.5.1-beta.2

- The order clock now runs once a day, at 9:15. An order nobody paid for in 24 hours, or one stuck being placed for an hour, goes back to the cart on its own, within minutes; the daily run only checks nothing was missed.
- With the order clock turned off, your orders are left as they are, as before.
- Reading a shop's past orders moves on as soon as a step is done, without checking every 20 seconds.
- Needs Flock 0.32.0-beta.1 or later.

## 5.5.1-beta.1

- The kit fields list `shop_reads` among the tables, and `catalog.json` / `row-schema.json` are regenerated: 5.5.0 added the table without them, so the checked-in files were stale. Nothing else changed.

## 5.5.0

The planner reads a shop's past orders itself (shop_reads): a connection with its catalog recipe is listed page by page and read
in code, a browser shop through fresh background jobs; Flock's shop_connected starts a read, read_orders reads again, read_status
says what is running. The reminder leaves out its bought-a-while-ago asks while a read runs. The guide teaches no shop's way of
reading orders. Needs the Flock with fresh wakes and shop_connected (Flock 0.30.1 or later).

## 5.5.0-beta.5

- Back to the 5.5.0-beta.3 content. The earlier step back to older content was a mistake and is undone; only the version moves on.

## 5.5.0-beta.4

- Back to the 5.5.0-beta.2 content: the changes since then are undone, only the version moves on.

## 5.5.0-beta.3

- The app's declared tables include its own dish list (`household_dishes`), so the catalogue and row schema the planner checks a request against match the app's server. The Week page's unused title label is gone.
- The agent guide reads the same; one wrapped line is joined.
- A fresh install starts empty: checking which routines may start no longer saves an empty household row before anyone uses the app.
- The test request's rows (`e2e-rows.json`) carry only the app's own tables: the family lives in the household, not in rows.

## 5.5.0-beta.2

- **One message for a meal change.** "Saved for this Friday only." now opens the updated plan instead of arriving as a
  message of its own first.
- **Asking for a recipe video never changes the plan.** A dish that isn't in your plan gets the link in the reply.
- **The meals are always planned a week ahead.** Every afternoon the planner plans any of the next 7 days that has no meals
  yet, so tonight's dinner and tomorrow's meals are always there. A home whose first week ran out gets its next 7 days on the
  next afternoon run. Days already planned, and your own changes, are never touched.
- **Sunday is a reminder of the coming week.** The Sunday message shows next week as it is already planned, with the Week page
  link; it only plans a day of it that has nothing yet.
- **Soaking is said the evening before.** When tomorrow has rajma, chole, idli or anything else that needs soaking, fermenting,
  marinating or curd set overnight, the 7 pm reminder says so: "Tonight: soak the rajma for tomorrow's lunch."
- **Nothing that needed last night is planned for today.** The planner is told not to pick a dish for today that needed
  soaking or fermenting overnight. Ask for one today and the reply says why and offers the next day: "Rajma needs soaking
  overnight, so not tonight. Put it on tomorrow's dinner instead?" Say it is soaked already or canned, and it is planned as asked.
- **Six kinds of work ahead, each said in time.** Soaking, batter, sprouts, dough, marinating and curd. Sprouts made at home
  are said two evenings before: "Tonight: soak the moong for Saturday's sprouts." Dough the evening
  before: "Bhatura dough: make it tomorrow morning, or tonight."
- **Made at home or bought ready, your way.** The planner keeps whether you make batter, sprouts, curd or marinated meat at
  home or buy it, from setup, from anything you say, or from your reply on Sunday; your latest word counts. Curd is taken as
  bought unless you say you set it at home.
- **Bought ready means it goes on the cart.** Dosa batter, sprouts or curd for a meal in the next 3 days is asked about in the
  shopping message ("Idli dosa batter, for tomorrow's breakfast") only when it may be running low. No reminder line for it.
- **One prep question in setup, in place of the cook's time.** When your dishes have dosa batter or sprouts, setup asks once
  whether you make them at home or buy them ready. The cook's visit time is no longer asked.
- **Shorter reminders: no more questions about dishes.** The 3 pm reminder no longer asks "Yesterday's plan had X, which was
  new. Did you make it, did you like it…?" and the 7 pm one no longer asks "Tomorrow's new dish: OK to make it, or swap?".
  The reminders are the plan, the prep and the shopping. Tell the planner how a dish went any time and it is still kept.
- **Sunday's message lists the week's prep, one entry per task.** "Night-before prep: soak moong for sprouts Sun–Fri ·
  marinate chicken Mon, Wed, Sat · soak rajma Fri".
- **The days not shown are named.** A plan message lists 5 days at most; the rest now say which days they are: "Saturday and
  Sunday are on the Week page."
- **A meal's days are when you eat it.** "Our cook comes Monday to Saturday" or "weekday breakfast is idli or dosa" no longer
  turns breakfast into a weekday-only meal; the dish keeps its days, and "we have breakfast every day" sets it back.
- **One meal said two ways is kept whole.** "Idli or dosa on weekdays, poha on weekends" keeps both.
- **Batter is one item.** Idli and dosa both need the one "Idli dosa batter", asked about once.
- **"We use canned chole" is remembered.** Said any time, it is kept as how you make chole: no soaking line comes for it
  again, and a dish with more than one step (chole bhature) keeps its other line ("Bhatura dough: make it tomorrow morning,
  or tonight.").
- **A dish can need more than one step.** Chole bhature gets both lines: "Tonight: soak the chole for tomorrow's dinner
  (Chole bhature)." and the bhatura dough line, each at its own time.
- **No new sprouts made at home for tomorrow either**: the planner is told sprouts need two nights.
- **"OK" after the first plan is understood.** A short yes right after the first plan ("ok", "looks good", "👍") now counts
  as approving it, so the rest of the week gets planned.
- **No dish two days running**, also when one is at lunch and the next at dinner (rajma Saturday lunch, then Sunday dinner).
- Requires Flock 0.29.1.

## 5.5.0-beta.1

- **A person who joins connects their own grocery apps, in the group (owner, 10 Dec).** After "Which apps do you order
  groceries on?", Butler offers once to connect the apps they named, in the group. It is always a new account of theirs, even
  of an app the house already has: every account's orders count for the pantry. A no or "later" ends it.
- **Grocery sign-ins use Flock's phone sign-in** (`/api/internal/agent-browser/mcp-sign-in`, `anotherAccount: true`), for a
  joiner and for the spouse's own account. Butler asks for the number and the one-time code in the chat it is in, a group
  too (owner, 10 Dec: a trusted group). Before, the planner named a connector hand-off that Flock refused (`zepto-mcp` is a
  catalog connector, not a skill), and Butler then handed the sign-in to the Flock Assistant.
- **Their sign-in is kept as theirs.** `set_shopping_apps { signed_in }` with a joiner's name records it under them
  (`joiner:<personId>`), or under their person in the household when the owner named them (a spouse who joined). The
  house's main and fallback apps never change; a new app of theirs joins the house's connected apps, so its orders are read.
- A spouse who joins and answers the connect offer is not asked for their own account again by the planner.
- Needs Flock 0.29.1 or later (the joiner headers).

## 5.4.0-beta.2

- **A person who joins the family gets their own Meal Planner setup.** Flock tells the app who is asking (its joiner
  headers); the joiner is asked one question by name, "Which apps do you order groceries on: Zepto, Blinkit, Instamart,
  BigBasket or Amazon? Or none?", and their answer is kept as theirs (`joiner_apps`, [] for none or a skip). Naming apps
  only saves them, and the household's own apps never change. The household's setup questions are never theirs.
- **Connecting a joiner's grocery apps waits on a decision:** the step is built but off (`JOINER_CONNECT_STEP`).
- The old `setupJoiner` questions are gone: `agentInterface.setup.joiner` declares the joiner's tools (status, joiner_apps).
- The owner's setup is unchanged. Needs Flock 0.29.1 or later (the joiner headers).

## 5.4.0

Release of 5.4.0-beta.1; requires Flock 0.29.0.

## 5.4.0-beta.1

Stage beta of 5.4.0-exp.1 to 5.4.0-exp.3 (below), for test Flocks. Needs Flock 0.29.0-beta.17 or later (app-started routines).

## 5.4.0-exp.3

- **The planner starts its own routines when it is ready.** The evening reminder starts once a grocery app is connected or a
  plan exists; the afternoon and weekly ones start once a plan exists. After that, the person's settings rule.
- **Groceries come first in setup.** "Which apps do you order groceries on?" is the first setup question, before who cooks,
  followed by one connect offer. It is not asked again after the first plan.
- **No plan, no noise.** With no meal plan yet, the 7 pm reminder is about the pantry only and the 3 pm one says nothing.
- **A declined connect offer comes back once,** after you OK the first plan: after the rest of the week and the Week page
  message, never beside the first plan's own question.
- **The time is asked once.** "I send this every day at 7 pm. Want a different time?" is asked a single time, and
  `set_reminder_time` changes it.
- **Existing homes with no grocery app are asked to connect once.**
- Requires Flock 0.29.0.

## 5.4.0-exp.2

- **Saving and re-planning are two steps.** What you tell the planner is saved at once ("Saved: …"), and the plan is no longer
  changed in that same reply. A change for one meal says "Saved for this Saturday only." When the change needs the plan
  updated, the planner names the meals it needs ("this Saturday's lunch only", "upcoming lunches"), and the Butler asks for
  the update of exactly those straight after, then sends the "Updated the plan: …" message (or "The plan already fits that.").
- **Several messages in a row, one update.** Each message is saved as it comes; once there is no newer message, one update
  re-plans exactly the meals all of them changed: a meal you changed this time, and the planned meals a new rule is about.
  An option, or something about no planned meal, needs no update.
- **Nothing is lost.** If the update fails, you are told and nothing is forgotten; a rule saved while the update runs waits for
  the next one. If no update is asked for, the next plan shown or asked for ("what's for lunch tomorrow", "plan next week")
  is brought up to date first.
- The setup's own plans are as before: the first three days, a change to them while they wait for your OK, and the rest of
  the week after your OK.

## 5.4.0-exp.1

- **Firm rules are saved as rules.** The read carries one worked example per kind of hard rule (a count, a pairing, a
  limit, a never, an only, a box's fixed items, a box that takes another meal's dish), and the check has the same kinds as a
  checklist. A part of the answer the model writes as null is read as absent, and a list where text is wanted is read as its
  items, so the call no longer fails on them.
- **The first plan is three days, and you say when it is right.** It starts at the first meal at least four hours away
  (today before 4 pm, else tomorrow) and ends with "Does this look right? Tell me what to change, or say OK, and I'll plan
  the rest of the week." Each change shows the three days again with the same question. Only an OK plans the rest of the
  week, and then a separate message gives the Week page link, with the link as the last line.
- **Plans read like a menu.** Day names in italics, a "• " before each meal, and each box right after its meal: Breakfast,
  Aarav's breakfast box, Lunch, Aarav's lunch box, Dinner. Asking to see the plan shows today and the six days after it.
- **A box with no time sits where its name says.** "Evening snack" goes in the evening, a "lunch box" with lunch, and a box
  whose name says no time ("School snack box") with breakfast, as it is packed in the morning: never after dinner, and a
  first plan made in the evening starts it tomorrow. The check after each read also gives such a meal its time.
- **The Meal Planner's words reach the chat as written.** The Butler posts every plan and answer word for word and never
  writes a plan of its own.
- **Something new about how you eat re-checks the plan.** "We make dinner a little fancy, pasta or burgers in the air fryer"
  is saved, and the planned meals it is about are looked at again on just that, the rest left as they were; when they
  already fit, you are told "The plan already fits that."
- **Saved for as long as you meant.** A habit or rule is kept for the household; one occasion ("office dinner on Friday",
  "Dad is away Friday to Sunday") changes only that occasion; something not about meals saves nothing; when it is not clear,
  you are asked. A dish asked for a day is never made a weekly rule.
- **Telling the planner something is not saying OK.** A line about how the household eats, sent while the first plan waits
  for your OK, is taken as a change to the plan, not as acceptance.
- **A box that changes with the family's meal.** "His breakfast box has pancakes only when we eat upma; otherwise he eats what
  we eat" is kept as one rule on the box, in your words, and each box is planned and checked against it: pancakes on upma
  days, the family's breakfast on the others.
- **One line per thing said.** A rule said once is answered with one "Saved: …" line, never the same rule twice.
- **A rule for the whole family re-checks everyone's plates,** each person in it, not only the meal as a whole.
- **The link is the last line.** The Week page link always closes its message.
- **The plan is the model's best round.** A hard rule still broken after the last round is logged, never taken off by code:
  the plan is the model's best round.
- **A lasting change replaces the earlier rule for that meal.** "Dad takes two plain parathas at dinner", then "he will also
  eat what we make, unless it has egg; then paratha for him", leaves one rule: he eats the family's dinner, with parathas when
  it has egg; never the old rule beside the new one. A one-time change ("just this Saturday") leaves the lasting rule as it is.

## 5.3.2

- **"Start again" starts the setup again.** "Let's start the meal planning from the start" clears the setup answers and asks
  the setup questions afresh, instead of answering as if nothing had been said. A plain change such as "change Saturday
  dinner to rajma" is never read as a restart.
- **A separate box is its own meal.** A bus snack, a tiffin or a snack box that Aarav has apart from the meals is a meal of
  its own, with its own time and its own people. A tiffin that is just a packed lunch stays part of that lunch.
- **One person, one entry.** "My dad has lunch at home" goes onto the dad you already have, not onto a second one.
- **Changing one meal changes one meal.** "Make it paneer for Aarav's dinner" changes that meal for that person, as asked,
  and leaves the rest of the plan as it was.
- **This time, from now on, or an option.** A line about a meal is kept for this one time, kept for every time from now on,
  or kept as an option, and the reply says which: "Saved: every Friday from now on." When it could be either, you are asked;
  a meal not planned yet ("can we do paneer on Friday dinner") is asked too, and "Just this Friday" keeps it for that Friday.
- **Everything saved is said.** Each thing a message saves, changes or removes gets its own line, worded from what was
  saved: "Aarav doesn't like the bottle gourd" is answered "Saved: no bottle gourd for Aarav.", beside the Friday line.
- **Options come round now and then.** "Add this rice for Saturday lunch option" puts the dish on your list of Saturday
  lunch options ("Added to your Saturday lunch options."); it is cooked now and then, about every two weeks, not every
  Saturday and not never.
- **A dish brings its pairings along, and what is saved can be seen and removed.** "Whenever this rice is made, no egg curry
  or boiled eggs, and steamed rice for dad" is kept with the dish, once you say "Every time"; said about this Saturday's
  meal, you are asked first. Ask "what have you saved for Saturdays?" and you get the
  list, in your own words, and can remove an entry by its number.
- **Each of you connects your own grocery account, or says no.** When one of you has connected a grocery app, the other
  adult is asked whether to connect theirs too: the Meal Planner says the question itself, word for word, in the chat it is
  in (the family group), and counts it as asked only once Flock has said it. On a yes, the sign-in is for their own new
  account (never the one already connected) and goes to their chat with the Butler, and the group hears one plain line. It is asked once,
  with at most one reminder the next day, and the setup is never held open waiting for someone who has not written. A snack question is no longer taken as
  feedback on the plan. The grocery question comes only after a reply about the plan, in the same message, never in place
  of the answer to what you said ("khichdi sometimes on Sundays" gets "Added to your Sunday dinner options.").

## 5.3.2-beta.1

- Test release for the host app build check on staging. No changes for families.

## 5.3.1

- **A change shows only what changed.** "Can we make it curd rice for Aarav for dinner" answers with tonight's dinner as
  it now is, not the whole week. The whole plan comes when a change touches more than half of the planned meals ahead, or
  when you ask to see the plan.
- **The words match the meals shown.** "What's dinner tomorrow?" is answered about tomorrow's dinner, the one shown, never
  about another day's dishes.
- **One meal asked, one meal changed.** "Curd rice for Aarav for dinner", with no day said, changes the next dinner still
  ahead (tonight's, else tomorrow's), not the dinners after it, and adds nothing for anyone you did not name: everyone
  else's plate stays as it was.
- **The first plan starts where your day is.** Made before 4 pm, it starts with tonight's dinner (today's breakfast and
  lunch are already decided); from 4 pm, it starts tomorrow. A "what should we cook today?" during the setup questions is
  still a quick answer, not the first plan.
- **Your clock, not the server's.** "Today" and the 4 pm cutoff are read in India time (Asia/Kolkata), so a server running
  on UTC no longer starts the first plan on the wrong day.
- **The Week page link only with the whole plan.** The first plan, the weekly plan, and "send the week" end with the Week
  page link; "what's for dinner tonight?", a one-meal change showing only that meal, and a quick plan during the setup
  questions no longer do.
- **What you ask for a meal is checked.** "Change Thursday's dinner to something with paneer" is checked against the meal
  that comes back; a meal without paneer fails and is planned again, instead of being said as updated.
- **What you ask for a meal stays on it.** The ask is kept on that meal (the newest four), and every later plan of it, such
  as a new rule over all dinners, keeps and checks it. Asks add up: "no spinach for Navi" after "something with paneer"
  keeps both, and where two clash the later one holds. Editing the meal yourself on the Week page clears them.

## 5.3.0

- **The setup questions always finish.** Asking for a plan before the questions are done ("what should we make today?")
  gets a quick plan for just those days, ending with "I have a few more questions so I can plan your full week properly.
  Shall I continue with them?". Yes goes on with the next question; "not now" pauses them until the next plan you ask
  for offers them again. That quick plan is never taken as the first plan.
- **The first plan is the whole week.** Once every question is asked, the first plan covers 7 days from the first plan
  day. There is no separate "rest of the week after you say it works" step: one question about the plan, then the
  grocery apps.
- **A question counts as asked only when it was sent.** A setup question handed to Butler closes on the next reply only
  when Butler actually asked it; a reply to something else (a plan sent instead) leaves it open.
- **Words go under whoever said them.** In a family group, a line from your spouse is saved as theirs, not yours;
  greetings ("Yo", "hi") are not saved as anything you said.
- **"Later" means later.** "Breakfast we can decide later" or "leave breakfast" stops the breakfast questions for the
  setup, and breakfast is not planned until you ask for it. An answer that names a few dishes counts; no "anything to
  add?" after it.
- **"Why is this in the plan?" gets an answer.** Ask why something is there and you hear where it came from and who said
  it ("Sameer said the child takes a separate school lunchbox"), with an offer to change it, instead of the plan again.
- **Your child's name.** A child known only as "my toddler" or "the kid" has their name asked once, early, and the plan
  uses it from then on.
- **A skipped meal leaves the plan.** Skip a meal ("leave breakfast") after a plan already has it, and it is taken off
  from today on (past days stay), so no later reply shows it. A meal whose question was answered is never treated as
  skipped, so homes set up on 5.2.2 keep their plan.
- **Less of the same week.** When the plan's variety check fails without naming meals, the meals that repeat dishes are
  planned again. A change you ask for still changes only the meals you named.
- **Who decides the meals is asked.** The setup counts the people you told it about, not only the family list, so "who
  decides what's made", and whether your child eats the same, are asked. Correcting the cook's meals ("lunch and dinner
  only") replaces what was saved instead of keeping both.
- **Your spouse is one person.** With a Flock that sends each speaker's relation, "my husband" from the setup takes your
  husband's name when he first writes, instead of becoming a second person.
- **Only the meal you asked about.** "What's for dinner tonight?" shows tonight's dinner, not the whole week.
- **The next question is its own message.** With a Flock that posts the planner's message itself, the next setup
  question (grocery apps) comes as a separate message instead of at the end of another answer.

## 5.2.2

- **Needs Flock 0.27.0.** The evening reminder relies on Flock splitting a reply on `---` lines, which first ships in Flock 0.27.0. Older Flocks keep 5.1.1 until they update. No other change from 5.2.1.

## 5.2.1

- **Setup finishes after "later" on connecting a grocery app.** Once the offer to connect Zepto (or any named app) is
  made, the family's next reply answers it, whatever it says ("later", "no", or something else), and the setup ends.
  Connecting stays open: say "connect Zepto" any time.

- **The evening reminder's two messages arrive as two.** The reminder tells the Butler to put a line with only `---` between them; Flock (with its routine split) sends each part as its own WhatsApp message.

## 5.2.0

- **The evening reminder is two plain messages.** First tomorrow's meal plan, always Breakfast, Lunch, Dinner in that
  order (a snack or a tiffin after the meal before it), and "Do you want to change any of this?". Then, only when there is
  something to say, the shopping: what is on the cart, and the items bought a while ago in one numbered list you answer
  together ("1 3 2 5 4", in words, or a voice note). The 15:00 reminder works the same way.
- **No more "Do you have …?"** listing every ingredient of every meal.
- **No question card in the family group or on WhatsApp**, where it showed as broken text; the stock check is the
  numbered list everywhere.
- The Week page and the week's plan message list a day's meals in the same order.

## 5.1.1

- **Each person's food needs, checked gently.** When someone asks to add an item that a need they told the Meal Planner rules out (no nuts for one person, say), Butler checks once and does what they answer. It never refuses. This used to live in Butler's own notes (Butler 1.13.0).
- **A cart in a message is a numbered list**, so anyone can say "take off 3".

## 5.1.0

Release of 5.1.0-beta.1 to beta.3 below (owner-tested 2026-12-03).

### 5.1.0-beta.3

- Shared into a family group, Flock now says who set up the Meal Planner there and what it is for; the Meal Planner's own
  message to someone new is only its question: which grocery apps they order on, offering to connect them.
- The Week page lists a day's meals in your order (Breakfast, Lunch, Dinner), not the order they were planned in.

### 5.1.0-beta.2

- A day nobody cooks no longer keeps setup open: when Sunday dinner is ordered in on the cook's day off, it is saved as
  ordered in and shows so on the Week page, and a day with none of your meals on it counts as planned. Setup goes on to your
  grocery apps instead of offering to finish the week again.
- Shared into a family group, the Meal Planner's first message to someone new says what it is and asks which grocery apps
  they order on, offering to connect them, in one plain message with no link.

### 5.1.0-beta.1

On top of 5.0.0. Builds 5.0.0-beta.5 to beta.8 below were test builds of these changes.

### 5.0.0-beta.8

- A meal made especially for someone always says who it's for: no more "Paratha rolls for ," with a blank name, and a
  child's box or your own lunch is no longer lost when a plan is fixed up.
- When you tell me about your own meals ("I pack the lunch we make at home"), you're added to the family right away, so your
  lunch is planned before you've even told me your name.
- When I fix a few meals, I keep in mind how your week runs, like the cook's day off.

### 5.0.0-beta.7

- Once you've given feedback on the first plan and moved on, I can offer to share it with your partner, even if you never
  said "looks good".
- "We have a cook" is enough to start asking about her: which meals she makes, when she comes and how much time she has.
- After you sign in to a grocery app, your past orders are read quietly in the background, all the way back, not just the
  latest page. Amazon orders are read too; something bought only once never lands on your list.

### 5.0.0-beta.6

- A person's own dish says how much in its name ("Four boiled eggs"), and the plan no longer repeats it as a note after the meal.

### 5.0.0-beta.5

- "Looks good" moves things on, also when you ask something else in the same breath ("this looks good, what next?").
  "Let's go with this for now" and "we'll decide on Saturday" accept the plan as it is and save nothing else.
- Ask for more days ("the whole week", "till next Saturday") and I plan them, in the same message as any change.
- Talk that isn't about food (school, classes, sign-ins, sharing) never changes your plan, and a meal you've already seen
  changes only when you ask, or when something you just told me breaks it. Every change comes with its message.
- What you buy and how often is never turned into a meal rule: order history stays with the shopping lists.
- A change for this week stays this week's. A new wish about something I already know updates it instead of adding a second
  one, and when two wishes clash I ask you once which one stands.
- I never ask again about something I've asked, you've answered, or you've settled for now.
- Your usual roti or rice at a meal is never counted as the same dish too often.
- "What's the plan?" gets the app's plan, in any chat.
- Once you accept your first plan, I can offer to share it with your partner, so you both can plan the weekly meals together.
- The "Evening reminder" that ran as Zepto connected was Flock's (reading the new orders under the reminder's name), fixed in
  Flock; nothing changed here for it.
## 5.0.0

- The new Meal Planner, released: everything in 5.0.0-beta.1 to 5.0.0-beta.4, unchanged.
- Needs Flock 0.25.0 or newer.

## 5.0.0-beta.4

- Your meals show in the order you eat them: breakfast, lunch, then dinner, with any extra meal at its own time.

## 5.0.0-beta.3

- Faster replies and smarter plans: I read your messages quicker, and plan and fix the week with a sharper thinker that
  costs far less.
- I never run out of room to think halfway through, so a reply always comes.
- Needs Flock 0.25.0-beta.12 or newer.

## 5.0.0-beta.2

- Replies come faster: I plan the rest of your week only once you're happy with the first days, and in the same go.

## 5.0.0-beta.1

- Rebuilt from the ground up: I plan the week myself from how your family really eats, keep your cook's time in mind,
  and fix what doesn't suit you before you see it. Everything since 5.0.0-exp.1 below is in it.
- Needs Flock 0.25.0-beta.11 or newer.

## 5.0.0-exp.7

- I plan the week myself and stop asking you to pick dishes or days. You change anything you like once you see the plan.
  I only ask when two of your own wishes clash, and your answer sticks for next time.

## 5.0.0-exp.6

- What you eat "mostly" stays a habit, not a rule for every meal, so a pulao night you picked stays in the plan.

## 5.0.0-exp.5

- When you ask for a meal a certain way, like "just ragi dosa for Appa", I keep it that way.

## 5.0.0-exp.4

- A meal you eat out or order in stays that way: I never plan food for it.
- Dishes have their everyday names, like "Bhindi sabzi", and your usual roti and rice stay as you make them.
- Something someone wants now and then comes now and then, not at every meal, and a yes about one meal stays about that meal.

## 5.0.0-exp.3

- A message I could not read right away is read again with your next one, so nothing you tell me gets lost.

## 5.0.0-exp.2

- A cook who comes twice a day keeps both visits, each with its own time and meals.

## 5.0.0-exp.1

- A fresh start for meal planning: tell me about your home again in a short chat, and I'll keep what you say in your own words, for each person or group.
- Every plan is checked for each person, the cook's time and variety, and I keep improving it until it fits what you asked.
- Every dish is a real dish, like "Moong dal" or "Bhindi sabzi", never just "Dal" or "Sabzi".
- When you tell me what to change, I fix those meals, and any other meal that now goes against what you said.
- Dates you mention, like "next Friday", are worked out from the calendar.
- No more Family page: tell me in chat about your family, and the plan shows the result.
- Each person's food is planned and checked for them: a meal only for who is actually there, and a little something made just for one person when it suits them.
- Your own meals of the day, like a Sunday brunch or a festival dinner, and the days you order in, are planned as you have them.
- What you tell me about your home is kept, every bit of it: your cook's times, who takes a tiffin, who eats out, and what each person needs.
- I always ask whether anyone eats differently before your first plan.
- Send your changes in one message or several in a row: I take them together.
- After any change you get the whole plan again, day by day, so nothing looks missing.
- Ask about the plan ("where did Friday go?") and I answer from it, with the whole plan.
- Notes only when someone's plate is different that day, never "less oil" on every meal.
- Repeats like the same sabzi or dal too often, or carrot two days running, are caught and changed.
- A small change stays small: only the meals you named, and any meal that goes against what you just said.
- Something you already told me during setup is never asked again; I only ask what's missing.
- Fixing a few meals is quicker now: I look again only at the meals that need it.
- A dish you keep for a set day, like khichdi on Friday, stays on that day.
- Someone's usual dish, like oats for grandpa in the morning, comes as their own dish, and everyone else still gets the family's breakfast.
- On a fasting day, the person fasting gets no plate at those meals.
- During setup I ask once what time your cook comes and how long she has, so the plan fits her time.
- When something in the plan could go either way, I ask you one quick question about what you prefer, and remember your answer for every plan after.

## 4.6.2-exp.11

- When you ask for changes, I make them in one go and keep working on the plan until it does what you asked. If I can't, I ask you one question instead of saying "I couldn't get this in yet" again and again.
- When you tell me something to remember, like a visit, I say back what I noted, with the dates.

## 4.6.2-exp.10

- I keep a checklist of what your family asked for (like "rajma twice a week" or "lunch is roti and one sabzi") and plan to it.
- Each plan is checked plate by plate, for every person, for the cooking time, and for variety across the week. I keep improving it until it fits.
- If two of your wishes pull against each other, I ask you one clear question instead of guessing.
- A small change only touches the meals you asked about.

## 4.6.2-exp.9

- When you tell me what to change, I first work out each thing you asked, with the real dates ("next Friday" is the Friday after this week's), then change only those meals.
- After saving, I check each thing you asked against the plan. If one didn't go in, I try once more, and tell you plainly if it still isn't there.
- My replies are short: the meals I changed, a line for anything I kept or couldn't do, and a question if I have one.
- Reading your messages costs less now, with the same care.

## 4.6.2-exp.8

- "Sometimes we order in" stays a note for me, not a skipped meal. Set days out or in are still planned around.
- For each meal I decide whether it is cooked, ordered in, eaten out or skipped, and who is at the table, with your words in front of me.
- "Usually eggs, sometimes with roti" gives two plates, and I pick real egg dishes for them.
- Visiting parents stay a group with their own needs; I no longer invent a person for them.
- Before I save something big (a meal off for good, a strict rule, a new person, a long stay), I check it against your words once more.
- Boxes and someone's own meal are chosen with the rest of the plate.
- The Butler only says the plan is ready once it really is.

## 4.6.2-exp.7

- Plans come together with far fewer behind-the-scenes steps: I check each meal the same careful way, just all in one go.
- When you change several meals in one message, I fit them all into the week together.

## 4.6.2-exp.6

- I decide what goes on each plate myself, with your family's words in front of me. When something looks off (a dish someone
  avoids, the same dish twice, something new past your weekly number), I take it as a hint, not a rule.
- When visitors keep a food rule, I can keep a dish for the family and give the visitors their own, or pick something everyone
  eats.
- Your changes go in as you ask. If I spot something worth a second look, I check once and then go with what fits.

## 4.6.2-exp.5

- When you comment on the plan, I look at the whole week and change what needs changing myself: say a dish comes too often
  and I move one of its days to something that fits.
- Not every comment needs a change. If something stays, I tell you why in a line.
- After a change I check the rest of the week, and fix anything the change made worse.
- If I really can't tell what you mean, I ask you one short question.
- The plan you're setting up counts as agreed once your changes are in.
- When we set up, I ask what you generally eat for breakfast, lunch and dinner in one go. The last few days are just examples.
- How often a dish comes and how it's spread over the days is judged for your family, not by a fixed weekly count.
- A dish you take off someone's plate stays off that meal.

## 4.6.2-exp.4

- While setting up, I plan the next days only after you have seen the first ones and said they work (or told me what to
  swap). If you didn't get them, I send them again first.
- The plan's messages now reach you even when a reply goes astray.
- A festival you keep is mentioned only in a week it falls in.
- A question about a meal's plate is asked once, never again under a plan.
- Your days are now planned together in one go, then checked, and only a meal that doesn't work is looked at again.
- A meal type you named ("some days aloo, some days beans") is planned as a real dish, like Jeera aloo or Beans sabzi.
- A dish you have twice a week is spread out, never on two days in a row.
- If planning takes longer than usual, I tell you so, and never send a rough plan instead.
- When you name a meal and what you want there, I change it. I only mention meals you asked about.

## 4.6.2-exp.3

- Experiment: each meal's dishes are now picked by reading your own words for that meal, who is eating, the week so far and
  the cook's visit, from your own dishes and a few that fit your plates. Every pick still keeps your food rules.
- Each meal is checked in small, simple questions (does it suit each person, is it too soon again, is it a full meal for you,
  is it fair work for the cook), and the plan is judged from those.
- A dish saved for one person stays theirs; it is never used as the family's dish.
- No dish is planned that nobody at the table can eat.
- When a visit's start could be either of two days ("next Friday"), I ask once which one.
- A change you ask for one meal changes only that meal. If other days would change too, I ask first.
- A note you said needs no planning is no longer shown on every meal.
## 4.6.4

- Setting up with none of your dishes known: "suggest some", "I don't know" or "leave it for now" plans the first days with
  new dishes like a home kitchen's, once, instead of asking again and again.

## 4.6.3

- The setup starts with "Who does the cooking at home: you, someone in the family, or a cook?", now that the sign-up page
  no longer asks about help at home. A cook you name is saved as your cook, so her meals, times and days off are asked next;
  "I do" or someone in the family is not asked about again. A home whose sign-up already named a cook skips it.
- No question about what your home eats: the past week's dishes and "does anyone eat differently" cover it.

## 4.6.2

- Every change to the plan goes through one check before it is saved: only the meals the change is about can change, every changed meal is in the reply, no one gets two plates, and the family's food rules hold on every plate.
- A rule said for a group, like "no eggs when my parents are here", holds for the people in it.
- How often a family dish comes is judged from the family's words, and a habit is counted once.

## 4.6.2-exp.2

- A food rule said about visitors as a group ("no eggs when my parents are here") holds for each of them by name once you
  tell me who they are, on every plate at the table, someone's own dish too.

## 4.6.2-exp.1

- Experiment: every change to your plan now goes through one checked step before it is saved. A change you ask for changes
  only the meals it is about, and every meal that changed is in the reply. Nothing is saved if a meal would break a food rule,
  give someone the same dish twice, or be harder than usual without a note.
- A small change to how a meal is plated no longer redoes other days' meals that still fit.
- "Rajma chawal twice a week" said about a meal's plate now counts: the week has it about that often.
- No dish twice in one day where the plan can change it; a dish someone can't have during a visit stays off their own plate too.

## 4.6.1-exp.4

- Experiment: how often you have a dish ("rajma chawal twice a week") is understood from your words and the week is planned
  to it. Someone's own dish comes about as often as you said and at the meals it suits, beside the family's food, with no
  extra rules of ours on top.
- A plate you name with its rice ("rajma chawal") keeps one rice. Someone's own dish (two phulkas) stays on a meal you set by
  hand. No "which day?" question about a change that was already made.

## 4.6.1

- A change you ask for changes only that meal; anything else it makes worse is asked about, never changed quietly.
- How much cooking a visit takes is judged as a cook would do it, with dishes cooking side by side and shared prep counted once.
- A habit like "curd rice when he's tired" comes about as often as it really does, however many times you mentioned it.
- What you asked for is always in the reply; a time correction is acknowledged; "no nuts" said once.

## 4.6.1-exp.3

- Experiment: a habit like "curd rice when he's tired" comes about as often as it really does, once or twice a week where it
  fits, never twice a day and never beside the rice it stands in for, however many times you mentioned it.
- How long the cook's morning takes is estimated as a whole (rice in the cooker while the sabzi cooks), not dish by dish, so
  a usual morning no longer reads as hours of cooking.

## 4.6.1-exp.2

- Experiment: a change to one meal changes only that meal, picked to fit the rest of the week and that day. If it makes
  something else worse (the same dish two days apart, a day short of what someone needs), you get one short question
  instead of surprise changes ("Bhindi is now on Wednesday and Friday. Want me to swap Friday's?"). A new food rule still
  updates every meal it affects, each one listed.
- How much cooking a meal is now counts the real work: roti and chapati from one dough, or rice and curd rice from one pot,
  cost little more than one of them; a dish with its own pan and new ingredients counts in full.

## 4.6.1-exp.1

- Experiment: when you change one meal, only that meal changes, plus any meal your change made wrong (a rule it now breaks).
  The rest of the week stays as you saw it. Every change you ask for shows in the reply, and a plate you set yourself can be
  set again ("that's it"). A correction like your cook's new time is acknowledged. "No nuts" is said once, and a food someone
  likes only counts at the meals it is eaten at.

## 4.6.0

- One set of dishes per meal: each person's plate and any packed box come from it, with that person's own rules on their days. Saved homes move over on update with nothing lost (from 1.0.x on).
- Every change, from the weekly plan to a swap you ask for, goes through one check: each plate as it will be served is scored, improved, saved, and every changed meal is told to you.
- A dish type never shows as a dish; a dish we don't know yet is checked before it joins your family's list.
- The Week page shows the same notes as the chat: who a dish is for, someone's variation, a packed box, a fast.

## 4.6.0-exp.2

- Experiment: the plan we check is the plan you get. Every change, from the weekly plan to a swap you ask for, a side you
  add or a day you set by hand, goes through the same check: each person's plate as it will be served, scored, improved, then
  saved and told to you. Every meal that changed is in the message. A meal that is a lot of cooking first gets a lighter
  version (a quicker dish of the same kind, the family's dish in place of someone's own, a side less, a day with more time);
  if none works we keep it and say so, or ask once when it is a lot ("Thursday lunch needs about 1h45 of cooking. Is that OK,
  or should I keep it simpler?"). Your answer is remembered for that meal and day only. No one gets two plates, the same dish
  does not come at lunch and dinner on one day, and a note about one dish shows only where that dish is.

## 4.6.0-exp.1

- Experiment: each meal is one set of dishes. Someone's own dish or packed box comes from that meal on its days, shown on the
  meal's line ("Lunch: Rice, Sambar. Sam's box: ..."). The plan always names a real dish, never just "sabzi" or "dal": it picks
  one of your dishes of that kind, or a common one. Dishes you make that we did not know are kept as yours. Your saved
  meals, boxes and dishes carry over as they are. The Week page shows the same notes as the chat: who a dish is for, who
  skips it, someone's own way of having it, a packed box on its days, and who is fasting or away.

## 4.5.0

- One read of each new message (no re-read of the whole chat); the family's words read into structured plates, frequencies, rules and people, with code checking and applying them. Every planned meal is scored and repaired before it goes out (small fixes, then planned anew, then one question only when a must-keep rule is at risk). Visitors on a stay always at the meals, a packed lunch box always planned, one person never in two slots for one meal, protein from many foods in turn, duplicates folded, history kept bounded.

## 4.5.0-exp.15

- Experiment: changes to your usual week ("no tiffin tomorrow", "we eat out Saturday night", "guests for Sunday lunch", "Monday
  mornings are a rush") are saved for just that meal, day and person, and the plan follows them there only. Someone's own
  dish shows on the meal's line ("Dinner: Chapati, Palak dal. Leo: curd rice") only on the days it comes.

## 4.5.0-exp.14

- Experiment: visitors staying are always counted at the family's meals, and a child whose lunch is packed for school always
  has her lunch box. Protein comes from many foods in turn (dals, curd, eggs, paneer, beans and more), each a few or many days
  a week as is usual, so no one food comes every day. A dish that cannot be on its day can move to another day. Things the
  plan cannot measure (like "less spicy") no longer count against a meal.

## 4.5.0-exp.13

- Experiment: every meal is checked before the plan goes out and fixed when something is off: a dish someone cannot have is
  swapped for the closest one they can, a plate missing its usual part gets it, a meal that is too much work gets simpler.
  A change is kept only when the week as a whole gets better, so variety is never traded away for one thing. You are asked
  only when a food rule or a health need would be at risk, or two things you said cannot both hold, and at most once per plan.

## 4.5.0-exp.12

- Experiment: a school box you mention is always planned, and the child is not counted at the home lunch. When you name the
  people of a group ("my parents are Dev and Zara") they take its place, with its rules and visits; no one appears
  twice and nothing is left of someone removed. A dish you swapped out is not suggested again. Someone with their own
  breakfast every day is not counted at the family's. Plans are checked meal by meal and person by person before they go
  out, against your own way of having each meal.

## 4.5.0-exp.11

- Experiment: "next Friday for 10 days" starts on that Friday, always. A free breakfast day keeps to everyday dishes week
  after week (plain idli again, never oats or ragi idli you never asked for).

## 4.5.0-exp.10

- Experiment: a school box that is "like lunch" follows lunch when you change it. A dish you ask to add "somewhere" goes on
  a day away from the one that already has it, never on a day with its own dish (Saturday's bisi bele bath). A dish you
  call more of a side is not a whole lunch.

## 4.5.0-exp.9

- Experiment: a guest's food rule (no eggs while grandparents stay) covers everyone's own breakfasts too. A swapped dish never
  comes back on that meal, and a meal that did not change is never said as changed. A yearly fast with no date is just
  noted, never asked about or given a date. A serving note shows once a day. Free breakfast days get a proper everyday
  breakfast, never a sambar alone or an unusual variety. When a child just eats with the family, their own dish is dropped
  that day.

## 4.5.0-exp.8

- Experiment: a meal someone skips says so first ("Lunch (Dad fasting, not eating): ..."), so no one reads it as theirs. A
  person's own meal after a fast is their own simple plate (chapati and a dal, with their notes), not a copy of the family's.

## 4.5.0-exp.7

- Experiment: every lunch you describe is kept, even if one dish was hard to place, so a day you named ("saturday is bisi
  bele bath") is always planned. A rice dish never comes on top of plain rice. A food rule is checked once more before any
  plan goes out. Changing a meal only redoes the days already planned. "Sabji" set for a day becomes a real sabzi.

## 4.5.0-exp.6

- Experiment: a meal someone skips for a fast or while away says so on its line ("Dad fasting"). New people are
  asked about together in one question. Your "idli" or "dosa" is the one most homes make, not a variety you never named,
  and a swap gives one main per plate. To-dos ("ask the cook how much rice") never show as notes. A diabetic or allergy
  need shows what it keeps off. Feedback lands on the day you named. "Shall I keep it simpler?" only comes after you said
  meals are too much work, with what makes it a lot.

## 4.5.0-exp.5

- Experiment: a food rule always wins over a request (no eggs while the grandparents stay, even if you ask for an omelette
  that night): the meal stays, I say why and offer a day that works. Lunch that is "what we have at dinner" is last night's
  dinner, never the same dish twice in a day. Rice comes as often as you said across the week. A visit already planned is
  said as planned.

## 4.5.0-exp.4

- Experiment: how often you have each dish holds across the week (a "sometimes" one comes a day or two). A school box
  "like lunch" is planned every school day; "curd rice when he's tired" comes now and then, never every night. Someone who
  eats mild never gets a very hot pickle. A rule you say for nights holds every night, and a rule for everyone is kept once.

## 4.5.0-exp.3

- Experiment: someone you call by a relation ("nana") is remembered with everything you said, and their name later just
  renames them. A change you ask for on a day ("rajma chawal on Friday lunch", "Thursday dinner needs dal") lands on that
  day; a fast covers that person's own breakfast too. Fewer questions during setup, one message of them at most. Milk that
  comes every morning is saved as a subscription. Rice comes as often as you said, never twice in a day.

## 4.5.0-exp.2

- Experiment: no more fixed word lists deciding what you meant; the one read judges it from your words, with short notes
  in plain words. Questions are asked once, and something you said plainly is saved without asking it back.

## 4.5.0-exp.1

- Experiment: what you tell the planner is read once, only the new messages, with what is saved beside them; a week-2
  message is read as quickly as a week-1 one. Messages sent close together are read together.

## 4.4.4

- Behind the scenes: the planner keeps a private log of when its own rules change what it read or planned, to check
  they help. Nothing you see changes.

## 4.4.3

- New people found together are checked in one question: "who are Bela and Noor to you, and are those the right
  spellings?"

## 4.4.2

- No more "I couldn't read your dishes" after you told your meals, or before you told any.
- Noor, Noor or Noor in a voice note is one daughter: no "who is Noor?", and no box of hers twice.
- Someone new in the chat gets one quick check, who they are and how their name is spelt, and is saved once.
- A tiffin that carries the family's lunch is just the family's lunch, never a meal with "no dishes known".
- Nobody is set as the one who decides or buys unless you said so.
- Pav bhaji or idli with sambar is a whole dinner: no "no dal" for it.
- "Leftovers for Sunday morning" plans Sunday breakfast as leftovers.
- Setting up just after midnight? The first plan starts today.

## 4.4.1

- "No eggs from next Friday while my parents are here" holds only while they stay, as one rule, and the week before keeps
  its eggs.
- "We are vegetarian but we eat eggs" is your diet, never a list of things to avoid.
- A rule said twice is kept once.
- "Just paneer with some sabzi" gives a paneer dish and a sabzi by name.
- Asking for something on one day changes that day, not every dinner, and a complaint about the plan is never saved as a rule.

## 4.4.0

- Setup asks in a clear order: the cooking, who eats where, breakfast and lunch, then dinner, and each question only once.
- Before the first plan comes one short "Anything special, like something someone doesn't eat, an allergy or a fasting
  day?". Nothing you said is read back to you: the plan is what you check.
- "Just do chapati with one dal and a sabzi" gives exactly that: one dal, a sabzi with a name, never a plain "Sabji".
- "Lemon rice is a lunch thing, not dinner" keeps flavoured rice off dinner, and lunch still gets it with its sabzi and curd.
- Nana's "no rice" stays at dinner when at lunch he has a little.
- A school tiffin is one dish and maybe one beside it, on every school day, never six dishes.
- "Curd rice when he's tired" comes some days, not every night.
- Your parents' "no eggs while we're here" keeps eggs off the whole table while they stay.
- Eating light with more protein? No rich paneer gravy on the side; "a little extra ghee on her chapati" sits on her plate
  where her chapati is, and nothing else is planned for her when you said nothing special.
- Your feedback changes only the meals it is about, every word of it is kept, and if something could not change I say so.
- Notes are short and plain ("less sabzi, more dal or paneer", "two phulkas"), with no planner notes about missing dishes.
- The evening reminder lists each meal on its own line: "Breakfast: ...", "Sam's tiffin: ...", "Lunch: ...".
- Saying yes to connecting your grocery app connects it right there, and nobody is asked who orders the groceries.

## 4.3.1

- What you had yesterday stays an example of that day: "yesterday we had mixed veg sabji" no longer puts mixed veg on
  almost every plate.
- "Mostly roti and sabzi" plans roti with a different sabzi each day, and the dal you have most nights comes with it.
- Pasta stays pasta: no dal glued on, garlic bread comes with it and never beside chapati, and "once in two weeks" means
  just that.
- "Rice once a week" holds for the whole week, even when the week is planned in two goes.
- "One sabji is good enough at lunch": lunch is roti and one sabji, nothing extra beside it.
- Eating light with more protein? A dal, some curd or an egg dish now and then, never a rich paneer curry at most lunches.
- Out for Sunday dinner but making a little at home for your little one? Her dinner is planned, never "eating out".
- Only the people you name sit at your table, and a name you fix ("Noor, not Noor") is fixed everywhere.
- "All week" reads short and clear: "Neel and Bela: less oil, extra protein. Noor: a little extra ghee on her
  chapati. Medium spice."
- Questions use your own words, never a guessed "4-5 times a week", and "nothing special to plan for her" is the answer.
- Your feedback on the plan updates the days already planned too, and says which meals changed.

## 4.3.0

- "My parents are coming next Friday for 10 days" is saved as their stay right away, so they are at the table for those
  meals and their own food rules count, even while your Butler double-checks the rest.
- Rice and dal is a full lunch in a roti-sabzi home. If a meal still needs something, the plan asks you a simple question
  instead of flagging it.
- Ask for a side ("add some paneer or a side of curd to Tuesday lunch") and the meal stays as it is, with the side added.
- Every change in one message is made, and they come back together in one "Updated the plan" message.
- Telling your Butler about your grocery apps or your daily milk no longer reshuffles the week's meals, and a question
  still waiting for your answer stays waiting until you answer it.
- Eggs and paneer come a few days a week, not every day, and the extra protein takes turns: dal, paneer, curd, raita, chole.
- Nana's notes on a meal are short and clear, "(Nana: two phulkas, no rice)", never a long sentence.
- Your cook's mornings stay within what she can do: "breakfast and maybe two lunch dishes" means just that, and the tiffin
  shares what she is already making.
- A dish for one person on some days, like curd rice when the little one is tired or a light dinner after a fast, is
  theirs, not the whole family's dinner.
- Replies come back quicker: your Butler no longer re-reads things it already understood.
- A new dish in an update reads simply, "New this week: Rava uttapam (Sat)", and a close cousin of a dish you already
  make is not called new.
- Said "dosa every week"? Dosa comes about once a week, and the other mornings get everyday breakfasts in your style:
  poha, upma, paratha, chilla, and eggs if you eat them.
- "Rice once a week" gets its own rice and dal lunch, and a roti-sabzi home gets a dal on some other days too.
- More protein or more ghee for someone? A paneer, a dal or a raita comes on the side a few times a week, right on the plate.
- Egg dishes on some days in a home that eats eggs, and never while the visitors who keep eggs off the table are staying.
- New sabzis are the everyday ones, like bhindi, aloo gobi, lauki and beans. Tinda, kundru or arbi come only if you name
  them, and nothing bitter or very hot goes to a little one.
- "All week" is one short line for the house and one for each person: "Neel and Bela: extra protein like paneer or dal
  on the side; Noor: more ghee".
- "No eggs while my parents are here" is one clear rule, kept for exactly as long as they stay.
- Your little extras, like "paneer or dal on the side", stay in your own words, and nothing is said twice.
- Nana's own breakfast keeps to his ragi dosa and oats, and a diabetic's plate gets less rice wherever something else fits.
- Two phulkas for Nana are his portion of the family dinner, not a meal of his own.
- A person's difference at one meal is said on that meal's line ("Dinner: Chapati, Palak dal (Nana: two phulkas at night,
  no rice)"), never as a line of its own or under "All week".
- What makes a plate complete is learned for each meal and each person whose plate differs ("dinner is incomplete without
  dal", "pasta is enough on its own"), and every plate is kept full by it.
- Until you say what your plate is, each person's plate is measured against your cuisine's usual one: a South Indian lunch
  of rice, sambar, poriyal and curd, a North Indian roti or rice with a sabzi or dal, a one-dish breakfast.
- A meal of just one dish is asked about once for each such meal, after the first plan ("Is pasta the whole dinner, or do
  you have something with it?"), and the answer is kept.
- No main food twice in a day: aloo paratha in the morning means no aloo sabzi at lunch or dinner.
- Meal names read like names ("Nana's breakfast"), and a long chat sentence never turns up under "All week".
- Tiffin choices stay choices: "rice with sabji, upma, poha" is three easy options, not one giant box.
- A nut-free school rule sticks to the tiffin, so the family's own lunch is free.
- Tell your Butler a meal is too much and that very meal gets planned again, simpler.
- Say something once and the planner hears it once, with no odd questions back.
- Telling your Butler which grocery apps you use just saves them. It offers once to connect them after your first plan,
  connects straight away when you say yes, and if someone else does the ordering, it connects with them in their own chat.
- Tell your Butler how you like your week while setting up: "dinner is usually something different", "Fridays something
  nice", "we keep it simple on weekdays", "extra dal at night for tomorrow". The very first plan already plans that way.
- "Rajma takes long", "pasta is 15 minutes": the planner uses your own cooking times when it checks how much a meal is
  for a busy morning.
- A full thali stays a full thali: dal, kadhi, rotli, rice and the weekend farsan come together on one plate, and so do
  rice, sambar, rasam, poriyal and curd. A list of choices is still a list of choices.
- Fasting days are respected: on Navratri or Ekadashi, only the foods someone fasts on go on their plate, and that counts
  as a proper meal for them.
- A fasting dish counts only when everything in it is fasting food: lauki kheer is fine on a no-grains day, rice kheer
  is not. The usual vrat extras (potato, milk, sugar, peanuts, ghee and the like) are always fine unless you say otherwise,
  so "only sabudana and fruit" still means sabudana khichdi, vada and kheer. A plain "Navratri vrat" gets the usual vrat
  foods, while "fasts till evening, then a light dinner" means nothing to eat until that light dinner.
- Just a sabzi or a dal for lunch or dinner comes with your usual roti or rice, so everyone gets a full plate. Breakfast
  stays as it is.
- The plan message names three new dishes and leaves the rest for the week page.
- A family that has told us only a little still gets a full week: a plate of just roti gets a dal or sabzi beside it, and
  suggested dishes stay true to your home's cooking.
- The plan says the same thing once: a meal of new ideas is mentioned in the question only, and a gap on several days
  comes as one line.
- "The family", "everyone" or "we" is never mistaken for a person at the table.
- Every meal is checked before it goes in the plan: everyone at the table gets a full plate they can eat, with their own
  phulkas or swap where they need one, and nothing they must not have.
- Busy mornings get simpler food: when the school tiffin leaves early or the cook has only an hour, the plan keeps it easy,
  and the favourite dish comes back at a calmer meal.
- Tell your Butler "that was too much work" or "the same again" and the next plans get simpler or more varied, a little at a
  time.
- "Make extra rajma for tomorrow" is remembered: the next meal counts it as already cooked.
- "Friday is special"? Say so, and Fridays get something special.
- When a meal just can't work for everyone, the plan says so and your Butler asks you how you'd like it.
- Your Butler offers the Meal Planner as "Planning the week's meals and groceries", first in its list of what it can help
  with. Each setup turn the planner itself tells the Butler what to ask next and how, so questions come one topic at a
  time, short enough for one voice note, and the first plan comes in the same turn it is ready.
- In a home of more than one, the Butler asks who decides the meals and who buys the groceries, never guessing. The
  Meal Planner keeps their names itself, and the plans and shopping reminders go to them too.
- Your Butler sets up your meals in your own chat: it asks the planner's own questions a few at a time, never asks again
  what you already told it ("You mentioned idli and poha for breakfast. Anything else?"), and saves your answers as you go,
  a long voice note included.
- Tell your Butler about food in your own words, in a voice note too: the Meal Planner works out what it means, asks only
  the few things it still needs, and never asks twice.
- The first plan comes as soon as the few things it needs are known: 3 days from tomorrow, then the rest of the week after
  your first thoughts on it. Plan any few days, not only a whole week.
- Each person's food is kept once: vegetarian, eggs okay for one, an allergy and how bad it is, a health need, likes and
  dislikes. An exception for one person never limits anyone else.
- Something new after setup, like a visit, a fast or a new dislike, changes only the meals it touches. An allergy or a diet
  is never changed without asking you first, and "is that for a while or for good?" is asked, never guessed.
- Visitors: "my parents come on Friday for a week" puts them at the table those days, and their food needs hold there by
  themselves.
- More than one cook, with or without a name, each on their own days.
- "Add dal to every dinner" changes just that meal's usual plates, only when you ask for it. A baby's food comes pureed and a toddler's cut small, unless
  you say otherwise.
- Dislikes no longer block a dish: it just comes less often. Rules can hold on dates or for an occasion ("no meat in Lent").
- Every week, before the plan goes out, your Butler passes on anything new about food it heard that week.
- The plans made while setting up fit in one WhatsApp message, and say plainly what could not be planned. How it all works
  comes once, at the end.
- Breakfast is never left empty: a meal with none of your dishes gets a few plain ones, and you are asked what you make.
- "Rice once a week" means once a week: rice comes on its day and roti on the others.
- Grocery apps come after the first plan: named apps are saved, and connected one at a time with your yes.
- Rules for when someone visits: "no eggs when my parents are here" holds only on the days they are at the table.
- Plans and shopping lists go only to the people who live at home and whoever cooks or shops, never to visitors or guests.
- Every like, dislike and swap is remembered. A dish turned down twice gets one question: "Should I stop planning it?"
- Faster changes: a new food rule is saved at once, and the meals it changes are planned again together. A plan asks for
  all its ingredients at once.
- Dishes that need the night before (rajma to soak, idli batter, a marinade) are never planned for the same day, and the
  evening reminder says what to do tonight: "Tonight: soak the rajma for lunch tomorrow."
- Setting up, planning, updates, shopping and recipes each have their own share of the day's model use, so a long setup
  never holds up the week's plan.
- A long message about who eats what is read in full the first time, not left as "not read yet".
- Everyone you named to the planner is known when your meals are read: one person's needs, extras and fasts are kept
  even when you name them in the same message, and "Who is Bela?" is never asked about someone already saved.
- An answer with nothing to write down ("the cook handles everything, maybe we order in on a weekend") closes that
  question: it is never asked again.
- The questions asked together are about one thing (who eats and how, the usual meals, who cooks and when), so your Butler
  can ask them as one easy question you can answer in one voice note.
- A general line ("mostly roti sabzi, rice once a week") no longer lands under breakfast just because breakfast was the
  last question, and plain rice or roti alone is never a meal's plate.
- "Lunch is rice, sambar, sabji, curd" is one plate with all four. "Rajma chawal" stays rajma in the plan, and what one
  person has most days ("Nana has ragi dosa or oats") is theirs, not the family's breakfast.
- Goals show on the plate: "Noor: add ghee or paneer" for more calories, "add paneer, dal or curd" for more protein,
  "less oil", each said once in the plan.
- A rule is kept once: "no mushrooms" said twice, or "low oil" said beside a person's needs, is not saved again.
- A dinner told as its curries ("bhindi, aloo gobi, palak dal") keeps its chapati on every plate: the meal's bread, or the
  one someone has at that meal ("two phulkas at night"), is never left off.
- "For Saturday lunch, swap the mixed dal for sambar and rice" makes Saturday lunch exactly sambar and rice, says so in
  the reply, and plans nothing else again. A dish named for dinner no longer changes lunch.
- "No sugar for Nana" shows only on a dish that has sugar: a dish known to be without it says nothing, and coconut is never
  taken for a nut.
- "The school is nut-free" keeps nuts out of the school tiffin only, not out of the child's every meal.
- "All week" says each person's needs once, in plain words ("Sam: mild spice", not also "less spicy obviously"), and
  a dish's own note stays on that dish.
- "Don't sign me in to a shop now, later" said with your thoughts on the plan closes the grocery app question: it is not
  asked again while you chat.
- Your meals are read as you eat them: "dosa, uttapam, poha, sandwich" is four breakfasts to choose from, "roti and
  sabji" is one plate, and "usually roti sabji, sometimes rice rajma" keeps both, each as often as you said.
- "We also have egg omelette and chilla" adds them as breakfasts of their own: your other breakfasts stay just as they were.
  "Chilla type things" brings a few kinds of chilla, never a question.
- One menu for the whole family: a dish of someone's own only when their food is different, and when that is not clear
  yet, one simple question: a different dish for them, or the family's food made a little differently?
- A tiffin with the usual food is that meal packed: no extra meal to fill in, and nobody left off the family's plan.
- Each meal you told us about gets its turn across the week, and the same meal or kind of dish does not come back within
  a few days unless you have it that often.
- Needs a Flock that runs app setups from the app's own checklist (minFlockVersion is a placeholder until that release).

## 4.2.0

- One meaning per word: setup decides once what each family word is (a kind with their words, a dish, a fixed item) and
  the planner reads that decision; templates are the only place meaning lives (one template per alternative), the library
  is history only. A bare word means one dish only where the catalog says so (dosa = Plain dosa; upma, sabzi, gravy are kinds).
- Rules have typed targets (kind / sub-kind / item / ingredient); a swap gives a planned dish ("Pancakes when it's upma");
  when it is unknown whether a dish breaks a rule, it is planned and asked (weekly in the plan's one question, right away
  after an edit), allergies included.
- Per-person versions of a meal: a box linked to the home meal ("Paratha roll with that day's sabzi"), a person's extras
  beside Lunch, only a box that replaces a meal takes its person off it; the cook's limit counts cooked dishes per visit.
- New meal questions (family meal first, who differs, anyone eats differently) with recall forms; needs Flock 0.25.0-beta.9+.
- Every setup and planning model read on the balanced tier.

## 4.0.3

- The plan's message asks one question at most: the meals short of dishes are named together ("I know only a few dishes
  for dinner and Vihaan's tiffin, so I've added some new ones. What else do you make for these?"), and a calendar entry
  it could not read is folded into that question. A calendar entry that is part of someone's weekly routine (office,
  school, a weekly class on a day household.weekly has them out) is never read nor asked (a run asked 17 such lines).
  A new dish is said with the family's dish it stands in for ("Palak paneer (like your Sabzi)"), never the model's reason.
- The plan's message leaves out a note that explains the plan's own choices ("Idli is safe, Chutney avoided by him"):
  only a word for someone at the table is said. A person's fast is still said by code.
- A note that is only the cook's limit again ("Yes, she has two hours, so 3 to 4 dishes in all") stays with the cook,
  not under the family's notes or "All week".
- The how-it-works message that follows the first week opens "How it works:" (the week's message already says it is planned).
- make_plan reads the library dishes setup never read for a hard rule's tags (setup ran out of time) before planning,
  and keeps what it read: before, every such dish failed closed and the week came out with 65 unmet places.
- Setup reads the family's dishes on the fast tier (no reasoning): on balanced the reasoning ran into the token cap and
  cut the answer off, so the read was asked twice and used most of setup's time (setup eval: 3–11 s vs 18–146 s for
  that read, 94% vs 78% of checks).
- The bread, rice or curd on the family's own plates at a meal is a staple there, however few plates were told (two lunch
  plates "Roti, Sabzi" and "Dal, Rice, Sabzi, Curd" left roti a two-days-a-week dish and lunch came without it).
- make_plan checks whether each meal has enough dishes after it has read what the family's dishes contain, not before
  (before, every unread dish counted as nobody's and a meal got new dishes it did not need).
- The setup read-back lists the family's usual dishes per meal, so a meal read wrong or missing is seen before the plan.
- The week's prompt says what a good week is and reads the family's plates as parts. A kind of dish the family names
  ("Sabzi", "Dal", "Idli with chutney") is planned as a particular one each day ("Bhindi sabzi"), and the same dish with
  another accompaniment ("Idli with tomato chutney" for their "Idli with coconut chutney") is theirs too: neither is a new
  dish nor uses up the new-dish limit; its contents are read, and it is not saved to the library.
- One meal told for different people ("Divu and I carry roti sabzi to office, Amma has dal, rice and curd at home") is one
  example plate with every dish of it, by a worked example in the dishes read (setup eval 91% vs 89%, two runs each).
- A fast saved with no food said is asked about in the read-back ("What does Omar eat on the Tuesday fast?"); the
  answer fills the fast's food, also when the reader quotes the first sentence.
- Builds again: rc3's contains read did not type-check (tsc), so the app failed to install.
- The week is planned with per-day lists (owner, 25 Nov). Each day in a meal's call carries the family's dishes allowed
  that day (on their days, with days left this week counting the meals already planned, someone there can eat them, not
  another meal's main that day) and the rice or bread it must have ("Roti or Rice", from the family's own lunch and dinner
  plates; at another meal only when every plate of theirs has one). A main comes at most twice a week unless the family's
  own words say more often; staples are free.
- One fast read a plan says each dish's part on the family's plates (rice or bread, a complete dish, a main, a side): the
  rice, bread and sides are the meal's staples. It replaces the fixed word list of staple dishes.
- The meal's call also names a few spare dishes for each part of the plate. Code then walks the week Monday to Sunday: a
  dish past its days a week, off its days, not allowed that day or that nobody there can eat is replaced by one of its part
  from that day's allowed dishes or the spares (a spare is new unless it is a particular way of a family dish, and counts
  toward its days); a person with nothing of their own gets a dish beside; the missing rice or bread is added. The fix call
  and the rotation in code are gone. Only a day still with a gap gets one small targeted call (that day, the part, who eats,
  their rules, what not to repeat); what it cannot fill takes the closest allowed dish, said as coming back sooner than
  usual. Nobody is left without food. A dish the family has on set days ("pongal on Sundays") that the call left
  out takes the place of any main on that day where it fits (one of its part first), keeping the day's rice or bread and
  everyone's own dish. A particular way of a family dish keeps its own days a week.
- Allergies (owner, 25 Nov): a family dish on the family's own plates at a meal the allergic person eats is safe for them
  by the family's word (no read); when it has the item, its note keeps their portion aside ("Ishaan's Poha without
  peanut") and its ingredients are bought as usual. Every other dish (new, a spare, a particular way of a family dish, a
  family dish only others eat) is read on the balanced tier, an unsure answer counting as having it. A house-wide allergy
  makes every family dish safe; new ones are still read.
- An allergy kept on one person is asked about once in the read-back ("Do you cook everything without peanuts, or only
  Ishaan's food?"). "Everything" makes it one house rule (no person, same items, hard, the allergy's own words kept);
  "only his food" or "his own food" keeps it on the person. Either way it is not asked again.
- The home read makes a box or tiffin whose food is not the home meal ("snack box: sandwiches, chivda") a slot, also when
  it is told in the lunch answer, by a worked example; someone who carries the home lunch gets no slot.
- "<person>'s breakfast" with no such slot of theirs is Breakfast, never another slot of theirs (a child's breakfast
  dishes went to their tiffin once a grandparent had their own breakfast).
- "Vegetarian, eggs okay for Vivaan and Varun" gives no eggs to everyone else at home: the rules read is shown it by a
  worked example, and setup adds any no-eggs rule it left out (a house vegetarian rule, no house egg rule, egg rules for
  named people). Before, Egg paratha was planned for the two who eat no eggs.
- A list of the week's breakfasts or tiffins ("Poha, idli, dosa, upma") is one example plate per dish, not one plate of
  all of them (the plan put six dishes on every breakfast); only one meal told for different people is joined into one
  plate. The same dish twice on one example plate is kept once.
- A dish the family gave a how often or days for keeps them whatever its part on the plate (luchi "on Sundays" only on
  Sundays, "1/week" once), also as the rice or bread a day must have. A rice, bread or side has no weekly count only beside
  a main on that day's plate (roti beside sabzi); alone as the plate (a paratha or idli breakfast) it is a dish like any
  other, twice a week. A main beside idli or dosa with no rice (sambar) is a side there; near rice it is a main (owner).
- Fewer days than the family said is fine (owner: "people want variety"): no least is asked for or pushed in; only a dish
  with its own days ("pongal on Sundays") is put on them.
- A box or tiffin with no dishes known no longer stops the plan: every other meal is planned, the box is left out and
  named in the plan's one question.
- Nobody without food (tier C): a dish of a meal that is only one person's (her own dinner) is made for her, so her rules
  hold for it by the family's word; a person with nothing of their own is fed past the week's new-dish budget; the
  targeted call and the spares name a family dish as made for them ("Dal without onion and garlic"); a daily dal or other
  daily main counts as a main when checking that each person has a dish of their own.
- The plan call gets the family's own words for how often or on which days they have a dish, beside its count and days
  (`said: "rajma or chole twice a week"`), and the week's prompt says what such words mean ("on Sundays" only Sundays,
  "twice a week" at most twice, "sometimes" fewer is fine, "most days" may be more than twice). Setup keeps the words in
  a new `library.said` column (added by the schema sync); add_dish sets it from its quote when it changes how often or
  the days. Code's caps and days still win.
- A count or weekdays said over two dishes is each one's: "rajma or chole twice a week" is once a week each (the count
  shared, rounded up), "luchi with alur dom on Sunday" Sunday for both; two eaten together keep the whole count
  ("chapati and a kurma twice a week": twice each). By a worked example in the how-often read, and the same in the lint.
  "Usually", "sometimes" or "most days" over a list or a whole plate is still no dish's: sharing those too spread them
  over lists in the setup eval (no_unsaid_frequency 88% vs 96%, total down).
  Setup eval (10 households x 2, reused chats, prod tiers): 96.8% vs 96.1% of checks; dish_frequency 79% vs 67%;
  no_unsaid_frequency 91% vs 96%.
- A dish tied to a day keeps it: a dish the dishes read lists twice at one meal (once per sentence naming it) takes the
  how-often read on both rows (before, neither, and luchi lost its Sunday); one dish read at three meals is no longer
  "a whole list's" words; a dish's how-often words are placed in the sentence with its own quote first; and the lint
  matches a dish asked twice to each answer in turn.
- The family's dishes guide the week; they are not its whole menu (owner, 25 Nov: "we are overbiasing it with the user's
  existing meal plan"). Week one is guided by their answers (their dishes and example plates); later weeks also by what
  was planned and kept at each meal in the four weeks before. At least 30% of each week's mains at a meal are their own;
  the rest are new dishes for variety, with no weekly new-dish budget (the new-dishes-a-week setting no longer limits the
  plan). No main more than twice a week still holds.
- Every new dish names `like`: a dish of theirs at the same meal and the same part of the plate ("Moong dal usal" like
  their "Usal"). Code drops a new dish whose `like` is not one of theirs there (no pasta unless they have pasta at that
  meal) and takes the next spare; spares come with their `like` too. A meal with no dish of theirs at all is still asked
  about, or planned from new dishes when the family said "suggest some".
- Removed with the budget: the feasibility check (shortfall, its own new dishes, the narrowed repeat window,
  `short_of_dishes`, `relaxed` in the result) and the "I know only a few dishes for …" question for a thin meal.

## 4.0.2

Re-ask lines and fallbacks for Flock's code-worded interview (Flock sends every setup line as written; no model words a
question).

- **A simpler line when a reply is unclear.** Every setup question that asks has a `reask`, the owner-approved simpler line
  Flock sends after "Sorry, I didn't quite get that." Written generically ("the cook", "the children", "the adults",
  "the elders"); Flock puts the family's names in at send time.
- **A line for an empty value.** `people` (`{{householdPeople}}`, `{{householdMeals}}`), `cook` (`{{householdCook}}`) and
  `orderFindings` (`{{boughtSaid}}`) carry a `fallback`, sent when the value comes back empty, instead of a model wording
  the step.
- **No brackets.** The people and connectLater lines lose their brackets (Flock's guard reads "(…)" as an unfilled
  placeholder).
- An older Flock ignores `reask` and `fallback` (its interview parser copies only the keys it knows).

## 4.0.1

Fixes from the second onboarding live run (#21, #29).

- **A setup is read from the family's own replies.** `apply_setup` refuses a transcript with no `A:` lines (the live run's
  agent sent one line of its own, and the setup saved with no dishes).
- **No dishes, a question.** When no dish of theirs could be read, the read-back asks for a few per meal, never a quiet
  "noted" line; `make_plan` answers `reason: "no_dishes"` with that question instead of planning a week of invented,
  repeated dishes. `make_plan { suggest_new: true }` plans with new dishes when the family says "suggest some".
- **Enough new dishes for the week.** A main meal with no dish or plate of theirs counts as a full plate (3), so the
  shortfall's new dishes cover the week without breaking the repeat rule (was 4 for 21 places).
- **Whole meals.** The slot prompt asks for one main with its rice or bread at lunch and dinner, never three curries.
- **Who eats which meal (#21).** With the household's weekday pattern known, the people question proposes who eats at
  home at which meal (`{{householdMeals}}`, filled by Flock) for them to confirm.

## 4.0.0

The slot model (`docs/slot-model-spec.md`). The old plan tables and operations are replaced outright, with no migration: no
family has the new setup interview yet. Calendar stays and the fresh household need a Flock with `ctx.apps.op` and
`ctx.household.get`; on an older Flock the plan uses the household facts it was sent.

- **A week is slots filled day by day.** Breakfast, Lunch, Dinner, the family's own slots (a child's tiffin, an evening
  snack) and a person's add-on (his phulkas at dinner, her fish twice a week) are each planned for the people eating that
  day: the usual people, less who is at the office or school that weekday, plus or minus the Family Calendar's stays and
  trips (or the household's dated facts), less a fast. Guests and an occasion can be set on one meal.
- **Setup reads, code checks.** `apply_setup` reads the household facts and the family's replies in four parallel model
  reads (home, rules, dishes, how often) and one fast read of each dish's tags; code keeps only what the family's own words
  back (a frequency needs their sentence), saves slots, rules with quotes, the dish library per slot and last week's meals
  as examples, and reads it back in plain words. A correction applies only what the new reply names.
- **The plan keeps their shape and their rules.** One model call per slot in order (breakfast first, add-ons last, at most
  3 at once), shown the family's own plates as the template. Code checks every person's hard rules (a dish someone cannot eat
  is "not for" them, as long as they have something of their own), days and how often across slots, a 3-day repeat window
  (staples, from at least 3 confirmed meals or dishes they said to have every day, are exempt), and swaps a rejected dish
  for another of theirs, never leaving a plate thinner. A short slot is asked about ("I only know 2 dinners for Ba…") and
  gets new dishes like theirs.
- **Changes later, without setup again.** `set_slot`, `set_slot_day` (people, guests, occasion, eaten out, dishes),
  `add_dish` (with a reel or recipe link), `set_rule`, `set_setting`, `record_made`, `record_feedback`. A change re-plans
  only the meals it touches and never overwrites one the family changed.
- **New dishes are asked about once, the next day.** The 15:00 reminder asks about yesterday's new dishes (made it? liked
  it? again?), at most 3 a day; a kept dish joins the library, a disliked one never comes back. The evening "how was today's
  food" check-in is gone.
- **Shopping follows the slot model.** Ingredients come from the planned meals (eaten out and ordered in bring none); the
  15:00 reminder covers tonight's dinner and anyone's own dinner; an everyday item ordered for tomorrow is not put on again
  while that order still covers it (curd every 2 days was being bought every day).
- **Removed:** `set_meal`, `set_family_dishes`, `set_slots`, `set_house_rules`, `plan_week`, `plan_menu`, `set_dish`,
  `set_cooking_days`, `rate_today`, and the tables `plan_meals`, `dishes`, `dish_items`, `dish_book`.
- **Evals:** `evals/` scores setup (Eval 1) and the plan (Eval 2) separately on 8 households, with 4 held out.

## 3.5.0

Needs a Flock that gives apps a model call (the manifest's new top-level `"model": true`); on one without it the Sunday
run keeps the agent-planned week of 3.4.0.

- **The week is planned in steps the app drives.** One long agent session failed in every simulated run (a week cut off
  half sent, repeats not fixed, meals with no dish). Now the app works out every meal itself (who eats it, that meal's
  family dishes, the rules that hold there, the cook), asks the model once for the week's menu, and checks it in code with
  plan_menu's checks plus "every meal and extra slot has a dish"; only the meals that fail go back, with why, up to 5 times.
  What is still wrong is fixed in code with a family dish that keeps every rule; when the rules cannot all be kept (two
  breakfast dishes for six days) a dish repeats, and the message says so ("Idli repeats on 3 days (Mon, Wed, Fri): only 2 breakfast dishes
  known"). Each day's ingredients come from one cheap call, tried once more on its own. The week is saved final and closed
  as before (`message`, and `intro` the first time). Calls are metered by Flock; no credits, the day's limit or too many
  calls stop the plan with a plain line for the family.
- **`make_plan { week_start }`**, a new operation, does exactly that (Flock's first plan and "plan the week" in chat), inside
  Flock's 6 minutes. The Sunday run does the same and wakes the agent only to send the message word for word.
- **Extra meals are never wiped.** `set_slots { add: true }` adds a slot (the same name replaces it) and an order-in meal;
  each past-week meal question can save one (a child's tiffin, an evening snack), and the meals part ends by reading every
  slot back ("Each day we'll plan Breakfast, Lunch and Dinner, plus Sam's tiffin Mon–Fri... Anything to add or change?").
- **A fast is checked.** `{ kind: "fasting", who, days, slots }` ("fasts Thursday till evening": Breakfast, Lunch) refuses any
  dish that person would eat then; without slots it stays a note.
- **A cook's limit is a checked rule, whenever it is said.** The setup no longer asks it; a limit said in chat or while
  fixing a plan is saved as avoid / cap rules (`@baked` for "no oven", now covering what needs an oven) plus the cook's
  words. A vague one stays words.

## 3.4.0

- **The setup interview, for Flock's interview runner.** Flock sends each setup question as written and reads each reply
  in one call, writing every answer into the app itself; the Butler no longer makes the calls. So each question's
  `answer` names every operation it writes (a list: the cook's limits save `set_cook` and `set_house_rules`), every
  `help` says how to read the reply into those payloads (the food-rule examples stay), and every question is the exact
  line a person reads. Needs a Flock with the interview runner (a list `answer`, and `show` values; see below).
- **No question repeats the household answer.** A new first step saves everyone at home with `set_person`, read from
  the household answer, before any rule names them. The cook's name, days and visits (each with its meals) are read
  from the household answer when it said them, so the cook question is asked only for what is missing; the
  cooking-days question then asks only what the cook's days leave ("Is food cooked at home on Sunday too?"). The
  elders question no longer asks what the diet question covered ("Besides that diet, ...", and no sugar-free).
- **Rules are added, not replaced, one answer at a time.** `set_house_rules { add: true, rules }` adds the rules sent
  to the ones there (a rule already there is not added twice); without `add` the list sent is the list kept, as
  before. It answers `said`, every rule in plain words, which the read-back shows (`{{rulesSaid}}`, Flock's `show`).
  `import_order_history` answers `said`, what the house buys most often, which the order findings show.
- Past-week meals no longer write `set_person` notes; what each person eats is in the family's dishes (`for`).

## 3.2.0

- **The setup interview lives in the app.** The questions the Butler asks when the Meal Planner is set up are now the
  app's own `setup` (with `setupJoiner`, `setupMenu` and `setupOptions`), in the same words as before: the hardest part,
  the grocery apps and why, the main app, the cook, the cooking days, last week's meals, any diet, the draft week, elders,
  house rules, ordering in, subscriptions, what the orders show and the final plan ("Give me a few minutes, I'm putting
  your week together."). Each answer is written into the app through its operation. Flock (with the interview engine)
  asks them one at a time, skips what the family already said, and lets a person skip a question or the rest (each has
  a default, said as an assumption). A second person the app is shared with is asked to connect their own grocery apps.
  An older Flock ignores these fields.

## 3.1.0

3.0.0 was a build that was never released; this is the release. It replaces the 2.0 Meal Planner. Needs Flock 0.24.0 (its
betas included) and library 1.10.11.

- **Family.** The Family page is only about the family: who eats at home, the cook, the days you cook (Monday to Saturday
  until you change them), the extra meals and the house rules. Tell the agent or edit it yourself.
- **How we order.** The app's Settings tab (Flock's Settings & routines) has a "How we order" group: your main grocery
  app, the one to try when something is not on it, and "Order without asking".
- **The week, planned and kept.** The week is planned on Sunday at 11 am, on your cooking days only, and each day is kept
  as soon as it is planned: you do not need to reply. The Sunday message is Monday's meals plus a link to the Week page.
  Nothing is bought by the plan.
- **Two reminders a day.** At 3 pm (tonight's dinner) and 7 pm (tomorrow's meals), each one complete in one message: the
  meals, what you buy every day put on your cart as it comes due, and anything that may be running low. Nothing is ordered until you reply or
  tap Order. A setting, "Order without asking" (off), lets the agent order the items it is sure about on its own.
- **Running low, estimated per item.** The app reads the last 3 months of your orders on every connected shopping app and
  works out how long each item lasts for you, from the amounts and the gaps between buys. Early or one-off buys are not
  counted and your own answers are. When something may be running low, you are asked together in one message, at most 5
  items at a time. An item you have never bought with a size is estimated from the gaps alone.
- **One cycle per item, for the whole house.** There is no separate list of everyday items: each item has its cycle, how
  much you buy and how often ("500 ml every day", "30 pc about once a week"), shown on the Pantry page. It is worked out
  from the orders of everyone in the house, each on their own account of a shopping app, counted together and never twice
  (one agent holding two accounts of an app reads each one apart).
  What you buy every day or two goes on the cart by itself when it is due; the rest is asked about. With no orders to
  learn from, tell the agent ("milk every day, 1 litre") and that is kept until your orders show their own. Everyday
  items an installed copy already had become item cycles.
- **A meal is planned once.** A meal has one dish for everyone who eats it; one person's variation is a note on that dish
  ("two eggs for Kiran"), and a second dish is only for someone who eats something else. The same dish sent once per
  person is kept as one, and the Week page names each dish once.
- **One cart per app.** What you need is gathered into one cart for each shopping app. Each cart has its own Order button,
  and the app's own cart is kept in step with it as you change it (Amazon's cart is built when you order). The agent
  orders it only on your yes. An order that was not paid within 24 hours goes back to the cart, and you are told once.
- **A plan the cart can use.** Every planned dish carries its ingredients, in amounts for your family: the agent's plan is
  refused until it does, so the cart fills from it. A child's school tiffin is its own meal on school days, and a dish is
  not repeated in the week unless you asked for it. The plan follows what you told the agent about the cook: what the cook
  does not make, how much time the cook has, and whether the cook tries new recipes or keeps to familiar ones. A cook
  who comes twice a day has both visits, each with the meals it makes.
- **House rules read right.** "No eggs on Tuesday" shows as "Tue · No eggs". A rule can hold every day ("mostly
  vegetarian"), and anything else about how the house eats is kept as notes.
- **The Week page** says when the week was really planned, and the Sunday link opens the week it planned.
- **Pantry page.** Each item with its cycle and status (in stock, low or snoozed), when it was last bought, how long it usually
  lasts, and what the app learned from each order and each answer of yours.
- **A subscription is a pantry item's setting.** On an item's page, "Comes on subscription", with who delivers it if you
  like (the milkman, Country Delight): the item stays in the Pantry as "Subscription · the milkman" and is never put in a
  cart or asked about, until you turn it off there ("Not on subscription"). There is no separate list of subscriptions;
  telling the agent works too.
- **Saved recipes with videos.** Share a reel, a short or any link and say "save this": it is kept on the Recipes page, now
  a gallery, and can be planned into the week.
- **A video for a dish.** Ask "find a video for rajma", or share a recipe reel for a dish: the dish keeps that one video
  (a link, never a download), and every week it is planned it shows as a small play button on the Week page and its
  link goes in the cook's message for that day.
- **How the food went.** The 7 pm reminder asks once how today's home-cooked food went: good, okay or didn't work, and what
  went well or didn't. A day with nothing eaten at home asks nothing. The next time a dish is planned, last time's note shows
  under it ("Bhindi, last time: too oily") and is in the cook's message, and dishes that didn't work are planned less often.
- **Product pictures.** The Pantry and the cart show each item's picture from the shopping app (from your orders, or the
  first time it went into a cart), or its first letter when there is none. Pictures stay in the app, never in a message.
- **For the agent.** There are 28 operations. Kept from 2.0: `guide` and `record_order` (now about a cart). New: `set_person`,
  `set_house_rules`, `set_cook`, `set_slots`, `set_cooking_days`, `set_shopping_apps`, `plan_week`, `set_meal`, `set_dish`,
  `set_regular` (now another way to state an item's cycle, as `set_item` does), `import_order_history`, `record_bought_outside`, `set_item`, `set_subscription`, `answer_running_low`,
  `get_reminder`, `get_cart`, `set_cart_line`, `order_cart`, `sync_cart`, `cancel_order`, `remember_product`, `save_recipe`,
  `set_dish_video`, `rate_dishes` and `get_dish`. Gone:
  `get_draft`, `edit_draft`, `move_window`, `add_quote`, `record_yes`, `skip_order`, `ack_message`, `list_jobs`,
  `answer_job`, `pantry`, `pantry_answer`, `have_item`, `search`, `save_meal`, `remove_meal`, `set_meal_recipes`,
  `write_recipe` and `set_shelf_life`. Past orders are read in calls of about 8 orders and 80 items. The Sunday run ends
  with a `plan_week` call that carries the message. The reminders read your order history first, copy the carts to the
  shopping apps, then send.

Existing installs: the 2.0 tables are kept and not read, and your household profile is carried over; the agent turns it into
the new Family page on its next Sunday run, then plans the week. Until then no week is planned and nothing is ordered. Old
meals, recipes and shopping lists are not shown in the new pages.

## 2.0.7

- **Zepto and Swiggy Instamart are their official connections.** The agent's guide says to read their cart and bill only
  from the connection (Zepto's full total is the "Order Total" from `get_payment_methods`), never from their websites,
  and never to place an order just to see a price. BigBasket and Blinkit still use their skills.

## 2.0.6

- **Price comparison** (moved here from the Family Butler template): the agent's guide says how the price step, or a
  family member asking which service is cheapest, compares services: one delivery address for all of them, one
  background session per connected grocery service with the family's own words for each item, each using that service's
  own skill or connector, then the totals compared at that address. No order without a yes on that exact total.
- The guide keeps to the app's own data. Checking the cart with `view-cart` after adding moved to the grocery skills
  (bigbasket, zepto, zomato-blinkit, swiggy-instamart); paying after the yes is each skill's `checkout` and the payments
  guide; the `skill-sandbox` WARN note is gone (Flock reports a script's own error). From the Family Butler template: the
  rows are the owner's, so never delete or "tidy" rows the agent did not add.
- **Price comparison:** each session picks a product matching every word the family used for the item (another kind,
  such as a brown coconut for "tender coconut", is not the item) and reports it unavailable rather than substituting;
  every service gets the same quantity in the family's unit, so the totals compare like for like.

## 2.0.5

- The agent's guide calls operations, reads rows and changes settings with the api tool, not `flock-api`.

## 2.0.4

- The week page keeps working when a readiness reply carries no `statuses`: each meal falls back to the local rows instead of the page failing.

## 2.0.3

- **The agent is never woken about the same thing twice.** A background job is asked about once. One left unanswered
  falls back to the app's plain rule at its expiry instead of being re-asked every 30 minutes. A job whose meal or recipe
  was deleted (a re-planned day) closes itself, and answering it is a 409, so it is never a 404 that leaves it open.
  The boot pass and the recipe-fill sweep no longer re-queue work that was already asked.
- The nightly check hands each item (an empty slot, a link, a quantity, a likely duplicate, a shelf life) to the agent
  once. What the agent or the family left alone stands, and is not asked again. Nothing new means no model call.
- The shopping reminder, the heads-up and the near days' menus go out straight from the app, with no model call. Only
  the price step (filling carts on the services) and placing an order wake the agent. Silence means the plan stands.

## 2.0.2

- The "waiting to hear about your household" notice is inset like the samples banner above it, and no longer repeats it.

## 2.0.1

- **Nothing runs until the family has told the agent about themselves.** The new `household.profile` setting holds what the
  family said in their first conversation (who eats, food habits, meals to plan, where they shop); the agent saves it in
  their words, never from guesses. Until it is set every routine is a silent no-op, no job reaches the agent, the shopping
  list is not rebuilt, and every page says the app is waiting and what to tell the agent. When it arrives the samples are
  cleared (one undoable change) and the work starts from the family's own rows.
- **Installs without a profile stop generating.** At the first start of 2.0.1, what the app and its agent generated before
  is marked as samples (cleared with the template's), the owner's own rows and the install import's stay, and an install
  that already holds its family's diners carries on.
- Layout-lint fixes on the Recipes, Ingredients, Pantry and grocery pages.

## 2.0.0

- **The app owns how its agent works.** `agentInterface` declares 20 operations and the agent's instructions; Flock 0.22.0
  puts them in the paired agent's context, so any agent paired with the app can run it (no skill to install). The full guide
  is the `guide` operation. Needs Flock 0.22.0.
- **A meal is a set of recipes plus a note.** The shopping need comes from the recipes; the agent reviews it against the note
  ("leftovers from tonight") in a background job. Only the agent creates recipes, and fills a planned recipe's lines at once.
- **Shopping windows.** One live draft per window with its span ("Thu breakfast → Sat dinner"): an evening reminder, a
  heads-up Checklist 15 minutes before, a price check across services with the best pick, then "Order with <service>". No yes
  in 3 hours lets the draft go quietly; "Skip this order" asks first, and only still-useful items move to the next order. At
  most three messages per window.
- **Stock and Pantry.** What was bought, drawn down by the meals cooked; long-shelf-life items assumed at home and checked by
  the agent now and then (one question about the coming meals). The Pantry page shows what is in the kitchen.
- **Learning.** Every choice is recorded; the agent finds patterns in a background job and the app applies the ones it marks.
- Groceries is now **Shopping**; a meal's chip appears only when it says something, and links to the items.
- New tables `ingredients`, `recipe_ingredients`, `diners`, `diner_portions`, `staples`, `carts` and private ones (stock,
  jobs, choices, learned prefs); existing rows are kept (additive schema).

## 1.1.2

- The icon is the app's own illustration (`icon.svg`, the grocery bag drawn in its header), in place of the 🍽️ emoji.

## 1.1.1

- Declares itself an app template (`"usage": "template"` in `flock.app.json`), so Flock offers it as a starting point to make apps from, not as an app of its own. 1.1.0's installed copy had no `usage` and read as an app. Nothing else changed.

## 1.1.0

- Published as a marketplace app: `flock.app.json` carries the kit fields `template.json` held, plus `assemble: true` and `useCases`; `ARCHITECTURE.md` (shared kit architecture, then this app's own notes) replaces `TEMPLATE.md`. `template.json` and `TEMPLATE.md` are gone: Flock 0.15.0 reads `flock.app.json`. Needs Flock 0.15.0.

## 1.0.1

- Editors open in place: "+ Add" on a meal, a dish, or an empty day opens the meal editor right there in the week, under the row tapped (it opened above the week and scrolled up). Escape closes it and focus goes back to what was tapped. Edit item on the grocery list opens under that item; a new recipe opens right under the page header. Needs the Flock component library 1.3.0 (`expanded`, `InlinePanel`).

## 1.0.0

- First release as a marketplace kit app (moved from the Flock repo).
