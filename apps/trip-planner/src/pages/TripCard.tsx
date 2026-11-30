import { useState, type ReactNode } from "react";
import { ArrowRight, BedDouble, Building2, MapPin } from "lucide-react";

import type { StatusWord } from "./route-model";
export type { StatusWord };
const STATUS_COLOR: Record<StatusWord, string> = { "to choose": "var(--risk)", "stay to choose": "var(--risk)", "to book": "var(--info)", booked: "var(--ok)", later: "var(--ink-3)", searching: "var(--info)", "staying with family": "var(--ink-3)", "by road": "var(--ink-3)" };
export const statusColor = (w: StatusWord): string => STATUS_COLOR[w];

export function Status({ word, tone }: { word: StatusWord; tone?: "risk" | "ok" | "default" | "muted" }) {
  // muted: an open row that is not the next decision reads its words in grey (task 18), never "later".
  return <span className="tp-status" style={{ color: tone === "risk" ? "var(--risk)" : tone === "muted" ? "var(--ink-3)" : statusColor(word) }}>{word}</span>;
}

/** A card's picture: the photo, or the tint block (with an icon if given) when there is none or it fails. Never a broken image. */
export function CardImage({ image, icon, className }: { image?: string | null; icon?: ReactNode; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const show = image && failed !== image;
  return (
    <span className={`tp-card-img${className ? ` ${className}` : ""}`} aria-hidden="true" data-photo={show ? "" : undefined}>
      {show ? <img src={image} alt="" loading="lazy" onError={() => setFailed(image)} /> : icon ?? null}
    </span>
  );
}

export interface TripCardProps {
  image?: string | null; icon?: ReactNode; title: string; subtitle?: string; description?: string;
  status?: StatusWord; tone?: "risk" | "ok" | "default" | "muted"; dashed?: boolean; actions?: ReactNode;
  onClick?: () => void; open?: boolean; children?: ReactNode; size?: "city" | "leg" | "option" | "day";
  /** In place of the status word: a booked thing's tag ("2 tickets · €24") in --ok. */ booked?: string;
  /** The actions sit under the description, in the card's text, instead of at its right. */ actionsInText?: boolean;
  /** The agent is working on this card's row: a small loader by the status word. */ busy?: boolean;
  /** An extra class on the picture block (a way of travel's tint). */ imageClass?: string;
  /** The subtitle (a placed thing's time) opens its editor when tapped (task 19). */ onSubtitle?: () => void;
}

/** What a card's block shows when it has no photo: an icon for what it is, never an empty grey box. */
const FALLBACK = { city: Building2, leg: ArrowRight, option: BedDouble, day: MapPin } as const;

/** Every card on the trip has this shape: image, title, subtitle, description; the status word at the right. */
export function TripCard({ image, icon, title, subtitle, description, status, tone, dashed, actions, onClick, open, children, size = "leg", booked, actionsInText, busy, imageClass, onSubtitle }: TripCardProps) {
  // A card that opens and has its own buttons: the title is the open button, stretched over the card, the buttons above it.
  const stretched = !!(onClick && actionsInText && actions);
  const inText = actionsInText && (!onClick || stretched) && actions;
  const Fallback = FALLBACK[size];
  const pic = <CardImage image={image} icon={icon ?? <Fallback size={size === "city" ? 28 : 22} strokeWidth={1.6} />} className={imageClass} />;
  const text = (
    <span className="tp-card-text">
      <span className="tp-card-head">
        {stretched ? <button type="button" className="tp-card-title tp-card-hit" onClick={onClick} aria-expanded={open}>{title}</button> : <span className="tp-card-title">{title}</span>}
        {busy ? <span className="tp-busy"><span className="fl-spin" aria-hidden="true" />{status ? <Status word={status} tone={tone} /> : null}</span>
          : booked ? <span className="tp-status" style={{ color: "var(--ok)" }}>{booked}</span> : status ? <Status word={status} tone={tone} /> : null}
      </span>
      {subtitle ? (onSubtitle && !onClick
        ? <button type="button" className="tp-card-sub tp-time-btn" onClick={onSubtitle} aria-label={`Change the time, ${subtitle}`}>{subtitle}</button>
        : <span className="tp-card-sub">{subtitle}</span>) : null}
      {description ? <span className={`tp-card-desc${tone === "risk" ? " tp-risk" : ""}`}>{description}</span> : null}
      {inText ? <span className="tp-card-acts">{actions}</span> : null}
    </span>
  );
  const cls = `tp-card tp-card-${size}${dashed ? " tp-card-dashed" : ""}${open ? " tp-card-open" : ""}`;
  return (
    <div className="tp-card-wrap">
      {onClick && !stretched
        ? <button type="button" className={cls} onClick={onClick} aria-expanded={open}>{pic}{text}</button>
        : <article className={`${cls}${stretched ? " tp-card-stretched" : ""}`}>{pic}{text}{actions && !inText ? <span className="tp-card-actions">{actions}</span> : null}</article>}
      {onClick && actions && !stretched ? <div className="tp-card-actions tp-card-actions-below">{actions}</div> : null}
      {children}
    </div>
  );
}
