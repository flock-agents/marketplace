import { describe, it, expect } from "bun:test";
import { latestOnly } from "../src/pages/latest";

describe("latestOnly", () => {
  it("only the newest request's answer is kept", async () => {
    const take = latestOnly();
    const seen: string[] = [];
    let release!: (v: string) => void;
    const slow = take(() => new Promise<string>((r) => { release = r; }), (v) => seen.push(v));
    const fast = take(async () => "new", (v) => seen.push(v));
    await fast;
    release("old");
    await slow;
    expect(seen).toEqual(["new"]);
  });
  it("an error of an older request is dropped too", async () => {
    const take = latestOnly();
    const errors: unknown[] = [];
    let fail!: (e: Error) => void;
    const slow = take(() => new Promise<string>((_, j) => { fail = j; }), () => {}, (e) => errors.push(e));
    await take(async () => "x", () => {});
    fail(new Error("late"));
    await slow;
    expect(errors).toEqual([]);
  });
});
