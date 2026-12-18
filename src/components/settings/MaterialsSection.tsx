import { searchLabRecall, type LabRecallHit } from '../../hooks/useLabOrders';
import { useState } from 'react';
import { usePracticeContext } from '../../contexts/PracticeContext';
import {
  formatDateSl,
  isExpired,
  materialLabel,
  searchMaterialRecall,
  searchRecallReceipts,
  searchStockForRecall,
  setItemStatus,
  supplyLabel,
  useMaterialSettings,
  type MaterialItem,
  type RecallHit,
  type RecallReceipt,
  type SupplySource,
} from '../../hooks/useMaterials';
import { useRooms } from '../../hooks/useRooms';
import { logPatientAccess } from '../../hooks/useAuditLog';
import { printHtml } from '../../lib/printInvoice';
import { parseUdi } from '../../lib/udi';
import { StockPanel } from '../materials/StockPanel';

// Nastavitve → Materiali (MDR traceability, migration 063):
//   Zaloga      receiving, opening, stock and expiry warnings (StockPanel).
//   Sledljivost — a recall: every patient who received a product (name or
//                 code) and/or lot, with visit, teeth and dentist; printable.
//   (Izdelki moved to Skladišče → Artikli with migration 068.)

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function recallPrintHtml(practiceName: string | null, query: string, hits: RecallHit[]): string {
  const rows = hits
    .map(
      (h) => `<tr>
        <td>${escapeHtml(formatDateSl(h.visitDate))}</td>
        <td>${escapeHtml(h.patientName)}${h.patientDob ? `<br><span class="m">roj. ${escapeHtml(formatDateSl(h.patientDob))}</span>` : ''}</td>
        <td>${escapeHtml(h.patientPhone ?? '')}</td>
        <td>${escapeHtml(materialLabel(h))}<br><span class="m">${escapeHtml(h.productCode)}</span></td>
        <td>${escapeHtml(h.teeth.join(', '))}</td>
        <td>${escapeHtml(h.lot ?? '')}</td>
        <td>${escapeHtml(h.serial ?? '')}</td>
        <td>${escapeHtml(formatDateSl(h.expiryDate))}</td>
        <td>${escapeHtml(h.signedByName ?? h.createdByName ?? '')}</td>
        <td>${escapeHtml(supplyLabel(h.supply))}</td>
      </tr>`,
    )
    .join('');
  const printed = new Intl.DateTimeFormat('sl-SI', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Europe/Ljubljana',
  }).format(new Date());
  return `<!doctype html><html lang="sl"><head><meta charset="utf-8"><title>Sledljivost materialov</title>
<style>
  @page { size: A4 landscape; margin: 12mm; }
  body { font-family: Arial, Helvetica, sans-serif; font-size: 9pt; color: #1c2624; }
  h1 { font-size: 14pt; margin: 0 0 2mm; }
  p { margin: 0 0 4mm; color: #45524f; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; vertical-align: top; padding: 1.2mm 2mm; border-bottom: 1px solid #ccd6d4; }
  th { font-size: 8pt; border-bottom: 1.5px solid #1c2624; }
  tr { break-inside: avoid; }
  .m { color: #6f7c79; font-size: 8pt; }
</style></head><body>
  <h1>Sledljivost materialov in medicinskih pripomočkov</h1>
  <p>${escapeHtml(practiceName ?? '')} · Iskanje: ${escapeHtml(query)} · Zadetkov: ${hits.length} · Natisnjeno ${escapeHtml(printed)}</p>
  <table><thead><tr><th>Obisk</th><th>Pacient</th><th>Telefon</th><th>Izdelek / UDI-DI</th><th>Zob</th><th>LOT</th><th>SN</th><th>Rok upor.</th><th>Zobozdravnik</th><th>Dobavitelj / prevzem</th></tr></thead>
  <tbody>${rows}</tbody></table>
</body></html>`;
}

