import { useEffect, useState } from 'react';
import type { Issuer } from '../../hooks/useIssuers';
import { useRooms } from '../../hooks/useRooms';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { supabase } from '../../lib/supabase';
import {
  DOCUMENT_KIND_LABELS,
  WRITEOFF_REASON_LABELS,
  createStockDocument,
  dateSl,
  deleteStockDraft,
  formatNumber,
  formatQty,
  loadStockPackages,
  parseDecimal,
  postStockDocument,
  saveStockDraft,
  todayLjubljana,
  useSuppliers,
  type Article,
  type DocumentLine,
  type OutflowKind,
  type StockPackage,
  type Warehouse,
  type WriteoffReason,
} from '../../hooks/useWarehouse';
import { FIELD_INPUT, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// Zaloga → "Odpiši" (Gregor, 2026-11-26: the document route was too many
// steps for one toothbrush). One small window for one article: Odpis /
// Vračilo / Poraba, quantity (or the packages of a UDI article), reason /
// supplier / ordinacija — "Potrdi" creates, numbers and confirms the same
// stock document Dokumenti would (migration 071) in one go, so Dnevnik,
// Storniraj and Sledljivost work as usual.

export function QuickOutflowDialog({
  article,
  issuer,
  warehouses,
  defaultWarehouseId,
  onDone,
  onClose,
}: {
  article: Article;
  issuer: Issuer;
  /** The issuer's active warehouses. */
  warehouses: Warehouse[];
  /** The warehouse chosen on Zaloga, if any. */
  defaultWarehouseId: string | null;
  onDone: (text: string) => void;
  onClose: () => void;
}) {
  const { practiceId } = usePracticeContext();
  const { rooms } = useRooms();
  const suppliersHook = useSuppliers();
  const packaged = !!article.productCode;
  const [kind, setKind] = useState<OutflowKind>('writeoff');
  const [balances, setBalances] = useState<Map<string, { quantity: number; value: number }> | null>(null);
  const [warehouseId, setWarehouseId] = useState<string | null>(defaultWarehouseId);
  const [qtyText, setQtyText] = useState('1');
  const [packages, setPackages] = useState<StockPackage[]>([]);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState<WriteoffReason | null>(null);
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [roomId, setRoomId] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Stock of this article per warehouse; without a chosen one, the first that has it.
  useEffect(() => {
    let cancelled = false;
    void supabase
      .from('stock_balances')
      .select('warehouse_id, quantity, value')
      .eq('article_id', article.id)
      .then(({ data }) => {
        if (cancelled) return;
        const map = new Map(
          ((data ?? []) as { warehouse_id: string; quantity: number; value: number }[]).map((b) => [
            b.warehouse_id,
            { quantity: Number(b.quantity), value: Number(b.value) },
          ]),
        );
        setBalances(map);
        setWarehouseId((current) => current ?? warehouses.find((w) => (map.get(w.id)?.quantity ?? 0) > 0)?.id ?? warehouses[0]?.id ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [article.id, warehouses]);

  useEffect(() => {
    if (!packaged || !warehouseId) return;
    let cancelled = false;
    void loadStockPackages(article.id, warehouseId).then((list) => {
      if (cancelled) return;
      setPackages(list);
      setTicked(new Set(list.slice(0, 1).map((p) => p.id)));
    });
    return () => {
      cancelled = true;
    };
  }, [packaged, article.id, warehouseId]);

  const balance = warehouseId ? balances?.get(warehouseId) : undefined;
  const onHand = balance?.quantity ?? 0;
  const quantity = packaged ? ticked.size : (parseDecimal(qtyText) ?? 0);
  const estimate = balance && balance.quantity > 0 ? Math.round((quantity * balance.value * 100) / balance.quantity) / 100 : null;
  const kinds: OutflowKind[] = packaged ? ['writeoff', 'return'] : ['writeoff', 'return', 'issue'];

  async function submit() {
    if (!warehouseId) return setError('Izdajatelj nima skladišča.');
    if (quantity <= 0) return setError(packaged ? 'Označite vsaj en paket.' : 'Vnesite količino.');
    if (quantity > onHand) return setError(`Na zalogi je le ${formatQty(onHand)} ${article.unit}.`);
    if (kind === 'writeoff' && !reason) return setError('Izberite razlog.');
    if (kind === 'return' && !supplierId) return setError('Izberite dobavitelja.');
    if (kind === 'issue' && !roomId) return setError('Izberite ordinacijo.');
    setBusy(true);
    setError(null);
    const created = await createStockDocument(practiceId, issuer.id, warehouseId, kind);
    if (created.error || !created.id) {
      setBusy(false);
      return setError(created.error ?? 'Ni bilo mogoče shraniti.');
    }
    const base = {
      articleId: article.id,
      unitPrice: 0,
      discountPercent: 0,
      vatRate: 0,
      productionDate: null,
      rawCode: null,
      netAmount: null,
      lineNet: null,
      lineVat: null,
      lineCost: null,
    };
    const lines: DocumentLine[] = packaged
      ? packages
          .filter((p) => ticked.has(p.id))
          .map((p) => ({ ...base, key: p.id, quantity: 1, itemId: p.id, lot: p.lot, serial: p.serial, expiryDate: p.expiryDate }))
      : [{ ...base, key: 'q', quantity, itemId: null, lot: null, serial: null, expiryDate: null }];
    const saved = await saveStockDraft(
      created.id,
      {
        warehouseId,
        docDate: todayLjubljana(),
        supplierId: kind === 'return' ? supplierId : null,
        supplierDocNumber: '',
        supplierDocDate: '',
        deliveryNoteNumber: '',
        note,
        discountPercent: 0,
        extraCosts: 0,
        extraCostsVatRate: 22,
        vatAdjustment: 0,
        invoiceTotal: null,
        reason: kind === 'writeoff' ? reason : null,
        roomId: kind === 'issue' ? roomId : null,
      },
      lines,
    );
    const posted = saved.error ? { error: saved.error } : await postStockDocument(created.id);
    setBusy(false);
    if (posted.error || !('number' in posted)) {
      // Nothing half-done is left behind.
      await deleteStockDraft(created.id);
      return setError(posted.error ?? 'Ni bilo mogoče potrditi.');
    }
    onDone(`✓ ${DOCUMENT_KIND_LABELS[kind]} ${posted.number}: ${article.name}, ${formatQty(quantity)} ${article.unit}.`);
  }

  const label = 'flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-md bg-[var(--surface,#fff)] p-5 shadow-xl"
      >
        <div>
          <h2 className="text-lg font-semibold text-[var(--ink,#1c2624)]">{article.name}</h2>
          <p className="text-xs text-[var(--ink-soft,#45524f)]">
            {article.sku ? `Šifra ${article.sku} · ` : ''}na zalogi {balances ? formatQty(onHand) : '…'} {article.unit}
          </p>
        </div>

        <div className="flex gap-1.5">
          {kinds.map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setKind(k)}
              className={`rounded-full px-3 py-1.5 text-sm font-medium ${
                kind === k ? 'bg-[var(--accent,#2e6e62)] text-white' : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)]'
              }`}
            >
              {k === 'writeoff' ? 'Odpis' : k === 'return' ? 'Vračilo dobavitelju' : 'Poraba'}
            </button>
          ))}
        </div>

        {warehouses.length > 1 && (
          <label className={label}>
            Skladišče
            <select value={warehouseId ?? ''} onChange={(e) => setWarehouseId(e.target.value)} className={FIELD_INPUT}>
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name} — {formatQty(balances?.get(w.id)?.quantity ?? 0)}
                </option>
              ))}
            </select>
          </label>
        )}

        {packaged ? (
          <div className={label}>
            Paketi (najkrajši rok na vrhu)
            {packages.length === 0 ? (
              <span className="text-sm italic text-[var(--muted,#6f7c79)]">Ni paketov na zalogi.</span>
            ) : (
              <ul className="max-h-48 overflow-y-auto rounded border border-[var(--line,#ccd6d4)]">
                {packages.map((p) => (
                  <li key={p.id} className="border-b border-[var(--line,#ccd6d4)] last:border-b-0">
                    <label className="flex items-center gap-3 px-3 py-1.5 text-sm text-[var(--ink,#1c2624)]">
                      <input
                        type="checkbox"
                        checked={ticked.has(p.id)}
                        onChange={(e) =>
                          setTicked((set) => {
                            const next = new Set(set);
                            if (e.target.checked) next.add(p.id);
                            else next.delete(p.id);
                            return next;
                          })
                        }
                      />
                      LOT <span className="font-mono">{p.lot ?? '—'}</span>
                      <span className="text-[var(--ink-soft,#45524f)]">{p.expiryDate ? `rok ${dateSl(p.expiryDate)}` : ''}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <label className={label}>
            Količina ({article.unit})
            <input autoFocus value={qtyText} inputMode="decimal" onChange={(e) => setQtyText(e.target.value)} className={`${FIELD_INPUT} w-28`} />
          </label>
        )}

        {kind === 'writeoff' && (
          <div className={label}>
            Razlog
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(WRITEOFF_REASON_LABELS) as WriteoffReason[]).map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => setReason(r)}
                  className={`rounded-full px-2.5 py-1 text-xs ${
                    reason === r ? 'bg-[#C8D1D9] font-semibold text-[var(--ink,#1c2624)]' : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)]'
                  }`}
                >
                  {WRITEOFF_REASON_LABELS[r]}
                </button>
              ))}
            </div>
          </div>
        )}
        {kind === 'return' && (
          <label className={label}>
            Dobavitelj
            <select value={supplierId ?? ''} onChange={(e) => setSupplierId(e.target.value || null)} className={FIELD_INPUT}>
              <option value="">— izberite —</option>
              {suppliersHook.suppliers
                .filter((s) => !s.archived)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        {kind === 'issue' && (
          <label className={label}>
            Ordinacija
            <select value={roomId ?? ''} onChange={(e) => setRoomId(e.target.value || null)} className={FIELD_INPUT}>
              <option value="">— izberite —</option>
              {rooms
                .filter((r) => !r.archived)
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </select>
          </label>
        )}
        <label className={label}>
          Opomba (neobvezno)
          <input value={note} onChange={(e) => setNote(e.target.value)} className={FIELD_INPUT} />
        </label>

        {estimate != null && quantity > 0 && (
          <p className="text-xs text-[var(--ink-soft,#45524f)]">Gre z zaloge po povprečni nabavni ceni: {formatNumber(estimate)} €.</p>
        )}
        {error && <Notice error>{error}</Notice>}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
            Prekliči
          </button>
          <button type="button" disabled={busy || !balances} onClick={() => void submit()} className={PRIMARY_BUTTON}>
            {busy ? 'Shranjujem …' : kind === 'writeoff' ? 'Odpiši' : kind === 'return' ? 'Vrni dobavitelju' : 'Daj v porabo'}
          </button>
        </div>
      </div>
    </div>
  );
}
