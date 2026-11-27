import { useCallback, useEffect, useRef, useState } from "react";
import { Bullets, Button, Card, Empty, ErrorCard, Heading, Image, Page, Row, Section, Skeleton, Stack, Value, kitFetch, label, safeHref, subscribeEvents, useToast } from "../flock/ui";
import type { CandidateRow } from "../../server/search/types";
import { buildCard, statusLine, type RunStatus } from "./shortlist-model";

type Opt = CandidateRow & { id: string; direction?: "out" | "back" };
interface Part { run: (RunStatus & { id: string }) | null; cards: Opt[]; shortlisted: Opt[]; missed_sites: string[]; stale: boolean }
interface Activity { id: string; name: string; place: string | null; why: string | null; status: string; source: string | null }
interface Shortlist {
  stay: Part; travel: Part; activities: Activity[];
  trip: { place: string | null; nights: number; travellers: number; stay_budget_per_night: number | null };
}

const TABLES = ["search_runs", "candidates", "rejections", "activities", "brief"];
const sayOf = (e: unknown) => ((e as { body?: { say?: string } })?.body?.say) || (e as Error)?.message || "Something went wrong";

/** GET /api/shortlist, reloaded on live changes and every 10 s while a search is still running. */
function useShortlist() {
  const [data, setData] = useState<Shortlist | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    try { const r = await kitFetch<Shortlist>("shortlist"); if (mine === seq.current) { setData(r); setError(null); } }
    catch (e) { if (mine === seq.current) setError(sayOf(e)); }
  }, []);
  useEffect(() => {
    void load();
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { clearTimeout(t); t = setTimeout(() => void load(), 150); };
    const off = subscribeEvents((e) => { if (TABLES.includes(e.table)) soon(); }, soon);
    return () => { off(); clearTimeout(t); };
  }, [load]);
  const running = !!data && [data.stay.run, data.travel.run].some((r) => r && (r.status === "gathering" || r.status === "looking" || r.status === "ranking"));
  useEffect(() => {
    if (!running) return;
    const i = setInterval(() => void load(), 10_000);
    return () => clearInterval(i);
  }, [running, load]);
  return { data, error, reload: load };
}

/** Every photo of an option, one at a time with ‹ › to step; a link that fails to load shows the placeholder (Image does). */
function Photos({ photos, alt }: { photos: string[]; alt: string }) {
  const [i, setI] = useState(0);
  const n = photos.length;
  const at = n ? Math.min(i, n - 1) : 0;
  return (
    <Stack gap="xs">
      <Image key={photos[at] ?? "none"} src={photos[at] ?? null} alt={n ? `${alt}, photo ${at + 1} of ${n}` : alt} ratio="16:9" object="house" />
      {n > 1 ? (
        <Row justify="between">
          <Button size="sm" variant="ghost" onClick={() => setI((at - 1 + n) % n)}>‹ Previous</Button>
          <span>{at + 1} of {n}</span>
          <Button size="sm" variant="ghost" onClick={() => setI((at + 1) % n)}>Next ›</Button>
        </Row>
      ) : null}
    </Stack>
  );
}

function OptionCard({ c, trip, onState, picked }: { c: Opt; trip: Shortlist["trip"]; onState: (id: string, state: string) => void; picked?: boolean }) {
  const card = buildCard(c, trip.nights, trip.stay_budget_per_night ?? undefined, c.kind === "stay" ? undefined : trip.travellers);
  const href = safeHref(card.url);
  const sites = [card.site, ...card.other_sites].filter(Boolean);
  return (
    <Card title={card.title} meta={[card.rating, sites.length ? `on ${sites.join(", ")}` : ""].filter(Boolean).join(" · ")}>
      <Stack gap="sm">
        {c.kind === "stay" ? <Photos photos={card.photos} alt={card.title} /> : null}
        <Row justify="between">
          <strong>{card.price}</strong>
          {card.points ? <span>or {card.points}</span> : null}
        </Row>
        {card.labels.length ? <Value kind="multi" value={card.labels} /> : null}
        {card.why ? <span>{card.why}</span> : null}
        {card.distance ? <span>{card.distance}</span> : null}
        {card.cancellation ? <span>{card.cancellation}</span> : null}
        <Row>
          <Button size="sm" variant="soft" icon="external-link" disabled={!href} onClick={() => { if (href) window.open(href, "_blank", "noopener,noreferrer"); }}>Open listing</Button>
          {picked
            ? <Button size="sm" variant="ghost" onClick={() => onState(c.id, "shown")}>Remove from shortlist</Button>
            : <>
              <Button size="sm" variant="app" onClick={() => onState(c.id, "shortlisted")}>Shortlist ♡</Button>
              <Button size="sm" variant="ghost" onClick={() => onState(c.id, "rejected")}>Not this</Button>
            </>}
        </Row>
      </Stack>
    </Card>
  );
}

