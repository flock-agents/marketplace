import { useToast, type useTable } from "../flock/ui";
import { changeEvent, type EventPatch } from "./dates";
import { undo, type Event, type useStoreEvents } from "./shared";

type Live = ReturnType<typeof useStoreEvents>;
type List = ReturnType<typeof useTable<Event>>;

/** The pages' writes to one event: through Flock's event store (Family Calendar 4.0), or the app's own table on an older Flock.
 *  A refusal is said in a toast in plain words. */
export function useEventWrites(store: boolean, live: Live, list: List) {
  const toast = useToast();
  const say = (message: string) => toast.show({ message, tone: "danger" });
  const why = (err: unknown) => (err as Error)?.message || "Something went wrong";

  /** Add one event; throws when it was not saved (the form stays open). */
  const add = async (row: EventPatch): Promise<void> => {
    if (!store) { await list.create(row); return; }
    try { await live.create(row); } catch (err) { say(`Couldn't save: ${why(err)}`); throw err; }
  };

  /** One field of an opened event changed: the event is checked whole, as the Add form checks it, and saved. A field that does not
   *  pass, or a change Flock refuses, is said in a toast and the field goes back to what it was. */
  const change = async (kept: Event, key: string, value: unknown): Promise<void> => {
    const r = changeEvent(kept, key, value);
    if (!r.ok) { say(Object.values(r.errors)[0] ?? "That doesn't fit"); return; }
    try { await (store ? live.update(kept.id, r.row) : list.update(kept.id, r.row)); }
    catch (err) { if (store) say(`Couldn't save: ${why(err)}`); }   // the table's own write already said why
  };

  /** Delete one event, with Undo for a few seconds; throws when it was not deleted (the event stays open). */
  const remove = async (e: Event): Promise<void> => {
    if (store) {
      // The store cancels it (off the calendar); Undo brings it back.
      try { await live.remove(e.id); } catch (err) { say(`Couldn't delete: ${why(err)}`); throw err; }
      toast.show({ message: `Deleted ${e.title}`, tone: "success", action: { label: "Undo", onClick: () => { void live.restore(e.id).catch((err) => say(`Couldn't undo: ${why(err)}`)); } } });
      return;
    }
    const changeId = await list.remove(e.id);   // the hook says why when it fails
    toast.show({ message: `Deleted ${e.title}`, tone: "success", action: changeId ? { label: "Undo", onClick: () => undo(changeId, () => say("Couldn't undo")) } : undefined });
  };

  return { add, change, remove };
}
