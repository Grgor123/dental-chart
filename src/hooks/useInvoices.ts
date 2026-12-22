import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { usePracticeContext } from '../contexts/PracticeContext';
import { rowToInvoiceSettings, type InvoiceSettings } from './useInvoiceSettings';
import { DEFAULT_UNIT, type InvoiceBuyer, type PaymentMethod } from '../../supabase/functions/_shared/invoice/render';

// Invoices — supabase/migrations/023_add_invoicing.sql. Drafts are edited
// freely through RLS; issuing and storno go through the issue_invoice() /
// cancel_invoice() functions, which assign the gapless number and freeze the
// invoice. practice_id is auto-stamped by triggers on both tables.

export type InvoiceKind = 'invoice' | 'credit_note';

/** One display state per invoice, used for the list's status chip. */
export type InvoiceState = 'draft' | 'unpaid' | 'paid' | 'cancelled' | 'credit_note';

export const INVOICE_STATE_META: Record<InvoiceState, { label: string; className: string }> = {
  draft: { label: 'Osnutek', className: 'border border-[#9CA3AF] bg-white text-[var(--ink,#1c2624)]' },
  unpaid: { label: 'Neplačan', className: 'bg-[#e0231c] text-white' },
  paid: { label: 'Plačan', className: 'bg-[#4CAF50] text-white' },
  cancelled: { label: 'Storniran', className: 'bg-[#6f7c79] text-white' },
  credit_note: { label: 'Dobropis', className: 'bg-[#45524f] text-white' },
};

export interface InvoiceSummary {
  id: string;
  /** Null for an invoice to someone who isn't a patient (migration 025). */
  patientId: string | null;
  /** The payer's name — the one on the invoice, falling back to the patient. */
  patientName: string;
  kind: InvoiceKind;
  status: 'draft' | 'issued';
  number: string | null;
  issuedAt: string | null;
  createdAt: string;
  serviceDate: string;
  dueDate: string | null;
  paymentMethod: PaymentMethod;
  paidAt: string | null;
  cancelledAt: string | null;
  /** Stored total once issued; the sum of the lines while a draft. */
  totalEur: number;
  /** FURS davčno potrjevanje (migration 032); null = not sent to FURS. */
  fursStatus: 'pending' | 'confirmed' | 'failed' | null;
  /** Who issues it (migration 065); null only before that migration. */
  issuerId: string | null;
  /** Shared by the invoices issued together from one bill (migration 067). */
  billId: string | null;
}

export function invoiceState(inv: Pick<InvoiceSummary, 'status' | 'kind' | 'paidAt' | 'cancelledAt'>): InvoiceState {
  if (inv.status === 'draft') return 'draft';
  if (inv.kind === 'credit_note') return 'credit_note';
  if (inv.cancelledAt) return 'cancelled';
  return inv.paidAt ? 'paid' : 'unpaid';
}

export interface InvoiceLineDraft {
  /** Local key for React lists — not stored. */
  key: string;
  serviceId: string | null;
  /** An article for sale from Skladišče (migration 070) — issuing takes it out of stock. */
  articleId?: string | null;
  code: string | null;
  name: string;
  /** Enota mere, copied from the price list (migration 029). */
  unit: string;
  vatRate: number;
  toothFdi: string | null;
  quantity: number;
  unitPriceEur: number;
  discountPercent: number;
  /** The performed service this line bills (migration 033, "Dodaj iz karte"). */
  performedServiceId?: string | null;
  /** The accepted predračun item this line bills (migration 061, "Dodaj iz predračuna"). */
  treatmentPlanItemId?: string | null;
}

