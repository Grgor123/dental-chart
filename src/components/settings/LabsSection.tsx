import { useState, type FormEvent } from 'react';
import { useLabs, type Lab, type LabFields, type LabStatus } from '../../hooks/useLabs';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { ConfirmDialog } from '../ui/ConfirmDialog';

// Nastavitve → Laboratoriji (migration 090): the dental labs this practice
// sends orders to. A lab gets its own account in the app ("Povabi"); orders
// to a lab without an account can only be printed. Owners edit and invite.

const INPUT_CLASS = 'rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm text-[var(--ink,#1c2624)]';
const LABEL_CLASS = 'flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]';
const EMPTY: LabFields = { name: '', address: '', email: '', phone: '', registrationNo: '', note: '' };

function formatDate(iso: string | null): string {
  return iso ? new Date(iso).toLocaleDateString('sl-SI') : '—';
}

function StatePill({ status }: { status: LabStatus | undefined }) {
  if (!status || status.state === 'none') {
    return <span className="rounded-full bg-[#eef2f1] px-2 py-0.5 text-xs font-semibold text-[var(--ink-soft,#45524f)]">Brez računa — nalogi le natisnjeni</span>;
  }
  if (status.state === 'invited') {
    return <span className="rounded-full bg-[#fff6e5] px-2 py-0.5 text-xs font-semibold text-[#6b4a00]">Vabilo poslano {formatDate(status.invitedAt)}</span>;
  }
  return <span className="rounded-full bg-[#e6f4ef] px-2 py-0.5 text-xs font-semibold text-[var(--accent,#2e6e62)]">Povezan — prejema naloge v aplikaciji</span>;
}

function LabForm({
  initial,
  submitLabel,
  busy,
  onSubmit,
  onCancel,
}: {
  initial: LabFields;
  submitLabel: string;
  busy: boolean;
  onSubmit: (fields: LabFields) => void;
  onCancel?: () => void;
}) {
  const [f, setF] = useState<LabFields>(initial);
  const set = (key: keyof LabFields) => (e: { target: { value: string } }) => setF((prev) => ({ ...prev, [key]: e.target.value }));
  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit(f);
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={LABEL_CLASS}>
          Naziv laboratorija
          <input required value={f.name} onChange={set('name')} maxLength={160} className={INPUT_CLASS} placeholder="npr. Dentalway d.o.o." />
        </label>
        <label className={LABEL_CLASS}>
          Naslov
          <input value={f.address ?? ''} onChange={set('address')} maxLength={300} className={INPUT_CLASS} />
        </label>
        <label className={LABEL_CLASS}>
          E-pošta
          <input type="email" value={f.email ?? ''} onChange={set('email')} maxLength={254} className={INPUT_CLASS} />
        </label>
        <label className={LABEL_CLASS}>
          Telefon
          <input value={f.phone ?? ''} onChange={set('phone')} maxLength={40} className={INPUT_CLASS} />
        </label>
        <label className={LABEL_CLASS}>
          Registracijska št. pri JAZMP
          <input value={f.registrationNo ?? ''} onChange={set('registrationNo')} maxLength={60} className={INPUT_CLASS} />
        </label>
        <label className={LABEL_CLASS}>
          Opomba
          <input value={f.note ?? ''} onChange={set('note')} maxLength={2000} className={INPUT_CLASS} />
        </label>
      </div>
      <div className="flex gap-3">
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60"
        >
          {busy ? 'Shranjujem …' : submitLabel}
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} className="text-sm text-[var(--ink-soft,#45524f)] hover:underline">
            Prekliči
          </button>
        )}
      </div>
    </form>
  );
}

