import { useState } from 'react';
import { useSuppliers, type Supplier, type SupplierFields } from '../../hooks/useWarehouse';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { CommitInput, FIELD_INPUT, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// Skladišče → Dobavitelji (migration 068): who goods are received from. The
// same suppliers serve every issuer. Archived, never deleted.

const EMPTY = { name: '', taxNumber: '', city: '', vatRegistered: true };

export function SuppliersTab() {
  const hook = useSuppliers();
  const [draft, setDraft] = useState(EMPTY);
  const [message, setMessage] = useState<{
    text: string;
    error: boolean;
  } | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [archiving, setArchiving] = useState<Supplier | null>(null);
  const [filter, setFilter] = useState('');

  async function save(id: string, fields: SupplierFields) {
    const r = await hook.update(id, fields);
    setMessage(r.error ? { text: r.error, error: true } : null);
    return r;
  }

  async function add() {
    const r = await hook.create(draft);
    if (r.error) setMessage({ text: r.error, error: true });
    else {
      setDraft(EMPTY);
      setMessage({
        text: `✓ Dodan dobavitelj ${r.supplier?.name}.`,
        error: false,
      });
    }
  }

  const q = filter.trim().toLowerCase();
  const shown = hook.suppliers.filter(
    (s) => (showArchived || !s.archived) && (!q || `${s.name} ${s.taxNumber ?? ''} ${s.city ?? ''}`.toLowerCase().includes(q)),
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-[70ch] text-sm text-[var(--ink-soft,#45524f)]">
          Dobavitelji, od katerih prevzemate blago. Podatke popravite kar v tabeli — shranijo se, ko zapustite polje.
        </p>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-[var(--ink-soft,#45524f)]">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} />
            Pokaži arhivirane
          </label>
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Išči …" className={`${FIELD_INPUT} w-48`} />
        </div>
      </div>

      <form
        className="flex flex-wrap items-end gap-2 rounded border border-dashed border-[var(--line,#ccd6d4)] p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void add();
        }}
      >
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Naziv
          <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={`${FIELD_INPUT} w-72`} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Davčna številka
          <input value={draft.taxNumber} onChange={(e) => setDraft({ ...draft, taxNumber: e.target.value })} className={`${FIELD_INPUT} w-36`} />
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Kraj
          <input value={draft.city} onChange={(e) => setDraft({ ...draft, city: e.target.value })} className={`${FIELD_INPUT} w-40`} />
        </label>
        <label className="flex items-center gap-1.5 pb-2 text-xs text-[var(--ink-soft,#45524f)]">
          <input type="checkbox" checked={draft.vatRegistered} onChange={(e) => setDraft({ ...draft, vatRegistered: e.target.checked })} />
          Zavezanec za DDV
        </label>
        <button type="submit" disabled={!draft.name.trim()} className={PRIMARY_BUTTON}>
          + Dodaj dobavitelja
        </button>
      </form>
      {message && <Notice error={message.error}>{message.text}</Notice>}
      {hook.error && <Notice error>{hook.error}</Notice>}

      {hook.loading ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
      ) : shown.length === 0 ? (
        <p className="text-sm italic text-[var(--muted,#6f7c79)]">{hook.suppliers.length ? 'Ni zadetkov.' : 'Še ni dobaviteljev.'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1080px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
                <th className="py-1.5 pr-2">Naziv</th>
                <th className="py-1.5 pr-2">Davčna št.</th>
                <th className="py-1.5 pr-2">DDV zav.</th>
                <th className="py-1.5 pr-2">Naslov</th>
                <th className="py-1.5 pr-2">Pošta</th>
                <th className="py-1.5 pr-2">Kraj</th>
                <th className="py-1.5 pr-2">E-pošta</th>
                <th className="py-1.5 pr-2">Telefon</th>
                <th className="py-1.5 pr-2" title="Naša številka kupca pri dobavitelju — po njej se prepozna koda na dobavnici">Naša št. kupca</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody>
              {shown.map((s) => (
                <tr key={s.id} className={`border-b border-[var(--line,#ccd6d4)] ${s.archived ? 'opacity-60' : ''}`}>
                  <td className="py-0.5 pr-2 font-medium">
                    <CommitInput value={s.name} ariaLabel="Naziv" onCommit={(t) => save(s.id, { name: t })} />
                  </td>
                  <td className="w-32 py-0.5 pr-2">
                    <CommitInput value={s.taxNumber ?? ''} ariaLabel="Davčna številka" onCommit={(t) => save(s.id, { taxNumber: t })} />
                  </td>
                  <td className="py-0.5 pr-2 text-center">
                    <input
                      type="checkbox"
                      aria-label="Zavezanec za DDV"
                      checked={s.vatRegistered}
                      onChange={(e) => void save(s.id, { vatRegistered: e.target.checked })}
                    />
                  </td>
                  <td className="py-0.5 pr-2">
                    <CommitInput value={s.address ?? ''} ariaLabel="Naslov" onCommit={(t) => save(s.id, { address: t })} />
                  </td>
                  <td className="w-20 py-0.5 pr-2">
                    <CommitInput value={s.postalCode ?? ''} ariaLabel="Poštna številka" onCommit={(t) => save(s.id, { postalCode: t })} />
                  </td>
                  <td className="py-0.5 pr-2">
                    <CommitInput value={s.city ?? ''} ariaLabel="Kraj" onCommit={(t) => save(s.id, { city: t })} />
                  </td>
                  <td className="py-0.5 pr-2">
                    <CommitInput value={s.email ?? ''} ariaLabel="E-pošta" onCommit={(t) => save(s.id, { email: t })} />
                  </td>
                  <td className="w-36 py-0.5 pr-2">
                    <CommitInput value={s.phone ?? ''} ariaLabel="Telefon" onCommit={(t) => save(s.id, { phone: t })} />
                  </td>
                  <td className="w-28 py-0.5 pr-2">
                    <CommitInput value={s.customerNumber ?? ''} ariaLabel="Naša številka kupca" onCommit={(t) => save(s.id, { customerNumber: t })} />
                  </td>
                  <td className="py-0.5 text-right">
                    {s.archived ? (
                      <button type="button" onClick={() => void save(s.id, { archived: false })} className={`${SECONDARY_BUTTON} text-xs`}>
                        Obnovi
                      </button>
                    ) : (
                      <button type="button" onClick={() => setArchiving(s)} className={`${SECONDARY_BUTTON} text-xs`}>
                        Arhiviraj
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {archiving && (
        <ConfirmDialog
          confirmLabel="Arhiviraj"
          onCancel={() => setArchiving(null)}
          onConfirm={() => {
            void save(archiving.id, { archived: true });
            setArchiving(null);
          }}
        >
          Arhiviram dobavitelja <strong>{archiving.name}</strong>? Ne bo več ponujen pri novih prevzemih; pretekli dokumenti ostanejo.
        </ConfirmDialog>
      )}
    </div>
  );
}
