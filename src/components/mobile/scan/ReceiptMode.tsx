import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAppNav } from '../../../contexts/AppNavContext';
import { parseUdi, type ParsedUdi } from '../../../lib/udi';
import {
  addArticleCode,
  createReceipt,
  dateSl,
  canAttachToPackaged,
  findArticleByCode,
  findPackagedByOtherCode,
  scanUdiMessage,
  formatNumber,
  formatQty,
  lastPurchase,
  loadStockDocument,
  parseDecimal,
  postStockDocument,
  saveStockDraft,
  scanCodeOf,
  todayLjubljana,
  useStockDocuments,
  useSuppliers,
  useWarehouses,
  type Article,
  type DocumentLine,
  type DraftHeader,
  type StockDocument,
  type useArticles,
} from '../../../hooks/useWarehouse';
import { isExpired } from '../../../hooks/useMaterials';
import { issuerLabel, type Issuer } from '../../../hooks/useIssuers';
import { usePracticeContext } from '../../../contexts/PracticeContext';
import { DeliveryNoteCard, deliveryNoteProblem, TypedNumberWarning, useDeliveryNoteNumberCheck, useDeliveryNoteReader } from '../../warehouse/DeliveryNoteReader';
import type { DeliveryNoteLine } from '../../../lib/deliveryNoteCode';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { Card, MessageCard, ScanControls, mobileInput, mobileLabel, primaryButton, secondaryButton, type Message } from './parts';

// Skeniraj → "Prevzem": a delivery scanned box after box into a DRAFT receipt
// (the same document as Skladišče → Dokumenti → Prevzem). The same rules as
// the receipt editor (ReceiptEditor.tsx): a UDI package keeps its LOT /
// expiry / SN, the same article again = quantity + 1, an unknown code is
// named here (or added to an article you already have — another producer),
// the price is prefilled from the last purchase. Nothing is saved until
// "Potrdi prevzem" or "Shrani kot osnutek in zapri" (Gregor, 2026-12-08 — a
// scan abandoned with back must not leave a draft); leaving asks first.
// "Potrdi prevzem" books it right here (Gregor, 2026-12-03): one row per
// article + LOT + expiry with − / +, the price editable (last purchase price;
// a new article 0 € with a warning), supplier required, then a summary of what
// was received. A draft can still be finished on the computer instead.

export type ArticlesHook = ReturnType<typeof useArticles>;

export interface NewArticleRequest {
  scan: ParsedUdi | null;
  ean: string | null;
}

let keySeq = 0;
const newKey = () => `m${Date.now()}-${keySeq++}`;

function headerOf(doc: StockDocument): DraftHeader {
  return {
    warehouseId: doc.warehouseId,
    docDate: doc.docDate,
    supplierId: doc.supplierId,
    supplierDocNumber: doc.supplierDocNumber ?? '',
    supplierDocDate: doc.supplierDocDate ?? '',
    deliveryNoteNumber: doc.deliveryNoteNumber ?? '',
    deliveryNoteScan: doc.deliveryNoteScan,
    note: doc.note ?? '',
    discountPercent: doc.discountPercent,
    extraCosts: doc.extraCosts,
    extraCostsVatRate: doc.extraCostsVatRate,
    vatAdjustment: doc.vatAdjustment,
    invoiceTotal: doc.invoiceTotal,
  };
}

