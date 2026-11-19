import { useMemo, useRef, useState } from 'react';
import { parseUdi, type ParsedUdi } from '../../lib/udi';
import {
  deleteStockItem,
  ensureMaterialProduct,
  findMaterialProduct,
  findShorterShelfLife,
  formatDateSl,
  isExpired,
  isoInDays,
  openScannedPackage,
  openStockItem,
  receiveMaterial,
  sendMaterialExpiryNow,
  setItemStatus,
  todayIso,
  useMaterialSettings,
  useMaterialStock,
  useMyRoomId,
  type MaterialItem,
  type MaterialProduct,
} from '../../hooks/useMaterials';
import { useRooms } from '../../hooks/useRooms';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { PendingScanCard, RoomPicker, ScanField, roomName, type NewProductFlags, type PendingScan, type ScanFieldHandle } from './ScanParts';

// Nastavitve → Materiali → Zaloga (MDR traceability, migration 063):
//   Prevzem    a delivery: every package scanned into stock (× N for identical
//              packages).
//   Odpiranje  a package opened: scanned, and it becomes the current lot of
//              that product in the ordinacija where it'll be used — asked on
//              every scan when the clinic has several, preselected from the
//              scanning user's room (Nastavitve → Ekipa). The one open there
//              before is closed as used up. A package with a longer shelf
//              life than one still in stock (FEFO) or an expired one asks
//              first.
//   The stock itself is common to the whole clinic; only an open package
//   belongs to a room. Lists of open packages per room and of the stock,
//   oldest expiry first, with the expiry warnings, the MDR switch and the
//   email settings.

type Mode = 'receive' | 'open';

interface StockGroup {
  key: string;
  productId: string;
  productName: string;
  trackMdr: boolean;
  singleUse: boolean;
  lot: string | null;
  expiryDate: string | null;
  items: MaterialItem[];
}

function packages(n: number): string {
  return `${n} ${n === 1 ? 'paket' : n === 2 ? 'paketa' : n < 5 ? 'paketi' : 'paketov'}`;
}

