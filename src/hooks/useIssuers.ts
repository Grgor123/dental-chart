import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase } from '../lib/supabase';
import { usePracticeContext } from '../contexts/PracticeContext';
import { formatIban } from '../../supabase/functions/_shared/invoice/payment';
import { DEFAULT_INVOICE_SETTINGS, rowToInvoiceSettings, type InvoiceSettings } from './useInvoiceSettings';

// Izdajatelji — the legal entities a practice issues invoices as (migration
// 065). One is the default; a practice with one issuer never sees the
// difference. Each issuer has its own details (the old "Podatki za račune"),
// allowed payment methods, numbering and price-list items. The practice-wide
// print settings (default format, receipt width) stay in invoice_settings
// and are merged into every issuer's `details` here.

export type PaymentMethod = 'cash' | 'card' | 'transfer';
export const PAYMENT_METHODS: PaymentMethod[] = ['cash', 'card', 'transfer'];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'Gotovina',
  card: 'Kartica',
  transfer: 'Nakazilo (TRR)',
};

export interface Issuer {
  id: string;
  shortName: string;
  isDefault: boolean;
  archived: boolean;
  sortOrder: number;
  paymentMethods: PaymentMethod[];
  defaultPaymentMethod: PaymentMethod;
  /** Adds dental services from the ZZZS šifrant (migration 066). */
  useZzzs: boolean;
  /** "Računi brez imena kupca" (migration 070): issued invoices name "Končni
      kupec" and aren't linked to the patient (e.g. a zavod selling products). */
  anonymousBuyer: boolean;
  /** Issuer details + the practice's print settings. */
  details: InvoiceSettings;
}

/** Short name, else the legal name. */
export function issuerLabel(issuer: Pick<Issuer, 'shortName' | 'details'> | null | undefined): string {
  if (!issuer) return 'Izdajatelj';
  return issuer.shortName.trim() || issuer.details.legalName.trim() || 'Izdajatelj brez naziva';
}

type Row = Record<string, unknown>;

function asMethods(value: unknown): PaymentMethod[] {
  const list = Array.isArray(value) ? value.filter((v): v is PaymentMethod => PAYMENT_METHODS.includes(v as PaymentMethod)) : [];
  return list.length ? PAYMENT_METHODS.filter((m) => list.includes(m)) : [...PAYMENT_METHODS];
}

function rowToIssuer(row: Row, print: Row | null): Issuer {
  const methods = asMethods(row.payment_methods);
  const def = row.default_payment_method as PaymentMethod;
  return {
    id: row.id as string,
    shortName: (row.short_name as string | null) ?? '',
    isDefault: !!row.is_default,
    archived: !!row.archived_at,
    sortOrder: Number(row.sort_order ?? 0),
    paymentMethods: methods,
    defaultPaymentMethod: methods.includes(def) ? def : methods[0],
    useZzzs: !!row.use_zzzs_sifrant,
    anonymousBuyer: !!row.anonymous_buyer,
    details: rowToInvoiceSettings({
      ...row,
      receipt_width_mm: print?.receipt_width_mm ?? 80,
      default_print_format: print?.default_print_format ?? 'a4',
    }),
  };
}

/** Issuer columns only — premise/device labels are never written from here. */
function detailsToRow(s: InvoiceSettings) {
  const blankToNull = (v: string) => v.trim() || null;
  return {
    legal_name: blankToNull(s.legalName),
    address: blankToNull(s.address),
    postal_code: blankToNull(s.postalCode),
    city: blankToNull(s.city),
    tax_number: blankToNull(s.taxNumber.replace(/^SI/i, '').replace(/\s/g, '')),
    registration_number: blankToNull(s.registrationNumber),
    vat_payer: s.vatPayer,
    iban: s.iban.trim() ? formatIban(s.iban) : null,
    bank_name: blankToNull(s.bankName),
    vat_exempt_note: s.vatExemptNote.trim() || DEFAULT_INVOICE_SETTINGS.vatExemptNote,
    payment_due_days: s.paymentDueDays,
    footer_note: blankToNull(s.footerNote),
    phone: blankToNull(s.phone),
    email: blankToNull(s.email),
    website: blankToNull(s.website),
    show_phone: s.showPhone,
    show_email: s.showEmail,
    show_website: s.showWebsite,
    logo_data_url: s.logoDataUrl || null,
  };
}

