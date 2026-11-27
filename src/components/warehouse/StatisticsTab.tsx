import { useEffect, useMemo, useState } from 'react';
import type { Issuer } from '../../hooks/useIssuers';
import { issuerLabel } from '../../hooks/useIssuers';
import { useRooms } from '../../hooks/useRooms';
import { downloadText } from '../../lib/spreadsheet';
import {
  WRITEOFF_REASON_LABELS,
  articleCodeList,
  dateSl,
  formatNumber,
  formatQty,
  loadStockStatistics,
  toCsv,
  todayLjubljana,
  useArticles,
  type Article,
  type StatMovement,
  type StatSale,
} from '../../hooks/useWarehouse';
import { ArticleCode, FIELD_INPUT, Notice, SECONDARY_BUTTON } from './parts';

// Skladišče → Statistika (phase 4, Gregor's choice of three): sales and
// margin per article, consumption and write-offs, stock turnover / slow
// movers — for one issuer and a chosen period, each exportable to Excel (CSV).
// Built from the stock ledger (movements of cancelled documents left out) and
// the issued invoices' article lines. Values are purchase values (average
// price); revenue is without VAT.

type Section = 'prodaja' | 'poraba' | 'obracanje';

function monthStart(offset = 0): string {
  const [y, m] = todayLjubljana().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  return d.toISOString().slice(0, 10);
}
function monthEnd(offset = 0): string {
  const d = new Date(`${monthStart(offset + 1)}T00:00:00Z`);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}

const PRESETS: { label: string; from: () => string; to: () => string }[] = [
  { label: 'Ta mesec', from: () => monthStart(0), to: () => todayLjubljana() },
  { label: 'Prejšnji mesec', from: () => monthStart(-1), to: () => monthEnd(-1) },
  { label: 'Letos', from: () => `${todayLjubljana().slice(0, 4)}-01-01`, to: () => todayLjubljana() },
  { label: 'Lani', from: () => `${Number(todayLjubljana().slice(0, 4)) - 1}-01-01`, to: () => `${Number(todayLjubljana().slice(0, 4)) - 1}-12-31` },
];

