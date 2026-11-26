import { useState } from 'react';
import type { Article, ArticleFields } from '../../hooks/useWarehouse';
import { downloadText, readSpreadsheet, type Sheet } from '../../lib/spreadsheet';
import { formatNumber } from '../../hooks/useWarehouse';
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// Skladišče → Artikli → "Uvozi artikle" (migration 068): an article list from
// CSV or Excel (e.g. exported from Čebelica). Nothing is saved until the
// preview is confirmed; rows with errors are skipped; nothing is deleted. A
// row matches an existing article of this issuer by šifra, else EAN, else name.

type RowStatus = 'new' | 'update' | 'error';

interface PreviewRow {
  line: number;
  status: RowStatus;
  message: string;
  existingId: string | null;
  fields: ArticleFields;
}

const HEADERS = {
  sku: ['sifra', 'artikel', 'koda', 'sifraartikla'],
  name: ['naziv', 'opis', 'ime', 'nazivartikla'],
  unit: ['enota', 'em', 'enotamere'],
  ean: ['ean', 'crtnakoda', 'barcode'],
  gross: ['cenazddv', 'prodajnacenazddv', 'mpc', 'maloprodajnacena'],
  net: ['prodajnacena', 'cena', 'cenabrezddv'],
  vat: ['ddv', 'stopnjaddv', 'ddvstopnja'],
  forSale: ['zaprodajo', 'prodaja'],
  consumable: ['potrosni', 'potrosnimaterial'],
  minStock: ['minzaloga', 'minimalnazaloga', 'najmanjsazaloga'],
  location: ['lokacija'],
} as const;

const TEMPLATE =
  '﻿' +
  [
    'sifra;naziv;enota;ean;prodajna_cena_z_ddv;ddv;za_prodajo;potrosni;min_zaloga;lokacija',
    'CS1009;Krtačka čop. Curaprox CS 1009;kos;;7,10;0;da;ne;2;Recepcija',
    'GZ100;Gaza 5x5 cm;pak;;;22;ne;da;5;Omara A',
  ].join('\r\n') +
  '\r\n';

