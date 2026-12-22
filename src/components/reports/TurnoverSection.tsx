import { useEffect, useMemo, useState } from 'react';
import { loadInvoices, type ReportInvoice } from '../../hooks/useReports';
import { formatEur } from '../../../supabase/functions/_shared/invoice/render';
import { Tile } from './AccountingExportTab';

// Poročila → Kazalniki → "Promet" (Gregor 2026-12-22: turnover by month and
// year to date). For one year: every month's turnover (issued invoices minus
// credit notes, by issue date) with and without VAT, the number of invoices,
// the same month last year and the difference, and the running total. On top:
// year to date (1 January → today, for an earlier year the whole year)
// compared with the same days last year.

const MONTHS = ['januar', 'februar', 'marec', 'april', 'maj', 'junij', 'julij', 'avgust', 'september', 'oktober', 'november', 'december'];
const ACCENT = '#2e6e62';

interface Props {
  issuerId: string | null;
}

interface Month {
  gross: number;
  net: number;
  invoices: number;
  lastYearGross: number;
}

const round = (n: number) => Math.round(n * 100) / 100;

function diff(now: number, before: number): string {
  if (before === 0) return now === 0 ? '—' : 'novo';
  const d = Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
  return `${d > 0 ? '+' : ''}${String(d).replace('.', ',')} %`;
}