export function ReceiptMode({
  issuers,
  articlesHook,
  mdrEnabled,
  onPosted,
}: {
  issuers: Issuer[];
  articlesHook: ArticlesHook;
  mdrEnabled: boolean;
  onPosted?: () => void;
}) {
  const [issuerId, setIssuerId] = useState<string | null>(null);
  const issuer = issuers.find((i) => i.id === issuerId) ?? issuers.find((i) => i.isDefault) ?? issuers[0] ?? null;
  const { warehouses } = useWarehouses();
  const issuerWarehouses = warehouses.filter((w) => w.issuerId === issuer?.id && !w.archived);
  const docs = useStockDocuments(issuer?.id ?? null);
  const drafts = docs.documents.filter((d) => d.kind === 'receipt' && d.status === 'draft');
  const suppliersHook = useSuppliers();
  const [session, setSession] = useState<{ documentId: string | null; header: DraftHeader; lines: DocumentLine[] } | null>(null);
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState<string>('');
  const [message, setMessage] = useState<Message | null>(null);

  if (!issuer) return <p className="text-sm text-[var(--muted,#6f7c79)]">Ni izdajatelja.</p>;

  if (session) {
    return (
      <ReceiptSession
        key={session.documentId ?? 'new'}
        issuer={issuer}
        articlesHook={articlesHook}
        mdrEnabled={mdrEnabled}
        initial={session}
        warehouseName={warehouses.find((w) => w.id === session.header.warehouseId)?.name ?? ''}
        suppliersHook={suppliersHook}
        onPosted={() => {
          docs.reload();
          articlesHook.reload();
          onPosted?.();
        }}
        onDone={(text) => {
          setSession(null);
          docs.reload();
          setMessage(text ? { text, tone: 'ok' } : null);
        }}
      />
    );
  }

  const chosenWarehouse = warehouseId && issuerWarehouses.some((w) => w.id === warehouseId) ? warehouseId : (issuerWarehouses[0]?.id ?? null);

  return (
    <div className="flex flex-col gap-3">
      <MessageCard message={message} />
      <Card title="Nov prevzem">
        {issuers.length > 1 && (
          <label className={mobileLabel}>
            Izdajatelj
            <select value={issuer.id} onChange={(e) => setIssuerId(e.target.value)} className={mobileInput}>
              {issuers.map((i) => (
                <option key={i.id} value={i.id}>
                  {issuerLabel(i)}
                </option>
              ))}
            </select>
          </label>
        )}
        {issuerWarehouses.length > 1 && (
          <label className={mobileLabel}>
            Skladišče
            <select value={chosenWarehouse ?? ''} onChange={(e) => setWarehouseId(e.target.value)} className={mobileInput}>
              {issuerWarehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <SupplierPicker suppliersHook={suppliersHook} value={supplierId || null} onChange={(id) => setSupplierId(id ?? '')} label="Dobavitelj (lahko tudi pozneje)" />
        <button
          type="button"
          disabled={!chosenWarehouse}
          onClick={() =>
            chosenWarehouse &&
            setSession({
              documentId: null,
              lines: [],
              header: {
                warehouseId: chosenWarehouse,
                docDate: todayLjubljana(),
                supplierId: supplierId || null,
                supplierDocNumber: '',
                supplierDocDate: '',
                deliveryNoteNumber: '',
                note: '',
                discountPercent: 0,
                extraCosts: 0,
                extraCostsVatRate: 22,
                vatAdjustment: 0,
                invoiceTotal: null,
              },
            })
          }
          className={primaryButton}
        >
          Začni prevzem
        </button>
      </Card>
      {drafts.length > 0 && (
        <Card title="Nadaljuj osnutek">
          <ul className="flex flex-col divide-y divide-[#e3e8e7]">
            {drafts.map((d) => (
              <li key={d.id}>
                <button
                  type="button"
                  onClick={async () => {
                    const r = await loadStockDocument(d.id);
                    if (r.error || !r.document) {
                      setMessage({ text: r.error ?? 'Osnutka ni mogoče naložiti.', tone: 'error' });
                      return;
                    }
                    setSession({ documentId: d.id, header: headerOf(r.document), lines: r.lines ?? [] });
                  }}
                  className="flex w-full flex-col py-2.5 text-left active:bg-[var(--bg,#eef2f1)]"
                >
                  <span className="text-base text-[var(--ink,#1c2624)]">{d.supplierName ?? 'Brez dobavitelja'}</span>
                  <span className="text-xs text-[var(--muted,#6f7c79)]">
                    {dateSl(d.docDate)}
                    {d.createdByName && ` · ${d.createdByName}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function ReceiptSession({
  issuer,
  articlesHook,
  mdrEnabled,
  initial,
  warehouseName,
  suppliersHook,
  onPosted,
  onDone,
}: {
  issuer: Issuer;
  articlesHook: ArticlesHook;
  mdrEnabled: boolean;
  initial: { documentId: string | null; header: DraftHeader; lines: DocumentLine[] };
  warehouseName: string;
  suppliersHook: ReturnType<typeof useSuppliers>;
  onPosted: () => void;
  onDone: (message: string | null) => void;
}) {
  const { practiceId } = usePracticeContext();
  const suppliers = suppliersHook.suppliers;
  const [documentId, setDocumentId] = useState(initial.documentId);
  const documentIdRef = useRef(initial.documentId);
  documentIdRef.current = documentId;
  const [header, setHeader] = useState<DraftHeader>(initial.header);
  const headerRef = useRef(header);
  headerRef.current = header;
  const [lines, setLines] = useState<DocumentLine[]>(initial.lines);
  const [confirming, setConfirming] = useState(false);
  const [posted, setPosted] = useState<{ number: string; lines: DocumentLine[] } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [newArticle, setNewArticle] = useState<NewArticleRequest | null>(null);
  const linesRef = useRef(lines);
  linesRef.current = lines;
  const articleById = useMemo(() => new Map(articlesHook.articles.map((a) => [a.id, a])), [articlesHook.articles]);
  const issuerArticles = useMemo(() => articlesHook.articles.filter((a) => a.issuerId === issuer.id && !a.archived), [articlesHook.articles, issuer.id]);

  async function save(): Promise<boolean> {
    setSaving(true);
    // A change made while this save runs must be saved too (a delivery note
    // adds many lines and its open list one after another).
    const savedHeader = headerRef.current;
    const savedLines = linesRef.current;
    let id = documentId;
    if (!id) {
      const created = await createReceipt(practiceId, issuer.id, initial.header.warehouseId);
      if (created.error || !created.id) {
        setSaving(false);
        setMessage({ text: created.error ?? 'Prevzema ni mogoče shraniti.', tone: 'error' });
        return false;
      }
      id = created.id;
      setDocumentId(id);
      documentIdRef.current = id;
    }
    const r = await saveStockDraft(id, savedHeader, savedLines);
    setSaving(false);
    if (r.error) {
      setMessage({ text: r.error, tone: 'error' });
      return false;
    }
    setDirty(headerRef.current !== savedHeader || linesRef.current !== savedLines);
    return true;
  }

  // Unsaved scans: back / another tab ask first (MobileApp), closing the
  // browser tab warns too.
  const { setLeaveGuard } = useAppNav();
  const unsaved = dirty && !posted;
  useEffect(() => {
    if (!unsaved) return;
    setLeaveGuard?.(() => true);
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => {
      setLeaveGuard?.(null);
      window.removeEventListener('beforeunload', warn);
    };
  }, [unsaved, setLeaveGuard]);

  function setPrice(key: string, unitPrice: number) {
    setLines((list) => list.map((l) => (l.key === key ? { ...l, unitPrice, netAmount: null } : l)));
    setDirty(true);
  }

  function problem(): string | null {
    if (!header.supplierId) return 'Izberite dobavitelja.';
    const fromNote = deliveryNoteProblem(deliveryNote);
    if (fromNote) return fromNote;
    if (lines.length === 0) return 'Skenirajte vsaj eno škatlo.';
    for (const l of lines) {
      if (!(l.unitPrice >= 0)) return `${articleById.get(l.articleId)?.name ?? 'Artikel'}: vnesite ceno (lahko 0).`;
    }
    return null;
  }

  async function post() {
    setConfirming(false);
    const p = problem();
    if (p) {
      setMessage({ text: p, tone: 'error' });
      return;
    }
    if (!(await save())) return;
    const id = documentIdRef.current;
    if (!id) return;
    setSaving(true);
    const r = await postStockDocument(id);
    setSaving(false);
    if (r.error) {
      setMessage({ text: r.error, tone: 'error' });
      return;
    }
    setPosted({ number: r.number ?? '', lines: linesRef.current });
    onPosted();
  }

  function setQty(key: string, qty: number) {
    setLines((list) => (qty <= 0 ? list.filter((l) => l.key !== key) : list.map((l) => (l.key === key ? { ...l, quantity: qty } : l))));
    setDirty(true);
  }

  /** One more of an article — or, from a delivery note, its delivered
   *  quantity with LOT / expiry / SN (DeliveryNoteReader). */
  async function addArticle(article: Article, scan: ParsedUdi | null, delivered?: DeliveryNoteLine) {
    if (article.issuerId !== issuer.id) {
      setMessage({ text: `»${article.name}« pripada drugemu izdajatelju — prevzemite ga v njegovem skladišču.`, tone: 'error' });
      return;
    }
    // From a delivery note every line keeps its LOT / expiry / SN, also an
    // article kept by quantity (migration 083).
    const lot = delivered ? delivered.lot : (scan?.lot ?? null);
    const expiry = delivered ? delivered.expiry : (scan?.expiry ?? null);
    const serial = delivered ? delivered.serial : (scan?.serial ?? null);
    const qty = delivered?.quantity ?? 1;
    const current = linesRef.current;
    const same = current.find(
      (l) =>
        l.articleId === article.id &&
        (article.productCode || delivered ? !serial && !l.serial && l.lot === lot && l.expiryDate === expiry : true)
    );
    if (same) {
      linesRef.current = current.map((l) => (l.key === same.key ? { ...l, quantity: same.quantity + qty } : l));
      setQty(same.key, same.quantity + qty);
      if (!delivered) setMessage({ text: `✓ ${article.name}: ${formatQty(same.quantity + 1)} ${article.unit}`, tone: 'ok' });
      return;
    }
    if (serial && current.some((l) => l.articleId === article.id && l.serial === serial)) {
      setMessage({ text: `Paket ${article.name} s SN ${serial} je že na tem prevzemu.`, tone: 'warn' });
      return;
    }
    const last = await lastPurchase(article.id);
    const line: DocumentLine = {
      key: newKey(),
      articleId: article.id,
      quantity: qty,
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
    };
    linesRef.current = [...linesRef.current, line];
    setLines((list) => [...list, line]);
    setDirty(true);
    if (delivered) return;
    setMessage({
      text: `✓ ${article.name}${lot ? `, LOT ${lot}` : ''}${expiry ? `, rok ${dateSl(expiry)}` : ''}${serial ? `, SN ${serial}` : ''}${
        isExpired(expiry) ? ' — POTEKEL!' : ''
      }`,
      tone: isExpired(expiry) ? 'warn' : 'ok',
    });
  }

  const deliveryNote = useDeliveryNoteReader({
    practiceId,
    documentId,
    issuerId: issuer.id,
    articlesHook,
    suppliersHook,
    supplierId: header.supplierId,
    setSupplierId: (id) => {
      headerRef.current = { ...headerRef.current, supplierId: id };
      setHeader((h) => ({ ...h, supplierId: id }));
      setDirty(true);
    },
    deliveryNoteNumber: header.deliveryNoteNumber,
    setDeliveryNoteNumber: (value) => {
      headerRef.current = { ...headerRef.current, deliveryNoteNumber: value };
      setHeader((h) => ({ ...h, deliveryNoteNumber: value }));
      setDirty(true);
    },
    addLine: (article, line) => addArticle(article, null, line),
    hasLine: (article, line) =>
      // A quantity line saved before 083 has no LOT — it still counts.
      linesRef.current.some(
        (l) =>
          l.articleId === article.id &&
          ((!article.productCode && !l.lot && !l.serial) || (l.lot === line.lot && l.expiryDate === line.expiry && l.serial === line.serial))
      ),
    onStateChange: (state) => {
      headerRef.current = { ...headerRef.current, deliveryNoteScan: state };
      setHeader((h) => ({ ...h, deliveryNoteScan: state }));
      setDirty(true);
    },
    notify: (text, tone) => setMessage({ text, tone }),
    mdrEnabled,
  }, initial.header.deliveryNoteScan);

  const numberCheck = useDeliveryNoteNumberCheck({ issuerId: issuer.id, supplierId: header.supplierId, documentId });

  function handleScan(text: string) {
    setMessage(null);
    if (deliveryNote.handle(text)) return;
    // While the delivery note has unknown articles, a box goes to its line (found by LOT).
    if (deliveryNote.wantsBox(text)) {
      void deliveryNote.scanBox(null, text);
      return;
    }
    const scan = parseUdi(text);
    if (scan) {
      const known = articlesHook.articles.find((a) => a.codeType === scan.codeType && a.productCode === scan.productCode);
      const byQuantity = findArticleByCode(issuerArticles, text) ?? findArticleByCode(articlesHook.articles, text);
      const byOtherCode = findPackagedByOtherCode(articlesHook.articles, text);
      if (known) void addArticle(known, scan);
      else if (byQuantity) void addArticle(byQuantity, null);
      else if (byOtherCode) setMessage({ text: scanUdiMessage(byOtherCode), tone: 'warn' });
      else setNewArticle({ scan, ean: null });
      return;
    }
    const digits = text.replace(/\s/g, '');
    if (/^\d{8,14}$/.test(digits)) {
      const known = findArticleByCode(issuerArticles, digits) ?? findArticleByCode(articlesHook.articles, digits);
      const byOtherCode = findPackagedByOtherCode(articlesHook.articles, digits);
      if (known) void addArticle(known, null);
      else if (byOtherCode) setMessage({ text: scanUdiMessage(byOtherCode), tone: 'warn' });
      else setNewArticle({ scan: null, ean: digits });
      return;
    }
    // What was read, so a misread can be told from a code we don't understand.
    setMessage({ text: `To ni koda UDI ali EAN (prebrano: ${text.replace(/[\u0000-\u001f]/g, '·').slice(0, 60)}).`, tone: 'error' });
  }

  const total = lines.reduce((s, l) => s + l.quantity, 0);
  const supplierName = suppliers.find((x) => x.id === header.supplierId)?.name ?? null;
  const zeroPriced = lines.filter((l) => l.unitPrice === 0);
  const lineDetails = (l: DocumentLine) => (
    <>
      {[l.lot ? `LOT ${l.lot}` : null, l.serial ? `SN ${l.serial}` : null].filter(Boolean).join(' · ')}
      {l.expiryDate && (
        <span className={isExpired(l.expiryDate) ? 'font-semibold text-[var(--danger,#b3261e)]' : ''}>
          {l.lot || l.serial ? ' · ' : ''}rok {dateSl(l.expiryDate)}
        </span>
      )}
    </>
  );

  // After "Potrdi prevzem": what was received.
  if (posted) {
    return (
      <div className="flex flex-col gap-3">
        <MessageCard message={{ text: `✓ Prevzem ${posted.number} je potrjen — blago je na zalogi.`, tone: 'ok' }} />
        <Card title={`Prevzeto (${formatQty(posted.lines.reduce((s, l) => s + l.quantity, 0))})`}>
          <div className="text-xs text-[var(--muted,#6f7c79)]">{[issuerLabel(issuer), warehouseName, supplierName].filter(Boolean).join(' · ')}</div>
          <ul className="flex flex-col divide-y divide-[#e3e8e7]">
            {posted.lines.map((l) => {
              const a = articleById.get(l.articleId);
              return (
                <li key={l.key} className="flex items-center gap-2 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium text-[var(--ink,#1c2624)]">{a?.name ?? 'artikel'}</div>
                    <div className="text-xs text-[var(--ink-soft,#45524f)]">{lineDetails(l)}</div>
                  </div>
                  <span className="flex-none text-base font-semibold">
                    {formatQty(l.quantity)} {a?.unit || 'kos'}
                  </span>
                </li>
              );
            })}
          </ul>
        </Card>
        <button type="button" onClick={() => onDone(null)} className={primaryButton}>
          Končano
        </button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <div className="text-base font-semibold text-[var(--ink,#1c2624)]">Prevzem{documentId ? ' (osnutek)' : ''}</div>
        <div className="text-xs text-[var(--muted,#6f7c79)]">{[issuerLabel(issuer), warehouseName].filter(Boolean).join(' · ')}</div>
        <SupplierPicker
          suppliersHook={suppliersHook}
          value={header.supplierId}
          onChange={(id) => {
            setHeader((h) => ({ ...h, supplierId: id }));
            setDirty(true);
          }}
        />
        <div className="grid grid-cols-2 gap-2">
          <label className={mobileLabel}>
            Št. računa dobavitelja
            <input
              value={header.supplierDocNumber}
              onChange={(e) => {
                setHeader((h) => ({ ...h, supplierDocNumber: e.target.value }));
                setDirty(true);
              }}
              className={mobileInput}
            />
          </label>
          <label className={mobileLabel}>
            Datum računa
            <input
              type="date"
              value={header.supplierDocDate}
              onChange={(e) => {
                setHeader((h) => ({ ...h, supplierDocDate: e.target.value }));
                setDirty(true);
              }}
              className={mobileInput}
            />
          </label>
        </div>
        <label className={mobileLabel}>
          Št. dobavnice
          <input
            value={header.deliveryNoteNumber}
            onChange={(e) => {
              setHeader((h) => ({ ...h, deliveryNoteNumber: e.target.value }));
              setDirty(true);
            }}
            onBlur={(e) => void numberCheck.check(e.target.value)}
            className={mobileInput}
          />
        </label>
        <TypedNumberWarning
          check={numberCheck}
          onRemove={() => {
            const kept = numberCheck.withoutDuplicates(headerRef.current.deliveryNoteNumber);
            headerRef.current = { ...headerRef.current, deliveryNoteNumber: kept };
            setHeader((h) => ({ ...h, deliveryNoteNumber: kept }));
            setDirty(true);
          }}
          primaryClass={primaryButton}
          secondaryClass={secondaryButton}
        />
      </Card>
      <ScanControls
        onScan={handleScan}
        continuous
        closeCamera={!!newArticle || deliveryNote.pending?.kind === 'supplier' || !!deliveryNote.duplicate || !!deliveryNote.scanTarget}
        disabled={!!newArticle || deliveryNote.pending?.kind === 'supplier' || !!deliveryNote.duplicate}
        label="Skeniraj škatle ali kodo dobavnice"
        status={<MessageCard message={message} />}
      />
      {!newArticle && <MessageCard message={message} />}
      <DeliveryNoteCard
        reader={deliveryNote}
        articles={issuerArticles}
        suppliers={suppliers}
        inputClass={mobileInput}
        primaryClass={primaryButton}
        secondaryClass={secondaryButton}
      />
      {newArticle && (
        <NewArticleCard
          request={newArticle}
          mdrEnabled={mdrEnabled}
          existing={issuerArticles.filter((a) => !a.productCode || canAttachToPackaged(newArticle.scan))}
          onCancel={() => setNewArticle(null)}
          onAttach={async (article) => {
            const r = await addArticleCode(practiceId, article.id, newArticle.scan?.raw ?? newArticle.ean ?? '');
            if (r.error) return r.error;
            articlesHook.reload();
            setNewArticle(null);
            if (article.productCode) {
              setMessage({ text: `✓ Koda je dodana artiklu ${article.name}. ${scanUdiMessage(article)}`, tone: 'ok' });
              return null;
            }
            await addArticle(article, null);
            return null;
          }}
          onCreate={async ({ name, byQuantity, trackMdr, singleUse }) => {
            const fields = { name, unit: 'kos', forSale: !newArticle.scan, consumable: !!newArticle.scan, trackMdr, singleUse };
            const r =
              newArticle.scan && !byQuantity
                ? await articlesHook.createFromScan(issuer.id, newArticle.scan.codeType, newArticle.scan.productCode, fields)
                : await articlesHook.create(
                    issuer.id,
                    newArticle.scan ? { ...fields, trackMdr: false, singleUse: false, scanCode: scanCodeOf(newArticle.scan) } : { ...fields, ean: newArticle.ean, trackMdr: false, singleUse: false }
                  );
            if (r.error || !r.article) return r.error ?? 'Artikla ni mogoče shraniti.';
            const scan = byQuantity ? null : newArticle.scan;
            setNewArticle(null);
            await addArticle(r.article, scan);
            return null;
          }}
        />
      )}
      <Card title={`Na prevzemu (${formatQty(total)})`}>
        {lines.length === 0 ? (
          <p className="text-sm italic text-[var(--muted,#6f7c79)]">Še nič. Skenirajte prvo škatlo.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-[#e3e8e7]">
            {[...lines].reverse().map((l) => {
              const a = articleById.get(l.articleId);
              return (
                <li key={l.key} className="flex flex-col gap-1.5 py-2.5">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-[var(--ink,#1c2624)]">{a?.name ?? 'artikel'}</div>
                      {(l.lot || l.expiryDate || l.serial) && <div className="text-xs text-[var(--ink-soft,#45524f)]">{lineDetails(l)}</div>}
                    </div>
                    <div className="flex flex-none items-center gap-1">
                      <button type="button" onClick={() => setQty(l.key, l.quantity - 1)} className="h-9 w-9 rounded-full border border-[var(--line,#ccd6d4)] text-lg" aria-label="Manj">
                        −
                      </button>
                      <span className="w-9 text-center text-base font-semibold">{formatQty(l.quantity)}</span>
                      <button
                        type="button"
                        disabled={!!l.serial}
                        onClick={() => setQty(l.key, l.quantity + 1)}
                        className="h-9 w-9 rounded-full border border-[var(--line,#ccd6d4)] text-lg disabled:opacity-30"
                        aria-label="Več"
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <PriceField value={l.unitPrice} unit={a?.unit ?? 'kos'} onChange={(v) => setPrice(l.key, v)} />
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      {zeroPriced.length > 0 && (
        <p className="rounded-lg bg-[#fff6e5] px-3 py-2 text-sm text-[#6b4a00]">
          {zeroPriced.length === 1 ? 'Ena vrstica ima' : `${zeroPriced.length} vrstic ima`} ceno 0 € — vpišite nabavno ceno z računa dobavitelja, sicer bo vrednost zaloge 0.
        </p>
      )}
      <button
        type="button"
        disabled={saving || lines.length === 0}
        onClick={() => {
          const p = problem();
          if (p) setMessage({ text: p, tone: 'error' });
          else setConfirming(true);
        }}
        className={primaryButton}
      >
        Potrdi prevzem
      </button>
      <button
        type="button"
        disabled={saving}
        onClick={async () => {
          if (!dirty && !documentId) {
            onDone(null);
            return;
          }
          if (dirty && !(await save())) return;
          onDone(`✓ Osnutek prevzema je shranjen (${lines.length} vrstic) — dokončate ga lahko tudi na računalniku.`);
        }}
        className={secondaryButton}
      >
        Shrani kot osnutek in zapri
      </button>
      <p className="px-1 text-xs text-[var(--muted,#6f7c79)]">
        {saving ? 'Shranjujem …' : dirty ? 'Ni shranjeno — potrdite prevzem ali ga shranite kot osnutek.' : documentId ? 'Osnutek je shranjen.' : ''} Cene so brez DDV, za kos, pred popustom (kot pri
        zadnjem prevzemu). Popust na račun in stroške prevoza vnesete na računalniku pred potrditvijo (ali kot osnutek).
      </p>
      {confirming && (
        <ConfirmDialog confirmLabel="Potrdi prevzem" onCancel={() => setConfirming(false)} onConfirm={() => void post()}>
          <p className="mb-2">
            Na zalogo pride <strong>{formatQty(total)}</strong> ({lines.length} {lines.length === 1 ? 'vrstica' : 'vrstic'}) od dobavitelja <strong>{supplierName}</strong>.
          </p>
          <ul className="mb-2 max-h-60 overflow-y-auto text-sm">
            {lines.map((l) => (
              <li key={l.key}>
                {formatQty(l.quantity)}× {articleById.get(l.articleId)?.name ?? 'artikel'}
                {l.lot && `, LOT ${l.lot}`}
              </li>
            ))}
          </ul>
          <p className="text-sm">Potrjenega prevzema ni mogoče več spreminjati — le stornirati.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Supplier dropdown with "+ Nov dobavitelj" and "Dopolni podatke": the
 *  person receiving the goods has the supplier's invoice in hand, so all the
 *  details can be entered right here (only the name is required — Gregor,
 *  2026-12-04: finish the job in one go). Same fields as Skladišče → Dobavitelji. */
function SupplierPicker({
  suppliersHook,
  value,
  onChange,
  label = 'Dobavitelj',
}: {
  suppliersHook: ReturnType<typeof useSuppliers>;
  value: string | null;
  onChange: (id: string | null) => void;
  label?: string;
}) {
  const [form, setForm] = useState<'new' | 'edit' | null>(null);
  const active = suppliersHook.suppliers.filter((x) => !x.archived || x.id === value);
  const selected = suppliersHook.suppliers.find((x) => x.id === value) ?? null;
  const incomplete = selected && (!selected.taxNumber || !selected.address || !selected.city);

  return (
    <div className="flex flex-col gap-1.5">
      <label className={mobileLabel}>
        {label}
        <select
          value={value ?? ''}
          onChange={(e) => {
            onChange(e.target.value || null);
            setForm(null);
          }}
          className={mobileInput}
        >
          <option value="">— izberite —</option>
          {active.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </label>
      {selected && form !== 'edit' && (
        <div className="text-xs text-[var(--ink-soft,#45524f)]">
          {[selected.taxNumber ? `DŠ ${selected.taxNumber}` : null, [selected.address, [selected.postalCode, selected.city].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null]
            .filter(Boolean)
            .join(' · ') || 'Brez podatkov'}
        </div>
      )}
      {form ? (
        <SupplierForm
          key={form === 'edit' ? selected?.id : 'new'}
          initial={form === 'edit' ? selected : null}
          onCancel={() => setForm(null)}
          onSave={async (fields) => {
            if (form === 'edit' && selected) {
              const r = await suppliersHook.update(selected.id, fields);
              if (r.error) return r.error;
              setForm(null);
              return null;
            }
            const name = (fields.name ?? '').trim().toLowerCase();
            const existing = suppliersHook.suppliers.find((x) => x.name.trim().toLowerCase() === name);
            if (existing) return `Dobavitelj »${existing.name}« že obstaja — izberite ga zgoraj.`;
            const r = await suppliersHook.create(fields);
            if (r.error || !r.supplier) return r.error ?? 'Dobavitelja ni mogoče shraniti.';
            onChange(r.supplier.id);
            setForm(null);
            return null;
          }}
        />
      ) : (
        <div className="flex gap-4">
          <button type="button" onClick={() => setForm('new')} className="text-sm font-medium text-[var(--accent,#2e6e62)]">
            + Nov dobavitelj
          </button>
          {selected && (
            <button type="button" onClick={() => setForm('edit')} className="text-sm font-medium text-[var(--accent,#2e6e62)]">
              {incomplete ? 'Dopolni podatke' : 'Uredi podatke'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function SupplierForm({
  initial,
  onSave,
  onCancel,
}: {
  initial: { name: string; taxNumber: string | null; vatRegistered: boolean; address: string | null; postalCode: string | null; city: string | null; email: string | null; phone: string | null } | null;
  onSave: (fields: { name: string; taxNumber: string | null; vatRegistered: boolean; address: string | null; postalCode: string | null; city: string | null; email: string | null; phone: string | null }) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [f, setF] = useState({
    name: initial?.name ?? '',
    taxNumber: initial?.taxNumber ?? '',
    vatRegistered: initial?.vatRegistered ?? true,
    address: initial?.address ?? '',
    postalCode: initial?.postalCode ?? '',
    city: initial?.city ?? '',
    email: initial?.email ?? '',
    phone: initial?.phone ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const text = (key: 'name' | 'taxNumber' | 'address' | 'postalCode' | 'city' | 'email' | 'phone', label: string, extra: Record<string, string> = {}) => (
    <label className={mobileLabel}>
      {label}
      <input value={f[key]} onChange={(e) => setF({ ...f, [key]: e.target.value })} className={mobileInput} {...extra} />
    </label>
  );
  const orNull = (v: string) => (v.trim() ? v.trim() : null);

  return (
    <div className="flex flex-col gap-2 rounded-lg border border-dashed border-[var(--accent,#2e6e62)] p-3">
      <div className="text-sm font-semibold text-[var(--ink,#1c2624)]">{initial ? 'Podatki dobavitelja' : 'Nov dobavitelj'}</div>
      {text('name', 'Naziv *', { placeholder: 'npr. Henry Schein d.o.o.' })}
      {text('taxNumber', 'Davčna številka / ID za DDV', { placeholder: 'SI12345678' })}
      <label className="flex items-center gap-2 text-sm text-[var(--ink-soft,#45524f)]">
        <input type="checkbox" checked={f.vatRegistered} onChange={(e) => setF({ ...f, vatRegistered: e.target.checked })} className="h-5 w-5" />
        Zavezanec za DDV
      </label>
      {text('address', 'Naslov')}
      <div className="grid grid-cols-[6rem_1fr] gap-2">
        {text('postalCode', 'Pošta', { inputMode: 'numeric' })}
        {text('city', 'Kraj')}
      </div>
      {text('email', 'E-pošta', { type: 'email', inputMode: 'email' })}
      {text('phone', 'Telefon', { type: 'tel', inputMode: 'tel' })}
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy || !f.name.trim()}
          onClick={async () => {
            setBusy(true);
            const e = await onSave({
              name: f.name.trim(),
              taxNumber: orNull(f.taxNumber),
              vatRegistered: f.vatRegistered,
              address: orNull(f.address),
              postalCode: orNull(f.postalCode),
              city: orNull(f.city),
              email: orNull(f.email),
              phone: orNull(f.phone),
            });
            setBusy(false);
            setError(e);
          }}
          className={`${primaryButton} flex-1`}
        >
          Shrani dobavitelja
        </button>
        <button type="button" onClick={onCancel} className={secondaryButton}>
          Prekliči
        </button>
      </div>
    </div>
  );
}

/** Purchase price per unit (net, before discount), typed with a decimal comma. */
function PriceField({ value, unit, onChange }: { value: number; unit: string; onChange: (v: number) => void }) {
  const [text, setText] = useState(formatNumber(value));
  useEffect(() => setText(formatNumber(value)), [value]);
  const parsed = parseDecimal(text);
  return (
    <label className="flex items-center gap-2 text-xs text-[var(--ink-soft,#45524f)]">
      Cena / {unit}
      <input
        value={text}
        inputMode="decimal"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          if (text === formatNumber(value)) return; // untouched — keep the exact price
          if (parsed !== null && parsed >= 0) onChange(Math.round(parsed * 10000) / 10000);
          else setText(formatNumber(value));
        }}
        className={`w-24 rounded-lg border px-2 py-1.5 text-right text-sm ${value === 0 ? 'border-[#e0a400] bg-[#fff6e5]' : 'border-[var(--line,#ccd6d4)] bg-white'}`}
      />
      € brez DDV
    </label>
  );
}

/** "Nova koda — kaj je to?": name a new article for an unknown code, or add
 *  the code to an article you already have. Also used by Poglej artikel
 *  (`detailed`: everything read from the code, `extra`: the issuer choice). */
export function NewArticleCard({
  request,
  mdrEnabled,
  existing,
  onAttach,
  onCreate,
  onCancel,
  detailed = false,
  extra,
  saveLabel = 'Shrani in dodaj',
  cancelLabel = 'Preskoči',
}: {
  request: NewArticleRequest;
  mdrEnabled: boolean;
  existing: Article[];
  onAttach: (article: Article) => Promise<string | null>;
  onCreate: (fields: { name: string; byQuantity: boolean; trackMdr: boolean; singleUse: boolean }) => Promise<string | null>;
  onCancel: () => void;
  detailed?: boolean;
  extra?: ReactNode;
  saveLabel?: string;
  cancelLabel?: string;
}) {
  // A product-only code (gloves, wipes) usually just needs counting.
  const [byQuantity, setByQuantity] = useState(!request.scan || (!request.scan.lot && !request.scan.expiry && !request.scan.serial));
  const [name, setName] = useState('');
  const [trackMdr, setTrackMdr] = useState(mdrEnabled && !!request.scan);
  const [singleUse, setSingleUse] = useState(false);
  const [attachQuery, setAttachQuery] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const q = attachQuery.trim().toLowerCase();
  const attachMatches = q.length >= 2 ? existing.filter((a) => `${a.sku ?? ''} ${a.name}`.toLowerCase().includes(q)).slice(0, 6) : [];
  const packaged = !!request.scan && !byQuantity;

  return (
    <Card title="Nova koda — kaj je to?" className="border-2 border-[var(--accent,#2e6e62)]">
      {detailed && request.scan ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-lg bg-[var(--bg,#eef2f1)] px-3 py-2 text-sm">
          {request.scan.fields.map((f) => (
            <div key={f.key} className="contents">
              <dt className="text-[var(--ink-soft,#45524f)]">{f.label}</dt>
              <dd className="break-all font-medium text-[var(--ink,#1c2624)]">{f.display}</dd>
            </div>
          ))}
        </dl>
      ) : (
      <p className="text-xs text-[var(--ink-soft,#45524f)]">
        {request.scan ? (
          <>
            Koda <span className="font-mono">{request.scan.productCode}</span>
            {request.scan.lot && ` · LOT ${request.scan.lot}`}
            {request.scan.expiry && ` · rok ${dateSl(request.scan.expiry)}`}
          </>
        ) : (
          <>
            EAN <span className="font-mono">{request.ean}</span>
          </>
        )}
      </p>
      )}
      {extra}
      {existing.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-dashed border-[var(--line,#ccd6d4)] p-2">
          <span className="text-sm text-[var(--ink,#1c2624)]">Je to artikel, ki ga že imate (druga koda istega izdelka ali drug proizvajalec)?</span>
          <input value={attachQuery} onChange={(e) => setAttachQuery(e.target.value)} placeholder="Naziv obstoječega artikla …" className={mobileInput} />
          {attachMatches.map((a) => (
            <button
              key={a.id}
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError(await onAttach(a));
                setBusy(false);
              }}
              className="rounded-lg px-2 py-2 text-left text-sm text-[var(--ink,#1c2624)] active:bg-[var(--bg,#eef2f1)]"
            >
              {a.name} <span className="text-xs text-[var(--accent,#2e6e62)]">— dodaj kodo</span>
            </button>
          ))}
        </div>
      )}
      <label className={mobileLabel}>
        Ali nov artikel — naziv
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="npr. Filtek Supreme A2" className={mobileInput} autoFocus />
      </label>
      {request.scan && (
        <div className="flex gap-2">
          {(
            [
              [false, 'Po paketih (LOT, rok)'],
              [true, 'Po količini'],
            ] as [boolean, string][]
          ).map(([value, text]) => (
            <button
              key={text}
              type="button"
              onClick={() => setByQuantity(value)}
              className={`flex-1 rounded-full px-3 py-2 text-sm ${
                byQuantity === value ? 'bg-[var(--accent,#2e6e62)] font-semibold text-white' : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)]'
              }`}
            >
              {text}
            </button>
          ))}
        </div>
      )}
      {packaged && mdrEnabled && (
        <div className="flex flex-col gap-1.5 text-sm text-[var(--ink-soft,#45524f)]">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={trackMdr} onChange={(e) => setTrackMdr(e.target.checked)} className="h-5 w-5" />
            Sledi podatkom MDR (beleži se pri pacientu)
          </label>
          {trackMdr && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={singleUse} onChange={(e) => setSingleUse(e.target.checked)} className="h-5 w-5" />
              En paket za enega pacienta (implantat …)
            </label>
          )}
        </div>
      )}
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={busy || !name.trim()}
          onClick={async () => {
            setBusy(true);
            setError(await onCreate({ name: name.trim(), byQuantity, trackMdr: packaged && mdrEnabled && trackMdr, singleUse: packaged && mdrEnabled && trackMdr && singleUse }));
            setBusy(false);
          }}
          className={`${primaryButton} flex-1`}
        >
          {saveLabel}
        </button>
        <button type="button" onClick={onCancel} className={secondaryButton}>
          {cancelLabel}
        </button>
      </div>
    </Card>
  );
}