function normalizeHeader(h: string): string {
  return h
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function parseNumber(text: string): number | null {
  const normalized = text
    .replace(/[\s€%]/g, '')
    .replace(/\.(?=\d{3}(\D|$))/g, '')
    .replace(',', '.');
  if (normalized === '') return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function parseYesNo(text: string): boolean | null {
  const t = normalizeHeader(text);
  if (!t) return null;
  if (['da', 'yes', '1', 'x', 'true', 'ja'].includes(t)) return true;
  if (['ne', 'no', '0', 'false'].includes(t)) return false;
  return null;
}

function buildPreview(sheet: Sheet, articles: Article[]): { rows: PreviewRow[]; error?: string } {
  if (sheet.length < 2)
    return {
      rows: [],
      error: 'Datoteka nima vrstic z artikli (prva vrstica mora biti glava stolpcev).',
    };
  const headers = sheet[0].map(normalizeHeader);
  const col = Object.fromEntries(
    Object.entries(HEADERS).map(([k, aliases]) => [k, headers.findIndex((h) => (aliases as readonly string[]).includes(h))]),
  ) as Record<keyof typeof HEADERS, number>;
  if (col.name < 0)
    return {
      rows: [],
      error: 'Ni stolpca »naziv« (ali »opis«). Prenesite predlogo in uporabite njene stolpce.',
    };
  const seen = new Set<string>();
  const rows: PreviewRow[] = [];
  sheet.slice(1).forEach((cells, i) => {
    const cell = (k: keyof typeof HEADERS) => (col[k] >= 0 ? (cells[col[k]] ?? '').trim() : '');
    const name = cell('name');
    const sku = cell('sku');
    const ean = cell('ean').replace(/\s/g, '');
    const problems: string[] = [];
    if (!name) problems.push('manjka naziv');
    if (ean && !/^\d{8,14}$/.test(ean)) problems.push('EAN mora imeti 8–14 števk');
    const vat = cell('vat') ? parseNumber(cell('vat')) : 0;
    if (vat === null || vat < 0 || vat > 100) problems.push('napačna stopnja DDV');
    let salePrice: number | null = null;
    if (cell('gross')) {
      salePrice = parseNumber(cell('gross'));
      if (salePrice === null || salePrice < 0) problems.push('napačna cena');
    } else if (cell('net')) {
      const net = parseNumber(cell('net'));
      if (net === null || net < 0) problems.push('napačna cena');
      else salePrice = Math.round(net * (1 + (vat ?? 0) / 100) * 100) / 100;
    }
    const forSaleCell = parseYesNo(cell('forSale'));
    const consumableCell = parseYesNo(cell('consumable'));
    const forSale = forSaleCell ?? (salePrice !== null && salePrice > 0);
    const consumable = consumableCell ?? !forSale;
    const minStock = cell('minStock') ? parseNumber(cell('minStock')) : null;
    if (cell('minStock') && (minStock === null || minStock < 0)) problems.push('napačna minimalna zaloga');
    const key = (sku || ean || name).toLowerCase();
    if (key && seen.has(key)) problems.push('podvojena vrstica v datoteki');
    seen.add(key);

    const existing =
      (sku && articles.find((a) => a.sku?.toLowerCase() === sku.toLowerCase())) ||
      (ean && articles.find((a) => a.ean === ean)) ||
      articles.find((a) => a.name.toLowerCase() === name.toLowerCase()) ||
      null;
    const fields: ArticleFields = {
      name,
      sku: sku || null,
      unit: cell('unit') || 'kos',
      ean: ean || null,
      salePrice,
      vatRate: vat ?? 0,
      forSale,
      consumable,
      minStock,
      location: cell('location') || null,
    };
    if (existing) {
      // Columns missing from the file don't overwrite what's there.
      if (col.sku < 0) delete fields.sku;
      if (col.unit < 0) delete fields.unit;
      if (col.ean < 0) delete fields.ean;
      if (col.gross < 0 && col.net < 0) delete fields.salePrice;
      if (col.vat < 0) delete fields.vatRate;
      if (col.forSale < 0) delete fields.forSale;
      if (col.consumable < 0) delete fields.consumable;
      if (col.minStock < 0) delete fields.minStock;
      if (col.location < 0) delete fields.location;
    }
    rows.push({
      line: i + 2,
      status: problems.length ? 'error' : existing ? 'update' : 'new',
      message: problems.join(', ') || (existing ? `posodobi »${existing.name}«` : 'nov artikel'),
      existingId: existing ? existing.id : null,
      fields,
    });
  });
  return { rows };
}

export function ArticleImportDialog({
  articles,
  issuerName,
  onImport,
  onClose,
}: {
  articles: Article[];
  issuerName: string;
  onImport: (rows: { existingId: string | null; fields: ArticleFields }[]) => Promise<{ created: number; updated: number; error?: string }>;
  onClose: () => void;
}) {
  const [rows, setRows] = useState<PreviewRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const valid = rows?.filter((r) => r.status !== 'error') ?? [];

  async function onFile(file: File) {
    setError(null);
    setDone(null);
    try {
      const preview = buildPreview(await readSpreadsheet(file), articles);
      setRows(preview.rows);
      setError(preview.error ?? null);
    } catch (e) {
      setRows(null);
      setError(e instanceof Error ? e.message : 'Datoteke ni mogoče prebrati.');
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-4xl flex-col gap-3 overflow-hidden rounded-md bg-[var(--surface,#fff)] p-5 shadow-xl"
      >
        <h2 className="text-lg font-semibold text-[var(--ink,#1c2624)]">Uvoz artiklov — {issuerName}</h2>
        <p className="text-sm text-[var(--ink-soft,#45524f)]">
          Datoteka CSV ali Excel (.xlsx), prva vrstica so imena stolpcev. Obstoječi artikel se poišče po šifri, EAN ali nazivu in posodobi; nič se ne
          briše. Cena je prodajna cena z DDV (ali »prodajna_cena« brez DDV — DDV se prišteje).{' '}
          <button type="button" onClick={() => downloadText('artikli-predloga.csv', TEMPLATE)} className="text-[var(--accent,#2e6e62)] underline">
            Prenesi predlogo
          </button>
        </p>
        <input type="file" accept=".csv,.txt,.xlsx" onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])} className="text-sm" />
        {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
        {rows && rows.length > 0 && (
          <div className="min-h-0 flex-1 overflow-auto rounded border border-[var(--line,#ccd6d4)]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#f6f8f7]">
                <tr className="text-[var(--ink-soft,#45524f)]">
                  <th className="px-2 py-1.5">Vrstica</th>
                  <th className="px-2 py-1.5">Šifra</th>
                  <th className="px-2 py-1.5">Naziv</th>
                  <th className="px-2 py-1.5">Enota</th>
                  <th className="px-2 py-1.5 text-right">Cena z DDV</th>
                  <th className="px-2 py-1.5 text-right">DDV</th>
                  <th className="px-2 py-1.5">Vrsta</th>
                  <th className="px-2 py-1.5">Kaj se zgodi</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.line} className="border-t border-[var(--line,#ccd6d4)]">
                    <td className="px-2 py-1">{r.line}</td>
                    <td className="px-2 py-1">{r.fields.sku ?? ''}</td>
                    <td className="px-2 py-1">{r.fields.name}</td>
                    <td className="px-2 py-1">{r.fields.unit ?? ''}</td>
                    <td className="px-2 py-1 text-right tabular-nums">{r.fields.salePrice != null ? formatNumber(r.fields.salePrice) : ''}</td>
                    <td className="px-2 py-1 text-right">
                      {r.fields.vatRate !== undefined ? `${String(r.fields.vatRate).replace('.', ',')} %` : ''}
                    </td>
                    <td className="px-2 py-1">{[r.fields.forSale && 'prodaja', r.fields.consumable && 'potrošni'].filter(Boolean).join(', ')}</td>
                    <td
                      className={`px-2 py-1 ${
                        r.status === 'error' ? 'text-[var(--danger,#b3261e)]' : r.status === 'new' ? 'text-[var(--accent,#2e6e62)]' : ''
                      }`}
                    >
                      {r.status === 'error' ? `preskočeno: ${r.message}` : r.message}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {done && <p className="text-sm text-[var(--accent,#2e6e62)]">{done}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
            {done ? 'Zapri' : 'Prekliči'}
          </button>
          {!done && (
            <button
              type="button"
              disabled={busy || valid.length === 0}
              onClick={async () => {
                setBusy(true);
                const r = await onImport(
                  valid.map((v) => ({
                    existingId: v.existingId,
                    fields: v.fields,
                  })),
                );
                setBusy(false);
                if (r.error) setError(`Uvoz se je ustavil — ${r.error} (dodanih ${r.created}, posodobljenih ${r.updated}).`);
                else setDone(`✓ Dodanih ${r.created}, posodobljenih ${r.updated} artiklov.`);
              }}
              className={PRIMARY_BUTTON}
            >
              {busy ? 'Uvažam …' : `Uvozi ${valid.length} ${valid.length === 1 ? 'artikel' : 'artiklov'}`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
