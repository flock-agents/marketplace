// The Week page's nutrition for the picked day (owner, 16 Dec; mockup "Meal Planner — Week page, rings"): per tracked person,
// one below the other, ActivityRings (calories outside, protein inside, their bird in the middle) beside RingReadout (their name
// and one line per ring). Tapping the rings or Details shows each person's table: Total, each meal, Aim. The maths and the
// words are rings.ts.
import type { CSSProperties } from "react";
import { Icon } from "../flock/ui";
import { BIRD_EMOJI, BIRD_SPECIES } from "../flock/ui/bird/spec";
import { PlannerObject } from "./PlannerObject";
import { aimCell, ringPaths, ringsLabel, whole, type PersonDay, type Ring } from "./rings";

/** The person's bird: Flock's avatar is not reachable from the app, so the kit's bird emoji, picked by their id. */
export function birdOf(who: string): string {
  const n = [...who].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % BIRD_SPECIES.length;
  return BIRD_EMOJI[BIRD_SPECIES[n]!];
}
/** The face behind the bird: the kit's tints in turn. */
const FACES = ["var(--t-green)", "var(--t-violet)", "var(--t-blue)", "var(--t-coral)"];

const RINGS = { kcal: { r: 62, colour: "var(--obj-orange)", text: "var(--ua-amber)", delay: 0.1 }, protein_g: { r: 40, colour: "var(--ua-blue)", text: "var(--ua-blue)", delay: 0.3 } };
const at = (s: number) => ({ "--pl-d": `${s.toFixed(2)}s` }) as CSSProperties;

/** One ring: its pale track, the missing part red when short, the sweep, the lap's shadow and the lap. */
function RingArcs({ ring }: { ring: Ring }) {
  const c = RINGS[ring.nutrient], p = ringPaths(ring, c.r);
  return (
    <>
      <circle cx="80" cy="80" r={c.r} className="pl-ring-track" style={{ stroke: c.colour }} />
      {p.missing ? <path d={p.missing} className="pl-ring-missing" style={at(c.delay + 0.9)} /> : null}
      {p.base ? <path pathLength={100} d={p.base} className="pl-ring-arc" style={{ stroke: c.colour, ...at(c.delay) }} /> : null}
      {p.shadow ? <circle cx={p.shadow[0]} cy={p.shadow[1]} r="9" className="pl-ring-shadow" style={at(c.delay + 1.35)} /> : null}
      {p.lap ? <path pathLength={100} d={p.lap} className="pl-ring-arc pl-ring-lap" style={{ stroke: ring.lapRed ? "var(--block)" : c.colour, ...at(c.delay + 0.9) }} /> : null}
    </>
  );
}

/** Two concentric rings round the person's bird; each starts with its object. A button: it shows the meal split. */
export function ActivityRings({ day, face, onOpen }: { day: PersonDay; face: string; onOpen: () => void }) {
  return (
    <button type="button" className="pl-rings" aria-label={ringsLabel(day)} onClick={onOpen}>
      <svg viewBox="0 0 160 160" aria-hidden="true">
        <RingArcs ring={day.kcal} />
        <RingArcs ring={day.protein} />
      </svg>
      <span className="pl-ring-mark" style={{ top: "11.25%" }}><PlannerObject name="flame" size={15} /></span>
      <span className="pl-ring-mark" style={{ top: "25%" }}><PlannerObject name="dumbbell" size={15} /></span>
      <span className="pl-ring-face" style={{ background: face }}>{birdOf(day.person.who)}</span>
    </button>
  );
}

/** The person's name, then per ring its object and label in the ring's colour, "value of aim" and its status. */
export function RingReadout({ day }: { day: PersonDay }) {
  const line = (ring: Ring, object: "flame" | "dumbbell", label: string) => (
    <div className="pl-readout-ring">
      <span className="pl-readout-label" style={{ color: RINGS[ring.nutrient].text }}><PlannerObject name={object} />{label}</span>
      <span className="pl-readout-value">{ring.valueText}{ring.aimText
        ? <span className="pl-quiet-inline">{` of ${ring.aimText}`}</span>
        : <span className="pl-quiet-inline">{ring.nutrient === "kcal" ? " kcal" : " g"}</span>}</span>
      {ring.status ? <span className={`pl-readout-status pl-${ring.state}`}>{ring.status}</span> : null}
    </div>
  );
  return (
    <div className="pl-readout">
      <span className="pl-readout-name"><span>{day.person.name}</span>
        {day.notReady ? null : day.homeOnly ? <span className="pl-pill">Home meals only</span> : day.partial ? <span className="pl-pill">Some dishes not counted</span> : null}</span>
      {day.empty || day.notReady ? <span className="pl-quiet">{day.empty ? "Nothing planned" : "Numbers not ready yet"}</span> : <>
        {line(day.kcal, "flame", "Calories")}
        {line(day.protein, "dumbbell", "Protein")}
      </>}
    </div>
  );
}

