import { useEffect, useMemo, useState } from 'react';
import { issuerLabel, type Issuer } from '../../hooks/useIssuers';
import { downloadText } from '../../lib/spreadsheet';
import { useRooms } from '../../hooks/useRooms';
import {
  MOVEMENT_KIND_LABELS,
  articleCodeList,
  toCsv,
  formatNumber,
  formatQty,
  loadArticleLedger,
  loadArticleLots,
  useArticles,
  useStockReport,
  useWarehouses,
  type Article,
  type LotStock,
  type Movement,
  dateSl,
  todayLjubljana,
} from '../../hooks/useWarehouse';
import { ArticleCode, FIELD_INPUT, Notice, SECONDARY_BUTTON } from './parts';
import { QuickOutflowDialog } from './QuickOutflowDialog';

// Skladišče → Zaloga (migration 068): stock of one issuer on a chosen date —
// per article: received, issued, on hand, average purchase price and value;
// below the minimum in red. "Dnevnik" lists every movement of the article;
// packaged articles also show their LOTs in stock and the receipt each came
// from.

export function StockTab({ issuer }: { issuer: Issuer }) {
  const articlesHook = useArticles();
  const warehousesHook = useWarehouses();
  const [warehouseId, setWarehouseId] = useState<string | null>(null);
  const [date, setDate] = useState(todayLjubljana());
  const [onlyInStock, setOnlyInStock] = useState(true);
  const [filter, setFilter] = useState('');
  const [ledgerFor, setLedgerFor] = useState<Article | null>(null);
  // "Odpiši" (Odpis / Vračilo / Poraba in one step, migration 071).
  const [outflowFor, setOutflowFor] = useState<Article | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const report = useStockReport(issuer.id, warehouseId, date);
  const warehouses = warehousesHook.warehouses.filter((w) => w.issuerId === issuer.id);

  // Other screens change stock (opening packages): fresh numbers on return.
  const reloadReport = report.reload;
  useEffect(() => {
    const onFocus = () => reloadReport();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reloadReport]);

  const byId = useMemo(() => new Map(articlesHook.articles.map((a) => [a.id, a])), [articlesHook.articles]);
  const q = filter.trim().toLowerCase();
  const rows = report.rows
    .map((r) => ({ ...r, article: byId.get(r.articleId) }))
    .filter((r): r is typeof r & { article: Article } => !!r.article)
    .filter(
      (r) =>
        (!onlyInStock || r.quantity !== 0) &&
        (!q || `${r.article.sku ?? ''} ${r.article.name} ${r.article.location ?? ''} ${articleCodeList(r.article).join(' ')}`.toLowerCase().includes(q)),
    )
    .sort((a, b) => a.article.name.localeCompare(b.article.name, 'sl'));
  // Articles with a minimum and no stock at all don't appear in the report.
  const missing = articlesHook.articles.filter(
    (a) => a.issuerId === issuer.id && !a.archived && a.minStock && !report.rows.some((r) => r.articleId === a.id && r.quantity > 0),
  );
  const totalValue = rows.reduce((s, r) => s + r.value, 0);
  const isToday = date === todayLjubljana();

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Skladišče
          <select value={warehouseId ?? ''} onChange={(e) => setWarehouseId(e.target.value || null)} className={FIELD_INPUT}>
            <option value="">Vsa skladišča</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
                {w.archived ? ' (arhivirano)' : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
          Stanje na dan
          <input
            type="date"
            value={date}
            max={todayLjubljana()}
            onChange={(e) => setDate(e.target.value || todayLjubljana())}
            className={FIELD_INPUT}
          />
        </label>
        <label className="flex items-center gap-1.5 pb-2 text-xs text-[var(--ink-soft,#45524f)]">
          <input type="checkbox" checked={onlyInStock} onChange={(e) => setOnlyInStock(e.target.checked)} />
          Samo na zalogi
        </label>
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Išči artikel …" className={`${FIELD_INPUT} w-56`} />
        <button type="button" onClick={report.reload} className={SECONDARY_BUTTON}>
          Osveži
        </button>
        <button
          type="button"
          disabled={!rows.length}
          onClick={() =>
            downloadText(
              `zaloga_${issuerLabel(issuer).replace(/[^\p{L}\d]+/gu, '-')}_${date}.csv`,
              toCsv([
                [`Zaloga na dan ${dateSl(date)} — ${warehouseId ? (warehouses.find((w) => w.id === warehouseId)?.name ?? '') : 'vsa skladišča'}`],
                ['Šifra', 'Artikel', 'Koda', 'Enota', 'Lokacija', 'Prejeto', 'Izdano', 'Na zalogi', 'Povp. nab. cena', 'Vrednost'],
                ...rows.map((r) => [
                  r.article.sku ?? '',
                  r.article.name,
                  articleCodeList(r.article).join(', '),
                  r.article.unit,
                  r.article.location ?? '',
                  r.qtyIn,
                  r.qtyOut,
                  r.quantity,
                  r.quantity > 0 ? Math.round((r.value / r.quantity) * 10000) / 10000 : null,
                  r.value,
                ]),
                ['', 'Skupaj', '', '', '', null, null, null, null, Math.round(totalValue * 100) / 100],
              ]),
            )
          }
          className={SECONDARY_BUTTON}
        >
          Izvozi (CSV)
        </button>
      </div>
      {report.error && <Notice error>{report.error}</Notice>}
      {done && <Notice>{done}</Notice>}
      {isToday && missing.length > 0 && (
        <div className="rounded border border-[#d99a00] bg-[#fff6e0] px-3 py-2 text-xs text-[#7a4f00]">
          Ni na zalogi, čeprav ima minimalno zalogo: {missing.map((a) => a.name).join(', ')}.
        </div>
      )}

      {report.loading || articlesHook.loading ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
      ) : rows.length === 0 ? (
        <p className="text-sm italic text-[var(--muted,#6f7c79)]">
          {report.rows.length ? 'Ni zadetkov.' : 'Zaloga je prazna. Blago na zalogo vnesete s prevzemom (zavihek Dokumenti).'}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
                <th className="py-1.5 pr-3">Šifra</th>
                <th className="py-1.5 pr-3">Artikel</th>
                <th className="py-1.5 pr-3">Koda</th>
                <th className="py-1.5 pr-3">Enota</th>
                <th className="py-1.5 pr-3">Lokacija</th>
                <th className="py-1.5 pr-3 text-right">Prejeto</th>
                <th className="py-1.5 pr-3 text-right">Izdano</th>
                <th className="py-1.5 pr-3 text-right">Na zalogi</th>
                <th className="py-1.5 pr-3 text-right">Povp. nab. cena</th>
                <th className="py-1.5 pr-3 text-right">Vrednost</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const low = r.article.minStock != null && r.quantity < r.article.minStock;
                // A sale never waits for the stock bookkeeping (migration 070) —
                // below zero until a receipt or inventura catches up.
                const negative = r.quantity < 0;
                return (
                  <tr key={r.articleId} className="border-b border-[var(--line,#ccd6d4)] align-top">
                    <td className="py-1.5 pr-3 font-semibold">{r.article.sku ?? ''}</td>
                    <td className="py-1.5 pr-3">
                      {r.article.name}
                      {r.article.productCode && <span className="ml-1.5 text-[10px] font-semibold text-[var(--accent,#2e6e62)]">LOT</span>}
                    </td>
                    <td className="py-1.5 pr-3">
                      <ArticleCode article={r.article} />
                    </td>
                    <td className="py-1.5 pr-3">{r.article.unit}</td>
                    <td className="py-1.5 pr-3 text-[var(--ink-soft,#45524f)]">{r.article.location ?? '—'}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{formatQty(r.qtyIn)}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{formatQty(r.qtyOut)}</td>
                    <td className={`py-1.5 pr-3 text-right font-semibold tabular-nums ${low || negative ? 'text-[var(--danger,#b3261e)]' : ''}`}>
                      {/* The note sits beside the number on two short lines, so the row keeps its height. */}
                      <span className="inline-flex items-center justify-end gap-2">
                        {negative && (
                          <span className="text-right text-[10px] font-normal leading-[11px]">
                            prodano več,
                            <br />
                            kot je prevzeto
                          </span>
                        )}
                        {low && !negative && <span className="text-[10px] font-normal leading-[11px]">min. {formatQty(r.article.minStock)}</span>}
                        {formatQty(r.quantity)}
                      </span>
                    </td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{r.quantity > 0 ? formatNumber(r.value / r.quantity) : '—'}</td>
                    <td className="py-1.5 pr-3 text-right tabular-nums">{formatNumber(r.value)}</td>
                    <td className="py-1.5 text-right whitespace-nowrap">
                      {isToday && r.quantity > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setDone(null);
                            setOutflowFor(r.article);
                          }}
                          title="Odpis, vračilo dobavitelju ali poraba v ordinaciji"
                          className={`${SECONDARY_BUTTON} mr-1.5 text-xs`}
                        >
                          Odpiši
                        </button>
                      )}
                      <button type="button" onClick={() => setLedgerFor(r.article)} className={`${SECONDARY_BUTTON} text-xs`}>
                        Dnevnik
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t-2 border-[var(--ink,#1c2624)] font-semibold">
                <td className="py-2 pr-3" colSpan={9}>
                  Vrednost zaloge{isToday ? '' : ` na dan ${dateSl(date)}`}
                </td>
                <td className="py-2 pr-3 text-right tabular-nums">{formatNumber(totalValue)} €</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <p className="text-xs text-[var(--muted,#6f7c79)]">
        Vrednost je po povprečni nabavni ceni. Prodaja na računu zmanjša zalogo ob izdaji (storno jo vrne); zaloga pod ničlo
        pomeni, da prevzem tega blaga še ni vnesen.{' '}
        {issuer.details.vatPayer ? '' : 'Izdajatelj ni zavezanec za DDV, zato je DDV dobavitelja del nabavne vrednosti.'}
      </p>

      {outflowFor && (
        <QuickOutflowDialog
          article={outflowFor}
          issuer={issuer}
          warehouses={warehouses.filter((w) => !w.archived)}
          defaultWarehouseId={warehouseId}
          onClose={() => setOutflowFor(null)}
          onDone={(text) => {
            setOutflowFor(null);
            setDone(text);
            report.reload();
          }}
        />
      )}
      {ledgerFor && <LedgerDialog article={ledgerFor} warehouseId={warehouseId} onClose={() => setLedgerFor(null)} />}
    </div>
  );
}

function LedgerDialog({ article, warehouseId, onClose }: { article: Article; warehouseId: string | null; onClose: () => void }) {
  const [movements, setMovements] = useState<Movement[] | null>(null);
  const [lots, setLots] = useState<LotStock[]>([]);
  const [error, setError] = useState<string | null>(null);
  const { rooms } = useRooms();
  const warehousesHook = useWarehouses();
  const multiWarehouse = !warehouseId && new Set(movements?.map((m) => m.warehouseId)).size > 1;

  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadArticleLedger(article.id, warehouseId), article.productCode ? loadArticleLots(article.id, warehouseId) : []]).then(
      ([ledger, lotList]) => {
        if (cancelled) return;
        setMovements(ledger.movements);
        setError(ledger.error ?? null);
        setLots(lotList);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [article.id, article.productCode, warehouseId]);

  function describe(m: Movement): string {
    if (m.kind === 'receipt' || m.kind === 'cancel' || m.kind === 'return') return m.supplierName ?? '';
    if (m.kind === 'sale' || m.kind === 'sale_return') return 'kupec (račun)';
    if ((m.kind === 'consumption' || m.kind === 'issue') && m.roomId) return rooms.find((r) => r.id === m.roomId)?.name ?? '';
    return '';
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-5xl flex-col gap-3 overflow-hidden rounded-md bg-[var(--surface,#fff)] p-5 shadow-xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[var(--ink,#1c2624)]">Dnevnik — {article.name}</h2>
            <p className="text-xs text-[var(--ink-soft,#45524f)]">
              {article.sku ? `Šifra ${article.sku} · ` : ''}enota {article.unit}
              {warehouseId ? ` · ${warehousesHook.warehouses.find((w) => w.id === warehouseId)?.name ?? ''}` : ' · vsa skladišča'}
            </p>
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!movements?.length}
              onClick={() =>
                downloadText(
                  `dnevnik_${(article.sku || article.name).replace(/[^\p{L}\d]+/gu, '-')}.csv`,
                  toCsv([
                    [`Dnevnik — ${article.name}`],
                    ['Datum', 'Dogodek', 'Dokument', 'Dobavitelj / ordinacija', 'LOT', 'Skladišče', 'Prejem', 'Izdaja', 'Vrednost', 'Stanje', 'Vrednost stanja', 'Vnesel'],
                    ...(movements ?? []).map((m) => [
                      dateSl(m.occurredOn),
                      MOVEMENT_KIND_LABELS[m.kind],
                      m.documentNumber ?? (m.invoiceNumber ? `račun ${m.invoiceNumber}` : ''),
                      describe(m),
                      m.lot ?? '',
                      warehousesHook.warehouses.find((w) => w.id === m.warehouseId)?.name ?? '',
                      m.quantity > 0 ? m.quantity : null,
                      m.quantity < 0 ? -m.quantity : null,
                      m.value,
                      m.quantityAfter,
                      m.valueAfter,
                      m.createdByName ?? '',
                    ]),
                  ]),
                )
              }
              className={SECONDARY_BUTTON}
            >
              Izvozi (CSV)
            </button>
            <button type="button" onClick={onClose} className={SECONDARY_BUTTON}>
              Zapri
            </button>
          </div>
        </div>
        {error && <Notice error>{error}</Notice>}
        {lots.length > 0 && (
          <div className="rounded border border-[var(--line,#ccd6d4)] p-2 text-xs">
            <p className="mb-1 font-semibold text-[var(--ink,#1c2624)]">Paketi na zalogi</p>
            <ul className="flex flex-col gap-0.5">
              {lots.map((l) => (
                <li key={`${l.lot}|${l.expiryDate}`}>
                  LOT <span className="font-mono">{l.lot ?? '—'}</span>
                  {l.expiryDate ? ` · rok ${dateSl(l.expiryDate)}` : ''} · {l.count} {l.count === 1 ? 'paket' : 'paketov'} · iz:{' '}
                  {l.sources.join('; ')}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-auto">
          {movements === null ? (
            <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
          ) : movements.length === 0 ? (
            <p className="text-sm italic text-[var(--muted,#6f7c79)]">Ni premikov.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[var(--surface,#fff)]">
                <tr className="border-b border-[var(--ink,#1c2624)] text-[var(--ink-soft,#45524f)]">
                  <th className="py-1.5 pr-2">Datum</th>
                  <th className="py-1.5 pr-2">Dogodek</th>
                  <th className="py-1.5 pr-2">Dokument</th>
                  <th className="py-1.5 pr-2">Dobavitelj / ordinacija</th>
                  <th className="py-1.5 pr-2">LOT</th>
                  {multiWarehouse && <th className="py-1.5 pr-2">Skladišče</th>}
                  <th className="py-1.5 pr-2 text-right">Prejem</th>
                  <th className="py-1.5 pr-2 text-right">Izdaja</th>
                  <th className="py-1.5 pr-2 text-right">Vrednost</th>
                  <th className="py-1.5 pr-2 text-right">Stanje</th>
                  <th className="py-1.5 pr-2 text-right">Vrednost stanja</th>
                  <th className="py-1.5">Vnesel</th>
                </tr>
              </thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id} className="border-b border-[var(--line,#ccd6d4)]">
                    <td className="py-1 pr-2 whitespace-nowrap">{dateSl(m.occurredOn)}</td>
                    <td className="py-1 pr-2">{MOVEMENT_KIND_LABELS[m.kind]}</td>
                    <td className="py-1 pr-2 font-mono">{m.documentNumber ?? (m.invoiceNumber ? `račun ${m.invoiceNumber}` : '')}</td>
                    <td className="py-1 pr-2">{describe(m)}</td>
                    <td className="py-1 pr-2 font-mono">{m.lot ?? ''}</td>
                    {multiWarehouse && <td className="py-1 pr-2">{warehousesHook.warehouses.find((w) => w.id === m.warehouseId)?.name}</td>}
                    <td className="py-1 pr-2 text-right tabular-nums">{m.quantity > 0 ? formatQty(m.quantity) : ''}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{m.quantity < 0 ? formatQty(-m.quantity) : ''}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{formatNumber(m.value)}</td>
                    <td className="py-1 pr-2 text-right font-semibold tabular-nums">{multiWarehouse ? '' : formatQty(m.quantityAfter)}</td>
                    <td className="py-1 pr-2 text-right tabular-nums">{multiWarehouse ? '' : formatNumber(m.valueAfter)}</td>
                    <td className="py-1">{m.createdByName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
