// The Plates page's person tabs (owner, 18 Dec; on a page of its own per day since 22 Dec; mockup "Meal Planner — plates and nutrition (v2)"): one tab per person of the house
// (their bird and name, a dot when off or meeting a number they stated that day), and the tab's panel: the day's numbers card
// (calories as one number, protein, carbs, fat and fibre as tiles, a bar only for a number the family stated), the quiet line on
// what − and + do, then a card per meal: the drawn plate, the meal's numbers, each dish a row with that person's portion and − n +
// on the row, and "+ Add to Ekta's dinner" (AddSheet.tsx). The maths and the words are personDay.ts and portions.ts.
import type { ReactNode } from "react";
import { Icon, Progress } from "../flock/ui";
import { birdFromName } from "../flock/ui/bird/spec";
import { renderBirdSvg } from "../../vendor/bird/render";
import type { Measure } from "../../server/core/measures";
import type { PlateDish } from "../../server/core/plateDishes";
import { PlannerObject } from "./PlannerObject";
import { addedText, addLabel, assumedText, aimPill, everywhereText, kcalSub, kcalText, notCounted, rowMeta, whole, type MealCell, type PersonDay } from "./personDay";
import { countText, dishColour, dollops, measureWord, ownText, PORTION_MAX, portionMin } from "./portions";

// ── The person's bird ──

const birds = new Map<string, string>();
/** The person's passport bird as Flock draws it for their name (the app is given no avatar of theirs), resting face. */
export function Bird({ name, size, className }: { name: string; size: number; className?: string }) {
  const key = name.trim().toLowerCase();
  if (!birds.has(key)) birds.set(key, renderBirdSvg(birdFromName(name), { theme: "light", state: "awake", idSuffix: `pl-${key.replace(/[^a-z0-9]+/g, "-")}` }));
  return <span className={className ? `pl-bird ${className}` : "pl-bird"} aria-hidden="true" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: birds.get(key)! }} />;
}
/** The family's birds overlapped, for the header. */
export function BirdStack({ names }: { names: readonly string[] }) {
  return <span className="pl-bird-stack" role="img" aria-label={names.join(", ")}>{names.map((n) => <Bird key={n} name={n} size={28} />)}</span>;
}

// ── The plates ──

/** A meal's plate as a drawing in the thali object's style: a round plate (or a two-part box), each dish a dollop in its colour
 *  sized by its kcal; a meal eaten out is an empty plate with the hotel bell on it. */
export function MealPlate({ dishes, box, out, size }: { dishes: readonly PlateDish[]; box: boolean; out: boolean; size: number }) {
  return (
    <span className="pl-plate" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 96 96">
        <g stroke="var(--obj-ink)" strokeWidth={size < 70 ? 2.6 : 2} strokeLinejoin="round" strokeLinecap="round">
          {box ? (
            <g>
              <rect x="6" y="16" width="84" height="64" rx="14" style={{ fill: "var(--obj-stone)" }} />
              <rect x="13" y="23" width="70" height="50" rx="8" style={{ fill: "var(--obj-paper)" }} />
              <path d="M48 25v46" fill="none" strokeWidth="1.6" />
              <rect x="1" y="40" width="7" height="16" rx="3" style={{ fill: "var(--obj-coral)" }} />
              <rect x="88" y="40" width="7" height="16" rx="3" style={{ fill: "var(--obj-coral)" }} />
            </g>
          ) : (
            <g>
              <circle cx="48" cy="48" r="42" style={{ fill: "var(--obj-stone)" }} />
              <circle cx="48" cy="48" r="33" style={{ fill: "var(--obj-paper)" }} />
              <path d="M14 34a37 37 0 0 1 16-18" fill="none" strokeWidth="3" opacity=".7" style={{ stroke: "var(--obj-white)" }} />
            </g>
          )}
          {out ? null : dollops(dishes, box).map((d, i) => <circle key={`${d.dish}-${i}`} cx={d.x} cy={d.y} r={d.r} style={{ fill: `var(--obj-${d.colour})` }} />)}
        </g>
      </svg>
      {out ? <span className="pl-plate-bell"><PlannerObject name="hotel-bell" size={Math.round(size * 0.55)} /></span> : null}
    </span>
  );
}

// ── The numbers card ──

const TILES = [["protein_g", "Protein", "var(--ua-blue)"], ["carbs_g", "Carbs", "var(--obj-yellow)"], ["fat_g", "Fat", "var(--ua-violet)"], ["fibre_g", "Fibre", "var(--ua-green)"]] as const;

/** The day's numbers (owner, 18 Dec: rings are gone): calories as one big number, the four tiles in grams, and a bar only for a
 *  number the family stated, its verdict amber when short (or over) and green when met. */