export interface InvoiceDetail extends InvoiceSummary {
  appointmentId: string | null;
  issuedByEmail: string | null;
  note: string;
  lines: InvoiceLineDraft[];
  /** The payer: issue-time snapshot, the payer saved on the draft, or —
      for a fresh draft — the patient's current details. */
  buyer: InvoiceBuyer;
  /** The linked patient's current details ("reset payer to the patient"),
      null when the invoice has no patient. */
  patientBuyer: InvoiceBuyer | null;
  /** Issue-time snapshot of the issuer; null while a draft (use live settings). */
  issuerSnapshot: InvoiceSettings | null;
  originalInvoiceId: string | null;
  originalNumber: string | null;
  /** The credit note that cancelled this invoice, if any. */
  creditNote: { id: string; number: string | null } | null;
  /** The linked patient's email (prefilled as the recipient), if any. */
  patientEmail: string | null;
  /** The patient unsubscribed from email (no aftercare email then). */
  patientEmailOptOut: boolean;
  /** Ticked aftercare topics (migration 034); null = follow the categories. */
  aftercareTopicIds: string[] | null;
  /** "Izvajalec" (migration 097) — the team member the work counts for; internal, not printed. */
  therapistId: string | null;
  /** Materials listed on the invoice (migration 063); null on a draft = pick automatically. */
  materials: InvoiceMaterial[] | null;
  /** Every time this invoice was emailed (migration 026), newest first. */
  emailLog: InvoiceEmailLogEntry[];
  /** FURS davčno potrjevanje (migration 032); null when not sent to FURS. */
  furs: InvoiceFurs | null;
  /** The other invoices issued from the same bill (migration 067), complete
      enough to preview, print and email them together with this one. */
  billSiblings: BillSibling[];
}

export interface BillSibling {
  id: string;
  number: string | null;
  issuerId: string | null;
  kind: InvoiceKind;
  status: 'draft' | 'issued';
  totalEur: number;
  paymentMethod: PaymentMethod;
  issuedAt: string | null;
  serviceDate: string;
  dueDate: string | null;
  paidAt: string | null;
  cancelledAt: string | null;
  note: string;
  buyer: InvoiceBuyer;
  lines: InvoiceLineDraft[];
  issuerSnapshot: InvoiceSettings | null;
  furs: { zoi: string | null; eor: string | null; qr: string | null } | null;
}

function rowToLines(rows: Row[] | null): InvoiceLineDraft[] {
  return (rows ?? [])
    .slice()
    .sort((a, b) => (a.position as number) - (b.position as number))
    .map((l) => ({
      key: l.id as string,
      serviceId: (l.service_id as string | null) ?? null,
      articleId: (l.article_id as string | null) ?? null,
      code: (l.code as string | null) ?? null,
      name: l.name as string,
      unit: (l.unit as string | null) ?? DEFAULT_UNIT,
      vatRate: Number(l.vat_rate),
      toothFdi: (l.tooth_fdi as string | null) ?? null,
      quantity: Number(l.quantity),
      unitPriceEur: Number(l.unit_price_eur),
      discountPercent: Number(l.discount_percent),
      performedServiceId: (l.performed_service_id as string | null) ?? null,
      treatmentPlanItemId: (l.treatment_plan_item_id as string | null) ?? null,
    }));
}

function snapshotBuyer(value: unknown): InvoiceBuyer {
  const b = (value ?? {}) as { name?: string; address?: string | null; postal_code?: string | null; city?: string | null; tax_number?: string | null };
  return { name: b.name ?? '', address: b.address ?? '', postalCode: b.postal_code ?? '', city: b.city ?? '', taxNumber: b.tax_number ?? '' };
}

/** A material/device listed on the invoice — a snapshot of the scan (migration 063). */
export interface InvoiceMaterial {
  usageId: string;
  name: string;
  code: string;
  lot: string | null;
  serial: string | null;
  expiry: string | null;
  teeth: string[];
}

export interface InvoiceFurs {
  status: 'pending' | 'confirmed' | 'failed';
  zoi: string | null;
  eor: string | null;
  /** The FURS QR code's 60-digit value. */
  qr: string | null;
  error: string | null;
  confirmedAt: string | null;
}

export interface InvoiceEmailLogEntry {
  to: string;
  sentAt: string;
  status: string;
  /** 'invoice' (the invoice/credit note itself) or 'aftercare'. */
  type: string;
}

/** What send-aftercare-email did. */
export interface AftercareSendResult {
  status?: 'sent' | 'failed' | 'skipped';
  reason?: 'no_topics' | 'no_patient' | 'no_email' | 'opted_out' | 'disabled' | 'already_sent';
  to?: string;
  error?: string;
}

export interface SendInvoiceEmailInput {
  to: string[];
  subject: string;
  /** Heading inside the email (from the template). */
  heading: string;
  message: string;
  pdfBase64: string;
  filename: string;
  /** The bill's other invoices (migration 067), attached to the same email. */
  extraAttachments?: { invoiceId: string; filename: string; pdfBase64: string }[];
}