export function StatisticsTab({ issuer }: { issuer: Issuer }) {
  const articlesHook = useArticles();
  const { rooms } = useRooms();
  const [section, setSection] = useState<Section>('prodaja');
  const [from, setFrom] = useState(`${todayLjubljana().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(todayLjubljana());
  const [data, setData] = useState<{ movements: StatMovement[]; sales: StatSale[]; onHand: Map<string, number> } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadStockStatistics(issuer.id).then((r) => {
      if (cancelled) return;
      setError(r.error ?? null);
      setData(r);
    });
    return () => {
      cancelled = true;
    };
  }, [issuer.id]);

  const articleById = useMemo(() => new Map(articlesHook.articles.map((a) => [a.id, a])), [articlesHook.articles]);
  const inPeriod = (date: string) => date >= from && date <= to;
  const fileTag = `${issuerLabel(issuer).replace(/[^\p{L}\d]+/gu, '-')}_${from}_${to}`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex gap-1.5">
          {(
            [
              ['prodaja', 'Prodaja in marža'],
              ['poraba', 'Poraba in odpisi'],
              ['obracanje', 'Obračanje zaloge'],
            ] as [Section, string][]
          ).map(([key, text]) => (
            <button
              key={key}
              type="button"
              onClick={() => setSection(key)}
              className={`rounded-full px-3 py-1.5 text-sm ${
                section === key ? 'bg-[#C8D1D9] font-semibold text-[var(--ink,#1c2624)]' : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)]'
              }`}
            >
              {text}
            </button>
          ))}
        </div>
        {section !== 'obracanje' && (
          <>
            <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
              Od
              <input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className={FIELD_INPUT} />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
              Do
              <input type="date" value={to} onChange={(e) => e.target.value && setTo(e.target.value)} className={FIELD_INPUT} />
            </label>
            <div className="flex gap-1 pb-1">
              {PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setFrom(p.from());
                    setTo(p.to());
                  }}
                  className="rounded px-2 py-1 text-xs text-[var(--accent,#2e6e62)] hover:bg-[#eaf4f1]"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      {error && <Notice error>{error}</Notice>}
      {!data || articlesHook.loading ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
      ) : section === 'prodaja' ? (
        <SalesSection data={data} articleById={articleById} inPeriod={inPeriod} fileTag={fileTag} />
      ) : section === 'poraba' ? (
        <ConsumptionSection data={data} articleById={articleById} inPeriod={inPeriod} fileTag={fileTag} roomName={(id) => rooms.find((r) => r.id === id)?.name ?? '—'} />
      ) : (
        <TurnoverSection data={data} articles={articlesHook.articles.filter((a) => a.issuerId === issuer.id && !a.archived)} fileTag={issuerLabel(issuer)} />
      )}
    </div>
  );
}

type Data = { movements: StatMovement[]; sales: StatSale[]; onHand: Map<string, number> };

function ExportButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`${SECONDARY_BUTTON} self-start`}>
      Izvozi v Excel (CSV)
    </button>
  );
}

const th = 'py-1.5 pr-3';
const thr = 'py-1.5 pr-3 text-right';
const td = 'py-1.5 pr-3';
const tdr = 'py-1.5 pr-3 text-right tabular-nums';

// ---------------------------------------------------------------- Sales and margin

function SalesSection({
  data,
  articleById,
  inPeriod,
  fileTag,
}: {
  data: Data;
  articleById: Map<string, Article>;
  inPeriod: (d: string) => boolean;
  fileTag: string;
}) {
  const rows = useMemo(() => {
    const map = new Map<string, { qty: number; cost: number; revenue: number }>();
    const row = (id: string) => map.get(id) ?? map.set(id, { qty: 0, cost: 0, revenue: 0 }).get(id)!;
    for (const m of data.movements) {
      if ((m.kind === 'sale' || m.kind === 'sale_return') && inPeriod(m.occurredOn)) {
        const r = row(m.articleId);
        r.qty -= m.quantity;
        r.cost -= m.value;
      }
    }
    for (const s of data.sales) {
      if (inPeriod(s.issuedOn)) row(s.articleId).revenue += s.net;
    }
    return [...map.entries()]
      .map(([id, r]) => ({ article: articleById.get(id), ...r, margin: r.revenue - r.cost }))
      .filter((r) => r.article && (r.qty !== 0 || r.revenue !== 0))
      .sort((a, b) => b.revenue - a.revenue);
  }, [data, articleById, inPeriod]);
  const total = rows.reduce((t, r) => ({ qty: 0, cost: t.cost + r.cost, revenue: t.revenue + r.revenue, margin: t.margin + r.margin }), { qty: 0, cost: 0, revenue: 0, margin: 0 });
  const pct = (margin: number, revenue: number) => (revenue ? `${formatNumber((margin / revenue) * 100, 1)} %` : '—');

  if (!rows.length) return <p className="text-sm italic text-[var(--muted,#6f7c79)]">V tem obdobju ni prodaje artiklov.</p>;
  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
              <th className={th}>Šifra</th>
              <th className={th}>Artikel</th>
              <th className={th}>Koda</th>
              <th className={thr}>Prodano</th>
              <th className={thr}>Prihodek brez DDV</th>
              <th className={thr}>Nabavna vrednost</th>
              <th className={thr}>Marža €</th>
              <th className={thr}>Marža %</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.article!.id} className="border-b border-[var(--line,#ccd6d4)]">
                <td className={`${td} font-semibold`}>{r.article!.sku ?? ''}</td>
                <td className={td}>{r.article!.name}</td>
                <td className={td}>
                  <ArticleCode article={r.article!} />
                </td>
                <td className={tdr}>
                  {formatQty(r.qty)} <span className="text-xs text-[var(--muted,#6f7c79)]">{r.article!.unit}</span>
                </td>
                <td className={tdr}>{formatNumber(r.revenue)}</td>
                <td className={tdr}>{formatNumber(r.cost)}</td>
                <td className={`${tdr} ${r.margin < 0 ? 'text-[var(--danger,#b3261e)]' : ''}`}>{formatNumber(r.margin)}</td>
                <td className={tdr}>{pct(r.margin, r.revenue)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-[var(--ink,#1c2624)] font-semibold">
              <td className={td} colSpan={4}>
                Skupaj
              </td>
              <td className={tdr}>{formatNumber(total.revenue)} €</td>
              <td className={tdr}>{formatNumber(total.cost)} €</td>
              <td className={tdr}>{formatNumber(total.margin)} €</td>
              <td className={tdr}>{pct(total.margin, total.revenue)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-xs text-[var(--muted,#6f7c79)]">
        Prihodek je z izdanih računov (dobropisi odšteti), nabavna vrednost po povprečni nabavni ceni ob prodaji.
      </p>
      <ExportButton
        onClick={() =>
          downloadText(
            `prodaja_${fileTag}.csv`,
            toCsv([
              ['Šifra', 'Artikel', 'Koda', 'Enota', 'Prodano', 'Prihodek brez DDV', 'Nabavna vrednost', 'Marža €', 'Marža %'],
              ...rows.map((r) => [
                r.article!.sku ?? '',
                r.article!.name,
                articleCodeList(r.article!).join(', '),
                r.article!.unit,
                r.qty,
                r.revenue,
                r.cost,
                r.margin,
                r.revenue ? Math.round((r.margin / r.revenue) * 1000) / 10 : null,
              ]),
              ['', 'Skupaj', '', '', null, total.revenue, total.cost, total.margin, total.revenue ? Math.round((total.margin / total.revenue) * 1000) / 10 : null],
            ]),
          )
        }
      />
    </div>
  );
}

// ---------------------------------------------------------------- Consumption and write-offs

const REASON_EXTRA: Record<string, string> = {
  discarded: 'Zavrženo (Materiali)',
  shortage: 'Inventurni manjko',
  surplus: 'Inventurni višek',
  returned: 'Vrnjeno dobavitelju',
};

function ConsumptionSection({
  data,
  articleById,
  inPeriod,
  fileTag,
  roomName,
}: {
  data: Data;
  articleById: Map<string, Article>;
  inPeriod: (d: string) => boolean;
  fileTag: string;
  roomName: (id: string | null) => string;
}) {
  const { byRoom, byReason, rows } = useMemo(() => {
    const room = new Map<string, number>();
    const reason = new Map<string, number>();
    const art = new Map<string, { usedQty: number; used: number; offQty: number; off: number; invQty: number; inv: number }>();
    const row = (id: string) => art.get(id) ?? art.set(id, { usedQty: 0, used: 0, offQty: 0, off: 0, invQty: 0, inv: 0 }).get(id)!;
    for (const m of data.movements) {
      if (!inPeriod(m.occurredOn)) continue;
      if (m.kind === 'consumption' || m.kind === 'issue') {
        const r = row(m.articleId);
        r.usedQty -= m.quantity;
        r.used -= m.value;
        const key = m.roomId ?? '';
        room.set(key, (room.get(key) ?? 0) - m.value);
      } else if (m.kind === 'writeoff' || m.kind === 'return') {
        const r = row(m.articleId);
        r.offQty -= m.quantity;
        r.off -= m.value;
        const key = m.kind === 'return' ? REASON_EXTRA.returned : m.reason ? WRITEOFF_REASON_LABELS[m.reason] : REASON_EXTRA.discarded;
        reason.set(key, (reason.get(key) ?? 0) - m.value);
      } else if (m.kind === 'inventory') {
        const r = row(m.articleId);
        r.invQty += m.quantity;
        r.inv += m.value;
        const key = m.quantity < 0 ? REASON_EXTRA.shortage : REASON_EXTRA.surplus;
        reason.set(key, (reason.get(key) ?? 0) - m.value);
      }
    }
    return {
      byRoom: [...room.entries()].sort((a, b) => b[1] - a[1]),
      byReason: [...reason.entries()].sort((a, b) => b[1] - a[1]),
      rows: [...art.entries()]
        .map(([id, r]) => ({ article: articleById.get(id), ...r }))
        .filter((r) => r.article)
        .sort((a, b) => b.used + b.off - (a.used + a.off)),
    };
  }, [data, articleById, inPeriod]);

  if (!rows.length) return <p className="text-sm italic text-[var(--muted,#6f7c79)]">V tem obdobju ni porabe ne odpisov.</p>;
  const sum = (list: [string, number][]) => list.reduce((s, [, v]) => s + v, 0);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap gap-6">
        <SummaryTable title="Poraba po ordinacijah" rows={byRoom.map(([id, v]) => [roomName(id || null), v])} total={sum(byRoom)} />
        <SummaryTable title="Odpisi in razlike" rows={byReason} total={sum(byReason)} />
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[860px] text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
              <th className={th}>Šifra</th>
              <th className={th}>Artikel</th>
              <th className={th}>Koda</th>
              <th className={thr}>Poraba</th>
              <th className={thr}>Poraba €</th>
              <th className={thr}>Odpis / vračilo</th>
              <th className={thr}>Odpis €</th>
              <th className={thr}>Inventura</th>
              <th className={thr}>Inventura €</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.article!.id} className="border-b border-[var(--line,#ccd6d4)]">
                <td className={`${td} font-semibold`}>{r.article!.sku ?? ''}</td>
                <td className={td}>{r.article!.name}</td>
                <td className={td}>
                  <ArticleCode article={r.article!} />
                </td>
                <td className={tdr}>{r.usedQty ? `${formatQty(r.usedQty)} ${r.article!.unit}` : ''}</td>
                <td className={tdr}>{r.used ? formatNumber(r.used) : ''}</td>
                <td className={tdr}>{r.offQty ? `${formatQty(r.offQty)} ${r.article!.unit}` : ''}</td>
                <td className={tdr}>{r.off ? formatNumber(r.off) : ''}</td>
                <td className={`${tdr} ${r.invQty < 0 ? 'text-[var(--danger,#b3261e)]' : ''}`}>{r.invQty ? `${r.invQty > 0 ? '+' : ''}${formatQty(r.invQty)}` : ''}</td>
                <td className={tdr}>{r.inv ? formatNumber(r.inv) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-[var(--muted,#6f7c79)]">
        Poraba = odprti paketi in poraba v ordinaciji; vrednosti po povprečni nabavni ceni. Inventura: + višek, − manjko.
      </p>
      <ExportButton
        onClick={() =>
          downloadText(
            `poraba_${fileTag}.csv`,
            toCsv([
              ['Šifra', 'Artikel', 'Koda', 'Enota', 'Poraba', 'Poraba €', 'Odpis / vračilo', 'Odpis €', 'Inventura razlika', 'Inventura €'],
              ...rows.map((r) => [r.article!.sku ?? '', r.article!.name, articleCodeList(r.article!).join(', '), r.article!.unit, r.usedQty, r.used, r.offQty, r.off, r.invQty, r.inv]),
              [],
              ['Poraba po ordinacijah'],
              ...byRoom.map(([id, v]) => [roomName(id || null), v]),
              [],
              ['Odpisi in razlike'],
              ...byReason.map(([k, v]) => [k, v]),
            ]),
          )
        }
      />
    </div>
  );
}

function SummaryTable({ title, rows, total }: { title: string; rows: [string, number][]; total: number }) {
  if (!rows.length) return null;
  return (
    <table className="min-w-[260px] text-left text-sm">
      <thead>
        <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
          <th className={th}>{title}</th>
          <th className={thr}>€</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k} className="border-b border-[var(--line,#ccd6d4)]">
            <td className={td}>{k}</td>
            <td className={tdr}>{formatNumber(v)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr className="font-semibold">
          <td className={td}>Skupaj</td>
          <td className={tdr}>{formatNumber(total)}</td>
        </tr>
      </tfoot>
    </table>
  );
}

// ---------------------------------------------------------------- Turnover / slow movers

const USE_KINDS = new Set(['consumption', 'issue', 'sale', 'sale_return']);

function TurnoverSection({ data, articles, fileTag }: { data: Data; articles: Article[]; fileTag: string }) {
  const [idleMonths, setIdleMonths] = useState(0);
  const today = todayLjubljana();
  const since90 = new Date(Date.now() - 90 * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Ljubljana' });

  const rows = useMemo(() => {
    const used90 = new Map<string, number>();
    const lastOut = new Map<string, string>();
    for (const m of data.movements) {
      if (!USE_KINDS.has(m.kind)) continue;
      if (m.occurredOn >= since90) used90.set(m.articleId, (used90.get(m.articleId) ?? 0) - m.quantity);
      if (m.quantity < 0 && (lastOut.get(m.articleId) ?? '') < m.occurredOn) lastOut.set(m.articleId, m.occurredOn);
    }
    return articles
      .map((a) => {
        const onHand = data.onHand.get(a.id) ?? 0;
        const use = Math.max(0, used90.get(a.id) ?? 0);
        const perDay = use / 90;
        return {
          article: a,
          onHand,
          use,
          perMonth: perDay * 30,
          daysLeft: perDay > 0 ? Math.floor(Math.max(0, onHand) / perDay) : null,
          lastOut: lastOut.get(a.id) ?? null,
        };
      })
      .filter((r) => r.onHand !== 0 || r.use > 0);
  }, [data, articles, since90]);

  const cutoff = idleMonths ? new Date(Date.now() - idleMonths * 30 * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Ljubljana' }) : null;
  const shown = rows
    .filter((r) => !cutoff || (r.onHand > 0 && (!r.lastOut || r.lastOut < cutoff)))
    .sort((a, b) => (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.article.name.localeCompare(b.article.name, 'sl'));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ink-soft,#45524f)]">
        Prikaži:
        {[
          [0, 'vse'],
          [3, 'brez porabe 3 mesece'],
          [6, '6 mesecev'],
          [12, '12 mesecev'],
        ].map(([m, text]) => (
          <button
            key={m}
            type="button"
            onClick={() => setIdleMonths(m as number)}
            className={`rounded-full px-2.5 py-1 ${idleMonths === m ? 'bg-[#C8D1D9] font-semibold text-[var(--ink,#1c2624)]' : 'border border-[var(--line,#ccd6d4)]'}`}
          >
            {text}
          </button>
        ))}
        <span className="ml-2">Poraba = zadnjih 90 dni (odpiranje, poraba, prodaja).</span>
      </div>
      {shown.length === 0 ? (
        <p className="text-sm italic text-[var(--muted,#6f7c79)]">Ni artiklov.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
                <th className={th}>Šifra</th>
                <th className={th}>Artikel</th>
                <th className={th}>Koda</th>
                <th className={thr}>Na zalogi</th>
                <th className={thr}>Min.</th>
                <th className={thr}>Poraba / mesec</th>
                <th className={thr}>Zadošča še</th>
                <th className={th}>Zadnja poraba</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const low = r.article.minStock != null && r.onHand < r.article.minStock;
                const soon = r.daysLeft !== null && r.daysLeft < 30;
                return (
                  <tr key={r.article.id} className="border-b border-[var(--line,#ccd6d4)]">
                    <td className={`${td} font-semibold`}>{r.article.sku ?? ''}</td>
                    <td className={td}>{r.article.name}</td>
                    <td className={td}>
                      <ArticleCode article={r.article} />
                    </td>
                    <td className={`${tdr} ${low || r.onHand < 0 ? 'font-semibold text-[var(--danger,#b3261e)]' : ''}`}>
                      {formatQty(r.onHand)} <span className="text-xs text-[var(--muted,#6f7c79)]">{r.article.unit}</span>
                    </td>
                    <td className={tdr}>{r.article.minStock != null ? formatQty(r.article.minStock) : ''}</td>
                    <td className={tdr}>{r.perMonth ? formatNumber(r.perMonth, 1) : '—'}</td>
                    <td className={`${tdr} ${soon ? 'font-semibold text-[#8a5a00]' : ''}`}>
                      {r.daysLeft === null ? '—' : r.daysLeft > 365 ? 'več kot leto' : `${r.daysLeft} dni`}
                    </td>
                    <td className={td}>{r.lastOut ? dateSl(r.lastOut) : 'nikoli'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ExportButton
        onClick={() =>
          downloadText(
            `obracanje_${fileTag.replace(/[^\p{L}\d]+/gu, '-')}_${today}.csv`,
            toCsv([
              ['Šifra', 'Artikel', 'Koda', 'Enota', 'Na zalogi', 'Min. zaloga', 'Poraba na mesec', 'Zadošča še (dni)', 'Zadnja poraba'],
              ...shown.map((r) => [
                r.article.sku ?? '',
                r.article.name,
                articleCodeList(r.article).join(', '),
                r.article.unit,
                r.onHand,
                r.article.minStock,
                Math.round(r.perMonth * 10) / 10,
                r.daysLeft,
                r.lastOut ? dateSl(r.lastOut) : 'nikoli',
              ]),
            ]),
          )
        }
      />
    </div>
  );
}