export function TurnoverSection({ issuerId }: Props) {
  const today = new Date();
  const [year, setYear] = useState(today.getFullYear());
  const [invoices, setInvoices] = useState<ReportInvoice[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    setInvoices(null);
    void loadInvoices(`${year - 1}-01-01`, `${year + 1}-01-01`).then((r) => {
      if (stale) return;
      setInvoices(r.data);
      setError(r.error);
    });
    return () => {
      stale = true;
    };
  }, [year]);

  const view = useMemo(() => {
    if (!invoices) return null;
    const list = issuerId ? invoices.filter((i) => i.issuerId === issuerId) : invoices;
    const months: Month[] = MONTHS.map(() => ({ gross: 0, net: 0, invoices: 0, lastYearGross: 0 }));
    const isCurrent = year === today.getFullYear();
    // Year to date: up to today; the same days last year.
    const cutMonth = today.getMonth();
    const cutDay = today.getDate();
    const inYtd = (d: Date) => !isCurrent || d.getMonth() < cutMonth || (d.getMonth() === cutMonth && d.getDate() <= cutDay);
    let ytdGross = 0;
    let ytdNet = 0;
    let ytdInvoices = 0;
    let lastYtdGross = 0;
    let lastYtdNet = 0;
    for (const inv of list) {
      const d = new Date(inv.issuedAt);
      const net = inv.vatBreakdown.reduce((s, v) => s + v.net, 0);
      if (d.getFullYear() === year) {
        const m = months[d.getMonth()];
        m.gross += inv.totalEur;
        m.net += net;
        if (inv.kind === 'invoice') m.invoices++;
        if (inYtd(d)) {
          ytdGross += inv.totalEur;
          ytdNet += net;
          if (inv.kind === 'invoice') ytdInvoices++;
        }
      } else if (d.getFullYear() === year - 1) {
        months[d.getMonth()].lastYearGross += inv.totalEur;
        if (inYtd(d)) {
          lastYtdGross += inv.totalEur;
          lastYtdNet += net;
        }
      }
    }
    for (const m of months) {
      m.gross = round(m.gross);
      m.net = round(m.net);
      m.lastYearGross = round(m.lastYearGross);
    }
    const lastMonth = isCurrent ? cutMonth : 11;
    return {
      months,
      lastMonth,
      isCurrent,
      ytd: { gross: round(ytdGross), net: round(ytdNet), invoices: ytdInvoices },
      lastYtd: { gross: round(lastYtdGross), net: round(lastYtdNet) },
      max: Math.max(1, ...months.map((m) => Math.max(m.gross, m.lastYearGross))),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `today` only decides the cut-off day
  }, [invoices, issuerId, year]);

  const ytdLabel = view?.isCurrent
    ? `1. 1. – ${today.getDate()}. ${today.getMonth() + 1}. ${year}`
    : `celo leto ${year}`;

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-sm font-bold text-[var(--ink,#1c2624)]">Promet</h3>
        <div className="flex items-center gap-1 text-sm">
          <button type="button" onClick={() => setYear((y) => y - 1)} className="rounded px-2 py-0.5 hover:bg-[#f0f4f3]" aria-label="Prejšnje leto">
            ‹
          </button>
          <span className="font-semibold tabular-nums">{year}</span>
          <button
            type="button"
            disabled={year >= today.getFullYear()}
            onClick={() => setYear((y) => y + 1)}
            className="rounded px-2 py-0.5 hover:bg-[#f0f4f3] disabled:opacity-30"
            aria-label="Naslednje leto"
          >
            ›
          </button>
        </div>
        <span className="text-xs text-[var(--muted,#6f7c79)]">izdani računi minus dobropisi, po datumu izdaje</span>
      </div>
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}

      {!view ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Tile label={`Promet ${view.isCurrent ? 'letos (YTD)' : year} z DDV`} value={formatEur(view.ytd.gross)} note={`${ytdLabel} · lani ${formatEur(view.lastYtd.gross)} (${diff(view.ytd.gross, view.lastYtd.gross)})`} />
            <Tile label={`Promet ${view.isCurrent ? 'letos (YTD)' : year} brez DDV`} value={formatEur(view.ytd.net)} note={`lani ${formatEur(view.lastYtd.net)} (${diff(view.ytd.net, view.lastYtd.net)})`} />
            <Tile label="Računi" value={String(view.ytd.invoices)} note={view.ytd.invoices > 0 ? `povprečno ${formatEur(round(view.ytd.gross / view.ytd.invoices))}` : undefined} />
          </div>

          <div className="overflow-x-auto rounded border border-[var(--line,#ccd6d4)]">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#f7faf9] text-xs uppercase text-[var(--ink-soft,#45524f)]">
                <tr>
                  <th className="px-3 py-2">Mesec</th>
                  <th className="px-3 py-2 text-right">Računi</th>
                  <th className="px-3 py-2 text-right">Promet brez DDV</th>
                  <th className="px-3 py-2 text-right">Promet z DDV</th>
                  <th className="px-3 py-2 text-right">Lani z DDV</th>
                  <th className="px-3 py-2 text-right">Razlika</th>
                  <th className="px-3 py-2 text-right">Skupaj od 1. 1.</th>
                  <th className="w-40 px-3 py-2" aria-label="Graf" />
                </tr>
              </thead>
              <tbody>
                {(() => {
                  let running = 0;
                  return view.months.map((m, i) => {
                    const future = i > view.lastMonth;
                    running = round(running + m.gross);
                    return (
                      <tr key={i} className={`border-t border-[var(--line,#ccd6d4)] ${future ? 'text-[var(--muted,#6f7c79)]' : ''}`}>
                        <td className="px-3 py-1.5">{MONTHS[i]}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{future ? '' : m.invoices}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{future ? '' : formatEur(m.net)}</td>
                        <td className="px-3 py-1.5 text-right font-semibold tabular-nums">{future ? '' : formatEur(m.gross)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-[var(--ink-soft,#45524f)]">{formatEur(m.lastYearGross)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{future ? '' : diff(m.gross, m.lastYearGross)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{future ? '' : formatEur(running)}</td>
                        <td className="px-3 py-1.5">
                          <div
                            className="flex flex-col gap-0.5"
                            title={`${MONTHS[i]}: ${future ? '—' : formatEur(m.gross)} · lani ${formatEur(m.lastYearGross)}`}
                          >
                            <div className="h-2 rounded-r" style={{ width: `${future ? 0 : (Math.max(0, m.gross) / view.max) * 100}%`, background: ACCENT }} />
                            <div className="h-1.5 rounded-r" style={{ width: `${(Math.max(0, m.lastYearGross) / view.max) * 100}%`, background: '#b7c6c2' }} />
                          </div>
                        </td>
                      </tr>
                    );
                  });
                })()}
                <tr className="border-t-2 border-[var(--line,#ccd6d4)] font-semibold">
                  <td className="px-3 py-2">{view.isCurrent ? 'Letos do danes' : `Skupaj ${year}`}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{view.ytd.invoices}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatEur(view.ytd.net)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatEur(view.ytd.gross)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatEur(view.lastYtd.gross)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{diff(view.ytd.gross, view.lastYtd.gross)}</td>
                  <td />
                  <td className="px-3 py-2 text-xs font-normal text-[var(--muted,#6f7c79)]">
                    <span className="mr-1 inline-block h-2 w-3 rounded-sm align-middle" style={{ background: ACCENT }} /> {year}{' '}
                    <span className="ml-2 mr-1 inline-block h-1.5 w-3 rounded-sm align-middle" style={{ background: '#b7c6c2' }} /> {year - 1}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          {view.isCurrent && (
            <p className="text-xs text-[var(--muted,#6f7c79)]">
              »Lani« v vrstici »Letos do danes« je promet od 1. 1. do istega dne lani; v vrsticah mesecev je cel mesec lani.
            </p>
          )}
        </>
      )}
    </section>
  );
}
