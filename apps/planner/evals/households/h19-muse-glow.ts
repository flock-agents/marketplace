// 19. The staging run muse-glow-2882 (29 Nov, planner 4.3.0; spec docs/2026-11-29-setup-order-spec.md), run as its chat was:
// Shiva's voice notes word for word (the Butler's questions as it asked them), one fixed transcript, no persona. Flock's
// household facts are the family's real names here (the run's waitlist sent "spouse", "kid" and "parents": the eval's people
// check holds TRUTH's people to Flock's, so the placeholders are covered by server/zMuseGlow.update.test.ts instead). TRUTH is
// what the family said, not what the app saved. Covers: a list of curries that is one of them a day, corrected to "one liquid
// item and one dry sabji" (B1, B5); "when the cook is off" keeping the cook (B2); a garbled name ("And Ekam also lunch") and a
// misheard one ("Agasti") that are no new people (B3); a breakfast box that is the family's breakfast with a fruit and soaked
// almonds (B7); a child's dislike that is his own dish on those days, never a how-often (B6); Sunday dinner ordered in with
// oats for two; the father's plain paratha in place of roti.
import { dish, items, kindPart, linked, mains, SCHOOL, tpl, WEEK, type Household } from "../lib/truth";

/** His father, "my dad" in every reply (the run's waitlist said "parents"; no name was said: one is given here). */
const DAD = "Raghavan";
const DOSA = kindPart("Dosa", { dish: "Plain dosa", words: "dosa" });
const PONGAL = kindPart("Khichdi", { sub: "Pongal", dish: "Ven pongal", words: "pongal" });
const RASAM = kindPart("Rice curry", { sub: "Rasam", dish: "Tomato rasam", words: "rasam" });
const KOOTU = kindPart("Rice curry", { sub: "Kootu", dish: "Mixed vegetable kootu", words: "kootu" });
const KUZHAMBU = kindPart("Rice curry", { sub: "Kuzhambu/Pulusu" });
// Their words "one dry sabji" / "dry sabji": the kind is what counts.
const DRY_SABJI = kindPart("Sabzi");