function OptionsSection({ kind, title, part, trip, onState, onSearch, searching }: {
  kind: "stay" | "travel"; title: string; part: Part; trip: Shortlist["trip"];
  onState: (id: string, state: string) => void; onSearch: (kind: "stay" | "travel") => void; searching: boolean;
}) {
  const line = part.run ? statusLine(part.run) : "";
  const canSearch = !part.run || part.stale || part.run.status === "failed";
  const what = kind === "stay" ? "stays" : "flights or trains";
  const cards = (xs: Opt[], picked = false) => xs.map((c) => <OptionCard key={c.id} c={c} trip={trip} onState={onState} picked={picked} />);
  const out = part.cards.filter((c) => c.direction !== "back"), back = part.cards.filter((c) => c.direction === "back");
  return (
    <Section title={title} actions={canSearch ? <Button size="sm" variant="app" icon="search" loading={searching} onClick={() => onSearch(kind)}>Search again</Button> : null}>
      <Stack gap="md">
        {line ? <span>{line}</span> : null}
        {part.stale ? <span>New plans were approved since this search. Search again to fit them.</span> : null}
        {part.shortlisted.length ? <Heading level={3}>Shortlisted</Heading> : null}
        {cards(part.shortlisted, true)}
        {!part.run ? <Empty title={`No ${what} searched yet`} hint="Search again when the trip brief is ready." object={kind === "stay" ? "house" : "plane"} /> : null}
        {part.run && !part.cards.length && part.run.status === "done" ? <span>No {what} to show from the last search.</span> : null}
        {kind === "travel" && part.cards.length ? (
          <>
            {out.length ? <Heading level={3}>Way out</Heading> : null}
            {cards(out)}
            {back.length ? <Heading level={3}>Way back</Heading> : null}
            {cards(back)}
          </>
        ) : cards(part.cards)}
      </Stack>
    </Section>
  );
}

export function ShortlistPage() {
  const { data, error, reload } = useShortlist();
  const toast = useToast();
  const [searching, setSearching] = useState<string | null>(null);

  const setState = async (id: string, state: string) => {
    try { await kitFetch(`candidates/${id}`, { method: "POST", body: JSON.stringify({ state }) }); void reload(); }
    catch (e) { toast.show({ message: sayOf(e), tone: "danger" }); }
  };
  const search = async (kind: "stay" | "travel") => {
    setSearching(kind);
    try { await kitFetch("search", { method: "POST", body: JSON.stringify({ kind }) }); void reload(); }
    catch (e) { toast.show({ message: sayOf(e), tone: "danger" }); }
    finally { setSearching(null); }
  };
  const decide = async (id: string, status: "approved" | "rejected") => {
    try { await kitFetch(`_data/activities/${id}`, { method: "PATCH", body: JSON.stringify({ status }) }); void reload(); }
    catch (e) { toast.show({ message: sayOf(e), tone: "danger" }); }
  };
  const suggestMore = async () => {
    try { await kitFetch("activities/suggest", { method: "POST" }); toast.show({ message: "Asked for more ideas", tone: "success" }); }
    catch (e) { toast.show({ message: sayOf(e), tone: "danger" }); }
  };

  const title = label("title.shortlist", "Options");
  if (error && !data) return <Page title={title}><ErrorCard title="Couldn't load the options" message={error} onRetry={() => void reload()} /></Page>;
  if (!data) return <Page title={title}><Skeleton variant="card" lines={4} /></Page>;

  const suggested = data.activities.filter((a) => a.status === "suggested");
  const approved = data.activities.filter((a) => a.status === "approved");
  return (
    <Page title={title} subtitle={data.trip.place ? `For ${data.trip.place}` : undefined}>
      <OptionsSection kind="stay" title="Stays" part={data.stay} trip={data.trip} onState={(id, s) => void setState(id, s)} onSearch={(k) => void search(k)} searching={searching === "stay"} />
      <OptionsSection kind="travel" title="Flights and trains" part={data.travel} trip={data.trip} onState={(id, s) => void setState(id, s)} onSearch={(k) => void search(k)} searching={searching === "travel"} />
      <Section title="Things to do" actions={<Button size="sm" variant="soft" icon="sparkles" onClick={() => void suggestMore()}>Suggest more</Button>}>
        <Stack gap="md">
          {approved.length ? <Bullets items={approved.map((a) => a.place ? `${a.name}, ${a.place}` : a.name)} /> : null}
          {suggested.map((a) => (
            <Card key={a.id} title={a.name} meta={a.place ?? undefined} actions={<>
              <Button size="sm" variant="app" onClick={() => void decide(a.id, "approved")}>Approve</Button>
              <Button size="sm" variant="ghost" onClick={() => void decide(a.id, "rejected")}>Reject</Button>
            </>}>{a.why ?? ""}</Card>
          ))}
          {!approved.length && !suggested.length ? <Empty title="No ideas yet" hint="Ask for suggestions that fit the family." object="map" /> : null}
        </Stack>
      </Section>
    </Page>
  );
}
