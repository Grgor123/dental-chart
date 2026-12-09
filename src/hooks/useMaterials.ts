import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { usePracticeContext } from '../contexts/PracticeContext';
import type { ParsedUdi, UdiCodeType } from '../lib/udi';

// Materials and medical devices (MDR traceability, migration 063): the
// practice's product catalogue (a name given once per product code), stock
// packages (received → open in a room → used up / discarded), the materials
// recorded in a patient's visits, and the recall search over every patient.

export interface MaterialProduct {
  id: string;
  codeType: UdiCodeType;
  productCode: string;
  name: string;
  /** MDR data is recorded for it on patients; otherwise stock only (FEFO, expiry). */
  trackMdr: boolean;
  /** One package per patient (implant, bone graft): used up when recorded. */
  singleUse: boolean;
  createdAt: string;
}

export interface MaterialUsage {
  id: string;
  visitId: string;
  patientId: string;
  itemId: string | null;
  roomId: string | null;
  productId: string | null;
  codeType: UdiCodeType;
  productCode: string;
  productName: string | null;
  lot: string | null;
  serial: string | null;
  expiryDate: string | null;
  productionDate: string | null;
  rawCode: string;
  teeth: string[];
  createdAt: string;
  createdByName: string | null;
}

const USAGE_COLUMNS =
  'id, visit_id, patient_id, item_id, room_id, product_id, code_type, product_code, product_name, lot, serial, expiry_date, production_date, raw_code, teeth, created_at, created_by_name';

interface UsageRow {
  id: string;
  visit_id: string;
  patient_id: string;
  item_id: string | null;
  room_id: string | null;
  product_id: string | null;
  code_type: UdiCodeType;
  product_code: string;
  product_name: string | null;
  lot: string | null;
  serial: string | null;
  expiry_date: string | null;
  production_date: string | null;
  raw_code: string;
  teeth: string[] | null;
  created_at: string;
  created_by_name: string | null;
}

function toUsage(r: UsageRow): MaterialUsage {
  return {
    id: r.id,
    visitId: r.visit_id,
    patientId: r.patient_id,
    itemId: r.item_id,
    roomId: r.room_id,
    productId: r.product_id,
    codeType: r.code_type,
    productCode: r.product_code,
    productName: r.product_name,
    lot: r.lot,
    serial: r.serial,
    expiryDate: r.expiry_date,
    productionDate: r.production_date,
    rawCode: r.raw_code,
    teeth: r.teeth ?? [],
    createdAt: r.created_at,
    createdByName: r.created_by_name,
  };
}

/** The name to show for a usage: its product's name, else the code. */
export function materialLabel(u: Pick<MaterialUsage, 'productName' | 'productCode'>): string {
  return u.productName || `Neznan izdelek (${u.productCode})`;
}

/** Today in Ljubljana as YYYY-MM-DD. */
export function todayIso(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Ljubljana' }).format(new Date());
}

/** Today + n days in Ljubljana as YYYY-MM-DD. */
export function isoInDays(days: number): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Ljubljana' }).format(new Date(Date.now() + days * 86400000));
}

export function isExpired(expiryDate: string | null): boolean {
  return !!expiryDate && expiryDate < todayIso();
}

