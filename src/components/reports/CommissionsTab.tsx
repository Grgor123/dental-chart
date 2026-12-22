import { useEffect, useMemo, useState } from 'react';
import { downloadText } from '../../lib/spreadsheet';
import { toCsv } from '../../hooks/useWarehouse';
import { isBookable, type Therapist } from '../../hooks/useTherapists';
import { loadInvoices, netOf, useCommissions, type ReportInvoice } from '../../hooks/useReports';
import { formatEur } from '../../../supabase/functions/_shared/invoice/render';
import { periodLabel, periodSlug, type Period } from './period';

// Poročila → "Provizije" (roadmap item 11, migration 097): per team member, the
// net value (without VAT) of SERVICES on issued invoices of the period (by
// issue date; credit notes subtract; articles for sale left out), and the
// commission at that person's rate. Who an invoice counts for is its
// "Izvajalec" (set on the invoice). Rates are owners-only (RLS).

interface Props {
  period: Period;
  issuerId: string | null;
  therapists: Therapist[];
}

interface Row {
  therapistId: string | null;
  name: string;
  invoices: number;
  services: number; // net
  articles: number; // net, not in the base
}

const round = (n: number) => Math.round(n * 100) / 100;

export function CommissionsTab({ period, issuerId, therapists }: Props) {
  const { rates, error: ratesError, setRate } = useCommissions();
  const [invoices, setInvoices] = useState<ReportInvoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    let stale = false;
    setLoading(true);
    void loadInvoices(period.from, period.to).then((r) => {
      if (stale) return;
      setInvoices(r.data);
      setError(r.error);
      setLoading(false);
    });
    return () => {
      stale = true;
    };
  }, [period.from, period.to]);

  const rows = useMemo(() => {
    const byId = new Map<string, Row>();
    const key = (id: string | null) => id ?? '';
    for (const t of therapists) {
      if (isBookable(t) && !t.archived) byId.set(t.id, { therapistId: t.id, name: t.name, invoices: 0, services: 0, articles: 0 });
    }
    for (const inv of invoices) {
      if (issuerId && inv.issuerId !== issuerId) continue;
      const k = key(inv.therapistId);
      const row =
        byId.get(k) ??
        (() => {
          const t = therapists.find((x) => x.id === inv.therapistId);
          const r: Row = { therapistId: inv.therapistId, name: t ? t.name : 'Ni določen', invoices: 0, services: 0, articles: 0 };
          byId.set(k, r);
          return r;
        })();
      row.invoices += inv.kind === 'credit_note' ? -1 : 1;
      for (const l of inv.lines) {
        const net = netOf(l.lineTotalEur, l.vatRate);
        if (l.isArticle) row.articles += net;
        else row.services += net;
      }
    }
    return [...byId.values()].map((r) => ({ ...r, services: round(r.services), articles: round(r.articles) }));
  }, [invoices, therapists, issuerId]);

  const commission = (r: Row) => (r.therapistId && rates.has(r.therapistId) ? round((r.services * rates.get(r.therapistId)!) / 100) : null);
  const totalCommission = round(rows.reduce((s, r) => s + (commission(r) ?? 0), 0));

  async function saveRate(therapistId: string) {
    const text = (drafts[therapistId] ?? '').trim().replace(',', '.');
    const value = text === '' ? null : Number(text);
    if (value !== null && (!Number.isFinite(value) || value < 0 || value > 100)) {
      setError('Odstotek mora biti med 0 in 100.');
      return;
    }
    const r = await setRate(therapistId, value);
    if (r.error) setError(r.error);
    else {
      setError(null);
      setDrafts((d) => {
        const next = { ...d };
        delete next[therapistId];
        return next;
      });
    }
  }

  function exportCsv() {
    const header = ['Izvajalec', 'Računi (dobropisi odšteti)', 'Storitve brez DDV', 'Provizija %', 'Provizija', 'Artikli brez DDV (niso v osnovi)'];
    const body = rows.map((r) => [
      r.name,
      r.invoices,
      r.services,
      r.therapistId && rates.has(r.therapistId) ? rates.get(r.therapistId)! : null,
      commission(r),
      r.articles,
    ]);
    downloadText(`provizije-${periodSlug(period)}.csv`, toCsv([header, ...body]));
  }

  if (loading) return <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>;

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-[var(--ink-soft,#45524f)]">
        Osnova za provizijo je vrednost <strong>storitev brez DDV</strong> na računih, izdanih v obdobju {periodLabel(period)}; dobropisi
        se odštejejo, artikli za prodajo niso vključeni. Račun šteje izvajalcu, ki je izbran na računu (polje »Izvajalec«). Odstotke
        vidijo in urejajo samo lastniki.
      </p>
      {(error || ratesError) && <p className="text-sm text-[var(--danger,#b3261e)]">{error ?? ratesError}</p>}

      <div className="overflow-x-auto rounded border border-[var(--line,#ccd6d4)]">
        <table className="w-full text-left text-sm">
          <thead className="bg-[#f7faf9] text-xs uppercase text-[var(--ink-soft,#45524f)]">
            <tr>
              <th className="px-3 py-2">Izvajalec</th>
              <th className="px-3 py-2 text-right">Računi</th>
              <th className="px-3 py-2 text-right">Storitve brez DDV</th>
              <th className="px-3 py-2 text-right">Provizija %</th>
              <th className="px-3 py-2 text-right">Provizija</th>
              <th className="px-3 py-2 text-right" title="Niso v osnovi za provizijo">
                Artikli brez DDV
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.therapistId ?? 'none'} className="border-t border-[var(--line,#ccd6d4)]">
                <td className="px-3 py-2">{r.name}</td>
                <td className="px-3 py-2 text-right tabular-nums">{r.invoices}</td>
                <td className="px-3 py-2 text-right tabular-nums">{formatEur(r.services)}</td>
                <td className="px-3 py-2 text-right">
                  {r.therapistId ? (
                    <input
                      value={drafts[r.therapistId] ?? (rates.has(r.therapistId) ? String(rates.get(r.therapistId)).replace('.', ',') : '')}
                      onChange={(e) => setDrafts((d) => ({ ...d, [r.therapistId!]: e.target.value }))}
                      onBlur={() => r.therapistId && drafts[r.therapistId] !== undefined && void saveRate(r.therapistId)}
                      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
                      inputMode="decimal"
                      placeholder="—"
                      className="w-16 rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-right"
                    />
                  ) : (
                    '—'
                  )}
                </td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums">{commission(r) === null ? '—' : formatEur(commission(r)!)}</td>
                <td className="px-3 py-2 text-right tabular-nums text-[var(--muted,#6f7c79)]">{formatEur(r.articles)}</td>
              </tr>
            ))}
            <tr className="border-t-2 border-[var(--line,#ccd6d4)] font-semibold">
              <td className="px-3 py-2">Skupaj</td>
              <td className="px-3 py-2 text-right tabular-nums">{rows.reduce((s, r) => s + r.invoices, 0)}</td>
              <td className="px-3 py-2 text-right tabular-nums">{formatEur(round(rows.reduce((s, r) => s + r.services, 0)))}</td>
              <td />
              <td className="px-3 py-2 text-right tabular-nums">{formatEur(totalCommission)}</td>
              <td className="px-3 py-2 text-right tabular-nums text-[var(--muted,#6f7c79)]">
                {formatEur(round(rows.reduce((s, r) => s + r.articles, 0)))}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      {rows.some((r) => r.therapistId === null && r.invoices !== 0) && (
        <p className="text-xs text-[#8a5a00]">
          Računi brez izvajalca niso v nobeni proviziji — izvajalca izberete na računu (polje »Izvajalec«).
        </p>
      )}
      <div>
        <button
          type="button"
          onClick={exportCsv}
          className="rounded border border-[var(--accent,#2e6e62)] bg-white px-3 py-1.5 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5]"
        >
          Izvozi v Excel (CSV)
        </button>
      </div>
    </div>
  );
}
