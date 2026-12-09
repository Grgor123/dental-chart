import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { parseUdi, type ParsedUdi } from '../../lib/udi';
import {
  ensureMaterialProduct,
  findMaterialProduct,
  findShorterShelfLife,
  findStockPackages,
  formatDateSl,
  isExpired,
  materialLabel,
  openScannedPackage,
  useMaterialStock,
  useMyRoomId,
  useUpScannedPackage,
  undoUseUp,
  type MaterialItem,
  type MaterialProduct,
  type MaterialUsage,
} from '../../hooks/useMaterials';
import { useRooms } from '../../hooks/useRooms';
import { usePracticeContext } from '../../contexts/PracticeContext';
import {
  PackageDetails,
  PendingScanCard,
  RoomPicker,
  ScanField,
  roomName,
  type NewProductFlags,
  type PendingScan,
  type ScanFieldHandle,
} from './ScanParts';

// Patient record → chart card → "Materiali" tab (MDR traceability, migration
// 063; shown only while the practice's MDR switch is on). The open packages
// of MDR-tracked products in the ordinacija of this visit are listed — the
// user's own room from Nastavitve → Ekipa, changeable — one click records one
// for the teeth selected on the chart, nothing to scan. Scanning a package
// here opens it in that room (asked to confirm when the clinic has several;
// the previous open package of the same product there is closed) and records
// it; a single-use product (implant …) is marked used up instead. A new product asks for its name once; an expired
// package, or one with a longer shelf life than a package still in stock
// (FEFO), asks first. Locked with the visit once the visit is signed.

export interface MaterialsPanelProps {
  visitId: string | null;
  /** Teeth selected on the chart (shown numbers) — what a material is recorded for. */
  selectedTeeth: string[];
  usages: MaterialUsage[];
  /** Visit dates by id, for the earlier visits' list. */
  visitDates: Record<string, string>;
  addUsageFromItem: (visitId: string, item: MaterialItem, teeth: string[], roomId: string | null) => Promise<{ error?: string }>;
  removeUsage: (usage: MaterialUsage) => Promise<{ error?: string }>;
  setUsageTeeth: (id: string, teeth: string[]) => Promise<{ error?: string }>;
  loadError?: string | null;
  /** The phone (Skeniraj → Na pacienta) draws its own big scan button. */
  renderScan?: (onScan: (text: string) => void, disabled: boolean) => ReactNode;
}

const teethLabel = (teeth: string[]) => (teeth.length ? `Zob ${teeth.join(', ')}` : 'Brez zoba');

