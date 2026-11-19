import { useEffect, useState } from 'react';
import { usePracticeContext } from '../../contexts/PracticeContext';
import {
  formatDateSl,
  isExpired,
  materialLabel,
  searchMaterialRecall,
  searchStockForRecall,
  setItemStatus,
  useMaterialProducts,
  useMaterialSettings,
  type MaterialItem,
  type RecallHit,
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
//   Izdelki     — the practice's product names, given on the first scan.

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
  <table><thead><tr><th>Obisk</th><th>Pacient</th><th>Telefon</th><th>Izdelek / UDI-DI</th><th>Zob</th><th>LOT</th><th>SN</th><th>Rok upor.</th><th>Zobozdravnik</th></tr></thead>
  <tbody>${rows}</tbody></table>
</body></html>`;
}

export function MaterialsSection() {
  const { practiceName } = usePracticeContext();
  const catalogue = useMaterialProducts();
  const [product, setProduct] = useState('');
  const [lot, setLot] = useState('');
  const [hits, setHits] = useState<RecallHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [catalogueError, setCatalogueError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [tab, setTab] = useState<'zaloga' | 'sledljivost' | 'izdelki'>('zaloga');
  // Products are added from the Zaloga tab and the patient record — reload
  // the list every time Izdelki is opened.
  const reloadCatalogue = catalogue.reload;
  useEffect(() => {
    if (tab === 'izdelki') void reloadCatalogue();
  }, [tab, reloadCatalogue]);
  // Packages of the searched product/lot still in stock or open — to withdraw.
  const [stockHits, setStockHits] = useState<MaterialItem[]>([]);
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
    const [result, inStock] = await Promise.all([searchMaterialRecall(code, lotQuery), searchStockForRecall(code, lotQuery)]);
    setStockHits(inStock);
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
  const shownProducts = catalogue.products.filter(
    (p) => !filter.trim() || `${p.name} ${p.productCode}`.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap gap-2">
        {(
          [
            ['zaloga', 'Zaloga'],
            ['sledljivost', 'Sledljivost (odpoklic)'],
            ['izdelki', 'Izdelki'],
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
          {hits &&
            (hits.length === 0 ? (
              <p className="text-sm italic text-[var(--muted,#6f7c79)]">Ni zadetkov.</p>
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
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ))}
        </section>
      )}

      {tab === 'izdelki' && (
        <section className="flex flex-col gap-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--ink,#1c2624)]">Izdelki</h2>
              <p className="text-xs text-[var(--ink-soft,#45524f)]">
                Naziv vpišete ob prvem skeniranju izdelka. Sprememba naziva velja za nova skeniranja. »Enkratna uporaba« (implantat, kostni
                nadomestek …): paket se ob zapisu pri pacientu označi kot porabljen.
              </p>
            </div>
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Išči izdelek …"
              className="w-56 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm"
            />
          </div>
          {(catalogue.error || catalogueError) && (
            <p className="text-xs text-[var(--danger,#b3261e)]">{catalogueError ?? catalogue.error}</p>
          )}
          {catalogue.loading ? (
            <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
          ) : shownProducts.length === 0 ? (
            <p className="text-sm italic text-[var(--muted,#6f7c79)]">
              {catalogue.products.length === 0 ? 'Še ni skeniranih izdelkov.' : 'Ni zadetkov.'}
            </p>
          ) : (
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
                  <th className="py-1.5 pr-3">Naziv</th>
                  <th className="py-1.5 pr-3">UDI-DI</th>
                  <th className="py-1.5 pr-3">Vrsta kode</th>
                  {mdrEnabled && <th className="py-1.5 pr-3">Sledi MDR</th>}
                  {mdrEnabled && <th className="py-1.5 pr-3">Enkratna uporaba</th>}
                  <th className="py-1.5" />
                </tr>
              </thead>
              <tbody>
                {shownProducts.map((p) => (
                  <tr key={p.id} className="border-b border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)]">
                    <td className="py-1.5 pr-3">
                      {editing?.id === p.id ? (
                        <input
                          autoFocus
                          value={editing.name}
                          onChange={(e) => setEditing({ id: p.id, name: e.target.value })}
                          onKeyDown={async (e) => {
                            if (e.key === 'Escape') setEditing(null);
                            if (e.key === 'Enter') {
                              const result = await catalogue.renameProduct(p.id, editing.name);
                              setCatalogueError(result.error ?? null);
                              if (!result.error) setEditing(null);
                            }
                          }}
                          className="w-full rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-sm"
                        />
                      ) : (
                        p.name
                      )}
                    </td>
                    <td className="py-1.5 pr-3 font-mono text-xs">{p.productCode}</td>
                    <td className="py-1.5 pr-3 text-xs">{p.codeType === 'gs1' ? 'GS1' : 'HIBC'}</td>
                    {mdrEnabled && (
                      <td className="py-1.5 pr-3 text-xs">
                        <input
                          type="checkbox"
                          checked={p.trackMdr}
                          aria-label="Sledi podatkom MDR"
                          onChange={async (e) => {
                            const result = await catalogue.setFlags(
                              p.id,
                              e.target.checked ? { trackMdr: true } : { trackMdr: false, singleUse: false },
                            );
                            setCatalogueError(result.error ?? null);
                          }}
                        />
                      </td>
                    )}
                    {mdrEnabled && (
                      <td className="py-1.5 pr-3 text-xs">
                        <input
                          type="checkbox"
                          checked={p.singleUse}
                          disabled={!p.trackMdr}
                          aria-label="En paket za enega pacienta"
                          onChange={async (e) => {
                            const result = await catalogue.setFlags(p.id, { singleUse: e.target.checked });
                            setCatalogueError(result.error ?? null);
                          }}
                        />
                      </td>
                    )}
                    <td className="py-1.5 text-right">
                      {editing?.id === p.id ? (
                        <span className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={async () => {
                              const result = await catalogue.renameProduct(p.id, editing.name);
                              setCatalogueError(result.error ?? null);
                              if (!result.error) setEditing(null);
                            }}
                            className="rounded bg-[var(--accent,#2e6e62)] px-2 py-1 text-xs font-semibold text-white"
                          >
                            Shrani
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditing(null)}
                            className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-xs"
                          >
                            Prekliči
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setEditing({ id: p.id, name: p.name })}
                          className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-xs"
                        >
                          Preimenuj
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}