export function NumbersCard({ day }: { day: PersonDay }) {
  return (
    <div className="pl-numbers">
      <div className="pl-numbers-top">
        <span className="pl-numbers-kcal">
          <span className="pl-numbers-label pl-kcal-label"><PlannerObject name="flame" size={16} />Calories</span>
          <span className="pl-kcal"><b>{kcalText(day.total.kcal)}</b> kcal</span>
        </span>
        <span className="pl-quiet pl-kcal-sub">{kcalSub(day)}</span>
      </div>
      <div className="pl-tiles">
        {TILES.map(([k, label, colour]) => (
          <div className="pl-tile" key={k}>
            <span className="pl-tile-value">{`${whole(day.total[k])} g`}</span>
            <span className="pl-tile-label"><i style={{ background: colour }} />{label}</span>
          </div>
        ))}
      </div>
      {day.bars.map((b) => (
        <div className={`pl-aim pl-aim-${b.nutrient}`} key={b.nutrient}>
          <div className="pl-aim-head">
            <span className="pl-numbers-label">{b.nutrient === "protein_g" ? <PlannerObject name="dumbbell" size={16} /> : b.nutrient === "kcal" ? <PlannerObject name="flame" size={16} /> : null}{b.label}</span>
            <span className="pl-aim-text">{b.text}</span>
          </div>
          <Progress value={b.value} limit={b.limit} showValue={false} />
          <span className={`pl-verdict pl-verdict-${b.state}`}>{b.verdict}</span>
        </div>
      ))}
    </div>
  );
}

// ── A meal card ──

/** The row's stepper: − n measure + (40 px buttons), every tap one step. `none`: an added dish may step down to none. */
function RowStepper({ who, dish, busy, onStep, toNone }: { who: string; dish: PlateDish; busy: boolean; onStep: (dir: 1 | -1) => void; toNone: boolean }) {
  const counted = dish.count !== null;
  const unit: Measure | null = dish.unit;
  const atLeast = !counted || (!toNone && dish.count! <= portionMin(unit));
  return (
    <span className="pl-row-step" role="group" aria-label={`${who}’s ${dish.dish}`}>
      <button type="button" aria-label={`Less ${dish.dish.toLowerCase()} for ${who}`} disabled={busy || atLeast} onClick={() => onStep(-1)}><Icon name="minus" size={16} /></button>
      <span className="pl-row-amount" aria-live="polite">
        <b>{counted ? countText(dish.count!, unit) : "–"}</b>{counted && unit && unit !== "piece" ? ` ${measureWord(dish.count, unit)}` : counted && unit === "piece" ? ` ${dish.count! > 1 ? "pieces" : "piece"}` : ""}
      </span>
      <button type="button" aria-label={`More ${dish.dish.toLowerCase()} for ${who}`} disabled={busy || (counted && dish.count! >= PORTION_MAX)} onClick={() => onStep(1)}><Icon name="plus" size={16} /></button>
    </span>
  );
}

/** One dish on the person's plate: its colour dot, name, that person's portion's numbers, and − n + on the row. An added dish is
 *  tinted with "Added · this dinner"; the dish just changed is tinted with "Ekta's rice is now ¾ big bowl everywhere". An infant's: the
 *  name only. */
function DishRow({ name, dish, slot, infant, hit, busy, onStep }: {
  name: string; dish: PlateDish; slot: string; infant: boolean; hit: boolean; busy: boolean; onStep: (dir: 1 | -1) => void;
}) {
  const cls = ["pl-dish-row", dish.added ? "pl-dish-row-added" : "", hit ? "pl-dish-row-hit" : ""].filter(Boolean).join(" ");
  return (
    <div className={cls}>
      <div className="pl-dish-line">
        <i className="pl-chip-dot" style={{ background: `var(--obj-${dishColour(dish.dish)})` }} />
        <span className="pl-dish-main">
          <b>{dish.dish}</b>
          {infant ? null : <small>{dish.numbers ? rowMeta(dish.numbers) : "not counted yet"}{dish.added?.estimated ? " · estimated" : ""}</small>}
        </span>
        {infant ? null : <RowStepper who={name} dish={dish} busy={busy} onStep={onStep} toNone={!!dish.added} />}
      </div>
      {dish.added ? <span className="pl-row-note">{addedText(!!dish.added.estimated, slot)}</span> : null}
      {hit && dish.count !== null && !dish.added ? <span className="pl-row-note">{everywhereText(name, dish.dish, dish.count, dish.unit)}</span> : null}
    </div>
  );
}

/** One meal of the person's day: the plate drawing, the meal's name and numbers (or why there are none), the dishes as rows, and the
 *  add button for a meal cooked at home. */
