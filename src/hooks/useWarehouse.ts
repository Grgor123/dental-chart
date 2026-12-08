import type { DeliveryNoteScanState } from '../lib/deliveryNoteCode';
import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { usePracticeContext } from '../contexts/PracticeContext';
import { parseUdi, type ParsedUdi, type UdiCodeType } from '../lib/udi';
import { roundCents } from '../../supabase/functions/_shared/invoice/calc';

// Skladišče, phase 1 (migration 068): articles (material_products, now with
// issuer, šifra, unit, EAN, sale price …), suppliers, warehouses, stock
// documents (Prevzem, Začetno stanje) with posting and cancelling, stock on a
// date and the per-article ledger (Dnevnik). Stock values are average
// purchase prices; for an issuer that isn't a VAT payer the supplier's VAT is
// part of the value.

// ---------------------------------------------------------------- Helpers

/** The scan code a quantity article remembers for an HIBC / GS1 scan (migration 072). */
export function scanCodeOf(scan: Pick<ParsedUdi, 'codeType' | 'productCode'>): string {
  return `${scan.codeType}:${scan.productCode}`;
}

/** "hibc:H9714731160" → "H9714731160" (for display). */
export function scanCodeLabel(code: string | null): string {
  return code ? code.replace(/^(gs1|hibc):/, '') : '';
}

/**
 * Any scanned or typed code, normalised (migration 073): an EAN-8/12/13 and
 * the GTIN inside a GS1 DataMatrix become the same "gs1:<14 digits>", so a
 * box's linear EAN and its DataMatrix find the same article; HIBC → "hibc:…".
 * null = not a code.
 */
export function codeKey(text: string): string | null {
  const scan = parseUdi(text);
  if (scan) return scan.codeType === 'gs1' ? `gs1:${scan.productCode.padStart(14, '0')}` : scanCodeOf(scan);
  const digits = text.replace(/\s/g, '');
  return /^\d{8,14}$/.test(digits) ? `gs1:${digits.padStart(14, '0')}` : null;
}

/** An article's codes for display: EAN first, then HIBC / GS1 or UDI-DI, then the extra codes. */
export function articleCodeList(a: Pick<Article, 'ean' | 'scanCode' | 'productCode' | 'codes'>): string[] {
  const list: string[] = [];
  if (a.ean) list.push(a.ean);
  if (a.scanCode) list.push(scanCodeLabel(a.scanCode));
  if (a.productCode) list.push(a.productCode);
  for (const c of a.codes) list.push(scanCodeLabel(c.code));
  return [...new Set(list)];
}

/** Every code an article answers to (EAN, scan code, UDI-DI, extra codes), normalised. */
export function articleKeys(a: Pick<Article, 'ean' | 'scanCode' | 'codeType' | 'productCode' | 'codes'>): string[] {
  const keys = a.codes.map((c) => c.code);
  if (a.ean) keys.push(`gs1:${a.ean.padStart(14, '0')}`);
  if (a.scanCode) keys.push(a.scanCode.startsWith('gs1:') ? `gs1:${a.scanCode.slice(4).padStart(14, '0')}` : a.scanCode);
  if (a.codeType && a.productCode) keys.push(a.codeType === 'gs1' ? `gs1:${a.productCode.padStart(14, '0')}` : `${a.codeType}:${a.productCode}`);
  return keys;
}

/** The article (kept by quantity, unless `packaged`) a code belongs to. */
export function findArticleByCode(articles: Article[], text: string, packaged = false): Article | null {
  const key = codeKey(text);
  if (!key) return null;
  return articles.find((a) => (packaged || !a.productCode) && !a.archived && articleKeys(a).includes(key)) ?? null;
}

/** An article kept in packages that answers to this code through an EXTRA code
 *  (its EAN, a product-only code — migration 080). Such a code finds the
 *  article but carries no LOT / expiry, so receiving, counting or writing off
 *  needs the package's UDI instead. */
export function findPackagedByOtherCode(articles: Article[], text: string): Article | null {
  const key = codeKey(text);
  if (!key) return null;
  return articles.find((a) => !!a.productCode && !a.archived && articleKeys(a).includes(key)) ?? null;
}

/** The message for a packaged article scanned by its extra code. */
export function scanUdiMessage(article: Pick<Article, 'name'>): string {
  return `»${article.name}« se vodi po paketih — za LOT in rok skenirajte kvadratno kodo UDI na isti škatli.`;
}

/** May this new code be added to an article kept in packages? Only a code
 *  without LOT / expiry / SN (an EAN, a product-only code): a full UDI of
 *  another product must stay its own article, or its packages could never be
 *  received. Articles kept by quantity take any code. */
export function canAttachToPackaged(scan: { lot: string | null; expiry: string | null; serial: string | null } | null): boolean {
  return !scan || (!scan.lot && !scan.expiry && !scan.serial);
}

/** Adds another barcode to an article (another producer, or the EAN of an
 *  article kept in packages — migrations 073, 080). */
export async function addArticleCode(practiceId: string | null, articleId: string, text: string): Promise<{ error?: string }> {
  if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
  const code = codeKey(text);
  if (!code) return { error: 'Kode ni mogoče prebrati — skenirajte črtno kodo (EAN, GS1 ali HIBC).' };
  const { error } = await supabase.from('article_codes').insert({ practice_id: practiceId, article_id: articleId, code });
  if (!error) return {};
  return { error: error.message.includes('article_codes_code_idx') ? 'To kodo že ima drug artikel.' : error.message };
}

export async function removeArticleCode(id: string): Promise<{ error?: string }> {
  const { error } = await supabase.from('article_codes').delete().eq('id', id);
  return error ? { error: error.message } : {};
}

/** A packaged article that never had a package → kept by quantity (its code is kept). */
export async function articleToQuantity(articleId: string): Promise<{ error?: string }> {
  const { error } = await supabase.rpc('article_to_quantity', { p_article_id: articleId });
  return error ? { error: error.message } : {};
}

/** "12,50" / "12.5" / "1 200" → number; null = empty or invalid. */
export function parseDecimal(text: string): number | null {
  const normalized = text.replace(/\s/g, '').replace(',', '.');
  if (normalized === '') return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

const NUMBER_FORMATS = new Map<number, Intl.NumberFormat>();
/** 1234.5 → "1.234,50" (fixed decimals). */
export function formatNumber(value: number | null | undefined, decimals = 2): string {
  if (value === null || value === undefined) return '';
  let f = NUMBER_FORMATS.get(decimals);
  if (!f) {
    f = new Intl.NumberFormat('sl-SI', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
    NUMBER_FORMATS.set(decimals, f);
  }
  return f.format(value);
}

/** Quantity without trailing zeros: 5 → "5", 2.5 → "2,5". */
export function formatQty(value: number | null | undefined): string {
  if (value === null || value === undefined) return '';
  return new Intl.NumberFormat('sl-SI', { maximumFractionDigits: 3 }).format(value);
}

/** Plain editable text for a number ("12,5"). */
export function decimalText(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value).replace('.', ',');
}

/** Today in Ljubljana as YYYY-MM-DD. */
export function todayLjubljana(): string {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Ljubljana',
  }).format(new Date());
}

