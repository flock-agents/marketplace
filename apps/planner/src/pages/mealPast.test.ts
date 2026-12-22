import { describe, expect, test } from "bun:test";
import { mealPast } from "./mealPast";

const TODAY = "2026-12-22";
const at = (h: number, m = 0) => new Date(2026, 11, 22, h, m);

describe("mealPast", () => {
  test("each slot is past from its hour on, today only", () => {
    expect(mealPast("Breakfast", TODAY, TODAY, at(9, 59))).toBe(false);
    expect(mealPast("Breakfast", TODAY, TODAY, at(10))).toBe(true);
    expect(mealPast("Lunch", TODAY, TODAY, at(13, 59))).toBe(false);
    expect(mealPast("Lunch", TODAY, TODAY, at(14))).toBe(true);
    expect(mealPast("Dinner", TODAY, TODAY, at(19, 59))).toBe(false);
    expect(mealPast("Dinner", TODAY, TODAY, at(20, 30))).toBe(true);
  });
  test("the snack box goes with lunch", () => {
    expect(mealPast("Snack box", TODAY, TODAY, at(13, 30))).toBe(false);
    expect(mealPast("Snack box", TODAY, TODAY, at(14))).toBe(true);
  });
  test("slot names match whatever their case and spaces", () => {
    expect(mealPast(" dinner ", TODAY, TODAY, at(21))).toBe(true);
    expect(mealPast("SNACK BOX", TODAY, TODAY, at(15))).toBe(true);
  });
  test("any other slot is never past", () => {
    expect(mealPast("Evening snack", TODAY, TODAY, at(23, 59))).toBe(false);
    expect(mealPast("Tiffin", TODAY, TODAY, at(23, 59))).toBe(false);
  });
  test("another day is never past, even late", () => {
    expect(mealPast("Breakfast", "2026-12-23", TODAY, at(23))).toBe(false);
    expect(mealPast("Dinner", "2026-12-21", TODAY, at(23))).toBe(false);
  });
});
