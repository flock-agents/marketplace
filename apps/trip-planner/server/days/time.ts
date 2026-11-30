export const LATEST = 23 * 60 + 50;
export const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** HH:MM, never past 23:50: anything after midnight belongs to the next day. */
export const fromMin = (m: number) => {
  const c = Math.max(0, Math.min(LATEST, Math.round(m)));
  return `${String(Math.floor(c / 60)).padStart(2, "0")}:${String(c % 60).padStart(2, "0")}`;
};
