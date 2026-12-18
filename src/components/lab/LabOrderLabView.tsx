import { useState } from 'react';
import { parseUdi } from '../../lib/udi';
import { codeKey } from '../../hooks/useWarehouse';
import { CameraScanner } from '../materials/CameraScanner';
import { useLabOrder } from '../../hooks/useLabOrders';
import { useLabMaterials } from '../../hooks/useLabSide';
import { LAB_STATUS_LABEL, STATUS_TONE, formatDue, localParts, toIso } from '../../lib/labOrderStatus';
import { printHtml } from '../../lib/printInvoice';
import { renderLabOrderPrintHtml } from '../../lib/labOrderPrint';
import { LabOrderTimeline } from './LabOrderTimeline';
import { StatementSection } from './StatementSection';
import { MaterialsTable, NoteDialog, ReadOnly } from './LabOrderPanel';

// One order as the LAB sees it (migration 090): the order (initials only),
// accept, its own work order number, a try-in round, the materials it used
// with LOT / CE, and the conversation with the practice. The statement for
// the custom-made device comes in the next step.

const INPUT = 'rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)]';
const H = 'mb-1.5 text-xs font-bold uppercase tracking-wide text-[var(--ink-soft,#45524f)]';

export function LabOrderLabView({ orderId, onBack }: { orderId: string; onBack: () => void }) {
  const api = useLabOrder(orderId);
  const { order, loading, error } = api;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [dialog, setDialog] = useState<'accept' | 'tryin' | 'due' | null>(null);

  if (loading) return <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>;
  if (error || !order) return <p className="text-sm text-[var(--danger,#b3261e)]">{error ?? 'Naloga ni mogoče najti.'}</p>;

  const working = order.status === 'accepted' || order.status === 'tryin';
  const open = order.status === 'sent' || working;

  async function run(action: () => Promise<{ error?: string }>, okText: string | null) {
    setBusy(true);
    setMessage(null);
    const result = await action();
    setBusy(false);
    if (result.error) setMessage({ kind: 'error', text: result.error });
    else if (okText) setMessage({ kind: 'ok', text: okText });
    return !result.error;
  }

  return (
    <div className="flex flex-col gap-4">
      <button type="button" onClick={onBack} className="self-start text-sm text-[var(--ink-soft,#45524f)] hover:text-[var(--accent,#2e6e62)]">
        ← Nazaj na naloge
      </button>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        {/* ---- Left: the order + the lab's work ---- */}
        <div className="flex flex-col gap-4 rounded-md border border-[var(--line,#ccd6d4)] bg-white p-5">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <div className="text-lg font-semibold text-[var(--ink,#1c2624)]">Nalog {order.number}</div>
              <div className="text-sm text-[var(--ink-soft,#45524f)]">
                {order.clinicName}
                {order.clinicAddress ? `, ${order.clinicAddress}` : ''}
              </div>
            </div>
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[order.status]}`}>{LAB_STATUS_LABEL[order.status]}</span>
          </div>

          <ReadOnly order={order} hideMaterials />

          {open && (
            <label className="flex max-w-xs flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
              Naš delovni nalog št.
              <input
                key={order.labWorkOrder ?? ''}
                defaultValue={order.labWorkOrder ?? ''}
                maxLength={60}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v !== (order.labWorkOrder ?? '')) void run(() => api.setWorkOrder(v), 'Shranjeno.');
                }}
                className={INPUT}
              />
            </label>
          )}

          {/* Actions */}
          <div className="flex flex-wrap gap-2">
            {order.status === 'sent' && (
              <button type="button" disabled={busy} onClick={() => setDialog('accept')} className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
                Sprejmi nalog
              </button>
            )}
            {order.status === 'accepted' && !order.approvedAt && (
              <button type="button" disabled={busy} onClick={() => setDialog('tryin')} className="rounded border border-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5]">
                Pošlji na preizkus
              </button>
            )}
            {open && (
              <button type="button" disabled={busy} onClick={() => setDialog('due')} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm hover:bg-[#f7faf9]">
                Predlagaj drug rok
              </button>
            )}
            <button type="button" onClick={() => printHtml(renderLabOrderPrintHtml(order))} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-sm hover:bg-[#f7faf9]">
              Natisni nalog
            </button>
          </div>
          {order.status === 'accepted' && order.approvedAt && (
            <p className="rounded bg-[#e6f4ef] px-3 py-2 text-sm text-[var(--accent,#2e6e62)]">
              <strong>Ordinacija je potrdila delo</strong> — ustreza. Delo je že v ordinaciji; vpišite materiale ter pripravite in podpišite izjavo.
            </p>
          )}
          {order.status === 'tryin' && (
            <p className="rounded bg-[#f3ecfb] px-3 py-2 text-xs text-[#5b2c91]">Delo je na preizkusu v ordinaciji. Ko ga vrnejo, se nalog spet pokaže kot »V delu«.</p>
          )}
          {message && <p className={`text-sm ${message.kind === 'error' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}`}>{message.text}</p>}

          {/* Materials */}
          {(working || order.materials.length > 0) && (
            <div>
              <div className={H}>Uporabljeni materiali (LOT / CE)</div>
              {order.materials.length > 0 ? (
                <MaterialsTable materials={order.materials} onRemove={working ? (id) => void run(() => api.removeMaterial(id), null) : undefined} />
              ) : (
                <p className="text-sm italic text-[var(--muted,#6f7c79)]">Še ni vpisanih materialov.</p>
              )}
              {working && <AddMaterial onAdd={(m) => run(() => api.addMaterial(m), null)} />}
            </div>
          )}

          <StatementSection order={order} api={api} side="lab" />
        </div>

        {/* ---- Right: conversation ---- */}
        <div className="flex flex-col gap-2 rounded-md border border-[var(--line,#ccd6d4)] bg-white p-5">
          <div className={H}>Potek in sporočila z ordinacijo</div>
          <LabOrderTimeline events={order.events} viewer="lab" onMessage={order.status === 'cancelled' || order.status === 'fitted' ? null : api.message} />
        </div>
      </div>

      {dialog && (
        <LabDialog
          kind={dialog}
          currentDue={order.dueAt}
          onCancel={() => setDialog(null)}
          onConfirm={async (note, due) => {
            const ok =
              dialog === 'accept'
                ? await run(() => api.accept(due, note), 'Nalog je sprejet.')
                : dialog === 'tryin'
                  ? await run(() => api.toTryin(note), 'Poslano na preizkus.')
                  : due
                    ? await run(() => api.changeDue(due, note), 'Predlagani rok je poslan ordinaciji.')
                    : false;
            if (ok) setDialog(null);
          }}
        />
      )}
    </div>
  );
}

function LabDialog({
  kind,
  currentDue,
  onCancel,
  onConfirm,
}: {
  kind: 'accept' | 'tryin' | 'due';
  currentDue: string | null;
  onCancel: () => void;
  onConfirm: (note: string, due: string | null) => void;
}) {
  if (kind === 'due') return <NoteDialog kind="due" currentDue={currentDue} onCancel={onCancel} onConfirm={onConfirm} />;
  return <AcceptOrTryin kind={kind} currentDue={currentDue} onCancel={onCancel} onConfirm={onConfirm} />;
}

function AcceptOrTryin({
  kind,
  currentDue,
  onCancel,
  onConfirm,
}: {
  kind: 'accept' | 'tryin';
  currentDue: string | null;
  onCancel: () => void;
  onConfirm: (note: string, due: string | null) => void;
}) {
  const initial = localParts(currentDue);
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [note, setNote] = useState('');
  const title = kind === 'accept' ? 'Sprejmi nalog' : 'Pošlji na preizkus';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onCancel}>
      <div role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()} className="flex w-full max-w-md flex-col gap-3 rounded-md bg-white p-5 shadow-xl">
        <h3 className="text-base font-semibold">{title}</h3>
        {kind === 'accept' && (
          <div className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
            Rok (ordinacija je predlagala {formatDue(currentDue)})
            <div className="flex gap-2">
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={INPUT} />
              <input type="time" step={900} value={time} onChange={(e) => setTime(e.target.value)} className={INPUT} />
            </div>
          </div>
        )}
        <label className="flex flex-col gap-1 text-xs font-semibold text-[var(--ink-soft,#45524f)]">
          {kind === 'accept' ? 'Opomba za ordinacijo (neobvezno)' : 'Kaj naj preverijo (neobvezno)'}
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={4000} className={INPUT} />
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className="rounded px-3 py-2 text-sm hover:underline">
            Prekliči
          </button>
          <button
            type="button"
            onClick={() => {
              const due = kind === 'accept' ? toIso(date, time) : null;
              onConfirm(note, due && due !== currentDue ? due : null);
            }}
            className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white"
          >
            {title}
          </button>
        </div>
      </div>
    </div>
  );
}

function AddMaterial({
  onAdd,
}: {
  onAdd: (m: {
    labMaterialId: string | null;
    name: string;
    manufacturer: string | null;
    ceMark: string | null;
    lot: string | null;
    expiry: string | null;
    quantity: string | null;
    rawCode?: string | null;
  }) => Promise<boolean>;
}) {
  const { materials, update: updateMaterial } = useLabMaterials();
  const [code, setCode] = useState('');
  const [camera, setCamera] = useState(false);
  // A scanned package (step 8): its code fills LOT / expiry and finds the
  // material; an unknown code is remembered on the material picked for it.
  const [scanned, setScanned] = useState<{ raw: string; key: string | null } | null>(null);
  const [scanNote, setScanNote] = useState<string | null>(null);

  function onScan(text: string) {
    const raw = text.trim();
    if (!raw) return;
    const parsed = parseUdi(raw);
    const key = codeKey(raw);
    if (!parsed && !key) {
      setScanNote('Kode ni mogoče prebrati — vpišite LOT ročno.');
      return;
    }
    setScanned({ raw: parsed?.raw ?? raw, key });
    if (parsed?.lot) setLot(parsed.lot);
    if (parsed?.expiry) setExpiry(parsed.expiry);
    const known = key ? active.find((m) => m.productCode === key) : undefined;
    if (known) {
      pick(known.id);
      setScanNote(`Prepoznano: ${known.name}${parsed?.lot ? ` · LOT ${parsed.lot}` : ''}`);
    } else {
      setScanNote(
        parsed?.lot || parsed?.expiry
          ? 'LOT in rok sta prebrana. Material s to kodo še ni znan — izberite ga s seznama; kodo si zapomnimo.'
          : 'Material s to kodo še ni znan — izberite ga s seznama; kodo si zapomnimo.'
      );
    }
  }
  const active = materials.filter((m) => !m.archivedAt);
  const [materialId, setMaterialId] = useState('');
  const [name, setName] = useState('');
  const [manufacturer, setManufacturer] = useState('');
  const [ce, setCe] = useState('');
  const [lot, setLot] = useState('');
  const [expiry, setExpiry] = useState('');
  const [quantity, setQuantity] = useState('');

  function pick(id: string) {
    setMaterialId(id);
    const m = active.find((x) => x.id === id);
    setName(m?.name ?? '');
    setManufacturer(m?.manufacturer ?? '');
    setCe(m?.ceMark ?? '');
  }

  return (
    <form
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim()) return;
        const ok = await onAdd({
          labMaterialId: materialId || null,
          name,
          manufacturer,
          ceMark: ce,
          lot,
          expiry: expiry || null,
          quantity,
          rawCode: scanned?.raw ?? null,
        });
        if (ok && scanned?.key && materialId) {
          const m = active.find((x) => x.id === materialId);
          if (m && !m.productCode) await updateMaterial(m.id, { productCode: scanned.key });
        }
        if (ok) {
          setScanned(null);
          setScanNote(null);
          setMaterialId('');
          setName('');
          setManufacturer('');
          setCe('');
          setLot('');
          setExpiry('');
          setQuantity('');
        }
      }}
      className="mt-2 flex flex-col gap-2 rounded bg-[#f7faf9] p-3"
    >
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => setCamera(true)}
          className="rounded border border-[var(--accent,#2e6e62)] bg-white px-3 py-1.5 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5]"
        >
          Skeniraj kodo s škatle
        </button>
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onScan(code);
              setCode('');
            }
          }}
          onPaste={(e) => {
            const t = e.clipboardData.getData('text');
            if (!code.trim() && t.trim()) {
              e.preventDefault();
              onScan(t);
            }
          }}
          placeholder="… ali čitalnik / prilepi kodo + Enter"
          className={`${INPUT} min-w-0 flex-1 font-mono`}
        />
      </div>
      {scanNote && <p className="text-xs text-[var(--ink-soft,#45524f)]">{scanNote}</p>}
      {camera && (
        <CameraScanner
          onClose={() => setCamera(false)}
          onScan={(t) => {
            setCamera(false);
            onScan(t);
          }}
        />
      )}
      <div className="grid gap-2 sm:grid-cols-[2fr_1.4fr_1fr]">
        <select value={materialId} onChange={(e) => pick(e.target.value)} className={INPUT}>
          <option value="">{active.length ? 'Izberi s seznama materialov …' : 'Seznam materialov je prazen (meni Materiali)'}</option>
          {active.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <input value={manufacturer} onChange={(e) => setManufacturer(e.target.value)} placeholder="Proizvajalec" maxLength={120} className={INPUT} />
        <input value={ce} onChange={(e) => setCe(e.target.value)} placeholder="CE 0123" maxLength={40} className={INPUT} />
      </div>
      {!materialId && (
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="… ali vpiši material" maxLength={160} className={INPUT} />
      )}
      <div className="grid gap-2 sm:grid-cols-[1.4fr_1fr_0.8fr_auto]">
        <input value={lot} onChange={(e) => setLot(e.target.value)} placeholder="LOT" maxLength={60} className={INPUT} />
        <input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} title="Rok uporabnosti" className={INPUT} />
        <input value={quantity} onChange={(e) => setQuantity(e.target.value)} placeholder="Kol." maxLength={40} className={INPUT} />
        <button type="submit" disabled={!name.trim()} className="rounded bg-[var(--accent,#2e6e62)] px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50">
          Dodaj
        </button>
      </div>
    </form>
  );
}