export interface SendInvoiceEmailResult {
  results?: { to: string; status: 'sent' | 'failed'; error?: string }[];
  error?: string;
}

export interface DraftFields {
  /** The issuer (migration 065); null = leave as is. */
  issuerId: string | null;
  serviceDate: string;
  paymentMethod: PaymentMethod;
  note: string;
  /** Who pays — editable on the draft (e.g. a company paying for a patient). */
  payer: InvoiceBuyer;
  /** Ticked aftercare topics; null = follow the lines' categories. */
  aftercareTopicIds: string[] | null;
  /** Materials to list; null = the automatic choice (not saved). */
  materials: InvoiceMaterial[] | null;
}

const ERROR_MESSAGES: Record<string, string> = {
  invoice_settings_incomplete:
    'Pred izdajo računa izpolnite podatke izdajatelja (Nastavitve → Izdajatelji) — vsaj naziv in davčno številko.',
  payment_method_not_allowed: 'Izdajatelj tega načina plačila ne sprejema (Nastavitve → Izdajatelji → Načini plačila).',
  invoice_line_wrong_issuer: 'Postavka iz cenika pripada drugemu izdajatelju — odstranite jo ali zamenjajte izdajatelja.',
  issuer_not_in_practice: 'Izdajatelj ni na voljo (morda je arhiviran).',
  invoice_no_lines: 'Račun nima nobene postavke.',
  invoice_not_draft: 'Račun je že izdan.',
  invoice_issued_immutable: 'Izdanega računa ni mogoče spreminjati.',
  invoice_already_cancelled: 'Račun je že storniran.',
  invoice_not_cancellable: 'Tega računa ni mogoče stornirati.',
  invoice_not_found: 'Račun ni bil najden.',
  invoice_no_buyer: 'Vpišite plačnika (vsaj ime oz. naziv).',
  article_kept_in_packages: 'Artikel z UDI kodo (vodi se po paketih) se še ne prodaja na računu.',
  issuer_has_no_warehouse: 'Izdajatelj nima skladišča (Skladišče → Skladišča).',
};

/** The buyer of a quick sale (and of an issuer that issues without names, migration 070). */
export const ANONYMOUS_BUYER_NAME = 'Končni kupec';

/** "+ Prodaja" (migration 070): a draft of the issuer for a buyer who isn't a patient. */
export async function createSaleDraft(practiceId: string | null, issuerId: string): Promise<{ id?: string; error?: string }> {
  if (!practiceId) return { error: 'Ordinacija ni bila najdena — poskusite znova po ponovni prijavi.' };
  const { data, error } = await supabase
    .from('invoices')
    .insert({ practice_id: practiceId, issuer_id: issuerId, buyer: { name: ANONYMOUS_BUYER_NAME } })
    .select('id')
    .single();
  if (error) return { error: friendlyError(error.message) };
  return { id: data.id as string };
}

function friendlyError(message: string): string {
  const key = Object.keys(ERROR_MESSAGES).find((k) => message.includes(k));
  return key ? ERROR_MESSAGES[key] : message;
}

let keyCounter = 0;
export function newLineKey(): string {
  keyCounter += 1;
  return `line-${Date.now()}-${keyCounter}`;
}

type Row = Record<string, unknown>;

function patientName(row: Row): string {
  const buyerName = (row.buyer as { name?: string } | null)?.name?.trim();
  if (buyerName) return buyerName;
  const p = row.patients as { first_name: string; last_name: string } | null;
  return p ? `${p.first_name} ${p.last_name}` : '';
}

function rowToSummary(row: Row): InvoiceSummary {
  const lines = (row.invoice_lines as { line_total_eur: number | string }[] | null) ?? [];
  const linesSum = Math.round(lines.reduce((s, l) => s + Number(l.line_total_eur) * 100, 0)) / 100;
  return {
    id: row.id as string,
    patientId: (row.patient_id as string | null) ?? null,
    patientName: patientName(row),
    kind: row.kind as InvoiceKind,
    status: row.status as 'draft' | 'issued',
    number: (row.number as string | null) ?? null,
    issuedAt: (row.issued_at as string | null) ?? null,
    createdAt: row.created_at as string,
    serviceDate: row.service_date as string,
    dueDate: (row.due_date as string | null) ?? null,
    paymentMethod: row.payment_method as PaymentMethod,
    paidAt: (row.paid_at as string | null) ?? null,
    cancelledAt: (row.cancelled_at as string | null) ?? null,
    totalEur: row.total_eur != null ? Number(row.total_eur) : linesSum,
    fursStatus: (row.furs_status as InvoiceSummary['fursStatus'] | null) ?? null,
    issuerId: (row.issuer_id as string | null) ?? null,
    billId: (row.bill_id as string | null) ?? null,
  };
}

