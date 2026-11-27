import { useState } from 'react';
import { AppNavShell } from '../components/ui/AppNavShell';
import { CardTabs } from '../components/ui/CardTabs';
import { usePracticeContext } from '../contexts/PracticeContext';
import { useAppNav } from '../contexts/AppNavContext';
import { issuerLabel, useIssuers } from '../hooks/useIssuers';
import { DocumentsTab } from '../components/warehouse/DocumentsTab';
import { StockTab } from '../components/warehouse/StockTab';
import { InventoryTab } from '../components/warehouse/InventoryTab';
import { StatisticsTab } from '../components/warehouse/StatisticsTab';
import { ArticlesTab } from '../components/warehouse/ArticlesTab';
import { SuppliersTab } from '../components/warehouse/SuppliersTab';
import { WarehousesTab } from '../components/warehouse/WarehousesTab';

// "Skladišče" (migration 068, phase 1): stock of consumables and of goods for
// sale, per issuer — each issuer (legal entity) owns its own stock. Documents
// (Prevzem from a supplier, Začetno stanje), stock on a date with the per
// article ledger, articles (with CSV import), suppliers and warehouses.
// MDR stays clinical: opening packages and the recall search are in
// Nastavitve → Materiali, recording on the patient record.

interface WarehouseProps {
  onBack: () => void;
  onSignOut: () => void;
  onNavigateCalendar: () => void;
  onNavigateEmail: () => void;
  onNavigateSettings: () => void;
  onNavigateInvoices: () => void;
  onNavigateWarehouse: () => void;
}

const TABS = [
  { key: 'dokumenti', label: 'Dokumenti' },
  { key: 'zaloga', label: 'Zaloga' },
  { key: 'inventura', label: 'Inventura' },
  { key: 'statistika', label: 'Statistika' },
  { key: 'artikli', label: 'Artikli' },
  { key: 'dobavitelji', label: 'Dobavitelji' },
  { key: 'skladisca', label: 'Skladišča' },
];

const ISSUER_KEY = 'dentalChart.warehouseIssuer';

function readStoredIssuer(): string | null {
  try {
    return localStorage.getItem(ISSUER_KEY);
  } catch {
    return null;
  }
}

export function Warehouse(props: WarehouseProps) {
  const { practiceName } = usePracticeContext();
  const issuersHook = useIssuers();
  const [tab, setTab] = useState('dokumenti');
  // An open receipt with unsaved changes asks before switching tab or issuer.
  const { confirmLeave } = useAppNav();
  const guarded = (action: () => void) => (confirmLeave ? confirmLeave(action) : action());
  const [chosenIssuer, setChosenIssuer] = useState<string | null>(readStoredIssuer);
  const active = issuersHook.active;
  const issuer = active.find((i) => i.id === chosenIssuer) ?? issuersHook.defaultIssuer;

  function chooseIssuer(id: string) {
    setChosenIssuer(id);
    try {
      localStorage.setItem(ISSUER_KEY, id);
    } catch {
      // Private window: the choice just isn't remembered.
    }
  }

  return (
    <>
      <AppNavShell
        userLabel={practiceName ?? undefined}
        onSignOut={props.onSignOut}
        onNavigateHome={props.onBack}
        onNavigateStoritve={props.onBack}
        onNavigateCalendar={props.onNavigateCalendar}
        onNavigateEmail={props.onNavigateEmail}
        onNavigateSettings={props.onNavigateSettings}
        onNavigateInvoices={props.onNavigateInvoices}
        onNavigateWarehouse={props.onNavigateWarehouse}
        activeSubmenu="skladisce"
      />
      <div className="mx-auto flex max-w-[1400px] flex-col gap-5 p-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold text-[var(--ink,#1c2624)]">Skladišče</h1>
            <p className="mt-1.5 text-sm text-[var(--ink-soft,#45524f)]">
              Prevzemi od dobaviteljev, zaloga in njena vrednost. Vsak izdajatelj ima svojo zalogo.
            </p>
          </div>
          {active.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {active.map((i) => (
                <button
                  key={i.id}
                  type="button"
                  onClick={() => guarded(() => chooseIssuer(i.id))}
                  className={`rounded-full px-3.5 py-1.5 text-sm font-medium ${
                    issuer?.id === i.id
                      ? 'bg-[var(--accent,#2e6e62)] text-white'
                      : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]'
                  }`}
                >
                  {issuerLabel(i)}
                </button>
              ))}
            </div>
          )}
        </div>

        {issuersHook.loading ? (
          <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
        ) : !issuer ? (
          <p className="text-sm text-[var(--ink-soft,#45524f)]">
            Najprej vnesite izdajatelja v Nastavitve → Izdajatelji — zaloga vedno pripada izdajatelju.
          </p>
        ) : (
          <CardTabs tabs={TABS} selectedKey={tab} onSelect={(key) => guarded(() => setTab(key))}>
            {({ squareTopLeft }) => (
              <div
                className={`rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-5 ${squareTopLeft ? 'rounded-tl-none' : ''}`}
              >
                {tab === 'dokumenti' && <DocumentsTab key={issuer.id} issuer={issuer} />}
                {tab === 'zaloga' && <StockTab key={issuer.id} issuer={issuer} />}
                {tab === 'inventura' && <InventoryTab key={issuer.id} issuer={issuer} />}
                {tab === 'statistika' && <StatisticsTab key={issuer.id} issuer={issuer} />}
                {tab === 'artikli' && <ArticlesTab key={issuer.id} issuer={issuer} />}
                {tab === 'dobavitelji' && <SuppliersTab />}
                {tab === 'skladisca' && <WarehousesTab key={issuer.id} issuer={issuer} />}
              </div>
            )}
          </CardTabs>
        )}
      </div>
    </>
  );
}
