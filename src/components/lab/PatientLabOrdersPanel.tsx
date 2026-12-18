import { useState } from 'react';
import { useLabOrdersUnread, usePatientLabOrders } from '../../hooks/useLabOrders';
import { useLabs } from '../../hooks/useLabs';
import { UnreadBadge } from './UnreadBadge';
import { CLINIC_STATUS_LABEL, STATUS_TONE, formatDue, isOpenStatus } from '../../lib/labOrderStatus';

// The patient record's "Laboratorij" tab (migration 090): the patient's lab
// orders, "+ Nov nalog" (pick the lab when there are several).

interface Props {
  patientId: string;
  onOpenOrder: (orderId: string) => void;
}

export function PatientLabOrdersPanel({ patientId, onOpenOrder }: Props) {
  const { orders, loading, error, createOrder } = usePatientLabOrders(patientId);
  const { labs, loading: labsLoading } = useLabs();
  const { unread } = useLabOrdersUnread();
  const activeLabs = labs.filter((l) => !l.archivedAt);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  async function create(labId: string) {
    setBusy(true);
    setCreateError(null);
    const result = await createOrder(labId);
    setBusy(false);
    setPicking(false);
    if (result.id) onOpenOrder(result.id);
    else setCreateError(result.error ?? 'Naloga ni bilo mogoče ustvariti.');
  }

  const now = Date.now();

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
      {!labsLoading && activeLabs.length === 0 ? (
        <p className="text-sm text-[var(--ink-soft,#45524f)]">
          Najprej dodajte laboratorij v <strong>Nastavitve → Laboratoriji</strong>.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || labsLoading}
            onClick={() => (activeLabs.length === 1 ? create(activeLabs[0].id) : setPicking((v) => !v))}
            className="self-start rounded-full border border-[var(--ink,#1c2624)] px-3 py-1 text-xs font-semibold text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)] hover:text-[var(--accent,#2e6e62)] disabled:opacity-50"
          >
            + Nov nalog
          </button>
          {picking &&
            activeLabs.map((lab) => (
              <button
                key={lab.id}
                type="button"
                disabled={busy}
                onClick={() => create(lab.id)}
                className="rounded-full bg-[#eef2f1] px-3 py-1 text-xs font-medium text-[var(--ink,#1c2624)] hover:bg-[#e2eae8]"
              >
                {lab.name}
              </button>
            ))}
        </div>
      )}
      {createError && <p className="text-xs text-[var(--danger,#b3261e)]">{createError}</p>}
      {error && <p className="text-xs text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {error}</p>}
      {!loading && orders.length === 0 && <p className="text-sm italic text-[var(--muted,#6f7c79)]">Pacient še nima laboratorijskih nalogov.</p>}
      <ul className="flex flex-col gap-2">
        {orders.map((o) => {
          const late = isOpenStatus(o.status) && o.status !== 'tryin' && !!o.dueAt && new Date(o.dueAt).getTime() < now;
          return (
            <li key={o.id}>
              <button
                type="button"
                onClick={() => onOpenOrder(o.id)}
                className={`w-full rounded-md bg-[#e7e7e7] p-3 text-left text-sm hover:bg-[#dedede] ${o.status === 'cancelled' ? 'opacity-60' : ''}`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-semibold text-[var(--ink,#1c2624)]">
                    {o.number} · {o.firstItem ?? 'brez del'}
                    {o.itemCount > 1 ? ` +${o.itemCount - 1}` : ''}
                    <UnreadBadge count={unread[o.id]} />
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[o.status]}`}>{CLINIC_STATUS_LABEL[o.status]}</span>
                </div>
                <div className="text-xs text-[var(--ink-soft,#45524f)]">
                  {o.labName ?? '—'} · rok {formatDue(o.dueAt)}
                  {late && <span className="ml-1 font-semibold text-[var(--danger,#b3261e)]">· Zamuja</span>}
                </div>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
