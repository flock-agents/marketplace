// What the app reads from Flock's platform beside the model: the household facts (people, help) Flock holds for this family.
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
type SdkResult = { ok: boolean; data?: unknown } | null | undefined;

/** The household facts, fresh from Flock; null on a platform that gives none or an error. */
export async function householdOf(platform: unknown): Promise<unknown> {
  const p = platform as { household?: { get?: () => Promise<SdkResult> } } | null | undefined;
  const get = p?.household?.get;
  if (typeof get !== "function") return null;
  try {
    const r = await get.call(p!.household);
    return r?.ok && isObject(r.data) ? (r.data as Record<string, unknown>).household ?? r.data : null;
  } catch { return null; }
}