/** "2026-11-24" → "24. 11. 2026". */
export function dateSl(iso: string | null | undefined): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${Number(d)}. ${Number(m)}. ${y}`;
}

/** Splits `amount` over the weights like migration 069's _stock_allocate:
    each part rounded to cents, the largest weight (first such) takes the rest;
    all weights 0 → everything to the first. */
export function allocate(amount: number, weights: number[]): number[] {
  if (weights.length === 0) return [];
  const total = weights.reduce((a, b) => a + b, 0);
  let big = 0;
  weights.forEach((w, i) => {
    if (w > weights[big]) big = i;
  });
  if (total === 0) return weights.map((_, i) => (i === 0 ? amount : 0));
  const parts = weights.map((w, i) => (i === big ? 0 : roundCents((amount * w) / total)));
  parts[big] = roundCents(amount - parts.reduce((a, b) => a + b, 0));
  return parts;
}

export interface AmountLine {
  quantity: number;
  unitPrice: number;
  discountPercent: number;
  vatRate: number;
  /** The line's net value as typed (null = from price × quantity − discount). */
  netAmount: number | null;
}

export interface DocumentCharges {
  discountPercent: number;
  extraCosts: number;
  extraCostsVatRate: number;
  vatAdjustment: number;
}

export interface LineResult {
  base: number;
  net: number;
  vat: number;
  extra: number;
  extraVat: number;
  cost: number;
}

/**
 * A receipt's amounts, exactly as post_stock_document computes them
 * (migration 069): line values, the document discount spread by value, VAT
 * per rate on the total spread over that rate's lines (+ the adjustment on
 * the largest line), extra costs and their VAT spread by value. The stock
 * value includes the VAT when the issuer isn't a VAT payer.
 */
export function documentAmounts(lines: AmountLine[], charges: DocumentCharges, vatPayer: boolean) {
  const base = lines.map((l) => l.netAmount ?? roundCents(l.quantity * l.unitPrice * (1 - l.discountPercent / 100)));
  const baseTotal = roundCents(base.reduce((a, b) => a + b, 0));
  const discount = roundCents((baseTotal * charges.discountPercent) / 100);
  const discParts = allocate(discount, base);
  const net = base.map((b, i) => roundCents(b - discParts[i]));
  const vat = net.map(() => 0);
  const rates = [...new Set(lines.map((l) => l.vatRate))];
  const vatByRate: { rate: number; base: number; vat: number }[] = [];
  for (const rate of rates) {
    const weights = net.map((n, i) => (lines[i].vatRate === rate ? n : 0));
    const rateBase = roundCents(weights.reduce((a, b) => a + b, 0));
    const rateVat = roundCents((rateBase * rate) / 100);
    allocate(rateVat, weights).forEach((v, i) => (vat[i] = roundCents(vat[i] + v)));
    vatByRate.push({ rate, base: rateBase, vat: rateVat });
  }
  let big = 0;
  net.forEach((n, i) => {
    if (n > net[big]) big = i;
  });
  if (lines.length) vat[big] = roundCents(vat[big] + charges.vatAdjustment);
  const extra = allocate(charges.extraCosts, net);
  const extraVatTotal = roundCents((charges.extraCosts * charges.extraCostsVatRate) / 100);
  const extraVat = allocate(extraVatTotal, net);
  const perLine: LineResult[] = lines.map((_, i) => ({
    base: base[i],
    net: net[i],
    vat: vat[i],
    extra: extra[i] ?? 0,
    extraVat: extraVat[i] ?? 0,
    cost: roundCents(net[i] + (extra[i] ?? 0) + (vatPayer ? 0 : vat[i] + (extraVat[i] ?? 0))),
  }));
  const sum = (xs: number[]) => roundCents(xs.reduce((a, b) => a + b, 0));
  const totalNet = sum(net);
  const totalVat = sum(vat);
  return {
    perLine,
    vatByRate: vatByRate.sort((a, b) => b.rate - a.rate),
    baseTotal,
    discount,
    totalNet,
    totalVat,
    extraCosts: charges.extraCosts,
    extraVat: lines.length ? extraVatTotal : 0,
    /** Without the adjustment — what "Uskladi" compares against. */
    totalBeforeAdjustment: roundCents(
      totalNet + totalVat - (lines.length ? charges.vatAdjustment : 0) + charges.extraCosts + (lines.length ? extraVatTotal : 0),
    ),
    total: roundCents(totalNet + totalVat + charges.extraCosts + (lines.length ? extraVatTotal : 0)),
    totalCost: sum(perLine.map((l) => l.cost)),
  };
}

// ---------------------------------------------------------------- Articles

export interface Article {
  id: string;
  issuerId: string | null;
  sku: string | null;
  name: string;
  unit: string;
  ean: string | null;
  codeType: UdiCodeType | null;
  /** UDI-DI: an article with one is kept in packages (LOT, expiry, SN). */
  productCode: string | null;
  /** An HIBC / GS1 code of an article kept by quantity (gloves, wipes …), "hibc:H9714731160" (migration 072). */
  scanCode: string | null;
  /** Extra codes (other producers of the same article, migration 073), normalised like codeKey(). */
  codes: { id: string; code: string }[];
  salePrice: number | null;
  vatRate: number;
  forSale: boolean;
  consumable: boolean;
  trackMdr: boolean;
  singleUse: boolean;
  minStock: number | null;
  location: string | null;
  lastPurchasePrice: number | null;
  archived: boolean;
}

const ARTICLE_COLUMNS =
  'id, issuer_id, sku, name, unit, ean, code_type, product_code, scan_code, sale_price, vat_rate, for_sale, consumable, track_mdr, single_use, min_stock, location, last_purchase_price, archived_at, article_codes(id, code)';

type Row = Record<string, unknown>;
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

function toArticle(r: Row): Article {
  return {
    id: r.id as string,
    issuerId: (r.issuer_id as string | null) ?? null,
    sku: (r.sku as string | null) ?? null,
    name: r.name as string,
    unit: (r.unit as string) ?? 'kos',
    ean: (r.ean as string | null) ?? null,
    codeType: (r.code_type as UdiCodeType | null) ?? null,
    productCode: (r.product_code as string | null) ?? null,
    scanCode: (r.scan_code as string | null) ?? null,
    codes: ((r.article_codes as { id: string; code: string }[] | null) ?? []).map((c) => ({ id: c.id, code: c.code })),
    salePrice: num(r.sale_price),
    vatRate: Number(r.vat_rate ?? 0),
    forSale: !!r.for_sale,
    consumable: !!r.consumable,
    trackMdr: !!r.track_mdr,
    singleUse: !!r.single_use,
    minStock: num(r.min_stock),
    location: (r.location as string | null) ?? null,
    lastPurchasePrice: num(r.last_purchase_price),
    archived: !!r.archived_at,
  };
}

export interface ArticleFields {
  sku?: string | null;
  name?: string;
  unit?: string;
  ean?: string | null;
  scanCode?: string | null;
  salePrice?: number | null;
  vatRate?: number;
  forSale?: boolean;
  consumable?: boolean;
  trackMdr?: boolean;
  singleUse?: boolean;
  minStock?: number | null;
  location?: string | null;
  archived?: boolean;
}

function articlePatch(f: ArticleFields): Row {
  const p: Row = {};
  if (f.sku !== undefined) p.sku = f.sku?.trim() || null;
  if (f.name !== undefined) p.name = f.name.trim();
  if (f.unit !== undefined) p.unit = f.unit.trim() || 'kos';
  if (f.ean !== undefined) p.ean = f.ean?.trim() || null;
  if (f.scanCode !== undefined) p.scan_code = f.scanCode?.trim() || null;
  if (f.salePrice !== undefined) p.sale_price = f.salePrice;
  if (f.vatRate !== undefined) p.vat_rate = f.vatRate;
  if (f.forSale !== undefined) p.for_sale = f.forSale;
  if (f.consumable !== undefined) p.consumable = f.consumable;
  if (f.trackMdr !== undefined) p.track_mdr = f.trackMdr;
  if (f.singleUse !== undefined) p.single_use = f.singleUse;
  if (f.minStock !== undefined) p.min_stock = f.minStock;
  if (f.location !== undefined) p.location = f.location?.trim() || null;
  if (f.archived !== undefined) p.archived_at = f.archived ? new Date().toISOString() : null;
  return p;
}

/** Database errors → what to tell the user. */
export function warehouseError(message: string): string {
  if (message.includes('material_products_sku_idx')) return 'Artikel s to šifro že obstaja.';
  if (message.includes('material_products_ean_idx')) return 'Artikel s to kodo EAN že obstaja.';
  if (message.includes('material_products_scan_code_idx')) return 'Artikel s to kodo že obstaja.';
  if (message.includes('material_products_ean') || message.includes('ean_check')) return 'Koda EAN mora imeti 8–14 števk.';
  if (message.includes('material_products_practice_id_code_type_product_code_key'))
    return 'Ta koda UDI je že pri drugem artiklu (morda pri drugem izdajatelju).';
  return message;
}

export function useArticles() {
  const [articles, setArticles] = useState<Article[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const { practiceId } = usePracticeContext();

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('material_products')
      .select(ARTICLE_COLUMNS)
      .order('name')
      .then(({ data, error: e }) => {
        if (cancelled) return;
        if (e) setError(e.message);
        else {
          setError(null);
          setArticles(((data ?? []) as Row[]).map(toArticle));
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  const create = useCallback(
    async (issuerId: string, fields: ArticleFields): Promise<{ article?: Article; error?: string }> => {
      if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
      if (!fields.name?.trim()) return { error: 'Vnesite naziv artikla.' };
      const { data, error: e } = await supabase
        .from('material_products')
        .insert({
          practice_id: practiceId,
          issuer_id: issuerId,
          track_mdr: false,
          ...articlePatch(fields),
        })
        .select(ARTICLE_COLUMNS)
        .single();
      if (e) return { error: warehouseError(e.message) };
      const article = toArticle(data as Row);
      setArticles((list) => [...list, article].sort((a, b) => a.name.localeCompare(b.name, 'sl')));
      return { article };
    },
    [practiceId],
  );

  /** A new article for a scanned UDI code (its packages carry LOT / expiry). */
  const createFromScan = useCallback(
    async (issuerId: string, codeType: UdiCodeType, productCode: string, fields: ArticleFields): Promise<{ article?: Article; error?: string }> => {
      if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
      if (!fields.name?.trim()) return { error: 'Vnesite naziv artikla.' };
      const { data, error: e } = await supabase
        .from('material_products')
        .insert({
          practice_id: practiceId,
          issuer_id: issuerId,
          code_type: codeType,
          product_code: productCode,
          ...articlePatch(fields),
        })
        .select(ARTICLE_COLUMNS)
        .single();
      if (e) return { error: warehouseError(e.message) };
      const article = toArticle(data as Row);
      setArticles((list) => [...list, article].sort((a, b) => a.name.localeCompare(b.name, 'sl')));
      return { article };
    },
    [practiceId],
  );

  const update = useCallback(async (id: string, fields: ArticleFields): Promise<{ error?: string }> => {
    const { data, error: e } = await supabase.from('material_products').update(articlePatch(fields)).eq('id', id).select(ARTICLE_COLUMNS).single();
    if (e) return { error: warehouseError(e.message) };
    const article = toArticle(data as Row);
    setArticles((list) => list.map((a) => (a.id === id ? article : a)));
    return {};
  }, []);

  /** CSV import: creates new articles and updates matched ones (never deletes). */
  const importRows = useCallback(
    async (
      issuerId: string,
      rows: { existingId: string | null; fields: ArticleFields }[],
    ): Promise<{ created: number; updated: number; error?: string }> => {
      let created = 0;
      let updated = 0;
      for (const row of rows) {
        if (row.existingId) {
          const { error: e } = await supabase.from('material_products').update(articlePatch(row.fields)).eq('id', row.existingId);
          if (e)
            return {
              created,
              updated,
              error: `${row.fields.name ?? ''}: ${warehouseError(e.message)}`,
            };
          updated++;
        } else {
          const { error: e } = await supabase.from('material_products').insert({
            practice_id: practiceId,
            issuer_id: issuerId,
            track_mdr: false,
            ...articlePatch(row.fields),
          });
          if (e)
            return {
              created,
              updated,
              error: `${row.fields.name ?? ''}: ${warehouseError(e.message)}`,
            };
          created++;
        }
      }
      reload();
      return { created, updated };
    },
    [practiceId, reload],
  );

  return {
    articles,
    loading,
    error,
    reload,
    create,
    createFromScan,
    update,
    importRows,
  };
}

// ---------------------------------------------------------------- Suppliers

export interface Supplier {
  id: string;
  name: string;
  taxNumber: string | null;
  vatRegistered: boolean;
  address: string | null;
  postalCode: string | null;
  city: string | null;
  country: string;
  email: string | null;
  phone: string | null;
  note: string | null;
  /** Our customer number with this supplier (on its delivery note code — 081). */
  customerNumber: string | null;
  archived: boolean;
}

export type SupplierFields = Partial<Omit<Supplier, 'id'>>;

const SUPPLIER_COLUMNS = 'id, name, tax_number, vat_registered, address, postal_code, city, country, email, phone, note, customer_number, archived_at';

function toSupplier(r: Row): Supplier {
  return {
    id: r.id as string,
    name: r.name as string,
    taxNumber: (r.tax_number as string | null) ?? null,
    vatRegistered: !!r.vat_registered,
    address: (r.address as string | null) ?? null,
    postalCode: (r.postal_code as string | null) ?? null,
    city: (r.city as string | null) ?? null,
    country: (r.country as string) ?? 'SI',
    email: (r.email as string | null) ?? null,
    phone: (r.phone as string | null) ?? null,
    note: (r.note as string | null) ?? null,
    customerNumber: (r.customer_number as string | null) ?? null,
    archived: !!r.archived_at,
  };
}

function supplierPatch(f: SupplierFields): Row {
  const p: Row = {};
  const text = (v: string | null | undefined) => (v?.trim() ? v.trim() : null);
  if (f.name !== undefined) p.name = f.name.trim();
  if (f.taxNumber !== undefined) p.tax_number = text(f.taxNumber);
  if (f.vatRegistered !== undefined) p.vat_registered = f.vatRegistered;
  if (f.address !== undefined) p.address = text(f.address);
  if (f.postalCode !== undefined) p.postal_code = text(f.postalCode);
  if (f.city !== undefined) p.city = text(f.city);
  if (f.country !== undefined) p.country = f.country.trim() || 'SI';
  if (f.email !== undefined) p.email = text(f.email);
  if (f.phone !== undefined) p.phone = text(f.phone);
  if (f.note !== undefined) p.note = text(f.note);
  if (f.customerNumber !== undefined) p.customer_number = text(f.customerNumber);
  if (f.archived !== undefined) p.archived_at = f.archived ? new Date().toISOString() : null;
  return p;
}

export function useSuppliers() {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { practiceId } = usePracticeContext();

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('suppliers')
      .select(SUPPLIER_COLUMNS)
      .order('name')
      .then(({ data, error: e }) => {
        if (cancelled) return;
        if (e) setError(e.message);
        else setSuppliers(((data ?? []) as Row[]).map(toSupplier));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const create = useCallback(
    async (fields: SupplierFields): Promise<{ supplier?: Supplier; error?: string }> => {
      if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
      if (!fields.name?.trim()) return { error: 'Vnesite naziv dobavitelja.' };
      const { data, error: e } = await supabase
        .from('suppliers')
        .insert({ practice_id: practiceId, ...supplierPatch(fields) })
        .select(SUPPLIER_COLUMNS)
        .single();
      if (e) return { error: e.message };
      const supplier = toSupplier(data as Row);
      setSuppliers((list) => [...list, supplier].sort((a, b) => a.name.localeCompare(b.name, 'sl')));
      return { supplier };
    },
    [practiceId],
  );

  const update = useCallback(async (id: string, fields: SupplierFields): Promise<{ error?: string }> => {
    if (fields.name !== undefined && !fields.name.trim()) return { error: 'Vnesite naziv dobavitelja.' };
    const { data, error: e } = await supabase.from('suppliers').update(supplierPatch(fields)).eq('id', id).select(SUPPLIER_COLUMNS).single();
    if (e) return { error: e.message };
    const supplier = toSupplier(data as Row);
    setSuppliers((list) => list.map((s) => (s.id === id ? supplier : s)));
    return {};
  }, []);

  return { suppliers, loading, error, create, update };
}

/** Our articles by the supplier's own article numbers (081): code → article id. */
export async function loadSupplierArticleCodes(supplierId: string): Promise<{ codes: Map<string, string>; error?: string }> {
  const { data, error } = await supabase.from('supplier_article_codes').select('supplier_code, article_id').eq('supplier_id', supplierId);
  if (error) return { codes: new Map(), error: error.message };
  return { codes: new Map(((data ?? []) as Row[]).map((r) => [r.supplier_code as string, r.article_id as string])) };
}

/** A receipt that already carries a delivery note number. */
export interface ReceiptWithDeliveryNote {
  id: string;
  number: string | null;
  status: 'draft' | 'posted';
  docDate: string;
}

/** The issuer's other receipts (drafts and posted, not cancelled) from this
 *  supplier whose "Št. dobavnice" contains this delivery note number —
 *  scanning the same note twice would book its goods twice (Gregor 2026-12-08). */
export async function findReceiptsWithDeliveryNote(
  issuerId: string,
  /** null = from any supplier (a number typed before the supplier is chosen). */
  supplierId: string | null,
  deliveryNote: string,
  excludeId: string | null,
): Promise<{ receipts: ReceiptWithDeliveryNote[]; error?: string }> {
  const needle = deliveryNote.trim();
  if (!needle) return { receipts: [] };
  const query = supabase
    .from('stock_documents')
    .select('id, number, status, doc_date, delivery_note_number')
    .eq('issuer_id', issuerId)
    .eq('kind', 'receipt')
    .neq('status', 'cancelled')
    .ilike('delivery_note_number', `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  const { data, error } = await (supplierId ? query.eq('supplier_id', supplierId) : query);
  if (error) return { receipts: [], error: error.message };
  return {
    receipts: ((data ?? []) as Row[])
      .filter((r) => r.id !== excludeId && String(r.delivery_note_number ?? '').split(/[,\s]+/).includes(needle))
      .map((r) => ({
        id: r.id as string,
        number: (r.number as string | null) ?? null,
        status: r.status as 'draft' | 'posted',
        docDate: r.doc_date as string,
      })),
  };
}

