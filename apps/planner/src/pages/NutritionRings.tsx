// The Week page's person tabs (owner, 16 Dec; mockup "Week page — person tabs"): one tab per person of the house (their bird and
// name, a dot when off or meeting a stated aim that day), and a tab's panel: that person's day as one ring set split by meal
// (MealRings) with the numbers beside it (Readout), the quiet "Adult portions assumed" line, then a plate per meal (MealPlate)
// with their dishes as portion chips (PortionChip) that open into a − n + stepper. The maths and the words are rings.ts and
// portions.ts.
import type { CSSProperties, ReactNode } from "react";
import { Icon } from "../flock/ui";
import { birdFromName } from "../flock/ui/bird/spec";
import { renderBirdSvg } from "../../vendor/bird/render";
import type { Measure } from "../../server/core/nutrition";
import type { PlateDish } from "../../server/core/plateDishes";
import { PlannerObject } from "./PlannerObject";
import { arcPath, assumedText, notCounted, ringsLabel, toneOf, type PersonDay, type Ring } from "./rings";
import { chipWords, dishColour, dollops, ownText, PORTION_MAX, portionMin } from "./portions";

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

// ── The rings ──

const RINGS = { kcal: { r: 62, colour: "var(--obj-orange)", delay: 0.1 }, protein_g: { r: 40, colour: "var(--ua-blue)", delay: 0.3 } };
const at = (s: number) => ({ "--pl-d": `${s.toFixed(2)}s` }) as CSSProperties;

/** One ring: its pale track (with an aim), the meal arcs in their tones, the part missing (red) and the part past a max (red). */
function RingArcs({ ring }: { ring: Ring }) {
  const c = RINGS[ring.nutrient];
  return (
    <>
      {ring.track ? <circle cx="80" cy="80" r={c.r} className="pl-ring-track" style={{ stroke: c.colour }} /> : null}
      {ring.arcs.map((a, i) => (
        <path key={i} pathLength={100} d={arcPath(c.r, a.from, a.to)} className="pl-ring-arc" style={{ stroke: c.colour, strokeOpacity: a.tone, ...at(c.delay + i * 0.12) }} />
      ))}
      {ring.missing ? <path d={arcPath(c.r, ring.missing[0], ring.missing[1])} className="pl-ring-missing" style={at(c.delay + 0.5)} /> : null}
      {ring.past ? <path d={arcPath(c.r, ring.past[0], ring.past[1])} className="pl-ring-past" style={at(c.delay + 0.5)} /> : null}
    </>
  );
}

/** Two concentric rings round the person's bird: calories outside, protein inside, each split into its meal arcs. */
export function MealRings({ day, size }: { day: PersonDay; size: number }) {
  return (
    <div className="pl-rings" role="img" aria-label={ringsLabel(day)} style={{ width: size, height: size }}>
      <svg viewBox="0 0 160 160" aria-hidden="true">
        <RingArcs ring={day.kcal} />
        <RingArcs ring={day.protein} />
      </svg>
      <Bird name={day.person.name} size={Math.round(size * 0.38)} className="pl-ring-face" />
    </div>
  );
}

/** Per ring: its object and label in the ring's colour, the value with its unit (and aim), and the verdict or why there is none. */
export function Readout({ day }: { day: PersonDay }) {
  const block = (ring: Ring, object: "flame" | "dumbbell", label: string, tone: string) => (
    <div className="pl-readout-ring">
      <span className="pl-readout-label" style={{ color: tone }}><PlannerObject name={object} size={16} />{label}</span>
      <span className="pl-readout-value">{ring.valueText} <span>{ring.unitText}</span></span>
      <span className={`pl-readout-sub pl-${ring.state}${ring.aim && ring.state !== "calm" ? " pl-readout-judged" : ""}`}>{ring.sub}</span>
    </div>
  );
  return (
    <div className="pl-readout">
      {block(day.kcal, "flame", "Calories", "var(--ua-amber)")}
      {block(day.protein, "dumbbell", "Protein", "var(--ua-blue)")}
    </div>
  );
}

// ── The plates ──

/** A meal's plate as a drawing in the thali object's style: a round plate (or a two-part box), each dish a dollop in its colour
 *  sized by its kcal; a meal eaten out is an empty plate with the hotel bell on it. */
export function MealPlate({ dishes, box, out, size }: { dishes: readonly PlateDish[]; box: boolean; out: boolean; size: number }) {
  return (
    <span className="pl-plate" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox="0 0 96 96">
        <g stroke="var(--obj-ink)" strokeWidth={size < 70 ? 2.4 : 2} strokeLinejoin="round" strokeLinecap="round">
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
          {out ? null : dollops(dishes, box).map((d) => <circle key={d.dish} cx={d.x} cy={d.y} r={d.r} style={{ fill: `var(--obj-${d.colour})` }} />)}
        </g>
      </svg>
      {out ? <span className="pl-plate-bell"><PlannerObject name="hotel-bell" size={Math.round(size * 0.55)} /></span> : null}
    </span>
  );
}

/** One dish of a person's plate as a chip, "1 bowl paneer bhurji"; open, a − n + stepper (each tap saves) and the dish's word,
 *  which closes it. A dish with no portion yet says "not counted" and is set the same way. */
