import { useState } from 'react';
import {
  ENCLOSURE_LABELS,
  ENCLOSURE_ORDER,
  SHAPE_LABELS,
  VITA_SHADES,
  parseTeeth,
  sortTeeth,
  useLabOrder,
  type LabOrder,
  type LabShape,
} from '../../hooks/useLabOrders';
import { useLabs } from '../../hooks/useLabs';
import { useTherapists } from '../../hooks/useTherapists';
import { CLINIC_STATUS_LABEL, STATUS_TONE, formatDue, localParts, toIso } from '../../lib/labOrderStatus';
import { printHtml } from '../../lib/printInvoice';
import { renderLabOrderLabelHtml, renderLabOrderPrintHtml } from '../../lib/labOrderPrint';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { LabOrderTimeline } from './LabOrderTimeline';
import { StatementSection } from './StatementSection';

// A lab order on the patient record (migration 090), beside the chart like a
// predračun: the practice fills in a draft (autosaved), sends it to the lab,
// then follows it — messages, try-in and back, received. The lab sees the
// patient's initials, age and sex only.

const INPUT = 'rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)] disabled:bg-[#f7faf9]';
const H = 'mb-1.5 text-xs font-bold uppercase tracking-wide text-[var(--ink-soft,#45524f)]';
const SHAPE_ICON: Record<LabShape, string> = { square: '□', oval: '○', triangle: '△' };

interface Props {
  orderId: string;
  /** Teeth selected on the chart right now (FDI). */
  selectedTeeth: string[];
  /** The patient's open visit — a fitted device is recorded on it. */
  currentVisitId: string | null;
  /** After fitting (the patient's Materiali list reloads). */
  onFitted?: () => void;
  onClose: () => void;
}

