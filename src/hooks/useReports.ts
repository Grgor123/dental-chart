import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { fetchAllRows } from '../lib/fetchAllRows';
import { usePracticeContext } from '../contexts/PracticeContext';

// "Poročila" (roadmap items 11 + 12, migration 097): issued invoices and
// credit notes in a period (for the accounting export, commissions and the
// KPIs), the period's appointments and new patients, and the commission
// rates (owners only, RLS).

export interface ReportLine {
  code: string | null;
  name: string;
  toothFdi: string | null;
  quantity: number;
  unit: string | null;
  unitPriceEur: number;
  discountPercent: number;
  vatRate: number;
  lineTotalEur: number; // gross (VAT included); negative on a credit note
  isArticle: boolean;
}

export interface ReportInvoice {
  id: string;
  number: string;
  kind: 'invoice' | 'credit_note';
  issuerId: string | null;
  issuedAt: string;
  serviceDate: string;
  dueDate: string | null;
  paymentMethod: 'cash' | 'card' | 'transfer';
  paidAt: string | null;
  cancelledAt: string | null;
  totalEur: number;
  vatBreakdown: { rate: number; gross: number; net: number; vat: number }[];
  buyerName: string;
  buyerTaxNumber: string | null;
  originalInvoiceId: string | null;
  therapistId: string | null;
  patientId: string | null;
  fursZoi: string | null;
  fursEor: string | null;
  lines: ReportLine[];
}

export interface ReportAppointment {
  startsAt: string;
  status: string;
  therapistId: string | null;
  source: string | null;
  createdAt: string;
}

/** Net (without VAT) of a gross amount at a VAT rate, rounded to cents. */
export function netOf(gross: number, rate: number): number {
  return Math.round((gross * 100) / (100 + rate)) / 100 || 0;
}

/** Local (Slovenian) midnight of a YYYY-MM-DD date, as ISO. */
export function startOfDayIso(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).toISOString();
}

export async function loadInvoices(fromDate: string, toDateExclusive: string): Promise<{ data: ReportInvoice[]; error: string | null }> {
  const res = await fetchAllRows<Record<string, unknown>>((from, to) =>
    supabase
      .from('invoices')
      .select(
        'id, number, kind, issuer_id, issued_at, service_date, due_date, payment_method, paid_at, cancelled_at, total_eur, vat_breakdown, buyer, original_invoice_id, therapist_id, patient_id, furs_zoi, furs_eor, invoice_lines(position, code, name, tooth_fdi, quantity, unit, unit_price_eur, discount_percent, vat_rate, line_total_eur, article_id)'
      )
      .eq('status', 'issued')
      .gte('issued_at', startOfDayIso(fromDate))
      .lt('issued_at', startOfDayIso(toDateExclusive))
      .order('issued_at')
      .order('id')
      .range(from, to)
  );
  const data = res.data.map((r) => {
    const buyer = (r.buyer ?? {}) as { name?: string; tax_number?: string | null };
    const lines = ((r.invoice_lines as Record<string, unknown>[] | null) ?? [])
      .slice()
      .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
      .map((l) => ({
        code: (l.code as string | null) ?? null,
        name: l.name as string,
        toothFdi: (l.tooth_fdi as string | null) ?? null,
        quantity: Number(l.quantity),
        unit: (l.unit as string | null) ?? null,
        unitPriceEur: Number(l.unit_price_eur),
        discountPercent: Number(l.discount_percent),
        vatRate: Number(l.vat_rate),
        lineTotalEur: Number(l.line_total_eur),
        isArticle: l.article_id != null,
      }));
    return {
      id: r.id as string,
      number: (r.number as string | null) ?? '',
      kind: r.kind as ReportInvoice['kind'],
      issuerId: (r.issuer_id as string | null) ?? null,
      issuedAt: r.issued_at as string,
      serviceDate: r.service_date as string,
      dueDate: (r.due_date as string | null) ?? null,
      paymentMethod: r.payment_method as ReportInvoice['paymentMethod'],
      paidAt: (r.paid_at as string | null) ?? null,
      cancelledAt: (r.cancelled_at as string | null) ?? null,
      totalEur: Number(r.total_eur ?? 0),
      vatBreakdown: ((r.vat_breakdown as ReportInvoice['vatBreakdown'] | null) ?? []).map((v) => ({
        rate: Number(v.rate),
        gross: Number(v.gross),
        net: Number(v.net),
        vat: Number(v.vat),
      })),
      buyerName: buyer.name ?? '',
      buyerTaxNumber: buyer.tax_number ?? null,
      originalInvoiceId: (r.original_invoice_id as string | null) ?? null,
      therapistId: (r.therapist_id as string | null) ?? null,
      patientId: (r.patient_id as string | null) ?? null,
      fursZoi: (r.furs_zoi as string | null) ?? null,
      fursEor: (r.furs_eor as string | null) ?? null,
      lines,
    };
  });
  return { data, error: res.error };
}

export async function loadAppointments(fromDate: string, toDateExclusive: string): Promise<{ data: ReportAppointment[]; error: string | null }> {
  const res = await fetchAllRows<Record<string, unknown>>((from, to) =>
    supabase
      .from('appointments')
      .select('id, starts_at, status, therapist_id, source, created_at')
      .gte('starts_at', startOfDayIso(fromDate))
      .lt('starts_at', startOfDayIso(toDateExclusive))
      .order('starts_at')
      .order('id')
      .range(from, to)
  );
  return {
    data: res.data.map((r) => ({
      startsAt: r.starts_at as string,
      status: r.status as string,
      therapistId: (r.therapist_id as string | null) ?? null,
      source: (r.source as string | null) ?? null,
      createdAt: r.created_at as string,
    })),
    error: res.error,
  };
}

/** New patients in the period, and how many came through online booking. */
export async function loadNewPatients(fromDate: string, toDateExclusive: string): Promise<{ total: number; online: number; error: string | null }> {
  const base = () =>
    supabase
      .from('patients')
      .select('id', { count: 'exact', head: true })
      .gte('created_at', startOfDayIso(fromDate))
      .lt('created_at', startOfDayIso(toDateExclusive));
  const [all, online] = await Promise.all([base(), base().eq('source', 'online')]);
  return { total: all.count ?? 0, online: online.count ?? 0, error: all.error?.message ?? null };
}

/** Commission rates (owners only — RLS returns nothing to others). */
export function useCommissions() {
  const { practiceId } = usePracticeContext();
  const [rates, setRates] = useState<Map<string, number>>(new Map());
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const { data, error: loadError } = await supabase.from('therapist_commissions').select('therapist_id, percent');
    if (loadError) setError(loadError.message);
    else {
      setError(null);
      setRates(new Map((data ?? []).map((r) => [r.therapist_id as string, Number(r.percent)])));
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function setRate(therapistId: string, percent: number | null): Promise<{ error?: string }> {
    const { error: saveError } =
      percent === null
        ? await supabase.from('therapist_commissions').delete().eq('therapist_id', therapistId)
        : await supabase
            .from('therapist_commissions')
            .upsert({ therapist_id: therapistId, practice_id: practiceId, percent }, { onConflict: 'therapist_id' });
    if (saveError) return { error: saveError.message };
    await reload();
    return {};
  }

  return { rates, error, reload, setRate };
}
