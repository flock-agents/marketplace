import type { ReactNode } from "react";
import { Bus, Car, Footprints, Plane, Ship, TrainFront, ArrowRight } from "lucide-react";
import { TripCard } from "./TripCard";
import { isNextDecision, type TimelineItem } from "./route-model";

const MODE_ICON = { fly: Plane, train: TrainFront, bus: Bus, drive: Car, ferry: Ship, walk: Footprints } as const;
export const modeIcon = (mode?: TimelineItem["card"]["mode"]) => { const I = (mode && MODE_ICON[mode]) || ArrowRight; return <I size={22} strokeWidth={1.6} />; };

/** The Route list: a mono date column on the left, a rail, then one card per row (start and home a plain line). */
export function Timeline({ items, openId, onToggle, body, cityActions }: { items: TimelineItem[]; openId: string | null; onToggle: (id: string) => void; body: (it: TimelineItem) => ReactNode;
  /** A city card's own buttons (View places), in its text. */ cityActions?: (id: string) => ReactNode }) {
  return (
    <section className="tp-timeline" aria-label="Route list">
      {items.map((it) => {
        const open = it.id === openId;
        const end = it.kind === "start" || it.kind === "home";
        const next = isNextDecision(it);
        const mark = end ? "tp-mark-end" : it.kind === "city" ? "tp-mark-city" : next ? "tp-mark-leg tp-mark-next" : "tp-mark-leg";
        return (
          <div key={it.id} className={`tp-tl-row tp-tl-${it.kind}`} data-row={it.id}>
            <span className="tp-tl-date">{it.left.date}{it.left.time ? <><br />{it.left.time}</> : null}</span>
            <span className={`tp-tl-rail${next ? " tp-tl-rail-next" : ""}`}><span className={`tp-mark ${mark}`}>{it.kind === "city" ? it.card.n : null}</span></span>
            <div className="tp-tl-body">
              {end ? <div className="tp-tl-end">{it.card.title}</div> : (
                <TripCard size={it.kind === "city" ? "city" : "leg"} image={it.card.image} icon={it.kind === "leg" ? modeIcon(it.card.mode) : undefined}
                  title={it.card.title} subtitle={it.card.subtitle} description={it.card.description} status={it.card.status} tone={it.card.tone} busy={it.card.busy}
                  open={open} onClick={() => onToggle(it.id)} {...(it.kind === "city" && cityActions && { actions: cityActions(it.id), actionsInText: true })} />
              )}
              {open && !end ? <div className="tp-tl-open">{body(it)}</div> : null}
            </div>
          </div>
        );
      })}
    </section>
  );
}
