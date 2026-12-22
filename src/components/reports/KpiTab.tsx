import { useEffect, useMemo, useState } from 'react';
import type { Therapist } from '../../hooks/useTherapists';
import {
  loadAppointments,
  loadInvoices,
  loadNewPatients,
  netOf,
  type ReportAppointment,
  type ReportInvoice,
} from '../../hooks/useReports';
import { formatEur } from '../../../supabase/functions/_shared/invoice/render';
import { periodLabel, previousPeriod, type Period } from './period';
import { Tile } from './AccountingExportTab';
import { TurnoverSection } from './TurnoverSection';

// Poročila → "Kazalniki" (roadmap item 12): the period's revenue, invoices,
// appointments, cancellations / no-shows, new patients and online bookings,
// each compared with the period before; turnover by month + year to date
// (TurnoverSection); revenue by
// team member; the top services; when the practice is busiest. Revenue =
// issued invoices minus credit notes, by issue date.

const ACCENT = '#2e6e62';
const WEEKDAYS = ['Pon', 'Tor', 'Sre', 'Čet', 'Pet', 'Sob', 'Ned'];
const HOURS = Array.from({ length: 14 }, (_, i) => 7 + i); // 7–20

interface Props {
  period: Period;
  issuerId: string | null;
  therapists: Therapist[];
}

interface Data {
  invoices: ReportInvoice[];
  prevInvoices: ReportInvoice[];
  appointments: ReportAppointment[];
  prevAppointments: ReportAppointment[];
  newPatients: { total: number; online: number };
  prevNewPatients: { total: number; online: number };
}

function revenue(list: ReportInvoice[]) {
  let gross = 0;
  let net = 0;
  for (const inv of list) {
    gross += inv.totalEur;
    net += inv.vatBreakdown.reduce((s, v) => s + v.net, 0);
  }
  return { gross: Math.round(gross * 100) / 100, net: Math.round(net * 100) / 100 };
}

function appointmentStats(list: ReportAppointment[]) {
  const all = list.length;
  const cancelled = list.filter((a) => a.status === 'cancelled').length;
  const noShow = list.filter((a) => a.status === 'no_show').length;
  const completed = list.filter((a) => a.status === 'completed').length;
  const online = list.filter((a) => a.source === 'online').length;
  return { all, cancelled, noShow, completed, online, held: all - cancelled };
}

