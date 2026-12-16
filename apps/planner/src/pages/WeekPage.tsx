import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AvatarStack, Button, Confirm, ErrorCard, Icon, Page, Row, Skeleton, Value, safeHref, useApp, useTable, useToast } from "../flock/ui";
import { addDays, dayLabel, mondayOf, todayStr, weekDates, weekdayLong, weekdayOf } from "../../server/dates";
import { DishPanel, dishesSent } from "./DishPanel";
import { PlayLink } from "./Thumb";
import { agentName, dishNote, linkWeek, mealLines, plannedText, textList, weekTitle, weekToOpen } from "./format";
import { dayToOpen, namesText, personDay, slotsEaten, untrackedText, type NutritionAnswer } from "./rings";
import { NutritionPanel } from "./NutritionRings";
import { PlannerObject } from "./PlannerObject";
import { send, useLive, why, type DishView, type Family, type MealView, type RecipeRow, type WeekView } from "./shared";

const sameSlot = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Narrower than this, the page is the phone's: a date strip, the day's meals, then its nutrition. Two columns below it would squeeze
 *  the dish names (review M2), so a small tablet gets the phone layout too. */
const PHONE_WIDTH = 760;
/** "Thursday 17 Dec". */
const longDay = (date: string) => `${weekdayLong(date)} ${dayLabel(date).slice(4)}`;
/** What a meal not cooked at home says in the list. */
const AWAY_WORDS: Record<string, string> = { eaten_out: "Eating out", ordered_in: "Ordered in", leftovers: "Leftovers", skipped: "Skipped" };

/** How wide the page's own box is (the side chat takes some of the window), read again when it changes. */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.getBoundingClientRect().width);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** The week (owner, 16 Dec; mockup "Meal Planner — Week page, rings"). Wide: every day down the left with its Breakfast, Lunch
 *  and Dinner, the picked day's nutrition on the right. Phone: the seven days as a strip, the picked day's meals, then its
 *  nutrition. A meal's Edit opens it in place: its dishes with × to take one off, + to add one, Done. Nutrition only for tracked
 *  people: rings per person (NutritionRings.tsx, rings.ts). */
