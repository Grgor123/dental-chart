import { useEffect, useState } from 'react';
import { useNoShowInvoice } from '../../hooks/useNoShowInvoice';

// Shown after an appointment is saved as "Ni se zglasil/-a" (migration 104):
// "Izdaj račun za neopravičen izostanek?" — pick the Cenik item (remembered
// for the practice), then "Odpri osnutek računa" creates the draft (patient +
// appointment + one line) and opens it in the invoice editor, where it's
// checked and issued as usual. "Ne" just closes. Shared by Koledar and the
// patient record's booking window.

export interface NoShowTarget {
  appointmentId: string;
  patientId: string;
  patientName: string;
  startsAt: string;
}

function fmtWhen(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()} ob ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtPrice(eur: number): string {
  return `${eur.toFixed(2).replace('.', ',')} €`;
}

export function NoShowInvoiceDialog({
  target,
  onOpenInvoice,
  onClose,
}: {
  target: NoShowTarget;
  onOpenInvoice: (invoiceId: string) => void;
  onClose: () => void;
}) {
  const { services, savedServiceId, loading, isOwner, rememberService, createInvoice } = useNoShowInvoice();
  const [serviceId, setServiceId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!serviceId && savedServiceId && services.some((s) => s.id === savedServiceId)) setServiceId(savedServiceId);
  }, [savedServiceId, services, serviceId]);

  async function open() {
    if (!serviceId) return;
    setBusy(true);
    setError(null);
    await rememberService(serviceId);
    const r = await createInvoice({ ...target, serviceId });
    setBusy(false);
    if (r.error || !r.id) {
      setError(r.error ?? 'Računa ni bilo mogoče ustvariti.');
      return;
    }
    onOpenInvoice(r.id);
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-md flex-col gap-4 rounded-md bg-[var(--surface,#fff)] p-5 shadow-xl"
      >
        <div>
          <h2 className="text-base font-bold text-[var(--ink,#1c2624)]">Račun za neopravičen izostanek?</h2>
          <p className="mt-1 text-sm text-[var(--ink-soft,#45524f)]">
            {target.patientName} — termin {fmtWhen(target.startsAt)} je označen kot »Ni se zglasil/-a«.
          </p>
        </div>
        {loading ? (
          <p className="text-sm text-[var(--muted,#6f7c79)]">Nalaganje …</p>
        ) : services.length === 0 ? (
          <p className="text-sm text-[var(--muted,#6f7c79)]">V ceniku ni storitev — dodajte npr. »Neopravičen izostanek« v Nastavitve → Cenik.</p>
        ) : (
          <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
            Postavka iz cenika
            <select
              value={serviceId}
              onChange={(e) => setServiceId(e.target.value)}
              className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
            >
              <option value="">— izberite —</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                  {s.code ? ` (${s.code})` : ''} — {fmtPrice(s.priceEur)}
                </option>
              ))}
            </select>
            <span className="text-xs text-[var(--muted,#6f7c79)]">
              {isOwner
                ? 'Izbrana postavka se zapomni za naslednjič.'
                : savedServiceId
                  ? ''
                  : 'Lastnik ordinacije lahko izbiro shrani za naslednjič.'}{' '}
              Če je še ni, jo dodajte v Nastavitve → Cenik (npr. »Neopravičen izostanek«).
            </span>
          </label>
        )}
        {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm text-[var(--ink,#1c2624)] hover:bg-[#f7faf9]"
          >
            Ne, brez računa
          </button>
          <button
            type="button"
            disabled={!serviceId || busy}
            onClick={open}
            className="rounded bg-[var(--accent,#2e6e62)] px-3 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Pripravljam …' : 'Odpri osnutek računa'}
          </button>
        </div>
      </div>
    </div>
  );
}
