import { useLayoutEffect, useRef, useState } from "react";
import { Building2, MapPin } from "lucide-react";
import { TripCard } from "./TripCard";
import { pinCardAt, type PinCard } from "./map-model";

/** A pin's card over the map (owner 2026-11-29): the list's card for that pin, anchored by it and kept inside the map. Hovering
 *  it keeps it open; clicking it does what clicking the pin does (go to the card in the list). */
export function MapPinCard({ card, kind, at, size, onOpen, onEnter, onLeave }: {
  card: PinCard; kind: "city" | "place"; at: { x: number; y: number }; size: { w: number; h: number }; onOpen: () => void; onEnter: () => void; onLeave: () => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 300, h: 96 });
  useLayoutEffect(() => {
    const r = el.current?.getBoundingClientRect();
    if (r && (Math.round(r.width) !== box.w || Math.round(r.height) !== box.h)) setBox({ w: Math.round(r.width), h: Math.round(r.height) });
  });
  const { left, top } = pinCardAt(at, size, box);
  return (
    <div ref={el} className="tp-map-card" style={{ left, top }} onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <TripCard size="option" image={card.image} icon={kind === "city" ? <Building2 size={22} strokeWidth={1.6} /> : <MapPin size={22} strokeWidth={1.6} />} title={card.title} subtitle={card.subtitle} onClick={onOpen} />
    </div>
  );
}

/** True on a screen with no hover (a phone): the first tap on a pin shows its card, the next opens it. */
export const noHover = () => typeof matchMedia === "function" && matchMedia("(hover: none)").matches;