/** "2027-12-04" → "4. 12. 2027". */
export function formatDateSl(iso: string | null): string {
  if (!iso) return '';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${Number(d)}. ${Number(m)}. ${y}`;
}

// ---------------------------------------------------------------- Catalogue

const PRODUCT_COLUMNS = 'id, code_type, product_code, name, track_mdr, single_use, created_at';
interface ProductRow {
  id: string;
  code_type: UdiCodeType;
  product_code: string;
  name: string;
  track_mdr: boolean;
  single_use: boolean;
  created_at: string;
}
const toProduct = (r: ProductRow): MaterialProduct => ({
  id: r.id,
  codeType: r.code_type,
  productCode: r.product_code,
  name: r.name,
  trackMdr: r.track_mdr,
  singleUse: r.single_use,
  createdAt: r.created_at,
});

export async function findMaterialProduct(codeType: UdiCodeType, productCode: string): Promise<MaterialProduct | null> {
  const { data } = await supabase
    .from('material_products')
    .select(PRODUCT_COLUMNS)
    .eq('code_type', codeType)
    .eq('product_code', productCode)
    .maybeSingle();
  return data ? toProduct(data as ProductRow) : null;
}

/** The product for a scan: the known one, or a new one named now. */
export async function ensureMaterialProduct(
  practiceId: string | null,
  scan: ParsedUdi,
  product: MaterialProduct | null,
  newName: string,
  flags: { trackMdr: boolean; singleUse: boolean }
): Promise<{ product?: MaterialProduct; error?: string }> {
  if (product) return { product };
  if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
  if (!newName.trim()) return { error: 'Vnesite naziv izdelka.' };
  const { data, error } = await supabase
    .from('material_products')
    .insert({ practice_id: practiceId, code_type: scan.codeType, product_code: scan.productCode, name: newName.trim(), track_mdr: flags.trackMdr, single_use: flags.trackMdr && flags.singleUse })
    .select(PRODUCT_COLUMNS)
    .single();
  if (error) {
    // Someone named it meanwhile — use theirs.
    const existing = await findMaterialProduct(scan.codeType, scan.productCode);
    return existing ? { product: existing } : { error: error.message };
  }
  return { product: toProduct(data as ProductRow) };
}

export function useMaterialProducts() {
  const [products, setProducts] = useState<MaterialProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('material_products')
      .select(PRODUCT_COLUMNS)
      .order('name')
      .then(({ data, error: fetchError }) => {
        if (cancelled) return;
        if (fetchError) setError(fetchError.message);
        else {
          setError(null);
          setProducts(((data ?? []) as ProductRow[]).map(toProduct));
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  /** Renames a product for future scans; recorded uses keep the name they had. */
  const renameProduct = useCallback(
    async (id: string, name: string): Promise<{ error?: string }> => {
      const trimmed = name.trim();
      if (!trimmed) return { error: 'Vnesite naziv.' };
      const { error: updateError } = await supabase.from('material_products').update({ name: trimmed }).eq('id', id);
      if (updateError) return { error: updateError.message };
      reload();
      return {};
    },
    [reload]
  );

  const setFlags = useCallback(
    async (id: string, flags: { trackMdr?: boolean; singleUse?: boolean }): Promise<{ error?: string }> => {
      const patch: Record<string, boolean> = {};
      if (flags.trackMdr !== undefined) patch.track_mdr = flags.trackMdr;
      if (flags.singleUse !== undefined) patch.single_use = flags.singleUse;
      const { error: updateError } = await supabase.from('material_products').update(patch).eq('id', id);
      if (updateError) return { error: updateError.message };
      reload();
      return {};
    },
    [reload]
  );

  return { products, loading, error, reload, renameProduct, setFlags };
}

// ---------------------------------------------------------------- Stock

export type MaterialItemStatus = 'in_stock' | 'open' | 'used_up' | 'discarded' | 'returned';

export interface MaterialItem {
  id: string;
  productId: string;
  productName: string;
  trackMdr: boolean;
  singleUse: boolean;
  codeType: UdiCodeType;
  productCode: string;
  lot: string | null;
  serial: string | null;
  expiryDate: string | null;
  productionDate: string | null;
  rawCode: string;
  status: MaterialItemStatus;
  roomId: string | null;
  receivedAt: string;
  receivedByName: string | null;
  openedAt: string | null;
  openedByName: string | null;
  closedAt: string | null;
  closedByName: string | null;
  /** Booked in a warehouse (received through Skladišče, migration 068): never deleted, only discarded. */
  warehouseId: string | null;
}

const ITEM_COLUMNS =
  'id, product_id, code_type, product_code, lot, serial, expiry_date, production_date, raw_code, status, room_id, received_at, received_by_name, opened_at, opened_by_name, closed_at, closed_by_name, warehouse_id, material_products(name, track_mdr, single_use)';

interface ItemRow {
  id: string;
  product_id: string;
  code_type: UdiCodeType;
  product_code: string;
  lot: string | null;
  serial: string | null;
  expiry_date: string | null;
  production_date: string | null;
  raw_code: string;
  status: MaterialItemStatus;
  room_id: string | null;
  received_at: string;
  received_by_name: string | null;
  opened_at: string | null;
  opened_by_name: string | null;
  closed_at: string | null;
  closed_by_name: string | null;
  warehouse_id: string | null;
  material_products: { name: string; track_mdr: boolean; single_use: boolean } | null;
}

const toItem = (r: ItemRow): MaterialItem => ({
  id: r.id,
  productId: r.product_id,
  productName: r.material_products?.name ?? r.product_code,
  trackMdr: r.material_products?.track_mdr ?? false,
  singleUse: r.material_products?.single_use ?? false,
  codeType: r.code_type,
  productCode: r.product_code,
  lot: r.lot,
  serial: r.serial,
  expiryDate: r.expiry_date,
  productionDate: r.production_date,
  rawCode: r.raw_code,
  status: r.status,
  roomId: r.room_id,
  receivedAt: r.received_at,
  receivedByName: r.received_by_name,
  openedAt: r.opened_at,
  openedByName: r.opened_by_name,
  closedAt: r.closed_at,
  closedByName: r.closed_by_name,
  warehouseId: r.warehouse_id ?? null,
});

/** Every package in stock or open (the live stock). */
export function useMaterialStock() {
  const [items, setItems] = useState<MaterialItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('material_items')
      .select(ITEM_COLUMNS)
      .in('status', ['in_stock', 'open'])
      .order('expiry_date', { ascending: true, nullsFirst: false })
      .order('received_at', { ascending: true })
      .then(({ data, error: fetchError }) => {
        if (cancelled) return;
        // Before migration 063 the table doesn't exist: show nothing.
        if (fetchError) setError(fetchError.message);
        else {
          setError(null);
          setItems(((data ?? []) as unknown as ItemRow[]).map(toItem));
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  // Other computers open packages too: refresh on returning to the window.
  useEffect(() => {
    const onFocus = () => setVersion((v) => v + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { items, loading, error, reload };
}

function scanFields(scan: ParsedUdi) {
  return {
    code_type: scan.codeType,
    product_code: scan.productCode,
    lot: scan.lot,
    serial: scan.serial,
    expiry_date: scan.expiry,
    production_date: scan.productionDate,
    raw_code: scan.raw,
  };
}

/** Receives `count` packages of one scan into stock. */
export async function receiveMaterial(
  practiceId: string | null,
  product: MaterialProduct,
  scan: ParsedUdi,
  count: number
): Promise<{ error?: string }> {
  if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
  const n = Math.max(1, Math.min(200, Math.floor(count)));
  const rows = Array.from({ length: n }, () => ({ practice_id: practiceId, product_id: product.id, status: 'in_stock', ...scanFields(scan) }));
  const { error } = await supabase.from('material_items').insert(rows);
  return error ? { error: error.message } : {};
}

/** Stock packages (in stock or open) that this scan is — same product, lot and serial. */
export async function findStockPackages(product: MaterialProduct, scan: ParsedUdi): Promise<MaterialItem[]> {
  let query = supabase.from('material_items').select(ITEM_COLUMNS).eq('product_id', product.id).in('status', ['in_stock', 'open']);
  query = scan.lot ? query.eq('lot', scan.lot) : query.is('lot', null);
  query = scan.serial ? query.eq('serial', scan.serial) : query.is('serial', null);
  const { data } = await query.order('received_at');
  return ((data ?? []) as unknown as ItemRow[]).map(toItem);
}

export interface ShorterShelfLife {
  lot: string | null;
  expiryDate: string;
  count: number;
}

/**
 * FEFO check: packages of the same product in stock (not opened) that expire
 * before `expiry` and haven't expired yet — these should be used first.
 */
export async function findShorterShelfLife(product: MaterialProduct, expiry: string | null): Promise<ShorterShelfLife[]> {
  if (!expiry) return [];
  const { data } = await supabase
    .from('material_items')
    .select('lot, expiry_date')
    .eq('product_id', product.id)
    .eq('status', 'in_stock')
    .gte('expiry_date', todayIso())
    .lt('expiry_date', expiry)
    .order('expiry_date');
  const groups = new Map<string, ShorterShelfLife>();
  for (const r of (data ?? []) as { lot: string | null; expiry_date: string }[]) {
    const key = `${r.lot ?? ''}|${r.expiry_date}`;
    const g = groups.get(key) ?? { lot: r.lot, expiryDate: r.expiry_date, count: 0 };
    g.count++;
    groups.set(key, g);
  }
  return [...groups.values()];
}

/**
 * Opens a scanned package in a room: the matching package in stock (or a new
 * one, when it was never received). The package that was open there for the
 * same product is closed as used up. Returns the package.
 */
export async function openScannedPackage(
  practiceId: string | null,
  product: MaterialProduct,
  scan: ParsedUdi,
  roomId: string | null
): Promise<{ item?: MaterialItem; closed?: number; wasReceived?: boolean; alreadyOpen?: boolean; error?: string }> {
  if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
  const matches = await findStockPackages(product, scan);
  const inStock = matches.find((m) => m.status === 'in_stock');
  if (!inStock) {
    const openHere = matches.find((m) => m.status === 'open' && m.roomId === roomId);
    if (openHere && scan.serial) return { item: openHere, closed: 0, wasReceived: true, alreadyOpen: true };
  }
  let item = inStock;
  if (!item) {
    const { data, error } = await supabase
      .from('material_items')
      .insert({ practice_id: practiceId, product_id: product.id, status: 'in_stock', ...scanFields(scan) })
      .select(ITEM_COLUMNS)
      .single();
    if (error) return { error: error.message };
    item = toItem(data as unknown as ItemRow);
  }
  const { data: closed, error } = await supabase.rpc('open_material_item', { p_item_id: item.id, p_room_id: roomId });
  if (error) return { error: error.message };
  return { item: { ...item, status: 'open', roomId }, closed: (closed as number | null) ?? 0, wasReceived: !!inStock };
}

/** How to take back useUpScannedPackage when recording the usage fails. */
export type UseUpUndo = { kind: 'restore'; itemId: string; status: MaterialItem['status']; roomId: string | null } | { kind: 'delete'; itemId: string };

/** Marks a scanned single-use package (implant …) as used: from stock, or new.
 *  A package with a serial number that is already used up is refused — the
 *  same implant can't be recorded twice (code review round 10). */
export async function useUpScannedPackage(
  practiceId: string | null,
  product: MaterialProduct,
  scan: ParsedUdi,
  roomId: string | null
): Promise<{ item?: MaterialItem; wasReceived?: boolean; undo?: UseUpUndo; error?: string }> {
  if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
  const matches = await findStockPackages(product, scan);
  const existing = matches.find((m) => m.status === 'in_stock') ?? matches.find((m) => m.status === 'open');
  if (existing) {
    const { error } = await supabase.from('material_items').update({ status: 'used_up', room_id: roomId }).eq('id', existing.id);
    if (error) return { error: error.message };
    return { item: existing, wasReceived: true, undo: { kind: 'restore', itemId: existing.id, status: existing.status, roomId: existing.roomId } };
  }
  if (scan.serial) {
    let used = supabase.from('material_items').select('id').eq('product_id', product.id).eq('serial', scan.serial).eq('status', 'used_up');
    used = scan.lot ? used.eq('lot', scan.lot) : used.is('lot', null);
    const { data: usedUp, error: usedError } = await used.limit(1);
    if (usedError) return { error: usedError.message };
    if (usedUp && usedUp.length > 0) {
      return { error: `Paket ${product.name}${scan.lot ? ` LOT ${scan.lot}` : ''}, SN ${scan.serial} je že porabljen — ni zabeležen še enkrat.` };
    }
  }
  const { data, error } = await supabase
    .from('material_items')
    .insert({ practice_id: practiceId, product_id: product.id, status: 'used_up', room_id: roomId, ...scanFields(scan) })
    .select(ITEM_COLUMNS)
    .single();
  if (error) return { error: error.message };
  const item = toItem(data as unknown as ItemRow);
  return { item, wasReceived: false, undo: { kind: 'delete', itemId: item.id } };
}

/** Takes back useUpScannedPackage when the usage couldn't be recorded, so the
 *  package doesn't vanish from stock and recall without a patient. */
export async function undoUseUp(undo: UseUpUndo): Promise<void> {
  if (undo.kind === 'restore') {
    await supabase.from('material_items').update({ status: undo.status, room_id: undo.roomId }).eq('id', undo.itemId);
    return;
  }
  // A package made by this scan: back to in stock (only such may be deleted), then gone.
  await supabase.from('material_items').update({ status: 'in_stock', room_id: null }).eq('id', undo.itemId);
  await supabase.from('material_items').delete().eq('id', undo.itemId).eq('status', 'in_stock');
}

/** Opens a package already in stock (from the stock list, without scanning). */
export async function openStockItem(itemId: string, roomId: string | null): Promise<{ closed?: number; error?: string }> {
  const { data, error } = await supabase.rpc('open_material_item', { p_item_id: itemId, p_room_id: roomId });
  return error ? { error: error.message } : { closed: (data as number | null) ?? 0 };
}

export async function setItemStatus(itemId: string, status: 'used_up' | 'discarded' | 'in_stock'): Promise<{ error?: string }> {
  const { error } = await supabase
    .from('material_items')
    .update(status === 'in_stock' ? { status, room_id: null } : { status })
    .eq('id', itemId);
  return error ? { error: error.message } : {};
}

/** Deletes a package received by mistake (only while still in stock). */
export async function deleteStockItem(itemId: string): Promise<{ error?: string }> {
  const { error, count } = await supabase.from('material_items').delete({ count: 'exact' }).eq('id', itemId).eq('status', 'in_stock');
  if (error) return { error: error.message };
  return count ? {} : { error: 'Paketa ni mogoče izbrisati.' };
}

// ---------------------------------------------------------------- Expiry settings

export interface MaterialSettings {
  /** Off = stock only (FEFO, expiry); nothing recorded on patients. */
  mdrEnabled: boolean;
  warnDays: number;
  emailEnabled: boolean;
  emailTo: string | null;
}

export function useMaterialSettings() {
  const { practiceId } = usePracticeContext();
  const [settings, setSettings] = useState<MaterialSettings>({ mdrEnabled: true, warnDays: 30, emailEnabled: true, emailTo: null });
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('material_settings')
      .select('mdr_enabled, warn_days, email_enabled, email_to')
      .maybeSingle()
      .then(({ data }) => {
        if (cancelled) return;
        if (data) setSettings({ mdrEnabled: data.mdr_enabled, warnDays: data.warn_days, emailEnabled: data.email_enabled, emailTo: data.email_to });
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = useCallback(
    async (next: MaterialSettings): Promise<{ error?: string }> => {
      if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
      const { error } = await supabase.from('material_settings').upsert(
        {
          practice_id: practiceId,
          mdr_enabled: next.mdrEnabled,
          warn_days: next.warnDays,
          email_enabled: next.emailEnabled,
          email_to: next.emailTo?.trim() || null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'practice_id' }
      );
      if (error) return { error: error.message };
      setSettings(next);
      return {};
    },
    [practiceId]
  );

  return { settings, loaded, save };
}

/**
 * The ordinacija of the signed-in user, from Nastavitve → Ekipa (the team
 * member linked to this login, and their room) — the default when a package
 * is opened. Null when not linked or no room.
 */
export function useMyRoomId(): string | null {
  const [roomId, setRoomId] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data: auth } = await supabase.auth.getSession();
      const userId = auth.session?.user.id;
      if (!userId) return;
      const { data } = await supabase
        .from('therapists')
        .select('room_id')
        .eq('user_id', userId)
        .is('archived_at', null)
        .not('room_id', 'is', null)
        .limit(1)
        .maybeSingle();
      if (!cancelled) setRoomId((data?.room_id as string | null) ?? null);
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return roomId;
}

/** "Pošlji obvestilo zdaj" — the current expiry list to the practice's address. */
export async function sendMaterialExpiryNow(): Promise<{ sent: boolean; message?: string; error?: string }> {
  const { data, error } = await supabase.functions.invoke('send-material-expiry', { body: {} });
  if (error) return { sent: false, error: error.message };
  const result = data as { sent?: boolean; message?: string; recipient?: string; error?: string };
  if (result.error) return { sent: false, error: result.error };
  return { sent: !!result.sent, message: result.sent ? `Poslano na ${result.recipient}.` : result.message };
}

/** Packages in stock/open that expire within `days` (expired ones included). */
export function useMaterialExpiryAlerts() {
  const [alerts, setAlerts] = useState<{ expired: number; soon: number; warnDays: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data: settings } = await supabase.from('material_settings').select('warn_days').maybeSingle();
      const warnDays = (settings?.warn_days as number | undefined) ?? 30;
      const { data, error } = await supabase
        .from('material_items')
        .select('expiry_date')
        .in('status', ['in_stock', 'open'])
        .lte('expiry_date', isoInDays(warnDays));
      if (cancelled || error) return;
      const today = todayIso();
      const rows = (data ?? []) as { expiry_date: string }[];
      setAlerts({ expired: rows.filter((r) => r.expiry_date < today).length, soon: rows.filter((r) => r.expiry_date >= today).length, warnDays });
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return alerts;
}

// ---------------------------------------------------------------- One patient

export function usePatientMaterials(patientId: string) {
  const { practiceId } = usePracticeContext();
  const [usages, setUsages] = useState<MaterialUsage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    supabase
      .from('material_usages')
      .select(USAGE_COLUMNS)
      .eq('patient_id', patientId)
      .order('created_at', { ascending: false })
      .then(({ data, error: fetchError }) => {
        if (cancelled) return;
        // Before migration 063 the table doesn't exist: show nothing.
        if (fetchError) setError(fetchError.message);
        else {
          setError(null);
          setUsages(((data ?? []) as UsageRow[]).map(toUsage));
        }
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [patientId, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);

  /** Records a stock package (open in the room, or just scanned) in a visit. */
  const addUsageFromItem = useCallback(
    async (visitId: string, item: MaterialItem, teeth: string[], roomId: string | null): Promise<{ error?: string }> => {
      const { error: insertError } = await supabase.from('material_usages').insert({
        // practice/patient and the package's identity are stamped by the
        // database from the visit and the stock package.
        practice_id: practiceId,
        patient_id: patientId,
        visit_id: visitId,
        item_id: item.id,
        room_id: roomId,
        product_id: item.productId,
        code_type: item.codeType,
        product_code: item.productCode,
        product_name: item.productName,
        lot: item.lot,
        serial: item.serial,
        expiry_date: item.expiryDate,
        production_date: item.productionDate,
        raw_code: item.rawCode,
        teeth,
      });
      if (insertError) return { error: insertError.message };
      reload();
      return {};
    },
    [patientId, practiceId, reload]
  );

  /** Removes a recorded material; a single-use package goes back to stock. */
  const removeUsage = useCallback(
    async (usage: MaterialUsage): Promise<{ error?: string }> => {
      const { error: deleteError } = await supabase.from('material_usages').delete().eq('id', usage.id);
      if (deleteError) return { error: deleteError.message };
      if (usage.itemId && usage.productId) {
        const { data: product } = await supabase.from('material_products').select('single_use').eq('id', usage.productId).maybeSingle();
        if (product?.single_use) {
          await supabase.from('material_items').update({ status: 'in_stock', room_id: null }).eq('id', usage.itemId).eq('status', 'used_up');
        }
      }
      reload();
      return {};
    },
    [reload]
  );

  const setUsageTeeth = useCallback(
    async (id: string, teeth: string[]): Promise<{ error?: string }> => {
      const { error: updateError } = await supabase.from('material_usages').update({ teeth }).eq('id', id);
      if (updateError) return { error: updateError.message };
      reload();
      return {};
    },
    [reload]
  );

  return { usages, loading, error, reload, addUsageFromItem, removeUsage, setUsageTeeth };
}

// ---------------------------------------------------------------- Recall

/** Where a package came from: its Skladišče receipt (migration 068). */
export interface SupplySource {
  receiptNumber: string | null;
  receiptDate: string;
  supplierName: string | null;
  supplierInvoice: string | null;
  deliveryNote: string | null;
}

// material_items → its receipt line → the receipt and supplier.
const SUPPLY_SELECT =
  'stock_document_lines(stock_documents(number, doc_date, status, supplier_doc_number, delivery_note_number, suppliers(name)))';

type SupplyRow = {
  stock_document_lines: {
    stock_documents: {
      number: string | null;
      doc_date: string;
      status: string;
      supplier_doc_number: string | null;
      delivery_note_number: string | null;
      suppliers: { name: string } | null;
    } | null;
  } | null;
} | null;

function toSupply(row: SupplyRow): SupplySource | null {
  const doc = row?.stock_document_lines?.stock_documents;
  if (!doc || doc.status === 'cancelled') return null;
  return {
    receiptNumber: doc.number,
    receiptDate: doc.doc_date,
    supplierName: doc.suppliers?.name ?? null,
    supplierInvoice: doc.supplier_doc_number,
    deliveryNote: doc.delivery_note_number,
  };
}

/** "26-0001 · Curaden · 22. 9. 2026" */
export function supplyLabel(s: SupplySource | null | undefined): string {
  if (!s) return '';
  return [s.supplierName, s.receiptNumber && `prevzem ${s.receiptNumber}`, formatDateSl(s.receiptDate)].filter(Boolean).join(' · ');
}

export interface RecallHit extends MaterialUsage {
  patientName: string;
  patientDob: string | null;
  patientPhone: string | null;
  visitDate: string;
  signedByName: string | null;
  /** The receipt (and supplier) the package came from, when it was received in Skladišče. */
  supply: SupplySource | null;
}

/** Every use of a product (code or name) and/or lot, newest first. */
export async function searchMaterialRecall(productCode: string, lot: string): Promise<{ hits: RecallHit[]; error?: string }> {
  let query = supabase
    .from('material_usages')
    .select(`${USAGE_COLUMNS}, patients!inner(first_name, last_name, dob, phone), visits!inner(date, signed_by_name), material_items(${SUPPLY_SELECT})`)
    .order('created_at', { ascending: false })
    .limit(500);
  // Characters PostgREST's or() syntax / ilike patterns would read as syntax.
  const clean = (s: string) => s.trim().replace(/[,()*%\\]/g, ' ').trim();
  const code = clean(productCode);
  const lotTrim = clean(lot);
  if (code) query = query.or(`product_code.ilike.*${code}*,product_name.ilike.*${code}*`);
  if (lotTrim) query = query.ilike('lot', `%${lotTrim}%`);
  const { data, error } = await query;
  if (error) return { hits: [], error: error.message };
  type Row = UsageRow & {
    patients: { first_name: string; last_name: string; dob: string | null; phone: string | null };
    visits: { date: string; signed_by_name: string | null };
    material_items: SupplyRow;
  };
  return {
    hits: ((data ?? []) as unknown as Row[]).map((r) => ({
      ...toUsage(r),
      patientName: `${r.patients.last_name} ${r.patients.first_name}`.trim(),
      patientDob: r.patients.dob,
      patientPhone: r.patients.phone,
      visitDate: r.visits.date,
      signedByName: r.visits.signed_by_name,
      supply: toSupply(r.material_items),
    })),
  };
}

/** Packages of a recalled product/lot still in stock or open — to withdraw at once (with their receipt). */
export async function searchStockForRecall(productQuery: string, lot: string): Promise<(MaterialItem & { supply: SupplySource | null })[]> {
  const clean = (v: string) => v.trim().replace(/[,()*%\\]/g, ' ').trim();
  const code = clean(productQuery);
  const lotTrim = clean(lot);
  let query = supabase.from('material_items').select(`${ITEM_COLUMNS}, ${SUPPLY_SELECT}`).in('status', ['in_stock', 'open']).limit(500);
  if (code) {
    const { data: named } = await supabase.from('material_products').select('id').ilike('name', `%${code}%`).limit(100);
    const ids = (named ?? []).map((r) => r.id as string);
    query = ids.length ? query.or(`product_code.ilike.*${code}*,product_id.in.(${ids.join(',')})`) : query.ilike('product_code', `%${code}%`);
  }
  if (lotTrim) query = query.ilike('lot', `%${lotTrim}%`);
  const { data } = await query.order('expiry_date');
  return ((data ?? []) as unknown as (ItemRow & NonNullable<SupplyRow>)[]).map((r) => ({ ...toItem(r), supply: toSupply(r) }));
}

export interface RecallReceipt {
  lineId: string;
  supply: SupplySource;
  productName: string;
  lot: string | null;
  expiryDate: string | null;
  quantity: number;
  /** A return to the supplier (Vračilo, migration 071) rather than a delivery. */
  returned: boolean;
}

/** The receipts (deliveries) that brought in a recalled product/lot — who supplied it, when, how much. */
export async function searchRecallReceipts(productQuery: string, lot: string): Promise<RecallReceipt[]> {
  const clean = (v: string) => v.trim().replace(/[,()*%\\]/g, ' ').trim();
  const code = clean(productQuery);
  const lotTrim = clean(lot);
  let query = supabase
    .from('stock_document_lines')
    .select(
      'id, lot, expiry_date, quantity, material_products(name), stock_documents!inner(number, doc_date, status, kind, supplier_doc_number, delivery_note_number, suppliers(name))'
    )
    .eq('stock_documents.status', 'posted')
    .in('stock_documents.kind', ['receipt', 'return'])
    .limit(200);
  if (code) {
    const { data: articles } = await supabase
      .from('material_products')
      .select('id')
      .or(`name.ilike.*${code}*,product_code.ilike.*${code}*,sku.ilike.*${code}*,ean.ilike.*${code}*`)
      .limit(200);
    const ids = (articles ?? []).map((r) => r.id as string);
    if (!ids.length) return [];
    query = query.in('article_id', ids);
  }
  if (lotTrim) query = query.ilike('lot', `%${lotTrim}%`);
  const { data, error } = await query;
  if (error) return [];
  type Row = {
    id: string;
    lot: string | null;
    expiry_date: string | null;
    quantity: number;
    material_products: { name: string } | null;
    stock_documents: NonNullable<NonNullable<SupplyRow>['stock_document_lines']>['stock_documents'] & { kind?: string };
  };
  return ((data ?? []) as unknown as Row[])
    .map((r) => ({
      lineId: r.id,
      supply: toSupply({ stock_document_lines: { stock_documents: r.stock_documents } })!,
      productName: r.material_products?.name ?? '',
      lot: r.lot,
      expiryDate: r.expiry_date,
      quantity: Number(r.quantity),
      returned: r.stock_documents?.kind === 'return',
    }))
    .filter((r) => r.supply)
    .sort((a, b) => b.supply.receiptDate.localeCompare(a.supply.receiptDate));
}

// ---------------------------------------------------------------- Invoice

export interface InvoiceMaterialCandidate extends MaterialUsage {
  visitDate: string;
  /** Ticked automatically: from a visit the invoice's chart lines come from,
      or a visit on the invoice's service date. */
  auto: boolean;
}

/**
 * The patient's materials an invoice may list: everything recorded in the
 * last 120 days.
 */
export function useInvoiceMaterialCandidates(
  patientId: string | null,
  performedServiceIds: string[],
  serviceDate: string,
  enabled: boolean
) {
  const [rows, setRows] = useState<(MaterialUsage & { visitDate: string })[]>([]);
  const [linkedVisitIds, setLinkedVisitIds] = useState<Set<string>>(new Set());
  const [loaded, setLoaded] = useState(false);
  const idsKey = [...performedServiceIds].sort().join(',');

  useEffect(() => {
    if (!patientId || !enabled) return;
    let cancelled = false;
    (async () => {
      const since = new Date(Date.now() - 120 * 24 * 3600 * 1000).toISOString();
      const ids = idsKey ? idsKey.split(',') : [];
      const [usagesResult, linkedResult] = await Promise.all([
        supabase
          .from('material_usages')
          .select(`${USAGE_COLUMNS}, visits!inner(date)`)
          .eq('patient_id', patientId)
          .gte('created_at', since)
          .order('created_at', { ascending: true }),
        ids.length
          ? supabase.from('performed_services').select('visit_id').in('id', ids)
          : Promise.resolve({ data: [] as { visit_id: string }[], error: null }),
      ]);
      if (cancelled) return;
      // Before migration 063 the table doesn't exist: no candidates.
      type Row = UsageRow & { visits: { date: string } };
      setRows(
        usagesResult.error ? [] : ((usagesResult.data ?? []) as unknown as Row[]).map((r) => ({ ...toUsage(r), visitDate: r.visits.date }))
      );
      setLinkedVisitIds(new Set((linkedResult.data ?? []).map((r) => r.visit_id as string)));
      setLoaded(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [patientId, idsKey, enabled]);

  const candidates: InvoiceMaterialCandidate[] = rows.map((r) => ({
    ...r,
    auto: linkedVisitIds.has(r.visitId) || r.visitDate === serviceDate,
  }));
  return { candidates, loaded };
}
