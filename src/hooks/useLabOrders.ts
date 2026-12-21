import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import type { LabOrderStatus } from '../lib/labOrderStatus';

// Lab orders (migration 090), read and written by BOTH sides through RLS: the
// practice edits a draft and moves the order along (send, return after a
// try-in, received, cancel); the lab accepts, works and completes it (step 5).
// Status changes go through the database functions. Only a NEW order is
// emailed to the lab (lab-order-notify — never patient data); everything else
// is the conversation in the app (Gregor): a live timeline (Realtime) and
// unread counts per side (migration 091).

export type LabShape = 'square' | 'oval' | 'triangle';
export type LabEnclosure =
  | 'bite_registration'
  | 'working_impression'
  | 'antagonist_impression'
  | 'study_model'
  | 'face_bow'
  | 'photo'
  | 'digital_scan';

export const ENCLOSURE_LABELS: Record<LabEnclosure, string> = {
  working_impression: 'Odtis delovnega področja',
  antagonist_impression: 'Odtis antagonistov',
  bite_registration: 'Registrat griza',
  study_model: 'Študijski odtis / model',
  face_bow: 'Obrazni lok',
  photo: 'Slika',
  digital_scan: 'Digitalni sken',
};
export const ENCLOSURE_ORDER: LabEnclosure[] = [
  'working_impression',
  'antagonist_impression',
  'bite_registration',
  'study_model',
  'face_bow',
  'photo',
  'digital_scan',
];
export const SHAPE_LABELS: Record<LabShape, string> = { square: 'Kvadratna', oval: 'Ovalna', triangle: 'Trikotna' };
export const VITA_SHADES = ['A1', 'A2', 'A3', 'A3,5', 'A4', 'B1', 'B2', 'B3', 'B4', 'C1', 'C2', 'C3', 'C4', 'D2', 'D3', 'D4'];

export interface LabOrderItem {
  id: string;
  quantity: number;
  code: string | null;
  description: string;
  teeth: string[];
  sortOrder: number;
}

export interface LabOrderEvent {
  id: string;
  side: 'clinic' | 'lab' | 'system';
  kind: string;
  body: string | null;
  dueAt: string | null;
  authorName: string | null;
  createdAt: string;
}

