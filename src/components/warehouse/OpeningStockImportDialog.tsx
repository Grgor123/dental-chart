import { useEffect, useMemo, useState } from 'react';
import type { Issuer } from '../../hooks/useIssuers';
import { usePracticeContext } from '../../contexts/PracticeContext';
import { downloadText, readSpreadsheet, type Sheet } from '../../lib/spreadsheet';
import {
  createStockDocument,
  deleteStockDraft,
  findArticleByCode,
  formatNumber,
  formatQty,
  loadWarehouseBalances,
  postStockDocument,
  saveStockDraft,
  todayLjubljana,
  useArticles,
  type Article,
  type DocumentLine,
  type Warehouse,
} from '../../hooks/useWarehouse';
import { FIELD_INPUT, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// Skladišče → Dokumenti → "Uvozi začetno stanje" (migration 075, Gregor:
// switching over from Čebelica). A CSV / Excel list of articles with their
// quantity and purchase value becomes one posted "Začetno stanje" document.
// Rows match this issuer's articles by šifra, else a code (EAN …), else name;
// missing articles can be created (kept by quantity). Nothing is saved until
// "Knjiži začetno stanje"; rows with errors are skipped.

const HEADERS = {
  sku: ['sifra', 'koda', 'sifraartikla'],
  name: ['naziv', 'artikel', 'opis', 'ime', 'nazivartikla'],
  unit: ['enota', 'em', 'enotamere'],
  ean: ['ean', 'crtnakoda', 'barcode'],
  qty: ['kolicina', 'zaloga', 'stanje', 'kol', 'kolicinanazalogi', 'nazalogi'],
  value: ['vrednost', 'nabavnavrednost', 'vrednostzaloge', 'znesek', 'skupaj'],
  price: ['nabavnacena', 'povprecnacena', 'povpnabcena', 'povprecnanabavnacena', 'nabcena', 'cena'],
} as const;

const TEMPLATE =
  '﻿' +
  ['sifra;naziv;enota;ean;kolicina;nabavna_vrednost', 'CS1009;Krtačka čop. Curaprox CS 1009;kos;;12;51,12', 'GZ100;Gaza 5x5 cm;pak;;4;10,00'].join('\r\n') +
  '\r\n';

function norm(h: string): string {
  return h
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function parseNumber(text: string): number | null {
  const n = text
    .replace(/[\s€]/g, '')
    .replace(/\.(?=\d{3}(\D|$))/g, '')
    .replace(',', '.');
  if (n === '') return null;
  const v = Number(n);
  return Number.isFinite(v) ? v : null;
}

interface Row {
  line: number;
  sku: string;
  name: string;
  unit: string;
  ean: string;
  quantity: number;
  value: number;
  article: Article | null;
  problem: string | null;
}

function buildRows(sheet: Sheet, articles: Article[]): { rows: Row[]; error?: string } {
  if (sheet.length < 2) return { rows: [], error: 'Datoteka nima vrstic (prva vrstica mora biti glava stolpcev).' };
  const headers = sheet[0].map(norm);
  const col = Object.fromEntries(
    Object.entries(HEADERS).map(([k, aliases]) => [k, headers.findIndex((h) => (aliases as readonly string[]).includes(h))]),
  ) as Record<keyof typeof HEADERS, number>;
  if (col.name < 0 && col.sku < 0) return { rows: [], error: 'Ni stolpca »šifra« ne »naziv«. Prenesite predlogo in uporabite njene stolpce.' };
  if (col.qty < 0) return { rows: [], error: 'Ni stolpca »količina« (ali »zaloga«, »stanje«).' };
  const seen = new Set<string>();
  const rows: Row[] = [];
  sheet.slice(1).forEach((cells, i) => {
    const cell = (k: keyof typeof HEADERS) => (col[k] >= 0 ? (cells[col[k]] ?? '').trim() : '');
    const sku = cell('sku');
    const name = cell('name');
    const ean = cell('ean').replace(/\s/g, '');
    if (!sku && !name && !cell('qty')) return;
    const quantity = parseNumber(cell('qty'));
    const price = parseNumber(cell('price'));
    let value = parseNumber(cell('value'));
    if (value === null && price !== null && quantity !== null) value = Math.round(price * quantity * 100) / 100;
    const article =
      (sku && articles.find((a) => a.sku?.toLowerCase() === sku.toLowerCase())) ||
      (ean && findArticleByCode(articles, ean, true)) ||
      (name && articles.find((a) => a.name.toLowerCase() === name.toLowerCase())) ||
      null;
    let problem: string | null = null;
    if (quantity === null) problem = 'manjka količina';
    else if (quantity <= 0) problem = 'količina 0 — preskočeno';
    else if (value !== null && value < 0) problem = 'negativna vrednost';
    else if (ean && !/^\d{8,14}$/.test(ean)) problem = 'EAN mora imeti 8–14 števk';
    else if (!article && !name) problem = 'artikla ni — za novega manjka naziv';
    else if (article?.productCode) problem = 'vodi se po paketih (UDI) — pakete prevzemite s skeniranjem';
    const key = article?.id ?? (sku || name).toLowerCase();
    if (!problem && seen.has(key)) problem = 'podvojen artikel v datoteki';
    seen.add(key);
    rows.push({
      line: i + 2,
      sku,
      name: article?.name ?? name,
      unit: cell('unit') || article?.unit || 'kos',
      ean,
      quantity: quantity ?? 0,
      value: value ?? 0,
      article,
      problem,
    });
  });
  return { rows };
}

export function OpeningStockImportDialog({
  issuer,
  warehouses,
  onDone,
  onClose,
}: {
  issuer: Issuer;
  warehouses: Warehouse[];
  onDone: (text: string) => void;
  onClose: () => void;
}) {
  const articlesHook = useArticles();
  const { practiceId } = usePracticeContext();
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [fileName, setFileName] = useState('');
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? '');
  const [docDate, setDocDate] = useState(todayLjubljana());
  const [createMissing, setCreateMissing] = useState(true);
  const [newForSale, setNewForSale] = useState(true);
  const [balances, setBalances] = useState<Map<string, { quantity: number; value: number }>>(new Map());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!warehouseId) return;
    void loadWarehouseBalances(warehouseId).then(setBalances);
  }, [warehouseId]);

  const issuerArticles = useMemo(() => articlesHook.articles.filter((a) => a.issuerId === issuer.id && !a.archived), [articlesHook.articles, issuer.id]);
  const built = useMemo(() => (sheet ? buildRows(sheet, issuerArticles) : null), [sheet, issuerArticles]);
  const rows = built?.rows ?? [];
  const usable = rows.filter((r) => !r.problem && (r.article || createMissing));
  const toCreate = usable.filter((r) => !r.article).length;
  const total = usable.reduce((s, r) => s + r.value, 0);
  const alreadyInStock = usable.filter((r) => r.article && (balances.get(r.article.id)?.quantity ?? 0) !== 0).length;

  async function pick(file: File) {
    setError(null);
    try {
      setSheet(await readSpreadsheet(file));
      setFileName(file.name);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Datoteke ni mogoče prebrati.');
    }
  }

  async function book() {
    if (!usable.length) return setError('Ni vrstic za uvoz.');
    setBusy(true);
    setError(null);
    // Missing articles first (kept by quantity).
    const ids = new Map<Row, string>();
    for (const r of usable) {
      if (r.article) {
        ids.set(r, r.article.id);
        continue;
      }
      const created = await articlesHook.create(issuer.id, {
        name: r.name,
        sku: r.sku || null,
        unit: r.unit,
        ean: r.ean || null,
        forSale: newForSale,
        consumable: !newForSale,
      });
      if (created.error || !created.article) {
        setBusy(false);
        return setError(`Vrstica ${r.line} (${r.name}): ${created.error ?? 'artikla ni mogoče ustvariti'}`);
      }
      ids.set(r, created.article.id);
    }
    const doc = await createStockDocument(practiceId, issuer.id, warehouseId, 'opening');
    if (doc.error || !doc.id) {
      setBusy(false);
      return setError(doc.error ?? 'Dokumenta ni mogoče ustvariti.');
    }
    const lines: DocumentLine[] = usable.map((r, i) => ({
      key: String(i),
      articleId: ids.get(r)!,
      quantity: r.quantity,
      unitPrice: Math.round((r.value / r.quantity) * 10000) / 10000,
      discountPercent: 0,
      vatRate: 0,
      lot: null,
      serial: null,
      expiryDate: null,
      productionDate: null,
      rawCode: null,
      itemId: null,
      netAmount: Math.round(r.value * 100) / 100,
      lineNet: null,
      lineVat: null,
      lineCost: null,
    }));
    const saved = await saveStockDraft(
      doc.id,
      {
        warehouseId,
        docDate,
        supplierId: null,
        supplierDocNumber: '',
        supplierDocDate: '',
        deliveryNoteNumber: '',
        note: `Uvoz začetnega stanja${fileName ? ` iz datoteke ${fileName}` : ''}.`,
        discountPercent: 0,
        extraCosts: 0,
        extraCostsVatRate: 0,
        vatAdjustment: 0,
        invoiceTotal: null,
      },
      lines,
    );
    const posted = saved.error ? { error: saved.error } : await postStockDocument(doc.id);
    setBusy(false);
    if (posted.error || !('number' in posted)) {
      await deleteStockDraft(doc.id);
      return setError(posted.error ?? 'Knjiženje ni uspelo.');
    }
    onDone(
      `✓ Začetno stanje ${posted.number}: ${usable.length} artiklov, ${formatNumber(total)} €${toCreate ? ` (${toCreate} novih artiklov)` : ''}.`,
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-5xl flex-col gap-3 overflow-hidden rounded-md bg-[var(--surface,#fff)] p-5 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[var(--ink,#1c2624)]">Uvoz začetnega stanja</h2>
            <p className="max-w-3xl text-xs text-[var(--ink-soft,#45524f)]">
              Datoteka CSV ali Excel (npr. izvoz zaloge iz Čebelice) s stolpci šifra / naziv, količina in nabavna vrednost (ali nabavna cena).
              Zaloga se knjiži kot en dokument »Začetno stanje« in se prišteje k obstoječi.
            </p>
          </div>
          <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
            Zapri
          </button>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
            Datoteka
            <input type="file" accept=".csv,.xlsx,text/csv" onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} className="text-sm" />
          </label>
          <button type="button" onClick={() => downloadText('predloga-zacetno-stanje.csv', TEMPLATE)} className={`${SECONDARY_BUTTON} text-xs`}>
            Prenesi predlogo
          </button>
          {warehouses.length > 1 && (
            <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
              Skladišče
              <select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} className={FIELD_INPUT}>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
            Datum stanja
            <input type="date" value={docDate} max={todayLjubljana()} onChange={(e) => e.target.value && setDocDate(e.target.value)} className={FIELD_INPUT} />
          </label>
          <label className="flex items-center gap-1.5 pb-2 text-xs text-[var(--ink-soft,#45524f)]">
            <input type="checkbox" checked={createMissing} onChange={(e) => setCreateMissing(e.target.checked)} />
            Ustvari manjkajoče artikle kot
            <select value={newForSale ? 'sale' : 'consumable'} onChange={(e) => setNewForSale(e.target.value === 'sale')} className={`${FIELD_INPUT} py-0.5 text-xs`}>
              <option value="sale">za prodajo</option>
              <option value="consumable">potrošni material</option>
            </select>
          </label>
        </div>

        {(error || built?.error) && <Notice error>{error ?? built?.error}</Notice>}

        {rows.length > 0 && (
          <>
            <div className="min-h-0 flex-1 overflow-auto rounded border border-[var(--line,#ccd6d4)]">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-[var(--surface,#fff)]">
                  <tr className="border-b border-[var(--ink,#1c2624)] text-[var(--ink-soft,#45524f)]">
                    <th className="px-2 py-1.5">Vrstica</th>
                    <th className="px-2 py-1.5">Šifra</th>
                    <th className="px-2 py-1.5">Artikel</th>
                    <th className="px-2 py-1.5 text-right">Količina</th>
                    <th className="px-2 py-1.5 text-right">Vrednost €</th>
                    <th className="px-2 py-1.5">Stanje</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const existing = r.article ? (balances.get(r.article.id)?.quantity ?? 0) : 0;
                    return (
                      <tr key={r.line} className={`border-b border-[var(--line,#ccd6d4)] ${r.problem ? 'text-[var(--muted,#6f7c79)]' : ''}`}>
                        <td className="px-2 py-1">{r.line}</td>
                        <td className="px-2 py-1 font-semibold">{r.sku}</td>
                        <td className="px-2 py-1">{r.name}</td>
                        <td className="px-2 py-1 text-right tabular-nums">
                          {formatQty(r.quantity)} {r.unit}
                        </td>
                        <td className="px-2 py-1 text-right tabular-nums">{formatNumber(r.value)}</td>
                        <td className="px-2 py-1">
                          {r.problem ? (
                            <span className="text-[var(--danger,#b3261e)]">{r.problem}</span>
                          ) : r.article ? (
                            <span className="text-[var(--accent,#2e6e62)]">
                              obstoječ artikel{existing ? ` · na zalogi že ${formatQty(existing)}` : ''}
                            </span>
                          ) : createMissing ? (
                            <span className="text-[#7a4f00]">nov artikel</span>
                          ) : (
                            <span className="text-[var(--muted,#6f7c79)]">ni artikla — preskočeno</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {alreadyInStock > 0 && (
              <Notice error>
                {alreadyInStock} {alreadyInStock === 1 ? 'artikel že ima' : 'artiklov že ima'} zalogo — uvožena količina se prišteje. Če je to popravek
                stanja, raje naredite inventuro.
              </Notice>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm text-[var(--ink,#1c2624)]">
                Za uvoz: <strong>{usable.length}</strong> artiklov{toCreate ? ` (${toCreate} novih)` : ''}, vrednost <strong>{formatNumber(total)} €</strong>
                {rows.length - usable.length > 0 && ` · preskočenih ${rows.length - usable.length}`}
              </span>
              <button type="button" disabled={busy || !usable.length || !warehouseId} onClick={() => void book()} className={PRIMARY_BUTTON}>
                {busy ? 'Knjižim …' : 'Knjiži začetno stanje'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