export function MaterialsSection() {
  const { practiceName } = usePracticeContext();
  const [product, setProduct] = useState('');
  const [lot, setLot] = useState('');
  const [hits, setHits] = useState<RecallHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [tab, setTab] = useState<'zaloga' | 'sledljivost'>('zaloga');
  // Packages of the searched product/lot still in stock or open — to withdraw.
  const [stockHits, setStockHits] = useState<(MaterialItem & { supply: SupplySource | null })[]>([]);
  // The deliveries that brought the product / LOT in (Skladišče receipts).
  const [receipts, setReceipts] = useState<RecallReceipt[]>([]);
  // Lab materials (LOT / CE) on custom-made devices (migration 090).
  const [labHits, setLabHits] = useState<LabRecallHit[]>([]);
  const { rooms } = useRooms();
  // MDR switch off: stock only — no recall, no MDR columns.
  const mdrEnabled = useMaterialSettings().settings.mdrEnabled;

  async function runSearch() {
    // A whole scanned code in the product field searches by its code and lot.
    let code = product;
    let lotQuery = lot;
    const scanned = parseUdi(product);
    if (scanned) {
      code = scanned.productCode;
      if (!lotQuery.trim() && scanned.lot) lotQuery = scanned.lot;
      setProduct(code);
      setLot(lotQuery);
    }
    if (!code.trim() && !lotQuery.trim()) {
      setSearchError('Vnesite izdelek (naziv ali kodo) ali LOT — ali skenirajte kodo na embalaži.');
      return;
    }
    setSearching(true);
    const [result, inStock, delivered, fromLabs] = await Promise.all([
      searchMaterialRecall(code, lotQuery),
      searchStockForRecall(code, lotQuery),
      searchRecallReceipts(code, lotQuery),
      searchLabRecall(product.trim() && !scanned ? product : '', lotQuery),
    ]);
    setLabHits(fromLabs.hits);
    setStockHits(inStock);
    setReceipts(delivered);
    setSearching(false);
    setSearchError(result.error ?? null);
    setHits(result.hits);
  }

  function printResults() {
    if (!hits?.length) return;
    const query = [product.trim() && `izdelek »${product.trim()}«`, lot.trim() && `LOT »${lot.trim()}«`].filter(Boolean).join(', ');
    printHtml(recallPrintHtml(practiceName, query, hits));
    for (const patientId of new Set(hits.map((h) => h.patientId))) {
      void logPatientAccess(patientId, 'print', { document: 'sledljivost' });
    }
  }

  const patientCount = hits ? new Set(hits.map((h) => h.patientId)).size : 0;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['zaloga', 'Zaloga'],
            ['sledljivost', 'Sledljivost (odpoklic)'],
          ] as const
        )
          .filter(([key]) => mdrEnabled || key !== 'sledljivost')
          .map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setTab(key)}
              className={`rounded-full px-3 py-1.5 text-sm ${
                tab === key
                  ? 'bg-[#C8D1D9] font-semibold text-[var(--ink,#1c2624)]'
                  : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)]'
              }`}
            >
              {label}
            </button>
          ))}
      </div>

      {tab === 'zaloga' && <StockPanel />}

      {tab === 'sledljivost' && mdrEnabled && (
        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--ink,#1c2624)]">Sledljivost (odpoklic)</h2>
            <p className="text-xs text-[var(--ink-soft,#45524f)]">
              Kateri pacienti so prejeli izdelek ali serijo (LOT)? Vnesite naziv ali kodo izdelka in/ali LOT — ali v polje Izdelek
              skenirajte kodo z embalaže.
            </p>
          </div>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch();
            }}
          >
            <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
              Izdelek (naziv ali koda)
              <input
                value={product}
                onChange={(e) => setProduct(e.target.value)}
                className="w-72 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)]"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs text-[var(--ink-soft,#45524f)]">
              LOT
              <input
                value={lot}
                onChange={(e) => setLot(e.target.value)}
                className="w-40 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)]"
              />
            </label>
            <button
              type="submit"
              disabled={searching}
              className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {searching ? 'Iščem …' : 'Poišči'}
            </button>
            {hits && hits.length > 0 && (
              <button type="button" onClick={printResults} className="rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm">
                Natisni seznam
              </button>
            )}
          </form>
          {searchError && <p className="text-xs text-[var(--danger,#b3261e)]">{searchError}</p>}
          {hits && stockHits.length > 0 && (
            <div className="rounded border border-[#d99a00] bg-[#fff6e0] px-3 py-2 text-xs text-[#7a4f00]">
              <p className="mb-1 font-semibold">Še na zalogi ali odprto ({stockHits.length}) — umaknite iz uporabe:</p>
              <ul className="flex flex-col gap-1">
                {stockHits.map((i) => (
                  <li key={i.id} className="flex flex-wrap items-center gap-2">
                    <span>
                      {i.productName} · LOT {i.lot ?? '—'}
                      {i.serial && ` · SN ${i.serial}`}
                      {i.expiryDate && ` · rok ${formatDateSl(i.expiryDate)}`} ·{' '}
                      {i.status === 'open'
                        ? `odprt${i.roomId ? ` — ${rooms.find((r) => r.id === i.roomId)?.name ?? ''}` : ''}`
                        : 'na zalogi'}
                      {i.supply && ` · iz: ${supplyLabel(i.supply)}`}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const r = await setItemStatus(i.id, 'discarded');
                        if (r.error) setSearchError(r.error);
                        else setStockHits((list) => list.filter((x) => x.id !== i.id));
                      }}
                      className="rounded border border-[var(--line,#ccd6d4)] bg-white px-1.5 py-0.5 text-[var(--danger,#b3261e)]"
                    >
                      Zavrzi
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {hits && receipts.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold text-[var(--ink,#1c2624)]">Dobave in vračila ({receipts.length}) — od koga in kdaj je prišlo, kaj je šlo nazaj</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--ink,#1c2624)] text-[var(--ink-soft,#45524f)]">
                      <th className="py-1.5 pr-3">Prevzem</th>
                      <th className="py-1.5 pr-3">Datum</th>
                      <th className="py-1.5 pr-3">Dobavitelj</th>
                      <th className="py-1.5 pr-3">Račun / dobavnica</th>
                      <th className="py-1.5 pr-3">Izdelek</th>
                      <th className="py-1.5 pr-3">LOT</th>
                      <th className="py-1.5 pr-3">Rok upor.</th>
                      <th className="py-1.5 pr-3 text-right">Količina</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receipts.map((r) => (
                      <tr key={r.lineId} className="border-b border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)]">
                        <td className="py-1.5 pr-3 font-mono">
                          {r.supply.receiptNumber}
                          {r.returned && (
                            <span className="ml-1.5 rounded bg-[#fff6e0] px-1 py-0.5 font-sans text-[10px] font-semibold text-[#7a4f00]">vrnjeno</span>
                          )}
                        </td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">{formatDateSl(r.supply.receiptDate)}</td>
                        <td className="py-1.5 pr-3">{r.supply.supplierName ?? '—'}</td>
                        <td className="py-1.5 pr-3">{[r.supply.supplierInvoice, r.supply.deliveryNote].filter(Boolean).join(' / ') || '—'}</td>
                        <td className="py-1.5 pr-3">{r.productName}</td>
                        <td className="py-1.5 pr-3 font-mono">{r.lot ?? '—'}</td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">{formatDateSl(r.expiryDate)}</td>
                        <td className="py-1.5 pr-3 text-right tabular-nums">{r.returned ? `−${r.quantity}` : r.quantity}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {hits &&
            (hits.length === 0 ? (
              labHits.length === 0 && (
                <p className="text-sm italic text-[var(--muted,#6f7c79)]">{receipts.length ? 'Noben pacient tega še ni prejel.' : 'Ni zadetkov.'}</p>
              )
            ) : (
              <>
                <p className="text-xs text-[var(--ink-soft,#45524f)]">
                  {hits.length} {hits.length === 1 ? 'uporaba' : 'uporab'} pri {patientCount}{' '}
                  {patientCount === 1 ? 'pacientu' : 'pacientih'}
                  {hits.length >= 500 && ' (prikazanih prvih 500 — zožite iskanje)'}
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--ink,#1c2624)] text-[var(--ink-soft,#45524f)]">
                        <th className="py-1.5 pr-3">Obisk</th>
                        <th className="py-1.5 pr-3">Pacient</th>
                        <th className="py-1.5 pr-3">Telefon</th>
                        <th className="py-1.5 pr-3">Izdelek</th>
                        <th className="py-1.5 pr-3">Zob</th>
                        <th className="py-1.5 pr-3">LOT</th>
                        <th className="py-1.5 pr-3">SN</th>
                        <th className="py-1.5 pr-3">Rok upor.</th>
                        <th className="py-1.5 pr-3">Zobozdravnik</th>
                        <th className="py-1.5 pr-3">Dobavitelj / prevzem</th>
                      </tr>
                    </thead>
                    <tbody>
                      {hits.map((h) => (
                        <tr key={h.id} className="border-b border-[var(--line,#ccd6d4)] align-top text-[var(--ink,#1c2624)]">
                          <td className="py-1.5 pr-3 whitespace-nowrap">{formatDateSl(h.visitDate)}</td>
                          <td className="py-1.5 pr-3">
                            {h.patientName}
                            {h.patientDob && <span className="block text-[var(--muted,#6f7c79)]">roj. {formatDateSl(h.patientDob)}</span>}
                          </td>
                          <td className="py-1.5 pr-3 whitespace-nowrap">{h.patientPhone}</td>
                          <td className="py-1.5 pr-3">
                            {materialLabel(h)}
                            <span className="block font-mono text-[var(--muted,#6f7c79)]">{h.productCode}</span>
                          </td>
                          <td className="py-1.5 pr-3">{h.teeth.join(', ')}</td>
                          <td className="py-1.5 pr-3 font-mono">{h.lot}</td>
                          <td className="py-1.5 pr-3 font-mono">{h.serial}</td>
                          <td className={`py-1.5 pr-3 whitespace-nowrap ${isExpired(h.expiryDate) ? 'text-[var(--danger,#b3261e)]' : ''}`}>
                            {formatDateSl(h.expiryDate)}
                          </td>
                          <td className="py-1.5 pr-3">{h.signedByName ?? h.createdByName}</td>
                          <td className="py-1.5 pr-3">
                            {h.supply ? (
                              <>
                                {h.supply.supplierName ?? '—'}
                                <span className="block text-[var(--muted,#6f7c79)]">
                                  prevzem {h.supply.receiptNumber} · {formatDateSl(h.supply.receiptDate)}
                                </span>
                              </>
                            ) : (
                              <span className="text-[var(--muted,#6f7c79)]">ni prevzema</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ))}
          {hits && labHits.length > 0 && (
            <div className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold text-[var(--ink,#1c2624)]">
                Iz zobotehničnih laboratorijev ({labHits.length}) — pripomočki po meri pri {new Set(labHits.map((h) => h.patientId)).size}{' '}
                {new Set(labHits.map((h) => h.patientId)).size === 1 ? 'pacientu' : 'pacientih'}
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--line,#ccd6d4)] text-[var(--ink-soft,#45524f)]">
                      <th className="py-1.5 pr-3 font-semibold">Pacient</th>
                      <th className="py-1.5 pr-3 font-semibold">Material</th>
                      <th className="py-1.5 pr-3 font-semibold">LOT</th>
                      <th className="py-1.5 pr-3 font-semibold">Zobje</th>
                      <th className="py-1.5 pr-3 font-semibold">Nalog / laboratorij</th>
                      <th className="py-1.5 pr-3 font-semibold">Vstavljeno</th>
                    </tr>
                  </thead>
                  <tbody>
                    {labHits.map((h) => (
                      <tr key={h.key} className="border-b border-[var(--line,#ccd6d4)] align-top text-[var(--ink,#1c2624)]">
                        <td className="py-1.5 pr-3">{h.patientName}</td>
                        <td className="py-1.5 pr-3">
                          {h.material}
                          <span className="block text-[var(--muted,#6f7c79)]">{[h.manufacturer, h.ceMark].filter(Boolean).join(' · ')}</span>
                        </td>
                        <td className="py-1.5 pr-3 font-mono">{h.lot ?? '—'}</td>
                        <td className="py-1.5 pr-3">{h.teeth.join(', ')}</td>
                        <td className="py-1.5 pr-3">
                          {h.orderNumber}
                          <span className="block text-[var(--muted,#6f7c79)]">{h.labName ?? '—'}</span>
                        </td>
                        <td className="py-1.5 pr-3 whitespace-nowrap">
                          {h.fittedAt ? new Date(h.fittedAt).toLocaleDateString('sl-SI', { timeZone: 'Europe/Ljubljana' }) : <span className="text-[#8a5a00]">še ne (nalog odprt)</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      )}

    </div>
  );
}
