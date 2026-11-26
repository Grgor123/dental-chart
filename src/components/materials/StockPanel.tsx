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
import { useAppNav } from '../../contexts/AppNavContext';
import { PendingScanCard, RoomPicker, ScanField, roomName, type NewProductFlags, type PendingScan, type ScanFieldHandle } from './ScanParts';

// Nastavitve → Materiali → Zaloga (MDR traceability, migration 063):
//   Prevzem    since migration 068 a delivery is received in Skladišče →
//              Dokumenti (supplier, prices, value); this screen links there.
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

interface ProductEntry {
  productId: string;
  name: string;
  trackMdr: boolean;
  singleUse: boolean;
  open: MaterialItem[];
  groups: StockGroup[];
}

function packages(n: number): string {
  return `${n} ${n === 1 ? 'paket' : n === 2 ? 'paketa' : n < 5 ? 'paketi' : 'paketov'}`;
}

export function StockPanel() {
  const { practiceId, role } = usePracticeContext();
  const { goWarehouse } = useAppNav();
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
      await doOpen(ensured.product, pending.scan);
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

  // One entry per product: its open packages (per ordinacija) and its stock by LOT.
  const products = useMemo(() => {
    const map = new Map<string, ProductEntry>();
    const entry = (i: MaterialItem) => {
      let e = map.get(i.productId);
      if (!e) {
        e = { productId: i.productId, name: i.productName, trackMdr: i.trackMdr, singleUse: i.singleUse, open: [], groups: [] };
        map.set(i.productId, e);
      }
      return e;
    };
    for (const i of openItems) entry(i).open.push(i);
    for (const g of groups) entry(g.items[0]).groups.push(g);
    return [...map.values()].sort((x, y) => x.name.localeCompare(y.name, 'sl'));
  }, [openItems, groups]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [productFilter, setProductFilter] = useState('');
  const shownProducts = products.filter((p) => !productFilter.trim() || p.name.toLowerCase().includes(productFilter.trim().toLowerCase()));

  function toggle(productId: string) {
    setExpanded((set) => {
      const next = new Set(set);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });
  }

  /** The rooms an open package can be in, stacked: every ordinacija, plus "elsewhere" when needed. */
  function roomRows(open: MaterialItem[]): { id: string | null; label: string; items: MaterialItem[] }[] {
    if (rooms.length === 0) return [{ id: null, label: 'Ambulanta', items: open }];
    const rows = rooms.map((r) => ({ id: r.id as string | null, label: r.name, items: open.filter((i) => i.roomId === r.id) }));
    // Opened before rooms existed, or in a room archived since.
    const elsewhere = open.filter((i) => !rooms.some((r) => r.id === i.roomId));
    return elsewhere.length ? [...rows, { id: null, label: 'Brez ordinacije', items: elsewhere }] : rows;
  }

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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--ink,#1c2624)]">Odpiranje paketa</h2>
          {goWarehouse && (
            <button
              type="button"
              onClick={goWarehouse}
              className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]"
            >
              Prevzem nove dobave → Skladišče
            </button>
          )}
        </div>
        <p className="text-xs text-[var(--ink-soft,#45524f)]">
          {`Ko odprete nov paket, ga skenirajte. Postane trenutni paket tega izdelka v ordinaciji, kjer bo uporabljen${
            rooms.length > 1 ? ' (izberete jo ob vsakem skeniranju — predlagana je vaša ordinacija iz Ekipe)' : ''
          }; prejšnji odprti paket istega izdelka v tej ordinaciji se označi kot porabljen, z zaloge v skladišču pa gre en paket. Dostave prevzemate v Skladišče → Dokumenti (dobavitelj, cene, vrednost zaloge).`}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <ScanField
            ref={scanRef}
            autoFocus
            disabled={busy || !!pending}
            placeholder="Skenirajte odprti paket …"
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
            confirmLabel="Odpri"
            mdrEnabled={mdrEnabled}
            room={{ rooms, value: roomId, onChange: setRoomChoice }}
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--ink,#1c2624)]">
            Izdelki ({products.length}) · na zalogi {packages(groups.reduce((n, g) => n + g.items.length, 0))} · odprtih {openItems.length}
          </h2>
          <div className="flex items-center gap-2">
            <input
              value={productFilter}
              onChange={(e) => setProductFilter(e.target.value)}
              placeholder="Išči izdelek …"
              className="w-48 rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-xs"
            />
            <button
              type="button"
              onClick={() => setExpanded(expanded.size ? new Set() : new Set(products.map((p) => p.productId)))}
              className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-xs"
            >
              {expanded.size ? 'Skrči vse' : 'Razširi vse'}
            </button>
          </div>
        </div>
        {products.length === 0 ? (
          <p className="text-sm italic text-[var(--muted,#6f7c79)]">
            {stock.loading ? 'Nalagam …' : 'Zaloga je prazna. Dostavo prevzemite v Skladišče → Dokumenti.'}
          </p>
        ) : (
          <ul className="flex flex-col rounded border border-[var(--line,#ccd6d4)]">
            {shownProducts.map((p) => {
              const isOpen = expanded.has(p.productId);
              const inStock = p.groups.reduce((n, g) => n + g.items.length, 0);
              const expiries = [...p.open.map((i) => i.expiryDate), ...p.groups.map((g) => g.expiryDate)].filter((d): d is string => !!d).sort();
              const nearest = expiries[0] ?? null;
              const openRooms = roomRows(p.open).filter((r) => r.items.length > 0).length;
              return (
                <li key={p.productId} className="border-b border-[var(--line,#ccd6d4)] last:border-b-0">
                  <button
                    type="button"
                    onClick={() => toggle(p.productId)}
                    aria-expanded={isOpen}
                    className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-left text-sm hover:bg-[#f6f8f7]"
                  >
                    <span className="w-4 text-[var(--muted,#6f7c79)]">{isOpen ? '▾' : '▸'}</span>
                    <span className="min-w-[220px] flex-1 font-semibold text-[var(--ink,#1c2624)]">
                      {p.name}
                      {p.trackMdr && mdrEnabled && <span className="ml-1.5 text-[10px] font-semibold text-[var(--accent,#2e6e62)]">MDR</span>}
                      {p.singleUse && p.trackMdr && mdrEnabled && (
                        <span className="ml-1 text-xs font-normal text-[var(--muted,#6f7c79)]">(enkratna uporaba)</span>
                      )}
                    </span>
                    <span className="text-xs text-[var(--ink-soft,#45524f)]">
                      Odprto: {openRooms ? `${openRooms} ${rooms.length ? (openRooms === 1 ? 'ordinacija' : 'ordinaciji') : ''}`.trim() : '—'}
                    </span>
                    <span className="text-xs text-[var(--ink-soft,#45524f)]">Na zalogi: {inStock ? packages(inStock) : '—'}</span>
                    <span className={`text-xs ${expiryClass(nearest)}`}>{nearest ? `najkrajši rok ${formatDateSl(nearest)}` : ''}</span>
                  </button>
                  {isOpen && (
                    <div className="flex flex-col gap-3 bg-[#f9fbfa] px-3 pb-3 pl-10 pt-1">
                      <div className="flex flex-col gap-1">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-soft,#45524f)]">Odprti paketi</h3>
                        {roomRows(p.open).map((r) => (
                          <div
                            key={r.id ?? 'none'}
                            className="flex flex-wrap items-start gap-3 border-t border-[var(--line,#ccd6d4)] py-1.5 text-xs first:border-t-0"
                          >
                            <span className="w-40 shrink-0 font-semibold text-[var(--ink,#1c2624)]">{r.label}</span>
                            {r.items.length === 0 ? (
                              <span className="italic text-[var(--muted,#6f7c79)]">ni odprtega paketa</span>
                            ) : (
                              <div className="flex flex-col gap-1">
                                {r.items.map((i) => (
                                  <div key={i.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                    <span>
                                      LOT <span className="font-mono">{i.lot ?? '—'}</span>
                                    </span>
                                    <span>
                                      rok <span className={expiryClass(i.expiryDate)}>{i.expiryDate ? formatDateSl(i.expiryDate) : '—'}</span>
                                    </span>
                                    <span className="text-[var(--muted,#6f7c79)]">
                                      odprl(a) {i.openedByName ?? '—'}, {i.openedAt ? formatDateSl(i.openedAt) : ''}
                                    </span>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        void act(() => setItemStatus(i.id, 'used_up'), `✓ ${i.productName} (LOT ${i.lot ?? '—'}) porabljen`)
                                      }
                                      className="rounded border border-[var(--line,#ccd6d4)] bg-white px-1.5 py-0.5 text-[var(--ink,#1c2624)]"
                                    >
                                      Porabljen
                                    </button>
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() =>
                                        void act(() => setItemStatus(i.id, 'discarded'), `✓ ${i.productName} (LOT ${i.lot ?? '—'}) zavržen`)
                                      }
                                      className="rounded border border-[var(--line,#ccd6d4)] bg-white px-1.5 py-0.5 text-[var(--danger,#b3261e)]"
                                    >
                                      Zavrzi
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                      <div className="flex flex-col gap-1">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-soft,#45524f)]">Na zalogi</h3>
                        {p.groups.length === 0 ? (
                          <p className="text-xs italic text-[var(--muted,#6f7c79)]">Ni paketov na zalogi.</p>
                        ) : (
                          <table className="w-full text-left text-xs">
                            <thead>
                              <tr className="text-[var(--ink-soft,#45524f)]">
                                <th className="py-1 pr-3 font-normal">LOT</th>
                                <th className="py-1 pr-3 font-normal">Rok uporabe</th>
                                <th className="py-1 pr-3 font-normal">Kosov</th>
                                <th className="py-1" />
                              </tr>
                            </thead>
                            <tbody>
                              {p.groups.map((g) => {
                                const expired = !!g.expiryDate && g.expiryDate < today;
                                const first = firstGroupByProduct.get(g.productId) === g.key;
                                const hasEarlier = !expired && !first && firstGroupByProduct.has(g.productId);
                                const firstItem = g.items[0];
                                return (
                                  <tr key={g.key} className="border-t border-[var(--line,#ccd6d4)] align-top text-[var(--ink,#1c2624)]">
                                    <td className="py-1.5 pr-3 font-mono">
                                      {g.lot ?? '—'}
                                      {first && p.groups.length > 1 && (
                                        <span className="ml-1.5 rounded bg-[#e3f1ec] px-1 py-0.5 font-sans text-[10px] font-semibold text-[var(--accent,#2e6e62)]">
                                          porabi najprej
                                        </span>
                                      )}
                                    </td>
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
                                            onClick={() =>
                                              void act(() => openStockItem(firstItem.id, roomId), `✓ Odprt: ${g.productName}, LOT ${g.lot ?? '—'}`)
                                            }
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
                                                  : void act(
                                                      () => openStockItem(firstItem.id, roomId),
                                                      `✓ Odprt: ${g.productName}, LOT ${g.lot ?? '—'}`,
                                                    )
                                              }
                                              className="rounded border border-[var(--line,#ccd6d4)] px-2 py-0.5"
                                            >
                                              Odpri
                                            </button>
                                          )}
                                          <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() =>
                                              void act(
                                                () => setItemStatus(firstItem.id, 'discarded'),
                                                `✓ Zavržen en paket: ${g.productName}, LOT ${g.lot ?? '—'}`,
                                              )
                                            }
                                            className="rounded border border-[var(--line,#ccd6d4)] px-2 py-0.5 text-[var(--danger,#b3261e)]"
                                          >
                                            Zavrzi 1
                                          </button>
                                          {!firstItem.warehouseId && (
                                            <button
                                              type="button"
                                              disabled={busy}
                                              onClick={() =>
                                                void act(
                                                  () => deleteStockItem(firstItem.id),
                                                  `✓ Izbrisan en paket (napačen prevzem): ${g.productName}`,
                                                )
                                              }
                                              className="rounded border border-[var(--line,#ccd6d4)] px-2 py-0.5"
                                              title="Paket je bil prevzet po pomoti"
                                            >
                                              Izbriši 1
                                            </button>
                                          )}
                                        </span>
                                      )}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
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