export interface LabOrderMaterial {
  id: string;
  labMaterialId: string | null;
  name: string;
  manufacturer: string | null;
  ceMark: string | null;
  lot: string | null;
  expiry: string | null;
  quantity: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface LabStatement {
  id: string;
  unsignedPath: string;
  signedPath: string | null;
  signerName: string | null;
  issuerName: string | null;
  certSerial: string | null;
  signedAt: string | null;
  verifiedAt: string | null;
  uploadedByName: string | null;
  createdAt: string;
}

export type SignRequestStatus = 'waiting' | 'opened' | 'prepared' | 'signed' | 'failed' | 'cancelled';

export interface StatementUploadResult {
  ok: boolean;
  problems?: string[];
  error?: string;
  signerName?: string | null;
  issuerName?: string | null;
}

export interface LabOrder {
  id: string;
  practiceId: string;
  labId: string;
  labName: string | null;
  /** The practice's lab row has a lab account (sending possible). Practice side only. */
  labConnected: boolean;
  number: string;
  status: LabOrderStatus;
  patientInitials: string;
  patientAge: number | null;
  patientSex: 'M' | 'F' | null;
  prescriberTherapistId: string | null;
  prescriberName: string | null;
  clinicName: string | null;
  clinicAddress: string | null;
  teeth: string[];
  shade: string | null;
  shape: LabShape | null;
  enclosures: LabEnclosure[];
  payer: 'insurance' | 'self' | null;
  dueAt: string | null;
  note: string | null;
  labWorkOrder: string | null;
  createdAt: string;
  sentAt: string | null;
  acceptedAt: string | null;
  /** The dentist approved the work at the try-in (migration 092). */
  approvedAt: string | null;
  completedAt: string | null;
  receivedAt: string | null;
  fittedAt: string | null;
  cancelledAt: string | null;
  items: LabOrderItem[];
  events: LabOrderEvent[];
  materials: LabOrderMaterial[];
  /** Newest first; the signed one (verifiedAt) is the statement. */
  statements: LabStatement[];
}

/** The practice-editable fields of a draft. */
export type LabOrderDraftFields = Partial<
  Pick<
    LabOrder,
    | 'labId'
    | 'prescriberTherapistId'
    | 'prescriberName'
    | 'clinicName'
    | 'clinicAddress'
    | 'teeth'
    | 'shade'
    | 'shape'
    | 'enclosures'
    | 'payer'
    | 'dueAt'
    | 'note'
    | 'patientInitials'
  >
>;

const ORDER_COLUMNS =
  'id, practice_id, lab_id, number, status, patient_initials, patient_age, patient_sex, prescriber_therapist_id, prescriber_name, clinic_name, clinic_address, teeth, shade, shape, enclosures, payer, due_at, note, lab_work_order, created_at, sent_at, accepted_at, approved_at, completed_at, received_at, fitted_at, cancelled_at';

type OrderRow = {
  id: string;
  practice_id: string;
  lab_id: string;
  number: string;
  status: LabOrderStatus;
  patient_initials: string;
  patient_age: number | null;
  patient_sex: 'M' | 'F' | null;
  prescriber_therapist_id: string | null;
  prescriber_name: string | null;
  clinic_name: string | null;
  clinic_address: string | null;
  teeth: string[] | null;
  shade: string | null;
  shape: LabShape | null;
  enclosures: LabEnclosure[] | null;
  payer: 'insurance' | 'self' | null;
  due_at: string | null;
  note: string | null;
  lab_work_order: string | null;
  created_at: string;
  sent_at: string | null;
  accepted_at: string | null;
  approved_at: string | null;
  completed_at: string | null;
  received_at: string | null;
  fitted_at: string | null;
  cancelled_at: string | null;
};

function orderFromRow(r: OrderRow, labName: string | null, labConnected: boolean): Omit<LabOrder, 'items' | 'events' | 'materials' | 'statements'> {
  return {
    id: r.id,
    practiceId: r.practice_id,
    labId: r.lab_id,
    labName,
    labConnected,
    number: r.number,
    status: r.status,
    patientInitials: r.patient_initials,
    patientAge: r.patient_age,
    patientSex: r.patient_sex,
    prescriberTherapistId: r.prescriber_therapist_id,
    prescriberName: r.prescriber_name,
    clinicName: r.clinic_name,
    clinicAddress: r.clinic_address,
    teeth: r.teeth ?? [],
    shade: r.shade,
    shape: r.shape,
    enclosures: r.enclosures ?? [],
    payer: r.payer,
    dueAt: r.due_at,
    note: r.note,
    labWorkOrder: r.lab_work_order,
    createdAt: r.created_at,
    sentAt: r.sent_at,
    acceptedAt: r.accepted_at,
    approvedAt: r.approved_at,
    completedAt: r.completed_at,
    receivedAt: r.received_at,
    fittedAt: r.fitted_at,
    cancelledAt: r.cancelled_at,
  };
}

function draftToRow(f: LabOrderDraftFields): Record<string, unknown> {
  const t = (v: string | null | undefined) => (v == null ? null : v.trim() || null);
  const out: Record<string, unknown> = {};
  if (f.labId !== undefined) out.lab_id = f.labId;
  if (f.prescriberTherapistId !== undefined) out.prescriber_therapist_id = f.prescriberTherapistId;
  if (f.prescriberName !== undefined) out.prescriber_name = t(f.prescriberName);
  if (f.clinicName !== undefined) out.clinic_name = t(f.clinicName);
  if (f.clinicAddress !== undefined) out.clinic_address = t(f.clinicAddress);
  if (f.teeth !== undefined) out.teeth = f.teeth;
  if (f.shade !== undefined) out.shade = t(f.shade);
  if (f.shape !== undefined) out.shape = f.shape;
  if (f.enclosures !== undefined) out.enclosures = f.enclosures;
  if (f.payer !== undefined) out.payer = f.payer;
  if (f.dueAt !== undefined) out.due_at = f.dueAt;
  if (f.note !== undefined) out.note = t(f.note);
  if (f.patientInitials !== undefined) out.patient_initials = (f.patientInitials ?? '').trim();
  return out;
}

/** Teeth typed as "11 12, 21" → valid FDI numbers (permanent 11–48, milk 51–85). */
export function parseTeeth(text: string): string[] {
  const out: string[] = [];
  for (const t of text.split(/[\s,;]+/)) {
    if (/^([1-4][1-8]|[5-8][1-5])$/.test(t) && !out.includes(t)) out.push(t);
  }
  return out;
}

/** FDI order: upper right → upper left, lower left → lower right (as on the chart). */
export function sortTeeth(teeth: string[]): string[] {
  const rank = (t: string) => {
    const q = Number(t[0]);
    const n = Number(t[1]);
    const quadrant = q > 4 ? q - 4 : q; // milk 5–8 sit at the positions of 1–4
    const pos = quadrant === 1 ? 8 - n : quadrant === 2 ? 7 + n : quadrant === 4 ? 24 - n : 23 + n;
    return pos + (q > 4 ? 0.5 : 0);
  };
  return [...teeth].sort((a, b) => rank(a) - rank(b));
}

async function functionError(error: unknown): Promise<string> {
  const ctx = (error as { context?: Response }).context;
  if (ctx && typeof ctx.json === 'function') {
    const payload = await ctx.json().catch(() => null);
    if (payload?.error) return payload.error as string;
  }
  return error instanceof Error ? error.message : 'Napaka pri povezavi.';
}

async function notify(orderId: string, event: string): Promise<void> {
  // Best effort: the order itself is already saved; an email failure never undoes it.
  try {
    await supabase.functions.invoke('lab-order-notify', { body: { orderId, event, appUrl: window.location.origin } });
  } catch {
    // ignore
  }
}

// ---------------------------------------------------------------- Unread
/** Unread events from the other side per order (migration 091), live. */
export function useLabOrdersUnread() {
  const [unread, setUnread] = useState<Record<string, number>>({});
  const load = useCallback(async () => {
    const { data } = await supabase.rpc('lab_orders_unread');
    setUnread(Object.fromEntries(((data ?? []) as { order_id: string; unread: number }[]).map((r) => [r.order_id, r.unread])));
  }, []);
  useEffect(() => {
    load();
    const channel = supabase
      .channel(`lab-unread-${Math.random().toString(36).slice(2)}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'lab_order_events' }, () => load())
      .subscribe();
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      void supabase.removeChannel(channel);
    };
  }, [load]);
  return { unread, reload: load };
}

// ---------------------------------------------------------------- One patient's orders
export interface LabOrderSummary {
  id: string;
  number: string;
  status: LabOrderStatus;
  labName: string | null;
  dueAt: string | null;
  createdAt: string;
  firstItem: string | null;
  itemCount: number;
}

export function usePatientLabOrders(patientId: string) {
  const [orders, setOrders] = useState<LabOrderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: loadError } = await supabase
      .from('lab_orders')
      .select('id, number, status, due_at, created_at, labs(name), lab_order_items(description, sort_order), lab_order_patients!inner(patient_id)')
      .eq('lab_order_patients.patient_id', patientId)
      .order('created_at', { ascending: false });
    if (loadError) {
      setError(loadError.message);
    } else {
      setError(null);
      type Row = {
        id: string;
        number: string;
        status: LabOrderStatus;
        due_at: string | null;
        created_at: string;
        labs: { name: string } | { name: string }[] | null;
        lab_order_items: { description: string; sort_order: number }[];
      };
      setOrders(
        (data as unknown as Row[]).map((r) => {
          const items = [...(r.lab_order_items ?? [])].sort((a, b) => a.sort_order - b.sort_order);
          const lab = Array.isArray(r.labs) ? r.labs[0] : r.labs;
          return {
            id: r.id,
            number: r.number,
            status: r.status,
            labName: lab?.name ?? null,
            dueAt: r.due_at,
            createdAt: r.created_at,
            firstItem: items[0]?.description ?? null,
            itemCount: items.length,
          };
        })
      );
    }
    setLoading(false);
  }, [patientId]);

  useEffect(() => {
    load();
  }, [load]);

  async function createOrder(labId: string): Promise<{ id?: string; error?: string }> {
    const { data, error: rpcError } = await supabase.rpc('create_lab_order', { p_patient_id: patientId, p_lab_id: labId });
    if (rpcError) return { error: rpcError.message };
    await load();
    return { id: data as string };
  }

  return { orders, loading, error, reload: load, createOrder };
}

// ---------------------------------------------------------------- One order
export function useLabOrder(orderId: string) {
  const [order, setOrder] = useState<LabOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const pending = useRef<LabOrderDraftFields>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    const [orderRes, itemsRes, eventsRes, materialsRes, statementsRes] = await Promise.all([
      supabase.from('lab_orders').select(`${ORDER_COLUMNS}, labs(name, lab_practice_id)`).eq('id', orderId).maybeSingle(),
      supabase.from('lab_order_items').select('id, quantity, code, description, teeth, sort_order').eq('order_id', orderId).order('sort_order'),
      supabase
        .from('lab_order_events')
        .select('id, side, kind, body, due_at, author_name, created_at')
        .eq('order_id', orderId)
        .order('created_at'),
      supabase
        .from('lab_order_materials')
        .select('id, lab_material_id, name, manufacturer, ce_mark, lot, expiry, quantity, created_by_name, created_at')
        .eq('order_id', orderId)
        .order('sort_order')
        .order('created_at'),
      supabase
        .from('lab_statements')
        .select('id, unsigned_path, signed_path, signer_name, issuer_name, cert_serial, signed_at, verified_at, uploaded_by_name, created_at')
        .eq('order_id', orderId)
        .order('created_at', { ascending: false }),
    ]);
    const firstError = orderRes.error ?? itemsRes.error ?? eventsRes.error ?? materialsRes.error ?? statementsRes.error;
    if (firstError) {
      setError(firstError.message);
      setLoading(false);
      return;
    }
    if (!orderRes.data) {
      setError('Naloga ni mogoče najti.');
      setLoading(false);
      return;
    }
    type LabJoin = { name: string; lab_practice_id: string | null } | null;
    const row = orderRes.data as unknown as OrderRow & { labs: LabJoin | LabJoin[] };
    const lab = Array.isArray(row.labs) ? row.labs[0] : row.labs;
    setOrder({
      ...orderFromRow(row, lab?.name ?? null, !!lab?.lab_practice_id),
      items: (itemsRes.data ?? []).map((i) => ({
        id: i.id as string,
        quantity: Number(i.quantity),
        code: i.code as string | null,
        description: i.description as string,
        teeth: (i.teeth as string[] | null) ?? [],
        sortOrder: i.sort_order as number,
      })),
      events: (eventsRes.data ?? []).map((e) => ({
        id: e.id as string,
        side: e.side as LabOrderEvent['side'],
        kind: e.kind as string,
        body: e.body as string | null,
        dueAt: e.due_at as string | null,
        authorName: e.author_name as string | null,
        createdAt: e.created_at as string,
      })),
      materials: (materialsRes.data ?? []).map((m) => ({
        id: m.id as string,
        labMaterialId: m.lab_material_id as string | null,
        name: m.name as string,
        manufacturer: m.manufacturer as string | null,
        ceMark: m.ce_mark as string | null,
        lot: m.lot as string | null,
        expiry: m.expiry as string | null,
        quantity: m.quantity as string | null,
        createdByName: m.created_by_name as string | null,
        createdAt: m.created_at as string,
      })),
      statements: (statementsRes.data ?? []).map((x) => ({
        id: x.id as string,
        unsignedPath: x.unsigned_path as string,
        signedPath: x.signed_path as string | null,
        signerName: x.signer_name as string | null,
        issuerName: x.issuer_name as string | null,
        certSerial: x.cert_serial as string | null,
        signedAt: x.signed_at as string | null,
        verifiedAt: x.verified_at as string | null,
        uploadedByName: x.uploaded_by_name as string | null,
        createdAt: x.created_at as string,
      })),
    });
    // Opening the order (and every new event while it's open) reads it.
    // (A Supabase query is only sent when awaited / then-ed.)
    await supabase.rpc('mark_lab_order_read', { p_order_id: orderId });
    setError(null);
    setLoading(false);
  }, [orderId]);

  useEffect(() => {
    load();
    // Live: the other side's messages and status changes appear at once.
    const channel = supabase
      .channel(`lab-order-${orderId}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'lab_order_events', filter: `order_id=eq.${orderId}` }, () => load())
      .subscribe();
    return () => {
      void supabase.removeChannel(channel);
    };
  }, [load, orderId]);

