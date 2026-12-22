import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, Confirm, ErrorCard, Icon, Page, Row, Skeleton, safeHref, useNow, useTable, useToast } from "../flock/ui";
import { addDays, dayLabel, mondayOf, todayStr, weekdayLong, weekdayOf } from "../../server/dates";
import { DishPanel, dishesSent } from "./DishPanel";
import { PlayLink } from "./Thumb";
import { dishNote, mealLines, platesDate, slotLabel, slotsOnDay, textList } from "./format";
import { addedToast, changedToast, personDay, personSlotsOn, type NutritionAnswer, type PersonDay } from "./personDay";
import { PersonTab, PersonView, unitSent } from "./PersonPanel";
import { AddSheet, type AddTarget } from "./AddSheet";
import { changeKey, changesLeft, ownLine, portionKey, stepOf, stepPortion, withChanges } from "./portions";
import type { AddedDish } from "../../server/core/nutrition";
import { PlannerObject } from "./PlannerObject";
import type { PlateDish } from "../../server/core/plateDishes";
import { mealPast } from "./mealPast";
import { send, useLive, why, type DishView, type Family, type MealView, type RecipeRow, type WeekView } from "./shared";

const sameSlot = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Narrower than this, the tabs are drawn at the phone's size. */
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

/** The day `#/plates?date=…` names, kept when the link changes; else today. */
function useLinkedDay(today: string): string {
  const read = () => platesDate(typeof location === "undefined" ? "" : location.hash);
  const [date, setDate] = useState(read);
  useEffect(() => {
    const on = () => setDate(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return date ?? today;
}

/** One day's plates (owner, 22 Dec: mockup "Meal Planner week list", Plates.dc.html), opened from the Plates row under a day on the
 *  Week page, with "‹ Week" back to it. Below its title, the per-person view as it was on the Week page (plates v2, 18 Dec): tabs
 *  "Menu" (the day's whole-house meals, each with Edit) and one per person of the house, each the numbers card, then a card per
 *  meal with the drawn plate, each dish's portion with − n + on its row, and "+ Add to Ekta's dinner" (PersonPanel.tsx,
 *  AddSheet.tsx, personDay.ts, portions.ts). Today's meals already over (mealPast.ts) are left out; the numbers stay the day's. */
export function PlatesPage() {
  const now = useNow();
  const clock = new Date(now);
  const today = todayStr(clock);
  const day = useLinkedDay(today);
  const weekStart = mondayOf(day);
  const week = useLive<WeekView>(`weeks/${weekStart}`, ["slot_days", "slot_dishes", "dish_ingredients", "library"]);
  // Each tracked person's plate at each meal of the day's week (the week is what the person's slots are read from), and the
  // house's people with who is tracked and their aims (GET /api/plan/nutrition).
  const nutrition = useLive<NutritionAnswer>(`plan/nutrition?from=${weekStart}&to=${addDays(weekStart, 6)}`, ["slot_days", "slot_dishes", "library", "house", "planner_household"]);
  const family = useLive<Family>("family", ["house", "people", "slots", "planner_household"]);
  const recipes = useTable<RecipeRow>("saved_recipes", { limit: 500 });
  const toast = useToast();
  const [ref, width] = useWidth();
  const phone = width === 0 || width < PHONE_WIDTH;
  const [editing, setEditing] = useState<string | null>(null);                       // the meal open for edit: "date|slot"
  // The meal editor's session, sent with each of its saves: a dish taken off and one added while it is open is one swap (live run
  // 14: each tap is saved on its own, so the add reached plates that never had the dish taken off).
  const editSession = useRef<string | null>(null);
  useEffect(() => { editSession.current = editing ? `${editing}|${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` : null; }, [editing]);
  const [panel, setPanel] = useState<{ key: string; dish: string } | null>(null);    // a dish's full editor: its id, or "new"
  const [busy, setBusy] = useState(false);
  // "menu" or a person; null (as it opens) is the first person's tab: the page is opened for the plates.
  const [phoneTab, setPhoneTab] = useState<string | null>(null);
  const [hit, setHit] = useState<{ who: string; row: string } | null>(null);        // the row just changed: "slot|dish" or "slot|#id"
  const [adding, setAdding] = useState<AddTarget | null>(null);                     // the add sheet open
  const [changed, setChanged] = useState<Record<string, number>>({});              // portions saved, ahead of the read
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const said = useRef<{ key: string; from: number | null; was: Promise<unknown[] | null>; timer?: ReturnType<typeof setTimeout> } | null>(null);
  const [asking, setAsking] = useState<{ date: string; slot: string; dishes: number } | null>(null);
  // Another day's link: start that day afresh.
  useEffect(() => { setEditing(null); setPanel(null); setHit(null); setPhoneTab(null); }, [day]);

  /** Today's meals already over by the clock: not shown on this page. */
  const past = (slot: string) => mealPast(slot, day, today, clock);
  const days = week.data?.days ?? [];
  const allMeals = days.flatMap((d) => d.meals);
  // The house's slots in planning order (Breakfast, Lunch and Dinner until any is saved); any other slot a meal was planned in after them.
  const saved = (family.data?.slots ?? []).map((s) => s.name);
  const slots = saved.length ? [...saved] : ["Breakfast", "Lunch", "Dinner"];
  for (const m of allMeals) if ((m.ordered_in || m.dishes.length) && !slots.some((s) => sameSlot(s, m.slot))) slots.push(m.slot);
  const mealAt = (date: string, slot: string) => days.find((d) => d.date === date)?.meals.find((m) => sameSlot(m.slot, slot));
  // A day shows only the slots that happen on it, and any slot with a meal saved there (no weekend "Snack box · Nothing planned").
  const slotsOn = (date: string) => slotsOnDay(slots, days.find((d) => d.date === date));
  const everyone = (family.data?.people ?? []).map((p) => p.name);

  // Nutrition: with the family's switch on, everyone's day (portions just changed already in it); off, none at all.
  const people = nutrition.data?.people ?? [];
  const tracked = people.filter((p) => p.tracked);
  const dayMeals = days.find((d) => d.date === day)?.meals ?? [];
  const read = nutrition.data?.plates;
  const plates = withChanges(read ?? [], changed);
  // A person's tab shows only the slots that happen that day, as the week list does (no Saturday "Snack box · Not planned").
  const daySlots = days.find((d) => d.date === day)?.slots ?? null;
  const personDays = tracked.map((p) => personDay(p, day, personSlotsOn(p, day, slots, daySlots, allMeals, plates), dayMeals, plates));
  // A change the read has caught up with is the read's now.
  useEffect(() => { if (read) setChanged((c) => (Object.keys(c).length ? changesLeft(read, c) : c)); }, [read]);
  const phoneShown = phoneTab === "menu" ? null : personDays.find((d) => d.person.who === phoneTab) ?? personDays[0] ?? null;

  /** One step of a person's portion of a dish, saved at once (in the order tapped) as their portion of it at every meal from now
   *  (POST /api/plan/portions); the toast comes once the taps stop, its Undo puts back the rows from before them (restorePortion). */
  const savePortion = (who: string, dish: string, count: number, unit: PlateDish["unit"]) => {
    const key = portionKey(who, dish);
    setChanged((c) => ({ ...c, [key]: count }));
    const run = saving.current.then(() => send<{ was?: unknown[] }>("plan/portions", { who, dish, count, ...unitSent(unit) }));
    saving.current = run.catch(() => undefined);
    return run.catch((e) => {
      setChanged((c) => { const { [key]: _gone, ...rest } = c; return rest; });
      toast.show({ message: `Couldn't save the portion: ${why(e)}`, tone: "danger" });
      throw e;
    });
  };
  /** Undo (live run 5): the dish's rows put back exactly as they were before the first tap (`was`), so an assumed portion stays
   *  assumed and a dish with no row has none again. */
  const restorePortion = (who: string, dish: string, from: number, was: Promise<unknown[] | null>) => {
    const key = portionKey(who, dish);
    setChanged((c) => ({ ...c, [key]: from }));
    const run = Promise.all([saving.current, was]).then(([, rows]) => (rows ? send("plan/portions", { who, dish, restore: rows }) : undefined));
    saving.current = run.catch(() => undefined);
    return run.catch((e) => {
      setChanged((c) => { const { [key]: _gone, ...rest } = c; return rest; });
      toast.show({ message: `Couldn't undo the portion: ${why(e)}`, tone: "danger" });
    });
  };
  /** One step of a dish on a person's plate. A planned dish: their portion every time they have it, saved at once, the row tinted
   *  with "Ekta's rice is now ¾ big bowl everywhere", the toast once the taps stop with Undo (restorePortion). An added dish: that
   *  meal only (stepAdded). */
  const step = (p: PersonDay, slot: string, d: PlateDish, dir: 1 | -1) => {
    if (d.added) return stepAdded(p, slot, d, dir);
    const to = stepPortion(d.count, dir, d.unit);
    if (to === null || to === d.count) return;
    const key = changeKey(p.person.who, d);
    setHit({ who: p.person.who, row: `${slot.trim().toLowerCase()}|${d.dish.trim().toLowerCase()}` });
    // Kept at the tap, not once saved (review M5): a tap before the last save comes back still goes back to the first count, and
    // only the last tap's toast shows. Another dish's toast is left to show.
    const first = said.current?.key === key ? said.current : null;
    const from = first ? first.from : d.count;
    if (first) clearTimeout(first.timer);
    const saved = savePortion(p.person.who, d.dish, to, d.unit);
    // The rows before the first tap of these taps: what its save took the place of.
    const tap: NonNullable<typeof said.current> = { key, from, was: first ? first.was : saved.then((r) => r?.was ?? null, () => null) };
    said.current = tap;
    saved.then(() => {
      if (said.current?.key === key && said.current !== tap) return;
      tap.timer = setTimeout(() => {
        if (said.current === tap) said.current = null;
        toast.show({ message: changedToast(p.person.name, d.dish, to, d.unit), tone: "success",
          ...(from !== null && from !== to ? { action: { label: "Undo", onClick: () => { setHit(null); void restorePortion(p.person.who, d.dish, from, tap.was); } } } : {}) });
      }, 700);
    }, () => { if (said.current === tap) said.current = null; });
  };
  /** An added dish steps on its own, for that meal only; stepped to none it comes off, with Undo (owner, 18 Dec). */
  const stepAdded = (p: PersonDay, slot: string, d: PlateDish, dir: 1 | -1) => {
    const id = d.added!.id, key = changeKey(p.person.who, d), s = stepOf(d.unit);
    const to = Math.max(0, Math.round(((d.count ?? 0) + dir * s) / s) * s);
    if (to === d.count) return;
    setChanged((c) => ({ ...c, [key]: to }));
    const run = saving.current.then(() => send<{ was: AddedDish }>("plan/added/set", { who: p.person.who, id, count: to }));
    saving.current = run.catch(() => undefined);
    run.then((r) => {
      if (to > 0) return;
      toast.show({ message: addedToast(d.dish, p.person.name, slot, true), tone: "success", action: { label: "Undo", onClick: () => {
        setChanged((c) => ({ ...c, [key]: r.was.count }));
        const back = saving.current.then(() => send("plan/added/restore", { who: p.person.who, id, item: r.was }));
        saving.current = back.catch(() => undefined);
        back.catch((e) => toast.show({ message: `Couldn't undo: ${why(e)}`, tone: "danger" }));
      } } });
    }, (e) => {
      setChanged((c) => { const { [key]: _gone, ...rest } = c; return rest; });
      toast.show({ message: `Couldn't change it: ${why(e)}`, tone: "danger" });
    });
  };
  /** The add sheet for a person's meal: their meals that day cooked at home, and not over yet, are the ones it may switch to. */
  const openAdd = (p: PersonDay, slot: string) =>
    setAdding({ day: p, date: day, slot, slots: p.meals.filter((m) => (m.numbers !== null || m.dishes.length > 0) && !past(m.slot)).map((m) => m.slot) });
  /** Added (the sheet closes): "Sprouts salad added to Ekta's dinner", with Undo taking it off again. */
  const added = (a: AddedDish) => {
    const p = adding?.day.person;
    setAdding(null);
    void nutrition.refetch();
    if (!p) return;
    setHit({ who: p.who, row: `${a.meal.trim().toLowerCase()}|#${a.id}` });
    toast.show({ message: addedToast(a.dish, p.name, a.meal), tone: "success", action: { label: "Undo", onClick: () => {
      setHit(null);
      const back = saving.current.then(() => send("plan/added/restore", { who: p.who, id: a.id, item: null }));
      saving.current = back.catch(() => undefined);
      back.then(() => void nutrition.refetch(), (e) => toast.show({ message: `Couldn't undo: ${why(e)}`, tone: "danger" }));
    } } });
  };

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
  const setDishes = (date: string, slot: string, list: DishView[]) => void save(date, slot, { dishes: dishesSent(list), ...(editSession.current ? { edit: editSession.current } : {}) });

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
    // Under the dishes: what differs from everyone eating them, and (nutrition on) whose plate has a dish of their own.
    const own = ownLine(plates, m.date, m.slot, (who) => people.find((p) => p.who === who)?.name ?? who);
    const under = [mealLines(m, everyone).secondary, own].filter(Boolean).join(" · ") || undefined;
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
      return <div className="pl-editor"><DishPanel key={panel.dish} dish={dish} dishes={dishes} at={{ date, slot: at }} portions={!tracked.length} edit={editSession.current} onDone={() => { setPanel(null); refetch(); }} /></div>;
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

  // While the numbers load, a placeholder where the tabs go (no jump when they land); a failed read says so, with a retry.
  const nutritionNote = !nutrition.data && nutrition.error ? (
    <div className="pl-nutrition-note"><span className="pl-quiet">{`Couldn't load the nutrition: ${nutrition.error}`}</span>
      <Row><Button size="sm" variant="ghost" onClick={() => void nutrition.refetch()}>Try again</Button></Row></div>
  ) : !nutrition.data ? <div className="pl-nutrition-note"><Skeleton variant="card" lines={4} /></div> : null;
  const personView = (d: PersonDay, title: ReactNode) => (
    <PersonView key={`${day}-${d.person.who}`} day={d} title={title} phone={phone} busy={false} past={past}
      changed={hit?.who === d.person.who ? hit.row : null} onStep={(slot, dish, dir) => step(d, slot, dish, dir)} onAdd={(slot) => openAdd(d, slot)} />
  );
  const menuSlots = slotsOn(day).filter((s) => !past(s));
  const tabs = (
    <div className="pl-week-phone">
      {tracked.length ? (
        <div className="pl-tabs pl-tabs-phone" role="tablist" aria-label="Menu or whose plates" style={{ gridTemplateColumns: `repeat(${personDays.length + 1}, minmax(0, 1fr))` }}>
          <button type="button" role="tab" aria-selected={!phoneShown} className={phoneShown ? "pl-tab" : "pl-tab pl-tab-sel"} onClick={() => { setPhoneTab("menu"); setHit(null); }}>
            <span className="pl-tab-bird"><PlannerObject name="thali" size={28} /></span><span>Menu</span>
          </button>
          {personDays.map((d) => <PersonTab key={d.person.who} day={d} phone selected={d === phoneShown} onPick={() => { setPhoneTab(d.person.who); setHit(null); }} />)}
        </div>
      ) : nutritionNote}
      <div className={tracked.length ? "pl-tab-panel pl-tab-panel-phone" : "pl-menu-plain"} role={tracked.length ? "tabpanel" : undefined}>
        {phoneShown ? personView(phoneShown, <span className="pl-tab-title">{`${phoneShown.person.name} · ${longDay(day)}`}</span>) : <>
          {menuSlots.map((slot) => {
            const key = `${day}|${slot}`;
            return (
              <div className="pl-meal-card" key={slot}>
                <div className="pl-meal-card-head">
                  <span className="pl-meal-card-main"><span className="pl-slot-cap">{slotLabel(slot, family.data?.slots ?? [])}</span>{mealWhat(mealAt(day, slot))}</span>
                  {editButton(key)}
                </div>
                {editing === key ? editor(day, slot) : null}
              </div>
            );
          })}
          {menuSlots.length || day !== today ? null : <span className="pl-quiet">Nothing more to eat today.</span>}
          {tracked.length ? <span className="pl-quiet">Tap a name above for that person’s plates and numbers.</span> : null}
        </>}
      </div>
    </div>
  );

  const label = day === today ? "Today" : day === addDays(today, 1) ? "Tomorrow" : weekdayLong(day);
  return (
    <Page>
      <div ref={ref} className="pl-week pl-plates-page">
        {/* The app's page has a <base>: a bare "#/week" href would load the page afresh (and drop its query), so the hash is set here. */}
        <a className="pl-back" href="#/week" onClick={(e) => { e.preventDefault(); location.hash = "#/week"; }}><Icon name="chevron-left" size={22} />Week</a>
        <div className="pl-plates-title">
          <h1><span className={day === today ? "pl-plates-today" : undefined}>{label}</span> · Plates</h1>
          <small>{`${weekdayOf(day)}, ${dayLabel(day).slice(4)}`}</small>
        </div>
        {week.error && !week.data ? <ErrorCard title="Couldn't load the day" message={week.error} onRetry={() => void week.refetch()} />
          : !week.data ? <Skeleton variant="card" lines={6} />
          : tabs}
      </div>
      <AddSheet target={adding} phone={phone} onClose={() => setAdding(null)} onAdded={added} />
      <Confirm
        open={!!asking} title={asking ? `Order in for ${asking.slot} on ${dayLabel(asking.date)}?` : ""}
        body={asking ? `Its ${asking.dishes === 1 ? "dish is" : `${asking.dishes} dishes are`} taken off the plan, and nothing is bought for it.` : undefined}
        confirmLabel="Order in" onConfirm={() => { const a = asking!; setAsking(null); orderIn(a.date, a.slot, true); }} onCancel={() => setAsking(null)}
      />
    </Page>
  );
}