const SUMMARY_COLUMNS =
  'id, issuer_id, bill_id, patient_id, kind, status, number, issued_at, created_at, service_date, due_date, payment_method, paid_at, cancelled_at, total_eur, furs_status, buyer, patients(first_name, last_name), invoice_lines(line_total_eur)';

/** Invoices for one patient (Frame 5) or for the whole practice (Računi). */
export function useInvoiceList(patientId?: string) {
  const { practiceId } = usePracticeContext();
  const [invoices, setInvoices] = useState<InvoiceSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    let query = supabase.from('invoices').select(SUMMARY_COLUMNS).order('created_at', { ascending: false });
    if (patientId) query = query.eq('patient_id', patientId);
    const { data, error: fetchError } = await query;
    if (fetchError) {
      setError(fetchError.message);
    } else {
      setInvoices((data ?? []).map((r) => rowToSummary(r as Row)));
      setError(null);
    }
    setLoading(false);
  }, [patientId]);

  useEffect(() => {
    reload();
  }, [reload]);

  /** New empty draft — for a patient, or (patient null) for a payer typed in
      by hand; returns its id. */
  const createDraft = useCallback(
    async (
      forPatientId: string | null,
      appointmentId: string | null,
      issuerId?: string | null,
    ): Promise<{ id?: string; error?: string }> => {
      if (!forPatientId && !practiceId) return { error: 'Ordinacija ni bila najdena — poskusite znova po ponovni prijavi.' };
      // No issuer → the default one (trigger), which also sets its default payment method.
      const issuer = issuerId ? { issuer_id: issuerId } : {};
      const { data, error: insertError } = await supabase
        .from('invoices')
        // With a patient the trigger derives practice_id; without one it's ours.
        .insert(
          forPatientId ? { patient_id: forPatientId, appointment_id: appointmentId, ...issuer } : { practice_id: practiceId, ...issuer },
        )
        .select('id')
        .single();
      if (insertError) return { error: friendlyError(insertError.message) };
      return { id: data.id as string };
    },
    [practiceId]
  );

  return { invoices, loading, error, reload, createDraft };
}