function pct(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 1000) / 10} %`.replace('.', ',') : '—';
}

function change(now: number, before: number): string | undefined {
  if (before === 0) return now === 0 ? undefined : 'prej 0';
  const d = Math.round(((now - before) / Math.abs(before)) * 100);
  return `${d > 0 ? '+' : ''}${d} % glede na prejšnje obdobje`;
}

export function KpiTab({ period, issuerId, therapists }: Props) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    setData(null);
    const prev = previousPeriod(period);
    void Promise.all([
      loadInvoices(period.from, period.to),
      loadInvoices(prev.from, prev.to),
      loadAppointments(period.from, period.to),
      loadAppointments(prev.from, prev.to),
      loadNewPatients(period.from, period.to),
      loadNewPatients(prev.from, prev.to),
    ]).then(([inv, prevInv, appts, prevAppts, np, prevNp]) => {
      if (stale) return;
      setError(inv.error ?? appts.error ?? np.error ?? null);
      setData({
        invoices: inv.data,
        prevInvoices: prevInv.data,
        appointments: appts.data,
        prevAppointments: prevAppts.data,
        newPatients: np,
        prevNewPatients: prevNp,
      });
    });
    return () => {
      stale = true;
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the period is its two dates
  }, [period.from, period.to]);

  const view = useMemo(() => {
    if (!data) return null;
    const byIssuer = (list: ReportInvoice[]) => (issuerId ? list.filter((i) => i.issuerId === issuerId) : list);
    const invoices = byIssuer(data.invoices);
    const prevInvoices = byIssuer(data.prevInvoices);
    const rev = revenue(invoices);
    const prevRev = revenue(prevInvoices);
    const realInvoices = invoices.filter((i) => i.kind === 'invoice');
    const unpaid = invoices.filter((i) => i.kind === 'invoice' && i.paymentMethod === 'transfer' && !i.paidAt && !i.cancelledAt);
    const appts = appointmentStats(data.appointments);
    const prevAppts = appointmentStats(data.prevAppointments);


    // Revenue by team member (net, services and articles).
    const perTherapist = new Map<string, number>();
    for (const inv of invoices) {
      const k = inv.therapistId ?? '';
      perTherapist.set(k, (perTherapist.get(k) ?? 0) + inv.vatBreakdown.reduce((s, v) => s + v.net, 0));
    }
    const therapistRows = [...perTherapist.entries()]
      .map(([id, net]) => ({ name: therapists.find((t) => t.id === id)?.name ?? 'Ni določen', net: Math.round(net * 100) / 100 }))
      .sort((a, b) => b.net - a.net);

    // Top services by net value.
    const services = new Map<string, { name: string; count: number; net: number }>();
    for (const inv of invoices) {
      for (const l of inv.lines) {
        const key = l.code ? `${l.code}|${l.name}` : l.name;
        const s = services.get(key) ?? { name: l.code ? `${l.name} (${l.code})` : l.name, count: 0, net: 0 };
        s.count += inv.kind === 'credit_note' ? -l.quantity : l.quantity;
        s.net += netOf(l.lineTotalEur, l.vatRate);
        services.set(key, s);
      }
    }
    const topServices = [...services.values()]
      .map((s) => ({ ...s, net: Math.round(s.net * 100) / 100 }))
      .filter((s) => s.net !== 0)
      .sort((a, b) => b.net - a.net)
      .slice(0, 10);

    // Busy times: held appointments per weekday × start hour.
    const heat = WEEKDAYS.map(() => HOURS.map(() => 0));
    for (const a of data.appointments) {
      if (a.status === 'cancelled') continue;
      const d = new Date(a.startsAt);
      const row = (d.getDay() + 6) % 7;
      const col = d.getHours() - HOURS[0];
      if (col >= 0 && col < HOURS.length) heat[row][col]++;
    }
    const heatMax = Math.max(0, ...heat.flat());
    const shownDays = WEEKDAYS.map((_, i) => i).filter((i) => i < 5 || heat[i].some((n) => n > 0));

    return { rev, prevRev, realInvoices, unpaid, appts, prevAppts, therapistRows, topServices, heat, heatMax, shownDays };
  }, [data, issuerId, therapists]);

  if (!data || !view) return <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>;
  const { rev, prevRev, realInvoices, unpaid, appts, prevAppts } = view;
  const avg = realInvoices.length > 0 ? realInvoices.reduce((s, i) => s + i.totalEur, 0) / realInvoices.length : 0;
  const prev = previousPeriod(period);

  return (
    <div className="flex flex-col gap-6">
      <TurnoverSection issuerId={issuerId} />
      <hr className="border-[var(--line,#ccd6d4)]" />
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
      <p className="text-xs text-[var(--muted,#6f7c79)]">
        Spodaj: izbrano obdobje {periodLabel(period)}, primerjava s {periodLabel(prev)}.
      </p>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Tile label="Prihodki z DDV" value={formatEur(rev.gross)} note={change(rev.gross, prevRev.gross)} />
        <Tile label="Prihodki brez DDV" value={formatEur(rev.net)} note={change(rev.net, prevRev.net)} />
        <Tile label="Računi" value={String(realInvoices.length)} note={`povprečni račun ${formatEur(Math.round(avg * 100) / 100)}`} />
        <Tile
          label="Neplačani (nakazila)"
          value={formatEur(Math.round(unpaid.reduce((s, i) => s + i.totalEur, 0) * 100) / 100)}
          note={`${unpaid.length} ${unpaid.length === 1 ? 'račun' : 'računov'} iz tega obdobja`}
        />
        <Tile label="Termini" value={String(appts.held)} note={change(appts.held, prevAppts.held)} />
        <Tile label="Odpovedani" value={pct(appts.cancelled, appts.all)} note={`${appts.cancelled} od ${appts.all} naročenih`} />
        <Tile label="Ni prišel" value={pct(appts.noShow, appts.held)} note={`${appts.noShow} od ${appts.held} terminov`} />
        <Tile
          label="Novi pacienti"
          value={String(data.newPatients.total)}
          note={[`${data.newPatients.online} prek spletnega naročanja`, change(data.newPatients.total, data.prevNewPatients.total)].filter(Boolean).join(' · ')}
        />
      </div>
      {appts.online > 0 && <p className="-mt-3 text-xs text-[var(--muted,#6f7c79)]">Spletno naročenih terminov: {appts.online}.</p>}


      <div className="grid gap-6 lg:grid-cols-2">
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-bold text-[var(--ink,#1c2624)]">Prihodki po izvajalcih (brez DDV)</h3>
          {view.therapistRows.length === 0 ? (
            <p className="text-sm text-[var(--muted,#6f7c79)]">Ni računov.</p>
          ) : (
            <div className="flex flex-col gap-1.5">
              {view.therapistRows.map((r) => {
                const max = Math.max(...view.therapistRows.map((x) => x.net), 1);
                return (
                  <div key={r.name} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-2 text-sm" title={`${r.name}: ${formatEur(r.net)}`}>
                    <span className="truncate">{r.name}</span>
                    <div className="h-3 rounded-r" style={{ width: `${Math.max(0, (r.net / max) * 100)}%`, background: ACCENT, minWidth: r.net > 0 ? 2 : 0 }} />
                    <span className="tabular-nums text-[var(--ink-soft,#45524f)]">{formatEur(r.net)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-bold text-[var(--ink,#1c2624)]">Največ prihodkov (brez DDV)</h3>
          {view.topServices.length === 0 ? (
            <p className="text-sm text-[var(--muted,#6f7c79)]">Ni računov.</p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-[var(--ink-soft,#45524f)]">
                <tr>
                  <th className="py-1 pr-2">Storitev / artikel</th>
                  <th className="py-1 pr-2 text-right">Količina</th>
                  <th className="py-1 text-right">Vrednost</th>
                </tr>
              </thead>
              <tbody>
                {view.topServices.map((s) => (
                  <tr key={s.name} className="border-t border-[var(--line,#ccd6d4)]">
                    <td className="py-1 pr-2">{s.name}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{String(Math.round(s.count * 100) / 100).replace('.', ',')}</td>
                    <td className="py-1 text-right tabular-nums">{formatEur(s.net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <section className="flex flex-col gap-2">
        <h3 className="text-sm font-bold text-[var(--ink,#1c2624)]">Kdaj je največ terminov (po začetku termina)</h3>
        {view.heatMax === 0 ? (
          <p className="text-sm text-[var(--muted,#6f7c79)]">V obdobju ni terminov.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="border-separate text-xs" style={{ borderSpacing: 2 }}>
              <thead>
                <tr>
                  <th />
                  {HOURS.map((h) => (
                    <th key={h} className="px-1 font-normal text-[var(--muted,#6f7c79)]">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {view.shownDays.map((d) => (
                  <tr key={d}>
                    <th className="pr-2 text-left font-normal text-[var(--ink-soft,#45524f)]">{WEEKDAYS[d]}</th>
                    {HOURS.map((h, c) => {
                      const n = view.heat[d][c];
                      return (
                        <td
                          key={h}
                          title={`${WEEKDAYS[d]} ${h}:00–${h + 1}:00 — ${n} ${n === 1 ? 'termin' : 'terminov'}`}
                          className="h-6 w-8 rounded-sm"
                          style={{ background: n === 0 ? '#f0f4f3' : ACCENT, opacity: n === 0 ? 1 : 0.15 + 0.85 * (n / view.heatMax) }}
                        />
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="mt-1 text-xs text-[var(--muted,#6f7c79)]">Temnejše polje = več terminov (odpovedani niso šteti). Podrobnost: pokažite z miško.</p>
          </div>
        )}
      </section>
    </div>
  );
}

