import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Card, ErrorCard, Field, Icon, Page, Row, Schedule, Skeleton, Stack, Value, safeHref, scheduleAddKey, useApp, useNow, useTable, useToast } from "../flock/ui";
import { addDays, dayLabel, mondayOf, todayStr } from "../../server/dates";
import { NotPlanned } from "./NotPlanned";
import { DishPanel } from "./DishPanel";
import { PlayLink } from "./Thumb";
import { lastTimeText } from "../../server/dishText";
import { agentName, dishNote, mealLines, NOT_PLANNED, plannedText, planningText, platesLink, textList, weekHash, weekRange, weekTitle } from "./format";
import type { NutritionAnswer } from "./personDay";
import { ownLine } from "./portions";
import { mealPast } from "./mealPast";
import { send, useLive, why, type DishView, type Family, type MealView, type RecipeRow, type WeekView } from "./shared";

/** What is open in the schedule: a meal by its id (with one of its dishes, or a new one, being edited), or an add spot (a day,
 *  and the slot tapped if any) with the slot the new dish goes in. */
type Open = { meal: string; dish?: string } | { date: string; tapped?: string; slot?: string } | null;
const sameSlot = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** The row under a day's meals that opens its Plates page: a row of the schedule whose slot is none of the house's, so it sorts last. */
type PlatesRow = { id: string; date: string; plates: true };
type WeekRow = MealView | PlatesRow;
const isPlates = (r: WeekRow): r is PlatesRow => "plates" in r;
const PLATES = "Plates";