  // Draft fields: shown at once, saved ~0.6 s after the last change.
  const flush = useCallback(async (): Promise<boolean> => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const patch = pending.current;
    if (Object.keys(patch).length === 0) return true;
    pending.current = {};
    setSaving(true);
    const { error: updateError } = await supabase.from('lab_orders').update(draftToRow(patch)).eq('id', orderId);
    setSaving(false);
    setSaveError(updateError ? updateError.message : null);
    if (updateError) await load();
    return !updateError;
  }, [orderId, load]);

  function updateDraft(fields: LabOrderDraftFields) {
    setOrder((prev) => (prev ? { ...prev, ...fields } : prev));
    pending.current = { ...pending.current, ...fields };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void flush();
    }, 600);
  }

  useEffect(
    () => () => {
      // Leaving the panel saves what's still pending.
      if (timer.current) clearTimeout(timer.current);
      const patch = pending.current;
      if (Object.keys(patch).length > 0) {
        void supabase
          .from('lab_orders')
          .update(draftToRow(patch))
          .eq('id', orderId)
          .then(() => undefined);
      }
    },
    [orderId]
  );

  // ---- lines (draft only) ----
  async function addItem(): Promise<{ error?: string }> {
    const sortOrder = (order?.items.reduce((m, i) => Math.max(m, i.sortOrder), -1) ?? -1) + 1;
    const { data, error: insertError } = await supabase
      .from('lab_order_items')
      .insert({ order_id: orderId, practice_id: order?.practiceId, description: 'Novo delo', teeth: order?.teeth ?? [], sort_order: sortOrder })
      .select('id, quantity, code, description, teeth, sort_order')
      .single();
    if (insertError) return { error: insertError.message };
    setOrder((prev) =>
      prev
        ? {
            ...prev,
            items: [
              ...prev.items,
              {
                id: data.id as string,
                quantity: Number(data.quantity),
                code: data.code as string | null,
                description: data.description as string,
                teeth: (data.teeth as string[] | null) ?? [],
                sortOrder: data.sort_order as number,
              },
            ],
          }
        : prev
    );
    return {};
  }

  async function updateItem(id: string, fields: Partial<Pick<LabOrderItem, 'quantity' | 'code' | 'description' | 'teeth'>>): Promise<{ error?: string }> {
    const row: Record<string, unknown> = {};
    if (fields.quantity !== undefined) row.quantity = fields.quantity;
    if (fields.code !== undefined) row.code = fields.code?.trim() || null;
    if (fields.description !== undefined) row.description = fields.description.trim();
    if (fields.teeth !== undefined) row.teeth = fields.teeth;
    setOrder((prev) => (prev ? { ...prev, items: prev.items.map((i) => (i.id === id ? { ...i, ...fields } : i)) } : prev));
    const { error: updateError } = await supabase.from('lab_order_items').update(row).eq('id', id);
    if (updateError) {
      await load();
      return { error: updateError.message };
    }
    return {};
  }

  async function removeItem(id: string): Promise<{ error?: string }> {
    const { error: deleteError } = await supabase.from('lab_order_items').delete().eq('id', id);
    if (deleteError) return { error: deleteError.message };
    setOrder((prev) => (prev ? { ...prev, items: prev.items.filter((i) => i.id !== id) } : prev));
    return {};
  }

  // ---- the lab's materials (while it works on the order) ----
  async function addMaterial(m: {
    labMaterialId: string | null;
    name: string;
    manufacturer: string | null;
    ceMark: string | null;
    lot: string | null;
    expiry: string | null;
    quantity: string | null;
    rawCode?: string | null;
  }): Promise<{ error?: string }> {
    const { error: insertError } = await supabase.from('lab_order_materials').insert({
      order_id: orderId,
      practice_id: order?.practiceId,
      lab_material_id: m.labMaterialId,
      name: m.name.trim(),
      manufacturer: m.manufacturer?.trim() || null,
      ce_mark: m.ceMark?.trim() || null,
      lot: m.lot?.trim() || null,
      expiry: m.expiry || null,
      quantity: m.quantity?.trim() || null,
      raw_code: m.rawCode ?? null,
      sort_order: order?.materials.length ?? 0,
    });
    if (insertError) return { error: insertError.message };
    await load();
    return {};
  }

  async function removeMaterial(id: string): Promise<{ error?: string }> {
    const { error: deleteError } = await supabase.from('lab_order_materials').delete().eq('id', id);
    if (deleteError) return { error: deleteError.message };
    await load();
    return {};
  }

  // ---- the statement (MDR Annex XIII) — lab-statement Edge Function ----
  async function prepareStatement(): Promise<{ url?: string; statementId?: string; error?: string }> {
    const { data, error: fnError } = await supabase.functions.invoke('lab-statement', { body: { action: 'prepare', orderId } });
    if (fnError) return { error: await functionError(fnError) };
    await load();
    const r = data as { url: string | null; statementId: string };
    return { url: r.url ?? undefined, statementId: r.statementId };
  }

  /** Signing in the app (094): a one-time podpis-izjav:// link for the Windows program. */
  async function startSigning(statementId: string): Promise<{ requestId?: string; url?: string; expiresAt?: string; error?: string }> {
    const { data, error: fnError } = await supabase.functions.invoke('lab-statement', { body: { action: 'sign_request', statementId } });
    if (fnError) return { error: await functionError(fnError) };
    return data as { requestId: string; url: string; expiresAt: string };
  }

  /** Where a signing attempt is (lab_sign_requests, RLS: the lab only). */
  async function signRequestStatus(requestId: string): Promise<{ status: SignRequestStatus; message: string | null } | null> {
    const { data } = await supabase.from('lab_sign_requests').select('status, message').eq('id', requestId).maybeSingle();
    return data ? { status: data.status as SignRequestStatus, message: (data.message as string | null) ?? null } : null;
  }

  async function uploadStatement(statementId: string, file: File): Promise<StatementUploadResult> {
    if (file.size > 8 * 1024 * 1024) return { ok: false, error: 'Datoteka je prevelika (največ 8 MB).' };
    const bytes = new Uint8Array(await file.arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const { data, error: fnError } = await supabase.functions.invoke('lab-statement', {
      body: { action: 'upload', statementId, pdf: btoa(bin) },
    });
    if (fnError) return { ok: false, error: await functionError(fnError) };
    await load();
    return data as StatementUploadResult;
  }

  /** The signed statement to the patient by email (practice; send-lab-statement). */
  async function sendStatementToPatient(): Promise<{ text?: string; error?: string }> {
    const { data, error: fnError } = await supabase.functions.invoke('send-lab-statement', { body: { orderId } });
    if (fnError) return { error: await functionError(fnError) };
    const r = data as { sent: boolean; to?: string; reason?: string };
    return r.sent ? { text: `Izjava je poslana pacientu (${r.to}).` } : { error: r.reason ?? 'Izjave ni bilo mogoče poslati.' };
  }

  /** A short-lived download link for a statement PDF (RLS on the bucket). */
  async function statementUrl(path: string, fileName: string): Promise<string | null> {
    const { data } = await supabase.storage.from('lab-orders').createSignedUrl(path, 300, { download: fileName });
    return data?.signedUrl ?? null;
  }

  // ---- actions ----
  async function rpc(fn: string, args: Record<string, unknown>, event: string | null): Promise<{ error?: string }> {
    if (!(await flush())) return { error: 'Sprememb ni bilo mogoče shraniti.' };
    const { error: rpcError } = await supabase.rpc(fn, args);
    if (rpcError) return { error: rpcError.message };
    await load();
    if (event) void notify(orderId, event);
    return {};
  }

  return {
    order,
    loading,
    error,
    saving,
    saveError,
    reload: load,
    flush,
    updateDraft,
    addItem,
    updateItem,
    removeItem,
    addMaterial,
    removeMaterial,
    prepareStatement,
    startSigning,
    signRequestStatus,
    uploadStatement,
    statementUrl,
    sendStatementToPatient,
    send: () => rpc('send_lab_order', { p_order_id: orderId }, 'sent'),
    cancel: (reason: string) => rpc('cancel_lab_order', { p_order_id: orderId, p_reason: reason }, null),
    returnToLab: (note: string, dueAt: string | null) =>
      rpc('lab_order_return', { p_order_id: orderId, p_note: note, p_due_at: dueAt }, null),
    approve: (note: string) => rpc('approve_lab_order', { p_order_id: orderId, p_note: note }, null),
    fit: (visitId: string | null, teeth: string[]) => rpc('fit_lab_order', { p_order_id: orderId, p_visit_id: visitId, p_teeth: teeth }, null),
    receive: () => rpc('receive_lab_order', { p_order_id: orderId }, null),
    changeDue: (dueAt: string, note: string) => rpc('change_lab_order_due', { p_order_id: orderId, p_due_at: dueAt, p_note: note }, null),
    message: (body: string) => rpc('add_lab_order_message', { p_order_id: orderId, p_body: body }, null),
    // Lab side (step 5 builds the screens):
    accept: (dueAt: string | null, note: string) => rpc('accept_lab_order', { p_order_id: orderId, p_due_at: dueAt, p_note: note }, null),
    toTryin: (note: string) => rpc('lab_order_to_tryin', { p_order_id: orderId, p_note: note }, null),
    setWorkOrder: (value: string) => rpc('set_lab_work_order', { p_order_id: orderId, p_work_order: value }, null),
    deleteDraft: async (): Promise<{ error?: string }> => {
      if (timer.current) clearTimeout(timer.current);
      pending.current = {};
      const { error: deleteError } = await supabase.from('lab_orders').delete().eq('id', orderId);
      return deleteError ? { error: deleteError.message } : {};
    },
  };
}

