import { useEffect, useMemo, useRef, useState } from 'react';
import { parseUdi, type ParsedUdi } from '../../../lib/udi';
import {
  addArticleCode,
  createReceipt,
  dateSl,
  findArticleByCode,
  formatQty,
  lastPurchase,
  loadStockDocument,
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
import { Card, MessageCard, ScanControls, mobileInput, mobileLabel, primaryButton, secondaryButton, type Message } from './parts';

// Skeniraj → "Prevzem": a delivery scanned box after box into a DRAFT receipt
// (the same document as Skladišče → Dokumenti → Prevzem). The same rules as
// the receipt editor (ReceiptEditor.tsx): a UDI package keeps its LOT /
// expiry / SN, the same article again = quantity + 1, an unknown code is
// named here (or added to an article you already have — another producer),
// the price is prefilled from the last purchase. Saved automatically; the
// supplier's invoice, prices and "Potrdi prevzem" are finished on the computer.

type ArticlesHook = ReturnType<typeof useArticles>;

interface NewArticleRequest {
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
    note: doc.note ?? '',
    discountPercent: doc.discountPercent,
    extraCosts: doc.extraCosts,
    extraCostsVatRate: doc.extraCostsVatRate,
    vatAdjustment: doc.vatAdjustment,
    invoiceTotal: doc.invoiceTotal,
  };
}

