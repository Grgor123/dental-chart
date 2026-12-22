import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { downloadText } from '../../lib/spreadsheet';
import { toCsv } from '../../hooks/useWarehouse';
import { issuerLabel, type Issuer } from '../../hooks/useIssuers';
import type { Therapist } from '../../hooks/useTherapists';
import { loadInvoices, netOf, type ReportInvoice } from '../../hooks/useReports';
import { formatEur, PAYMENT_METHOD_LABELS } from '../../../supabase/functions/_shared/invoice/render';
import { periodLabel, periodSlug, type Period } from './period';

// Poročila → "Izvoz za računovodstvo" (roadmap item 11): every issued invoice
// and credit note of the period (by issue date), as two Excel-friendly CSV
// files — one row per invoice (base and VAT per rate, payment, FURS) and one
// row per line. Drafts never appear.

function sloDate(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return d.toLocaleDateString('sl-SI', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Europe/Ljubljana' }).replace(/\s/g, '');
}

const rateLabel = (r: number) => `${String(r).replace('.', ',')} %`;

interface Props {
  period: Period;
  issuerId: string | null;
  issuers: Issuer[];
  therapists: Therapist[];
}

export function AccountingExportTab({ period, issuerId, issuers, therapists }: Props) {
  const [invoices, setInvoices] = useState<ReportInvoice[]>([]);
  const [originals, setOriginals] = useState<Map<string, string>>(new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    setLoading(true);
    void (async () => {
      const r = await loadInvoices(period.from, period.to);
      if (stale) return;
      setInvoices(r.data);
      setError(r.error);
      // Numbers of the invoices that credit notes cancel (may be from an earlier period).
      const ids = [...new Set(r.data.map((i) => i.originalInvoiceId).filter((x): x is string => !!x))];
      const map = new Map(r.data.map((i) => [i.id, i.number] as const));
      const missing = ids.filter((id) => !map.has(id));
      if (missing.length > 0) {
        const { data } = await supabase.from('invoices').select('id, number').in('id', missing.slice(0, 500));
        for (const x of data ?? []) map.set(x.id as string, (x.number as string) ?? '');
      }
      if (!stale) {
        setOriginals(map);
        setLoading(false);
      }
    })();
    return () => {
      stale = true;
    };
  }, [period.from, period.to]);

  const shown = useMemo(() => (issuerId ? invoices.filter((i) => i.issuerId === issuerId) : invoices), [invoices, issuerId]);
  const rates = useMemo(() => [...new Set(shown.flatMap((i) => i.vatBreakdown.map((v) => v.rate)))].sort((a, b) => a - b), [shown]);
  const issuerName = (id: string | null) => issuerLabel(issuers.find((i) => i.id === id));
  const therapistName = (id: string | null) => therapists.find((t) => t.id === id)?.name ?? '';

  const totals = useMemo(() => {
    const byRate = new Map<number, { net: number; vat: number; gross: number }>();
    let gross = 0;
    for (const inv of shown) {
      gross += inv.totalEur;
      for (const v of inv.vatBreakdown) {
        const t = byRate.get(v.rate) ?? { net: 0, vat: 0, gross: 0 };
        t.net += v.net;
        t.vat += v.vat;
        t.gross += v.gross;
        byRate.set(v.rate, t);
      }
    }
    return {
      invoices: shown.filter((i) => i.kind === 'invoice').length,
      creditNotes: shown.filter((i) => i.kind === 'credit_note').length,
      gross: Math.round(gross * 100) / 100,
      byRate,
    };
  }, [shown]);

  function exportInvoices() {
    const header = [
      'Izdajatelj',
      'Številka',
      'Vrsta',
      'Datum izdaje',
      'Datum storitve',
      'Datum zapadlosti',
      'Kupec',
      'Davčna št. kupca',
      'Način plačila',
      ...rates.flatMap((r) => [`Osnova ${rateLabel(r)}`, `DDV ${rateLabel(r)}`]),
      'Skupaj z DDV',
      'Plačano dne',
      'Storniran',
      'Dobropis k računu',
      'Izvajalec',
      'ZOI',
      'EOR',
    ];
    const rows = shown.map((inv) => [
      issuerName(inv.issuerId),
      inv.number,
      inv.kind === 'credit_note' ? 'Dobropis' : 'Račun',
      sloDate(inv.issuedAt),
      sloDate(inv.serviceDate),
      sloDate(inv.dueDate),
      inv.buyerName,
      inv.buyerTaxNumber,
      PAYMENT_METHOD_LABELS[inv.paymentMethod],
      ...rates.flatMap((r) => {
        const v = inv.vatBreakdown.find((x) => x.rate === r);
        return [v ? v.net : null, v ? v.vat : null];
      }),
      inv.totalEur,
      sloDate(inv.paidAt),
      inv.cancelledAt ? 'da' : '',
      inv.originalInvoiceId ? (originals.get(inv.originalInvoiceId) ?? '') : '',
      therapistName(inv.therapistId),
      inv.fursZoi,
      inv.fursEor,
    ]);
    downloadText(`racuni-${periodSlug(period)}.csv`, toCsv([header, ...rows]));
  }

  function exportLines() {
    const header = [
      'Izdajatelj',
      'Številka računa',
      'Vrsta',
      'Datum izdaje',
      'Šifra',
      'Naziv',
      'Zob',
      'Količina',
      'EM',
      'Cena z DDV',
      'Popust %',
      'DDV %',
      'Osnova',
      'DDV',
      'Vrednost z DDV',
      'Storitev / artikel',
      'Izvajalec',
    ];
    const rows = shown.flatMap((inv) =>
      inv.lines.map((l) => {
        const net = netOf(l.lineTotalEur, l.vatRate);
        return [
          issuerName(inv.issuerId),
          inv.number,
          inv.kind === 'credit_note' ? 'Dobropis' : 'Račun',
          sloDate(inv.issuedAt),
          l.code,
          l.name,
          l.toothFdi,
          l.quantity,
          l.unit,
          l.unitPriceEur,
          l.discountPercent,
          l.vatRate,
          net,
          Math.round((l.lineTotalEur - net) * 100) / 100,
          l.lineTotalEur,
          l.isArticle ? 'artikel' : 'storitev',
          therapistName(inv.therapistId),
        ];
      })
    );
    downloadText(`postavke-racunov-${periodSlug(period)}.csv`, toCsv([header, ...rows]));
  }

  if (loading) return <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-[var(--ink-soft,#45524f)]">
        Vsi izdani računi in dobropisi v obdobju {periodLabel(period)} (po datumu izdaje)
        {issuerId ? ` — ${issuerName(issuerId)}` : ', vsi izdajatelji'}. Datoteki CSV odprete v Excelu ali ju uvozite v računovodski
        program.
      </p>
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}

      <div className="grid gap-3 sm:grid-cols-3">
        <Tile label="Računi" value={String(totals.invoices)} />
        <Tile label="Dobropisi" value={String(totals.creditNotes)} />
        <Tile label="Skupaj z DDV" value={formatEur(totals.gross)} />
      </div>

      {rates.length > 0 && (
        <table className="w-full max-w-xl text-left text-sm">
          <thead className="text-xs uppercase text-[var(--ink-soft,#45524f)]">
            <tr>
              <th className="py-1.5 pr-3">Stopnja DDV</th>
              <th className="py-1.5 pr-3 text-right">Osnova</th>
              <th className="py-1.5 pr-3 text-right">DDV</th>
              <th className="py-1.5 text-right">Skupaj</th>
            </tr>
          </thead>
          <tbody>
            {rates.map((r) => {
              const t = totals.byRate.get(r)!;
              return (
                <tr key={r} className="border-t border-[var(--line,#ccd6d4)]">
                  <td className="py-1.5 pr-3">{rateLabel(r)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{formatEur(t.net)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{formatEur(t.vat)}</td>
                  <td className="py-1.5 text-right tabular-nums">{formatEur(t.gross)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={shown.length === 0}
          onClick={exportInvoices}
          className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
        >
          Prenesi račune (CSV)
        </button>
        <button
          type="button"
          disabled={shown.length === 0}
          onClick={exportLines}
          className="rounded border border-[var(--accent,#2e6e62)] bg-white px-3 py-1.5 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5] disabled:opacity-50"
        >
          Prenesi postavke (CSV)
        </button>
      </div>
      {shown.length === 0 && <p className="text-sm text-[var(--muted,#6f7c79)]">V tem obdobju ni izdanih računov.</p>}
    </div>
  );
}

export function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded border border-[var(--line,#ccd6d4)] bg-white px-4 py-3">
      <div className="text-xs font-semibold uppercase tracking-wide text-[var(--ink-soft,#45524f)]">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-[var(--ink,#1c2624)]">{value}</div>
      {note && <div className="mt-0.5 text-xs text-[var(--muted,#6f7c79)]">{note}</div>}
    </div>
  );
}