export function LabOrderPanel({ orderId, selectedTeeth, currentVisitId, onFitted, onClose }: Props) {
  const api = useLabOrder(orderId);
  const { order, loading, error, saving, saveError } = api;
  const { labs } = useLabs();
  const { therapists } = useTherapists();
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'delete' | 'send' | 'approve' | null>(null);
  const [dialog, setDialog] = useState<'cancel' | 'return' | 'due' | null>(null);
  const [fitting, setFitting] = useState(false);

  if (loading) return <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>;
  if (error || !order) return <p className="text-sm text-[var(--danger,#b3261e)]">{error ?? 'Naloga ni mogoče najti.'}</p>;

  const draft = order.status === 'draft';
  const lab = labs.find((l) => l.id === order.labId);

  async function run(action: () => Promise<{ error?: string }>, okText: string | null) {
    setBusy(true);
    setMessage(null);
    const result = await action();
    setBusy(false);
    if (result.error) setMessage({ kind: 'error', text: result.error });
    else if (okText) setMessage({ kind: 'ok', text: okText });
    return !result.error;
  }

  async function print(kind: 'order' | 'label') {
    await api.flush();
    const current = api.order ?? order!;
    await printHtml(kind === 'order' ? renderLabOrderPrintHtml(current) : renderLabOrderLabelHtml(current));
  }

  const dueParts = localParts(order.dueAt);

  return (
    <div className="flex flex-col gap-4">
      {/* ---- Header ---- */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-lg font-semibold text-[var(--ink,#1c2624)]">Laboratorijski nalog {order.number}</div>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs">
            <span className={`rounded-full px-2 py-0.5 font-semibold ${STATUS_TONE[order.status]}`}>
              {order.status === 'accepted' && order.approvedAt ? 'Potrjeno — čaka na izjavo laboratorija' : CLINIC_STATUS_LABEL[order.status]}
            </span>
            {draft && <span className="text-[var(--muted,#6f7c79)]">{saving ? 'Shranjujem …' : saveError ? '' : 'Shranjeno'}</span>}
            {saveError && <span className="text-[var(--danger,#b3261e)]">{saveError}</span>}
          </div>
        </div>
        <button type="button" onClick={onClose} className="text-sm text-[var(--ink-soft,#45524f)] hover:underline">
          Zapri nalog
        </button>
      </div>

      {draft ? <DraftForm order={order} api={api} labs={labs} therapists={therapists} selectedTeeth={selectedTeeth} dueParts={dueParts} /> : <ReadOnly order={order} />}

      {/* ---- Lab account hint ---- */}
      {draft && lab && !order.labConnected && (
        <p className="rounded bg-[#fff6e5] px-3 py-2 text-xs text-[#6b4a00]">
          {lab.name} še nima računa v aplikaciji — nalog lahko natisnete. Za pošiljanje ga povabite v <strong>Nastavitve → Laboratoriji</strong>.
        </p>
      )}

      {/* ---- Actions ---- */}
      <div className="flex flex-wrap gap-2">
        {draft && (
          <button
            type="button"
            disabled={busy || !order.labConnected}
            onClick={() => setConfirm('send')}
            className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            Pošlji laboratoriju
          </button>
        )}
        {order.status === 'tryin' && (
          <>
            <button type="button" disabled={busy} onClick={() => setConfirm('approve')} className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
              Delo ustreza
            </button>
            <button type="button" disabled={busy} onClick={() => setDialog('return')} className="rounded border border-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5] disabled:opacity-50">
              Vrni v laboratorij (popravki)
            </button>
          </>
        )}
        {(order.status === 'completed' || order.status === 'received') && (
          <button
            type="button"
            disabled={busy}
            onClick={() => setFitting(true)}
            className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            Vstavljeno
          </button>
        )}
        {order.status === 'completed' && !order.approvedAt && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run(api.receive, 'Označeno kot prispelo.')}
            className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            Prispelo
          </button>
        )}
        <button type="button" onClick={() => print('order')} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm hover:bg-[#f7faf9]">
          Natisni nalog
        </button>
        <button type="button" onClick={() => print('label')} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm hover:bg-[#f7faf9]">
          Natisni nalepko
        </button>
        {(order.status === 'sent' || order.status === 'accepted' || order.status === 'tryin') && (
          <>
            <button type="button" disabled={busy} onClick={() => setDialog('due')} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm hover:bg-[#f7faf9]">
              Spremeni rok
            </button>
            <button type="button" disabled={busy} onClick={() => setDialog('cancel')} className="rounded px-3 py-2 text-sm text-[var(--danger,#b3261e)] hover:underline">
              Prekliči nalog
            </button>
          </>
        )}
        {draft && (
          <button type="button" disabled={busy} onClick={() => setConfirm('delete')} className="rounded px-3 py-2 text-sm text-[var(--danger,#b3261e)] hover:underline">
            Izbriši osnutek
          </button>
        )}
      </div>
      {message && <p className={`text-sm ${message.kind === 'error' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}`}>{message.text}</p>}

      {!draft && <StatementSection order={order} api={api} side="clinic" />}

      {/* ---- Timeline ---- */}
      {!draft && (
        <div>
          <div className={H}>Potek in sporočila</div>
          <LabOrderTimeline
            events={order.events}
            viewer="clinic"
            onMessage={order.status === 'cancelled' || order.status === 'fitted' ? null : api.message}
          />
        </div>
      )}

      {confirm === 'send' && (
        <ConfirmDialog
          confirmLabel="Pošlji"
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            setConfirm(null);
            await run(api.send, `Nalog je poslan v ${lab?.name ?? 'laboratorij'}.`);
          }}
        >
          Pošljem nalog <strong>{order.number}</strong> v <strong>{lab?.name}</strong>? Laboratorij vidi pacientove začetnice, starost in spol —
          ne imena. Po pošiljanju naloga ni več mogoče urejati; spremembe sporočite v sporočilu.
        </ConfirmDialog>
      )}
      {confirm === 'approve' && (
        <ConfirmDialog
          confirmLabel="Delo ustreza"
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            setConfirm(null);
            await run(() => api.approve(''), 'Potrjeno. Laboratorij pripravi in podpiše izjavo; delo ostane v ordinaciji.');
          }}
        >
          Delo za nalog <strong>{order.number}</strong> ustreza? Laboratorij nato le pripravi in podpiše izjavo za pripomoček po meri — delo
          ostane pri vas.
        </ConfirmDialog>
      )}
      {confirm === 'delete' && (
        <ConfirmDialog
          confirmLabel="Izbriši"
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            setConfirm(null);
            if (await run(api.deleteDraft, null)) onClose();
          }}
        >
          Izbrišem osnutek naloga <strong>{order.number}</strong>?
        </ConfirmDialog>
      )}
      {fitting && (
        <FitDialog
          defaultTeeth={order.teeth}
          hasVisit={!!currentVisitId}
          onCancel={() => setFitting(false)}
          onConfirm={async (teeth) => {
            if (await run(() => api.fit(currentVisitId, teeth), 'Zapisano: pripomoček je vstavljen (Materiali — MDR).')) {
              setFitting(false);
              onFitted?.();
            }
          }}
        />
      )}
      {dialog && (
        <NoteDialog
          kind={dialog}
          currentDue={order.dueAt}
          onCancel={() => setDialog(null)}
          onConfirm={async (note, due) => {
            const ok =
              dialog === 'cancel'
                ? await run(() => api.cancel(note), 'Nalog je preklican.')
                : dialog === 'return'
                  ? await run(() => api.returnToLab(note, due), 'Nalog je vrnjen v laboratorij.')
                  : due
                    ? await run(() => api.changeDue(due, note), 'Rok je spremenjen.')
                    : false;
            if (ok) setDialog(null);
          }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Draft
function DraftForm({
  order,
  api,
  labs,
  therapists,
  selectedTeeth,
  dueParts,
}: {
  order: LabOrder;
  api: ReturnType<typeof useLabOrder>;
  labs: ReturnType<typeof useLabs>['labs'];
  therapists: ReturnType<typeof useTherapists>['therapists'];
  selectedTeeth: string[];
  dueParts: { date: string; time: string };
}) {
  const [teethText, setTeethText] = useState('');
  const [itemError, setItemError] = useState<string | null>(null);
  const prescribers = therapists.filter((t) => !t.archived && t.kind !== 'assistant');
  const newSelected = selectedTeeth.filter((t) => !order.teeth.includes(t));

  function setTeeth(next: string[]) {
    api.updateDraft({ teeth: sortTeeth(next) });
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
          Laboratorij
          <select value={order.labId} onChange={(e) => api.updateDraft({ labId: e.target.value })} className={INPUT}>
            {labs
              .filter((l) => !l.archivedAt || l.id === order.labId)
              .map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                  {l.connected ? '' : ' (brez računa)'}
                </option>
              ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
          Zobozdravnik
          <select
            value={order.prescriberTherapistId ?? ''}
            onChange={(e) => {
              const t = prescribers.find((p) => p.id === e.target.value);
              api.updateDraft({
                prescriberTherapistId: t?.id ?? null,
                prescriberName: t ? [t.name, t.title].filter(Boolean).join(', ') : order.prescriberName,
              });
            }}
            className={INPUT}
          >
            <option value="">— {order.prescriberName ?? 'izberite'} —</option>
            {prescribers.map((t) => (
              <option key={t.id} value={t.id}>
                {[t.name, t.title].filter(Boolean).join(', ')}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="rounded bg-[#f7faf9] px-3 py-2 text-sm">
        <span className="text-xs text-[var(--ink-soft,#45524f)]">Laboratorij vidi pacienta kot: </span>
        <input
          value={order.patientInitials}
          onChange={(e) => api.updateDraft({ patientInitials: e.target.value })}
          maxLength={12}
          className="w-20 rounded border border-[var(--line,#ccd6d4)] px-1.5 py-0.5 text-sm font-semibold"
        />
        <span className="text-[var(--ink-soft,#45524f)]">
          {order.patientAge != null ? ` · ${order.patientAge} let` : ''}
          {order.patientSex ? ` · ${order.patientSex === 'F' ? 'Ž' : 'M'}` : ''}
        </span>
      </div>

      {/* Teeth */}
      <div>
        <div className={H}>Zobje</div>
        <div className="flex flex-wrap items-center gap-1.5">
          {order.teeth.map((t) => (
            <span key={t} className="inline-flex items-center gap-1 rounded-full bg-[#e6f4ef] px-2 py-0.5 text-sm font-medium">
              {t}
              <button type="button" aria-label={`Odstrani ${t}`} onClick={() => setTeeth(order.teeth.filter((x) => x !== t))} className="text-[var(--muted,#6f7c79)] hover:text-[var(--danger,#b3261e)]">
                ×
              </button>
            </span>
          ))}
          <button
            type="button"
            disabled={newSelected.length === 0}
            onClick={() => setTeeth([...order.teeth, ...newSelected])}
            className="rounded-full border border-[var(--accent,#2e6e62)] px-2 py-0.5 text-xs font-medium text-[var(--accent,#2e6e62)] disabled:border-[var(--line,#ccd6d4)] disabled:text-[var(--muted,#6f7c79)]"
            title="Zobje, izbrani na karti (Ctrl + klik za več)"
          >
            + izbrani na karti{newSelected.length ? ` (${newSelected.join(', ')})` : ''}
          </button>
          <input
            value={teethText}
            onChange={(e) => setTeethText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                const add = parseTeeth(teethText).filter((t) => !order.teeth.includes(t));
                if (add.length) setTeeth([...order.teeth, ...add]);
                setTeethText('');
              }
            }}
            placeholder="vpiši, npr. 14 15 + Enter"
            className="w-44 rounded border border-[var(--line,#ccd6d4)] px-2 py-0.5 text-sm"
          />
        </div>
      </div>

      {/* Shade, shape, payer, due */}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
          Barva
          <input list="vita-shades" value={order.shade ?? ''} onChange={(e) => api.updateDraft({ shade: e.target.value })} maxLength={60} placeholder="npr. A2" className={INPUT} />
          <datalist id="vita-shades">
            {VITA_SHADES.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
        </label>
        <div className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
          Oblika
          <div className="flex gap-1.5">
            {(Object.keys(SHAPE_LABELS) as LabShape[]).map((s) => (
              <button
                key={s}
                type="button"
                title={SHAPE_LABELS[s]}
                onClick={() => api.updateDraft({ shape: order.shape === s ? null : s })}
                className={`h-9 w-11 rounded border text-lg ${order.shape === s ? 'border-[var(--accent,#2e6e62)] bg-[#e6f4ef] text-[var(--accent,#2e6e62)]' : 'border-[var(--line,#ccd6d4)] bg-white'}`}
              >
                {SHAPE_ICON[s]}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
          Rok
          <div className="flex gap-2">
            <input type="date" value={dueParts.date} onChange={(e) => api.updateDraft({ dueAt: toIso(e.target.value, dueParts.time) })} className={INPUT} />
            <input type="time" step={900} value={dueParts.time} onChange={(e) => api.updateDraft({ dueAt: toIso(dueParts.date, e.target.value) })} disabled={!dueParts.date} className={INPUT} />
          </div>
        </div>
        <div className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
          Plačnik
          <div className="flex gap-4 pt-1.5 text-sm font-normal text-[var(--ink,#1c2624)]">
            {(
              [
                ['insurance', 'Zavarovalnica'],
                ['self', 'Samoplačnik'],
              ] as const
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-1.5">
                <input type="radio" checked={order.payer === key} onChange={() => api.updateDraft({ payer: key })} />
                {label}
              </label>
            ))}
          </div>
        </div>
      </div>

      {/* Enclosures */}
      <div>
        <div className={H}>Priloženo</div>
        <div className="grid gap-1 sm:grid-cols-2">
          {ENCLOSURE_ORDER.map((e) => (
            <label key={e} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={order.enclosures.includes(e)}
                onChange={(ev) =>
                  api.updateDraft({ enclosures: ev.target.checked ? [...order.enclosures, e] : order.enclosures.filter((x) => x !== e) })
                }
              />
              {ENCLOSURE_LABELS[e]}
            </label>
          ))}
        </div>
      </div>

      {/* Work items */}
      <div>
        <div className={H}>Naročam naslednja dela</div>
        <div className="flex flex-col gap-1.5">
          {order.items.map((item) => (
            <div key={item.id} className="grid grid-cols-[56px_1fr_110px_24px] items-center gap-1.5">
              <input
                key={`q-${item.quantity}`}
                defaultValue={String(item.quantity).replace('.', ',')}
                onBlur={(e) => {
                  const q = Number(e.target.value.replace(',', '.'));
                  if (q > 0 && q !== item.quantity) void api.updateItem(item.id, { quantity: q });
                  else e.target.value = String(item.quantity).replace('.', ',');
                }}
                aria-label="Količina"
                className={INPUT}
              />
              <input
                key={`d-${item.description}`}
                defaultValue={item.description}
                onFocus={(e) => item.description === 'Novo delo' && e.target.select()}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== item.description) void api.updateItem(item.id, { description: v });
                  else if (!v) e.target.value = item.description;
                }}
                maxLength={300}
                placeholder="npr. kovinsko-keramična krona"
                aria-label="Delo"
                className={INPUT}
              />
              <input
                key={`t-${item.teeth.join(',')}`}
                defaultValue={item.teeth.join(' ')}
                onBlur={(e) => {
                  const next = sortTeeth(parseTeeth(e.target.value));
                  if (next.join(',') !== item.teeth.join(',')) void api.updateItem(item.id, { teeth: next });
                  e.target.value = next.join(' ');
                }}
                placeholder="zobje"
                aria-label="Zobje"
                className={INPUT}
              />
              <button type="button" aria-label="Odstrani delo" onClick={() => api.removeItem(item.id)} className="text-[var(--muted,#6f7c79)] hover:text-[var(--danger,#b3261e)]">
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={async () => {
              const r = await api.addItem();
              setItemError(r.error ?? null);
            }}
            className="self-start text-sm font-medium text-[var(--accent,#2e6e62)] hover:underline"
          >
            + Dodaj delo
          </button>
          {itemError && <p className="text-xs text-[var(--danger,#b3261e)]">{itemError}</p>}
        </div>
      </div>

      <label className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
        Opomba za laboratorij
        <textarea value={order.note ?? ''} onChange={(e) => api.updateDraft({ note: e.target.value })} rows={3} maxLength={4000} className={INPUT} />
      </label>

      <details className="text-sm">
        <summary className="cursor-pointer text-xs font-semibold text-[var(--ink-soft,#45524f)]">Podatki ordinacije na nalogu</summary>
        <div className="mt-2 grid gap-2 sm:grid-cols-2">
          <input value={order.clinicName ?? ''} onChange={(e) => api.updateDraft({ clinicName: e.target.value })} maxLength={200} placeholder="Ustanova" className={INPUT} />
          <input value={order.clinicAddress ?? ''} onChange={(e) => api.updateDraft({ clinicAddress: e.target.value })} maxLength={300} placeholder="Naslov" className={INPUT} />
        </div>
      </details>
    </div>
  );
}

// ---------------------------------------------------------------- Sent
export function ReadOnly({ order, hideMaterials = false }: { order: LabOrder; hideMaterials?: boolean }) {
  const row = (label: string, value: string | null | undefined) => (
    <div className="grid grid-cols-[120px_1fr] gap-2 text-sm">
      <span className="text-xs text-[var(--ink-soft,#45524f)]">{label}</span>
      <span>{value || '—'}</span>
    </div>
  );
  return (
    <div className="flex flex-col gap-1.5">
      {row('Laboratorij', order.labName)}
      {row('Zobozdravnik', order.prescriberName)}
      {row('Pacient (lab.)', `${order.patientInitials}${order.patientAge != null ? ` · ${order.patientAge} let` : ''}${order.patientSex ? ` · ${order.patientSex === 'F' ? 'Ž' : 'M'}` : ''}`)}
      {row('Zobje', sortTeeth(order.teeth).join(', '))}
      {row('Barva / oblika', [order.shade, order.shape ? SHAPE_LABELS[order.shape] : null].filter(Boolean).join(' · '))}
      {row('Priloženo', order.enclosures.map((e) => ENCLOSURE_LABELS[e]).join(', '))}
      {row('Plačnik', order.payer === 'insurance' ? 'Zavarovalnica' : order.payer === 'self' ? 'Samoplačnik' : null)}
      {row('Rok', formatDue(order.dueAt))}
      {row('Del. nalog lab.', order.labWorkOrder)}
      <div className="mt-1">
        <div className={H}>Dela</div>
        <ul className="list-disc pl-5 text-sm">
          {order.items.map((i) => (
            <li key={i.id}>
              {String(i.quantity).replace('.', ',')} × {i.description}
              {i.teeth.length > 0 && <span className="text-[var(--muted,#6f7c79)]"> (zobje {sortTeeth(i.teeth).join(', ')})</span>}
            </li>
          ))}
        </ul>
      </div>
      {order.note && (
        <div className="mt-1 whitespace-pre-wrap rounded bg-[#f7faf9] px-3 py-2 text-sm">
          <span className="text-xs text-[var(--ink-soft,#45524f)]">Opomba: </span>
          {order.note}
        </div>
      )}
      {!hideMaterials && order.materials.length > 0 && (
        <div className="mt-1">
          <div className={H}>Materiali laboratorija</div>
          <MaterialsTable materials={order.materials} />
        </div>
      )}
    </div>
  );
}

export function MaterialsTable({ materials, onRemove }: { materials: LabOrder['materials']; onRemove?: (id: string) => void }) {
  return (
    <table className="w-full text-left text-sm">
      <thead className="text-xs text-[var(--ink-soft,#45524f)]">
        <tr>
          <th className="py-1 pr-2 font-semibold">Material</th>
          <th className="py-1 pr-2 font-semibold">Proizvajalec</th>
          <th className="py-1 pr-2 font-semibold">CE</th>
          <th className="py-1 pr-2 font-semibold">LOT</th>
          <th className="py-1 pr-2 font-semibold">Rok upor.</th>
          <th className="py-1 pr-2 font-semibold">Kol.</th>
          {onRemove && <th />}
        </tr>
      </thead>
      <tbody>
        {materials.map((m) => (
          <tr key={m.id} className="border-t border-[var(--line,#ccd6d4)]">
            <td className="py-1 pr-2">{m.name}</td>
            <td className="py-1 pr-2">{m.manufacturer ?? '—'}</td>
            <td className="py-1 pr-2">{m.ceMark ?? '—'}</td>
            <td className="py-1 pr-2 font-medium">{m.lot ?? '—'}</td>
            <td className="py-1 pr-2">{m.expiry ? new Date(m.expiry).toLocaleDateString('sl-SI') : '—'}</td>
            <td className="py-1 pr-2">{m.quantity ?? ''}</td>
            {onRemove && (
              <td className="py-1 text-right">
                <button type="button" aria-label="Odstrani" onClick={() => onRemove(m.id)} className="text-[var(--muted,#6f7c79)] hover:text-[var(--danger,#b3261e)]">
                  ×
                </button>
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// ---------------------------------------------------------------- Dialogs
function FitDialog({
  defaultTeeth,
  hasVisit,
  onCancel,
  onConfirm,
}: {
  defaultTeeth: string[];
  hasVisit: boolean;
  onCancel: () => void;
  onConfirm: (teeth: string[]) => void;
}) {
  const [text, setText] = useState(sortTeeth(defaultTeeth).join(' '));
  const teeth = sortTeeth(parseTeeth(text));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onCancel}>
      <div role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} className="flex w-full max-w-md flex-col gap-3 rounded-md bg-white p-5 shadow-xl">
        <h3 className="text-base font-semibold">Pripomoček je vstavljen</h3>
        <p className="text-sm text-[var(--ink-soft,#45524f)]">
          Zapiše se k {hasVisit ? 'današnjemu obisku' : 'pacientu'} med materiale (MDR) — z laboratorijem, izjavo in materiali (LOT). Tako ga
          najde tudi iskanje v Sledljivosti.
        </p>
        <label className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
          Zobje
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder="npr. 45 46 47" className={INPUT} />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="rounded px-3 py-2 text-sm hover:underline">
            Prekliči
          </button>
          <button type="button" onClick={() => onConfirm(teeth)} className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white">
            Vstavljeno
          </button>
        </div>
      </div>
    </div>
  );
}

export function NoteDialog({
  kind,
  currentDue,
  onCancel,
  onConfirm,
}: {
  kind: 'cancel' | 'return' | 'due';
  currentDue: string | null;
  onCancel: () => void;
  onConfirm: (note: string, due: string | null) => void;
}) {
  const [note, setNote] = useState('');
  const initial = localParts(currentDue);
  const [date, setDate] = useState(kind === 'due' ? initial.date : '');
  const [time, setTime] = useState(kind === 'due' ? initial.time : '');
  const title = kind === 'cancel' ? 'Prekliči nalog' : kind === 'return' ? 'Vrni v laboratorij' : 'Spremeni rok';
  const needsDue = kind === 'due';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onCancel}>
      <div role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} className="flex w-full max-w-md flex-col gap-3 rounded-md bg-white p-5 shadow-xl">
        <h3 className="text-base font-semibold">{title}</h3>
        {kind !== 'cancel' && (
          <div className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
            {kind === 'return' ? 'Nov rok (neobvezno)' : 'Nov rok'}
            <div className="flex gap-2">
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={INPUT} />
              <input type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} className={INPUT} />
            </div>
          </div>
        )}
        <label className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
          {kind === 'cancel' ? 'Razlog (laboratorij ga vidi)' : kind === 'return' ? 'Kaj popraviti (laboratorij vidi)' : 'Opomba (neobvezno)'}
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={4000} className={INPUT} />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="rounded px-3 py-2 text-sm hover:underline">
            Prekliči
          </button>
          <button
            type="button"
            disabled={needsDue && !date}
            onClick={() => onConfirm(note, toIso(date, time))}
            className={`rounded px-4 py-2 text-sm font-medium text-white disabled:opacity-50 ${kind === 'cancel' ? 'bg-[var(--danger,#b3261e)]' : 'bg-[var(--accent,#2e6e62)]'}`}
          >
            {title}
          </button>
        </div>
      </div>
    </div>
  );
}