export function PortionChip({ who, dish, open, busy, onOpen, onClose, onStep }: {
  who: string; dish: PlateDish; open: boolean; busy: boolean; onOpen: () => void; onClose: () => void; onStep: (dir: 1 | -1) => void;
}) {
  const w = chipWords(dish.dish, dish.count, dish.unit);
  const dot = <i className="pl-chip-dot" style={{ background: `var(--obj-${dishColour(dish.dish)})` }} />;
  if (!open) return (
    <button type="button" className={dish.count === null ? "pl-portion-chip pl-portion-none" : "pl-portion-chip"} onClick={onOpen}
      aria-label={`${who}, ${dish.dish}: ${dish.count === null ? "not counted" : `${w.q} ${dish.unit && dish.unit !== "piece" ? dish.unit : ""}`.trim()}. Change portion`}>
      {dot}<span>{w.q ? <b>{w.q}</b> : null}{w.q ? " " : ""}{w.label}{dish.count === null ? <span className="pl-quiet-inline"> · not counted</span> : null}</span>
    </button>
  );
  return (
    <span className="pl-portion-open" role="group" aria-label={`${who}’s ${dish.dish} portion`}>
      <span className="pl-portion-step">
        <button type="button" aria-label="One less" disabled={busy || dish.count === null || dish.count <= portionMin(dish.unit)} onClick={() => onStep(-1)}><Icon name="minus" size={16} /></button>
        <b aria-live="polite">{w.q || "–"}</b>
        <button type="button" aria-label="One more" disabled={busy || (dish.count !== null && dish.count >= PORTION_MAX)} onClick={() => onStep(1)}><Icon name="plus" size={16} /></button>
      </span>
      <button type="button" className="pl-portion-word" aria-label={`Done with ${dish.dish}`} onClick={onClose}>{w.label}</button>
    </span>
  );
}

/** A person's tab panel for the picked day: rings and numbers, the portions line, then a plate per meal. `phone`: the smaller
 *  sizes. `open` is the chip open ("slot|dish"); `onStep` saves one step of a dish's portion. */
export function PersonView({ day, title, phone, open, busy, onOpen, onStep }: {
  day: PersonDay; title: ReactNode; phone: boolean; open: string | null; busy: boolean;
  onOpen: (key: string | null) => void; onStep: (dish: PlateDish, dir: 1 | -1) => void;
}) {
  // An infant is not counted (owner, 16 Dec): no rings, no pill, no portions; the plates show what is on them.
  const infant = notCounted(day.person);
  const pill = infant || day.notReady ? null : day.homeOnly ? "Home meals only" : day.partial ? "Some dishes not counted" : null;
  return (
    <div className="pl-person-view">
      <div className="pl-tab-head">{title}{pill ? <span className="pl-pill">{pill}</span> : null}</div>
      {infant ? null : day.empty || day.notReady ? <span className="pl-quiet">{day.empty ? "Nothing planned for them this day." : "Numbers not ready yet."}</span> : (
        <div className="pl-ring-row">
          <MealRings day={day} size={phone ? 132 : 172} />
          <Readout day={day} />
        </div>
      )}
      {day.empty ? null : <span className="pl-quiet">{assumedText(day.person.stage)}</span>}
      <div className="pl-plates">
        {day.meals.map((m, i) => {
          const out = m.note === "Eaten out", home = m.numbers !== null || m.dishes.length > 0, own = ownText(m.own);
          return (
            <div className="pl-plate-row" key={m.slot}>
              <MealPlate dishes={m.dishes} box={m.box} out={out} size={phone ? 56 : 84} />
              <div className="pl-plate-main">
                <div className="pl-plate-head">
                  <b>{m.slot}</b>
                  {infant ? null : m.numbers ? (
                    <span className="pl-plate-nums">
                      <span><i style={{ background: "var(--obj-orange)", opacity: toneOf(i) }} />{`${Math.round(m.numbers.kcal).toLocaleString("en-IN")} kcal`}</span>
                      <span><i style={{ background: "var(--ua-blue)", opacity: toneOf(i) }} />{`${Math.round(m.numbers.protein_g)} g protein`}</span>
                    </span>
                  ) : <span className="pl-quiet">{out ? "Eating out · not counted" : home ? "Not counted yet" : `${m.note ?? "Not planned"}${m.note && m.note !== "Not planned" && m.note !== "Skipped" ? " · not counted" : ""}`}</span>}
                </div>
                {own ? <span className="pl-own">{own}</span> : null}
                {infant && m.dishes.length ? <span className="pl-quiet">{m.dishes.map((d) => d.dish).join(" · ")}</span> : m.dishes.length ? (
                  <div className="pl-chips">
                    {m.dishes.map((d) => {
                      const key = `${m.slot}|${d.dish}`;
                      return <PortionChip key={d.dish} who={day.person.name} dish={d} open={open === key} busy={busy}
                        onOpen={() => onOpen(key)} onClose={() => onOpen(null)} onStep={(dir) => onStep(d, dir)} />;
                    })}
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One person's tab: their bird (with the dot when off or meeting a stated aim that day) and name. */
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