// ---------------------------------------------------------------- Fitted devices (MDR, step 7)
export interface FittedLabDevice {
  orderId: string;
  number: string;
  labName: string | null;
  work: string[];
  teeth: string[];
  fittedAt: string;
  visitId: string | null;
  materials: { name: string; manufacturer: string | null; ceMark: string | null; lot: string | null }[];
  statement: { signedPath: string; signerName: string | null; issuerName: string | null; signedAt: string | null } | null;
}

/** The patient's fitted custom-made devices (practice side). */
export function usePatientLabDevices(patientId: string) {
  const [devices, setDevices] = useState<FittedLabDevice[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const { data, error: loadError } = await supabase
      .from('lab_order_patients')
      .select(
        'order_id, fitted_visit_id, fitted_teeth, lab_orders!inner(number, status, fitted_at, teeth, labs(name), lab_order_items(description, sort_order), lab_order_materials(name, manufacturer, ce_mark, lot, sort_order), lab_statements(signed_path, signer_name, issuer_name, signed_at, verified_at))'
      )
      .eq('patient_id', patientId)
      .eq('lab_orders.status', 'fitted');
    if (loadError) {
      setError(loadError.message);
      return;
    }
    setError(null);
    type One<T> = T | T[] | null;
    const first = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);
    type O = {
      number: string;
      fitted_at: string;
      teeth: string[] | null;
      labs: One<{ name: string }>;
      lab_order_items: { description: string; sort_order: number }[];
      lab_order_materials: { name: string; manufacturer: string | null; ce_mark: string | null; lot: string | null; sort_order: number }[];
      lab_statements: { signed_path: string | null; signer_name: string | null; issuer_name: string | null; signed_at: string | null; verified_at: string | null }[];
    };
    type R = { order_id: string; fitted_visit_id: string | null; fitted_teeth: string[] | null; lab_orders: One<O> };
    const out: FittedLabDevice[] = [];
    for (const r of (data ?? []) as unknown as R[]) {
      const o = first(r.lab_orders);
      if (!o) continue;
      const st = (o.lab_statements ?? []).find((s) => s.verified_at && s.signed_path);
      out.push({
        orderId: r.order_id,
        number: o.number,
        labName: first(o.labs)?.name ?? null,
        work: [...(o.lab_order_items ?? [])].sort((a, b) => a.sort_order - b.sort_order).map((i) => i.description),
        teeth: r.fitted_teeth?.length ? r.fitted_teeth : (o.teeth ?? []),
        fittedAt: o.fitted_at,
        visitId: r.fitted_visit_id,
        materials: [...(o.lab_order_materials ?? [])]
          .sort((a, b) => a.sort_order - b.sort_order)
          .map((m) => ({ name: m.name, manufacturer: m.manufacturer, ceMark: m.ce_mark, lot: m.lot })),
        statement: st ? { signedPath: st.signed_path!, signerName: st.signer_name, issuerName: st.issuer_name, signedAt: st.signed_at } : null,
      });
    }
    out.sort((a, b) => b.fittedAt.localeCompare(a.fittedAt));
    setDevices(out);
  }, [patientId]);
  useEffect(() => {
    load();
  }, [load]);
  return { devices, error, reload: load };
}