export interface SupplierArticleCode {
  id: string;
  supplierId: string;
  supplierName: string;
  supplierCode: string;
  articleId: string;
}

/** Every remembered supplier article number (Artikli shows them per article). */
export async function loadAllSupplierArticleCodes(): Promise<{ codes: SupplierArticleCode[]; error?: string }> {
  const { data, error } = await supabase.from('supplier_article_codes').select('id, supplier_id, supplier_code, article_id, suppliers(name)').order('supplier_code');
  if (error) return { codes: [], error: error.message };
  return {
    codes: ((data ?? []) as Row[]).map((r) => ({
      id: r.id as string,
      supplierId: r.supplier_id as string,
      supplierName: ((r.suppliers as { name?: string } | null)?.name ?? '') as string,
      supplierCode: r.supplier_code as string,
      articleId: r.article_id as string,
    })),
  };
}

/** Forgets a supplier article number (picked wrongly). */
export async function removeSupplierArticleCode(id: string): Promise<{ error?: string }> {
  const { error } = await supabase.from('supplier_article_codes').delete().eq('id', id);
  return error ? { error: error.message } : {};
}

/** Remembers that the supplier's article number is this article of ours. */
export async function saveSupplierArticleCode(
  practiceId: string | null,
  supplierId: string,
  supplierCode: string,
  articleId: string,
): Promise<{ error?: string }> {
  if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
  const { error } = await supabase
    .from('supplier_article_codes')
    .upsert(
      { practice_id: practiceId, supplier_id: supplierId, supplier_code: supplierCode.trim(), article_id: articleId },
      { onConflict: 'practice_id,supplier_id,supplier_code' },
    );
  return error ? { error: warehouseError(error.message) } : {};
}

