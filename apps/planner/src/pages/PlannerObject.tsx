// The planner's own Flock objects (outlined sticker drawings, flock-app/packages/ui/objects/STYLE.md), kept beside the app because
// the kit's copy carries only grocery-bag: flame (calories, new, owner approved 16 Dec), dumbbell (protein), hotel-bell (a meal
// eaten out) and thali (the phone's Menu tab). Drawn the way the kit's ObjectIcon draws an object: ink outline in currentColor,
// each palette fill as its --obj-* token, the kit's .fl-obj finish (offset shadow; die-cut and gloss in dark). Smaller than
// ObjectIcon's 24px floor where they sit beside a word or on a ring. Controls stay the kit's line <Icon>.
import flame from "../objects/flame.svg?raw";
import dumbbell from "../objects/dumbbell.svg?raw";
import hotelBell from "../objects/hotel-bell.svg?raw";
import thali from "../objects/thali.svg?raw";
import { themeObject } from "./objectTheme";

const OBJECTS = { flame: themeObject(flame), dumbbell: themeObject(dumbbell), "hotel-bell": themeObject(hotelBell), thali: themeObject(thali) };
export type PlannerObjectName = keyof typeof OBJECTS;

export function PlannerObject({ name, size = 16 }: { name: PlannerObjectName; size?: number }) {
  return <span className="fl-obj pl-obj" data-size="24" aria-hidden="true" style={{ width: size, height: size }} dangerouslySetInnerHTML={{ __html: OBJECTS[name] }} />;
}