/** Same details once stored (trimmed, IBAN formatted, "SI" dropped …)? */
export function sameIssuerDetails(a: InvoiceSettings, b: InvoiceSettings): boolean {
  return JSON.stringify(detailsToRow(a)) === JSON.stringify(detailsToRow(b));
}

function translate(message: string): string {
  if (/row-level security|owner_only/i.test(message)) return 'Izdajatelje lahko ureja le lastnik ordinacije.';
  if (/issuer_default_cannot_be_archived/.test(message))
    return 'Privzetega izdajatelja ni mogoče arhivirati — najprej nastavite drugega kot privzetega.';
  if (/issuer_archived/.test(message)) return 'Arhiviranega izdajatelja ni mogoče nastaviti kot privzetega.';
  if (/default_payment_method|payment_methods/.test(message)) return 'Izberite vsaj en način plačila; privzeti mora biti med izbranimi.';
  return message;
}

export function useIssuers() {
  const { practiceId } = usePracticeContext();
  const [issuers, setIssuers] = useState<Issuer[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [issuersRes, printRes] = await Promise.all([
      supabase.from('issuers').select('*').order('sort_order').order('created_at'),
      supabase.from('invoice_settings').select('receipt_width_mm, default_print_format').maybeSingle(),
    ]);
    if (issuersRes.error) {
      setError(issuersRes.error.message);
    } else {
      const next = (issuersRes.data as Row[]).map((r) => rowToIssuer(r, printRes.data as Row | null));
      // Same object when nothing changed (reloaded on window focus).
      setIssuers((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      setError(null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const active = useMemo(() => issuers.filter((i) => !i.archived), [issuers]);
  const defaultIssuer = useMemo(() => issuers.find((i) => i.isDefault) ?? active[0] ?? null, [issuers, active]);

  const run = useCallback(
    async (fn: () => PromiseLike<{ error: { message: string } | null }>): Promise<{ error?: string }> => {
      const { error: e } = await fn();
      if (e) return { error: translate(e.message) };
      await reload();
      return {};
    },
    [reload],
  );

  /** Saves an issuer's details; the print settings go to the practice. */
  const saveDetails = useCallback(
    async (id: string, details: InvoiceSettings): Promise<{ error?: string }> => {
      if (!practiceId) return { error: 'Ordinacija ni bila najdena — poskusite znova po ponovni prijavi.' };
      const current = issuers.find((i) => i.id === id);
      const printChanged =
        !current ||
        current.details.receiptWidthMm !== details.receiptWidthMm ||
        current.details.defaultPrintFormat !== details.defaultPrintFormat;
      const issuerChanged = !current || JSON.stringify(detailsToRow(current.details)) !== JSON.stringify(detailsToRow(details));
      if (issuerChanged) {
        const { error: e } = await supabase.from('issuers').update(detailsToRow(details)).eq('id', id);
        if (e) return { error: translate(e.message) };
      }
      if (printChanged) {
        const { error: e } = await supabase
          .from('invoice_settings')
          .update({
            receipt_width_mm: details.receiptWidthMm,
            default_print_format: details.defaultPrintFormat,
            updated_at: new Date().toISOString(),
          })
          .eq('practice_id', practiceId);
        if (e) return { error: translate(e.message) };
      }
      await reload();
      return {};
    },
    [practiceId, issuers, reload],
  );

  const create = useCallback(
    async (
      shortName: string,
      details: InvoiceSettings = DEFAULT_INVOICE_SETTINGS,
      payment?: { methods: PaymentMethod[]; defaultMethod: PaymentMethod; anonymousBuyer?: boolean },
    ): Promise<{ id?: string; error?: string }> => {
      if (!practiceId) return { error: 'Ordinacija ni bila najdena — poskusite znova po ponovni prijavi.' };
      // A brand-new row: nothing is copied from the existing issuers.
      const { data, error: e } = await supabase
        .from('issuers')
        .insert({
          practice_id: practiceId,
          short_name: shortName.trim() || null,
          sort_order: issuers.length,
          ...detailsToRow(details),
          ...(payment
            ? {
                payment_methods: PAYMENT_METHODS.filter((m) => payment.methods.includes(m)),
                default_payment_method: payment.defaultMethod,
                ...(payment.anonymousBuyer ? { anonymous_buyer: true } : {}),
              }
            : {}),
        })
        .select('id')
        .single();
      if (e) return { error: translate(e.message) };
      await reload();
      return { id: data.id as string };
    },
    [practiceId, issuers.length, reload],
  );

  const setShortName = useCallback(
    (id: string, shortName: string) =>
      run(() =>
        supabase
          .from('issuers')
          .update({ short_name: shortName.trim() || null })
          .eq('id', id),
      ),
    [run],
  );

  const setPaymentMethods = useCallback(
    (id: string, methods: PaymentMethod[], defaultMethod: PaymentMethod, anonymousBuyer?: boolean) =>
      run(() =>
        supabase
          .from('issuers')
          .update({
            payment_methods: PAYMENT_METHODS.filter((m) => methods.includes(m)),
            default_payment_method: defaultMethod,
            ...(anonymousBuyer === undefined ? {} : { anonymous_buyer: anonymousBuyer }),
          })
          .eq('id', id),
      ),
    [run],
  );

  const setArchived = useCallback(
    (id: string, archived: boolean) =>
      run(() =>
        supabase
          .from('issuers')
          .update({ archived_at: archived ? new Date().toISOString() : null })
          .eq('id', id),
      ),
    [run],
  );

  /** Practice-wide print settings (the same for every issuer). */
  const savePrint = useCallback(
    async (print: { receiptWidthMm: 58 | 80; defaultPrintFormat: 'a4' | 'receipt' }): Promise<{ error?: string }> => {
      if (!practiceId) return { error: 'Ordinacija ni bila najdena — poskusite znova po ponovni prijavi.' };
      const { error: e } = await supabase
        .from('invoice_settings')
        .update({
          receipt_width_mm: print.receiptWidthMm,
          default_print_format: print.defaultPrintFormat,
          updated_at: new Date().toISOString(),
        })
        .eq('practice_id', practiceId);
      if (e) return { error: translate(e.message) };
      await reload();
      return {};
    },
    [practiceId, reload],
  );

  /** The ZZZS šifrant for this issuer; the practice-wide flag (chart → invoice links) follows "any issuer". */
  const setUseZzzs = useCallback(
    async (id: string, on: boolean): Promise<{ error?: string }> => {
      if (!practiceId) return { error: 'Ordinacija ni bila najdena — poskusite znova po ponovni prijavi.' };
      const { error: e } = await supabase.from('issuers').update({ use_zzzs_sifrant: on }).eq('id', id);
      if (e) return { error: translate(e.message) };
      const any = on || issuers.some((i) => i.id !== id && i.useZzzs);
      const { error: e2 } = await supabase
        .from('invoice_settings')
        .upsert({ practice_id: practiceId, use_zzzs_sifrant: any }, { onConflict: 'practice_id' });
      if (e2) return { error: translate(e2.message) };
      await reload();
      return {};
    },
    [practiceId, issuers, reload],
  );

  const setDefault = useCallback((id: string) => run(() => supabase.rpc('set_default_issuer', { p_issuer_id: id })), [run]);

  return {
    issuers,
    active,
    defaultIssuer,
    loading,
    error,
    reload,
    saveDetails,
    savePrint,
    setUseZzzs,
    create,
    setShortName,
    setPaymentMethods,
    setArchived,
    setDefault,
  };
}