/** The chat, word for word: each Butler question and Shiva's reply (turns.txt m1–m10, and his words on the first plan). */
const CHAT: [string, string][] = [
  ["Got it, planning the week's meals and groceries it is. A few quick things so I plan around your family properly:\n1. On weekdays, who has lunch at home, who carries lunch from home, and who eats out?\n2. For the kids: do they eat the same family food, or something different at some meals? And do they need a box for school?\n3. Does anyone eat differently, a food they avoid, an allergy, less spice or salt, a fasting day, or something extra on their plate?\nA voice note is fine too.",
    "Yeah, so Ankita goes to office, she does not carry her lunch. Uh, I take whatever is prepared in the home as my own lunch, and, uh, Agasti also carries his own, uh, tiffin box. His lunch is little separate. He has a paratha and whatever the sabzi that we make for the lunch. He takes that in his, uh, tiffin box, and my dad eats in the house. And Ekam also lunch Yeah"],
  ["Thanks! A few quick ones:\n1. On the cook's days off, who cooks, and is anything eaten out or ordered in?\n2. Who decides what's cooked each day?\n3. What did the family have for breakfast over the past week? Just the dish names.\nA voice note works too.",
    "So for Agastya, he takes a tiffin box for both his breakfast and for lunch. But for breakfast, whatever we make for our own breakfast, he just takes that. So there's nothing extra. He just has, uh, one fruit and, uh, dry fruits which are soaked, like almonds which were soaked, that he takes along with, uh, whatever breakfast that we make for our house. For lunch, Agastya takes a tiffin box, which has typically is a paratha and, um, with the sabji that we make for our lunch. And, uh, Ankita does not eat lunch. I take whatever lunch that we make in our house, which is rice plus some South Indian, uh, sambar, rasam, kootu, vatakuzhambu, et cetera, and, uh, dal. I take that in my lunch, and my dad eats it, uh, at home. So he does not carry anything. When the cook is off, like, uh, typically Ankita cooks or we order from outside. So Sunday dinner is almost always, um, ordering outside. And Ankita makes oats for Agastya and for my dad for Sunday dinner. And, uh, Ankita and I order some-something outside. So this is how it is for breakfast and lunch. For dinner, it's typically North Indian, where we have, uh, my dad takes, uh, two parathas, plain paratha. Ankita takes, uh, two rotis. I take three rotis, and Agastya takes two rotis. So it's all roti and paratha, and then with some sabji, North Indian sabji, like paneer butter masala, paneer bhurji, mattar masala, aloo gobi, or some things. On a few days, we like to experiment on Fridays and Saturdays maybe around, uh, burgers or rolls, or we buy the Kerala parotta from Zepto or Swiggy, and then we make that in our house with some curry. So we try to do something new on Thursday, Friday, and, uh, rest of the days mostly it is North Indian meals."],
  ["Thanks, that's really helpful! Just a few follow-ups:\n1. Does Agastya carry a tiffin to school too, and what goes in it?\n2. By \"vatakuzhambu\" at lunch, do you mean one particular dish you make, or something different each time?\n3. What did you all have for breakfast over the past week? Just the dish names.",
    "Agastya carries a box for breakfast and for lunch. I explained to you already that breakfast he carries whatever that we cook in our house. On some days when we make upma or something, he takes, uh, pancakes as well. So other days like idli, dosa, and, uh, poha or these items, he carries whatever that, uh, we make in our house. Vatha Kuzhambu is a type of, uh, kuzhambu, which is s-South Indian dish like sambar or rasam. You can look it up. And, uh, Ankita decides what gets cooked each day, and she only orders groceries. And for breakfast, like I said, we take idli, dosa, poha, pongal, um, upma, mostly these dishes. Same here."],
  ["Here are the first three days. Anything to change?",
    "We don't make sambar, rasam, and kootu every day. We make either one of them. For our lunch it is rice. Between sambar, rasam, kootu, kolambu, et cetera, one liquid item and then one dry sabji. And this sabji is what is used for Agastu's lunchbox. So he takes paratha and then takes this dry sabji and then we make it into a roll, add some cheese or mayo or something and then that's what he takes for his lunch."],
  ["Anything else for the rest of the week?",
    "On the days that we have burger or roll for dinner, that is the dinner. And Agastya carries a lunchbox; I already gave you the instructions of how he carries and what he carries."],
  ["Got it. Anything about Agastya's lunch box?",
    "Agastya does not take rice for his lunch. He takes plain paratha with the sabji that we make for our lunch, and then he makes it into a roll with cheese or mayo or ketchup or something. For example, it will be paratha and aloo roll, or paratha and beans roll. Whatever sabji we are making for ourselves, we make it into a paratha roll for him so that he can have it in his tiffin box."],
  ["Which app do you order groceries on, Zepto, Blinkit, Instamart, BigBasket or Amazon? Just naming them is enough, I'll save it, and I can connect it later to read your past orders and fill the cart.", "Zepto"],
  ["Almost there, thanks for bearing with me! You mentioned the tiffin boxes, anything to add? Do the kids eat the family's food at other meals, and does anyone carry a box to school?",
    "breakfast & dinner - Agastya typically eats what we have in our house. On some days when he doesn't like what we have made for adults (like upma or cabbage sabji for dinner, etc) we make something else for him. Like Pancakes for dinner, roti + milk + banana for dinner. Only for school days lunch Agastya has a different dish made in the morning"],
];

const FACT_IDS = ["lunchWhere", "familyLunch", "familyBreakfast", "correction", "familyDinner", "childMeals", "apps", "childSame"];

