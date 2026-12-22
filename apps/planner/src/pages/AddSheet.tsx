// "+ Add to Ekta's dinner" (owner, 18 Dec; mockup "Meal Planner — plates and nutrition (v2)", frames AddSearch, AddTyped,
// AddDetail, AddTypedDetail): a bottom sheet on a phone, the same sheet as a dialog on a desktop. Search first: the family's own
// dishes, then the catalog's ("More dishes"), then "Add “what was typed”". Picking one opens its detail: how much (a stepper), the
// measure (set by the type of food, changeable here only: the count stays, the numbers follow the new size), the calories and the
// four tiles live, and one line on what it does to the day. A dish on no list has its numbers estimated once, marked so. The dish
// is added to that person's meal only (POST /api/plan/added).
import { useEffect, useRef, useState } from "react";
import { Button, Callout, Icon, RowList, Search, Skeleton, Tabs } from "../flock/ui";
import { useModal } from "../flock/ui/useModal";
import { measureChoices, ML, stepOf, type Measure } from "../../server/core/measures";
import type { AddedDish, Numbers } from "../../server/core/nutrition";
import type { DishHit, DishSearch } from "../../server/core/added";
import { addEffect, addLabel, amountText, kcalText, measureLine, perIn, times, whole, type PersonDay } from "./personDay";
import { countText, dishColour, measureWord, PORTION_MAX } from "./portions";
import { PlannerObject } from "./PlannerObject";
import { send, useLive, why } from "./shared";

/** Where the sheet adds to: the person, the day, the meal, and the meals of theirs that day it may switch to. */
export type AddTarget = { day: PersonDay; date: string; slot: string; slots: string[] };

const TILES = [["protein_g", "Protein", "var(--ua-blue)"], ["carbs_g", "Carbs", "var(--obj-yellow)"], ["fat_g", "Fat", "var(--ua-violet)"], ["fibre_g", "Fibre", "var(--ua-green)"]] as const;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** A search hit's line: "1 katori · 120 kcal · 8 g protein"; numbers not read yet: its amount alone. */
function hitMeta(h: DishHit): string {
  const amount = h.unit ? amountText(h.count, h.unit) : null;
  const n = h.per ? times(h.per, h.count) : null;
  return [amount, n ? `${kcalText(n.kcal)} kcal` : null, n ? `${whole(n.protein_g)} g protein` : null].filter(Boolean).join(" · ") || "Numbers read when you pick it";
}

function SearchView({ target, slot, q, onQ, onSlot, onPick }: {
  target: AddTarget; slot: string; q: string; onQ: (q: string) => void; onSlot: (s: string) => void; onPick: (h: DishHit, typed: boolean) => void;
}) {
  const who = target.day.person.who;
  const found = useLive<DishSearch>(`plan/dishes?who=${encodeURIComponent(who)}&meal=${encodeURIComponent(slot)}&date=${target.date}&q=${encodeURIComponent(q.trim())}`, ["library"]);
  const typed = q.trim();
  const family = found.data?.family ?? [], more = found.data?.more ?? [];
  const exact = [...family, ...more].some((h) => same(h.dish, typed));
  const row = (rows: DishHit[]) => (
    <RowList rows={rows} rowKey={(h) => h.dish} onRowClick={(h) => onPick(h, false)}
      leading={(h) => <i className="pl-chip-dot" style={{ background: `var(--obj-${dishColour(h.dish)})` }} />}
      title={(h) => h.dish} meta={hitMeta} trailing={() => <Icon name="chevron-right" size={16} />} empty={<span />} />
  );
  return (
    <>
      {target.slots.length > 1 ? <Tabs tabs={target.slots.map((s) => ({ id: s, label: s }))} value={slot} onChange={onSlot} /> : null}
      <Search value={q} onChange={onQ} placeholder="Search a dish, like curd or sprouts" debounceMs={200} />
      {!found.data && found.loading ? <Skeleton variant="card" lines={3} /> : found.error && !found.data ? <span className="pl-fail">{`Couldn't search: ${found.error}`}</span> : (
        <>
          <div className="pl-sheet-section">Your family’s dishes</div>
          {family.length ? row(family) : <span className="pl-quiet">{typed ? `None match “${typed}”.` : "None kept for this meal yet."}</span>}
          {more.length ? <><div className="pl-sheet-section">More dishes</div>{row(more)}</> : null}
          {typed && !exact ? (
            <button type="button" className="pl-typed-row" onClick={() => onPick({ dish: typed, unit: null, count: 1, per: null, family: false, estimated: true }, true)}>
              <Icon name="plus" size={16} />
              <span><b>{`Add “${typed}”`}</b><small>Not on the list · numbers will be an estimate</small></span>
            </button>
          ) : null}
          {typed ? null : <span className="pl-quiet">Not here? Type any dish and add it.</span>}
        </>
      )}
    </>
  );
}

