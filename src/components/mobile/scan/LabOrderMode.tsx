import { useEffect, useState } from 'react';
import { supabase } from '../../../lib/supabase';
import { useLabOrder, parseTeeth, sortTeeth } from '../../../hooks/useLabOrders';
import { useOpenVisit } from '../../../hooks/useOpenVisit';
import { CLINIC_STATUS_LABEL, STATUS_TONE, formatDue, orderIdFromScan } from '../../../lib/labOrderStatus';
import { LabOrderTimeline } from '../../lab/LabOrderTimeline';
import { Card, MessageCard, ScanControls, mobileInput, primaryButton, secondaryButton, type Message } from './parts';

// Phone → Skeniraj → "Laboratorijski nalog" (lab orders step 8): scan the QR
// label on the box (or open the link the phone's own camera found) → the
// order with the patient, lab, status and the conversation; "Prispelo" when
// the work arrives, "Vstavljeno" when it's fitted (on the patient's open
// visit — the same one the chart on the computer uses).

export function LabOrderMode({ initialOrderId }: { initialOrderId?: string | null }) {
  const [orderId, setOrderId] = useState<string | null>(initialOrderId ?? null);
  const [message, setMessage] = useState<Message | null>(null);

  if (orderId) return <OrderView key={orderId} orderId={orderId} onBack={() => setOrderId(null)} />;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm text-[var(--ink-soft,#45524f)]">Skenirajte nalepko na škatli (koda QR) — odpre se laboratorijski nalog.</p>
      <ScanControls
        label="Skeniraj nalepko"
        onScan={(text) => {
          const id = orderIdFromScan(text);
          if (id) {
            setMessage(null);
            setOrderId(id);
          } else setMessage({ text: 'To ni nalepka laboratorijskega naloga.', tone: 'error' });
        }}
      />
      <MessageCard message={message} />
    </div>
  );
}

function OrderView({ orderId, onBack }: { orderId: string; onBack: () => void }) {
  const api = useLabOrder(orderId);
  const { order, loading, error } = api;
  const [patient, setPatient] = useState<{ id: string; name: string } | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase
      .from('lab_order_patients')
      .select('patient_id, patients(first_name, last_name)')
      .eq('order_id', orderId)
      .maybeSingle()
      .then(({ data }) => {
        if (!data) return;
        type P = { first_name: string; last_name: string };
        const p = data.patients as unknown as P | P[] | null;
        const one = Array.isArray(p) ? p[0] : p;
        setPatient({ id: data.patient_id as string, name: one ? `${one.first_name} ${one.last_name}` : '—' });
      });
  }, [orderId]);

  if (loading) return <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>;
  if (error || !order) {
    return (
      <div className="flex flex-col gap-3">
        <MessageCard message={{ text: error ?? 'Naloga ni mogoče najti (morda je drugi ordinaciji).', tone: 'error' }} />
        <button type="button" onClick={onBack} className={secondaryButton}>
          Skeniraj drugo nalepko
        </button>
      </div>
    );
  }

  async function run(action: () => Promise<{ error?: string }>, ok: string) {
    setBusy(true);
    const r = await action();
    setBusy(false);
    setMessage(r.error ? { text: r.error, tone: 'error' } : { text: ok, tone: 'ok' });
    return !r.error;
  }

  const canFit = order.status === 'completed' || order.status === 'received';
  return (
    <div className="flex flex-col gap-3">
      <Card
        title={
          <span className="flex flex-wrap items-center justify-between gap-2">
            <span>Nalog {order.number}</span>
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[order.status]}`}>{CLINIC_STATUS_LABEL[order.status]}</span>
          </span>
        }
      >
        <div className="flex flex-col gap-1 text-sm">
          <div>
            <span className="text-[var(--ink-soft,#45524f)]">Pacient: </span>
            <strong>{patient?.name ?? '…'}</strong>
          </div>
          <div>
            <span className="text-[var(--ink-soft,#45524f)]">Laboratorij: </span>
            {order.labName ?? '—'}
          </div>
          <div>
            <span className="text-[var(--ink-soft,#45524f)]">Delo: </span>
            {order.items.map((i) => i.description).join(', ') || '—'}
            {order.teeth.length > 0 && <span className="text-[var(--muted,#6f7c79)]"> · zobje {sortTeeth(order.teeth).join(', ')}</span>}
          </div>
          <div>
            <span className="text-[var(--ink-soft,#45524f)]">Rok: </span>
            {formatDue(order.dueAt)}
          </div>
          {order.statements.some((s) => s.verifiedAt) && <div className="text-[var(--accent,#2e6e62)]">✓ Izjava laboratorija podpisana</div>}
        </div>
      </Card>

      {order.status === 'completed' && !order.approvedAt && (
        <button type="button" disabled={busy} onClick={() => run(api.receive, 'Označeno kot prispelo.')} className={primaryButton}>
          Prispelo
        </button>
      )}
      {canFit && patient && (
        <FitCard
          patientId={patient.id}
          defaultTeeth={order.teeth}
          primary={!!order.approvedAt || order.status === 'received'}
          busy={busy}
          onFit={(visitId, teeth) => run(() => api.fit(visitId, teeth), 'Zapisano: pripomoček je vstavljen.')}
        />
      )}
      <MessageCard message={message} />

      <Card title="Potek in sporočila">
        <LabOrderTimeline events={order.events} viewer="clinic" onMessage={order.status === 'cancelled' || order.status === 'fitted' ? null : api.message} />
      </Card>
      <button type="button" onClick={onBack} className={secondaryButton}>
        Skeniraj drugo nalepko
      </button>
    </div>
  );
}

/** "Vstavljeno" on the patient's open visit (useOpenVisit needs the patient). */
function FitCard({
  patientId,
  defaultTeeth,
  primary,
  busy,
  onFit,
}: {
  patientId: string;
  defaultTeeth: string[];
  primary: boolean;
  busy: boolean;
  onFit: (visitId: string | null, teeth: string[]) => Promise<boolean>;
}) {
  const visit = useOpenVisit(patientId);
  const [open, setOpen] = useState(false);
  const [teethText, setTeethText] = useState(sortTeeth(defaultTeeth).join(' '));
  if (!open) {
    return (
      <button type="button" disabled={busy} onClick={() => setOpen(true)} className={primary ? primaryButton : secondaryButton}>
        Vstavljeno
      </button>
    );
  }
  return (
    <Card title="Vstavljeno">
      <label className="flex flex-col gap-1 text-sm">
        Zobje
        <input value={teethText} onChange={(e) => setTeethText(e.target.value)} inputMode="numeric" className={mobileInput} />
      </label>
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          disabled={busy || visit.loading}
          onClick={async () => {
            if (await onFit(visit.visitId ?? null, sortTeeth(parseTeeth(teethText)))) setOpen(false);
          }}
          className={`${primaryButton} flex-1`}
        >
          Potrdi
        </button>
        <button type="button" onClick={() => setOpen(false)} className={secondaryButton}>
          Prekliči
        </button>
      </div>
    </Card>
  );
}