function InviteForm({ lab, busy, onInvite, onCancel }: { lab: Lab; busy: boolean; onInvite: (email: string, name: string) => void; onCancel: () => void }) {
  const [email, setEmail] = useState(lab.email ?? '');
  const [name, setName] = useState('');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        onInvite(email.trim().toLowerCase(), name.trim());
      }}
      className="mt-3 flex flex-col gap-3 rounded border border-[var(--line,#ccd6d4)] bg-[#f7faf9] p-3"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={LABEL_CLASS}>
          E-pošta laboratorija (za prijavo)
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={INPUT_CLASS} />
        </label>
        <label className={LABEL_CLASS}>
          Ime in priimek odgovorne osebe
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className={INPUT_CLASS} />
        </label>
      </div>
      <p className="text-xs text-[var(--muted,#6f7c79)]">
        Laboratorij prejme e-pošto s povezavo (velja 24 ur), s katero si nastavi geslo. V e-pošti ni podatkov o pacientih. Če
        laboratorij račun v aplikaciji že ima (dela z drugo ordinacijo), se le poveže z vami.
      </p>
      <div className="flex gap-3">
        <button
          type="submit"
          disabled={busy}
          className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-60"
        >
          {busy ? 'Pošiljam …' : 'Pošlji vabilo'}
        </button>
        <button type="button" onClick={onCancel} className="text-sm text-[var(--ink-soft,#45524f)] hover:underline">
          Prekliči
        </button>
      </div>
    </form>
  );
}