function MealCard({ name, meal, infant, phone, changed, busy, onStep, onAdd }: {
  name: string; meal: MealCell; infant: boolean; phone: boolean; changed: string | null; busy: boolean;
  onStep: (dish: PlateDish, dir: 1 | -1) => void; onAdd: () => void;
}) {
  const out = meal.note === "Eaten out", home = meal.numbers !== null || meal.dishes.length > 0, own = ownText(meal.own);
  const why = out ? "Eating out · not counted" : home ? "Not counted yet" : `${meal.note ?? "Not planned"}${meal.note && meal.note !== "Not planned" && meal.note !== "Skipped" ? " · not counted" : ""}`;
  return (
    <section className="pl-meal" aria-label={meal.slot}>
      <div className="pl-meal-top">
        <MealPlate dishes={meal.dishes} box={meal.box} out={out} size={phone ? 44 : 48} />
        <div className="pl-meal-top-main">
          <div className="pl-meal-name"><b>{meal.slot}</b>{meal.box && home ? <span className="pl-pill">Packed</span> : null}</div>
          {infant ? null : meal.numbers ? (
            <span className="pl-plate-nums">
              <span><i style={{ background: "var(--obj-orange)" }} />{`${kcalText(meal.numbers.kcal)} kcal`}</span>
              <span><i style={{ background: "var(--ua-blue)" }} />{`${whole(meal.numbers.protein_g)} g protein`}</span>
            </span>
          ) : <span className="pl-quiet">{why}</span>}
        </div>
      </div>
      {own ? <span className="pl-own">{own}</span> : null}
      {meal.dishes.length ? (
        <div className="pl-dish-rows">
          {meal.dishes.map((d, i) => (
            <DishRow key={d.added ? d.added.id : `${d.dish}-${i}`} name={name} dish={d} slot={meal.slot} infant={infant} busy={busy}
              hit={!!changed && changed === (d.added ? `#${d.added.id}` : d.dish.trim().toLowerCase())} onStep={(dir) => onStep(d, dir)} />
          ))}
        </div>
      ) : null}
      {home && !infant ? (
        <div className="pl-add-row"><button type="button" className="pl-add-dish" onClick={onAdd}><Icon name="plus" size={14} />{addLabel(name, meal.slot)}</button></div>
      ) : null}
    </section>
  );
}

/** A person's tab panel for the picked day: the header (name, day, their stated numbers), the numbers card, the portions line,
 *  then a card per meal. `changed`: the dish just changed ("slot|dish" or "slot|#id"), tinted with its line. `past`: a meal left
 *  out of the cards (today's meals already over, on the Plates page); the numbers card still counts the whole day. */
export function PersonView({ day, title, phone, changed, busy, onStep, onAdd, past }: {
  day: PersonDay; title: ReactNode; phone: boolean; changed: string | null; busy: boolean;
  onStep: (slot: string, dish: PlateDish, dir: 1 | -1) => void; onAdd: (slot: string) => void; past?: (slot: string) => boolean;
}) {
  // An infant is not counted (owner, 16 Dec): their plates show what is on them, no numbers and no portions.
  const infant = notCounted(day.person);
  // A pill only for numbers they stated (mockup: "Aim: 80 g protein"; none otherwise).
  const aim = infant ? null : aimPill(day.person.targets);
  return (
    <div className="pl-person-view">
      <div className="pl-tab-head">{title}{aim ? <span className="pl-pill">{aim}</span> : null}</div>
      {infant ? null : day.empty || day.notReady ? <span className="pl-quiet">{day.empty ? "Nothing planned for them this day." : "Numbers not ready yet."}</span> : <NumbersCard day={day} />}
      {day.empty ? null : <span className="pl-quiet">{assumedText(day.person.stage)}</span>}
      <div className="pl-meals">
        {day.meals.filter((m) => !past?.(m.slot)).map((m) => {
          const at = changed?.startsWith(`${m.slot.trim().toLowerCase()}|`) ? changed.slice(m.slot.trim().length + 1) : null;
          return <MealCard key={m.slot} name={day.person.name} meal={m} infant={infant} phone={phone} changed={at} busy={busy}
            onStep={(d, dir) => onStep(m.slot, d, dir)} onAdd={() => onAdd(m.slot)} />;
        })}
      </div>
    </div>
  );
}

/** One person's tab: their bird (with the dot when off or meeting a stated number that day) and name. */
export function PersonTab({ day, selected, phone, onPick }: { day: PersonDay; selected: boolean; phone: boolean; onPick: () => void }) {
  const dot = day.dot ? <i className={`pl-tab-dot pl-tab-dot-${day.dot}`} aria-hidden="true" /> : null;
  return (
    <button type="button" role="tab" aria-selected={selected} className={selected ? "pl-tab pl-tab-sel" : "pl-tab"} onClick={onPick}
      aria-label={day.dot ? `${day.person.name}, ${day.dot === "off" ? "off an aim" : "aim met"} this day` : day.person.name}>
      <span className="pl-tab-bird"><Bird name={day.person.name} size={phone ? 28 : 32} />{phone ? dot : null}</span>
      <span>{day.person.name}</span>{phone ? null : dot}
    </button>
  );
}

/** Narrowed to the measure the route takes (unit null: none sent). */
export const unitSent = (u: Measure | null): { unit?: Measure } => (u ? { unit: u } : {});