// ---------------------------------------------------------------- Warehouses

export interface Warehouse {
  id: string;
  issuerId: string;
  name: string;
  note: string | null;
  sortOrder: number;
  archived: boolean;
}

const toWarehouse = (r: Row): Warehouse => ({
  id: r.id as string,
  issuerId: r.issuer_id as string,
  name: r.name as string,
  note: (r.note as string | null) ?? null,
  sortOrder: Number(r.sort_order ?? 0),
  archived: !!r.archived_at,
});

export function useWarehouses() {
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const { practiceId } = usePracticeContext();

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('warehouses')
      .select('id, issuer_id, name, note, sort_order, archived_at, created_at')
      .order('sort_order')
      .order('created_at')
      .then(({ data, error: e }) => {
        if (cancelled) return;
        if (e) setError(e.message);
        else setWarehouses(((data ?? []) as Row[]).map(toWarehouse));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const create = useCallback(
    async (issuerId: string, name: string): Promise<{ error?: string }> => {
      if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
      if (!name.trim()) return { error: 'Vnesite naziv skladišča.' };
      const { data, error: e } = await supabase
        .from('warehouses')
        .insert({
          practice_id: practiceId,
          issuer_id: issuerId,
          name: name.trim(),
        })
        .select('id, issuer_id, name, note, sort_order, archived_at')
        .single();
      if (e) return { error: e.message };
      setWarehouses((list) => [...list, toWarehouse(data as Row)]);
      return {};
    },
    [practiceId],
  );

  const update = useCallback(async (id: string, fields: { name?: string; note?: string | null; archived?: boolean }): Promise<{ error?: string }> => {
    const patch: Row = {};
    if (fields.name !== undefined) {
      if (!fields.name.trim()) return { error: 'Vnesite naziv skladišča.' };
      patch.name = fields.name.trim();
    }
    if (fields.note !== undefined) patch.note = fields.note?.trim() || null;
    if (fields.archived !== undefined) patch.archived_at = fields.archived ? new Date().toISOString() : null;
    const { data, error: e } = await supabase
      .from('warehouses')
      .update(patch)
      .eq('id', id)
      .select('id, issuer_id, name, note, sort_order, archived_at')
      .single();
    if (e) return { error: e.message };
    setWarehouses((list) => list.map((w) => (w.id === id ? toWarehouse(data as Row) : w)));
    return {};
  }, []);

  return { warehouses, loading, error, create, update };
}

// ---------------------------------------------------------------- Documents

export type StockDocumentKind = 'receipt' | 'opening' | 'writeoff' | 'return' | 'issue' | 'inventory';
/** Documents that take stock out (migration 071). */
export type OutflowKind = 'writeoff' | 'return' | 'issue';
export const OUTFLOW_KINDS: OutflowKind[] = ['writeoff', 'return', 'issue'];
export function isOutflow(kind: StockDocumentKind): kind is OutflowKind {
  return kind === 'writeoff' || kind === 'return' || kind === 'issue';
}

export type WriteoffReason = 'damaged' | 'expired' | 'lost' | 'sample' | 'own_use' | 'other';
export const WRITEOFF_REASON_LABELS: Record<WriteoffReason, string> = {
  damaged: 'Poškodovano',
  expired: 'Pretečen rok uporabe',
  lost: 'Izgubljeno / manjko',
  sample: 'Vzorec / darilo',
  own_use: 'Lastna raba',
  other: 'Drugo',
};
export type StockDocumentStatus = 'draft' | 'posted' | 'cancelled';

export const DOCUMENT_KIND_LABELS: Record<StockDocumentKind, string> = {
  receipt: 'Prevzem',
  opening: 'Začetno stanje',
  writeoff: 'Odpis',
  return: 'Vračilo dobavitelju',
  issue: 'Poraba',
  inventory: 'Inventura',
};

export interface StockDocument {
  id: string;
  issuerId: string;
  warehouseId: string;
  kind: StockDocumentKind;
  status: StockDocumentStatus;
  number: string | null;
  docDate: string;
  supplierId: string | null;
  supplierName: string | null;
  supplierDocNumber: string | null;
  supplierDocDate: string | null;
  deliveryNoteNumber: string | null;
  /** Scanned delivery notes' open questions (082). */
  deliveryNoteScan: DeliveryNoteScanState | null;
  note: string | null;
  /** Odpis: why (migration 071). */
  reason: WriteoffReason | null;
  /** Poraba: the ordinacija the material went to (migration 071). */
  roomId: string | null;
  discountPercent: number;
  extraCosts: number;
  extraCostsVatRate: number;
  vatAdjustment: number;
  invoiceTotal: number | null;
  totalNet: number | null;
  totalVat: number | null;
  totalCost: number | null;
  totalExtra: number | null;
  totalExtraVat: number | null;
  createdAt: string;
  createdByName: string | null;
  postedAt: string | null;
  postedByName: string | null;
  cancelledAt: string | null;
  cancelledByName: string | null;
}

export interface DocumentLine {
  /** Local key (the row id once saved). */
  key: string;
  articleId: string;
  quantity: number;
  unitPrice: number;
  discountPercent: number;
  vatRate: number;
  lot: string | null;
  serial: string | null;
  expiryDate: string | null;
  productionDate: string | null;
  rawCode: string | null;
  /** Odpis / Vračilo of a packaged article: the exact package (migration 071). */
  itemId: string | null;
  /** The net value as typed (migration 069); null = from price × quantity − discount. */
  netAmount: number | null;
  /** Set once posted. */
  lineNet: number | null;
  lineVat: number | null;
  lineCost: number | null;
}

const DOCUMENT_COLUMNS =
  'id, issuer_id, warehouse_id, kind, status, number, doc_date, supplier_id, supplier_doc_number, supplier_doc_date, delivery_note_number, delivery_note_scan, doc_discount_percent, extra_costs, extra_costs_vat_rate, vat_adjustment, invoice_total, note, reason, room_id, total_net, total_vat, total_cost, total_extra, total_extra_vat, created_at, created_by_name, posted_at, posted_by_name, cancelled_at, cancelled_by_name, suppliers(name)';

function toDocument(r: Row): StockDocument {
  return {
    id: r.id as string,
    issuerId: r.issuer_id as string,
    warehouseId: r.warehouse_id as string,
    kind: r.kind as StockDocumentKind,
    status: r.status as StockDocumentStatus,
    number: (r.number as string | null) ?? null,
    docDate: r.doc_date as string,
    supplierId: (r.supplier_id as string | null) ?? null,
    supplierName: ((r.suppliers as { name: string } | null) ?? null)?.name ?? null,
    supplierDocNumber: (r.supplier_doc_number as string | null) ?? null,
    supplierDocDate: (r.supplier_doc_date as string | null) ?? null,
    deliveryNoteNumber: (r.delivery_note_number as string | null) ?? null,
    deliveryNoteScan: (r.delivery_note_scan as DeliveryNoteScanState | null) ?? null,
    note: (r.note as string | null) ?? null,
    reason: (r.reason as WriteoffReason | null) ?? null,
    roomId: (r.room_id as string | null) ?? null,
    discountPercent: Number(r.doc_discount_percent ?? 0),
    extraCosts: Number(r.extra_costs ?? 0),
    extraCostsVatRate: Number(r.extra_costs_vat_rate ?? 22),
    vatAdjustment: Number(r.vat_adjustment ?? 0),
    invoiceTotal: num(r.invoice_total),
    totalNet: num(r.total_net),
    totalVat: num(r.total_vat),
    totalCost: num(r.total_cost),
    totalExtra: num(r.total_extra),
    totalExtraVat: num(r.total_extra_vat),
    createdAt: r.created_at as string,
    createdByName: (r.created_by_name as string | null) ?? null,
    postedAt: (r.posted_at as string | null) ?? null,
    postedByName: (r.posted_by_name as string | null) ?? null,
    cancelledAt: (r.cancelled_at as string | null) ?? null,
    cancelledByName: (r.cancelled_by_name as string | null) ?? null,
  };
}

const LINE_COLUMNS =
  'id, position, article_id, quantity, unit_price, discount_percent, vat_rate, lot, serial, expiry_date, production_date, raw_code, item_id, net_amount, line_net, line_vat, line_cost';

function toLine(r: Row): DocumentLine {
  return {
    key: r.id as string,
    articleId: r.article_id as string,
    quantity: Number(r.quantity),
    unitPrice: Number(r.unit_price),
    discountPercent: Number(r.discount_percent),
    vatRate: Number(r.vat_rate),
    lot: (r.lot as string | null) ?? null,
    serial: (r.serial as string | null) ?? null,
    expiryDate: (r.expiry_date as string | null) ?? null,
    productionDate: (r.production_date as string | null) ?? null,
    rawCode: (r.raw_code as string | null) ?? null,
    itemId: (r.item_id as string | null) ?? null,
    netAmount: num(r.net_amount),
    lineNet: num(r.line_net),
    lineVat: num(r.line_vat),
    lineCost: num(r.line_cost),
  };
}

export function useStockDocuments(issuerId: string | null) {
  const [documents, setDocuments] = useState<StockDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!issuerId) return;
    let cancelled = false;
    supabase
      .from('stock_documents')
      .select(DOCUMENT_COLUMNS)
      .eq('issuer_id', issuerId)
      .order('doc_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(500)
      .then(({ data, error: e }) => {
        if (cancelled) return;
        if (e) setError(e.message);
        else {
          setError(null);
          setDocuments(((data ?? []) as Row[]).map(toDocument));
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [issuerId, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { documents, loading, error, reload };
}

export async function loadStockDocument(id: string): Promise<{
  document?: StockDocument;
  lines?: DocumentLine[];
  error?: string;
}> {
  const [docResult, linesResult] = await Promise.all([
    supabase.from('stock_documents').select(DOCUMENT_COLUMNS).eq('id', id).single(),
    supabase.from('stock_document_lines').select(LINE_COLUMNS).eq('document_id', id).order('position').order('id'),
  ]);
  if (docResult.error) return { error: docResult.error.message };
  if (linesResult.error) return { error: linesResult.error.message };
  return {
    document: toDocument(docResult.data as Row),
    lines: ((linesResult.data ?? []) as Row[]).map(toLine),
  };
}

export async function createReceipt(practiceId: string | null, issuerId: string, warehouseId: string): Promise<{ id?: string; error?: string }> {
  return createStockDocument(practiceId, issuerId, warehouseId, 'receipt');
}

export async function createStockDocument(
  practiceId: string | null,
  issuerId: string,
  warehouseId: string,
  kind: 'receipt' | 'opening' | OutflowKind | 'inventory',
): Promise<{ id?: string; error?: string }> {
  if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
  if (kind === 'inventory') {
    // One count at a time per issuer (Gregor 2026-12-08) — also when another
    // device started one meanwhile.
    const open = await supabase
      .from('stock_documents')
      .select('id')
      .eq('issuer_id', issuerId)
      .eq('kind', 'inventory')
      .eq('status', 'draft')
      .limit(1);
    if (open.error) return { error: open.error.message };
    if (open.data?.length) return { error: 'Inventura je že v teku — najprej jo dokončajte (potrdite ali izbrišite), nato začnite novo.' };
  }
  const { data, error } = await supabase
    .from('stock_documents')
    .insert({
      practice_id: practiceId,
      issuer_id: issuerId,
      warehouse_id: warehouseId,
      kind,
    })
    .select('id')
    .single();
  return error ? { error: error.message } : { id: data.id as string };
}

export interface DraftHeader {
  warehouseId: string;
  docDate: string;
  supplierId: string | null;
  supplierDocNumber: string;
  supplierDocDate: string;
  deliveryNoteNumber: string;
  /** Left out = unchanged (082). */
  deliveryNoteScan?: DeliveryNoteScanState | null;
  note: string;
  discountPercent: number;
  extraCosts: number;
  extraCostsVatRate: number;
  vatAdjustment: number;
  invoiceTotal: number | null;
  /** Outflow documents only (migration 071); left out = unchanged. */
  reason?: WriteoffReason | null;
  roomId?: string | null;
}

/** Saves a draft: header, then the lines (new ones first, then the old removed). */
export async function saveStockDraft(id: string, header: DraftHeader, lines: DocumentLine[]): Promise<{ error?: string }> {
  const { error: headerError } = await supabase
    .from('stock_documents')
    .update({
      warehouse_id: header.warehouseId,
      doc_date: header.docDate,
      supplier_id: header.supplierId,
      supplier_doc_number: header.supplierDocNumber.trim() || null,
      supplier_doc_date: header.supplierDocDate || null,
      delivery_note_number: header.deliveryNoteNumber.trim() || null,
      ...(header.deliveryNoteScan !== undefined ? { delivery_note_scan: header.deliveryNoteScan } : {}),
      note: header.note.trim() || null,
      doc_discount_percent: header.discountPercent,
      extra_costs: header.extraCosts,
      extra_costs_vat_rate: header.extraCostsVatRate,
      vat_adjustment: header.vatAdjustment,
      invoice_total: header.invoiceTotal,
      ...(header.reason !== undefined ? { reason: header.reason } : {}),
      ...(header.roomId !== undefined ? { room_id: header.roomId } : {}),
    })
    .eq('id', id);
  if (headerError) return { error: headerError.message };
  const { data: old, error: oldError } = await supabase.from('stock_document_lines').select('id').eq('document_id', id);
  if (oldError) return { error: oldError.message };
  if (lines.length) {
    const { error: insertError } = await supabase.from('stock_document_lines').insert(
      lines.map((l, i) => ({
        document_id: id,
        position: i + 1,
        article_id: l.articleId,
        quantity: l.quantity,
        unit_price: l.unitPrice,
        discount_percent: l.discountPercent,
        vat_rate: l.vatRate,
        lot: l.lot?.trim() || null,
        serial: l.serial?.trim() || null,
        expiry_date: l.expiryDate || null,
        production_date: l.productionDate || null,
        raw_code: l.rawCode,
        ...(l.itemId ? { item_id: l.itemId } : {}),
        net_amount: l.netAmount,
      })),
    );
    if (insertError) return { error: insertError.message };
  }
  const oldIds = (old ?? []).map((r) => r.id as string);
  if (oldIds.length) {
    const { error: deleteError } = await supabase.from('stock_document_lines').delete().in('id', oldIds);
    if (deleteError) return { error: deleteError.message };
  }
  return {};
}

export async function postStockDocument(id: string): Promise<{ number?: string; error?: string }> {
  const { data, error } = await supabase.rpc('post_stock_document', {
    p_document_id: id,
  });
  return error ? { error: error.message } : { number: data as string };
}

export async function cancelStockDocument(id: string): Promise<{ error?: string }> {
  const { error } = await supabase.rpc('cancel_stock_document', {
    p_document_id: id,
  });
  return error ? { error: error.message } : {};
}

export async function deleteStockDraft(id: string): Promise<{ error?: string }> {
  const { error, count } = await supabase.from('stock_documents').delete({ count: 'exact' }).eq('id', id).eq('status', 'draft');
  if (error) return { error: error.message };
  return count ? {} : { error: 'Osnutka ni mogoče izbrisati.' };
}

/** The last posted purchase of an article (prefills a new receipt line). */
export async function lastPurchase(articleId: string): Promise<{
  unitPrice: number;
  discountPercent: number;
  vatRate: number;
} | null> {
  const { data } = await supabase
    .from('stock_document_lines')
    .select('unit_price, discount_percent, vat_rate, stock_documents!inner(status, kind, posted_at)')
    .eq('article_id', articleId)
    .eq('stock_documents.status', 'posted')
    .eq('stock_documents.kind', 'receipt')
    // Ordering by a to-one embedded column (PostgREST 11+).
    .order('stock_documents(posted_at)', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!data) return null;
  return {
    unitPrice: Number(data.unit_price),
    discountPercent: Number(data.discount_percent),
    vatRate: Number(data.vat_rate),
  };
}

// ---------------------------------------------------------------- Stock

export interface StockRow {
  articleId: string;
  qtyIn: number;
  qtyOut: number;
  quantity: number;
  value: number;
}

export function useStockReport(issuerId: string | null, warehouseId: string | null, date: string) {
  const [rows, setRows] = useState<StockRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!issuerId || !date) return;
    let cancelled = false;
    setLoading(true);
    supabase
      .rpc('stock_report', {
        p_issuer_id: issuerId,
        p_warehouse_id: warehouseId,
        p_date: date,
      })
      .then(({ data, error: e }) => {
        if (cancelled) return;
        if (e) setError(e.message);
        else {
          setError(null);
          setRows(
            ((data ?? []) as Row[]).map((r) => ({
              articleId: r.article_id as string,
              qtyIn: Number(r.qty_in),
              qtyOut: Number(r.qty_out),
              quantity: Number(r.quantity),
              value: Number(r.value),
            })),
          );
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [issuerId, warehouseId, date, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { rows, loading, error, reload };
}

export type MovementKind =
  | 'receipt'
  | 'opening'
  | 'consumption'
  | 'writeoff'
  | 'back_to_stock'
  | 'cancel'
  | 'sale'
  | 'sale_return'
  | 'return'
  | 'issue'
  | 'inventory';

export const MOVEMENT_KIND_LABELS: Record<MovementKind, string> = {
  receipt: 'Prevzem',
  opening: 'Začetno stanje',
  consumption: 'Odprt / porabljen',
  writeoff: 'Odpis (zavržen)',
  back_to_stock: 'Vrnjen na zalogo',
  cancel: 'Storno',
  sale: 'Prodaja (račun)',
  sale_return: 'Storno prodaje (dobropis)',
  return: 'Vračilo dobavitelju',
  issue: 'Poraba v ordinaciji',
  inventory: 'Inventura (razlika)',
};

export interface Movement {
  id: string;
  warehouseId: string;
  kind: MovementKind;
  quantity: number;
  value: number;
  quantityAfter: number;
  valueAfter: number;
  documentId: string | null;
  documentNumber: string | null;
  /** A sale or its credit note (migration 070). */
  invoiceId: string | null;
  invoiceNumber: string | null;
  supplierName: string | null;
  lot: string | null;
  roomId: string | null;
  occurredOn: string;
  createdAt: string;
  createdByName: string | null;
}

/** An article's ledger (Dnevnik), oldest first. */
export async function loadArticleLedger(articleId: string, warehouseId: string | null): Promise<{ movements: Movement[]; error?: string }> {
  let query = supabase
    .from('stock_movements')
    .select(
      'id, warehouse_id, kind, quantity, value, quantity_after, value_after, document_id, room_id, occurred_on, created_at, created_by_name, stock_documents(number, suppliers(name)), material_items(lot), stock_document_lines(lot), invoice_lines(invoice_id, invoices(number))',
    )
    .eq('article_id', articleId)
    .order('created_at')
    .limit(2000);
  if (warehouseId) query = query.eq('warehouse_id', warehouseId);
  const { data, error } = await query;
  if (error) return { movements: [], error: error.message };
  return {
    movements: ((data ?? []) as Row[]).map((r) => {
      const doc = r.stock_documents as {
        number: string | null;
        suppliers: { name: string } | null;
      } | null;
      return {
        id: r.id as string,
        warehouseId: r.warehouse_id as string,
        kind: r.kind as MovementKind,
        quantity: Number(r.quantity),
        value: Number(r.value),
        quantityAfter: Number(r.quantity_after),
        valueAfter: Number(r.value_after),
        documentId: (r.document_id as string | null) ?? null,
        documentNumber: doc?.number ?? null,
        invoiceId: (r.invoice_lines as { invoice_id: string } | null)?.invoice_id ?? null,
        invoiceNumber: (r.invoice_lines as { invoices: { number: string | null } | null } | null)?.invoices?.number ?? null,
        supplierName: doc?.suppliers?.name ?? null,
        lot: (r.material_items as { lot: string | null } | null)?.lot ?? (r.stock_document_lines as { lot: string | null } | null)?.lot ?? null,
        roomId: (r.room_id as string | null) ?? null,
        occurredOn: r.occurred_on as string,
        createdAt: r.created_at as string,
        createdByName: (r.created_by_name as string | null) ?? null,
      };
    }),
  };
}

export interface LotStock {
  lot: string | null;
  expiryDate: string | null;
  count: number;
  /** Where the packages came from: receipt number + supplier. */
  sources: string[];
}

/** Packages of an article still in stock, by LOT and expiry (with their receipts). */
export async function loadArticleLots(articleId: string, warehouseId: string | null): Promise<LotStock[]> {
  let query = supabase
    .from('material_items')
    .select('lot, expiry_date, stock_document_lines(stock_documents(number, suppliers(name)))')
    .eq('product_id', articleId)
    .eq('status', 'in_stock');
  if (warehouseId) query = query.eq('warehouse_id', warehouseId);
  const { data } = await query.order('expiry_date', { nullsFirst: false });
  const groups = new Map<string, LotStock>();
  for (const r of (data ?? []) as Row[]) {
    const key = `${r.lot ?? ''}|${r.expiry_date ?? ''}`;
    const g = groups.get(key) ?? {
      lot: (r.lot as string | null) ?? null,
      expiryDate: (r.expiry_date as string | null) ?? null,
      count: 0,
      sources: [],
    };
    g.count++;
    const line = r.stock_document_lines as {
      stock_documents: {
        number: string | null;
        suppliers: { name: string } | null;
      } | null;
    } | null;
    const doc = line?.stock_documents;
    const source = doc ? `${doc.number ?? 'osnutek'}${doc.suppliers?.name ? ` · ${doc.suppliers.name}` : ''}` : 'brez prevzema';
    if (!g.sources.includes(source)) g.sources.push(source);
    groups.set(key, g);
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------- Sales (migration 070)

/** An article that can go on an invoice: for sale, active, kept by quantity. */
export interface SaleArticle {
  id: string;
  issuerId: string;
  name: string;
  sku: string | null;
  ean: string | null;
  /** Every code it's found by — EAN, HIBC / GS1, extra codes (migrations 072–073), normalised. */
  keys: string[];
  unit: string;
  /** Final price per unit, VAT included (like the price list); null = not set. */
  salePrice: number | null;
  vatRate: number;
  /** On hand in all of the issuer's warehouses (may be below zero). */
  onHand: number;
}

/**
 * The articles for sale with their stock — offered in the invoice's item
 * search (and scanned by EAN). Reloaded with `reload` (e.g. on focus).
 */
export function useSaleArticles(enabled = true) {
  const [articles, setArticles] = useState<SaleArticle[]>([]);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void Promise.all([
      supabase
        .from('material_products')
        .select('id, issuer_id, name, sku, ean, scan_code, unit, sale_price, vat_rate, article_codes(id, code)')
        .eq('for_sale', true)
        .is('archived_at', null)
        .is('product_code', null)
        .not('issuer_id', 'is', null)
        .order('name'),
      supabase.from('stock_balances').select('article_id, quantity'),
    ]).then(([arts, bals]) => {
      if (cancelled) return;
      const onHand = new Map<string, number>();
      for (const b of (bals.data ?? []) as Row[]) {
        const id = b.article_id as string;
        onHand.set(id, (onHand.get(id) ?? 0) + Number(b.quantity));
      }
      setArticles(
        ((arts.data ?? []) as Row[]).map((r) => ({
          id: r.id as string,
          issuerId: r.issuer_id as string,
          name: r.name as string,
          sku: (r.sku as string | null) ?? null,
          ean: (r.ean as string | null) ?? null,
          keys: articleKeys({
            ean: (r.ean as string | null) ?? null,
            scanCode: (r.scan_code as string | null) ?? null,
            codeType: null,
            productCode: null,
            codes: (r.article_codes as { id: string; code: string }[] | null) ?? [],
          }),
          unit: (r.unit as string | null) ?? 'kos',
          salePrice: num(r.sale_price),
          vatRate: Number(r.vat_rate ?? 0),
          onHand: onHand.get(r.id as string) ?? 0,
        })),
      );
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { articles, loading, reload };
}

// ---------------------------------------------------------------- Packages on outflow documents (migration 071)

/** A package in stock that an Odpis / Vračilo can name. */
export interface StockPackage {
  id: string;
  articleId: string;
  lot: string | null;
  serial: string | null;
  expiryDate: string | null;
}

/** The packages of an article in stock in a warehouse, shortest expiry first. */
export async function loadStockPackages(articleId: string, warehouseId: string): Promise<StockPackage[]> {
  const { data } = await supabase
    .from('material_items')
    .select('id, product_id, lot, serial, expiry_date')
    .eq('product_id', articleId)
    .eq('warehouse_id', warehouseId)
    .eq('status', 'in_stock')
    .order('expiry_date', { ascending: true, nullsFirst: false })
    .order('received_at')
    .limit(500);
  return ((data ?? []) as Row[]).map((r) => ({
    id: r.id as string,
    articleId: r.product_id as string,
    lot: (r.lot as string | null) ?? null,
    serial: (r.serial as string | null) ?? null,
    expiryDate: (r.expiry_date as string | null) ?? null,
  }));
}

// ---------------------------------------------------------------- Inventura (migration 074)

/** One counted article (item_id null) or one package found (item_id set). */
export interface CountLine {
  articleId: string;
  itemId: string | null;
  /** Article rows: what was counted. */
  counted: number | null;
  /** Set when the count is confirmed. */
  expected: number | null;
  difference: number | null;
  value: number | null;
}

export async function loadCountLines(documentId: string): Promise<CountLine[]> {
  const { data } = await supabase
    .from('stock_count_lines')
    .select('article_id, item_id, counted, expected, difference, value')
    .eq('document_id', documentId)
    .limit(10000);
  return ((data ?? []) as Row[]).map((r) => ({
    articleId: r.article_id as string,
    itemId: (r.item_id as string | null) ?? null,
    counted: num(r.counted),
    expected: num(r.expected),
    difference: num(r.difference),
    value: num(r.value),
  }));
}

/** Saves a count: header, then the counted rows (new first, then the old removed). */
export async function saveCountDraft(
  id: string,
  header: { warehouseId: string; docDate: string; note: string },
  lines: { articleId: string; itemId: string | null; counted: number | null }[],
): Promise<{ error?: string }> {
  const { error: headerError } = await supabase
    .from('stock_documents')
    .update({ warehouse_id: header.warehouseId, doc_date: header.docDate, note: header.note.trim() || null })
    .eq('id', id);
  if (headerError) return { error: headerError.message };
  const { data: old, error: oldError } = await supabase.from('stock_count_lines').select('id').eq('document_id', id);
  if (oldError) return { error: oldError.message };
  const oldIds = (old ?? []).map((r) => r.id as string);
  // The unique indexes forbid two rows for one article / package: old ones go first.
  if (oldIds.length) {
    const { error: deleteError } = await supabase.from('stock_count_lines').delete().in('id', oldIds);
    if (deleteError) return { error: deleteError.message };
  }
  if (lines.length) {
    const { error: insertError } = await supabase
      .from('stock_count_lines')
      .insert(lines.map((l) => ({ document_id: id, article_id: l.articleId, item_id: l.itemId, counted: l.itemId ? null : l.counted })));
    if (insertError) return { error: insertError.message };
  }
  return {};
}

/** Packages in stock in a warehouse, per article (for counting). */
export async function loadWarehousePackages(warehouseId: string): Promise<Map<string, StockPackage[]>> {
  const { data } = await supabase
    .from('material_items')
    .select('id, product_id, lot, serial, expiry_date')
    .eq('warehouse_id', warehouseId)
    .eq('status', 'in_stock')
    .order('expiry_date', { ascending: true, nullsFirst: false })
    .limit(10000);
  const map = new Map<string, StockPackage[]>();
  for (const r of (data ?? []) as Row[]) {
    const p: StockPackage = {
      id: r.id as string,
      articleId: r.product_id as string,
      lot: (r.lot as string | null) ?? null,
      serial: (r.serial as string | null) ?? null,
      expiryDate: (r.expiry_date as string | null) ?? null,
    };
    map.set(p.articleId, [...(map.get(p.articleId) ?? []), p]);
  }
  return map;
}

/** One article's stock per warehouse (the phone's "Poglej artikel"). */
export async function loadArticleBalances(articleId: string): Promise<{ warehouseId: string; quantity: number }[]> {
  const { data } = await supabase.from('stock_balances').select('warehouse_id, quantity').eq('article_id', articleId);
  return ((data ?? []) as Row[]).map((b) => ({ warehouseId: b.warehouse_id as string, quantity: Number(b.quantity) }));
}

/** Stock of every article in one warehouse: quantity and value. */
export async function loadWarehouseBalances(warehouseId: string): Promise<Map<string, { quantity: number; value: number }>> {
  const { data } = await supabase.from('stock_balances').select('article_id, quantity, value').eq('warehouse_id', warehouseId);
  return new Map(
    ((data ?? []) as Row[]).map((b) => [b.article_id as string, { quantity: Number(b.quantity), value: Number(b.value) }]),
  );
}

// ---------------------------------------------------------------- Statistika (phase 4)

/** A stock movement for the statistics (movements of cancelled documents left out). */
export interface StatMovement {
  articleId: string;
  kind: MovementKind;
  quantity: number;
  value: number;
  occurredOn: string;
  roomId: string | null;
  reason: WriteoffReason | null;
  /** Odpis from a document vs. a package discarded in Materiali. */
  fromDocument: boolean;
}

/** An article line of an issued invoice / credit note, for revenue. */
export interface StatSale {
  articleId: string;
  quantity: number;
  /** Without VAT. */
  net: number;
  issuedOn: string;
}

/** Everything the statistics need for one issuer (all movements — turnover looks back). */
export async function loadStockStatistics(issuerId: string): Promise<{
  movements: StatMovement[];
  sales: StatSale[];
  onHand: Map<string, number>;
  error?: string;
}> {
  const [moves, sales, balances] = await Promise.all([
    supabase
      .from('stock_movements')
      .select('article_id, kind, quantity, value, occurred_on, room_id, document_id, stock_documents(status, reason)')
      .eq('issuer_id', issuerId)
      .order('occurred_on')
      .limit(50000),
    supabase
      .from('invoice_lines')
      .select('article_id, quantity, line_total_eur, vat_rate, invoices!inner(status, issuer_id, issued_at)')
      .not('article_id', 'is', null)
      .eq('invoices.status', 'issued')
      .eq('invoices.issuer_id', issuerId)
      .limit(50000),
    supabase.from('stock_balances').select('article_id, quantity').eq('issuer_id', issuerId),
  ]);
  if (moves.error) return { movements: [], sales: [], onHand: new Map(), error: moves.error.message };
  const movements: StatMovement[] = [];
  for (const r of (moves.data ?? []) as Row[]) {
    const doc = r.stock_documents as { status: string; reason: WriteoffReason | null } | null;
    if (doc?.status === 'cancelled') continue;
    movements.push({
      articleId: r.article_id as string,
      kind: r.kind as MovementKind,
      quantity: Number(r.quantity),
      value: Number(r.value),
      occurredOn: r.occurred_on as string,
      roomId: (r.room_id as string | null) ?? null,
      reason: doc?.reason ?? null,
      fromDocument: !!r.document_id,
    });
  }
  const toLjubljanaDate = (iso: string) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Ljubljana' });
  const saleRows: StatSale[] = ((sales.data ?? []) as Row[]).map((r) => {
    const gross = Number(r.line_total_eur);
    const rate = Number(r.vat_rate);
    const vat = Math.round(((gross * rate) / (100 + rate)) * 100) / 100;
    return {
      articleId: r.article_id as string,
      quantity: Number(r.quantity),
      net: Math.round((gross - vat) * 100) / 100,
      issuedOn: toLjubljanaDate((r.invoices as { issued_at: string }).issued_at),
    };
  });
  const onHand = new Map<string, number>();
  for (const b of (balances.data ?? []) as Row[]) {
    const id = b.article_id as string;
    onHand.set(id, (onHand.get(id) ?? 0) + Number(b.quantity));
  }
  return { movements, sales: saleRows, onHand };
}

/** Rows → a CSV Excel opens correctly (semicolons, decimal commas, BOM). */
export function toCsv(rows: (string | number | null)[][]): string {
  const cell = (v: string | number | null) => {
    if (v === null) return '';
    const text = typeof v === 'number' ? String(Math.round(v * 1000) / 1000).replace('.', ',') : v;
    return /[;"\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  return '\uFEFF' + rows.map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}