export function StockPanel() {
  const { practiceId, role } = usePracticeContext();
  const isOwner = role === 'owner';
  const { rooms: allRooms } = useRooms();
  const rooms = useMemo(() => allRooms.filter((r) => !r.archived), [allRooms]);
  const myRoomId = useMyRoomId();
  // The room an opened package goes to: the user's own, else the first one.
  const defaultRoomId = (myRoomId && rooms.some((r) => r.id === myRoomId) ? myRoomId : rooms[0]?.id) ?? null;
  const [roomChoice, setRoomChoice] = useState<string | null>(null);
  const roomId = roomChoice ?? defaultRoomId;
  const stock = useMaterialStock();
  const materialSettings = useMaterialSettings();
  const warnDays = materialSettings.settings.warnDays;
  const mdrEnabled = materialSettings.settings.mdrEnabled;

  const [mode, setMode] = useState<Mode>('receive');
  const [count, setCount] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingScan | null>(null);
  const [confirmGroup, setConfirmGroup] = useState<string | null>(null);
  const scanRef = useRef<ScanFieldHandle>(null);

  const today = todayIso();
  const soonLimit = isoInDays(warnDays);
  const openItems = stock.items.filter((i) => i.status === 'open');
  const groups = useMemo(() => {
    const map = new Map<string, StockGroup>();
    for (const item of stock.items) {
      if (item.status !== 'in_stock') continue;
      const key = `${item.productId}|${item.lot ?? ''}|${item.expiryDate ?? ''}`;
      const g = map.get(key) ?? {
        key,
        productId: item.productId,
        productName: item.productName,
        trackMdr: item.trackMdr,
        singleUse: item.singleUse,
        lot: item.lot,
        expiryDate: item.expiryDate,
        items: [],
      };
      g.items.push(item);
      map.set(key, g);
    }
    return [...map.values()].sort(
      (a, b) =>
        a.productName.localeCompare(b.productName, 'sl') || (a.expiryDate ?? '9999').localeCompare(b.expiryDate ?? '9999')
    );
  }, [stock.items]);
  // FEFO: per product, the first group that hasn't expired is used first.
  const firstGroupByProduct = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of groups) if (!map.has(g.productId) && !(g.expiryDate && g.expiryDate < today)) map.set(g.productId, g.key);
    return map;
  }, [groups, today]);

  const live = stock.items;
  const expiredCount = live.filter((i) => i.expiryDate && i.expiryDate < today).length;
  const soonCount = live.filter((i) => i.expiryDate && i.expiryDate >= today && i.expiryDate <= soonLimit).length;

  function expiryClass(expiry: string | null): string {
    if (!expiry) return '';
    if (expiry < today) return 'font-semibold text-[var(--danger,#b3261e)]';
    if (expiry <= soonLimit) return 'font-semibold text-[#b26a00]';
    return '';
  }

  // A fresh choice for every package: back to the default after each one.
  function resetRoom() {
    setRoomChoice(null);
  }

  async function doReceive(product: MaterialProduct, scan: ParsedUdi) {
    const n = Math.max(1, Math.min(200, Number(count) || 1));
    const r = await receiveMaterial(practiceId, product, scan, n);
    if (r.error) {
      setError(r.error);
      return;
    }
    setCount('1');
    setNotice(`✓ Prevzeto: ${packages(n)} — ${product.name}${scan.lot ? `, LOT ${scan.lot}` : ''}${scan.expiry ? `, rok ${formatDateSl(scan.expiry)}` : ''}`);
  }

  async function doOpen(product: MaterialProduct, scan: ParsedUdi) {
    if (product.trackMdr && product.singleUse && mdrEnabled) {
      setError(`${product.name} je za enkratno uporabo — skenirajte ga na kartoteki pacienta (zavihek Materiali), ko ga uporabite.`);
      return;
    }
    const r = await openScannedPackage(practiceId, product, scan, roomId);
    if (r.error) {
      setError(r.error);
      return;
    }
    if (r.alreadyOpen) {
      setNotice(`Ta paket (${product.name}, LOT ${scan.lot ?? '—'}) je že odprt${rooms.length ? ` v ${roomName(rooms, roomId)}` : ''}.`);
      return;
    }
    const parts = [`✓ Odprt: ${product.name}${scan.lot ? `, LOT ${scan.lot}` : ''}${rooms.length ? ` — ${roomName(rooms, roomId)}` : ''}`];
    if (r.closed) parts.push('prejšnji odprti paket je označen kot porabljen');
    if (!r.wasReceived) parts.push('paket ni bil prevzet na zalogo — dodan zdaj');
    setNotice(parts.join('; '));
  }

  async function handleScan(text: string) {
    setNotice(null);
    setError(null);
    const scan = parseUdi(text);
    if (!scan) {
      setError('To ni koda UDI (GS1 ali HIBC). Skenirajte kodo na embalaži — običajno kvadratno DataMatrix ali črtno kodo z (01).');
      return;
    }
    setBusy(true);
    try {
      const product = await findMaterialProduct(scan.codeType, scan.productCode);
      const expired = isExpired(scan.expiry);
      if (mode === 'receive') {
        if (product && !expired) await doReceive(product, scan);
        else setPending({ scan, product, shorter: [] });
        return;
      }
      const shorter = product ? await findShorterShelfLife(product, scan.expiry) : [];
      // Several rooms: always ask where the package will be used.
      if (product && !expired && shorter.length === 0 && rooms.length <= 1) await doOpen(product, scan);
      else setPending({ scan, product, shorter });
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
      if (mode === 'receive') await doReceive(ensured.product, pending.scan);
      else await doOpen(ensured.product, pending.scan);
      setPending(null);
      resetRoom();
    } finally {
      setBusy(false);
      stock.reload();
      scanRef.current?.focus();
    }
  }

  async function act(fn: () => Promise<{ error?: string; closed?: number }>, message: string) {
    setNotice(null);
    setBusy(true);
    const r = await fn();
    setBusy(false);
    setConfirmGroup(null);
    resetRoom();
    if (r.error) setError(r.error);
    else {
      setError(null);
      setNotice(r.closed ? `${message}; prejšnji odprti paket je označen kot porabljen` : message);
    }
    stock.reload();
  }

  const openByRoom = useMemo(() => {
    if (rooms.length === 0) return [{ id: null as string | null, items: openItems }];
    const perRoom = rooms.map((r) => ({ id: r.id as string | null, items: openItems.filter((i) => i.roomId === r.id) }));
    // Opened before rooms existed, or in a room archived since.
    const elsewhere = openItems.filter((i) => !rooms.some((r) => r.id === i.roomId));
    return elsewhere.length ? [...perRoom, { id: null, items: elsewhere }] : perRoom;
  }, [rooms, openItems]);

  return (
    <div className="flex flex-col gap-5">
      {(expiredCount > 0 || soonCount > 0) && (
        <div className="flex flex-col gap-1 rounded border border-[#d99a00] bg-[#fff6e0] px-3 py-2 text-sm">
          {expiredCount > 0 && (
            <p className="font-semibold text-[var(--danger,#b3261e)]">
              ⚠ {packages(expiredCount)} s preteklim rokom uporabe — ne uporabljajte jih, označite jih kot zavržene.
            </p>
          )}
          {soonCount > 0 && (
            <p className="text-[#7a4f00]">
              {packages(soonCount)} s rokom uporabe v naslednjih {warnDays} dneh (označeno oranžno spodaj).
            </p>
          )}
        </div>
      )}

      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {(
            [
              ['receive', 'Prevzem nove dobave'],
              ['open', 'Odpiranje paketa'],
            ] as [Mode, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setMode(key);
                setPending(null);
                setNotice(null);
                setError(null);
                scanRef.current?.focus();
              }}
              className={`rounded-full px-3 py-1.5 text-sm ${
                mode === key ? 'bg-[var(--accent,#2e6e62)] font-semibold text-white' : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="text-xs text-[var(--ink-soft,#45524f)]">
          {mode === 'receive'
            ? 'Ob prihodu dobave skenirajte vsak paket. Za več enakih paketov (ista koda in LOT) vpišite število in skenirajte enega.'
            : `Ko odprete nov paket, ga skenirajte. Postane trenutni paket tega izdelka v ordinaciji, kjer bo uporabljen${
                rooms.length > 1 ? ' (izberete jo ob vsakem skeniranju — predlagana je vaša ordinacija iz Ekipe)' : ''
              }; prejšnji odprti paket istega izdelka v tej ordinaciji se označi kot porabljen. Zaloga je skupna za celo ambulanto.`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {mode === 'receive' && (
            <label className="flex items-center gap-1.5 text-xs text-[var(--ink-soft,#45524f)]">
              Število
              <input
                type="number"
                min={1}
                max={200}
                value={count}
                onChange={(e) => setCount(e.target.value)}
                className="w-16 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm"
              />
            </label>
          )}
          <ScanField
            ref={scanRef}
            autoFocus
            disabled={busy || !!pending}
            placeholder={mode === 'receive' ? 'Skenirajte paket iz dobave …' : 'Skenirajte odprti paket …'}
            onScan={(text) => void handleScan(text)}
          />
        </div>
        {error && <p className="text-xs text-[var(--danger,#b3261e)]">{error}</p>}
        {notice && <p className="text-xs text-[var(--accent,#2e6e62)]">{notice}</p>}
        {stock.error && <p className="text-xs text-[var(--danger,#b3261e)]">Zaloge ni mogoče naložiti: {stock.error}</p>}
        {pending && (
          <PendingScanCard
            pending={pending}
            busy={busy}
            confirmLabel={mode === 'receive' ? `Prevzemi (${packages(Math.max(1, Number(count) || 1))})` : 'Odpri'}
            mdrEnabled={mdrEnabled}
            room={mode === 'open' ? { rooms, value: roomId, onChange: setRoomChoice } : undefined}
            onConfirm={(name, flags) => void confirmPending(name, flags)}
            onCancel={() => {
              setPending(null);
              resetRoom();
              scanRef.current?.focus();
            }}
          />
        )}
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold text-[var(--ink,#1c2624)]">Odprti paketi</h2>
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {openByRoom.map((g) => (
            <div key={g.id ?? 'none'} className="rounded border border-[var(--line,#ccd6d4)] p-2">
              <h3 className="mb-1 text-sm font-semibold text-[var(--ink,#1c2624)]">
                {rooms.length ? (g.id ? roomName(rooms, g.id) : 'Brez ordinacije') : 'Ambulanta'}
              </h3>
              {g.items.length === 0 ? (
                <p className="text-xs italic text-[var(--muted,#6f7c79)]">Ni odprtih paketov.</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {g.items.map((i) => (
                    <li key={i.id} className="text-xs">
                      <div className="text-[var(--ink,#1c2624)]">
                        <strong>{i.productName}</strong> · LOT {i.lot ?? '—'}
                        {i.expiryDate && (
                          <>
                            {' '}
                            · rok <span className={expiryClass(i.expiryDate)}>{formatDateSl(i.expiryDate)}</span>
                          </>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 text-[var(--muted,#6f7c79)]">
                        odprl(a) {i.openedByName ?? '—'}, {i.openedAt ? formatDateSl(i.openedAt) : ''}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void act(() => setItemStatus(i.id, 'used_up'), `✓ ${i.productName} (LOT ${i.lot ?? '—'}) porabljen`)}
                          className="rounded border border-[var(--line,#ccd6d4)] px-1.5 py-0.5 text-[var(--ink,#1c2624)]"
                        >
                          Porabljen
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void act(() => setItemStatus(i.id, 'discarded'), `✓ ${i.productName} (LOT ${i.lot ?? '—'}) zavržen`)}
                          className="rounded border border-[var(--line,#ccd6d4)] px-1.5 py-0.5 text-[var(--danger,#b3261e)]"
                        >
                          Zavrzi
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="text-base font-semibold text-[var(--ink,#1c2624)]">Na zalogi ({packages(groups.reduce((n, g) => n + g.items.length, 0))})</h2>
        {groups.length === 0 ? (
          <p className="text-sm italic text-[var(--muted,#6f7c79)]">{stock.loading ? 'Nalagam …' : 'Zaloga je prazna. Ob prihodu dobave skenirajte pakete zgoraj.'}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--ink,#1c2624)] text-[var(--ink-soft,#45524f)]">
                  <th className="py-1.5 pr-3">Izdelek</th>
                  <th className="py-1.5 pr-3">LOT</th>
                  <th className="py-1.5 pr-3">Rok uporabe</th>
                  <th className="py-1.5 pr-3">Kosov</th>
                  <th className="py-1.5" />
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => {
                  const expired = !!g.expiryDate && g.expiryDate < today;
                  const first = firstGroupByProduct.get(g.productId) === g.key;
                  const hasEarlier = !expired && !first && firstGroupByProduct.has(g.productId);
                  const firstItem = g.items[0];
                  return (
                    <tr key={g.key} className="border-b border-[var(--line,#ccd6d4)] align-top text-[var(--ink,#1c2624)]">
                      <td className="py-1.5 pr-3">
                        {g.productName}
                        {g.trackMdr && mdrEnabled && <span className="ml-1 text-[10px] font-semibold text-[var(--accent,#2e6e62)]">MDR</span>}
                        {g.singleUse && g.trackMdr && mdrEnabled && <span className="ml-1 text-[var(--muted,#6f7c79)]">(enkratna uporaba)</span>}
                        {first && groups.filter((x) => x.productId === g.productId).length > 1 && (
                          <span className="ml-1.5 rounded bg-[#e3f1ec] px-1 py-0.5 text-[10px] font-semibold text-[var(--accent,#2e6e62)]">porabi najprej</span>
                        )}
                      </td>
                      <td className="py-1.5 pr-3 font-mono">{g.lot ?? '—'}</td>
                      <td className={`py-1.5 pr-3 whitespace-nowrap ${expiryClass(g.expiryDate)}`}>
                        {g.expiryDate ? formatDateSl(g.expiryDate) : '—'}
                        {expired && ' — potekel'}
                      </td>
                      <td className="py-1.5 pr-3">{g.items.length}</td>
                      <td className="py-1.5 text-right">
                        {confirmGroup === g.key ? (
                          <span className="flex flex-wrap justify-end gap-1.5">
                            {hasEarlier && <span className="text-[#7a4f00]">Na zalogi je paket s krajšim rokom.</span>}
                            <RoomPicker rooms={rooms} value={roomId} onChange={setRoomChoice} label="Odpri v:" />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void act(() => openStockItem(firstItem.id, roomId), `✓ Odprt: ${g.productName}, LOT ${g.lot ?? '—'}`)}
                              className={`rounded px-2 py-0.5 font-semibold text-white ${hasEarlier ? 'bg-[#b26a00]' : 'bg-[var(--accent,#2e6e62)]'}`}
                            >
                              {hasEarlier ? 'Vseeno odpri' : 'Odpri'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setConfirmGroup(null);
                                resetRoom();
                              }}
                              className="rounded border border-[var(--line,#ccd6d4)] px-2 py-0.5"
                            >
                              Prekliči
                            </button>
                          </span>
                        ) : (
                          <span className="flex flex-wrap justify-end gap-1.5">
                            {!(g.singleUse && g.trackMdr && mdrEnabled) && !expired && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                  hasEarlier || rooms.length > 1
                                    ? setConfirmGroup(g.key)
                                    : void act(() => openStockItem(firstItem.id, roomId), `✓ Odprt: ${g.productName}, LOT ${g.lot ?? '—'}`)
                                }
                                className="rounded border border-[var(--line,#ccd6d4)] px-2 py-0.5"
                              >
                                Odpri
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void act(() => setItemStatus(firstItem.id, 'discarded'), `✓ Zavržen en paket: ${g.productName}, LOT ${g.lot ?? '—'}`)}
                              className="rounded border border-[var(--line,#ccd6d4)] px-2 py-0.5 text-[var(--danger,#b3261e)]"
                            >
                              Zavrzi 1
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void act(() => deleteStockItem(firstItem.id), `✓ Izbrisan en paket (napačen prevzem): ${g.productName}`)}
                              className="rounded border border-[var(--line,#ccd6d4)] px-2 py-0.5"
                              title="Paket je bil prevzet po pomoti"
                            >
                              Izbriši 1
                            </button>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ExpirySettings isOwner={isOwner} settings={materialSettings} />
    </div>
  );
}

function ExpirySettings({ isOwner, settings: hook }: { isOwner: boolean; settings: ReturnType<typeof useMaterialSettings> }) {
  const [draft, setDraft] = useState<{ mdrEnabled: boolean; warnDays: string; emailEnabled: boolean; emailTo: string } | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const current = draft ?? {
    mdrEnabled: hook.settings.mdrEnabled,
    warnDays: String(hook.settings.warnDays),
    emailEnabled: hook.settings.emailEnabled,
    emailTo: hook.settings.emailTo ?? '',
  };

  async function save() {
    const days = Number(current.warnDays);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      setMessage({ text: 'Število dni mora biti med 1 in 365.', error: true });
      return;
    }
    setBusy(true);
    const r = await hook.save({ mdrEnabled: current.mdrEnabled, warnDays: days, emailEnabled: current.emailEnabled, emailTo: current.emailTo.trim() || null });
    setBusy(false);
    if (r.error) setMessage({ text: r.error.includes('email_to') ? 'Vpišite veljaven e-poštni naslov.' : r.error, error: true });
    else {
      setDraft(null);
      setMessage({ text: '✓ Shranjeno.', error: false });
    }
  }

  return (
    <section className="flex flex-col gap-2 border-t border-[var(--line,#ccd6d4)] pt-4">
      <h2 className="text-base font-semibold text-[var(--ink,#1c2624)]">Nastavitve</h2>
      <label className="flex items-start gap-2 text-sm text-[var(--ink,#1c2624)]">
        <input
          type="checkbox"
          className="mt-1"
          disabled={!isOwner}
          checked={current.mdrEnabled}
          onChange={(e) => setDraft({ ...current, mdrEnabled: e.target.checked })}
        />
        <span>
          <strong>Sledenje podatkom MDR</strong> — beleženje materialov pri pacientih (LOT, SN, zob), odpoklic, materiali na računu in izpisu karte.
          <span className="block text-xs text-[var(--ink-soft,#45524f)]">
            Izklopljeno: zaloga, opozorila FEFO in roki uporabe delujejo naprej, pri pacientih pa se nič ne beleži. Ali se sledi posameznemu izdelku,
            določite ob prvem skeniranju ali v Izdelki.
          </span>
        </span>
      </label>
      <h3 className="mt-2 text-sm font-semibold text-[var(--ink,#1c2624)]">Obvestila o roku uporabe</h3>
      <p className="text-xs text-[var(--ink-soft,#45524f)]">
        Vsak dan ob 7.00 pošljemo e-pošto, ko paket na zalogi ali v uporabi vstopi v opozorilno obdobje in ko mu rok poteče — vsak paket le enkrat na
        stopnjo. Na tej strani so opozorila vedno označena.
      </p>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Opozori dni pred iztekom
          <input
            type="number"
            min={1}
            max={365}
            disabled={!isOwner}
            value={current.warnDays}
            onChange={(e) => setDraft({ ...current, warnDays: e.target.value })}
            className="w-24 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm"
          />
        </label>
        <label className="flex items-center gap-2 pb-2 text-xs text-[var(--ink-soft,#45524f)]">
          <input
            type="checkbox"
            disabled={!isOwner}
            checked={current.emailEnabled}
            onChange={(e) => setDraft({ ...current, emailEnabled: e.target.checked })}
          />
          Pošlji e-pošto
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Prejemnik (prazno = naslov za odgovore z strani E-pošta)
          <input
            type="email"
            disabled={!isOwner}
            value={current.emailTo}
            onChange={(e) => setDraft({ ...current, emailTo: e.target.value })}
            className="w-72 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm"
          />
        </label>
        {isOwner && (
          <button
            type="button"
            disabled={busy || !draft}
            onClick={() => void save()}
            className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
          >
            Shrani
          </button>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const r = await sendMaterialExpiryNow();
            setBusy(false);
            setMessage(r.error ? { text: r.error, error: true } : { text: r.message ?? '', error: !r.sent });
          }}
          className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm"
        >
          Pošlji obvestilo zdaj
        </button>
      </div>
      {!isOwner && <p className="text-xs text-[var(--muted,#6f7c79)]">Nastavitve lahko spremeni lastnik ordinacije.</p>}
      {message && <p className={`text-xs ${message.error ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}`}>{message.text}</p>}
    </section>
  );
}
