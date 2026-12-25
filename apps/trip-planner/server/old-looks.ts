// Versions before 0.14.0 kept a one-off job per flight (`soon:<stop id>`, a look 3 hours before it leaves). Flock looks flights
// up itself now, so those jobs go at the first start; their handler is gone with them.
type Jobs = { list(): Promise<{ ok: true; data: { jobs: { key: string }[] } } | { ok: false; reason: string }>; cancel(key: string): Promise<unknown> };

export async function dropOldLooks(jobs: Jobs | undefined): Promise<void> {
  const listed = await jobs?.list();
  if (!listed?.ok) return;
  for (const { key } of listed.data.jobs) if (key.startsWith("soon:")) await jobs!.cancel(key);
}
