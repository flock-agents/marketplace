import { useState } from "react";
import { Button, Card } from "../flock/ui";
import { bookButtonText } from "./route-model";
import { AskButton } from "./WaitButton";

/** The seller pick list and the one button that asks the agent to book there (the agent books it itself; no link out). */
export function BookCard({ picks, what, onBook, onChange, signal = "" }: { picks: { seller: string; price: string }[]; what: string; onBook: (seller: string) => Promise<unknown> | void; signal?: string; onChange?: () => void }) {
  const [pick, setPick] = useState(0);
  const at = picks[pick];
  return (
    <Card title="Book it" meta={what} actions={onChange ? <Button size="sm" variant="ghost" onClick={onChange}>Change</Button> : undefined}>
      {picks.length > 1 ? (
        <div className="tp-seller-pick" role="radiogroup" aria-label="Where to book">
          {picks.map((p, i) => (
            <button key={p.seller} type="button" role="radio" aria-checked={i === pick} className={`tp-seller${i === pick ? " tp-seller-on" : ""}`} onClick={() => setPick(i)}>
              <span>{p.seller}</span><b>{p.price}</b>
            </button>
          ))}
        </div>
      ) : null}
      {at ? <AskButton action="book" size="sm" variant="app" icon="sparkles" signal={signal} ask={() => onBook(at.seller)}>{bookButtonText(at)}</AskButton> : null}
    </Card>
  );
}