export function WeekPage() {
  const thisWeek = mondayOf(todayStr());
  // The planned week: the one the link names ("#/week?week=…", the Sunday message), else next week. The page opens on it when
  // nothing is planned in this week from today on (a Sunday, or a first week planned mid-week for the next).
  const [planned] = useState(() => linkWeek(typeof location === "undefined" ? "" : location.hash) ?? addDays(thisWeek, 7));
  const [weekStart, setWeekStart] = useState(thisWeek);
  const [chosen, setChosen] = useState(false);
  const week = useLive<WeekView>(`weeks/${weekStart}`, ["slot_days", "slot_dishes", "dish_ingredients", "library"]);
  // Each tracked person's plate at each meal, and the house's people with who is tracked and their aims (GET /api/plan/nutrition).
  const nutrition = useLive<NutritionAnswer>(`plan/nutrition?from=${weekStart}&to=${addDays(weekStart, 6)}`, ["slot_days", "slot_dishes", "library", "house", "planner_household"]);
  const other = useLive<WeekView>(`weeks/${planned}`, ["slot_days"]);
  const family = useLive<Family>("family", ["house", "people", "slots", "planner_household"]);
  const recipes = useTable<RecipeRow>("saved_recipes", { limit: 500 });
  const agent = agentName(useApp().display);
  const toast = useToast();
  const [ref, width] = useWidth();
  const phone = width > 0 && width < PHONE_WIDTH;
  const [picked, setPicked] = useState<string | null>(null);
  const [draws, setDraws] = useState(0);
  const [editing, setEditing] = useState<string | null>(null);                       // the meal open for edit: "date|slot"
  const [panel, setPanel] = useState<{ key: string; dish: string } | null>(null);    // a dish's full editor: its id, or "new"
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState(false);
  const [asking, setAsking] = useState<{ date: string; slot: string; dishes: number } | null>(null);

  const go = (to: string) => { setEditing(null); setPanel(null); setPicked(null); setChosen(true); setWeekStart(to); };
  // Decided once, before the family picks a week themselves.
  useEffect(() => {
    if (chosen || weekStart !== thisWeek) return;
    const to = weekToOpen({ thisWeek, today: todayStr(), planned, current: week.data, other: other.data });
    if (to === null) return;
    setChosen(true);
    if (to !== thisWeek) setWeekStart(to);
  }, [chosen, weekStart, thisWeek, planned, week.data, other.data]);

  const today = todayStr();
  const dates = weekDates(weekStart);
  const day = picked && dates.includes(picked) ? picked : dayToOpen(weekStart, dates, today);
  const pick = (date: string) => { if (date === day) return; setPicked(date); setEditing(null); setPanel(null); setDraws((n) => n + 1); };
  const days = week.data?.days ?? [];
  const allMeals = days.flatMap((d) => d.meals);
  // The house's slots in planning order (Breakfast, Lunch and Dinner until any is saved); any other slot a meal was planned in after them.
  const saved = (family.data?.slots ?? []).map((s) => s.name);
  const slots = saved.length ? [...saved] : ["Breakfast", "Lunch", "Dinner"];
  for (const m of allMeals) if ((m.ordered_in || m.dishes.length) && !slots.some((s) => sameSlot(s, m.slot))) slots.push(m.slot);
  const mealAt = (date: string, slot: string) => days.find((d) => d.date === date)?.meals.find((m) => sameSlot(m.slot, slot));
  const everyone = (family.data?.people ?? []).map((p) => p.name);

  // Nutrition: the tracked people's picked day; nobody tracked, none at all.
  const people = nutrition.data?.people ?? [];
  const tracked = people.filter((p) => p.tracked);
  const dayMeals = days.find((d) => d.date === day)?.meals ?? [];
  const plates = nutrition.data?.plates ?? [];
  const personDays = tracked.map((p) => personDay(p, day, slotsEaten(p, slots, allMeals, plates), dayMeals, plates));
  const untracked = untrackedText(people.filter((p) => !p.tracked).map((p) => p.name));

  const refetch = () => { void week.refetch(); void nutrition.refetch(); };
  const save = async (date: string, slot: string, body: object) => {
    setBusy(true);
    try { await send("slot-days", { date, slot, ...body }); refetch(); }
    catch (e) { toast.show({ message: `Couldn't save: ${why(e)}`, tone: "danger" }); }
    finally { setBusy(false); }
  };
  // The same changes as the agent's set_slot_day: ordered in takes its dishes off, cooked at home again plans its dishes; a
  // meal's dishes are saved as its whole list.
  const orderIn = (date: string, slot: string, on: boolean) => { setEditing(null); void save(date, slot, { skip: on ? "ordered_in" : null }); };
  const setDishes = (date: string, slot: string, list: DishView[]) => void save(date, slot, { dishes: dishesSent(list) });

  /** A dish's video: the dish's own (kept by its name across weeks), else the first link of the recipe it points at. Only a
   *  safe link is ever shown. */
  const linkOf = (d: DishView): { href: string; thumbnail: string | null } | null => {
    const own = safeHref(d.video?.url ?? d.video_url);
    if (own) return { href: own, thumbnail: d.video?.thumbnail ?? null };
    const recipe = d.recipe_id ? recipes.rows.find((r) => r.id === d.recipe_id) : undefined;
    const href = recipe ? textList(recipe.links).map((l) => safeHref(l)).find((l) => l) : null;
    return href ? { href, thumbnail: recipe?.thumbnail ?? null } : null;
  };
  /** Dishes to add with one tap: the week's other dishes in this slot, not on this meal yet, three at most. */
  const suggestions = (date: string, slot: string, have: DishView[]): DishView[] => {
    const seen = new Set(have.map((d) => d.name.trim().toLowerCase()));
    const out: DishView[] = [];
    for (const m of allMeals) {
      if (m.date === date || !sameSlot(m.slot, slot) || m.ordered_in) continue;
      for (const d of m.dishes) { const k = d.name.trim().toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(d); } }
    }
    return out.slice(0, 3);
  };

  /** A meal's words: its dishes (and under them only what differs from everyone eating them), or why it is not cooked at home
   *  (the bell for eating out), or nothing planned. */
  const mealWhat = (m: MealView | undefined) => {
    if (m?.ordered_in) {
      const words = AWAY_WORDS[m.skip ?? "ordered_in"] ?? "Not at home";
      return <span className="pl-away">{m.skip === "eaten_out" ? <PlannerObject name="hotel-bell" size={18} /> : null}{phone && m.skip === "eaten_out" ? `${words} · no numbers` : words}</span>;
    }
    if (!m || !m.dishes.length) return <span className="pl-quiet">Nothing planned</span>;
    const under = mealLines(m, everyone).secondary;
    return (
      <span className="pl-meal-what">
        <span className="pl-dishes">{[...new Set(m.dishes.map((d) => d.name))].join(", ")}</span>
        {under ? <span className="pl-quiet">{under}</span> : null}
      </span>
    );
  };
  const editButton = (key: string) => (
    <button type="button" className="pl-edit" aria-expanded={editing === key} onClick={(e) => { e.stopPropagation(); setPanel(null); setEditing(editing === key ? null : key); }}>
      <Icon name={editing === key ? "check" : "pencil"} size={14} />{editing === key ? "Done" : "Edit"}
    </button>
  );
  /** A meal open for edit: each dish with × (and its video), dishes to add, and whether it is cooked at home. A dish's name opens
   *  its full editor (portions, what it needs bought). */
  const editor = (date: string, slot: string) => {
    const m = mealAt(date, slot), key = `${date}|${slot}`, at = m?.slot ?? slot, dishes = m && !m.ordered_in ? m.dishes : [];
    if (panel?.key === key) {
      const dish = panel.dish === "new" ? null : dishes.find((d) => d.id === panel.dish) ?? null;
      return <div className="pl-editor"><DishPanel key={panel.dish} dish={dish} dishes={dishes} at={{ date, slot: at }} onDone={() => { setPanel(null); refetch(); }} /></div>;
    }
    if (m?.ordered_in) return (
      <div className="pl-editor">
        <Row><Button size="sm" variant="soft" disabled={busy} onClick={() => orderIn(date, at, false)}>Cook at home instead</Button></Row>
      </div>
    );
    return (
      <div className="pl-editor">
        {dishes.map((d) => {
          const link = linkOf(d), note = dishNote(d);
          return (
            <div className="pl-edit-dish" key={d.id}>
              <button type="button" className="pl-dish-name" onClick={() => setPanel({ key, dish: d.id })} title="Portions and what it needs bought">
                {d.name}{note ? <span className="pl-quiet-inline">{` ${note}`}</span> : null}
              </button>
              <span className="pl-edit-tail">
                {link ? <PlayLink href={link.href} thumbnail={link.thumbnail} label={`Watch the ${d.name} video`} /> : null}
                <button type="button" className="pl-x" disabled={busy} aria-label={`Remove ${d.name}`} onClick={() => setDishes(date, at, dishes.filter((x) => x.id !== d.id))}>
                  <Icon name="x" size={14} />
                </button>
              </span>
            </div>
          );
        })}
        <div className="pl-quiet pl-add-label">Add a dish</div>
        <div className="pl-adds">
          {suggestions(date, slot, dishes).map((d) => (
            <button type="button" className="pl-add" key={d.id} disabled={busy}
              onClick={() => setDishes(date, at, [...dishes, { ...d, portion_note: null }])}><Icon name="plus" size={13} />{d.name}</button>
          ))}
          <button type="button" className="pl-add" onClick={() => setPanel({ key, dish: "new" })}><Icon name="plus" size={13} />Another dish</button>
        </div>
        <Row><Button size="sm" variant="ghost" disabled={busy}
          onClick={() => (dishes.length ? setAsking({ date, slot: at, dishes: dishes.length }) : orderIn(date, at, true))}>{`${at} is ordered in`}</Button></Row>
      </div>
    );
  };

  const status = week.data?.status ?? null;
  const subtitle = status === null ? `Not planned yet · ask ${agent} to plan it`
    : phone ? `Tell ${agent} to change anything`
    : `${week.data?.planned_at ? plannedText(week.data.planned_at) : "Planned"} · tell ${agent} to change anything`;
  // While the numbers load, a placeholder where the panel goes (no jump when it lands); a failed read says so, with a retry.
  const nutritionPanel = tracked.length ? (
    <NutritionPanel days={personDays} dateText={longDay(day)} untracked={untracked} details={details} onDetails={() => setDetails((v) => !v)}
      heading={!phone} drawKey={`${day}-${draws}`} />
  ) : !nutrition.data && nutrition.error ? (
    <div className="pl-nutrition pl-nutrition-note"><span className="pl-quiet">{`Couldn't load the nutrition: ${nutrition.error}`}</span>
      <Row><Button size="sm" variant="ghost" onClick={() => void nutrition.refetch()}>Try again</Button></Row></div>
  ) : !nutrition.data ? <div className="pl-nutrition pl-nutrition-note"><Skeleton variant="card" lines={4} /></div> : null;

  // The other week: in the header when wide; on a phone beside the day's title, so the header is the title and the avatars (mockup).
  const weekSwitch = (variant: "soft" | "ghost") => weekStart === thisWeek
    ? <Button size="sm" variant={variant} icon="calendar" onClick={() => go(addDays(weekStart, 7))}>Next week</Button>
    : <Button size="sm" variant={variant} icon="calendar" onClick={() => go(thisWeek)}>This week</Button>;
  const wide = (
    <div className={nutritionPanel ? "pl-week-cols" : "pl-week-cols pl-week-one"}>
      <div className="pl-days">
        {dates.map((date) => {
          const sel = date === day;
          return (
            <div key={date} className={sel ? "pl-day pl-day-sel" : "pl-day"} onClick={() => pick(date)}>
              <button type="button" className="pl-day-date" aria-pressed={sel} aria-label={longDay(date)} onClick={(e) => { e.stopPropagation(); pick(date); }}>
                <small>{weekdayOf(date)}</small><b className={sel || date === today ? "pl-day-num pl-day-now" : "pl-day-num"}>{Number(date.slice(8))}</b>
              </button>
              <span className="pl-day-meals">
                {slots.map((slot) => {
                  const key = `${date}|${slot}`;
                  return (
                    <span className="pl-day-meal" key={slot}>
                      <span className="pl-day-line">
                        <i aria-hidden="true" />
                        <span className="pl-slot-name">{slot}</span>
                        {mealWhat(mealAt(date, slot))}
                        {sel ? editButton(key) : <span />}
                      </span>
                      {sel && editing === key ? <span className="pl-day-edit" onClick={(e) => e.stopPropagation()}>{editor(date, slot)}</span> : null}
                    </span>
                  );
                })}
              </span>
            </div>
          );
        })}
      </div>
      {nutritionPanel}
    </div>
  );
  const narrow = (
    <div className="pl-week-phone">
      <div className="pl-strip">
        {dates.map((date) => (
          <button type="button" key={date} aria-pressed={date === day} aria-label={longDay(date)} onClick={() => pick(date)}
            className={date === day ? "pl-chip-day pl-chip-sel" : date === today ? "pl-chip-day pl-chip-today" : "pl-chip-day"}>
            <small>{weekdayOf(date)}</small><span>{Number(date.slice(8))}</span>
          </button>
        ))}
      </div>
      <div className="pl-day-title-row"><div className="pl-day-title">{longDay(day)}</div>{weekSwitch("ghost")}</div>
      {slots.map((slot) => {
        const key = `${day}|${slot}`;
        return (
          <div className="pl-meal-card" key={slot}>
            <div className="pl-meal-card-head">
              <span className="pl-meal-card-main"><span className="pl-slot-cap">{slot}</span>{mealWhat(mealAt(day, slot))}</span>
              {editButton(key)}
            </div>
            {editing === key ? editor(day, slot) : null}
          </div>
        );
      })}
      {nutritionPanel ? <><div className="pl-section-title">Nutrition</div>{nutritionPanel}</> : null}
    </div>
  );

  return (
    <Page
      title={`${weekStart === thisWeek ? "This week · " : weekStart === addDays(thisWeek, 7) ? "Next week · " : ""}${weekTitle(weekStart)}`} subtitle={subtitle}
      actions={
        <Row>
          {status === "draft" ? <Value kind="select" value="Draft" tones={{ Draft: "warning" }} /> : null}
          {tracked.length && !phone ? <span className="pl-quiet">{`Tracking ${namesText(tracked.map((p) => p.name))}`}</span> : null}
          {tracked.length ? <AvatarStack people={people} /> : null}
          {phone ? null : weekSwitch("soft")}
        </Row>
      }
    >
      <div ref={ref} className="pl-week">
        {week.error && !week.data ? <ErrorCard title="Couldn't load the week" message={week.error} onRetry={() => void week.refetch()} />
          : !week.data ? <Skeleton variant="card" lines={6} />
          : phone ? narrow : wide}
      </div>
      <Confirm
        open={!!asking} title={asking ? `Order in for ${asking.slot} on ${dayLabel(asking.date)}?` : ""}
        body={asking ? `Its ${asking.dishes === 1 ? "dish is" : `${asking.dishes} dishes are`} taken off the plan, and nothing is bought for it.` : undefined}
        confirmLabel="Order in" onConfirm={() => { const a = asking!; setAsking(null); orderIn(a.date, a.slot, true); }} onCancel={() => setAsking(null)}
      />
    </Page>
  );
}
