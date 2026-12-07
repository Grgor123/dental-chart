import { useEffect, useMemo, useState } from 'react';
import { parseUdi } from '../../lib/udi';
import { printHtml } from '../../lib/printInvoice';
import { issuerLabel, type Issuer } from '../../hooks/useIssuers';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { useAppNav } from '../../contexts/AppNavContext';
import {
  articleCodeList,
  cancelStockDocument,
  createStockDocument,
  dateSl,
  decimalText,
  deleteStockDraft,
  findArticleByCode,
  findPackagedByOtherCode,
  scanUdiMessage,
  formatNumber,
  formatQty,
  loadCountLines,
  loadStockDocument,
  loadWarehouseBalances,
  loadWarehousePackages,
  parseDecimal,
  postStockDocument,
  saveCountDraft,
  todayLjubljana,
  useArticles,
  type Article,
  type CountLine,
  type StockDocument,
  type StockPackage,
  type Warehouse,
} from '../../hooks/useWarehouse';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ArticleEntry } from './ReceiptEditor';
import { ArticleCode, FIELD_INPUT, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// Skladišče → Inventura (phase 4, migration 074). The count sheet of one
// warehouse: every article with stock, what the books say and what you
// counted. Type a number (or scan: each scan +1); a packaged (UDI) article is
// counted by scanning or ticking its packages. Only counted articles change.
// It can be saved half-done; "Potrdi inventuro" books the differences at the
// average purchase price and writes off packages not found ("manjko").

interface Header {
  warehouseId: string;
  docDate: string;
  note: string;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

export function CountEditor({
  documentId: initialId,
  newWarehouseId,
  issuer,
  warehouses,
  onClose,
}: {
  documentId: string | null;
  newWarehouseId: string;
  issuer: Issuer;
  warehouses: Warehouse[];
  onClose: () => void;
}) {
  const articlesHook = useArticles();
  const { practiceId } = usePracticeContext();
  const { setLeaveGuard } = useAppNav();
  const [documentId, setDocumentId] = useState<string | null>(initialId);
  const [doc, setDoc] = useState<StockDocument | null>(null);
  const [header, setHeader] = useState<Header | null>(null);
  // Quantity articles: the counted text. Packaged: the packages found + "counted" (also with none found).
  const [counts, setCounts] = useState<Map<string, string>>(new Map());
  const [found, setFound] = useState<Map<string, Set<string>>>(new Map());
  const [countedPackaged, setCountedPackaged] = useState<Set<string>>(new Set());
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [postedLines, setPostedLines] = useState<CountLine[]>([]);
  const [balances, setBalances] = useState<Map<string, { quantity: number; value: number }>>(new Map());
  const [packages, setPackages] = useState<Map<string, StockPackage[]>>(new Map());
  const [expanded, setExpanded] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [onlyUncounted, setOnlyUncounted] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);
  const [confirm, setConfirm] = useState<'post' | 'delete' | 'cancel' | 'leave' | null>(null);

  const editable = doc?.status === 'draft';
  const posted = !!doc && doc.status !== 'draft';
  const articleById = useMemo(() => new Map(articlesHook.articles.map((a) => [a.id, a])), [articlesHook.articles]);
  const issuerArticles = useMemo(() => articlesHook.articles.filter((a) => a.issuerId === issuer.id && !a.archived), [articlesHook.articles, issuer.id]);

  function applyLines(lines: CountLine[]) {
    const c = new Map<string, string>();
    const f = new Map<string, Set<string>>();
    const cp = new Set<string>();
    for (const l of lines) {
      if (l.itemId) f.set(l.articleId, new Set([...(f.get(l.articleId) ?? []), l.itemId]));
      else if (articleById.get(l.articleId)?.productCode) cp.add(l.articleId);
      else c.set(l.articleId, decimalText(l.counted ?? 0));
    }
    setCounts(c);
    setFound(f);
    setCountedPackaged(cp);
    setPostedLines(lines);
  }

  useEffect(() => {
    if (articlesHook.loading) return;
    if (!initialId) {
      setDoc({
        id: '',
        issuerId: issuer.id,
        warehouseId: newWarehouseId,
        kind: 'inventory',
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
      setHeader({ warehouseId: newWarehouseId, docDate: todayLjubljana(), note: '' });
      return;
    }
    let cancelled = false;
    void Promise.all([loadStockDocument(initialId), loadCountLines(initialId)]).then(([r, lines]) => {
      if (cancelled) return;
      if (r.error || !r.document) {
        setLoadError(r.error ?? 'Inventure ni mogoče naložiti.');
        return;
      }
      setDoc(r.document);
      setHeader({ warehouseId: r.document.warehouseId, docDate: r.document.docDate, note: r.document.note ?? '' });
      applyLines(lines);
    });
    return () => {
      cancelled = true;
    };
    // Loaded once the articles are there (to tell packaged rows apart).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [articlesHook.loading]);

  const warehouseId = header?.warehouseId ?? null;
  useEffect(() => {
    if (!warehouseId) return;
    let cancelled = false;
    void Promise.all([loadWarehouseBalances(warehouseId), loadWarehousePackages(warehouseId)]).then(([b, p]) => {
      if (cancelled) return;
      setBalances(b);
      setPackages(p);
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

  // ---- What each row expects and what was counted
  const expected = (a: Article) => (a.productCode ? (packages.get(a.id)?.length ?? 0) : (balances.get(a.id)?.quantity ?? 0));
  const isCounted = (a: Article) => (a.productCode ? countedPackaged.has(a.id) || (found.get(a.id)?.size ?? 0) > 0 : counts.has(a.id));
  const countedQty = (a: Article): number | null => {
    if (a.productCode) return isCounted(a) ? (found.get(a.id)?.size ?? 0) : null;
    const text = counts.get(a.id);
    return text === undefined ? null : parseDecimal(text);
  };
  const avgPrice = (a: Article) => {
    const b = balances.get(a.id);
    return b && b.quantity > 0 ? b.value / b.quantity : (a.lastPurchasePrice ?? 0);
  };

  const rows = useMemo(() => {
    if (posted) {
      return postedLines
        .filter((l) => !l.itemId)
        .map((l) => articleById.get(l.articleId))
        .filter((a): a is Article => !!a)
        .sort((x, y) => x.name.localeCompare(y.name, 'sl'));
    }
    return issuerArticles
      .filter(
        (a) =>
          (balances.get(a.id)?.quantity ?? 0) !== 0 || (packages.get(a.id)?.length ?? 0) > 0 || counts.has(a.id) || isCounted(a) || added.has(a.id),
      )
      .sort((x, y) => (x.location ?? '').localeCompare(y.location ?? '', 'sl') || x.name.localeCompare(y.name, 'sl'));
    // isCounted reads counts/found/countedPackaged, all listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [posted, postedLines, articleById, issuerArticles, balances, packages, counts, found, countedPackaged, added]);

  const q = filter.trim().toLowerCase();
  const shownRows = rows.filter(
    (a) => (!q || `${a.sku ?? ''} ${a.name} ${a.location ?? ''} ${articleCodeList(a).join(' ')}`.toLowerCase().includes(q)) && (!onlyUncounted || posted || !isCounted(a)),
  );
  const countedCount = posted ? rows.length : rows.filter(isCounted).length;
  const estimate = rows.reduce((sum, a) => {
    const c = countedQty(a);
    if (c === null) return sum;
    return sum + (c - expected(a)) * avgPrice(a);
  }, 0);

  function markDirty() {
    setDirty(true);
    setMessage(null);
  }

  function setCount(articleId: string, text: string | undefined) {
    setCounts((m) => {
      const next = new Map(m);
      if (text === undefined) next.delete(articleId);
      else next.set(articleId, text);
      return next;
    });
    markDirty();
  }

  function togglePackage(articleId: string, itemId: string, on: boolean) {
    setFound((m) => {
      const next = new Map(m);
      const set = new Set(next.get(articleId) ?? []);
      if (on) set.add(itemId);
      else set.delete(itemId);
      next.set(articleId, set);
      return next;
    });
    setCountedPackaged((s) => new Set(s).add(articleId));
    markDirty();
  }

  function handleCode(text: string): boolean {
    if (!header) return true;
    const scan = parseUdi(text);
    if (scan) {
      const packaged = issuerArticles.find((a) => a.codeType === scan.codeType && a.productCode === scan.productCode);
      if (packaged) {
        const match = (packages.get(packaged.id) ?? []).find(
          (p) =>
            !found.get(packaged.id)?.has(p.id) &&
            (!scan.lot || p.lot === scan.lot) &&
            (!scan.serial || p.serial === scan.serial) &&
            (!scan.expiry || p.expiryDate === scan.expiry),
        );
        if (match) {
          togglePackage(packaged.id, match.id, true);
          setMessage({ text: `✓ ${packaged.name}: najden paket LOT ${match.lot ?? '—'} (${(found.get(packaged.id)?.size ?? 0) + 1} od ${expected(packaged)})`, error: false });
        } else {
          setMessage({
            text: `${packaged.name}${scan.lot ? ` LOT ${scan.lot}` : ''}: tega paketa ni v evidenci zaloge (ali je že preštet). Če je res tu, ga vnesite s prevzemom.`,
            error: true,
          });
        }
        return true;
      }
    }
    const article = findArticleByCode(issuerArticles, text);
    if (article) {
      const next = (countedQty(article) ?? 0) + 1;
      setCount(article.id, decimalText(next));
      setAdded((s) => new Set(s).add(article.id));
      setMessage({ text: `✓ ${article.name}: prešteto ${formatQty(next)}`, error: false });
      return true;
    }
    const byOtherCode = findPackagedByOtherCode(issuerArticles, text);
    if (byOtherCode) {
      setMessage({ text: scanUdiMessage(byOtherCode), error: true });
      return true;
    }
    if (scan || /^\d{8,14}$/.test(text.replace(/\s/g, ''))) {
      setMessage({ text: 'Te kode ni med artikli tega izdajatelja.', error: true });
      return true;
    }
    return false;
  }

  function linesToSave() {
    const lines: { articleId: string; itemId: string | null; counted: number | null }[] = [];
    for (const a of rows) {
      if (!isCounted(a)) continue;
      if (a.productCode) {
        const set = found.get(a.id) ?? new Set<string>();
        lines.push({ articleId: a.id, itemId: null, counted: set.size });
        for (const itemId of set) lines.push({ articleId: a.id, itemId, counted: null });
      } else {
        lines.push({ articleId: a.id, itemId: null, counted: Math.max(0, parseDecimal(counts.get(a.id) ?? '') ?? 0) });
      }
    }
    return lines;
  }

  function validate(): string | null {
    for (const a of rows) {
      if (a.productCode || !counts.has(a.id)) continue;
      const v = parseDecimal(counts.get(a.id) ?? '');
      if (v === null || v < 0) return `${a.name}: vpišite število (ali izbrišite polje, če artikla ne štejete).`;
    }
    return null;
  }

  async function save(): Promise<string | null> {
    if (!header) return null;
    const problem = validate();
    if (problem) {
      setMessage({ text: problem, error: true });
      return null;
    }
    setBusy(true);
    let id = documentId;
    if (!id) {
      const created = await createStockDocument(practiceId, issuer.id, header.warehouseId, 'inventory');
      if (created.error || !created.id) {
        setBusy(false);
        setMessage({ text: created.error ?? 'Inventure ni mogoče shraniti.', error: true });
        return null;
      }
      id = created.id;
      setDocumentId(id);
    }
    const r = await saveCountDraft(id, header, linesToSave());
    setBusy(false);
    if (r.error) {
      setMessage({ text: r.error, error: true });
      return null;
    }
    setDirty(false);
    return id;
  }

  async function reload(id: string) {
    const [r, lines] = await Promise.all([loadStockDocument(id), loadCountLines(id)]);
    if (r.document) setDoc(r.document);
    applyLines(lines);
  }

  async function post() {
    setConfirm(null);
    const id = await save();
    if (!id) return;
    setBusy(true);
    const r = await postStockDocument(id);
    setBusy(false);
    if (r.error) {
      setMessage({ text: r.error, error: true });
      return;
    }
    await reload(id);
    setMessage({ text: `✓ Inventura ${r.number} je potrjena — razlike so knjižene.`, error: false });
  }

  async function cancelCount() {
    setConfirm(null);
    if (!documentId) return;
    setBusy(true);
    const r = await cancelStockDocument(documentId);
    setBusy(false);
    if (r.error) {
      setMessage({ text: r.error, error: true });
      return;
    }
    await reload(documentId);
    setMessage({ text: '✓ Inventura je stornirana — zaloga je spet taka kot pred njo.', error: false });
  }

  async function removeDraft() {
    setConfirm(null);
    if (!documentId) {
      setDirty(false);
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

  /** The printable count sheet: no expected quantities (counting "blind" is more accurate). */
  function printSheet() {
    const warehouse = warehouses.find((w) => w.id === header?.warehouseId)?.name ?? '';
    const body = rows
      .map((a) => {
        const pk = a.productCode ? (packages.get(a.id) ?? []) : [];
        return (
          `<tr><td>${escapeHtml(a.sku ?? '')}</td><td>${escapeHtml(a.name)}</td><td class="code">${escapeHtml(articleCodeList(a).join(', '))}</td><td>${escapeHtml(a.location ?? '')}</td><td>${escapeHtml(a.unit)}</td><td class="box"></td></tr>` +
          pk
            .map(
              (p) =>
                `<tr class="pk"><td></td><td colspan="2">☐ LOT ${escapeHtml(p.lot ?? '—')}${p.expiryDate ? ` · rok ${dateSl(p.expiryDate)}` : ''}${p.serial ? ` · SN ${escapeHtml(p.serial)}` : ''}</td><td></td><td></td><td></td></tr>`,
            )
            .join('')
        );
      })
      .join('');
    void printHtml(`<!doctype html><html><head><meta charset="utf-8"><title>Popisni list</title><style>
      @page { size: A4; margin: 14mm; }
      body { font-family: Arial, sans-serif; font-size: 10pt; color: #000; }
      h1 { font-size: 14pt; margin: 0 0 2mm; }
      p { margin: 0 0 4mm; }
      table { width: 100%; border-collapse: collapse; }
      th, td { border-bottom: 1px solid #999; padding: 1.6mm 1.5mm; text-align: left; vertical-align: top; }
      th { border-bottom: 1.5px solid #000; font-size: 9pt; }
      td.box { width: 28mm; border-left: 1px solid #999; }
      tr.pk td { font-size: 8.5pt; border-bottom: 1px dotted #bbb; }
      td.code { font-family: monospace; font-size: 8pt; }
      tr { page-break-inside: avoid; }
    </style></head><body>
      <h1>Popisni list — ${escapeHtml(issuerLabel(issuer))}</h1>
      <p>${escapeHtml(warehouse)} · ${dateSl(header?.docDate ?? todayLjubljana())} · Popisal: ______________________</p>
      <table><thead><tr><th>Šifra</th><th>Artikel</th><th>Koda</th><th>Lokacija</th><th>Enota</th><th>Prešteto</th></tr></thead><tbody>${body}</tbody></table>
    </body></html>`);
  }

  if (loadError) return <Notice error>{loadError}</Notice>;
  if (!doc || !header) return <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>;

  const label = 'flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]';
  const activeWarehouses = warehouses.filter((w) => !w.archived || w.id === header.warehouseId);
  const uncounted = rows.length - countedCount;
  const postedByArticle = new Map(postedLines.filter((l) => !l.itemId).map((l) => [l.articleId, l]));

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" onClick={() => (dirty ? setConfirm('leave') : onClose())} className="text-sm text-[var(--accent,#2e6e62)] hover:underline">
          ← Nazaj na inventure
        </button>
        <div className="flex flex-wrap items-center gap-2">
          {editable && (
            <button type="button" onClick={printSheet} className={SECONDARY_BUTTON}>
              Natisni popisni list
            </button>
          )}
          {editable ? (
            <>
              <button type="button" disabled={busy} onClick={() => setConfirm('delete')} className={`${SECONDARY_BUTTON} text-[var(--danger,#b3261e)]`}>
                {documentId ? 'Izbriši osnutek' : 'Zavrzi'}
              </button>
              <button
                type="button"
                disabled={busy || !dirty}
                onClick={async () => {
                  if (await save()) setMessage({ text: '✓ Shranjeno — s štetjem lahko nadaljujete kasneje.', error: false });
                }}
                className={SECONDARY_BUTTON}
              >
                Shrani
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const problem = validate() ?? (countedCount === 0 ? 'Nič še ni prešteto.' : null);
                  if (problem) setMessage({ text: problem, error: true });
                  else setConfirm('post');
                }}
                className={PRIMARY_BUTTON}
              >
                Potrdi inventuro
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
        <h2 className="text-xl font-semibold text-[var(--ink,#1c2624)]">Inventura {doc.number ?? '— v teku'}</h2>
        <span className="text-sm text-[var(--ink-soft,#45524f)]">{issuerLabel(issuer)}</span>
        {doc.status === 'cancelled' && (
          <span className="rounded bg-[var(--danger-bg,#fdecea)] px-2 py-0.5 text-xs font-semibold text-[var(--danger,#b3261e)]">Stornirana</span>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-3">
        <label className={label}>
          Datum
          {editable ? (
            <input type="date" value={header.docDate} max={todayLjubljana()} onChange={(e) => e.target.value && (setHeader({ ...header, docDate: e.target.value }), markDirty())} className={FIELD_INPUT} />
          ) : (
            <span className="text-sm text-[var(--ink,#1c2624)]">{dateSl(header.docDate)}</span>
          )}
        </label>
        {activeWarehouses.length > 1 && (
          <label className={label}>
            Skladišče
            {editable && countedCount === 0 ? (
              <select value={header.warehouseId} onChange={(e) => (setHeader({ ...header, warehouseId: e.target.value }), markDirty())} className={FIELD_INPUT}>
                {activeWarehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-sm text-[var(--ink,#1c2624)]">{warehouses.find((w) => w.id === header.warehouseId)?.name}</span>
            )}
          </label>
        )}
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Išči artikel …" className={`${FIELD_INPUT} w-52`} />
        {editable && (
          <label className="flex items-center gap-1.5 pb-2 text-xs text-[var(--ink-soft,#45524f)]">
            <input type="checkbox" checked={onlyUncounted} onChange={(e) => setOnlyUncounted(e.target.checked)} />
            Samo še nepreštete
          </label>
        )}
        <span className="pb-2 text-xs text-[var(--ink-soft,#45524f)]">
          {posted ? `${rows.length} preštetih artiklov` : `Prešteto ${countedCount} od ${rows.length}`} · razlika{' '}
          <strong className={(posted ? (doc.totalCost ?? 0) : estimate) < 0 ? 'text-[var(--danger,#b3261e)]' : ''}>
            {formatNumber(posted ? (doc.totalCost ?? 0) : estimate)} €
          </strong>
        </span>
      </div>

      {editable && (
        <ArticleEntry
          articles={issuerArticles}
          disabled={busy}
          onCode={handleCode}
          onPick={(a) => {
            setAdded((s) => new Set(s).add(a.id));
            setFilter(a.name);
          }}
          onNotFound={(text) => setMessage({ text: `»${text}« ni med artikli tega izdajatelja.`, error: true })}
        />
      )}
      {message && <Notice error={message.error}>{message.text}</Notice>}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[820px] text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
              <th className="py-1.5 pr-3">Šifra</th>
              <th className="py-1.5 pr-3">Artikel</th>
              <th className="py-1.5 pr-3">Koda</th>
              <th className="py-1.5 pr-3">Lokacija</th>
              <th className="py-1.5 pr-3 text-right">Po evidenci</th>
              <th className="py-1.5 pr-3 text-right">Prešteto</th>
              <th className="py-1.5 pr-3 text-right">Razlika</th>
              <th className="py-1.5 pr-3 text-right">Vrednost razlike</th>
            </tr>
          </thead>
          <tbody>
            {shownRows.length === 0 && (
              <tr>
                <td colSpan={8} className="py-3 text-sm italic text-[var(--muted,#6f7c79)]">
                  {rows.length ? 'Ni zadetkov.' : 'V tem skladišču ni zaloge. Artikel, ki ga najdete, skenirajte ali poiščite zgoraj.'}
                </td>
              </tr>
            )}
            {shownRows.map((a) => {
              const p = postedByArticle.get(a.id);
              const exp = posted ? (p?.expected ?? 0) : expected(a);
              const cnt = posted ? (p?.counted ?? 0) : countedQty(a);
              const diff = posted ? (p?.difference ?? 0) : cnt === null ? null : cnt - exp;
              const value = posted ? (p?.value ?? 0) : diff === null ? null : diff * avgPrice(a);
              const counted = posted || isCounted(a);
              const pk = packages.get(a.id) ?? [];
              return (
                <tr key={a.id} className={`border-b border-[var(--line,#ccd6d4)] align-top ${counted ? '' : 'bg-[#fbfaf5]'}`}>
                  <td className="py-1.5 pr-3 font-semibold">{a.sku ?? ''}</td>
                  <td className="py-1.5 pr-3">
                    {a.name}
                    {a.productCode && <span className="ml-1.5 text-[10px] font-semibold text-[var(--accent,#2e6e62)]">LOT</span>}
                    {editable && a.productCode && (
                      <span className="mt-0.5 flex flex-wrap gap-2 text-xs">
                        <button type="button" onClick={() => setExpanded(expanded === a.id ? null : a.id)} className="text-[var(--accent,#2e6e62)] hover:underline">
                          {expanded === a.id ? 'Skrij pakete' : `Paketi (${pk.length})`}
                        </button>
                        {!isCounted(a) && (
                          <button
                            type="button"
                            onClick={() => {
                              setCountedPackaged((s) => new Set(s).add(a.id));
                              markDirty();
                            }}
                            className="text-[var(--muted,#6f7c79)] hover:underline"
                          >
                            nobenega ni
                          </button>
                        )}
                      </span>
                    )}
                    {editable && a.productCode && expanded === a.id && (
                      <ul className="mt-1 flex flex-col gap-0.5 text-xs">
                        {pk.length === 0 && <li className="italic text-[var(--muted,#6f7c79)]">Po evidenci ni paketov.</li>}
                        {pk.map((item) => (
                          <li key={item.id}>
                            <label className="flex items-center gap-2">
                              <input type="checkbox" checked={!!found.get(a.id)?.has(item.id)} onChange={(e) => togglePackage(a.id, item.id, e.target.checked)} />
                              LOT <span className="font-mono">{item.lot ?? '—'}</span>
                              {item.expiryDate && <span className="text-[var(--ink-soft,#45524f)]">rok {dateSl(item.expiryDate)}</span>}
                              {item.serial && <span className="text-[var(--muted,#6f7c79)]">SN {item.serial}</span>}
                            </label>
                          </li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td className="py-1.5 pr-3">
                    <ArticleCode article={a} />
                  </td>
                  <td className="py-1.5 pr-3 text-[var(--ink-soft,#45524f)]">{a.location ?? ''}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">
                    {formatQty(exp)} <span className="text-xs text-[var(--muted,#6f7c79)]">{a.unit}</span>
                  </td>
                  <td className="py-1.5 pr-3 text-right">
                    {editable && !a.productCode ? (
                      <input
                        value={counts.get(a.id) ?? ''}
                        inputMode="decimal"
                        placeholder="—"
                        onChange={(e) => setCount(a.id, e.target.value === '' ? undefined : e.target.value)}
                        className={`${FIELD_INPUT} w-20 text-right`}
                      />
                    ) : (
                      <span className="tabular-nums">{cnt === null ? '—' : formatQty(cnt)}</span>
                    )}
                  </td>
                  <td
                    className={`py-1.5 pr-3 text-right font-semibold tabular-nums ${
                      diff === null || diff === 0 ? 'text-[var(--muted,#6f7c79)]' : diff < 0 ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'
                    }`}
                  >
                    {diff === null ? '' : diff === 0 ? '✓' : `${diff > 0 ? '+' : ''}${formatQty(diff)}`}
                  </td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{value === null || diff === 0 ? '' : formatNumber(value)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {editable && (
        <p className="text-xs text-[var(--muted,#6f7c79)]">
          Vpišite, koliko ste prešteli (ali skenirajte — vsak sken +1). Pakete z UDI kodo skenirajte ali jih odkljukajte. Spremenijo se le preštete
          vrstice; prazno polje pomeni »ni preštet«. Razlike se ob potrditvi knjižijo po povprečni nabavni ceni; paketi, ki jih ni, se odpišejo kot
          manjko.
        </p>
      )}

      {confirm === 'post' && (
        <ConfirmDialog confirmLabel="Potrdi inventuro" onCancel={() => setConfirm(null)} onConfirm={() => void post()}>
          Potrdim inventuro? Razlike se knjižijo na zalogo (ocena {formatNumber(estimate)} €); manjkajoči paketi se odpišejo.
          {uncounted > 0 && ` ${uncounted} ${uncounted === 1 ? 'artikel ni preštet' : 'artiklov ni preštetih'} — ostanejo nespremenjeni.`}
        </ConfirmDialog>
      )}
      {confirm === 'cancel' && (
        <ConfirmDialog confirmLabel="Storniraj" onCancel={() => setConfirm(null)} onConfirm={() => void cancelCount()}>
          Storniram inventuro {doc.number}? Vse njene razlike se razveljavijo, odpisani paketi se vrnejo na zalogo.
        </ConfirmDialog>
      )}
      {confirm === 'delete' && (
        <ConfirmDialog confirmLabel={documentId ? 'Izbriši' : 'Zavrzi'} onCancel={() => setConfirm(null)} onConfirm={() => void removeDraft()}>
          {documentId ? 'Izbrišem to inventuro (osnutek)? Preštete količine se izgubijo.' : 'Zavržem štetje? Ni še shranjeno.'}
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
          Štetje ni shranjeno in se bo izgubilo. Zapustim brez shranjevanja?
        </ConfirmDialog>
      )}
    </div>
  );
}