/** The page's address, read again when it changes. */
function useHash(): string {
  const read = () => (typeof location === "undefined" ? "" : location.hash);
  const [hash, setHash] = useState(read);
  useEffect(() => {
    const on = () => setHash(read());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

/** Today and the six days after it (owner, 22 Dec: mockup "Meal Planner week list"), as stage's week list: Today and Tomorrow big,
 *  the later days compact, days with nothing folded. Each meal with its dishes named once and, under them, only what differs
 *  from everyone eating it; an ordered-in meal muted; today's meals already over (mealPast.ts) greyed. A meal opens in place, its
 *  dishes editable there. With the family's nutrition on, a Plates row under each day's meals opens that day's Plates page
 *  (PlatesPage.tsx: a tab per person, the numbers and the drawn plate per meal). The range spans two weeks: both are read. */
export function WeekPage() {
  const now = useNow();
  const today = todayStr(new Date(now));
  const { next: onNext, from, to: last } = weekRange(useHash(), today);
  const thisWeek = mondayOf(today), nextWeek = addDays(thisWeek, 7);
  const week = useLive<WeekView>(`weeks/${thisWeek}`, ["slot_days", "slot_dishes", "dish_ingredients", "library"]);
  const next = useLive<WeekView>(`weeks/${nextWeek}`, ["slot_days", "slot_dishes", "dish_ingredients", "library"]);
  // Who has plates (with the family's switch on, everyone) and each one's own dishes at a meal (GET /api/plan/nutrition).
  const nutrition = useLive<NutritionAnswer>(`plan/nutrition?from=${from}&to=${last}`, ["slot_days", "slot_dishes", "library", "house", "planner_household"]);
  const family = useLive<Family>("family", ["house", "people", "slots", "planner_household"]);
  const recipes = useTable<RecipeRow>("saved_recipes", { limit: 500 });
  const agent = agentName(useApp().display);
  const toast = useToast();
  const [open, setOpen] = useState<Open>(null);
  // The open meal's editing session, sent with each of its saves: a dish taken off and one added while it is open is one swap.
  const openKey = open ? ("meal" in open ? open.meal : `${open.date}|${open.slot ?? ""}`) : null;
  const editSession = useRef<string | null>(null);
  useEffect(() => { editSession.current = openKey ? `${openKey}|${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` : null; }, [openKey]);

  const refetch = () => { void week.refetch(); void next.refetch(); void nutrition.refetch(); };
  const done = () => { setOpen(null); refetch(); };
  const setAway = async (date: string, slot: string, skip: string | null, reason: string | null) => {
    // The same mark as the agent's skip_meals: its dishes are off the plan, and back when it is planned again.
    try { const r = await send("slot-days", { date, slot, skip, reason }) as { planning?: boolean } | undefined; if (r?.planning) toast.show({ message: planningText(slot) }); setOpen(null); refetch(); }
    catch (e) { toast.show({ message: `Couldn't save: ${why(e)}`, tone: "danger" }); }
  };
  /** A dish's video: the dish's own (kept by its name across weeks), else the first link of the recipe it points at. Only a
   *  safe link is ever shown. */
  const linkOf = (d: DishView): { href: string; text: string; thumbnail: string | null } | null => {
    const own = safeHref(d.video?.url ?? d.video_url);
    if (own) return { href: own, text: "Video", thumbnail: d.video?.thumbnail ?? null };
    const recipe = d.recipe_id ? recipes.rows.find((r) => r.id === d.recipe_id) : undefined;
    const href = recipe ? textList(recipe.links).map((l) => safeHref(l)).find((l) => l) : null;
    return href ? { href, text: "Recipe video", thumbnail: recipe?.thumbnail ?? null } : null;
  };
  /** A meal's videos as small play buttons at the end of its row: one a dish, two at most. */
  const videos = (m: MealView) => {
    const shown = m.ordered_in ? [] : m.dishes.map((d) => ({ d, link: linkOf(d) })).filter((x) => x.link).slice(0, 2);
    return shown.length ? <Row>{shown.map(({ d, link }) => <PlayLink key={d.id} href={link!.href} thumbnail={link!.thumbnail} label={`Watch the ${d.name} video`} />)}</Row> : null;
  };

  // The weeks the seven days fall in (this week alone on a Monday; next week alone when it is the one shown), and those days.
  const weeks = [onNext ? null : week.data, nextWeek <= last ? next.data : null].filter((w): w is WeekView => !!w);
  const days = weeks.flatMap((w) => w.days).filter((d) => d.date >= from && d.date <= last);
  const everyone = (family.data?.people ?? []).map((p) => p.name);
  const meals = days.flatMap((d) => d.meals).filter((m) => m.ordered_in || m.dishes.length);
  // The house's slots in planning order (Breakfast, Lunch and Dinner until any is saved); any other slot a meal was planned in after them.
  const saved = (family.data?.slots ?? []).map((s) => s.name);
  const slots = saved.length ? saved : ["Breakfast", "Lunch", "Dinner"];
  for (const m of meals) if (!slots.some((s) => sameSlot(s, m.slot))) slots.push(m.slot);
  const slotOf = (m: MealView) => slots.find((s) => sameSlot(s, m.slot)) ?? m.slot;
  // A Plates row under a day with a meal cooked at home, whenever the family's nutrition is on (someone has plates).
  const people = nutrition.data?.people ?? [];
  const tracked = people.filter((p) => p.tracked);
  const platesRows: PlatesRow[] = tracked.length
    ? [...new Set(meals.filter((m) => m.dishes.length).map((m) => m.date))].map((date) => ({ id: `plates-${date}`, date, plates: true }))
    : [];
  const rows: WeekRow[] = [...meals, ...platesRows];
  const plates = nutrition.data?.plates ?? [];
  const past = (m: MealView) => mealPast(slotOf(m), m.date, today, new Date(now));
  const greyed = (m: MealView, node: ReactNode) => (past(m) ? <span className="pl-past">{node}</span> : node);
  /** Under a meal's dishes: what differs from everyone eating them, and (nutrition on) whose plate has a dish of their own. */
  const secondary = (m: MealView) => {
    const own = m.ordered_in ? null : ownLine(plates, m.date, m.slot, (who) => people.find((p) => p.who === who)?.name ?? who);
    return [mealLines(m, everyone).secondary, own].filter(Boolean).join(" · ") || undefined;
  };

  const planned = weeks.filter((w) => w.status !== null);
  const at = planned.map((w) => w.planned_at).filter((t): t is string => !!t).sort().pop();
  const subtitle = !planned.length ? `Not planned yet · ask ${agent} to plan it`
    : `${at ? plannedText(at) : "Planned"} · tell ${agent} to change anything`;
  const draft = planned.some((w) => w.status === "draft");
  const opened = open && "meal" in open ? meals.find((m) => m.id === open.meal) : undefined;

  const mealPanel = (m: MealView, editing: string | undefined) => (
    <Card title={`${slotOf(m)} · ${dayLabel(m.date)}`} meta={m.ordered_in ? NOT_PLANNED : undefined}>
      <Stack gap="md">
        {m.ordered_in ? null : (
          <>
            {m.dishes.map((d) => {
              if (editing === d.id) return <DishPanel key={d.id} dish={d} dishes={m.dishes} at={{ date: m.date, slot: m.slot }} portions={!tracked.length} edit={editSession.current} onDone={done} />;
              const link = linkOf(d), note = dishNote(d), lastTime = lastTimeText(d.last_time);
              return (
                <div className="pl-dish" key={d.id}>
                  <Stack gap="xs">
                    <Row>
                      <b>{d.name}</b>
                      {note ? <span className="pl-quiet">{note}</span> : null}
                      {link ? <a className="pl-chip" href={link.href} target="_blank" rel="noopener noreferrer"><Icon name="play" size={12} />{link.text}</a> : null}
                    </Row>
                    {lastTime ? <span className="pl-quiet">{`Last time: ${lastTime}`}</span> : null}
                  </Stack>
                  <Button size="sm" variant="ghost" icon="pencil" onClick={() => setOpen({ meal: m.id, dish: d.id })}>Edit</Button>
                </div>
              );
            })}
            {editing === "new" ? <DishPanel key={`${m.id}-new`} dish={null} dishes={m.dishes} at={{ date: m.date, slot: m.slot }} portions={!tracked.length} edit={editSession.current} onDone={done} />
              : <Row><Button size="sm" variant="ghost" icon="plus" onClick={() => setOpen({ meal: m.id, dish: "new" })}>Add a dish</Button></Row>}
          </>
        )}
        {editing ? null : <NotPlanned key={`off-${m.id}-${m.ordered_in}`} name={`note-${m.id}`} off={m.ordered_in} note={m.note} dishes={m.dishes.length} onChange={(skip, note) => void setAway(m.date, m.slot, skip, note)} />}
        <Row><Button size="sm" variant="ghost" onClick={() => setOpen(null)}>Close</Button></Row>
      </Stack>
    </Card>
  );
  /** A new dish on a day: in the slot tapped, or in one picked here when the whole day was tapped. */
  const addPanel = (o: { date: string; tapped?: string; slot?: string }) => (
    <Stack gap="md">
      {o.tapped ? null : (
        <Field type="select" name={`slot-${o.date}`} label="Meal" options={slots} value={o.slot ?? null}
          onChange={(v) => setOpen({ ...o, slot: v ? String(v) : undefined })} />
      )}
      {o.slot ? (
        <>
          <DishPanel key={`${o.date}-${o.slot}`} dish={null} dishes={meals.find((m) => m.date === o.date && sameSlot(m.slot, o.slot!))?.dishes ?? []} at={{ date: o.date, slot: o.slot }} portions={!tracked.length} edit={editSession.current} onDone={done} />
          <NotPlanned key={`off-${o.date}-${o.slot}`} name={`note-${o.date}-${o.slot}`} off={false} dishes={0} onChange={(skip, note) => void setAway(o.date, o.slot!, skip, note)} />
        </>
      ) : <Row><Button size="sm" variant="ghost" onClick={() => setOpen(null)}>Cancel</Button></Row>}
    </Stack>
  );
  const expanded = opened && open && "meal" in open
    ? { at: opened.id, label: `${slotOf(opened)} on ${dayLabel(opened.date)}`, onClose: () => setOpen(null), content: mealPanel(opened, open.dish) }
    : open && "date" in open
      ? { at: scheduleAddKey(open.date, open.tapped), label: `Add a dish on ${dayLabel(open.date)}`, onClose: () => setOpen(null), content: addPanel(open) }
      : null;
  const names = tracked.map((p) => p.name).join(" · ");
  const shown = onNext ? next : week;

  return (
    <Page
      title={`${onNext ? "Next week · " : ""}${weekTitle(from)}`} subtitle={subtitle}
      actions={<>
        {draft ? <Value kind="select" value="Draft" tones={{ Draft: "warning" }} /> : null}
        <Button size="sm" variant="soft" icon="calendar" onClick={() => { setOpen(null); location.hash = onNext ? "#/week" : weekHash(nextWeek); }}>{onNext ? "This week" : "Next week"}</Button>
      </>}
    >
      {shown.error && !shown.data ? <ErrorCard title="Couldn't load the week" message={shown.error} onRetry={() => void shown.refetch()} />
        : !shown.data ? <Skeleton variant="card" lines={6} />
        : (
          <div className="pl-week">
            <Schedule<WeekRow> rows={rows} today={today} from={from} days={7} date={(r) => r.date} slot={(r) => (isPlates(r) ? PLATES : slotOf(r))} slots={slots}
              title={(r) => (isPlates(r) ? <span className="pl-plates-names">{names}</span> : greyed(r, mealLines(r, everyone).title))}
              secondary={(r) => { if (isPlates(r)) return undefined; const s = secondary(r); return s ? greyed(r, s) : undefined; }}
              tone={(r) => (isPlates(r) ? "accent" : r.ordered_in ? "muted" : "neutral")}
              trailing={(r) => (isPlates(r)
                ? <span className="pl-plates-go" aria-hidden="true" onClick={() => { location.hash = platesLink(r.date, onNext ? from : undefined); }}><Icon name="chevron-right" size={18} /></span>
                : videos(r))}
              selectedId={opened?.id}
              onSelect={(r) => { if (isPlates(r)) { location.hash = platesLink(r.date, onNext ? from : undefined); return; } setOpen(opened?.id === r.id ? null : { meal: r.id }); }}
              onAdd={(date, slot) => setOpen({ date, tapped: slot, slot })}
              expanded={expanded} />
          </div>
        )}
    </Page>
  );
}
