import { useEffect, useMemo, useRef, useState } from 'react';
import { GS, parseUdi, type ParsedUdi } from '../../lib/udi';
import { issuerLabel, type Issuer } from '../../hooks/useIssuers';
import { useMaterialSettings } from '../../hooks/useMaterials';
import {
  DOCUMENT_KIND_LABELS,
  cancelStockDocument,
  addArticleCode,
  createReceipt,
  canAttachToPackaged,
  findArticleByCode,
  findPackagedByOtherCode,
  scanUdiMessage,
  scanCodeOf,
  dateSl,
  decimalText,
  deleteStockDraft,
  documentAmounts,
  formatNumber,
  formatQty,
  lastPurchase,
  loadStockDocument,
  parseDecimal,
  postStockDocument,
  saveStockDraft,
  todayLjubljana,
  useArticles,
  type Article,
  type DocumentLine,
  type DraftHeader,
  type StockDocument,
  type Warehouse,
  type useSuppliers,
} from '../../hooks/useWarehouse';
import { CameraScanner } from '../materials/CameraScanner';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { useAppNav } from '../../contexts/AppNavContext';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { DeliveryNoteCard, deliveryNoteProblem, TypedNumberWarning, useDeliveryNoteNumberCheck, useDeliveryNoteReader } from './DeliveryNoteReader';
import type { DeliveryNoteLine } from '../../lib/deliveryNoteCode';
import { FIELD_INPUT, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// One stock document (migrations 068–069). A draft Prevzem is typed in from
// the supplier's invoice / delivery note: supplier, invoice and delivery
// note numbers, lines added by scanning (a UDI package fills in LOT, expiry
// and serial; an EAN finds the article), by searching, or created on the
// spot ("+ Nov artikel"). Per line: quantity, the supplier's net price and
// discount — or the line's value typed directly (then the unit price is
// derived). For the whole document: a discount, extra costs (shipping) and
// the invoice's "Za plačilo" as a check; VAT is computed per rate on the
// total, like on an invoice, so totals match to the cent ("Uskladi" absorbs a
// supplier's rounding). "Potrdi prevzem" books it. A posted document is
// read-only and can be cancelled while nothing from it has been used.

const VAT_PRESETS = [0, 5, 9.5, 22];

interface EditLine extends DocumentLine {
  qtyText: string;
  priceText: string;
  discountText: string;
  /** The line's value as typed; null = computed from price × quantity − discount. */
  netText: string | null;
}

function toEdit(l: DocumentLine): EditLine {
  return {
    ...l,
    qtyText: decimalText(l.quantity),
    priceText: decimalText(l.unitPrice),
    discountText: decimalText(l.discountPercent),
    netText: l.netAmount != null ? decimalText(l.netAmount) : null,
  };
}

/** The unit price before discount that gives a typed line value (4 decimals). */
function derivePrice(value: number, qty: number, discountPercent: number): number {
  if (qty <= 0 || discountPercent >= 100) return 0;
  return Math.round((value / (qty * (1 - discountPercent / 100))) * 10000) / 10000;
}

let keySeq = 0;
const newKey = () => `new-${++keySeq}`;

interface NewArticleRequest {
  scan: ParsedUdi | null;
  ean: string | null;
  name: string;
}

interface HeaderText {
  discountText: string;
  extraText: string;
  invoiceTotalText: string;
}

const MAX_ADJUSTMENT = 5;

/** A new receipt that isn't saved yet (nothing in the database until "Shrani"). */
function blankReceipt(issuerId: string, warehouseId: string): StockDocument {
  return {
    id: '',
    issuerId,
    warehouseId,
    kind: 'receipt',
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
  };
}

export function ReceiptEditor({
  documentId: initialId,
  newWarehouseId,
  issuer,
  warehouses,
  suppliersHook,
  onClose,
}: {
  /** null = a new receipt, created in the database on the first save. */
  documentId: string | null;
  /** The warehouse a new receipt starts in. */
  newWarehouseId: string;
  issuer: Issuer;
  warehouses: Warehouse[];
  suppliersHook: ReturnType<typeof useSuppliers>;
  onClose: () => void;
}) {
  const articlesHook = useArticles();
  const { practiceId } = usePracticeContext();
  const { setLeaveGuard } = useAppNav();
  const [documentId, setDocumentId] = useState<string | null>(initialId);
  const mdrEnabled = useMaterialSettings().settings.mdrEnabled;
  const vatPayer = issuer.details.vatPayer;
  const [doc, setDoc] = useState<StockDocument | null>(null);
  const [header, setHeader] = useState<DraftHeader | null>(null);
  const [headerText, setHeaderText] = useState<HeaderText>({ discountText: '', extraText: '', invoiceTotalText: '' });
  const [lines, setLines] = useState<EditLine[]>([]);
  // Lines as of the last change — several delivery note lines are added in one go.
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const [dirty, setDirty] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'post' | 'delete' | 'cancel' | 'leave' | null>(null);
  const [newSupplier, setNewSupplier] = useState<string | null>(null);
  const [newArticle, setNewArticle] = useState<NewArticleRequest | null>(null);

  const editable = doc?.status === 'draft';
  const articleById = useMemo(() => new Map(articlesHook.articles.map((a) => [a.id, a])), [articlesHook.articles]);
  const issuerArticles = useMemo(
    () => articlesHook.articles.filter((a) => a.issuerId === issuer.id && !a.archived),
    [articlesHook.articles, issuer.id],
  );

  function applyLoaded(document: StockDocument, loaded: DocumentLine[]) {
    setDoc(document);
    // Open questions of a delivery note scanned on the phone (082).
    deliveryNote.restore(document.status === 'draft' ? document.deliveryNoteScan : null);
    setHeader({
      warehouseId: document.warehouseId,
      docDate: document.docDate,
      supplierId: document.supplierId,
      supplierDocNumber: document.supplierDocNumber ?? '',
      supplierDocDate: document.supplierDocDate ?? '',
      deliveryNoteNumber: document.deliveryNoteNumber ?? '',
      deliveryNoteScan: document.deliveryNoteScan,
      note: document.note ?? '',
      discountPercent: document.discountPercent,
      extraCosts: document.extraCosts,
      extraCostsVatRate: document.extraCostsVatRate,
      vatAdjustment: document.vatAdjustment,
      invoiceTotal: document.invoiceTotal,
    });
    setHeaderText({
      discountText: document.discountPercent ? decimalText(document.discountPercent) : '',
      extraText: document.extraCosts ? decimalText(document.extraCosts) : '',
      invoiceTotalText: document.invoiceTotal != null ? decimalText(document.invoiceTotal) : '',
    });
    setLines(loaded.map(toEdit));
  }

  useEffect(() => {
    if (!initialId) {
      applyLoaded(blankReceipt(issuer.id, newWarehouseId), []);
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
    // Loaded once; a new receipt gets its id from its first save.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving through the menu, another Skladišče tab or another issuer asks
  // first while there are unsaved changes.
  useEffect(() => {
    setLeaveGuard?.(dirty ? () => true : null);
    return () => setLeaveGuard?.(null);
  }, [dirty, setLeaveGuard]);

  // Closing or reloading the tab with unsaved changes asks first.
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  function patchHeader(patch: Partial<DraftHeader>) {
    setHeader((h) => (h ? { ...h, ...patch } : h));
    setDirty(true);
  }

  function patchLine(key: string, patch: Partial<EditLine>) {
    setLines((list) => list.map((l) => (l.key === key ? { ...l, ...patch } : l)));
    setDirty(true);
  }

  // ---- Amounts (the same calculation the database does on posting)
  const amounts = documentAmounts(
    lines.map((l) => ({
      quantity: parseDecimal(l.qtyText) ?? 0,
      unitPrice: parseDecimal(l.priceText) ?? 0,
      discountPercent: parseDecimal(l.discountText || '0') ?? 0,
      vatRate: l.vatRate,
      netAmount: l.netText != null ? (parseDecimal(l.netText) ?? 0) : null,
    })),
    {
      discountPercent: header?.discountPercent ?? 0,
      extraCosts: header?.extraCosts ?? 0,
      extraCostsVatRate: header?.extraCostsVatRate ?? 22,
      vatAdjustment: header?.vatAdjustment ?? 0,
    },
    vatPayer,
  );
  // A posted document shows what was booked.
  const posted = !!doc && doc.status !== 'draft';
  const lineResult = (i: number) =>
    posted && lines[i].lineNet != null
      ? { base: amounts.perLine[i].base, vat: lines[i].lineVat ?? 0, cost: lines[i].lineCost ?? 0 }
      : amounts.perLine[i];
  const invoiceTotal = header?.invoiceTotal ?? null;
  const difference = invoiceTotal != null && lines.length ? Math.round((invoiceTotal - amounts.total) * 100) / 100 : null;
  const canAdjust =
    editable &&
    invoiceTotal != null &&
    lines.length > 0 &&
    difference !== 0 &&
    Math.abs(invoiceTotal - amounts.totalBeforeAdjustment) <= MAX_ADJUSTMENT;

  /** Adds an article (or one more of it). A scanned package keeps its LOT / expiry / SN. */
  async function addArticle(article: Article, scan: ParsedUdi | null, delivered?: DeliveryNoteLine) {
    if (article.issuerId !== issuer.id) {
      setMessage({ text: `»${article.name}« pripada drugemu izdajatelju — prevzemite ga v njegovem skladišču.`, error: true });
      return;
    }
    // From a delivery note every line keeps its LOT / expiry / SN, also an
    // article kept by quantity (migration 083).
    const lot = delivered ? delivered.lot : (scan?.lot ?? null);
    const expiry = delivered ? delivered.expiry : (scan?.expiry ?? null);
    const serial = delivered ? delivered.serial : (scan?.serial ?? null);
    const addQty = delivered?.quantity ?? 1;
    const lines = linesRef.current;
    const same = lines.find(
      (l) =>
        l.articleId === article.id &&
        (article.productCode || delivered ? !serial && !l.serial && l.lot === lot && l.expiryDate === expiry : true),
    );
    if (same) {
      const qty = (parseDecimal(same.qtyText) ?? 0) + addQty;
      linesRef.current = lines.map((l) => (l.key === same.key ? { ...l, quantity: qty, qtyText: decimalText(qty) } : l));
      patchLine(same.key, { quantity: qty, qtyText: decimalText(qty) });
      if (!delivered) setMessage({ text: `✓ ${article.name}: količina ${formatQty(qty)}`, error: false });
      return;
    }
    if (serial && lines.some((l) => l.articleId === article.id && l.serial === serial)) {
      setMessage({ text: `Paket ${article.name} s SN ${serial} je že na tem prevzemu.`, error: true });
      return;
    }
    const last = await lastPurchase(article.id);
    const line = toEdit({
      key: newKey(),
      articleId: article.id,
      quantity: addQty,
      unitPrice: last?.unitPrice ?? article.lastPurchasePrice ?? 0,
      discountPercent: last?.discountPercent ?? 0,
      vatRate: last?.vatRate ?? 22,
      lot,
      serial,
      expiryDate: expiry,
      productionDate: scan?.productionDate ?? null,
      rawCode: scan?.raw ?? null,
      itemId: null,
      netAmount: null,
      lineNet: null,
      lineVat: null,
      lineCost: null,
    });
    linesRef.current = [...linesRef.current, line];
    setLines((list) => [...list, line]);
    setDirty(true);
    if (delivered) return;
    setMessage({
      text: `✓ Dodano: ${article.name}${lot ? `, LOT ${lot}` : ''}${expiry ? `, rok ${dateSl(expiry)}` : ''}${serial ? `, SN ${serial}` : ''}`,
      error: false,
    });
  }

  const deliveryNote = useDeliveryNoteReader({
    practiceId,
    documentId,
    issuerId: issuer.id,
    articlesHook,
    suppliersHook,
    supplierId: header?.supplierId ?? null,
    setSupplierId: (id) => patchHeader({ supplierId: id }),
    deliveryNoteNumber: header?.deliveryNoteNumber ?? '',
    setDeliveryNoteNumber: (value) => patchHeader({ deliveryNoteNumber: value }),
    addLine: (article, line) => addArticle(article, null, line),
    hasLine: (article, line) =>
      // A quantity line saved before 083 has no LOT — it still counts.
      linesRef.current.some(
        (l) =>
          l.articleId === article.id &&
          ((!article.productCode && !l.lot && !l.serial) || (l.lot === line.lot && l.expiryDate === line.expiry && l.serial === line.serial)),
      ),
    onStateChange: (state) => patchHeader({ deliveryNoteScan: state }),
    notify: (text, tone) => setMessage({ text, error: tone === 'error' }),
    mdrEnabled,
  });

  const numberCheck = useDeliveryNoteNumberCheck({ issuerId: issuer.id, supplierId: header?.supplierId ?? null, documentId });

  function handleCode(text: string): boolean {
    if (deliveryNote.handle(text)) return true;
    // While the delivery note has unknown articles, a box goes to its line (found by LOT).
    if (deliveryNote.wantsBox(text)) {
      void deliveryNote.scanBox(null, text);
      return true;
    }
    const scan = parseUdi(text);
    if (scan) {
      const known = articlesHook.articles.find((a) => a.codeType === scan.codeType && a.productCode === scan.productCode);
      // An article kept by quantity that answers to this code — its own or an
      // extra one (another producer, migrations 072–073).
      const byQuantity = findArticleByCode(issuerArticles, text) ?? findArticleByCode(articlesHook.articles, text);
      const byOtherCode = findPackagedByOtherCode(articlesHook.articles, text);
      if (known) void addArticle(known, scan);
      else if (byQuantity) void addArticle(byQuantity, null);
      else if (byOtherCode) setMessage({ text: scanUdiMessage(byOtherCode), error: true });
      else setNewArticle({ scan, ean: null, name: '' });
      return true;
    }
    const digits = text.replace(/\s/g, '');
    if (/^\d{8,14}$/.test(digits)) {
      const known = findArticleByCode(issuerArticles, digits) ?? findArticleByCode(articlesHook.articles, digits);
      const byOtherCode = findPackagedByOtherCode(articlesHook.articles, digits);
      if (known) void addArticle(known, null);
      else if (byOtherCode) setMessage({ text: scanUdiMessage(byOtherCode), error: true });
      else setNewArticle({ scan: null, ean: digits, name: '' });
      return true;
    }
    return false;
  }

  function validate(forPosting: boolean): string | null {
    if (!header) return 'Dokument ni naložen.';
    if (forPosting && !header.supplierId) return 'Izberite dobavitelja.';
    const fromNote = forPosting ? deliveryNoteProblem(deliveryNote) : null;
    if (fromNote) return fromNote;
    if (forPosting && lines.length === 0) return 'Dodajte vsaj en artikel.';
    for (const l of lines) {
      const a = articleById.get(l.articleId);
      const name = a?.name ?? 'artikel';
      const qty = parseDecimal(l.qtyText);
      if (qty === null || qty <= 0) return `${name}: vnesite količino.`;
      if (a?.productCode && qty !== Math.trunc(qty)) return `${name}: vodi se po paketih — količina mora biti celo število.`;
      if (a?.productCode && l.serial && qty !== 1) return `${name}: paket s serijsko številko je en sam — količina 1.`;
      if (l.netText != null) {
        const value = parseDecimal(l.netText);
        if (value === null || value < 0) return `${name}: vrednost mora biti število (lahko 0).`;
      } else {
        const price = parseDecimal(l.priceText);
        const discount = parseDecimal(l.discountText || '0');
        if (price === null || price < 0) return `${name}: vnesite nabavno ceno (lahko 0).`;
        if (discount === null || discount < 0 || discount > 100) return `${name}: popust mora biti med 0 in 100 %.`;
      }
    }
    if (headerText.discountText.trim()) {
      const d = parseDecimal(headerText.discountText);
      if (d === null || d < 0 || d > 100) return 'Popust na dokument mora biti med 0 in 100 %.';
    }
    if (headerText.extraText.trim()) {
      const e = parseDecimal(headerText.extraText);
      if (e === null || e < 0) return 'Dodatni stroški morajo biti število.';
    }
    if (headerText.invoiceTotalText.trim() && parseDecimal(headerText.invoiceTotalText) === null) return 'Znesek za plačilo mora biti število.';
    return null;
  }

  function cleanLines(): DocumentLine[] {
    return lines.map((l) => {
      const netAmount = l.netText != null ? Math.max(0, Math.round((parseDecimal(l.netText) ?? 0) * 100) / 100) : null;
      const qty = parseDecimal(l.qtyText) ?? 0;
      const discount = Math.min(100, Math.max(0, parseDecimal(l.discountText || '0') ?? 0));
      return {
        ...l,
        quantity: qty,
        // With a typed value the stored price is the derived one (for the next receipt's prefill).
        unitPrice: netAmount != null ? derivePrice(netAmount, qty, discount) : Math.max(0, parseDecimal(l.priceText) ?? 0),
        discountPercent: discount,
        netAmount,
      };
    });
  }

  /** Saves the draft (creating it the first time); returns its id, or null on an error. */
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
      const created = await createReceipt(practiceId, issuer.id, header.warehouseId);
      if (created.error || !created.id) {
        setBusy(false);
        setMessage({ text: created.error ?? 'Prevzema ni mogoče shraniti.', error: true });
        return null;
      }
      id = created.id;
      setDocumentId(id);
    }
    const r = await saveStockDraft(id, header, cleanLines());
    setBusy(false);
    if (r.error) {
      setMessage({ text: r.error, error: true });
      return null;
    }
    setDirty(false);
    return id;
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
    const reloaded = await loadStockDocument(id);
    if (reloaded.document) applyLoaded(reloaded.document, reloaded.lines ?? []);
    setMessage({ text: `✓ Prevzem ${r.number} je potrjen — blago je na zalogi.`, error: false });
  }

  if (loadError) return <Notice error>{loadError}</Notice>;
  if (!doc || !header) return <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>;

  const supplier = suppliersHook.suppliers.find((s) => s.id === header.supplierId);
  const activeWarehouses = warehouses.filter((w) => !w.archived || w.id === header.warehouseId);
  // LOT / rok / SN columns: packages, or a delivery note's details on a quantity article (083).
  const hasPackages = lines.some((l) => articleById.get(l.articleId)?.productCode || l.lot || l.expiryDate || l.serial);
  const shownTotals = posted
    ? { net: doc.totalNet ?? 0, vat: doc.totalVat ?? 0, extra: doc.totalExtra ?? 0, extraVat: doc.totalExtraVat ?? 0, cost: doc.totalCost ?? 0 }
    : { net: amounts.totalNet, vat: amounts.totalVat, extra: amounts.extraCosts, extraVat: amounts.extraVat, cost: amounts.totalCost };
  const shownTotal = Math.round((shownTotals.net + shownTotals.vat + shownTotals.extra + shownTotals.extraVat) * 100) / 100;
  const vatRows = posted
    ? [...new Set(lines.map((l) => l.vatRate))]
        .sort((a, b) => b - a)
        .map((rate) => {
          const of = lines.filter((l) => l.vatRate === rate);
          return {
            rate,
            base: of.reduce((s, l) => s + (l.lineNet ?? 0), 0),
            vat: of.reduce((s, l) => s + (l.lineVat ?? 0), 0),
          };
        })
    : amounts.vatByRate;
  const label = 'flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]';
  const readValue = 'text-sm text-[var(--ink,#1c2624)]';

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => (dirty ? setConfirm('leave') : onClose())}
          className="text-sm text-[var(--accent,#2e6e62)] hover:underline"
        >
          ← Nazaj na dokumente
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {editable ? (
            <>
              {documentId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirm('delete')}
                  className={`${SECONDARY_BUTTON} text-[var(--danger,#b3261e)]`}
                >
                  Izbriši osnutek
                </button>
              )}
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
                Potrdi prevzem
              </button>
            </>
          ) : (
            doc.status === 'posted' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirm('cancel')}
                className={`${SECONDARY_BUTTON} text-[var(--danger,#b3261e)]`}
              >
                Storniraj
              </button>
            )
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-baseline gap-3">
        <h2 className="text-xl font-semibold text-[var(--ink,#1c2624)]">
          {DOCUMENT_KIND_LABELS[doc.kind]} {doc.number ?? '— osnutek'}
        </h2>
        <span className="text-sm text-[var(--ink-soft,#45524f)]">{issuerLabel(issuer)}</span>
        {doc.status === 'cancelled' && (
          <span className="rounded bg-[var(--danger-bg,#fdecea)] px-2 py-0.5 text-xs font-semibold text-[var(--danger,#b3261e)]">
            Storniran {doc.cancelledAt ? dateSl(doc.cancelledAt.slice(0, 10)) : ''}
            {doc.cancelledByName ? ` · ${doc.cancelledByName}` : ''}
          </span>
        )}
      </div>

      {/* Header */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className={label}>
          Dobavitelj
          {editable ? (
            newSupplier !== null ? (
              <span className="flex gap-1.5">
                <input
                  autoFocus
                  value={newSupplier}
                  onChange={(e) => setNewSupplier(e.target.value)}
                  placeholder="Naziv novega dobavitelja"
                  className={`${FIELD_INPUT} min-w-0 flex-1`}
                />
                <button
                  type="button"
                  disabled={!newSupplier.trim()}
                  onClick={async () => {
                    const r = await suppliersHook.create({ name: newSupplier });
                    if (r.error) setMessage({ text: r.error, error: true });
                    else {
                      patchHeader({ supplierId: r.supplier!.id });
                      setNewSupplier(null);
                    }
                  }}
                  className={PRIMARY_BUTTON}
                >
                  Dodaj
                </button>
                <button type="button" onClick={() => setNewSupplier(null)} className={SECONDARY_BUTTON}>
                  ✕
                </button>
              </span>
            ) : (
              <select
                value={header.supplierId ?? ''}
                onChange={(e) => (e.target.value === '__new' ? setNewSupplier('') : patchHeader({ supplierId: e.target.value || null }))}
                className={FIELD_INPUT}
              >
                <option value="">— izberite —</option>
                {suppliersHook.suppliers
                  .filter((s) => !s.archived || s.id === header.supplierId)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                <option value="__new">+ Nov dobavitelj …</option>
              </select>
            )
          ) : (
            <span className={readValue}>{supplier?.name ?? doc.supplierName ?? '—'}</span>
          )}
        </label>
        <label className={label}>
          Št. računa dobavitelja
          {editable ? (
            <input
              value={header.supplierDocNumber}
              onChange={(e) => patchHeader({ supplierDocNumber: e.target.value })}
              placeholder="npr. RA-26003490"
              className={FIELD_INPUT}
            />
          ) : (
            <span className={readValue}>{doc.supplierDocNumber ?? '—'}</span>
          )}
        </label>
        <label className={label}>
          Datum računa
          {editable ? (
            <input
              type="date"
              value={header.supplierDocDate}
              onChange={(e) => patchHeader({ supplierDocDate: e.target.value })}
              className={FIELD_INPUT}
            />
          ) : (
            <span className={readValue}>{dateSl(doc.supplierDocDate) || '—'}</span>
          )}
        </label>
        <label className={label}>
          Št. dobavnice
          {editable ? (
            <input
              value={header.deliveryNoteNumber}
              onChange={(e) => patchHeader({ deliveryNoteNumber: e.target.value })}
              onBlur={(e) => void numberCheck.check(e.target.value)}
              placeholder="npr. R-3133/2026"
              className={FIELD_INPUT}
            />
          ) : (
            <span className={readValue}>{doc.deliveryNoteNumber ?? '—'}</span>
          )}
        </label>
        <label className={label}>
          Datum prevzema
          {editable ? (
            <input
              type="date"
              value={header.docDate}
              max={todayLjubljana()}
              onChange={(e) => patchHeader({ docDate: e.target.value || todayLjubljana() })}
              className={FIELD_INPUT}
            />
          ) : (
            <span className={readValue}>{dateSl(doc.docDate)}</span>
          )}
        </label>
        {(activeWarehouses.length > 1 || !editable) && (
          <label className={label}>
            Skladišče
            {editable ? (
              <select value={header.warehouseId} onChange={(e) => patchHeader({ warehouseId: e.target.value })} className={FIELD_INPUT}>
                {activeWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className={readValue}>{warehouses.find((w) => w.id === doc.warehouseId)?.name ?? ''}</span>
            )}
          </label>
        )}
        <label className={`${label} sm:col-span-2`}>
          Opomba
          {editable ? (
            <input value={header.note} onChange={(e) => patchHeader({ note: e.target.value })} className={FIELD_INPUT} />
          ) : (
            <span className={readValue}>{doc.note ?? '—'}</span>
          )}
        </label>
      </div>
      {editable && (
        <TypedNumberWarning
          check={numberCheck}
          onRemove={() => patchHeader({ deliveryNoteNumber: numberCheck.withoutDuplicates(header.deliveryNoteNumber) })}
          primaryClass={PRIMARY_BUTTON}
          secondaryClass={SECONDARY_BUTTON}
        />
      )}

      {/* Lines */}
      <div className="overflow-x-auto">
        <table className="w-full min-w-[1150px] text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
              <th className="py-1.5 pr-2">#</th>
              <th className="py-1.5 pr-2">Artikel</th>
              {hasPackages && <th className="py-1.5 pr-2">LOT</th>}
              {hasPackages && <th className="py-1.5 pr-2">Rok uporabe</th>}
              {hasPackages && <th className="py-1.5 pr-2">SN</th>}
              <th className="py-1.5 pr-2 text-right">Količina</th>
              <th className="py-1.5 pr-2 text-right">Cena brez DDV</th>
              <th className="py-1.5 pr-2 text-right">Popust %</th>
              <th className="py-1.5 pr-2 text-right" title="Vrednost vrstice brez DDV — lahko jo vpišete tudi neposredno z računa">
                Vrednost
              </th>
              <th className="py-1.5 pr-2">DDV</th>
              <th className="py-1.5 pr-2 text-right">DDV €</th>
              <th className="py-1.5 pr-2 text-right">Vrednost zaloge</th>
              {editable && <th className="py-1.5" />}
            </tr>
          </thead>
          <tbody>
            {lines.length === 0 && (
              <tr>
                <td colSpan={13} className="py-3 text-sm italic text-[var(--muted,#6f7c79)]">
                  Še ni vrstic — spodaj skenirajte kodo EAN ali paket, ali poiščite artikel.
                </td>
              </tr>
            )}
            {lines.map((l, i) => {
              const a = articleById.get(l.articleId);
              const result = lineResult(i);
              // Packages, or a quantity article with a delivery note's LOT / rok / SN (083).
              const packaged = !!a?.productCode || !!(l.lot || l.expiryDate || l.serial);
              const qty = parseDecimal(l.qtyText) ?? 0;
              const typedValue = l.netText != null;
              // With a typed value the unit price is derived from it.
              const discount = Math.min(100, Math.max(0, parseDecimal(l.discountText || '0') ?? 0));
              const derivedPrice = typedValue ? derivePrice(result.base, qty, discount) : null;
              const priceShown = derivedPrice != null ? decimalText(derivedPrice) : l.priceText;
              return (
                <tr key={l.key} className="border-b border-[var(--line,#ccd6d4)] align-top">
                  <td className="py-1.5 pr-2 text-[var(--muted,#6f7c79)]">{i + 1}</td>
                  <td className="py-1.5 pr-2">
                    <span className="font-medium">{a?.name ?? 'Neznan artikel'}</span>
                    <span className="block text-xs text-[var(--muted,#6f7c79)]">{[a?.sku, a?.unit].filter(Boolean).join(' · ')}</span>
                  </td>
                  {hasPackages && (
                    <td className="w-32 py-1 pr-2">
                      {packaged &&
                        (editable ? (
                          <input
                            value={l.lot ?? ''}
                            aria-label="LOT"
                            onChange={(e) => patchLine(l.key, { lot: e.target.value || null })}
                            className={`${FIELD_INPUT} w-full font-mono text-xs`}
                          />
                        ) : (
                          <span className="font-mono text-xs">{l.lot ?? '—'}</span>
                        ))}
                    </td>
                  )}
                  {hasPackages && (
                    <td className="w-36 py-1 pr-2">
                      {packaged &&
                        (editable ? (
                          <input
                            type="date"
                            aria-label="Rok uporabe"
                            value={l.expiryDate ?? ''}
                            onChange={(e) => patchLine(l.key, { expiryDate: e.target.value || null })}
                            className={`${FIELD_INPUT} w-full text-xs`}
                          />
                        ) : (
                          <span className="text-xs">{dateSl(l.expiryDate) || '—'}</span>
                        ))}
                    </td>
                  )}
                  {hasPackages && (
                    <td className="w-28 py-1 pr-2">
                      {packaged &&
                        (editable ? (
                          <input
                            value={l.serial ?? ''}
                            aria-label="Serijska številka"
                            onChange={(e) => patchLine(l.key, { serial: e.target.value || null })}
                            className={`${FIELD_INPUT} w-full font-mono text-xs`}
                          />
                        ) : (
                          <span className="font-mono text-xs">{l.serial ?? ''}</span>
                        ))}
                    </td>
                  )}
                  <td className="w-20 py-1 pr-2 text-right">
                    {editable ? (
                      <input
                        value={l.qtyText}
                        aria-label="Količina"
                        onChange={(e) => patchLine(l.key, { qtyText: e.target.value })}
                        className={`${FIELD_INPUT} w-full text-right tabular-nums`}
                      />
                    ) : (
                      <span className="tabular-nums">{formatQty(l.quantity)}</span>
                    )}
                  </td>
                  <td className="w-28 py-1 pr-2 text-right">
                    {editable ? (
                      <input
                        value={priceShown}
                        aria-label="Cena brez DDV"
                        title={typedValue ? 'Izračunano iz vpisane vrednosti — vpis cene vrednost spet izračuna' : undefined}
                        onChange={(e) => patchLine(l.key, { priceText: e.target.value, netText: null })}
                        className={`${FIELD_INPUT} w-full text-right tabular-nums ${typedValue ? 'text-[var(--muted,#6f7c79)]' : ''}`}
                      />
                    ) : (
                      <span className="tabular-nums">
                        {formatNumber(l.unitPrice, Number.isInteger(Math.round(l.unitPrice * 10000) / 100) ? 2 : 4)}
                      </span>
                    )}
                  </td>
                  <td className="w-20 py-1 pr-2 text-right">
                    {editable ? (
                      <input
                        value={l.discountText}
                        aria-label="Popust v odstotkih"
                        onChange={(e) => patchLine(l.key, { discountText: e.target.value, priceText: priceShown, netText: null })}
                        className={`${FIELD_INPUT} w-full text-right tabular-nums `}
                      />
                    ) : (
                      <span className="tabular-nums">{l.discountPercent ? decimalText(l.discountPercent) : ''}</span>
                    )}
                  </td>
                  <td className="w-28 py-1 pr-2 text-right">
                    {editable ? (
                      <input
                        value={typedValue ? (l.netText ?? '') : decimalText(result.base)}
                        aria-label="Vrednost vrstice brez DDV"
                        title={typedValue ? 'Vrednost vpisana ročno' : 'Vpišite vrednost z računa, če jo dobavitelj računa drugače'}
                        onChange={(e) => patchLine(l.key, { netText: e.target.value })}
                        className={`${FIELD_INPUT} w-full text-right tabular-nums ${
                          typedValue ? 'border-[var(--accent,#2e6e62)] font-semibold' : ''
                        }`}
                      />
                    ) : (
                      <span className="tabular-nums">{formatNumber(result.base)}</span>
                    )}
                  </td>
                  <td className="py-1 pr-2">
                    {editable ? (
                      <select
                        value={l.vatRate}
                        aria-label="Stopnja DDV"
                        onChange={(e) => patchLine(l.key, { vatRate: Number(e.target.value) })}
                        className={FIELD_INPUT}
                      >
                        {[...new Set([...VAT_PRESETS, l.vatRate])].map((v) => (
                          <option key={v} value={v}>
                            {String(v).replace('.', ',')} %
                          </option>
                        ))}
                      </select>
                    ) : (
                      `${String(l.vatRate).replace('.', ',')} %`
                    )}
                  </td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{formatNumber(result.vat)}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{formatNumber(result.cost)}</td>
                  {editable && (
                    <td className="py-1 text-right">
                      <button
                        type="button"
                        aria-label="Odstrani vrstico"
                        onClick={() => {
                          setLines((list) => list.filter((x) => x.key !== l.key));
                          setDirty(true);
                        }}
                        className="rounded px-2 py-1 text-[var(--danger,#b3261e)] hover:bg-[var(--danger-bg,#fdecea)]"
                      >
                        ✕
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {editable && (
        <ArticleEntry
          articles={issuerArticles}
          disabled={busy || !!newArticle || deliveryNote.pending?.kind === 'supplier'}
          onCode={handleCode}
          onPick={(a) => void addArticle(a, null)}
          onCreate={(name) => setNewArticle({ scan: null, ean: null, name })}
        />
      )}
      <DeliveryNoteCard
        reader={deliveryNote}
        articles={issuerArticles}
        suppliers={suppliersHook.suppliers}
        inputClass={FIELD_INPUT}
        primaryClass={PRIMARY_BUTTON}
        secondaryClass={SECONDARY_BUTTON}
      />
      {newArticle && (
        <NewArticleCard
          key={`${newArticle.scan?.raw ?? ''}|${newArticle.ean ?? ''}|${newArticle.name}`}
          request={newArticle}
          mdrEnabled={mdrEnabled}
          existing={issuerArticles.filter((a) => !a.productCode || canAttachToPackaged(newArticle.scan))}
          onAttach={async (article) => {
            // Another code for an article we already have: another producer
            // (migration 073), or the EAN of an article kept in packages (080).
            const code = newArticle.scan?.raw ?? newArticle.ean ?? '';
            const r = await addArticleCode(practiceId, article.id, code);
            if (r.error) return r.error;
            articlesHook.reload();
            setNewArticle(null);
            if (article.productCode) {
              setMessage({ text: `✓ Koda je dodana artiklu ${article.name}. ${scanUdiMessage(article)}`, error: false });
              return null;
            }
            await addArticle(article, null);
            setMessage({ text: `✓ Koda je dodana artiklu ${article.name} — naslednjič ga skener najde sam.`, error: false });
            return null;
          }}
          onCancel={() => setNewArticle(null)}
          onCreate={async ({ byQuantity, ...fields }) => {
            const r =
              newArticle.scan && !byQuantity
                ? await articlesHook.createFromScan(issuer.id, newArticle.scan.codeType, newArticle.scan.productCode, fields)
                : await articlesHook.create(issuer.id, newArticle.scan ? { ...fields, scanCode: scanCodeOf(newArticle.scan) } : fields);
            if (r.error || !r.article) return r.error ?? 'Artikla ni mogoče shraniti.';
            const scan = byQuantity ? null : newArticle.scan;
            setNewArticle(null);
            await addArticle(r.article, scan);
            return null;
          }}
        />
      )}
      {message && <Notice error={message.error}>{message.text}</Notice>}

      <div className="flex flex-wrap items-start justify-between gap-6">
        {/* Document charges and the check against the invoice */}
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className={label}>
              Popust na celoten dokument %
              {editable ? (
                <input
                  value={headerText.discountText}
                  placeholder="0"
                  onChange={(e) => {
                    setHeaderText({ ...headerText, discountText: e.target.value });
                    const d = parseDecimal(e.target.value);
                    patchHeader({ discountPercent: d != null && d >= 0 && d <= 100 ? d : 0 });
                  }}
                  className={`${FIELD_INPUT} w-24 text-right`}
                />
              ) : (
                <span className={readValue}>{doc.discountPercent ? `${decimalText(doc.discountPercent)} %` : '—'}</span>
              )}
            </label>
            <label className={label}>
              Dodatni stroški (prevoz …) brez DDV
              {editable ? (
                <input
                  value={headerText.extraText}
                  placeholder="0,00"
                  onChange={(e) => {
                    setHeaderText({ ...headerText, extraText: e.target.value });
                    const v = parseDecimal(e.target.value);
                    patchHeader({ extraCosts: v != null && v >= 0 ? Math.round(v * 100) / 100 : 0 });
                  }}
                  className={`${FIELD_INPUT} w-28 text-right`}
                />
              ) : (
                <span className={readValue}>{doc.extraCosts ? `${formatNumber(doc.extraCosts)} €` : '—'}</span>
              )}
            </label>
            {editable && header.extraCosts > 0 && (
              <label className={label}>
                DDV na stroške
                <select
                  value={header.extraCostsVatRate}
                  onChange={(e) => patchHeader({ extraCostsVatRate: Number(e.target.value) })}
                  className={FIELD_INPUT}
                >
                  {[...new Set([...VAT_PRESETS, header.extraCostsVatRate])].map((v) => (
                    <option key={v} value={v}>
                      {String(v).replace('.', ',')} %
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className={label}>
              Za plačilo po računu dobavitelja
              {editable ? (
                <input
                  value={headerText.invoiceTotalText}
                  placeholder="npr. 104,72"
                  onChange={(e) => {
                    setHeaderText({ ...headerText, invoiceTotalText: e.target.value });
                    const v = parseDecimal(e.target.value);
                    patchHeader({ invoiceTotal: v != null && v >= 0 ? Math.round(v * 100) / 100 : null });
                  }}
                  className={`${FIELD_INPUT} w-32 text-right`}
                />
              ) : (
                <span className={readValue}>{doc.invoiceTotal != null ? `${formatNumber(doc.invoiceTotal)} €` : '—'}</span>
              )}
            </label>
            {difference !== null &&
              (difference === 0 ? (
                <span className="pb-2 text-sm font-semibold text-[var(--accent,#2e6e62)]">✓ Se ujema z računom</span>
              ) : (
                <span className="flex flex-wrap items-center gap-2 pb-1.5 text-sm text-[var(--danger,#b3261e)]">
                  Razlika {difference > 0 ? '+' : ''}
                  {formatNumber(difference)} €
                  {canAdjust && (
                    <button
                      type="button"
                      onClick={() => patchHeader({ vatAdjustment: Math.round((invoiceTotal! - amounts.totalBeforeAdjustment) * 100) / 100 })}
                      className={`${SECONDARY_BUTTON} text-xs`}
                      title="Razliko zaradi zaokroževanja prišteje DDV-ju največje vrstice"
                    >
                      Uskladi
                    </button>
                  )}
                  {!canAdjust && editable && <span className="text-xs">— preverite količine in cene</span>}
                </span>
              ))}
          </div>
          <p className="max-w-[60ch] text-xs text-[var(--muted,#6f7c79)]">
            DDV se izračuna na skupno osnovo po stopnjah, kot na računu. Popust na dokument in dodatni stroški se razdelijo po vrsticah glede na
            vrednost in so del nabavne vrednosti.
          </p>
        </div>

        {/* Totals */}
        <div className="flex w-full max-w-sm flex-col gap-1 text-sm">
          {!posted && amounts.discount > 0 && (
            <>
              <TotalRow label="Skupaj vrstice" value={amounts.baseTotal} />
              <TotalRow label={`Popust ${decimalText(header.discountPercent)} %`} value={-amounts.discount} />
            </>
          )}
          <TotalRow label="Osnova (brez DDV)" value={shownTotals.net} />
          {vatRows.map((r) => (
            <TotalRow key={r.rate} label={`DDV ${String(r.rate).replace('.', ',')} % od ${formatNumber(r.base)}`} value={r.vat} />
          ))}
          {header.vatAdjustment !== 0 && (
            <p className="text-xs text-[var(--ink-soft,#45524f)]">
              od tega uskladitev zaokrožitve {header.vatAdjustment > 0 ? '+' : ''}
              {formatNumber(header.vatAdjustment)} €
              {editable && (
                <button type="button" onClick={() => patchHeader({ vatAdjustment: 0 })} className="ml-2 text-[var(--accent,#2e6e62)] underline">
                  odstrani
                </button>
              )}
            </p>
          )}
          {shownTotals.extra > 0 && <TotalRow label="Dodatni stroški" value={shownTotals.extra} />}
          {shownTotals.extraVat > 0 && <TotalRow label="DDV na stroške" value={shownTotals.extraVat} />}
          <div className="flex justify-between border-t border-[var(--line,#ccd6d4)] pt-1 font-semibold">
            <span>Za plačilo</span>
            <span className="tabular-nums">{formatNumber(shownTotal)} €</span>
          </div>
          <div className="flex justify-between text-[var(--accent,#2e6e62)]">
            <span>Vrednost na zalogi</span>
            <span className="tabular-nums">{formatNumber(shownTotals.cost)} €</span>
          </div>
          <p className="text-xs text-[var(--muted,#6f7c79)]">
            {vatPayer
              ? 'Izdajatelj je zavezanec za DDV: na zalogo gre vrednost brez DDV.'
              : 'Izdajatelj ni zavezanec za DDV: DDV dobavitelja je del nabavne vrednosti.'}
          </p>
        </div>
      </div>

      {!editable && (
        <p className="text-xs text-[var(--muted,#6f7c79)]">
          Ustvaril(a) {doc.createdByName ?? '—'} {dateSl(doc.createdAt.slice(0, 10))}
          {doc.postedAt ? ` · potrdil(a) ${doc.postedByName ?? '—'} ${dateSl(doc.postedAt.slice(0, 10))}` : ''}
          {doc.kind === 'opening' ? ' · Začetno stanje je nastalo samodejno iz paketov, prevzetih pred uvedbo skladišča (brez nabavnih cen).' : ''}
        </p>
      )}

      {confirm === 'post' && (
        <ConfirmDialog confirmLabel="Potrdi prevzem" onCancel={() => setConfirm(null)} onConfirm={() => void post()}>
          Potrdim prevzem od <strong>{supplier?.name}</strong> ({lines.length} {lines.length === 1 ? 'vrstica' : 'vrstic'}, za plačilo{' '}
          {formatNumber(amounts.total)} €, na zalogo {formatNumber(amounts.totalCost)} €)?
          {difference !== null && difference !== 0 && (
            <span className="mt-2 block font-semibold text-[var(--danger,#b3261e)]">
              Znesek se od računa razlikuje za {formatNumber(difference)} €.
            </span>
          )}
          <span className="mt-2 block">Potrjenega prevzema ni več mogoče urejati — le stornirati, dokler ni nič porabljeno.</span>
        </ConfirmDialog>
      )}
      {confirm === 'delete' && (
        <ConfirmDialog
          confirmLabel="Izbriši"
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            setConfirm(null);
            const r = documentId ? await deleteStockDraft(documentId) : {};
            if (r.error) setMessage({ text: r.error, error: true });
            else onClose();
          }}
        >
          Izbrišem ta osnutek prevzema?
        </ConfirmDialog>
      )}
      {confirm === 'cancel' && (
        <ConfirmDialog
          confirmLabel="Storniraj"
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            setConfirm(null);
            setBusy(true);
            const r = documentId ? await cancelStockDocument(documentId) : { error: 'Dokument ni shranjen.' };
            setBusy(false);
            if (r.error) setMessage({ text: r.error, error: true });
            else {
              const reloaded = await loadStockDocument(documentId!);
              if (reloaded.document) applyLoaded(reloaded.document, reloaded.lines ?? []);
              setMessage({ text: '✓ Dokument je storniran — blago je odstranjeno z zaloge.', error: false });
            }
          }}
        >
          Storniram {DOCUMENT_KIND_LABELS[doc.kind].toLowerCase()} {doc.number}? Blago s tega dokumenta gre z zaloge. Mogoče le, dokler ni noben paket
          odprt ali porabljen.
        </ConfirmDialog>
      )}
      {confirm === 'leave' && (
        <ConfirmDialog confirmLabel="Zapusti brez shranjevanja" onCancel={() => setConfirm(null)} onConfirm={onClose}>
          Osnutek ima neshranjene spremembe. Zapustim brez shranjevanja?
        </ConfirmDialog>
      )}
    </div>
  );
}

function TotalRow({ label, value }: { label: string; value: number }) {
  return (
    <div className="flex justify-between">
      <span className="text-[var(--ink-soft,#45524f)]">{label}</span>
      <span className="tabular-nums">{formatNumber(value)} €</span>
    </div>
  );
}

/** Scan field + article search: a code (UDI / EAN) adds at once, text searches; no match → new article. */
export function ArticleEntry({
  articles,
  disabled,
  onCode,
  onPick,
  onCreate,
  onNotFound,
}: {
  articles: Article[];
  disabled: boolean;
  onCode: (text: string) => boolean;
  onPick: (article: Article) => void;
  /** Offer "+ Nov artikel" (a receipt); without it an unknown text calls onNotFound. */
  onCreate?: (name: string) => void;
  onNotFound?: (text: string) => void;
}) {
  const [text, setText] = useState('');
  const [cameraOpen, setCameraOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const q = text.trim().toLowerCase();
  const matches = q.length >= 2 ? articles.filter((a) => `${a.sku ?? ''} ${a.name} ${a.ean ?? ''}`.toLowerCase().includes(q)).slice(0, 8) : [];
  const offerNew = !!onCreate && q.length >= 2 && !/^\d{8,14}$/.test(text.replace(/\s/g, ''));

  function submit(value: string) {
    if (!value.trim()) return;
    if (onCode(value)) {
      setText('');
      return;
    }
    if (matches.length) onPick(matches[0]);
    else if (onCreate) onCreate(value.trim());
    else onNotFound?.(value.trim());
    setText('');
    inputRef.current?.focus();
  }

  return (
    <div className="relative flex flex-wrap items-center gap-2">
      <input
        ref={inputRef}
        autoFocus
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onPaste={(e) => {
          const pasted = e.clipboardData.getData('text');
          if (!text.trim() && pasted.trim() && onCode(pasted)) e.preventDefault();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            submit(text);
          } else if (e.ctrlKey && (e.key === ']' || e.code === 'BracketRight')) {
            // Many scanners type the GS1 separator as Ctrl+].
            e.preventDefault();
            setText((t) => t + GS);
          } else if (e.key === 'Escape') setText('');
        }}
        placeholder="Skenirajte kodo EAN ali paket — ali vpišite šifro / naziv artikla …"
        aria-label="Artikel"
        className={`${FIELD_INPUT} min-w-[280px] flex-1`}
      />
      <button type="button" disabled={disabled || !text.trim()} onClick={() => submit(text)} className={SECONDARY_BUTTON}>
        Dodaj
      </button>
      <button type="button" disabled={disabled} onClick={() => setCameraOpen(true)} className={SECONDARY_BUTTON}>
        Kamera
      </button>
      {(matches.length > 0 || offerNew) && (
        <ul className="absolute left-0 top-full z-20 mt-1 w-full max-w-xl overflow-hidden rounded border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] shadow-lg">
          {matches.map((a) => (
            <li key={a.id}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onPick(a);
                  setText('');
                  inputRef.current?.focus();
                }}
                className="flex w-full justify-between gap-3 px-3 py-1.5 text-left text-sm hover:bg-[#eaf4f1]"
              >
                <span>
                  {a.sku && <span className="mr-2 font-semibold">{a.sku}</span>}
                  {a.name}
                </span>
                <span className="text-xs text-[var(--muted,#6f7c79)]">{a.unit}</span>
              </button>
            </li>
          ))}
          {offerNew && (
            <li className={matches.length ? 'border-t border-[var(--line,#ccd6d4)]' : ''}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onCreate?.(text.trim());
                  setText('');
                }}
                className="w-full px-3 py-1.5 text-left text-sm font-semibold text-[var(--accent,#2e6e62)] hover:bg-[#eaf4f1]"
              >
                + Nov artikel »{text.trim()}«
              </button>
            </li>
          )}
        </ul>
      )}
      {cameraOpen && (
        <CameraScanner
          onClose={() => setCameraOpen(false)}
          onScan={(code) => {
            setCameraOpen(false);
            if (!onCode(code)) {
              if (onCreate) onCreate(code.trim());
              else onNotFound?.(code.trim());
            }
          }}
        />
      )}
    </div>
  );
}

/** A new article from the receipt: an unknown UDI code / EAN, or a name typed in the search. */
function NewArticleCard({
  request,
  mdrEnabled,
  existing,
  onAttach,
  onCreate,
  onCancel,
}: {
  request: NewArticleRequest;
  mdrEnabled: boolean;
  /** Articles kept by quantity that a scanned code could belong to (another producer). */
  existing: Article[];
  onAttach: (article: Article) => Promise<string | null>;
  onCreate: (fields: {
    name: string;
    sku: string | null;
    unit: string;
    ean: string | null;
    forSale: boolean;
    consumable: boolean;
    trackMdr: boolean;
    singleUse: boolean;
    /** A scanned code kept by quantity (no LOT / expiry / MDR — migration 072). */
    byQuantity: boolean;
  }) => Promise<string | null>;
  onCancel: () => void;
}) {
  // A code with a LOT or expiry is usually a package to trace; a product-only
  // code (wipes, gloves …) usually just needs its stock counted.
  const [byQuantity, setByQuantity] = useState(!!request.scan && !request.scan.lot && !request.scan.expiry && !request.scan.serial);
  const udi = !!request.scan && !byQuantity;
  const hasCode = !!request.scan || !!request.ean;
  // "Same article, another producer": the code is added to an existing article.
  const [attachQuery, setAttachQuery] = useState('');
  const attachQ = attachQuery.trim().toLowerCase();
  const attachMatches = attachQ.length >= 2 ? existing.filter((a) => `${a.sku ?? ''} ${a.name}`.toLowerCase().includes(attachQ)).slice(0, 6) : [];
  const [name, setName] = useState(request.name);
  const [sku, setSku] = useState('');
  const [unit, setUnit] = useState('kos');
  const [ean, setEan] = useState(request.ean ?? '');
  const [forSale, setForSale] = useState(!request.scan);
  const [consumable, setConsumable] = useState(!!request.scan);
  const [trackMdr, setTrackMdr] = useState(udi && mdrEnabled);
  const [singleUse, setSingleUse] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const eanDigits = ean.replace(/\s/g, '');

  async function create() {
    if (!udi && eanDigits !== '' && !/^\d{8,14}$/.test(eanDigits)) {
      setError('Koda EAN mora imeti 8–14 števk.');
      return;
    }
    setBusy(true);
    const e = await onCreate({
      name,
      sku: sku.trim() || null,
      unit,
      ean: udi ? null : eanDigits || null,
      forSale,
      consumable,
      trackMdr: udi && mdrEnabled && trackMdr,
      singleUse: udi && mdrEnabled && trackMdr && singleUse,
      byQuantity,
    });
    setBusy(false);
    setError(e);
  }

  const label = 'flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]';
  return (
    <div className="flex flex-col gap-2 rounded border border-[var(--line,#ccd6d4)] bg-[#f6f8f7] p-3">
      <p className="text-sm font-semibold text-[var(--ink,#1c2624)]">Nov artikel</p>
      {hasCode && existing.length > 0 && (
        <div className="relative flex flex-col gap-1 rounded border border-dashed border-[var(--line,#ccd6d4)] bg-white p-2 text-xs text-[var(--ink-soft,#45524f)]">
          <span>
            <strong className="text-[var(--ink,#1c2624)]">Je to artikel, ki ga že imate (druga koda istega izdelka ali drug proizvajalec)?</strong> Poiščite ga — koda se mu doda in
            šteje se na isto zalogo.
          </span>
          <input
            value={attachQuery}
            onChange={(e) => setAttachQuery(e.target.value)}
            placeholder="Naziv ali šifra obstoječega artikla …"
            className={`${FIELD_INPUT} w-72`}
          />
          {attachMatches.length > 0 && (
            <ul className="flex max-w-md flex-col">
              {attachMatches.map((a) => (
                <li key={a.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      const e = await onAttach(a);
                      setBusy(false);
                      setError(e);
                    }}
                    className="w-full rounded px-2 py-1 text-left text-sm text-[var(--ink,#1c2624)] hover:bg-[#eaf4f1]"
                  >
                    {a.sku && <span className="mr-2 font-semibold">{a.sku}</span>}
                    {a.name}
                    <span className="ml-2 text-xs text-[var(--accent,#2e6e62)]">dodaj kodo temu artiklu</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <span>Sicer spodaj ustvarite nov artikel.</span>
        </div>
      )}
      {request.scan && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-[var(--ink-soft,#45524f)]">
          Vodi se:
          {(
            [
              [false, 'po paketih (LOT, rok, MDR)'],
              [true, 'po količini (rokavice, robčki …)'],
            ] as [boolean, string][]
          ).map(([value, text]) => (
            <button
              key={text}
              type="button"
              onClick={() => setByQuantity(value)}
              className={`rounded-full px-2.5 py-1 ${
                byQuantity === value ? 'bg-[var(--accent,#2e6e62)] font-semibold text-white' : 'border border-[var(--line,#ccd6d4)] bg-white text-[var(--ink,#1c2624)]'
              }`}
            >
              {text}
            </button>
          ))}
        </div>
      )}
      <p className="text-xs text-[var(--ink-soft,#45524f)]">
        {request.scan && byQuantity ? (
          <>
            Koda <span className="font-mono">{request.scan.productCode}</span> — artikel se bo vodil po količini (brez LOT, roka in MDR). Naslednjič
            ga skener najde sam; porabo vnesete v Zaloga → Odpiši.
          </>
        ) : udi ? (
          <>
            Koda UDI <span className="font-mono">{request.scan!.productCode}</span>
            {request.scan!.lot ? ` · LOT ${request.scan!.lot}` : ''}
            {request.scan!.expiry ? ` · rok ${dateSl(request.scan!.expiry)}` : ''} — artikel se bo vodil po paketih.
            {!request.scan!.fullyParsed && ' Kode ni bilo mogoče v celoti preveriti — primerjajte LOT in rok z embalažo.'}
          </>
        ) : request.ean ? (
          <>
            Koda EAN <span className="font-mono">{request.ean}</span> še ni znana — artikel se bo vodil po količini. Naslednjič ga skener najde sam.
          </>
        ) : (
          <>Artikel se bo vodil po količini. Če ima črtno kodo (EAN), jo vpišite ali skenirajte — naslednjič ga skener najde sam.</>
        )}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className={label}>
          Naziv
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && name.trim()) {
                e.preventDefault();
                void create();
              }
            }}
            className={`${FIELD_INPUT} w-72`}
          />
        </label>
        <label className={label}>
          Šifra
          <input value={sku} onChange={(e) => setSku(e.target.value)} className={`${FIELD_INPUT} w-28`} />
        </label>
        <label className={label}>
          Enota
          <input value={unit} onChange={(e) => setUnit(e.target.value)} className={`${FIELD_INPUT} w-16`} />
        </label>
        {!udi && (
          <label className={label}>
            EAN
            <input value={ean} onChange={(e) => setEan(e.target.value)} className={`${FIELD_INPUT} w-36 font-mono`} />
          </label>
        )}
        <div className="flex flex-col gap-1 pb-1 text-xs text-[var(--ink-soft,#45524f)]">
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={forSale} onChange={(e) => setForSale(e.target.checked)} />
            Za prodajo
          </label>
          <label className="flex items-center gap-1.5">
            <input type="checkbox" checked={consumable} onChange={(e) => setConsumable(e.target.checked)} />
            Potrošni material
          </label>
        </div>
        {udi && mdrEnabled && (
          <div className="flex flex-col gap-1 pb-1 text-xs text-[var(--ink-soft,#45524f)]">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={trackMdr} onChange={(e) => setTrackMdr(e.target.checked)} />
              Sledi podatkom MDR (beleži se pri pacientu)
            </label>
            {trackMdr && (
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={singleUse} onChange={(e) => setSingleUse(e.target.checked)} />
                En paket za enega pacienta (implantat …)
              </label>
            )}
          </div>
        )}
      </div>
      {error && <Notice error>{error}</Notice>}
      <div className="flex gap-2">
        <button type="button" disabled={busy || !name.trim()} onClick={() => void create()} className={PRIMARY_BUTTON}>
          Shrani artikel in dodaj
        </button>
        <button type="button" onClick={onCancel} className={SECONDARY_BUTTON}>
          Prekliči
        </button>
      </div>
    </div>
  );
}
