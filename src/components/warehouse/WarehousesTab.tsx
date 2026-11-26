import { useState } from 'react';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { issuerLabel, type Issuer } from '../../hooks/useIssuers';
import { useWarehouses } from '../../hooks/useWarehouse';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { CommitInput, FIELD_INPUT, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// Skladišče → Skladišča (migration 068): the issuer's warehouses. Every issuer
// starts with "Glavno skladišče"; owners add, rename and archive (only an
// empty one).

export function WarehousesTab({ issuer }: { issuer: Issuer }) {
  const { role } = usePracticeContext();
  const isOwner = role === 'owner';
  const hook = useWarehouses();
  const [name, setName] = useState('');
  const [message, setMessage] = useState<{
    text: string;
    error: boolean;
  } | null>(null);
  const [archiving, setArchiving] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const list = hook.warehouses.filter((w) => w.issuerId === issuer.id);

  async function run(fn: () => Promise<{ error?: string }>, ok?: string) {
    const r = await fn();
    setMessage(r.error ? { text: r.error, error: true } : ok ? { text: ok, error: false } : null);
    return r;
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-[75ch] text-sm text-[var(--ink-soft,#45524f)]">
        Skladišča izdajatelja <strong>{issuerLabel(issuer)}</strong>. Večina ambulant potrebuje samo glavno skladišče; dodatno dodajte, če blago
        hranite ločeno (npr. recepcija za prodajo).
      </p>
      {hook.error && <Notice error>{hook.error}</Notice>}
      <table className="w-full max-w-[800px] text-left text-sm">
        <thead>
          <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
            <th className="py-1.5 pr-2">Naziv</th>
            <th className="py-1.5 pr-2">Opis</th>
            <th className="py-1.5" />
          </tr>
        </thead>
        <tbody>
          {list.map((w) => (
            <tr key={w.id} className={`border-b border-[var(--line,#ccd6d4)] ${w.archived ? 'opacity-60' : ''}`}>
              <td className="py-0.5 pr-2 font-medium">
                <CommitInput
                  value={w.name}
                  disabled={!isOwner}
                  ariaLabel="Naziv skladišča"
                  onCommit={(t) => run(() => hook.update(w.id, { name: t }))}
                />
              </td>
              <td className="py-0.5 pr-2">
                <CommitInput value={w.note ?? ''} disabled={!isOwner} ariaLabel="Opis" onCommit={(t) => run(() => hook.update(w.id, { note: t }))} />
              </td>
              <td className="py-0.5 text-right">
                {isOwner &&
                  (w.archived ? (
                    <button
                      type="button"
                      onClick={() => void run(() => hook.update(w.id, { archived: false }))}
                      className={`${SECONDARY_BUTTON} text-xs`}
                    >
                      Obnovi
                    </button>
                  ) : (
                    list.filter((x) => !x.archived).length > 1 && (
                      <button type="button" onClick={() => setArchiving({ id: w.id, name: w.name })} className={`${SECONDARY_BUTTON} text-xs`}>
                        Arhiviraj
                      </button>
                    )
                  ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {isOwner ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const r = await run(() => hook.create(issuer.id, name), `✓ Dodano skladišče ${name.trim()}.`);
            if (!r.error) setName('');
          }}
        >
          <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
            Novo skladišče
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="npr. Recepcija" className={`${FIELD_INPUT} w-64`} />
          </label>
          <button type="submit" disabled={!name.trim()} className={PRIMARY_BUTTON}>
            + Dodaj skladišče
          </button>
        </form>
      ) : (
        <p className="text-xs text-[var(--muted,#6f7c79)]">Skladišča ureja lastnik ordinacije.</p>
      )}
      {message && <Notice error={message.error}>{message.text}</Notice>}
      {archiving && (
        <ConfirmDialog
          confirmLabel="Arhiviraj"
          onCancel={() => setArchiving(null)}
          onConfirm={() => {
            void run(() => hook.update(archiving.id, { archived: true }));
            setArchiving(null);
          }}
        >
          Arhiviram skladišče <strong>{archiving.name}</strong>? Mogoče je le, ko je prazno.
        </ConfirmDialog>
      )}
    </div>
  );
}
