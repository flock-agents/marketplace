// The planner's own question during the setup questions (owner, 15 Dec; live 14 Dec slim-mist): the read asked "Who is Harish,
// and who is Ankita?" after a voice note, the question was only kept, never handed to the Butler, and the next voice note
// closed it. Now it is asked next, on its own, and stays open until a family reply after it was really sent.
import { describe, expect, it } from "bun:test";
import { boot } from "../testkit";
import { fakeModel, tellAndUpdate } from "./fakeModel.fixture";
import { isOwnQuestionId, ownQuestionId } from "./setup";

const NOW = () => new Date("2026-12-07T10:00:00");
const Q = "For lunch you said Harish and Ankita eat at home. Who is Harish, and who is Ankita?";
/** What the read answers when no line of the assistant's asked `q`, in any words (read.ts not_asked). */
const notAsked = (q: string) => read({ not_asked: [ownQuestionId(q)] });
const read = (extra: object = {}) => ({ touches: [], answered: [], saved: [], plan_ok: false, ...extra });

async function home(model: ReturnType<typeof fakeModel>) {
  const k = await boot({ model, now: NOW });
  const s = k.planner.week.households.load();
  k.planner.week.households.save({ ...s, household: { ...s.household, routine: { meals: [{ name: "Dinner" }], where: [], cooks: [], words: [] } },
    setup: { ...s.setup, answered: ["apps", "whoCooks", "cook", "otherDays", "roles"] } }, "test");
  return k;
}
const setup = (k: Awaited<ReturnType<typeof boot>>) => k.planner.week.households.load().setup;

describe("the planner's own question during the setup questions", () => {
  it("is asked next, on its own, before the next round", async () => {
    const k = await home(fakeModel({ read: [read({ question: Q })] }));
    const r = await tellAndUpdate(k, { lines: [{ text: "For lunch only Harish and Ankita eat at home", who: "Arun" }] });
    expect(r.focus).toContain(`To find out next: ${Q} (id ${ownQuestionId(Q)})`);
    expect(setup(k).questions.find((q) => q.text === Q)?.closed).toBeUndefined();
  });

  it("stays open when the next reply came before it was sent (two voice notes in a row), and is asked again", async () => {
    const k = await home(fakeModel({ read: [read({ question: Q }), notAsked(Q)] }));
    await tellAndUpdate(k, { lines: [{ text: "For lunch only Harish and Ankita eat at home", who: "Arun" }] });
    const r = await tellAndUpdate(k, { chat: [{ who: "Butler", text: "What do you all generally eat for breakfast, lunch and dinner?" }, { who: "Arun", text: "and for dinner all three of us" }] });
    expect(setup(k).questions.find((q) => q.text === Q)?.closed).toBeUndefined();
    expect(r.focus).toContain(`To find out next: ${Q}`);
    expect(setup(k).answered.some(isOwnQuestionId)).toBe(false);
  });

  it("is closed by a family reply after it was sent, and the round goes on", async () => {
    const k = await home(fakeModel({ read: [read({ question: Q }), read()] }));
    await tellAndUpdate(k, { lines: [{ text: "For lunch only Harish and Ankita eat at home", who: "Arun" }] });
    const r = await tellAndUpdate(k, { chat: [{ who: "Butler", text: "Oh nice, two new names! Tell me about them?" }, { who: "Arun", text: "Sorry, I meant me and Sangeetha" }] });
    expect(setup(k).questions.find((q) => q.text === Q)?.closed).toBeTruthy();
    expect(r.focus).not.toContain(Q);
    expect(r.focus).toContain("To find out next");
    expect(setup(k).answered.some(isOwnQuestionId)).toBe(false);
  });

  it("two open questions are both asked, and each closes only once it was itself sent (live replay 15 Dec)", async () => {
    const Q1 = "For weekday lunch, does Aaryash carry a lunchbox from home?";
    const k = await home(fakeModel({ read: [read({ question: Q1 }), read({ question: Q }), notAsked(Q1)] }));
    await tellAndUpdate(k, { lines: [{ text: "For lunch only Arya, Sangeetha eats", who: "Arun" }] });
    // The second message was said before the first answer handed Q1 out (Flock's id carries when it was said).
    const r = await tellAndUpdate(k, { lines: [{ id: `${NOW().getTime() - 1000}-v2`, text: "For lunch only Harish and Ankita eat at home", who: "Arun" }] });
    expect(r.focus).toContain(`1. ${Q1}`);
    expect(r.focus).toContain(`2. ${Q}`);
    // Only the Harish question went out: it closes, the lunchbox one stays and is asked next.
    const after = await tellAndUpdate(k, { chat: [{ who: "Butler", text: "Quick check: who are Harish and Ankita?" }, { who: "Arun", text: "I meant me and Sangeetha" }] });
    expect(setup(k).questions.find((q) => q.text === Q)?.closed).toBeTruthy();
    expect(setup(k).questions.find((q) => q.text === Q1)?.closed).toBeUndefined();
    expect(after.focus).toContain(`To find out next: ${Q1}`);
  });

  it("the Butler claiming it asked, in its own lines, does not close it when Flock's chat shows it never went", async () => {
    const k = await home(fakeModel({ read: [read({ question: Q }), notAsked(Q)] }));
    await tellAndUpdate(k, { lines: [{ text: "For lunch only Harish and Ankita eat at home", who: "Arun" }] });
    await tellAndUpdate(k, { butler: "Butler", chat: [{ who: "Butler", text: "What do you all generally eat for breakfast?" }, { who: "Arun", text: "poha mostly" }],
      lines: [{ text: "Who is Harish, and who is Ankita?", who: "Butler" }, { text: "poha mostly", who: "Arun" }] });
    expect(setup(k).questions.find((q) => q.text === Q)?.closed).toBeUndefined();
  });
});