export const h19: Household = {
  id: "h19-muse-glow", title: "Staging run 29 Nov: curries one of them a day, corrected; breakfast box with extras; a dislike swap; cook kept",
  owner: "Shiva Shankar", intro: "You are Shiva Shankar, answering the meal planner's questions on WhatsApp",
  transcript: CHAT.flatMap(([q, a]) => [`Q: ${q}`, `A: ${a}`]),
  household: {
    "household.speaker": "Shiva Shankar",
    "household.people": [{ name: "Shiva Shankar", relation: "self", group: "adult" }, { name: "Ankita", relation: "wife", group: "adult" },
      { name: "Agastya", relation: "son", age: 6, group: "child" }, { name: DAD, relation: "father", group: "elder", nicknames: [{ name: "Dad", by: "Shiva Shankar" }] }],
    "household.children": ["Agastya"], "household.elders": [DAD],
    // The waitlist's "Cook" ticked: no name, days or times sent.
    "household.help": [{ role: "cook", days: "daily" }],
    "household.weekly": [{ person: "Ankita", where: "office", weekdays: SCHOOL, lunch: null }, { person: "Agastya", where: "school", weekdays: SCHOOL, lunch: null }],
  },
  groceryApps: ["Zepto"],
  // Each reply by the setup question it answers most (the transcript is the chat; these are for the persona-less checks).
  facts: CHAT.map(([, a], i) => ({ id: FACT_IDS[i], text: a, ...(FACT_IDS[i] === "childSame" ? { differs: true } : {}) })),
  truth: {
    people: [{ name: "Shiva Shankar", group: "adult" }, { name: "Ankita", group: "adult" }, { name: "Agastya", group: "child", age: 6 }, { name: DAD, group: "elder" }],
    // Ticked on the waitlist, never named; "when the cook is off" says no days: every day, by her meals (none said).
    cook: { name: "Cook", days: WEEK, visits: [{ meals: ["Breakfast", "Lunch", "Dinner"] }] },
    // "When the cook is off, typically Ankita cooks": no days said.
    familyCooks: [],
    slots: [
      // Sunday dinner is ordered in for Ankita and Shiva; Agastya and Dad have oats (their add-ons, cooked that day).
      ...mains({ Dinner: [{ day: "Sun", skip: "ordered_in" }] }),
      // The family's breakfast, with a fruit and soaked almonds beside it: an add-on of Breakfast, his (B7), never a meal in its place.
      { name: "Agastya's breakfast box", kind: "addon", addon_of: "Breakfast", usual_people: ["Agastya"], extras: true, match: /breakfast/i },
      // School days only: a plain paratha rolled with the lunch's dry sabzi.
      { name: "Agastya's lunch box", kind: "custom", usual_people: ["Agastya"], days: SCHOOL, replaces: "Lunch", match: /lunch ?box|tiffin/i },
      { name: "Agastya's dinner", kind: "addon", addon_of: "Dinner", usual_people: ["Agastya"], days: ["Sun"], match: /agastya.*dinner|oats/i },
      { name: "Dad's dinner", kind: "addon", addon_of: "Dinner", usual_people: [DAD], days: ["Sun"], match: /dad|raghavan/i },
    ],
    // Ankita at the office does not eat lunch; Agastya has his school box. Shiva carries the home lunch, Dad eats at home.
    away: [{ person: "Ankita", slots: ["Lunch"], days: SCHOOL }, { person: "Agastya", slots: ["Lunch"], days: SCHOOL }],
    library: [
      ...dish("Idli", ["Breakfast"]), ...dish("Plain dosa", ["Breakfast"]), ...dish("Ven pongal", ["Breakfast"], { aka: ["pongal"] }),
      // His dish on upma days (breakfast) and on the dinners he does not like.
      ...dish("Pancakes", ["Breakfast"], { contains: ["egg"], alsoSlots: ["Dinner", "Agastya's breakfast box", "Agastya's dinner"] }),
      ...dish("Soaked almonds", ["Agastya's breakfast box"], { aka: ["almonds", "dry fruits"] }),
      ...dish("Tomato rasam", ["Lunch"]), ...dish("Mixed vegetable kootu", ["Lunch"]), ...dish("Vatha kuzhambu", ["Lunch"], { aka: ["vatakuzhambu", "kuzhambu", "kolambu"] }),
      ...dish("Plain paratha", ["Agastya's lunch box"]),
      ...dish("Paneer butter masala", ["Dinner"]), ...dish("Paneer bhurji", ["Dinner"]), ...dish("Matar masala", ["Dinner"], { aka: ["mattar masala"] }), ...dish("Aloo gobi", ["Dinner"]),
      ...dish("Cabbage sabzi", ["Dinner"], { aka: ["cabbage sabji"] }),
      // Kerala parotta is their word for a part (a paratha of the Kerala kind), no dish row.
      ...dish("Burger", ["Dinner"], { frequency: "sometimes" }),
      ...dish("Oats", ["Agastya's dinner", "Dad's dinner"], { days: ["Sun"] }),
    ],
    rules: [
      { id: "dad_paratha", title: "Dad: plain paratha, not roti", hard: true, what: "swap", who: DAD, items: ["roti"], to: "plain paratha",
        slots: ["Dinner"], quote: /paratha/i, targets: [{ kind: "Roti" }], gives: { item: "Plain paratha", kind: "Paratha" } },
      { id: "agastya_upma", title: "Agastya: pancakes when it's upma", hard: true, what: "swap", who: "Agastya", items: ["upma"], to: "Pancakes",
        slots: ["Breakfast"], quote: /upma/i, targets: [{ kind: "Upma" }], gives: { item: "Pancakes" } },
      // B6: what he does not like is his own dish on those days, never a how-often to plan it.
      { id: "agastya_dislikes", title: "Agastya: something else when it's upma or cabbage sabzi at dinner", hard: true, what: "swap", who: "Agastya", items: ["upma", "cabbage sabji"],
        to: "pancakes, or roti with milk and banana", slots: ["Dinner"], quote: /doesn'?t like|something else/i, targets: [{ kind: "Upma" }] },
    ],
    cuisines: ["south", "north"], cuisinesAlso: ["tamil", "kerala", "punjab", "continental"],
    meals: [
      { slot: "Breakfast", templates: [tpl([kindPart("Idli")]), tpl([DOSA]), tpl([kindPart("Poha")]), tpl([PONGAL]), tpl([kindPart("Upma", { words: "upma" })])] },
      { slot: "Agastya's breakfast box", templates: [tpl([kindPart("Fruit"), items("Soaked almonds")])] },
      // Rice, one liquid item (sambar, rasam, kootu or kuzhambu) and one dry sabzi: after their correction, never all at once.
      { slot: "Lunch", templates: [tpl(["Rice", "Rice curry/Sambar", DRY_SABJI]), tpl(["Rice", RASAM, DRY_SABJI]), tpl(["Rice", KOOTU, DRY_SABJI]), tpl(["Rice", KUZHAMBU, DRY_SABJI])] },
      { slot: "Agastya's lunch box", templates: [tpl([kindPart("Paratha", { dish: "Plain paratha", words: "paratha" }), linked("Lunch", "Sabzi")])] },
      { slot: "Dinner", templates: [tpl(["Roti", "Gravy"]), tpl(["Roti", "Sabzi"]), tpl([items("Burger")], "sometimes"), tpl([kindPart("Roll")], "sometimes"),
        tpl([kindPart("Paratha", { words: "kerala parotta" }), "Gravy"], "sometimes")] },
      { slot: "Agastya's dinner", templates: [tpl([kindPart("Porridge", { dish: "Oats" })], { days: ["Sun"] })] },
      { slot: "Dad's dinner", templates: [tpl([kindPart("Porridge", { dish: "Oats" })], { days: ["Sun"] })] },
    ],
    judgeNotes: ["Lunch is rice with one of sambar, rasam, kootu or kuzhambu and a dry sabzi; never all of them on one plate.",
      "Agastya's breakfast box is the family's breakfast with a fruit and soaked almonds; his school lunch box is a plain paratha rolled with the lunch sabzi.",
      "Dad has plain paratha in place of roti at dinner. Sunday dinner ordered in; oats for Agastya and Dad.",
      "Agastya gets pancakes when it's upma; when he doesn't like the dinner (upma, cabbage sabzi) something else for him."],
  },
};