/** A tick or an alert beside a judged total. */
const Mark = ({ ring }: { ring: Ring }) => ring.state === "calm" ? null
  : <span className={`pl-mark pl-${ring.state}`}><Icon name={ring.state === "good" ? "circle-check" : "circle-alert"} size={13} /></span>;

/** A tracked person's exact numbers for the day: Total, each meal (or why it has none), Aim. */
export function DayTable({ day }: { day: PersonDay }) {
  const kcal = (n: number) => whole(n), protein = (n: number) => `${whole(n)} g`;
  return (
    <div className="pl-daytable" role="table" aria-label={`${day.person.name}, numbers`}>
      <div role="row" className="pl-dt-row pl-dt-head">
        <span role="columnheader">{`${birdOf(day.person.who)} ${day.person.name}`}</span><span role="columnheader">kcal</span><span role="columnheader">protein</span>
      </div>
      <div role="row" className="pl-dt-row pl-dt-total">
        <span role="rowheader">Total</span>
        <span role="cell">{day.notReady ? "—" : <><Mark ring={day.kcal} />{kcal(day.total.kcal)}</>}</span>
        <span role="cell">{day.notReady ? "—" : <><Mark ring={day.protein} />{protein(day.total.protein_g)}</>}</span>
      </div>
      {day.meals.map((m) => (
        <div role="row" className="pl-dt-row" key={m.slot}>
          <span role="rowheader">{m.slot}</span>
          <span role="cell">{m.numbers ? kcal(m.numbers.kcal) : m.note}</span>
          <span role="cell">{m.numbers ? protein(m.numbers.protein_g) : m.note}</span>
        </div>
      ))}
      {day.notReady ? null : <div role="row" className="pl-dt-row pl-dt-aim">
        <span role="rowheader">Aim</span><span role="cell">{aimCell(day.kcal.aim, "kcal")}</span><span role="cell">{aimCell(day.protein.aim, "protein_g")}</span>
      </div>}
    </div>
  );
}

/** The picked day's nutrition: each tracked person's rings, the hint and Details, the tables when open, and who is not tracked.
 *  `heading` false on a phone, where the page names the section itself. `drawKey` changes when a day is picked: the rings draw in. */
export function NutritionPanel({ days, dateText, untracked, details, onDetails, heading, drawKey }: {
  days: PersonDay[]; dateText: string; untracked: string | null; details: boolean; onDetails: () => void; heading: boolean; drawKey: string;
}) {
  return (
    <section className="pl-nutrition" aria-label="Nutrition">
      {heading ? <div className="pl-nutrition-head"><span>Nutrition</span><small>{dateText}</small></div> : null}
      <div className="pl-people" key={drawKey}>
        {days.map((d, i) => (
          <div className="pl-person" key={d.person.who}>
            <ActivityRings day={d} face={FACES[i % FACES.length]!} onOpen={onDetails} />
            <RingReadout day={d} />
          </div>
        ))}
      </div>
      <div className="pl-nutrition-foot">
        <span className="pl-quiet">Tap the rings for the meal split.</span>
        <button type="button" className="pl-details" aria-expanded={details} onClick={onDetails}>
          {details ? "Hide details" : "Details"}<span className={details ? "pl-chev pl-chev-up" : "pl-chev"}><Icon name="chevron-down" size={14} /></span>
        </button>
      </div>
      {details ? <div className="pl-tables">{days.map((d) => <DayTable key={d.person.who} day={d} />)}</div> : null}
      {untracked ? <span className="pl-quiet">{untracked}</span> : null}
    </section>
  );
}
