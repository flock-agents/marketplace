// The main foods a dish is made of (owner, 28 Nov: "aloo paratha, aloo methi and aloo bhaji is potato three times in one
// day"): its catalog item's main ingredients, less what a plate's bread or rice is made of (atta, rice: every day, by design).
// Read from the catalog's data only.
import { CATALOG, catalogItem } from "./kinds";

/** What the catalog's breads, rices and curd are made of: never a repeat. */
const STAPLE_FOODS = new Set(CATALOG.kinds.filter((k) => k.staple).flatMap((k) => k.items.flatMap((it) => it.ingredients.filter((x) => x.main).map((x) => x.name))));

/** A dish's main foods by its catalog item (`item`, else its own name); none for a dish the catalog does not know. */
export function mainFoods(name: string, item?: string | null): string[] {
  const hit = catalogItem(item ?? name) ?? (item ? catalogItem(name) : null);
  return hit && !hit.kind.staple ? hit.item.ingredients.filter((x) => x.main && !STAPLE_FOODS.has(x.name)).map((x) => x.name) : [];
}
