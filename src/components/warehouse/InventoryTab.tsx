import { useState } from 'react';
import type { Issuer } from '../../hooks/useIssuers';
import { dateSl, formatNumber, useStockDocuments, useWarehouses } from '../../hooks/useWarehouse';
import { CountEditor } from './CountEditor';
import { Notice, PRIMARY_BUTTON, SECONDARY_BUTTON } from './parts';

// Skladišče → Inventura (phase 4, migration 074): the issuer's stock counts —
// one still being counted can be continued, a confirmed one shows its
// differences (and can be cancelled).

const NEW = 'new';

export function InventoryTab({ issuer }: { issuer: Issuer }) {
  const docs = useStockDocuments(issuer.id);
  const warehousesHook = useWarehouses();
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const warehouses = warehousesHook.warehouses.filter((w) => w.issuerId === issuer.id);
  const counts = docs.documents.filter((d) => d.kind === 'inventory');
  const inProgress = counts.find((d) => d.status === 'draft');

  if (openId) {
    return (
      <CountEditor
        documentId={openId === NEW ? null : openId}
        newWarehouseId={warehouses.find((w) => !w.archived)?.id ?? ''}
        issuer={issuer}
        warehouses={warehouses}
        onClose={() => {
          setOpenId(null);
          docs.reload();
        }}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm text-[var(--ink-soft,#45524f)]">
          Inventura: preštejte zalogo (ali natisnite popisni list), vpišite količine in potrdite — razlike se knjižijo po povprečni nabavni ceni.
        </p>
        {inProgress ? (
          <button type="button" onClick={() => setOpenId(inProgress.id)} className={PRIMARY_BUTTON}>
            Nadaljuj inventuro v teku
          </button>
        ) : (
          <button
            type="button"
            onClick={() => {
              if (!warehouses.some((w) => !w.archived)) return setError('Izdajatelj nima skladišča — dodajte ga v zavihku Skladišča.');
              setError(null);
              setOpenId(NEW);
            }}
            className={PRIMARY_BUTTON}
          >
            + Nova inventura
          </button>
        )}
      </div>
      {(error || docs.error) && <Notice error>{error ?? docs.error}</Notice>}

      {docs.loading ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
      ) : counts.length === 0 ? (
        <p className="text-sm italic text-[var(--muted,#6f7c79)]">Še ni inventur.</p>
      ) : (
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="border-b border-[var(--ink,#1c2624)] text-xs text-[var(--ink-soft,#45524f)]">
              <th className="py-1.5 pr-3">Številka</th>
              <th className="py-1.5 pr-3">Datum</th>
              {warehouses.length > 1 && <th className="py-1.5 pr-3">Skladišče</th>}
              <th className="py-1.5 pr-3">Popisal</th>
              <th className="py-1.5 pr-3 text-right">Vrednost razlik</th>
              <th className="py-1.5" />
            </tr>
          </thead>
          <tbody>
            {counts.map((d) => (
              <tr key={d.id} className={`border-b border-[var(--line,#ccd6d4)] ${d.status === 'cancelled' ? 'text-[var(--muted,#6f7c79)] line-through' : ''}`}>
                <td className="py-1.5 pr-3 font-semibold">
                  {d.number ?? <span className="rounded bg-[#fff6e0] px-1.5 py-0.5 text-xs font-semibold text-[#7a4f00]">V teku</span>}
                </td>
                <td className="py-1.5 pr-3">{dateSl(d.docDate)}</td>
                {warehouses.length > 1 && <td className="py-1.5 pr-3">{warehouses.find((w) => w.id === d.warehouseId)?.name}</td>}
                <td className="py-1.5 pr-3">{d.createdByName ?? ''}</td>
                <td className={`py-1.5 pr-3 text-right tabular-nums ${(d.totalCost ?? 0) < 0 ? 'text-[var(--danger,#b3261e)]' : ''}`}>
                  {d.totalCost != null ? `${formatNumber(d.totalCost)} €` : ''}
                </td>
                <td className="py-1.5 text-right">
                  <button type="button" onClick={() => setOpenId(d.id)} className={`${SECONDARY_BUTTON} text-xs no-underline`}>
                    {d.status === 'draft' ? 'Nadaljuj' : 'Odpri'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
