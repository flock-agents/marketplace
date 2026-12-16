import { useState } from "react";
import { Button, Empty, Form, InlinePanel, RecordView, RowList, Section, useAccess, useTable, useToast } from "../flock/ui";
import { COLOUR_LABELS, MEMBER_COLUMNS, memberFields, undo, type Member, type Selected } from "./shared";

interface Props { family: ReturnType<typeof useTable<Member>>; selected: Selected; onSelect: (s: Selected) => void }

/** The family, under the week: who is who, with their emoji and colour. Add opens under the heading; a tap opens the member on
 *  their own (a modal on desktop, a full page on phones), each field edited in place. */
export function FamilyList({ family, selected, onSelect }: Props) {
  const toast = useToast();
  const access = useAccess();
  const [adding, setAdding] = useState(false);
  const picked = selected?.table === "members" ? family.rows.find((m) => m.id === selected.id) ?? null : null;
  const pick = (m: Member) => onSelect({ table: "members", id: m.id, label: m.name });
  const add = async (v: Record<string, unknown>) => { await family.create(v as Partial<Member>); setAdding(false); };
  const remove = async (m: Member) => {
    const changeId = await family.remove(m.id);   // the hook says why when it fails
    toast.show({ message: `Removed ${m.name}`, tone: "success", action: changeId ? { label: "Undo", onClick: () => undo(changeId, () => toast.show({ message: "Couldn't undo", tone: "danger" })) } : undefined });
  };
  return (
    <Section title="Family" actions={access.mayEdit ? <Button size="sm" variant="soft" icon="plus" onClick={() => setAdding(true)}>Add</Button> : undefined}>
      {adding ? (
        <InlinePanel label="New member" onClose={() => setAdding(false)}>
          <Form fields={[...memberFields]} initial={{ colour: "accent" }} submitLabel="Add" onSubmit={add} onCancel={() => setAdding(false)} />
        </InlinePanel>
      ) : null}
      <RowList
        rows={family.rows} loading={family.loading} error={family.error} hasMore={family.hasMore} onLoadMore={family.loadMore}
        leading={(m) => <span aria-hidden="true">{m.emoji ?? "•"}</span>}
        title={(m) => m.name} meta={(m) => COLOUR_LABELS[m.colour] ?? m.colour}
        onRowClick={pick}
        empty={<Empty title="No one in the family yet" hint="Add each person, so events can say who they are for." />}
      />
      <RecordView open={!!picked} title={picked?.name ?? ""} row={picked} columns={MEMBER_COLUMNS} onClose={() => onSelect(null)}
        onChange={access.mayEdit && picked ? (key, value) => family.update(picked.id, { [key]: value } as Partial<Member>, { quiet: true }) : undefined}
        onDelete={access.mayEdit && picked ? () => remove(picked) : undefined} />
    </Section>
  );
}