function DetailView({ target, slot, hit: given, typed, onBack, onClose, onAdded }: {
  target: AddTarget; slot: string; hit: DishHit; typed: boolean; onBack: () => void; onClose: () => void; onAdded: (a: AddedDish) => void;
}) {
  const person = target.day.person;
  // The dish as the server answers it once its numbers are read (a typed name written as the list writes one, whether it is an estimate).
  const [hit, setHit] = useState<DishHit>(given);
  const [base, setBase] = useState<{ unit: Measure; per: Numbers; count: number } | null>(given.unit && given.per ? { unit: given.unit, per: given.per, count: given.count } : null);
  const [error, setError] = useState<string | null>(null);
  const [unit, setUnit] = useState<Measure | null>(hit.unit);
  const [count, setCount] = useState(hit.count);
  const [saving, setSaving] = useState(false);
  const [tries, setTries] = useState(0);
  // Numbers not read yet (a family dish with none, or a typed one): read once, kept by the server like a planned dish's.
  useEffect(() => {
    if (base) return;
    let live = true;
    setError(null);
    send<{ dish: DishHit }>("plan/added/estimate", { who: person.who, dish: hit.dish, meal: slot, date: target.date }).then((r) => {
      if (!live) return;
      if (!r.dish.unit || !r.dish.per) { setError("no numbers came back"); return; }
      setHit(r.dish); setBase({ unit: r.dish.unit, per: r.dish.per, count: r.dish.count }); setUnit(r.dish.unit); setCount(r.dish.count);
    }, (e) => { if (live) setError(why(e)); });
    return () => { live = false; };
  }, [base, tries, hit.dish, person.who, slot, target.date]);

  const estimated = hit.estimated;
  // Mockup AddDetail: the back chevron beside the dish's name, what it is under it, × on the right; no separate head.
  const head = (
    <div className="pl-sheet-head pl-sheet-head-detail">
      <button type="button" className="pl-sheet-back" aria-label="Back to the search" onClick={onBack}><Icon name="chevron-left" size={18} /></button>
      <div className="pl-sheet-detail-head">
        <span className="pl-sheet-title-row"><b className="pl-sheet-dish">{hit.dish}</b>{estimated ? <span className="pl-pill pl-pill-estimate">Estimated</span> : null}</span>
        <span className="pl-quiet">{hit.family ? "Your family’s dish" : estimated ? (typed ? "Typed · not on the list" : "Not on the list") : "From the dish list"}</span>
      </div>
      <button type="button" className="pl-x" aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button>
    </div>
  );
  if (!base || !unit) return (
    <>
      {head}
      <div className="pl-sheet-body">
      {error ? <><span className="pl-fail">{`Couldn't read its numbers: ${error}`}</span><Button variant="soft" size="sm" onClick={() => setTries((n) => n + 1)}>Try again</Button></>
        : <><span className="pl-quiet">Reading its numbers…</span><Skeleton variant="card" lines={3} /></>}
      </div>
    </>
  );
  const per = perIn(base.per, base.unit, unit) ?? base.per;
  const adds = times(per, count);
  const step = stepOf(unit);
  const meal = target.day.meals.find((m) => same(m.slot, slot))?.numbers ?? null;
  const effect = addEffect(person, adds, target.day.total, meal, slot);
  const choices = measureChoices(base.unit);
  const add = async () => {
    setSaving(true);
    try {
      const r = await send<{ added: AddedDish }>("plan/added", { who: person.who, date: target.date, meal: slot, dish: hit.dish, count, unit });
      onAdded(r.added);
    } catch (e) { setError(why(e)); setSaving(false); }
  };
  return (
    <>
      {head}
      <div className="pl-sheet-body">
      <div className="pl-sheet-section">How much</div>
      <div className="pl-sheet-amount">
        <span className="pl-row-step pl-row-step-big" role="group" aria-label={`How much ${hit.dish.toLowerCase()}`}>
          <button type="button" aria-label="Less" disabled={count <= step} onClick={() => setCount((c) => Math.max(step, Math.round((c - step) / step) * step))}><Icon name="minus" size={18} /></button>
          <span className="pl-row-amount" aria-live="polite"><b>{countText(count, unit)}</b>{` ${unit === "piece" ? (count > 1 ? "pieces" : "piece") : measureWord(count, unit)}`}</span>
          <button type="button" aria-label="More" disabled={count >= PORTION_MAX} onClick={() => setCount((c) => Math.min(PORTION_MAX, Math.round((c + step) / step) * step))}><Icon name="plus" size={18} /></button>
        </span>
        {ML[unit] ? <span className="pl-quiet">{`1 ${unit} = ${ML[unit]} ml`}</span> : null}
      </div>
      {choices.length > 1 ? (
        <>
          <div className="pl-sheet-section">Measure</div>
          <div className="pl-measures" role="radiogroup" aria-label="Measure">
            {choices.map((u) => (
              <button type="button" key={u} role="radio" aria-checked={u === unit} className={u === unit ? "pl-measure pl-measure-sel" : "pl-measure"}
                onClick={() => setUnit(u)}>{`${u} · ${ML[u]} ml`}</button>
            ))}
          </div>
          <span className="pl-quiet">{measureLine(base.unit, unit, count)}</span>
        </>
      ) : null}
      {/* Mockup AddDetail: the calories' label and number on one row, the four tiles under it. */}
      <div className="pl-sheet-kcal">
        <span className="pl-numbers-label pl-kcal-label"><PlannerObject name="flame" size={16} />Calories</span>
        <span className="pl-kcal"><b>{kcalText(adds.kcal)}</b> kcal</span>
      </div>
      <div className="pl-tiles pl-tiles-sheet">
        {TILES.map(([k, label, colour]) => (
          <div className="pl-tile" key={k}><span className="pl-tile-value">{`${whole(adds[k])} g`}</span><span className="pl-tile-label"><i style={{ background: colour }} />{label}</span></div>
        ))}
      </div>
      {estimated ? <span className="pl-quiet">{`Numbers are an estimate. ${person.name} can change the amount later.`}</span> : null}
      <Callout tone={effect.reaches ? "success" : "neutral"} icon={effect.reaches ? "circle-check" : "info"} title={effect.title}>{effect.sub}</Callout>
      {error ? <span className="pl-fail">{`Couldn't add it: ${error}`}</span> : null}
      </div>
      <div className="pl-sheet-go"><Button variant="app" icon="plus" loading={saving} onClick={() => void add()}>{addLabel(person.name, slot)}</Button></div>
    </>
  );
}