export function ReceiptMode({ issuers, articlesHook, mdrEnabled }: { issuers: Issuer[]; articlesHook: ArticlesHook; mdrEnabled: boolean }) {
  const [issuerId, setIssuerId] = useState<string | null>(null);
  const issuer = issuers.find((i) => i.id === issuerId) ?? issuers.find((i) => i.isDefault) ?? issuers[0] ?? null;
  const { warehouses } = useWarehouses();
  const issuerWarehouses = warehouses.filter((w) => w.issuerId === issuer?.id && !w.archived);
  const docs = useStockDocuments(issuer?.id ?? null);
  const drafts = docs.documents.filter((d) => d.kind === 'receipt' && d.status === 'draft');
  const { suppliers } = useSuppliers();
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
        supplierName={suppliers.find((s) => s.id === session.header.supplierId)?.name ?? null}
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
        <label className={mobileLabel}>
          Dobavitelj (lahko pozneje na računalniku)
          <select value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={mobileInput}>
            <option value="">—</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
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
  supplierName,
  onDone,
}: {
  issuer: Issuer;
  articlesHook: ArticlesHook;
  mdrEnabled: boolean;
  initial: { documentId: string | null; header: DraftHeader; lines: DocumentLine[] };
  warehouseName: string;
  supplierName: string | null;
  onDone: (message: string | null) => void;
}) {
  const { practiceId } = usePracticeContext();
  const [documentId, setDocumentId] = useState(initial.documentId);
  const [lines, setLines] = useState<DocumentLine[]>(initial.lines);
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
    }
    const r = await saveStockDraft(id, initial.header, linesRef.current);
    setSaving(false);
    if (r.error) {
      setMessage({ text: r.error, tone: 'error' });
      return false;
    }
    setDirty(false);
    return true;
  }

  // Saved a moment after every change, so nothing is lost on the phone.
  useEffect(() => {
    if (!dirty || saving) return;
    const t = window.setTimeout(() => void save(), 1500);
    return () => window.clearTimeout(t);
    // save() reads the latest lines through the ref.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, lines, saving]);

  function setQty(key: string, qty: number) {
    setLines((list) => (qty <= 0 ? list.filter((l) => l.key !== key) : list.map((l) => (l.key === key ? { ...l, quantity: qty } : l))));
    setDirty(true);
  }

  async function addArticle(article: Article, scan: ParsedUdi | null) {
    if (article.issuerId !== issuer.id) {
      setMessage({ text: `»${article.name}« pripada drugemu izdajatelju — prevzemite ga v njegovem skladišču.`, tone: 'error' });
      return;
    }
    const lot = scan?.lot ?? null;
    const expiry = scan?.expiry ?? null;
    const serial = scan?.serial ?? null;
    const current = linesRef.current;
    const same = current.find(
      (l) => l.articleId === article.id && (article.productCode ? !serial && !l.serial && l.lot === lot && l.expiryDate === expiry : true)
    );
    if (same) {
      setQty(same.key, same.quantity + 1);
      setMessage({ text: `✓ ${article.name}: ${formatQty(same.quantity + 1)} ${article.unit}`, tone: 'ok' });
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
      quantity: 1,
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
    setLines((list) => [...list, line]);
    setDirty(true);
    setMessage({
      text: `✓ ${article.name}${lot ? `, LOT ${lot}` : ''}${expiry ? `, rok ${dateSl(expiry)}` : ''}${serial ? `, SN ${serial}` : ''}${
        isExpired(expiry) ? ' — POTEKEL!' : ''
      }`,
      tone: isExpired(expiry) ? 'warn' : 'ok',
    });
  }

  function handleScan(text: string) {
    setMessage(null);
    const scan = parseUdi(text);
    if (scan) {
      const known = articlesHook.articles.find((a) => a.codeType === scan.codeType && a.productCode === scan.productCode);
      const byQuantity = findArticleByCode(issuerArticles, text) ?? findArticleByCode(articlesHook.articles, text);
      if (known) void addArticle(known, scan);
      else if (byQuantity) void addArticle(byQuantity, null);
      else setNewArticle({ scan, ean: null });
      return;
    }
    const digits = text.replace(/\s/g, '');
    if (/^\d{8,14}$/.test(digits)) {
      const known = findArticleByCode(issuerArticles, digits) ?? findArticleByCode(articlesHook.articles, digits);
      if (known) void addArticle(known, null);
      else setNewArticle({ scan: null, ean: digits });
      return;
    }
    setMessage({ text: 'To ni koda UDI ali EAN.', tone: 'error' });
  }

  const total = lines.reduce((s, l) => s + l.quantity, 0);

  return (
    <div className="flex flex-col gap-3">
      <Card>
        <div className="text-base font-semibold text-[var(--ink,#1c2624)]">Prevzem{documentId ? ' (osnutek)' : ''}</div>
        <div className="text-xs text-[var(--muted,#6f7c79)]">
          {[issuerLabel(issuer), warehouseName, supplierName ?? 'dobavitelj še ni izbran'].filter(Boolean).join(' · ')}
        </div>
      </Card>
      <ScanControls
        onScan={handleScan}
        continuous
        closeCamera={!!newArticle}
        disabled={!!newArticle}
        label="Skeniraj škatle"
        status={<MessageCard message={message} />}
      />
      {!newArticle && <MessageCard message={message} />}
      {newArticle && (
        <NewArticleCard
          request={newArticle}
          mdrEnabled={mdrEnabled}
          existing={issuerArticles.filter((a) => !a.productCode)}
          onCancel={() => setNewArticle(null)}
          onAttach={async (article) => {
            const r = await addArticleCode(practiceId, article.id, newArticle.scan?.raw ?? newArticle.ean ?? '');
            if (r.error) return r.error;
            articlesHook.reload();
            setNewArticle(null);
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
                <li key={l.key} className="flex items-center gap-2 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-[var(--ink,#1c2624)]">{a?.name ?? 'artikel'}</div>
                    {(l.lot || l.expiryDate || l.serial) && (
                      <div className="text-xs text-[var(--ink-soft,#45524f)]">
                        {[l.lot ? `LOT ${l.lot}` : null, l.serial ? `SN ${l.serial}` : null].filter(Boolean).join(' · ')}
                        {l.expiryDate && (
                          <span className={isExpired(l.expiryDate) ? 'font-semibold text-[var(--danger,#b3261e)]' : ''}>
                            {' '}
                            · rok {dateSl(l.expiryDate)}
                          </span>
                        )}
                      </div>
                    )}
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
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <p className="px-1 text-xs text-[var(--muted,#6f7c79)]">
        {saving ? 'Shranjujem …' : dirty ? 'Neshranjene spremembe …' : documentId ? 'Osnutek je shranjen.' : ''} Ceno, račun dobavitelja in »Potrdi prevzem«
        dokončate na računalniku (Skladišče → Dokumenti).
      </p>
      <button
        type="button"
        disabled={saving}
        onClick={async () => {
          if (lines.length === 0 && !documentId) {
            onDone(null);
            return;
          }
          if (dirty && !(await save())) return;
          onDone(`✓ Osnutek prevzema je shranjen (${lines.length} vrstic) — dokončajte ga na računalniku.`);
        }}
        className={primaryButton}
      >
        Končano
      </button>
    </div>
  );
}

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
  existing: Article[];
  onAttach: (article: Article) => Promise<string | null>;
  onCreate: (fields: { name: string; byQuantity: boolean; trackMdr: boolean; singleUse: boolean }) => Promise<string | null>;
  onCancel: () => void;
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
      {existing.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-dashed border-[var(--line,#ccd6d4)] p-2">
          <span className="text-sm text-[var(--ink,#1c2624)]">Je to artikel, ki ga že imate (drug proizvajalec)?</span>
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
          Shrani in dodaj
        </button>
        <button type="button" onClick={onCancel} className={secondaryButton}>
          Preskoči
        </button>
      </div>
    </Card>
  );
}