/** One invoice with its lines, plus every action on it. */
export function useInvoice(invoiceId: string) {
  const [invoice, setInvoice] = useState<InvoiceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [main, creditNotes, emails] = await Promise.all([
      supabase
        .from('invoices')
        .select('*, patients(first_name, last_name, address, postal_code, city, email, email_opt_out), invoice_lines(*)')
        .eq('id', invoiceId)
        .single(),
      supabase.from('invoices').select('id, number').eq('original_invoice_id', invoiceId).limit(1),
      // Fails harmlessly (empty history) until migration 026 adds invoice_id.
      supabase
        .from('email_log')
        .select('recipient_email, sent_at, status, email_type')
        .eq('invoice_id', invoiceId)
        .order('sent_at', { ascending: false }),
    ]);
    if (main.error) {
      setError(main.error.message);
      setLoading(false);
      return;
    }
    const row = main.data as Row;
    // The original's number (on a credit note) is a separate lookup: a
    // self-referencing embed isn't resolved by the API's schema cache.
    let originalNumber: string | null = null;
    if (row.original_invoice_id) {
      const { data: original } = await supabase.from('invoices').select('number').eq('id', row.original_invoice_id as string).maybeSingle();
      originalNumber = (original?.number as string | null) ?? null;
    }
    const patient = row.patients as {
      first_name: string;
      last_name: string;
      address: string | null;
      postal_code: string | null;
      city: string | null;
      email: string | null;
      email_opt_out: boolean | null;
    } | null;
    const buyerSnapshot = row.buyer as {
      name?: string;
      address?: string | null;
      postal_code?: string | null;
      city?: string | null;
      tax_number?: string | null;
    } | null;
    const patientBuyer: InvoiceBuyer | null = patient
      ? {
          name: `${patient.first_name} ${patient.last_name}`,
          address: patient.address ?? '',
          postalCode: patient.postal_code ?? '',
          city: patient.city ?? '',
          taxNumber: '',
        }
      : null;
    const buyer: InvoiceBuyer = buyerSnapshot
      ? {
          name: buyerSnapshot.name ?? '',
          address: buyerSnapshot.address ?? '',
          postalCode: buyerSnapshot.postal_code ?? '',
          city: buyerSnapshot.city ?? '',
          taxNumber: buyerSnapshot.tax_number ?? '',
        }
      : { ...(patientBuyer ?? { name: '', address: '', postalCode: '', city: '', taxNumber: '' }), taxNumber: (row.buyer_tax_number as string | null) ?? '' };
    const lines = ((row.invoice_lines as Row[] | null) ?? [])
      .slice()
      .sort((a, b) => (a.position as number) - (b.position as number))
      .map((l) => ({
        key: l.id as string,
        serviceId: (l.service_id as string | null) ?? null,
        articleId: (l.article_id as string | null) ?? null,
        code: (l.code as string | null) ?? null,
        name: l.name as string,
        unit: (l.unit as string | null) ?? DEFAULT_UNIT,
        vatRate: Number(l.vat_rate),
        toothFdi: (l.tooth_fdi as string | null) ?? null,
        quantity: Number(l.quantity),
        unitPriceEur: Number(l.unit_price_eur),
        discountPercent: Number(l.discount_percent),
        performedServiceId: (l.performed_service_id as string | null) ?? null,
        treatmentPlanItemId: (l.treatment_plan_item_id as string | null) ?? null,
      }));
    const credit = (creditNotes.data ?? [])[0] as { id: string; number: string | null } | undefined;
    let billSiblings: InvoiceDetail['billSiblings'] = [];
    if (row.bill_id) {
      const { data: siblings } = await supabase
        .from('invoices')
        .select('*, invoice_lines(*)')
        .eq('bill_id', row.bill_id as string)
        .neq('id', invoiceId)
        .order('created_at');
      billSiblings = ((siblings ?? []) as Row[]).map((r) => ({
        id: r.id as string,
        number: (r.number as string | null) ?? null,
        issuerId: (r.issuer_id as string | null) ?? null,
        kind: r.kind as InvoiceKind,
        status: r.status as 'draft' | 'issued',
        totalEur: Number(r.total_eur ?? 0),
        paymentMethod: r.payment_method as PaymentMethod,
        issuedAt: (r.issued_at as string | null) ?? null,
        serviceDate: r.service_date as string,
        dueDate: (r.due_date as string | null) ?? null,
        paidAt: (r.paid_at as string | null) ?? null,
        cancelledAt: (r.cancelled_at as string | null) ?? null,
        note: (r.note as string | null) ?? '',
        buyer: snapshotBuyer(r.buyer),
        lines: rowToLines(r.invoice_lines as Row[] | null),
        issuerSnapshot: r.issuer ? rowToInvoiceSettings(r.issuer as Row) : null,
        furs: r.furs_zoi
          ? { zoi: (r.furs_zoi as string | null) ?? null, eor: (r.furs_eor as string | null) ?? null, qr: (r.furs_qr as string | null) ?? null }
          : null,
      }));
    }
    setInvoice({
      ...rowToSummary(row),
      appointmentId: (row.appointment_id as string | null) ?? null,
      issuedByEmail: (row.issued_by_email as string | null) ?? null,
      note: (row.note as string | null) ?? '',
      lines,
      buyer,
      patientBuyer,
      issuerSnapshot: row.issuer ? rowToInvoiceSettings(row.issuer as Row) : null,
      originalInvoiceId: (row.original_invoice_id as string | null) ?? null,
      originalNumber,
      creditNote: credit ? { id: credit.id, number: credit.number } : null,
      patientEmail: patient?.email ?? null,
      patientEmailOptOut: !!patient?.email_opt_out,
      aftercareTopicIds: (row.aftercare_topic_ids as string[] | null) ?? null,
      therapistId: (row.therapist_id as string | null) ?? null,
      materials: Array.isArray(row.materials) ? (row.materials as InvoiceMaterial[]) : null,
      furs: row.furs_status
        ? {
            status: row.furs_status as InvoiceFurs['status'],
            zoi: (row.furs_zoi as string | null) ?? null,
            eor: (row.furs_eor as string | null) ?? null,
            qr: (row.furs_qr as string | null) ?? null,
            error: (row.furs_error as string | null) ?? null,
            confirmedAt: (row.furs_confirmed_at as string | null) ?? null,
          }
        : null,
      billSiblings,
      emailLog: (emails.data ?? []).map((e) => ({
        to: e.recipient_email as string,
        sentAt: e.sent_at as string,
        status: e.status as string,
        type: (e.email_type as string | null) ?? 'invoice',
      })),
    });
    setError(null);
    setLoading(false);
  }, [invoiceId]);

  useEffect(() => {
    setLoading(true);
    reload();
  }, [reload]);

  /** Saves the draft's header fields and replaces its lines. */
  const saveDraft = useCallback(
    async (fields: DraftFields, lines: InvoiceLineDraft[]): Promise<{ error?: string }> => {
      const { error: updateError } = await supabase
        .from('invoices')
        .update({
          ...(fields.issuerId ? { issuer_id: fields.issuerId } : {}),
          service_date: fields.serviceDate,
          payment_method: fields.paymentMethod,
          note: fields.note.trim() || null,
          // The payer as entered; issue_invoice() snapshots it as-is.
          buyer: {
            name: fields.payer.name.trim(),
            address: fields.payer.address.trim() || null,
            postal_code: fields.payer.postalCode.trim() || null,
            city: fields.payer.city.trim() || null,
            tax_number: fields.payer.taxNumber.trim() || null,
          },
          buyer_tax_number: fields.payer.taxNumber.trim() || null,
          aftercare_topic_ids: fields.aftercareTopicIds,
          // Only sent when chosen, so saving works before migration 063 too.
          ...(fields.materials ? { materials: fields.materials } : {}),
        })
        .eq('id', invoiceId);
      if (updateError) return { error: friendlyError(updateError.message) };
      // New lines are written BEFORE the old ones are removed, so a failed
      // write leaves the previously saved lines in place instead of an empty
      // draft (the old delete-then-insert order lost every line when the
      // insert failed).
      const { data: oldLines, error: oldLinesError } = await supabase
        .from('invoice_lines')
        .select('id')
        .eq('invoice_id', invoiceId);
      if (oldLinesError) return { error: friendlyError(oldLinesError.message) };
      let newIds: string[] = [];
      if (lines.length > 0) {
        const { data: inserted, error: insertError } = await supabase.from('invoice_lines').insert(
          lines.map((l, i) => ({
            invoice_id: invoiceId,
            position: i,
            service_id: l.serviceId,
            // Only sent when set, so saving works before migration 070 too.
            ...(l.articleId ? { article_id: l.articleId } : {}),
            code: l.code,
            name: l.name,
            unit: l.unit,
            vat_rate: l.vatRate,
            tooth_fdi: l.toothFdi?.trim() || null,
            quantity: l.quantity,
            unit_price_eur: l.unitPriceEur,
            discount_percent: l.discountPercent,
            performed_service_id: l.performedServiceId ?? null,
            // Only sent when set, so saving works before migration 061 too.
            ...(l.treatmentPlanItemId ? { treatment_plan_item_id: l.treatmentPlanItemId } : {}),
          }))
        ).select('id');
        if (insertError) return { error: friendlyError(insertError.message) };
        newIds = (inserted ?? []).map((l) => l.id as string);
      }
      const oldIds = (oldLines ?? []).map((l) => l.id as string);
      if (oldIds.length > 0) {
        const { error: deleteError } = await supabase.from('invoice_lines').delete().in('id', oldIds);
        if (deleteError) {
          // Take the new copy out again, so the draft doesn't hold every line
          // twice (code review round 9); the old lines are still there.
          if (newIds.length > 0) await supabase.from('invoice_lines').delete().in('id', newIds);
          await reload();
          return { error: friendlyError(deleteError.message) };
        }
      }
      await reload();
      return {};
    },
    [invoiceId, reload]
  );

  const deleteDraft = useCallback(async (): Promise<{ error?: string }> => {
    const { error: deleteError } = await supabase.from('invoices').delete().eq('id', invoiceId);
    if (deleteError) return { error: friendlyError(deleteError.message) };
    return {};
  }, [invoiceId]);

  const issue = useCallback(async (): Promise<{ error?: string }> => {
    const { error: rpcError } = await supabase.rpc('issue_invoice', { p_invoice_id: invoiceId });
    if (rpcError) return { error: friendlyError(rpcError.message) };
    await reload();
    return {};
  }, [invoiceId, reload]);

  /** Issues the draft — one invoice per issuer when it holds several issuers'
      items (issue_bill, migration 067). Returns the issued ids, this one first. */
  const issueBill = useCallback(
    async (methods: Record<string, PaymentMethod>): Promise<{ error?: string; ids?: string[] }> => {
      const { data, error: rpcError } = await supabase.rpc('issue_bill', { p_invoice_id: invoiceId, p_methods: methods });
      if (rpcError) return { error: friendlyError(rpcError.message) };
      await reload();
      return { ids: (data as string[] | null) ?? [invoiceId] };
    },
    [invoiceId, reload]
  );

  const setPaid = useCallback(
    async (paid: boolean): Promise<{ error?: string }> => {
      const { error: updateError } = await supabase
        .from('invoices')
        .update({ paid_at: paid ? new Date().toISOString() : null })
        .eq('id', invoiceId);
      if (updateError) return { error: friendlyError(updateError.message) };
      await reload();
      return {};
    },
    [invoiceId, reload]
  );

  /** "Izvajalec" (migration 097): saved at once, also on an issued invoice (internal, not printed). */
  const setTherapist = useCallback(
    async (therapistId: string | null): Promise<{ error?: string }> => {
      // No reload: on a draft it would reset the editor's unsaved fields.
      const { error: updateError } = await supabase.from('invoices').update({ therapist_id: therapistId }).eq('id', invoiceId);
      if (updateError) return { error: friendlyError(updateError.message) };
      return {};
    },
    [invoiceId]
  );

  /** Storno — returns the new credit note's id. */
  const cancel = useCallback(async (): Promise<{ creditNoteId?: string; error?: string }> => {
    const { data, error: rpcError } = await supabase.rpc('cancel_invoice', { p_invoice_id: invoiceId });
    if (rpcError) return { error: friendlyError(rpcError.message) };
    await reload();
    return { creditNoteId: data as string };
  }, [invoiceId, reload]);

  /** Emails the issued invoice (PDF attached) — supabase/functions/send-invoice-email. */
  const sendByEmail = useCallback(
    async (input: SendInvoiceEmailInput): Promise<SendInvoiceEmailResult> => {
      const { data, error: fnError } = await supabase.functions.invoke('send-invoice-email', {
        body: { invoiceId, ...input },
      });
      // A 4xx/5xx carries its own JSON message in the response body.
      if (fnError) {
        let message = fnError.message;
        const context = (fnError as { context?: Response }).context;
        if (context && typeof context.json === 'function') {
          const payload = await context.json().catch(() => null);
          if (payload?.error) message = payload.error;
          else if (payload?.results) {
            await reload();
            return { results: payload.results };
          }
        }
        return { error: message };
      }
      await reload();
      return { results: (data as SendInvoiceEmailResult).results ?? [] };
    },
    [invoiceId, reload]
  );

  /** Emails the ticked aftercare topics — supabase/functions/send-aftercare-email.
      `auto` (right after issuing) respects the template's on/off switch and
      sends once; a manual send always goes. */
  const sendAftercare = useCallback(
    async (auto: boolean): Promise<AftercareSendResult> => {
      const { data, error: fnError } = await supabase.functions.invoke('send-aftercare-email', {
        body: { invoiceId, auto },
      });
      if (fnError) {
        let message = fnError.message;
        const context = (fnError as { context?: Response }).context;
        if (context && typeof context.json === 'function') {
          const payload = await context.json().catch(() => null);
          if (payload?.error) message = payload.error;
        }
        await reload();
        return { status: 'failed', error: message };
      }
      await reload();
      return data as AftercareSendResult;
    },
    [invoiceId, reload]
  );

  return { invoice, loading, error, reload, saveDraft, deleteDraft, issue, issueBill, setPaid, setTherapist, cancel, sendByEmail, sendAftercare };
}
