import type { ReactNode } from "react";
import { CardImage } from "./TripCard";
import { operatorShort, type OptionCard } from "./route-model";

/** A leg option as a flight-list row (owner 2026-11-29, after MakeMyTrip): the operator's logo with its name and number at the
 *  left; the departure time big over its code; the duration over a thin line over the stops; the arrival time big (+1 a day later)
 *  over its code; the price big at the right with its button. On a phone the times row sits on top, operator and price under it. */
export function LegOptionCard({ o, icon, tint, action }: { o: OptionCard; icon: ReactNode; tint: string; action: ReactNode }) {
  const l = o.leg!;
  // Task 21: the operator never breaks inside a word: several show the first and how many more, the whole name on hover.
  const op = operatorShort(l.operator || "Option");
  const sell = !!o.seller;
  return (
    <article className={`tp-legopt${o.clash ? " tp-legopt-risk" : ""}${sell ? " tp-legopt-sell" : ""}`} aria-label={`${o.subtitle || "Option"}, ${o.title}${o.price ? `, ${o.price}` : ""}`}>
      <div className="tp-legopt-who">
        <CardImage image={o.image} icon={icon} className={`tp-legopt-logo ${tint}`} />
        <span className="tp-legopt-name">
          <b title={op.full}>{op.text}</b>
          {l.number ? <span title={l.number}>{l.number}</span> : null}
        </span>
      </div>
      <div className="tp-legopt-times">
        <span className="tp-legopt-end">
          <b>{l.depart.time || "—"}</b>
          {l.depart.code ? <span>{l.depart.code}</span> : null}
        </span>
        <span className="tp-legopt-mid">
          <span>{l.duration}</span>
          <i aria-hidden="true" />
          <span>{l.via}</span>
        </span>
        <span className="tp-legopt-end tp-legopt-arr">
          <b>{l.arrive.time || "—"}{l.arrive.plusDays ? <sup>+{l.arrive.plusDays}</sup> : null}</b>
          {l.arrive.code ? <span>{l.arrive.code}</span> : null}
        </span>
      </div>
      {/* A train's tickets: one chip per class, the family's first, coloured by status (owner, live 35895). */}
      {o.seats?.length ? (
        <div className="tp-seats">
          {o.seats.map((c) => (
            <span key={c.class} className={`tp-seat tp-seat-${c.tone}`}>{c.label}{c.fare ? <span className="tp-seat-fare"> · {c.fare}</span> : null}</span>
          ))}
          {o.seatsMore ? <span className="tp-seat-more">+{o.seatsMore} more</span> : null}
          {o.seatsAge ? <span className="tp-seat-age">{o.seatsAge}</span> : null}
        </div>
      ) : null}
      <div className="tp-legopt-buy">
        {o.tag ? <span className="tp-seat-tag">{o.tag}</span> : null}
        {o.price ? <span className={`tp-price${o.tag ? " tp-price-muted" : ""}`}>{o.price}</span> : null}
        {sell ? <span className="tp-legopt-seller">on {o.seller}</span> : null}
        {sell ? null : action}
      </div>
      {/* A seller card's Change and Book get their own row, so the card breathes (task 21). */}
      {sell ? <div className="tp-legopt-acts">{action}</div> : null}
      {o.description ? <p className={`tp-legopt-note${o.clash ? " tp-risk" : ""}`}>{o.description}</p> : null}
    </article>
  );
}
