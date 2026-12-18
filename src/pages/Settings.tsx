import { useState } from 'react';
import { AppNavShell } from '../components/ui/AppNavShell';
import { CardTabs } from '../components/ui/CardTabs';
import { PriceListSection } from '../components/settings/PriceListSection';
import { IssuersSection } from '../components/settings/IssuersSection';
import { UserProfileSection } from '../components/settings/UserProfileSection';
import { PracticeUsersSection } from '../components/settings/PracticeUsersSection';
import { TeamSection } from '../components/settings/TeamSection';
import { PracticeHoursSection } from '../components/settings/PracticeHoursSection';
import { ConsentTemplatesSection } from '../components/settings/ConsentTemplatesSection';
import { AuditLogSection } from '../components/settings/AuditLogSection';
import { IntegrationsSection } from '../components/settings/IntegrationsSection';
import { OnlineBookingSection } from '../components/settings/OnlineBookingSection';
import { MaterialsSection } from '../components/settings/MaterialsSection';
import { ImagingDevicesSection } from '../components/settings/ImagingDevicesSection';
import { LabsSection } from '../components/settings/LabsSection';
import { usePracticeContext } from '../contexts/PracticeContext';

interface SettingsProps {
  /** Back to the patient list (AppNavShell's "Domov"/"Storitve"). */
  onBack: () => void;
  onSignOut: () => void;
  onNavigateCalendar: () => void;
  onNavigateEmail: () => void;
  onNavigateInvoices: () => void;
  /** Its own menu item: starts this page afresh. */
  onNavigateSettings: () => void;
  /** Tab to open on (e.g. 'racuni' from the invoice editor's warning). */
  initialSection?: string;
}

// One entry per settings section — the sending domain, webhooks and API keys
// planned in CLAUDE.md will each become another tab here rather than a page
// of their own.
const SECTIONS = [
  { key: 'cenik', label: 'Cenik' },
  { key: 'racuni', label: 'Izdajatelji' },
  { key: 'profil', label: 'Moj profil' },
  { key: 'delovni-cas', label: 'Delovni čas' },
  { key: 'ekipa', label: 'Ekipa' },
  { key: 'spletno', label: 'Spletno naročanje' },
  { key: 'soglasja', label: 'Soglasja' },
  { key: 'materiali', label: 'Materiali (MDR)' },
  { key: 'laboratoriji', label: 'Laboratoriji' },
  { key: 'uporabniki', label: 'Uporabniki' },
  // Owners only: the PCs that send X-rays in (migration 077).
  { key: 'slikovne-naprave', label: 'Slikovne naprave', ownerOnly: true },
  // Owners only (webhooks send patient contact data out of the app).
  { key: 'integracije', label: 'Integracije', ownerOnly: true },
  // Owners only: who viewed or changed patient data (migration 056).
  { key: 'revizija', label: 'Revizijska sled', ownerOnly: true },
];

// "Nastavitve" — the practice-wide setup area (the submenu item used to be an
// inert placeholder). See supabase/migrations/020_add_price_list.sql for the
// price list this first section manages.
export function Settings({ onBack, onSignOut, onNavigateCalendar, onNavigateEmail, onNavigateInvoices, onNavigateSettings, initialSection }: SettingsProps) {
  const { practiceName, role } = usePracticeContext();
  const sections = SECTIONS.filter((s) => !('ownerOnly' in s) || role === 'owner');
  const [section, setSection] = useState(sections.some((s) => s.key === initialSection) ? initialSection! : sections[0].key);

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
        activeSubmenu="nastavitve"
      />
      <div className="mx-auto flex max-w-[1300px] flex-col gap-5 p-6">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ink,#1c2624)]">Nastavitve</h1>
          <p className="mt-1.5 text-sm text-[var(--ink-soft,#45524f)]">Nastavitve ordinacije.</p>
        </div>

        <CardTabs tabs={sections} selectedKey={section} onSelect={setSection}>
          {({ squareTopLeft }) => (
            <div
              className={`rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-5 ${squareTopLeft ? 'rounded-tl-none' : ''}`}
            >
              {section === 'cenik' && <PriceListSection />}
              {section === 'racuni' && <IssuersSection />}
              {section === 'profil' && <UserProfileSection />}
              {section === 'delovni-cas' && <PracticeHoursSection />}
              {section === 'ekipa' && <TeamSection />}
              {section === 'spletno' && <OnlineBookingSection />}
              {section === 'soglasja' && <ConsentTemplatesSection />}
              {section === 'materiali' && <MaterialsSection />}
              {section === 'laboratoriji' && <LabsSection />}
              {section === 'uporabniki' && <PracticeUsersSection />}
              {section === 'slikovne-naprave' && role === 'owner' && <ImagingDevicesSection />}
              {section === 'integracije' && role === 'owner' && <IntegrationsSection />}
              {section === 'revizija' && role === 'owner' && <AuditLogSection />}
            </div>
          )}
        </CardTabs>
      </div>
    </>
  );
}
