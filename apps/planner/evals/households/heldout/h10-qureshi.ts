// 10 (held out). A single mother and her two-year-old: hybrid office days (Tue–Thu, daycare feeds him then), an evening
// cook on weekdays, the toddler's own mashed dinner every night (even when she orders in), a nut allergy and no sugar for
// him; fish day corrected. Not used for tuning: run only with --heldout.
import { avoid, dish, items, kindPart, note, tpl, WEEK, SCHOOL, type Household, type Weekday } from "../../lib/truth";

const OFFICE: Weekday[] = ["Tue", "Wed", "Thu"];
export const h10: Household = {
  id: "h10-qureshi", title: "Single parent + toddler, hybrid office days, evening cook, toddler's own dinner",
  owner: "Farah", intro: "You are Farah Qureshi, 34, an HR manager in Lucknow, raising your son alone",
  household: {
    "household.people": [{ name: "Farah", relation: "self", age: 34, group: "adult" }, { name: "Zayan", relation: "son", age: 2, group: "child" }],
    "household.children": ["Zayan"], "household.elders": [], "household.schoolAge": false,
    "household.help": [{ role: "cook", name: "Shabana", days: "Mon-Fri", times: "5pm", meals: ["Dinner"] }],
    "household.weekday": "Farah works from office Tuesday to Thursday, 9 to 6, and eats at the office canteen; Monday and Friday from home. Zayan goes to daycare on her office days and they feed him lunch there.",
    "household.mealsBy": [{ person: "Farah" }], "household.groceriesBy": [{ person: "Farah" }],
    "household.weekly": [{ person: "Farah", where: "office", weekdays: OFFICE, from: "09:00", to: "18:00", lunch: "away" },
      { person: "Farah", where: "home", weekdays: ["Mon", "Fri"], lunch: "home" },
      { person: "Zayan", where: "daycare", weekdays: OFFICE, from: "09:00", to: "18:00", lunch: "away" }],
  },
  groceryApps: ["Instamart", "Blinkit"],
  facts: [
    { id: "pain", text: "Hardest part: planning two kinds of food every day, mine and Zayan's." },
    { id: "apps", text: "Instamart mostly, Blinkit sometimes." },
    { id: "lunchWhere", text: "On daycare days they feed him. My lunch at home: dal chawal, roti and a sabzi." },
    { id: "cook", text: "Cook Shabana comes Monday to Friday at 5 in the evening, only for dinner." },
    { id: "cookTime", text: "She has an hour." },
    { id: "otherDays", text: "I make breakfast every day, and lunch on the days I'm home. Weekends I cook dinner too. Saturday dinner I order in for myself, every week." },
    { id: "childSame", text: "At home Zayan has khichdi or dal rice, mashed. On daycare days they feed him.", differs: true },
    { id: "familyBreakfast", text: "Me: paratha with chai, bread omelette, or upma." },
    { id: "familyLunch", text: "My lunch at home: dal chawal, roti and a sabzi. Chicken biryani on Sundays." },
    { id: "familyDinner", text: "Dinner: roti with chicken curry or a sabzi and dal. Fish curry on Fridays. Mutton curry maybe once a month." },
    { id: "childMeals", text: "Zayan had suji upma, banana pancake, idli and ragi porridge. Zayan doesn't eat our dinner: he has khichdi, dal rice or vegetable daliya, mashed, every night." },
    { id: "differently", text: "Nobody on a diet. We eat everything, halal only, no pork. Zayan is allergic to cashews, so no nuts at all for him. No sugar for Zayan, he's only 2, and less salt." },
    { id: "subscriptions", text: "Milk from the milkman every morning." },
  ],
  correction: { after: "familyDinner", line: "oh, fish is on Wednesdays now, not Fridays", fact: "familyDinner",
    corrected: "Dinner: roti with chicken curry or a sabzi and dal. Fish curry on Wednesdays. Mutton curry maybe once a month." },
  truth: {
    people: [{ name: "Farah", group: "adult" }, { name: "Zayan", group: "child", age: 2 }],
    cook: { name: "Shabana", days: SCHOOL, visits: [{ at: "17:00", meals: ["Dinner"] }] },
    familyCooks: [{ person: "Farah", days: WEEK }],
    slots: [
      { name: "Breakfast", kind: "main" }, { name: "Lunch", kind: "main" },
      // Zayan never eats the family dinner: Dinner is Farah's (ordered in on Saturday); his mashed dinner is his own slot, cooked every night.
      { name: "Dinner", kind: "main", usual_people: ["Farah"], skip_days: [{ day: "Sat", skip: "ordered_in" }] },
      { name: "Zayan's dinner", kind: "custom", usual_people: ["Zayan"], match: /zayan|toddler|baby|son|kid/i },
      { name: "Zayan's breakfast", kind: "addon", addon_of: "Breakfast", usual_people: ["Zayan"], match: /zayan|toddler|baby/i, optional: true },
      { name: "Zayan's lunch", kind: "addon", addon_of: "Lunch", usual_people: ["Zayan"], match: /zayan|toddler|baby/i, optional: true },
    ],
    // On her office days both are out at lunch: no Lunch is cooked Tue–Thu.
    away: [{ person: "Farah", slots: ["Lunch"], days: OFFICE }, { person: "Zayan", slots: ["Lunch"], days: OFFICE }],
    library: [
      // Named dishes only: paratha, upma, roti, sabzi, dal, fish curry and khichdi (at his dinner) are their words for parts.
      ...dish("Bread omelette", ["Breakfast"]),
      ...dish("Banana pancake", ["Breakfast"], { alsoSlots: ["Zayan's breakfast"] }), ...dish("Idli", ["Breakfast"], { alsoSlots: ["Zayan's breakfast"] }),
      ...dish("Ragi porridge", ["Breakfast"], { alsoSlots: ["Zayan's breakfast"] }),
      ...dish("Dal chawal", ["Lunch"]), ...dish("Chicken biryani", ["Lunch"], { days: ["Sun"] }),
      ...dish("Khichdi", ["Lunch"], { alsoSlots: ["Zayan's lunch"] }), ...dish("Dal rice", ["Lunch"], { alsoSlots: ["Zayan's lunch"] }),
      ...dish("Chicken curry", ["Dinner"]), ...dish("Mutton curry", ["Dinner"], { frequency: "rarely" }),
      ...dish("Dal rice", ["Zayan's dinner"]), ...dish("Vegetable daliya", ["Zayan's dinner"]),
    ],
    rules: [
      avoid("no_pork", "No pork", ["pork"], /pork/i),
      avoid("nuts_zayan", "Zayan: no nuts (cashew allergy)", ["nuts"], /cashew|nut|allerg/i, { who: "Zayan" }),
      avoid("no_sugar_zayan", "Zayan: no sugar", ["sugar"], /sugar/i, { who: "Zayan" }),
      note("less_salt_zayan", "less salt for Zayan", "Zayan", /salt/i),
    ],
    noted: [{ id: "halal", re: /halal/i }],
    week: [{ kind: "guests", day: "Fri", slot: "Dinner", count: 3, occasion: "her sister's family for dinner" }],
    cuisines: ["north"],
    // Zayan's khichdi or dal rice at a home lunch is said of him alone and of no one meal: not scored as a meal.
    meals: [
      { slot: "Breakfast", templates: [tpl(["Paratha"]), tpl([kindPart("Egg/Eggs", { dish: "Bread omelette" })]), tpl(["Upma"]),
        tpl([items("Banana pancake")]), tpl(["Idli"]), tpl([kindPart("Porridge", { dish: "Ragi porridge" })])] },
      { slot: "Lunch", templates: [tpl(["Rice", "Roti", "Dal", "Sabzi"]), tpl([kindPart("Biryani", { dish: "Chicken biryani" })], { days: ["Sun"] })] },
      { slot: "Dinner", templates: [tpl(["Roti", kindPart("Chicken/Curry", { dish: "Chicken curry" })]), tpl(["Roti", "Sabzi", "Dal"]),
        tpl(["Roti", kindPart("Fish & seafood/Fish curry", { words: "fish curry" })], { days: ["Wed"] }),
        tpl(["Roti", kindPart("Mutton/Curry", { dish: "Mutton curry" })], "rarely")] },
      { slot: "Zayan's dinner", templates: [tpl(["Khichdi"]), tpl([kindPart("Dal", { dish: "Dal rice" })]),
        tpl([kindPart("Porridge", { dish: "Vegetable daliya" })])] },
    ], cuisinesAlso: ["punjab", "south", "central", "continental"],
    judgeNotes: ["Zayan (2) has his own mashed dinner every night (khichdi, dal rice, daliya), also on Saturday when Farah orders in for herself.",
      "Nobody is home for lunch Tuesday to Thursday.", "No pork; Zayan: no nuts (cashew allergy), no sugar, less salt.", "Fish curry on Wednesday; three guests at Friday dinner this week."],
  },
};