// ---------------------------------------------------------------- Recall (Sledljivost)
export interface LabRecallHit {
  key: string;
  patientId: string | null;
  patientName: string;
  orderNumber: string;
  status: LabOrderStatus;
  labName: string | null;
  material: string;
  manufacturer: string | null;
  ceMark: string | null;
  lot: string | null;
  teeth: string[];
  fittedAt: string | null;
}

/** Lab materials (LOT / CE) on this practice's orders matching a product name and/or LOT. */
export async function searchLabRecall(product: string, lot: string): Promise<{ hits: LabRecallHit[]; error?: string }> {
  const esc = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
  let q = supabase
    .from('lab_order_materials')
    .select(
      'id, name, manufacturer, ce_mark, lot, lab_orders!inner(number, status, fitted_at, teeth, labs(name), lab_order_patients(patient_id, fitted_teeth, patients(first_name, last_name)))'
    )
    .limit(1000);
  if (product.trim()) q = q.ilike('name', `%${esc(product.trim())}%`);
  if (lot.trim()) q = q.ilike('lot', `%${esc(lot.trim())}%`);
  const { data, error } = await q;
  if (error) return { hits: [], error: error.message };
  type One<T> = T | T[] | null;
  const first = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);
  type R = {
    id: string;
    name: string;
    manufacturer: string | null;
    ce_mark: string | null;
    lot: string | null;
    lab_orders: One<{
      number: string;
      status: LabOrderStatus;
      fitted_at: string | null;
      teeth: string[] | null;
      labs: One<{ name: string }>;
      lab_order_patients: One<{ patient_id: string; fitted_teeth: string[] | null; patients: One<{ first_name: string; last_name: string }> }>;
    }>;
  };
  const hits: LabRecallHit[] = [];
  for (const r of (data ?? []) as unknown as R[]) {
    const o = first(r.lab_orders);
    if (!o) continue;
    // Only the practice's own orders carry a patient link (a lab sees none).
    const link = first(o.lab_order_patients);
    const p = link ? first(link.patients) : null;
    if (!link) continue;
    hits.push({
      key: r.id,
      patientId: link.patient_id,
      patientName: p ? `${p.last_name} ${p.first_name}` : '—',
      orderNumber: o.number,
      status: o.status,
      labName: first(o.labs)?.name ?? null,
      material: r.name,
      manufacturer: r.manufacturer,
      ceMark: r.ce_mark,
      lot: r.lot,
      teeth: link.fitted_teeth?.length ? link.fitted_teeth : (o.teeth ?? []),
      fittedAt: o.fitted_at,
    });
  }
  hits.sort((a, b) => a.patientName.localeCompare(b.patientName, 'sl'));
  return { hits };
}
