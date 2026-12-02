import { useMemo, useState } from 'react';
import { parseUdi, type ParsedUdi } from '../../../lib/udi';
import {
  ensureMaterialProduct,
  findMaterialProduct,
  findShorterShelfLife,
  formatDateSl,
  isExpired,
  openScannedPackage,
  useMyRoomId,
  type MaterialItem,
  type MaterialProduct,
} from '../../../hooks/useMaterials';
import { useRooms } from '../../../hooks/useRooms';
import { usePracticeContext } from '../../../contexts/PracticeContext';
import { PendingScanCard, type NewProductFlags, type PendingScan } from '../../materials/ScanParts';
import { Card, MessageCard, ScanControls, mobileInput, mobileLabel, type Message } from './parts';

// Skeniraj → "Odpri paket": a package taken into use in an ordinacija — the
// same rules as Nastavitve → Materiali → Zaloga → Odpiranje (StockPanel.tsx):
// it becomes the current lot of that product in the room, the one open there
// before is closed as used up; a new product is named once; an expired
// package or one with a longer shelf life than a package still in stock
// (FEFO) asks first. A single-use product (implant …) is scanned on the
// patient instead.

export function OpenMode({ mdrEnabled, stockItems, onChanged }: { mdrEnabled: boolean; stockItems: MaterialItem[]; onChanged: () => void }) {
  const { practiceId } = usePracticeContext();
  const { rooms: allRooms } = useRooms();
  const rooms = useMemo(() => allRooms.filter((r) => !r.archived), [allRooms]);
  const myRoomId = useMyRoomId();
  const [roomChoice, setRoomChoice] = useState<string | null>(null);
  const roomId = roomChoice ?? (myRoomId && rooms.some((r) => r.id === myRoomId) ? myRoomId : (rooms[0]?.id ?? null));
  const roomName = rooms.find((r) => r.id === roomId)?.name;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [pending, setPending] = useState<PendingScan | null>(null);

  const openHere = stockItems.filter((i) => i.status === 'open' && (rooms.length === 0 || i.roomId === roomId));

  async function doOpen(product: MaterialProduct, scan: ParsedUdi) {
    if (product.trackMdr && product.singleUse && mdrEnabled) {
      setMessage({ text: `${product.name} je za enkratno uporabo — skenirajte ga pri pacientu (Na pacienta), ko ga uporabite.`, tone: 'warn' });
      return;
    }
    const r = await openScannedPackage(practiceId, product, scan, roomId);
    if (r.error) {
      setMessage({ text: r.error, tone: 'error' });
      return;
    }
    if (r.alreadyOpen) {
      setMessage({ text: `Ta paket (${product.name}, LOT ${scan.lot ?? '—'}) je že odprt${roomName ? ` v ${roomName}` : ''}.`, tone: 'warn' });
      return;
    }
    const parts = [`✓ Odprt: ${product.name}${scan.lot ? `, LOT ${scan.lot}` : ''}${roomName ? ` — ${roomName}` : ''}`];
    if (r.closed) parts.push('prejšnji odprti paket je označen kot porabljen');
    if (!r.wasReceived) parts.push('paket ni bil prevzet na zalogo — dodan zdaj');
    setMessage({ text: parts.join('; '), tone: 'ok' });
  }

  async function handleScan(text: string) {
    setMessage(null);
    setPending(null);
    const scan = parseUdi(text);
    if (!scan) {
      setMessage({ text: 'To ni koda UDI (GS1 ali HIBC). Skenirajte kodo na embalaži — običajno kvadratno DataMatrix ali črtno kodo z (01).', tone: 'error' });
      return;
    }
    setBusy(true);
    try {
      const product = await findMaterialProduct(scan.codeType, scan.productCode);
      const shorter = product ? await findShorterShelfLife(product, scan.expiry) : [];
      // The room is chosen above, so only a new product / expired / FEFO asks.
      if (product && !isExpired(scan.expiry) && shorter.length === 0) await doOpen(product, scan);
      else setPending({ scan, product, shorter });
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  async function confirmPending(newName: string, flags: NewProductFlags) {
    if (!pending) return;
    setBusy(true);
    try {
      const ensured = await ensureMaterialProduct(practiceId, pending.scan, pending.product, newName, flags);
      if (ensured.error || !ensured.product) {
        setMessage({ text: ensured.error ?? 'Izdelka ni mogoče shraniti.', tone: 'error' });
        return;
      }
      await doOpen(ensured.product, pending.scan);
      setPending(null);
    } finally {
      setBusy(false);
      onChanged();
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {rooms.length > 1 && (
        <label className={mobileLabel}>
          Paket bo uporabljen v
          <select value={roomId ?? ''} onChange={(e) => setRoomChoice(e.target.value)} className={mobileInput}>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <ScanControls onScan={(t) => void handleScan(t)} disabled={busy || !!pending} label="Skeniraj odprti paket" />
      <MessageCard message={message} />
      {pending && (
        <PendingScanCard
          pending={pending}
          busy={busy}
          confirmLabel="Odpri paket"
          mdrEnabled={mdrEnabled}
          onConfirm={(name, flags) => void confirmPending(name, flags)}
          onCancel={() => setPending(null)}
        />
      )}
      <Card title={`Odprto${roomName ? ` v ${roomName}` : ''} (${openHere.length})`}>
        {openHere.length === 0 ? (
          <p className="text-sm italic text-[var(--muted,#6f7c79)]">Ni odprtih paketov.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-[#e3e8e7]">
            {openHere.map((i) => (
              <li key={i.id} className="py-2 text-sm">
                <div className="font-medium text-[var(--ink,#1c2624)]">{i.productName}</div>
                <div className="text-xs text-[var(--ink-soft,#45524f)]">
                  LOT {i.lot ?? '—'}
                  {i.expiryDate && (
                    <>
                      {' '}
                      · rok{' '}
                      <span className={isExpired(i.expiryDate) ? 'font-semibold text-[var(--danger,#b3261e)]' : ''}>
                        {formatDateSl(i.expiryDate)}
                        {isExpired(i.expiryDate) && ' — potekel'}
                      </span>
                    </>
                  )}
                  {i.openedByName && ` · odprl(a) ${i.openedByName}`}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