export function MaterialsPanel({
  visitId,
  selectedTeeth,
  usages,
  visitDates,
  addUsageFromItem,
  removeUsage,
  setUsageTeeth,
  loadError,
  renderScan,
}: MaterialsPanelProps) {
  const { practiceId } = usePracticeContext();
  const { rooms: allRooms } = useRooms();
  const rooms = useMemo(() => allRooms.filter((r) => !r.archived), [allRooms]);
  const myRoomId = useMyRoomId();
  const [roomChoice, setRoomChoice] = useState<string | null>(null);
  const roomId = roomChoice ?? (myRoomId && rooms.some((r) => r.id === myRoomId) ? myRoomId : (rooms[0]?.id ?? null));
  const stock = useMaterialStock();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingScan | null>(null);
  const scanRef = useRef<ScanFieldHandle>(null);

  useEffect(() => {
    scanRef.current?.focus();
  }, []);

  const openHere = stock.items.filter((i) => i.status === 'open' && i.trackMdr && i.roomId === roomId);
  const current = usages.filter((u) => u.visitId === visitId);
  const earlier = usages.filter((u) => u.visitId !== visitId);

  async function record(item: MaterialItem, message?: string): Promise<boolean> {
    if (!visitId) return false;
    const result = await addUsageFromItem(visitId, item, selectedTeeth, roomId);
    if (result.error) {
      setError(result.error);
      return false;
    }
    setError(null);
    setNotice(message ?? `✓ Zabeleženo: ${item.productName}${item.lot ? ` — LOT ${item.lot}` : ''} · ${teethLabel(selectedTeeth)}`);
    return true;
  }

  /** A scan accepted (named, warnings confirmed): open it here, or use it up. */
  async function proceed(product: MaterialProduct, scan: ParsedUdi) {
    if (product.singleUse) {
      const r = await useUpScannedPackage(practiceId, product, scan, roomId);
      if (r.error || !r.item) {
        setError(r.error ?? 'Paketa ni mogoče zabeležiti.');
        return;
      }
      const recorded = await record(
        { ...r.item, productName: product.name },
        `✓ Zabeleženo: ${product.name}${scan.lot ? ` — LOT ${scan.lot}` : ''}${scan.serial ? `, SN ${scan.serial}` : ''} · ${teethLabel(selectedTeeth)}${r.wasReceived ? '' : ' (paket ni bil prevzet na zalogo — dodan zdaj)'}`,
      );
      // Not recorded (e.g. the visit was just signed): the package goes back.
      if (!recorded && r.undo) await undoUseUp(r.undo);
      return;
    }
    const r = await openScannedPackage(practiceId, product, scan, roomId);
    if (r.error || !r.item) {
      setError(r.error ?? 'Paketa ni mogoče odpreti.');
      return;
    }
    const parts = [`✓ Odprt in zabeležen: ${product.name}${scan.lot ? ` — LOT ${scan.lot}` : ''} · ${teethLabel(selectedTeeth)}`];
    if (r.closed) parts.push('prejšnji odprti paket tega izdelka je označen kot porabljen');
    if (!r.wasReceived) parts.push('paket ni bil prevzet na zalogo — dodan zdaj');
    await record({ ...r.item, productName: product.name }, parts.join('; '));
  }

  async function handleScan(text: string) {
    setNotice(null);
    setError(null);
    if (!visitId) {
      setError('Obisk se še nalaga — poskusite znova.');
      return;
    }
    const scan = parseUdi(text);
    if (!scan) {
      setError('To ni koda UDI (GS1 ali HIBC). Skenirajte kodo na embalaži — običajno kvadratno DataMatrix ali črtno kodo z (01).');
      return;
    }
    setBusy(true);
    try {
      const product = await findMaterialProduct(scan.codeType, scan.productCode);
      let shorter: PendingScan['shorter'] = [];
      if (product && !product.trackMdr) {
        setError(
          `Za ${product.name} se podatki MDR ne beležijo (le zaloga). Če jih želite beležiti, to vklopite v Nastavitve → Materiali → Izdelki.`,
        );
        return;
      }
      if (product) {
        // The package that is already open here: just record it.
        if (!product.singleUse && !isExpired(scan.expiry)) {
          const open = (await findStockPackages(product, scan)).find((m) => m.status === 'open' && m.roomId === roomId);
          if (open) {
            await record(open);
            return;
          }
        }
        shorter = await findShorterShelfLife(product, scan.expiry);
        // Opening with several rooms: confirm where it's used.
        const asksRoom = !product.singleUse && rooms.length > 1;
        if (!isExpired(scan.expiry) && shorter.length === 0 && !asksRoom) {
          await proceed(product, scan);
          return;
        }
      }
      setPending({ scan, product, shorter });
    } finally {
      setBusy(false);
      stock.reload();
      scanRef.current?.focus();
    }
  }

  async function confirmPending(newName: string, flags: NewProductFlags) {
    if (!pending) return;
    setBusy(true);
    try {
      const ensured = await ensureMaterialProduct(practiceId, pending.scan, pending.product, newName, flags);
      if (ensured.error || !ensured.product) {
        setError(ensured.error ?? 'Izdelka ni mogoče shraniti.');
        return;
      }
      if (!ensured.product.trackMdr) {
        // Named as stock-only: nothing is recorded on the patient.
        setPending(null);
        setNotice(`${ensured.product.name} je shranjen kot izdelek brez sledenja MDR — pri pacientu se ne beleži.`);
        return;
      }
      await proceed(ensured.product, pending.scan);
      setPending(null);
    } finally {
      setBusy(false);
      stock.reload();
      scanRef.current?.focus();
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ink-soft,#45524f)]">
        <RoomPicker rooms={rooms} value={roomId} label="Ordinacija:" onChange={setRoomChoice} />
        <span>
          {selectedTeeth.length ? (
            <>
              Za: <strong>{teethLabel(selectedTeeth)}</strong> (izbrano na karti)
            </>
          ) : (
            'Izberite zob na karti, če je material za določen zob.'
          )}
        </span>
      </div>

      <div>
        <h3 className="mb-1 text-xs font-semibold text-[var(--ink,#1c2624)]">
          Odprti paketi{rooms.length ? ` — ${roomName(rooms, roomId)}` : ''} (klik = uporabljen pri tem obisku)
        </h3>
        {openHere.length === 0 ? (
          <p className="text-xs italic text-[var(--muted,#6f7c79)]">
            {stock.error
              ? 'Zaloge ni mogoče naložiti.'
              : 'Ni odprtih paketov. Ob odpiranju novega paketa ga skenirajte spodaj ali v Nastavitve → Materiali.'}
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {openHere.map((item) => {
              const expired = isExpired(item.expiryDate);
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!visitId || busy}
                  onClick={() => {
                    setNotice(null);
                    if (expired) {
                      setError(
                        `${item.productName} (LOT ${item.lot ?? '—'}) je potekel ${formatDateSl(item.expiryDate)} — ne uporabljajte ga. Zavrzite ga v Nastavitve → Materiali.`,
                      );
                      return;
                    }
                    void record(item);
                  }}
                  className={`rounded border px-2 py-1 text-left text-xs disabled:opacity-50 ${
                    expired
                      ? 'border-[var(--danger,#b3261e)] bg-[var(--danger-bg,#fdecea)]'
                      : 'border-[var(--line,#ccd6d4)] hover:bg-[#eef4f2]'
                  }`}
                >
                  <span className="font-semibold text-[var(--ink,#1c2624)]">+ {item.productName}</span>
                  <span className="block text-[var(--ink-soft,#45524f)]">
                    LOT {item.lot ?? '—'}
                    {item.expiryDate && ` · rok ${formatDateSl(item.expiryDate)}`}
                    {expired && <strong className="text-[var(--danger,#b3261e)]"> — potekel</strong>}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {renderScan ? (
        renderScan((text) => void handleScan(text), !visitId || busy || !!pending)
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <ScanField
            ref={scanRef}
            disabled={!visitId || busy || !!pending}
            placeholder="Nov paket ali implantat: skenirajte kodo UDI …"
            onScan={(text) => void handleScan(text)}
          />
        </div>
      )}

      {loadError && <p className="text-xs text-[var(--danger,#b3261e)]">Materialov ni mogoče naložiti: {loadError}</p>}
      {error && <p className="text-xs text-[var(--danger,#b3261e)]">{error}</p>}
      {notice && <p className="text-xs text-[var(--accent,#2e6e62)]">{notice}</p>}

      {pending && (
        <PendingScanCard
          pending={pending}
          busy={busy}
          confirmLabel={pending.product?.singleUse ? 'Zabeleži' : 'Odpri in zabeleži'}
          mdrEnabled
          room={pending.product?.singleUse ? undefined : { rooms, value: roomId, onChange: setRoomChoice }}
          extra={<div className="text-xs text-[var(--ink-soft,#45524f)]">{teethLabel(selectedTeeth)}</div>}
          onConfirm={(name, flags) => void confirmPending(name, flags)}
          onCancel={() => {
            setPending(null);
            scanRef.current?.focus();
          }}
        />
      )}

      <div>
        <h3 className="mb-1 text-xs font-semibold text-[var(--ink,#1c2624)]">V tem obisku ({current.length})</h3>
        {current.length === 0 ? (
          <p className="text-xs italic text-[var(--muted,#6f7c79)]">Še ni zabeleženih materialov.</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {current.map((u) => (
              <li
                key={u.id}
                className="flex flex-wrap items-start justify-between gap-2 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5"
              >
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-[var(--ink,#1c2624)]">
                    <strong>{materialLabel(u)}</strong>{' '}
                    <span className="text-xs text-[var(--ink-soft,#45524f)]">· {teethLabel(u.teeth)}</span>
                  </div>
                  <PackageDetails pkg={u} />
                </div>
                <div className="flex flex-none gap-1.5">
                  {selectedTeeth.join(',') !== u.teeth.join(',') && (
                    <button
                      type="button"
                      onClick={async () => {
                        const result = await setUsageTeeth(u.id, selectedTeeth);
                        setError(result.error ?? null);
                      }}
                      className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-xs"
                      title="Material pripiši zobem, izbranim na karti"
                    >
                      {selectedTeeth.length ? `Pripiši zob ${selectedTeeth.join(', ')}` : 'Brez zoba'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      const result = await removeUsage(u);
                      setError(result.error ?? null);
                      stock.reload();
                    }}
                    className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-xs text-[var(--danger,#b3261e)]"
                  >
                    Odstrani
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {earlier.length > 0 && (
        <div>
          <h3 className="mb-1 text-xs font-semibold text-[var(--ink,#1c2624)]">Prejšnji obiski</h3>
          <ul className="flex max-h-[160px] flex-col gap-1 overflow-y-auto">
            {earlier.map((u) => (
              <li key={u.id} className="text-xs text-[var(--ink-soft,#45524f)]">
                <span className="text-[var(--muted,#6f7c79)]">{formatDateSl(visitDates[u.visitId] ?? u.createdAt)}</span> —{' '}
                <span className="text-[var(--ink,#1c2624)]">{materialLabel(u)}</span> · {teethLabel(u.teeth)}
                {u.lot && ` · LOT ${u.lot}`}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
