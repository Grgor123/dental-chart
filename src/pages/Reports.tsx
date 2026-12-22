import { useState } from 'react';
import { AppNavShell } from '../components/ui/AppNavShell';
import { CardTabs } from '../components/ui/CardTabs';
import { usePracticeContext } from '../contexts/PracticeContext';
import { issuerLabel, useIssuers } from '../hooks/useIssuers';
import { useTherapists } from '../hooks/useTherapists';
import { PeriodPicker, presetPeriod, type Period, type PresetKey } from '../components/reports/period';
import { KpiTab } from '../components/reports/KpiTab';
import { CommissionsTab } from '../components/reports/CommissionsTab';
import { AccountingExportTab } from '../components/reports/AccountingExportTab';

// Menu "Poročila" (roadmap items 11 + 12, migration 097) — owners only:
// Kazalniki (KPIs), Provizije (dentist commissions), Izvoz za računovodstvo
// (invoices and lines as CSV). One period and issuer choice for all three.

const TABS = [
  { key: 'kazalniki', label: 'Kazalniki' },
  { key: 'provizije', label: 'Provizije' },
  { key: 'izvoz', label: 'Izvoz za računovodstvo' },
];

interface Props {
  onBack: () => void;
  onSignOut: () => void;
  onNavigateCalendar: () => void;
  onNavigateEmail: () => void;
  onNavigateSettings: () => void;
  onNavigateInvoices: () => void;
}

export function Reports({ onBack, onSignOut, onNavigateCalendar, onNavigateEmail, onNavigateSettings, onNavigateInvoices }: Props) {
  const { practiceName, role } = usePracticeContext();
  const { issuers } = useIssuers();
  const { therapists } = useTherapists();
  const [tab, setTab] = useState('kazalniki');
  const [preset, setPreset] = useState<PresetKey>('this-month');
  const [period, setPeriod] = useState<Period>(() => presetPeriod('this-month'));
  const [issuerId, setIssuerId] = useState<string | null>(null);
  const activeIssuers = issuers.filter((i) => !i.archived);

  return (
    <>
      <AppNavShell
        userLabel={practiceName ?? undefined}
        onSignOut={onSignOut}
        onNavigateHome={onBack}
        onNavigateStoritve={onBack}
        onNavigateCalendar={onNavigateCalendar}
        onNavigateEmail={onNavigateEmail}
        onNavigateInvoices={onNavigateInvoices}
        onNavigateSettings={onNavigateSettings}
        activeSubmenu="porocila"
      />
      <div className="mx-auto flex max-w-[1300px] flex-col gap-5 p-6">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ink,#1c2624)]">Poročila</h1>
          <p className="mt-1.5 text-sm text-[var(--ink-soft,#45524f)]">Kazalniki poslovanja, provizije in izvoz računov za računovodstvo.</p>
        </div>

        {role !== 'owner' ? (
          <p className="text-sm text-[var(--ink-soft,#45524f)]">{role === null ? 'Nalagam …' : 'Poročila vidijo samo lastniki ordinacije.'}</p>
        ) : (
          <>
            <div className="flex flex-col gap-3">
              <PeriodPicker
                preset={preset}
                period={period}
                onChange={(p, next) => {
                  setPreset(p);
                  setPeriod(next);
                }}
              />
              {activeIssuers.length > 1 && (
                <div className="flex flex-wrap items-center gap-2">
                  {[null, ...activeIssuers.map((i) => i.id)].map((id) => (
                    <button
                      key={id ?? 'all'}
                      type="button"
                      onClick={() => setIssuerId(id)}
                      className={`rounded-full px-3 py-1 text-xs font-medium ${
                        issuerId === id
                          ? 'bg-[#C8D1D9] text-[var(--ink,#1c2624)]'
                          : 'border border-[var(--line,#ccd6d4)] text-[var(--ink-soft,#45524f)] hover:border-[var(--accent,#2e6e62)]'
                      }`}
                    >
                      {id === null ? 'Vsi izdajatelji' : issuerLabel(activeIssuers.find((i) => i.id === id))}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <CardTabs tabs={TABS} selectedKey={tab} onSelect={setTab}>
              {({ squareTopLeft }) => (
                <div className={`rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-5 ${squareTopLeft ? 'rounded-tl-none' : ''}`}>
                  {tab === 'kazalniki' && <KpiTab period={period} issuerId={issuerId} therapists={therapists} />}
                  {tab === 'provizije' && <CommissionsTab period={period} issuerId={issuerId} therapists={therapists} />}
                  {tab === 'izvoz' && <AccountingExportTab period={period} issuerId={issuerId} issuers={issuers} therapists={therapists} />}
                </div>
              )}
            </CardTabs>
          </>
        )}
      </div>
    </>
  );
}