export function LabsSection() {
  const { role } = usePracticeContext();
  const isOwner = role === 'owner';
  const { labs, statusById, loading, error, addLab, updateLab, setArchived, invite, resend } = useLabs({ withStatus: true });
  const [editing, setEditing] = useState<string | null>(null);
  const [inviting, setInviting] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [confirmArchive, setConfirmArchive] = useState<Lab | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  async function run(key: string, action: () => Promise<{ error?: string }>, okText: string): Promise<boolean> {
    setBusy(key);
    setMessage(null);
    const result = await action();
    setBusy(null);
    setMessage(result.error ? { kind: 'error', text: result.error } : { kind: 'ok', text: okText });
    return !result.error;
  }

  if (loading) return <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>;
  if (error) return <p className="text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {error}</p>;

  const active = labs.filter((l) => !l.archivedAt);
  const archived = labs.filter((l) => l.archivedAt);

  return (
    <div className="flex flex-col gap-5">
      <p className="text-sm text-[var(--ink-soft,#45524f)]">
        Zobotehnični laboratoriji, ki jim pošiljate laboratorijske naloge. Povabljeni laboratorij dobi svoj račun v aplikaciji:
        vidi le naloge, ki mu jih pošljete (s pacientovimi začetnicami, starostjo in spolom — brez imena), vpiše materiale in
        podpiše izjavo za pripomoček po meri.
      </p>

      {active.length === 0 && !adding && (
        <p className="rounded border border-dashed border-[var(--line,#ccd6d4)] p-4 text-sm text-[var(--muted,#6f7c79)]">
          Laboratorijev še ni.{isOwner ? ' Dodajte prvega spodaj.' : ''}
        </p>
      )}

      <div className="flex flex-col gap-3">
        {active.map((lab) => {
          const status = statusById[lab.id];
          return (
            <div key={lab.id} className="rounded border border-[var(--line,#ccd6d4)] p-4">
              {editing === lab.id ? (
                <LabForm
                  initial={{
                    name: lab.name,
                    address: lab.address ?? '',
                    email: lab.email ?? '',
                    phone: lab.phone ?? '',
                    registrationNo: lab.registrationNo ?? '',
                    note: lab.note ?? '',
                  }}
                  submitLabel="Shrani"
                  busy={busy === `edit-${lab.id}`}
                  onCancel={() => setEditing(null)}
                  onSubmit={async (fields) => {
                    if (await run(`edit-${lab.id}`, () => updateLab(lab.id, fields), 'Shranjeno.')) setEditing(null);
                  }}
                />
              ) : (
                <>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex flex-col gap-0.5">
                      <span className="text-sm font-bold text-[var(--ink,#1c2624)]">{lab.name}</span>
                      <span className="text-xs text-[var(--ink-soft,#45524f)]">
                        {[lab.address, lab.email, lab.phone].filter(Boolean).join(' · ') || '—'}
                      </span>
                      {lab.registrationNo && <span className="text-xs text-[var(--muted,#6f7c79)]">JAZMP: {lab.registrationNo}</span>}
                      {lab.note && <span className="text-xs text-[var(--muted,#6f7c79)]">{lab.note}</span>}
                    </div>
                    <div className="flex flex-col items-end gap-2">
                      <StatePill status={status} />
                      {isOwner && (
                        <div className="flex flex-wrap justify-end gap-3 text-xs font-medium">
                          {(!status || status.state === 'none') && (
                            <button type="button" onClick={() => setInviting(lab.id)} className="text-[var(--accent,#2e6e62)] hover:underline">
                              Povabi v aplikacijo
                            </button>
                          )}
                          {status?.state === 'invited' && (
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => run(`resend-${lab.id}`, () => resend(lab.id), 'Vabilo je znova poslano.')}
                              className="text-[var(--accent,#2e6e62)] hover:underline disabled:opacity-50"
                            >
                              {busy === `resend-${lab.id}` ? 'Pošiljam …' : 'Pošlji vabilo znova'}
                            </button>
                          )}
                          <button type="button" onClick={() => setEditing(lab.id)} className="text-[var(--accent,#2e6e62)] hover:underline">
                            Uredi
                          </button>
                          <button type="button" onClick={() => setConfirmArchive(lab)} className="text-[var(--danger,#b3261e)] hover:underline">
                            Arhiviraj
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                  {inviting === lab.id && (
                    <InviteForm
                      lab={lab}
                      busy={busy === `invite-${lab.id}`}
                      onCancel={() => setInviting(null)}
                      onInvite={async (email, name) => {
                        if (await run(`invite-${lab.id}`, () => invite(lab.id, email, name), `Vabilo je poslano na ${email}.`)) setInviting(null);
                      }}
                    />
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>

      {message && (
        <p className={`text-sm ${message.kind === 'error' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}`}>{message.text}</p>
      )}

      {isOwner &&
        (adding ? (
          <div className="rounded border border-[var(--line,#ccd6d4)] p-4">
            <h3 className="mb-3 text-sm font-bold text-[var(--ink,#1c2624)]">Nov laboratorij</h3>
            <LabForm
              initial={EMPTY}
              submitLabel="Dodaj laboratorij"
              busy={busy === 'add'}
              onCancel={() => setAdding(false)}
              onSubmit={async (fields) => {
                if (await run('add', () => addLab(fields), `Laboratorij ${fields.name.trim()} je dodan.`)) setAdding(false);
              }}
            />
          </div>
        ) : (
          <div>
            <button
              type="button"
              onClick={() => setAdding(true)}
              className="rounded border border-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5]"
            >
              + Dodaj laboratorij
            </button>
          </div>
        ))}

      {archived.length > 0 && (
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={() => setShowArchived((v) => !v)}
            className="self-start text-xs font-medium text-[var(--ink-soft,#45524f)] hover:underline"
          >
            {showArchived ? 'Skrij arhivirane' : `Arhivirani (${archived.length})`}
          </button>
          {showArchived &&
            archived.map((lab) => (
              <div key={lab.id} className="flex items-center justify-between rounded border border-[var(--line,#ccd6d4)] px-4 py-2 text-sm text-[var(--muted,#6f7c79)]">
                {lab.name}
                {isOwner && (
                  <button
                    type="button"
                    onClick={() => run(`restore-${lab.id}`, () => setArchived(lab.id, false), 'Laboratorij je obnovljen.')}
                    className="text-xs font-medium text-[var(--accent,#2e6e62)] hover:underline"
                  >
                    Obnovi
                  </button>
                )}
              </div>
            ))}
        </div>
      )}

      {confirmArchive && (
        <ConfirmDialog
          confirmLabel="Arhiviraj"
          onCancel={() => setConfirmArchive(null)}
          onConfirm={() => {
            const lab = confirmArchive;
            setConfirmArchive(null);
            run(`archive-${lab.id}`, () => setArchived(lab.id, true), `${lab.name} je arhiviran.`);
          }}
        >
          Arhiviram laboratorij <strong>{confirmArchive.name}</strong>? Novih nalogov mu ne boste mogli več poslati; obstoječi
          nalogi ostanejo.
        </ConfirmDialog>
      )}
    </div>
  );
}
