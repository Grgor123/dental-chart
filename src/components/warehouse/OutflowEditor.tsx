import { useEffect, useMemo, useState } from 'react';
import { parseUdi } from '../../lib/udi';
import { issuerLabel, type Issuer } from '../../hooks/useIssuers';
import { useRooms } from '../../hooks/useRooms';
import { supabase } from '../../lib/supabase';
import {
  DOCUMENT_KIND_LABELS,
  WRITEOFF_REASON_LABELS,
  cancelStockDocument,
  createStockDocument,
  dateSl,
  decimalText,
  deleteStockDraft,
  formatNumber,
  formatQty,
  loadStockDocument,
  loadStockPackages,
  parseDecimal,
  postStockDocument,
  saveStockDraft,
  findArticleByCode,
  findPackagedByOtherCode,
  scanUdiMessage,
  todayLjubljana,
  useArticles,
  type Article,
  type DocumentLine,
  type OutflowKind,
  type StockDocument,
  type StockPackage,
  type Warehouse,
  type WriteoffReason,
  type useSuppliers,
} from '../../hooks/useWarehouse';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { useAppNav } from '../../contexts/AppNavContext';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ArticleEntry } from './ReceiptEditor';
import { FIELD_INPUT, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// Skladišče phase 3 (migration 071): documents that take stock out — Odpis
// (with a reason), Vračilo dobavitelju (to a supplier) and Poraba (quantity
// consumables into an ordinacija). Everything leaves at the average purchase
// price and never below zero. A packaged (UDI) article names its exact
// package: scan it, or pick from the packages in stock (shortest expiry
// first); posting marks it discarded / returned. Like a receipt, a new
// document is saved only with "Shrani osnutek" / "Potrdi".

interface EditLine {
  key: string;
  articleId: string;
  itemId: string | null;
  qtyText: string;
  lot: string | null;
  serial: string | null;
  expiryDate: string | null;
  lineCost: number | null;
}

interface Header {
  warehouseId: string;
  docDate: string;
  supplierId: string | null;
  supplierDocNumber: string;
  note: string;
  reason: WriteoffReason | null;
  roomId: string | null;
}

const INTRO: Record<OutflowKind, string> = {
  writeoff: 'Blago, ki se je poškodovalo, mu je potekel rok, se je izgubilo ali je bilo podarjeno. Gre z zaloge po povprečni nabavni ceni.',
  return: 'Blago, ki ga vračate dobavitelju. Gre z zaloge po povprečni nabavni ceni; vrnjeni paketi ostanejo vidni v sledljivosti.',
  issue: 'Potrošni material, ki se vodi po količini (rokavice, vata …), vzet v porabo v ordinaciji. Pakete z UDI kodo vzamete v porabo z odpiranjem.',
};

let keyCounter = 0;
const newKey = () => `n${Date.now()}-${(keyCounter += 1)}`;

function toEdit(l: DocumentLine): EditLine {
  return {
    key: l.key,
    articleId: l.articleId,
    itemId: l.itemId,
    qtyText: decimalText(l.quantity),
    lot: l.lot,
    serial: l.serial,
    expiryDate: l.expiryDate,
    lineCost: l.lineCost,
  };
}

export function OutflowEditor({
  documentId: initialId,
  kind: newKind,
  newWarehouseId,
  issuer,
  warehouses,
  suppliersHook,
  onClose,
}: {
  /** null = a new document, created on the first save. */
  documentId: string | null;
  /** The kind of a new document. */
  kind: OutflowKind;
  newWarehouseId: string;
  issuer: Issuer;
  warehouses: Warehouse[];
  suppliersHook: ReturnType<typeof useSuppliers>;
  onClose: () => void;
}) {
  const articlesHook = useArticles();
  const { rooms } = useRooms();
  const { practiceId } = usePracticeContext();
  const { setLeaveGuard } = useAppNav();
  const [documentId, setDocumentId] = useState<string | null>(initialId);
  const [doc, setDoc] = useState<StockDocument | null>(null);
  const [header, setHeader] = useState<Header | null>(null);
  const [lines, setLines] = useState<EditLine[]>([]);
  const [dirty, setDirty] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'post' | 'delete' | 'cancel' | 'leave' | null>(null);
  const [picking, setPicking] = useState<{ article: Article; packages: StockPackage[] } | null>(null);
  // Stock in the document's warehouse: quantity and value per article.
  const [balances, setBalances] = useState<Map<string, { quantity: number; value: number }>>(new Map());

  const kind: OutflowKind = (doc?.kind as OutflowKind | undefined) ?? newKind;
  const editable = doc?.status === 'draft';
  const posted = !!doc && doc.status !== 'draft';
  const articleById = useMemo(() => new Map(articlesHook.articles.map((a) => [a.id, a])), [articlesHook.articles]);
  const issuerArticles = useMemo(
    () => articlesHook.articles.filter((a) => a.issuerId === issuer.id && !a.archived && (kind !== 'issue' || !a.productCode)),
    [articlesHook.articles, issuer.id, kind],
  );

  function applyLoaded(document: StockDocument, loaded: DocumentLine[]) {
    setDoc(document);
    setHeader({
      warehouseId: document.warehouseId,
      docDate: document.docDate,
      supplierId: document.supplierId,
      supplierDocNumber: document.supplierDocNumber ?? '',
      note: document.note ?? '',
      reason: document.reason,
      roomId: document.roomId,
    });
    setLines(loaded.map(toEdit));
  }

  useEffect(() => {
    if (!initialId) {
      setDoc({
        id: '',
        issuerId: issuer.id,
        warehouseId: newWarehouseId,
        kind: newKind,
        status: 'draft',
        number: null,
        docDate: todayLjubljana(),
        supplierId: null,
        supplierName: null,
        supplierDocNumber: null,
        supplierDocDate: null,
        deliveryNoteNumber: null,
        deliveryNoteScan: null,
        note: null,
        reason: null,
        roomId: null,
        discountPercent: 0,
        extraCosts: 0,
        extraCostsVatRate: 22,
        vatAdjustment: 0,
        invoiceTotal: null,
        totalNet: null,
        totalVat: null,
        totalCost: null,
        totalExtra: null,
        totalExtraVat: null,
        createdAt: new Date().toISOString(),
        createdByName: null,
        postedAt: null,
        postedByName: null,
        cancelledAt: null,
        cancelledByName: null,
      });
      setHeader({ warehouseId: newWarehouseId, docDate: todayLjubljana(), supplierId: null, supplierDocNumber: '', note: '', reason: null, roomId: null });
      return;
    }
    let cancelled = false;
    void loadStockDocument(initialId).then((r) => {
      if (cancelled) return;
      if (r.error || !r.document) setLoadError(r.error ?? 'Dokumenta ni mogoče naložiti.');
      else applyLoaded(r.document, r.lines ?? []);
    });
    return () => {
      cancelled = true;
    };
    // Loaded once; a new document gets its id from its first save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const warehouseId = header?.warehouseId ?? null;
  useEffect(() => {
    if (!warehouseId) return;
    let cancelled = false;
    void supabase
      .from('stock_balances')
      .select('article_id, quantity, value')
      .eq('warehouse_id', warehouseId)
      .then(({ data }) => {
        if (cancelled) return;
        setBalances(
          new Map(((data ?? []) as { article_id: string; quantity: number; value: number }[]).map((b) => [b.article_id, { quantity: Number(b.quantity), value: Number(b.value) }])),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [warehouseId, doc?.status]);

  useEffect(() => {
    setLeaveGuard?.(dirty ? () => true : null);
    return () => setLeaveGuard?.(null);
  }, [dirty, setLeaveGuard]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  function patchHeader(patch: Partial<Header>) {
    setHeader((h) => (h ? { ...h, ...patch } : h));
    setDirty(true);
  }

  function addPackages(article: Article, packages: StockPackage[]) {
    const fresh = packages.filter((p) => !lines.some((l) => l.itemId === p.id));
    if (!fresh.length) {
      setMessage({ text: `Ta paket je že na dokumentu.`, error: true });
      return;
    }
    setLines((list) => [
      ...list,
      ...fresh.map((p) => ({
        key: newKey(),
        articleId: article.id,
        itemId: p.id,
        qtyText: '1',
        lot: p.lot,
        serial: p.serial,
        expiryDate: p.expiryDate,
        lineCost: null,
      })),
    ]);
    setDirty(true);
    setMessage({
      text: `✓ Dodano: ${article.name} — ${fresh.length === 1 ? `LOT ${fresh[0].lot ?? '—'}${fresh[0].expiryDate ? `, rok ${dateSl(fresh[0].expiryDate)}` : ''}` : `${fresh.length} paketov`}`,
      error: false,
    });
  }

  /** A quantity article: a line, or one more. A packaged one: pick the package(s). */
  async function addArticle(article: Article) {
    if (article.issuerId !== issuer.id) {
      setMessage({ text: `»${article.name}« pripada drugemu izdajatelju.`, error: true });
      return;
    }
    if (article.productCode) {
      if (kind === 'issue') {
        setMessage({ text: `»${article.name}« se vodi po paketih — v porabo ga vzamete z odpiranjem (Materiali → Zaloga).`, error: true });
        return;
      }
      if (!header) return;
      const packages = (await loadStockPackages(article.id, header.warehouseId)).filter((p) => !lines.some((l) => l.itemId === p.id));
      if (!packages.length) {
        setMessage({ text: `»${article.name}« nima paketov na zalogi v tem skladišču.`, error: true });
        return;
      }
      setPicking({ article, packages });
      return;
    }
    const same = lines.find((l) => l.articleId === article.id);
    if (same) {
      const qty = (parseDecimal(same.qtyText) ?? 0) + 1;
      setLines((list) => list.map((l) => (l.key === same.key ? { ...l, qtyText: decimalText(qty) } : l)));
      setMessage({ text: `✓ ${article.name}: količina ${formatQty(qty)}`, error: false });
    } else {
      setLines((list) => [
        ...list,
        { key: newKey(), articleId: article.id, itemId: null, qtyText: '1', lot: null, serial: null, expiryDate: null, lineCost: null },
      ]);
      setMessage({ text: `✓ Dodano: ${article.name}`, error: false });
    }
    setDirty(true);
  }

  /** A scanned package finds its own package in stock (LOT / SN); an EAN its article. */
  function handleCode(text: string): boolean {
    const scan = parseUdi(text);
    if (scan) {
      const byQuantity = findArticleByCode(articlesHook.articles, text);
      if (byQuantity) {
        void addArticle(byQuantity);
        return true;
      }
      const article = articlesHook.articles.find((a) => a.codeType === scan.codeType && a.productCode === scan.productCode);
      if (!article) {
        const byOtherCode = findPackagedByOtherCode(articlesHook.articles, text);
        setMessage({ text: byOtherCode ? scanUdiMessage(byOtherCode) : 'Tega izdelka ni med artikli.', error: true });
        return true;
      }
      if (!header) return true;
      if (kind === 'issue') {
        void addArticle(article);
        return true;
      }
      void loadStockPackages(article.id, header.warehouseId).then((packages) => {
        const match = packages.find(
          (p) =>
            !lines.some((l) => l.itemId === p.id) &&
            (!scan.lot || p.lot === scan.lot) &&
            (!scan.serial || p.serial === scan.serial) &&
            (!scan.expiry || p.expiryDate === scan.expiry),
        );
        if (match) addPackages(article, [match]);
        else setMessage({ text: `Paketa ${article.name}${scan.lot ? ` z LOT ${scan.lot}` : ''} ni na zalogi v tem skladišču (ali je že na dokumentu).`, error: true });
      });
      return true;
    }
    const digits = text.replace(/\s/g, '');
    if (/^\d{8,14}$/.test(digits)) {
      const article = findArticleByCode(issuerArticles, digits);
      const byOtherCode = article ? null : findPackagedByOtherCode(issuerArticles, digits);
      if (article) void addArticle(article);
      else if (byOtherCode && kind !== 'issue') setMessage({ text: scanUdiMessage(byOtherCode), error: true });
      else setMessage({ text: `Artikla s kodo EAN ${digits} ni med artikli tega izdajatelja.`, error: true });
      return true;
    }
    return false;
  }

  function onHand(articleId: string): number {
    return balances.get(articleId)?.quantity ?? 0;
  }

  /** What the line will take out, at the current average price (posted: what it took). */
  function lineValue(l: EditLine): number | null {
    if (posted) return l.lineCost;
    const b = balances.get(l.articleId);
    const qty = parseDecimal(l.qtyText) ?? 0;
    if (!b || b.quantity <= 0) return null;
    return Math.round((qty * b.value * 100) / b.quantity) / 100;
  }

  function validate(forPosting: boolean): string | null {
    if (!header) return 'Dokument ni naložen.';
    if (forPosting) {
      if (kind === 'return' && !header.supplierId) return 'Izberite dobavitelja, ki mu blago vračate.';
      if (kind === 'writeoff' && !header.reason) return 'Izberite razlog odpisa.';
      if (kind === 'issue' && !header.roomId) return 'Izberite ordinacijo.';
      if (lines.length === 0) return 'Dodajte vsaj en artikel.';
    }
    const totals = new Map<string, number>();
    for (const l of lines) {
      const a = articleById.get(l.articleId);
      const qty = parseDecimal(l.qtyText);
      if (qty === null || qty <= 0) return `${a?.name ?? 'Artikel'}: vnesite količino.`;
      totals.set(l.articleId, (totals.get(l.articleId) ?? 0) + qty);
    }
    if (forPosting) {
      for (const [articleId, qty] of totals) {
        if (qty > onHand(articleId)) {
          return `${articleById.get(articleId)?.name ?? 'Artikel'}: na zalogi je le ${formatQty(onHand(articleId))} — zmanjšajte količino.`;
        }
      }
    }
    return null;
  }

  function cleanLines(): DocumentLine[] {
    return lines.map((l) => ({
      key: l.key,
      articleId: l.articleId,
      quantity: l.itemId ? 1 : (parseDecimal(l.qtyText) ?? 0),
      unitPrice: 0,
      discountPercent: 0,
      vatRate: 0,
      lot: l.lot,
      serial: l.serial,
      expiryDate: l.expiryDate,
      productionDate: null,
      rawCode: null,
      itemId: l.itemId,
      netAmount: null,
      lineNet: null,
      lineVat: null,
      lineCost: null,
    }));
  }

  async function save(): Promise<string | null> {
    if (!header) return null;
    const problem = validate(false);
    if (problem) {
      setMessage({ text: problem, error: true });
      return null;
    }
    setBusy(true);
    let id = documentId;
    if (!id) {
      const created = await createStockDocument(practiceId, issuer.id, header.warehouseId, kind);
      if (created.error || !created.id) {
        setBusy(false);
        setMessage({ text: created.error ?? 'Dokumenta ni mogoče shraniti.', error: true });
        return null;
      }
      id = created.id;
      setDocumentId(id);
    }
    const r = await saveStockDraft(
      id,
      {
        warehouseId: header.warehouseId,
        docDate: header.docDate,
        supplierId: kind === 'return' ? header.supplierId : null,
        supplierDocNumber: kind === 'return' ? header.supplierDocNumber : '',
        supplierDocDate: '',
        deliveryNoteNumber: '',
        note: header.note,
        discountPercent: 0,
        extraCosts: 0,
        extraCostsVatRate: 22,
        vatAdjustment: 0,
        invoiceTotal: null,
        reason: kind === 'writeoff' ? header.reason : null,
        roomId: kind === 'issue' ? header.roomId : null,
      },
      cleanLines(),
    );
    setBusy(false);
    if (r.error) {
      setMessage({ text: r.error, error: true });
      return null;
    }
    setDirty(false);
    return id;
  }

  async function reloadDoc(id: string) {
    const reloaded = await loadStockDocument(id);
    if (reloaded.document) applyLoaded(reloaded.document, reloaded.lines ?? []);
  }

  async function post() {
    setConfirm(null);
    const problem = validate(true);
    if (problem) {
      setMessage({ text: problem, error: true });
      return;
    }
    const id = await save();
    if (!id) return;
    setBusy(true);
    const r = await postStockDocument(id);
    setBusy(false);
    if (r.error) {
      setMessage({ text: r.error, error: true });
      return;
    }
    await reloadDoc(id);
    setMessage({ text: `✓ ${DOCUMENT_KIND_LABELS[kind]} ${r.number} je potrjen — blago je šlo z zaloge.`, error: false });
  }

  async function cancelDoc() {
    setConfirm(null);
    if (!documentId) return;
    setBusy(true);
    const r = await cancelStockDocument(documentId);
    setBusy(false);
    if (r.error) {
      setMessage({ text: r.error, error: true });
      return;
    }
    await reloadDoc(documentId);
    setMessage({ text: '✓ Dokument je storniran — blago je spet na zalogi.', error: false });
  }

  async function removeDraft() {
    setConfirm(null);
    if (!documentId) {
      onClose();
      return;
    }
    setBusy(true);
    const r = await deleteStockDraft(documentId);
    setBusy(false);
    if (r.error) setMessage({ text: r.error, error: true });
    else {
      setDirty(false);
      onClose();
    }
  }

  if (loadError) return <Notice error>{loadError}</Notice>;
  if (!doc || !header) return <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>;

  const label = 'flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]';
  const readValue = 'text-sm text-[var(--ink,#1c2624)]';
  const activeWarehouses = warehouses.filter((w) => !w.archived || w.id === header.warehouseId);
  const supplier = suppliersHook.suppliers.find((s) => s.id === header.supplierId);
  const room = rooms.find((r) => r.id === header.roomId);
  const values = lines.map(lineValue);
  const total = posted ? (doc.totalCost ?? 0) : values.reduce<number>((s, v) => s + (v ?? 0), 0);
  const totalsByArticle = new Map<string, number>();
  for (const l of lines) totalsByArticle.set(l.articleId, (totalsByArticle.get(l.articleId) ?? 0) + (parseDecimal(l.qtyText) ?? 0));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={() => (dirty ? setConfirm('leave') : onClose())} className="text-sm text-[var(--accent,#2e6e62)] hover:underline">
          ← Nazaj na dokumente
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {editable ? (
            <>
              <button type="button" disabled={busy} onClick={() => setConfirm('delete')} className={`${SECONDARY_BUTTON} text-[var(--danger,#b3261e)]`}>
                {documentId ? 'Izbriši osnutek' : 'Zavrzi'}
              </button>
              <button
                type="button"
                disabled={busy || !dirty}
                onClick={async () => {
                  if (await save()) setMessage({ text: '✓ Osnutek shranjen.', error: false });
                }}
                className={SECONDARY_BUTTON}
              >
                Shrani osnutek
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const problem = validate(true);
                  if (problem) setMessage({ text: problem, error: true });
                  else setConfirm('post');
                }}
                className={PRIMARY_BUTTON}
              >
                Potrdi {DOCUMENT_KIND_LABELS[kind].toLowerCase()}
              </button>
            </>
          ) : (
            doc.status === 'posted' && (
              <button type="button" disabled={busy} onClick={() => setConfirm('cancel')} className={`${SECONDARY_BUTTON} text-[var(--danger,#b3261e)]`}>
                Storniraj
              </button>
            )
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="text-xl font-semibold text-[var(--ink,#1c2624)]">
          {DOCUMENT_KIND_LABELS[kind]} {doc.number ?? '— osnutek'}
        </h2>
        <span className="text-sm text-[var(--ink-soft,#45524f)]">{issuerLabel(issuer)}</span>
        {doc.status === 'cancelled' && (
          <span className="rounded bg-[var(--danger-bg,#fdecea)] px-2 py-0.5 text-xs font-semibold text-[var(--danger,#b3261e)]">
            Storniran {doc.cancelledAt ? dateSl(doc.cancelledAt.slice(0, 10)) : ''}
            {doc.cancelledByName ? ` · ${doc.cancelledByName}` : ''}
          </span>
        )}
      </div>
      {editable && <p className="max-w-3xl text-xs text-[var(--muted,#6f7c79)]">{INTRO[kind]}</p>}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kind === 'writeoff' && (
          <label className={label}>
            Razlog odpisa
            {editable ? (
              <select value={header.reason ?? ''} onChange={(e) => patchHeader({ reason: (e.target.value || null) as WriteoffReason | null })} className={FIELD_INPUT}>
                <option value="">— izberite —</option>
                {(Object.keys(WRITEOFF_REASON_LABELS) as WriteoffReason[]).map((r) => (
                  <option key={r} value={r}>
                    {WRITEOFF_REASON_LABELS[r]}
                  </option>
                ))}
              </select>
            ) : (
              <span className={readValue}>{header.reason ? WRITEOFF_REASON_LABELS[header.reason] : '—'}</span>
            )}
          </label>
        )}
        {kind === 'return' && (
          <>
            <label className={label}>
              Dobavitelj
              {editable ? (
                <select value={header.supplierId ?? ''} onChange={(e) => patchHeader({ supplierId: e.target.value || null })} className={FIELD_INPUT}>
                  <option value="">— izberite —</option>
                  {suppliersHook.suppliers
                    .filter((s) => !s.archived || s.id === header.supplierId)
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                </select>
              ) : (
                <span className={readValue}>{supplier?.name ?? doc.supplierName ?? '—'}</span>
              )}
            </label>
            <label className={label}>
              Št. dobropisa / vračilnice (neobvezno)
              {editable ? (
                <input value={header.supplierDocNumber} onChange={(e) => patchHeader({ supplierDocNumber: e.target.value })} className={FIELD_INPUT} />
              ) : (
                <span className={readValue}>{header.supplierDocNumber || '—'}</span>
              )}
            </label>
          </>
        )}
        {kind === 'issue' && (
          <label className={label}>
            Ordinacija
            {editable ? (
              <select value={header.roomId ?? ''} onChange={(e) => patchHeader({ roomId: e.target.value || null })} className={FIELD_INPUT}>
                <option value="">— izberite —</option>
                {rooms
                  .filter((r) => !r.archived || r.id === header.roomId)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
              </select>
            ) : (
              <span className={readValue}>{room?.name ?? '—'}</span>
            )}
            {editable && rooms.length === 0 && <span className="text-[var(--danger,#b3261e)]">Ni ordinacij — dodate jih v Nastavitve → Ekipa.</span>}
          </label>
        )}
        <label className={label}>
          Datum
          {editable ? (
            <input type="date" value={header.docDate} max={todayLjubljana()} onChange={(e) => e.target.value && patchHeader({ docDate: e.target.value })} className={FIELD_INPUT} />
          ) : (
            <span className={readValue}>{dateSl(header.docDate)}</span>
          )}
        </label>
        {activeWarehouses.length > 1 && (
          <label className={label}>
            Skladišče
            {editable && lines.length === 0 ? (
              <select value={header.warehouseId} onChange={(e) => patchHeader({ warehouseId: e.target.value })} className={FIELD_INPUT}>
                {activeWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className={readValue}>{warehouses.find((w) => w.id === header.warehouseId)?.name}</span>
            )}
          </label>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
              <th className="py-1.5 pr-3">Šifra</th>
              <th className="py-1.5 pr-3">Artikel</th>
              <th className="py-1.5 pr-3">LOT / rok</th>
              <th className="py-1.5 pr-3 text-right">Količina</th>
              <th className="py-1.5 pr-3">Enota</th>
              <th className="py-1.5 pr-3 text-right">{posted ? 'Vrednost' : 'Ocenjena vrednost'}</th>
              {editable && <th className="py-1.5" />}
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 && (
              <tr>
                <td colSpan={7} className="py-3 text-sm italic text-[var(--muted,#6f7c79)]">
                  Še ni artiklov — skenirajte ali poiščite artikel spodaj.
                </td>
              </tr>
            )}
            {lines.map((l, i) => {
              const a = articleById.get(l.articleId);
              const short = editable && (totalsByArticle.get(l.articleId) ?? 0) > onHand(l.articleId);
              return (
                <tr key={l.key} className="border-b border-[var(--line,#ccd6d4)] align-top">
                  <td className="py-1.5 pr-3 font-semibold">{a?.sku ?? ''}</td>
                  <td className="py-1.5 pr-3">
                    {a?.name ?? '—'}
                    {editable && (
                      <span className={`block text-xs ${short ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--muted,#6f7c79)]'}`}>
                        na zalogi {formatQty(onHand(l.articleId))}
                        {short ? ' — premalo, dokumenta ne bo mogoče potrditi' : ''}
                      </span>
                    )}
                  </td>
                  <td className="py-1.5 pr-3 text-xs">
                    {l.itemId ? (
                      <>
                        LOT <span className="font-mono">{l.lot ?? '—'}</span>
                        {l.expiryDate && <span className="block">rok {dateSl(l.expiryDate)}</span>}
                        {l.serial && <span className="block">SN {l.serial}</span>}
                      </>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="py-1.5 pr-3 text-right">
                    {editable && !l.itemId ? (
                      <input
                        value={l.qtyText}
                        inputMode="decimal"
                        onChange={(e) => {
                          const text = e.target.value;
                          setLines((list) => list.map((x) => (x.key === l.key ? { ...x, qtyText: text } : x)));
                          setDirty(true);
                        }}
                        className={`${FIELD_INPUT} w-20 text-right`}
                      />
                    ) : (
                      <span className="tabular-nums">{formatQty(parseDecimal(l.qtyText) ?? 0)}</span>
                    )}
                  </td>
                  <td className="py-1.5 pr-3">{a?.unit ?? ''}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{values[i] != null ? formatNumber(values[i]) : '—'}</td>
                  {editable && (
                    <td className="py-1.5 text-right">
                      <button
                        type="button"
                        aria-label="Odstrani"
                        onClick={() => {
                          setLines((list) => list.filter((x) => x.key !== l.key));
                          setDirty(true);
                        }}
                        className="text-[var(--muted,#6f7c79)] hover:text-[var(--danger,#b3261e)]"
                      >
                        ✕
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
          {lines.length > 0 && (
            <tfoot>
              <tr className="font-semibold">
                <td colSpan={5} className="py-2 pr-3">
                  {posted ? 'Vrednost, ki je šla z zaloge' : 'Ocenjena vrednost (po povprečni nabavni ceni)'}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(total)} €</td>
                {editable && <td />}
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      {editable && (
        <ArticleEntry
          articles={issuerArticles}
          disabled={busy}
          onCode={handleCode}
          onPick={(a) => void addArticle(a)}
          onNotFound={(text) => setMessage({ text: `»${text}« ni med artikli tega izdajatelja.`, error: true })}
        />
      )}
      {message && <Notice error={message.error}>{message.text}</Notice>}

      <label className={label}>
        Opomba
        {editable ? (
          <textarea value={header.note} rows={2} onChange={(e) => patchHeader({ note: e.target.value })} className={FIELD_INPUT} />
        ) : (
          <span className={readValue}>{header.note || '—'}</span>
        )}
      </label>
      {posted && (
        <p className="text-xs text-[var(--muted,#6f7c79)]">
          Potrdil {doc.postedByName ?? '—'}
          {doc.postedAt ? `, ${dateSl(doc.postedAt.slice(0, 10))}` : ''} · vnesel {doc.createdByName ?? '—'}
        </p>
      )}

      {picking && (
        <PackagePicker
          article={picking.article}
          packages={picking.packages}
          onCancel={() => setPicking(null)}
          onPick={(chosen) => {
            addPackages(picking.article, chosen);
            setPicking(null);
          }}
        />
      )}

      {confirm === 'post' && (
        <ConfirmDialog confirmLabel="Potrdi" onCancel={() => setConfirm(null)} onConfirm={() => void post()}>
          Potrdim {DOCUMENT_KIND_LABELS[kind].toLowerCase()}? Blago gre z zaloge po povprečni nabavni ceni
          {lines.some((l) => l.itemId) ? (kind === 'return' ? '; paketi bodo označeni kot vrnjeni dobavitelju' : '; paketi bodo označeni kot zavrženi') : ''}.
        </ConfirmDialog>
      )}
      {confirm === 'cancel' && (
        <ConfirmDialog confirmLabel="Storniraj" onCancel={() => setConfirm(null)} onConfirm={() => void cancelDoc()}>
          Storniram {DOCUMENT_KIND_LABELS[kind].toLowerCase()} {doc.number}? Blago se vrne na zalogo po vrednosti, s katero je šlo.
        </ConfirmDialog>
      )}
      {confirm === 'delete' && (
        <ConfirmDialog confirmLabel={documentId ? 'Izbriši' : 'Zavrzi'} onCancel={() => setConfirm(null)} onConfirm={() => void removeDraft()}>
          {documentId ? 'Izbrišem ta osnutek?' : 'Zavržem ta dokument? Ni še shranjen.'}
        </ConfirmDialog>
      )}
      {confirm === 'leave' && (
        <ConfirmDialog
          confirmLabel="Zapusti brez shranjevanja"
          onCancel={() => setConfirm(null)}
          onConfirm={() => {
            setConfirm(null);
            setDirty(false);
            onClose();
          }}
        >
          Spremembe niso shranjene in se bodo izgubile. Zapustim brez shranjevanja?
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Choose which packages of an article go on the document (shortest expiry first, the first ones ticked by count). */
function PackagePicker({
  article,
  packages,
  onCancel,
  onPick,
}: {
  article: Article;
  packages: StockPackage[];
  onCancel: () => void;
  onPick: (chosen: StockPackage[]) => void;
}) {
  const [ticked, setTicked] = useState<Set<string>>(new Set(packages.slice(0, 1).map((p) => p.id)));
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-lg flex-col gap-3 overflow-hidden rounded-md bg-[var(--surface,#fff)] p-5 shadow-xl"
      >
        <div>
          <h3 className="text-base font-semibold text-[var(--ink,#1c2624)]">{article.name}</h3>
          <p className="text-xs text-[var(--ink-soft,#45524f)]">Izberite pakete (najkrajši rok uporabe je na vrhu). Najhitreje: skenirajte paket.</p>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto rounded border border-[var(--line,#ccd6d4)]">
          {packages.map((p) => (
            <li key={p.id} className="border-b border-[var(--line,#ccd6d4)] last:border-b-0">
              <label className="flex items-center gap-3 px-3 py-1.5 text-sm">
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
                <span>
                  LOT <span className="font-mono">{p.lot ?? '—'}</span>
                </span>
                <span className="text-[var(--ink-soft,#45524f)]">{p.expiryDate ? `rok ${dateSl(p.expiryDate)}` : 'brez roka'}</span>
                {p.serial && <span className="text-xs text-[var(--muted,#6f7c79)]">SN {p.serial}</span>}
              </label>
            </li>
          ))}
        </ul>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onCancel} className={SECONDARY_BUTTON}>
            Prekliči
          </button>
          <button
            type="button"
            disabled={ticked.size === 0}
            onClick={() => onPick(packages.filter((p) => ticked.has(p.id)))}
            className={PRIMARY_BUTTON}
          >
            Dodaj {ticked.size === 1 ? '1 paket' : `${ticked.size} paketov`}
          </button>
        </div>
      </div>
    </div>
  );
}
