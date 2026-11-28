import { useState, type ReactNode } from "react";

import type { StatusWord } from "./route-model";
export type { StatusWord };
const STATUS_COLOR: Record<StatusWord, string> = { "to choose": "var(--risk)", "to book": "var(--info)", booked: "var(--ok)", later: "var(--ink-3)" };
export const statusColor = (w: StatusWord): string => STATUS_COLOR[w];

export function Status({ word, tone }: { word: StatusWord; tone?: "risk" | "ok" | "default" }) {
  return <span className="tp-status" style={{ color: tone === "risk" ? "var(--risk)" : statusColor(word) }}>{word}</span>;
}

/** A card's picture: the photo, or the tint block (with an icon if given) when there is none or it fails. Never a broken image. */
export function CardImage({ image, icon, className }: { image?: string | null; icon?: ReactNode; className?: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const show = image && failed !== image;
  return (
    <span className={`tp-card-img${className ? ` ${className}` : ""}`} aria-hidden="true">
      {show ? <img src={image} alt="" loading="lazy" onError={() => setFailed(image)} /> : icon ?? null}
    </span>
  );
}

export interface TripCardProps {
  image?: string | null; icon?: ReactNode; title: string; subtitle?: string; description?: string;
  status?: StatusWord; tone?: "risk" | "ok" | "default"; dashed?: boolean; actions?: ReactNode;
  onClick?: () => void; open?: boolean; children?: ReactNode; size?: "city" | "leg" | "option" | "day";
  /** In place of the status word: a booked thing's tag ("2 tickets · €24") in --ok. */ booked?: string;
  /** The actions sit under the description, in the card's text, instead of at its right. */ actionsInText?: boolean;
}

/** Every card on the trip has this shape: image, title, subtitle, description; the status word at the right. */
export function TripCard({ image, icon, title, subtitle, description, status, tone, dashed, actions, onClick, open, children, size = "leg", booked, actionsInText }: TripCardProps) {
  const inText = actionsInText && !onClick && actions;
  const text = (
    <span className="tp-card-text">
      <span className="tp-card-head">
        <span className="tp-card-title">{title}</span>
        {booked ? <span className="tp-status" style={{ color: "var(--ok)" }}>{booked}</span> : status ? <Status word={status} tone={tone} /> : null}
      </span>
      {subtitle ? <span className="tp-card-sub">{subtitle}</span> : null}
      {description ? <span className={`tp-card-desc${tone === "risk" ? " tp-risk" : ""}`}>{description}</span> : null}
      {inText ? <span className="tp-card-acts">{actions}</span> : null}
    </span>
  );
  const cls = `tp-card tp-card-${size}${dashed ? " tp-card-dashed" : ""}${open ? " tp-card-open" : ""}`;
  return (
    <div className="tp-card-wrap">
      {onClick
        ? <button type="button" className={cls} onClick={onClick} aria-expanded={open}><CardImage image={image} icon={icon} />{text}</button>
        : <article className={cls}><CardImage image={image} icon={icon} />{text}{actions && !inText ? <span className="tp-card-actions">{actions}</span> : null}</article>}
      {onClick && actions ? <div className="tp-card-actions tp-card-actions-below">{actions}</div> : null}
      {children}
    </div>
  );
}