/** The sheet itself: a bottom sheet on a phone, a dialog on a desktop; Escape, the scrim and × close it. */
export function AddSheet({ target, phone, onClose, onAdded }: { target: AddTarget | null; phone: boolean; onClose: () => void; onAdded: (a: AddedDish) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState(target?.slot ?? "");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<{ hit: DishHit; typed: boolean } | null>(null);
  useEffect(() => { setSlot(target?.slot ?? ""); setQ(""); setPicked(null); }, [target]);
  useModal(!!target, ref, onClose);
  if (!target) return null;
  // The first render after it opens comes before the effect sets the meal (live run 10: the first search went with none, a 400).
  const meal = slot || target.slot;
  return (
    <div className={phone ? "pl-sheet-scrim pl-sheet-phone" : "pl-sheet-scrim"} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} className="pl-sheet" role="dialog" aria-modal="true" aria-label={`Add to ${target.day.person.name}’s ${meal.toLowerCase()}`}>
        {picked ? <DetailView key={`${picked.hit.dish}|${meal}`} target={target} slot={meal} hit={picked.hit} typed={picked.typed} onBack={() => setPicked(null)} onClose={onClose} onAdded={onAdded} /> : <>
          <div className="pl-sheet-head">
            <b>{`Add to ${target.day.person.name}’s plate`}</b>
            <button type="button" className="pl-x" aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button>
          </div>
          <div className="pl-sheet-body">
            <SearchView target={target} slot={meal} q={q} onQ={setQ} onSlot={setSlot} onPick={(hit, typed) => setPicked({ hit, typed })} />
          </div>
        </>}
      </div>
    </div>
  );
}
