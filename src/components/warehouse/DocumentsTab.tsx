import { useMemo, useState } from 'react';
import { useAppNav } from '../../contexts/AppNavContext';
import { SaleButton } from '../invoices/SaleButton';
import { useRooms } from '../../hooks/useRooms';
import { OutflowEditor } from './OutflowEditor';
import { OpeningStockImportDialog } from './OpeningStockImportDialog';
import { downloadText } from '../../lib/spreadsheet';
import { issuerLabel } from '../../hooks/useIssuers';
import { CountEditor } from './CountEditor';
import type { Issuer } from '../../hooks/useIssuers';
import {
  DOCUMENT_KIND_LABELS,
  WRITEOFF_REASON_LABELS,
  isOutflow,
  toCsv,
  todayLjubljana,
  formatNumber,
  useStockDocuments,
  useSuppliers,
  useWarehouses,
  type StockDocument,
  dateSl,
} from '../../hooks/useWarehouse';
import { ReceiptEditor } from './ReceiptEditor';
import { FIELD_INPUT, Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// Skladišče → Dokumenti (migration 068): the issuer's stock documents —
// Prevzem (goods received from a supplier) and Začetno stanje (packages that
// were in stock before the warehouse existed). "+ Nov prevzem" opens a draft;
// a draft is booked with "Potrdi prevzem" and then can only be cancelled.

type Filter = 'all' | 'draft' | 'receipt' | 'outflow';

const NEW = 'new';
// Odpis / Vračilo / Poraba are made from Zaloga → "Odpiši" (migration 071);
// here they're listed, opened and can be cancelled.

export function DocumentsTab({ issuer }: { issuer: Issuer }) {
  const { openInvoice } = useAppNav();
  const docs = useStockDocuments(issuer.id);
  const warehousesHook = useWarehouses();
  const suppliersHook = useSuppliers();
  const [openId, setOpenId] = useState<string | null>(null);
  const { rooms } = useRooms();
  const [filter, setFilter] = useState<Filter>('all');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [importing, setImporting] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const warehouses = warehousesHook.warehouses.filter((w) => w.issuerId === issuer.id);
  const warehouseName = useMemo(() => new Map(warehousesHook.warehouses.map((w) => [w.id, w.name])), [warehousesHook.warehouses]);

  // A new receipt opens as an empty form; it reaches the database only when saved.
  function newReceipt() {
    if (!warehouses.some((w) => !w.archived)) {
      setError('Izdajatelj nima skladišča — dodajte ga v zavihku Skladišča.');
      return;
    }
    setError(null);
    setOpenId(NEW);
  }

  const openDoc = openId ? docs.documents.find((d) => d.id === openId) : null;
  if (openId && openDoc && openDoc.kind === 'inventory') {
    return (
      <CountEditor
        documentId={openId}
        newWarehouseId={openDoc.warehouseId}
        issuer={issuer}
        warehouses={warehouses}
        onClose={() => {
          setOpenId(null);
          docs.reload();
        }}
      />
    );
  }
  if (openId && openDoc && isOutflow(openDoc.kind)) {
    return (
      <OutflowEditor
        documentId={openId}
        kind={openDoc.kind}
        newWarehouseId={warehouses.find((w) => !w.archived)?.id ?? ''}
        issuer={issuer}
        warehouses={warehouses}
        suppliersHook={suppliersHook}
        onClose={() => {
          setOpenId(null);
          docs.reload();
        }}
      />
    );
  }

  if (openId) {
    return (
      <ReceiptEditor
        documentId={openId === NEW ? null : openId}
        newWarehouseId={warehouses.find((w) => !w.archived)?.id ?? ''}
        issuer={issuer}
        warehouses={warehouses}
        suppliersHook={suppliersHook}
        onClose={() => {
          setOpenId(null);
          docs.reload();
        }}
      />
    );
  }

  const shown = docs.documents.filter(
    (d) =>
      (filter === 'all' ||
        (filter === 'draft' ? d.status === 'draft' : filter === 'outflow' ? isOutflow(d.kind) : d.kind === 'receipt')) &&
      (!from || d.docDate >= from) &&
      (!to || d.docDate <= to),
  );

  function exportCsv() {
    const reasonOrPlace = (d: StockDocument) =>
      d.supplierName ?? (d.roomId ? (rooms.find((r) => r.id === d.roomId)?.name ?? '') : d.reason ? WRITEOFF_REASON_LABELS[d.reason] : '');
    downloadText(
      `dokumenti_${issuerLabel(issuer).replace(/[^\p{L}\d]+/gu, '-')}_${from || 'od-zacetka'}_${to || todayLjubljana()}.csv`,
      toCsv([
        ['Številka', 'Vrsta', 'Datum', 'Stanje', 'Dobavitelj / ordinacija / razlog', 'Račun / dobavnica', 'Skladišče', 'Osnova', 'DDV', 'Vrednost zaloge', 'Vnesel', 'Opomba'],
        ...shown.map((d) => [
          d.number ?? 'osnutek',
          DOCUMENT_KIND_LABELS[d.kind],
          dateSl(d.docDate),
          d.status === 'posted' ? 'potrjen' : d.status === 'cancelled' ? 'storniran' : 'osnutek',
          reasonOrPlace(d),
          [d.supplierDocNumber, d.deliveryNoteNumber].filter(Boolean).join(' / '),
          warehouseName.get(d.warehouseId) ?? '',
          d.totalNet,
          d.totalVat,
          d.totalCost == null ? null : isOutflow(d.kind) ? -d.totalCost : d.totalCost,
          d.createdByName ?? '',
          d.note ?? '',
        ]),
      ]),
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} title="Od" className={`${FIELD_INPUT} py-1 text-xs`} />
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} title="Do" className={`${FIELD_INPUT} py-1 text-xs`} />
          {(
            [
              ['all', 'Vsi'],
              ['receipt', 'Prevzemi'],
              ['outflow', 'Odpisi, vračila, poraba'],
              ['draft', 'Osnutki'],
            ] as [Filter, string][]
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`rounded-full px-3 py-1 text-sm ${
                filter === key
                  ? 'bg-[#C8D1D9] font-semibold text-[var(--ink,#1c2624)]'
                  : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" disabled={!shown.length} onClick={exportCsv} className={SECONDARY_BUTTON}>
            Izvozi (CSV)
          </button>
          <button type="button" onClick={() => setImporting(true)} title="Začetno stanje iz Čebelice (CSV / Excel)" className={SECONDARY_BUTTON}>
            Uvozi začetno stanje
          </button>
          {openInvoice && <SaleButton issuers={[issuer]} onOpen={(id) => openInvoice(id, { sale: true })} />}
          <button type="button" onClick={newReceipt} className={PRIMARY_BUTTON}>
            + Nov prevzem
          </button>
        </div>
      </div>
      {(error || docs.error) && <Notice error>{error ?? docs.error}</Notice>}
      {done && <Notice>{done}</Notice>}
      {importing && (
        <OpeningStockImportDialog
          issuer={issuer}
          warehouses={warehouses.filter((w) => !w.archived)}
          onClose={() => setImporting(false)}
          onDone={(text) => {
            setImporting(false);
            setDone(text);
            docs.reload();
          }}
        />
      )}

      {docs.loading ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
      ) : shown.length === 0 ? (
        <p className="text-sm italic text-[var(--muted,#6f7c79)]">
          {docs.documents.length ? 'Ni dokumentov s tem filtrom.' : 'Še ni dokumentov. Ko pride dostava, kliknite »+ Nov prevzem«.'}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
                <th className="py-1.5 pr-3">Dokument št.</th>
                <th className="py-1.5 pr-3">Vrsta</th>
                <th className="py-1.5 pr-3">Datum</th>
                <th className="py-1.5 pr-3">Dobavitelj / ordinacija / razlog</th>
                <th className="py-1.5 pr-3">Dobavnica / račun</th>
                {warehouses.length > 1 && <th className="py-1.5 pr-3">Skladišče</th>}
                <th className="py-1.5 pr-3 text-right">Osnova</th>
                <th className="py-1.5 pr-3 text-right">Z DDV</th>
                <th className="py-1.5 pr-3 text-right">Vrednost zaloge</th>
                <th className="py-1.5" />
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => (
                <DocumentRow
                  key={d.id}
                  doc={d}
                  warehouse={warehouses.length > 1 ? (warehouseName.get(d.warehouseId) ?? '') : null}
                  roomName={d.roomId ? (rooms.find((r) => r.id === d.roomId)?.name ?? '') : null}
                  onOpen={() => setOpenId(d.id)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** "8. 12. 2026" + Ljubljana date / time of a timestamp. */
function ljubljanaParts(iso: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('sl-SI', {
    timeZone: 'Europe/Ljubljana',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` };
}

/** The document's date and the time it was saved — confirmed (posted_at), or
 *  first saved for a draft (created_at). A save on another day than the
 *  document's date shows that day too (Gregor 2026-12-08). */
function DocumentDate({ doc }: { doc: StockDocument }) {
  const savedAt = doc.postedAt ?? doc.createdAt;
  if (!savedAt) return <>{dateSl(doc.docDate)}</>;
  const saved = ljubljanaParts(savedAt);
  const title = `${doc.postedAt ? 'Potrjeno' : 'Shranjeno'} ${dateSl(saved.date)} ob ${saved.time}`;
  if (saved.date === doc.docDate) {
    return (
      <span title={title}>
        {dateSl(doc.docDate)} <span className="text-[var(--muted,#6f7c79)]">{saved.time}</span>
      </span>
    );
  }
  return (
    <span title={title}>
      {dateSl(doc.docDate)}
      <div className="text-xs text-[var(--muted,#6f7c79)]">
        {doc.postedAt ? 'potrjeno' : 'shranjeno'} {dateSl(saved.date)} {saved.time}
      </div>
    </span>
  );
}

function DocumentRow({
  doc,
  warehouse,
  roomName,
  onOpen,
}: {
  doc: StockDocument;
  warehouse: string | null;
  roomName: string | null;
  onOpen: () => void;
}) {
  const cancelled = doc.status === 'cancelled';
  return (
    <tr className={`border-b border-[var(--line,#ccd6d4)] ${cancelled ? 'text-[var(--muted,#6f7c79)] line-through' : ''}`}>
      <td className="py-1.5 pr-3 font-semibold">
        {doc.number ?? <span className="rounded bg-[#fff6e0] px-1.5 py-0.5 text-xs font-semibold text-[#7a4f00] no-underline">Osnutek</span>}
        {cancelled && <span className="ml-1.5 text-xs no-underline">(storniran)</span>}
      </td>
      <td className="py-1.5 pr-3">{DOCUMENT_KIND_LABELS[doc.kind]}</td>
      <td className="py-1.5 pr-3 whitespace-nowrap">
        <DocumentDate doc={doc} />
      </td>
      <td className="py-1.5 pr-3">{doc.supplierName ?? roomName ?? (doc.reason ? WRITEOFF_REASON_LABELS[doc.reason] : '')}</td>
      <td className="py-1.5 pr-3">
        {doc.deliveryNoteNumber && (
          <div>
            <span className="text-xs text-[var(--muted,#6f7c79)] no-underline">dob. </span>
            {doc.deliveryNoteNumber}
          </div>
        )}
        {doc.supplierDocNumber && (
          <div>
            <span className="text-xs text-[var(--muted,#6f7c79)] no-underline">rač. </span>
            {doc.supplierDocNumber}
          </div>
        )}
      </td>
      {warehouse !== null && <td className="py-1.5 pr-3">{warehouse}</td>}
      <td className="py-1.5 pr-3 text-right tabular-nums">{doc.totalNet != null ? formatNumber(doc.totalNet) : ''}</td>
      <td className="py-1.5 pr-3 text-right tabular-nums">
        {doc.totalNet != null && doc.totalVat != null ? formatNumber(doc.totalNet + doc.totalVat) : ''}
      </td>
      <td className="py-1.5 pr-3 text-right tabular-nums">
        {doc.totalCost != null ? `${isOutflow(doc.kind) && doc.totalCost ? '−' : ''}${formatNumber(doc.totalCost)}` : ''}
      </td>
      <td className="py-1.5 text-right">
        <button type="button" onClick={onOpen} className={`${SECONDARY_BUTTON} text-xs no-underline`}>
          {doc.status === 'draft' ? 'Uredi' : 'Odpri'}
        </button>
      </td>
    </tr>
  );
}
