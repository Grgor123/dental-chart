import { useCallback, useRef, useState } from 'react';
import { ConfirmDialog } from './components/ui/ConfirmDialog';
import { useAuth } from './hooks/useAuth';
import { SetPassword } from './pages/SetPassword';
import { AUTH_LINK } from './lib/supabase';
import { Login } from './pages/Login';
import { PatientList } from './pages/PatientList';
import { PatientChart } from './pages/PatientChart';
import { Calendar } from './pages/Calendar';
import { EmailTemplates } from './pages/EmailTemplates';
import { Settings } from './pages/Settings';
import { Invoices } from './pages/Invoices';
import { InvoiceEditor } from './pages/InvoiceEditor';
import { StatusShowcase } from './pages/StatusShowcase';
import { PatientPageMockup } from './pages/PatientPageMockup';
import { PracticeProvider, usePracticeContext } from './contexts/PracticeContext';
import { LabApp } from './pages/lab/LabApp';
import { LabOrders } from './pages/LabOrders';
import { Reports } from './pages/Reports';
import { SmsTemplates } from './pages/SmsTemplates';
import { loadPatientListItem } from './hooks/usePatients';
import { AppNavContext } from './contexts/AppNavContext';
import { Warehouse } from './pages/Warehouse';
import { MobileApp } from './pages/MobileApp';
import type { PatientListItem } from './hooks/usePatients';

// TEMPORARY: dev-only routing for StatusShowcase/PatientPageMockup, driven
// by VITE_DEV_PAGE (set per Vite --mode — see .env.showcase/
// .env.patient-mockup and the dev:showcase/dev:patient-mockup npm scripts)
// rather than a hand-edited boolean, so each can run on its own permanent
// port without a flag-flip/reload. PatientChart no longer has a dev-mode
// bypass here — real Supabase writes need a real authenticated session
// (RLS requires it), so `dev:patient` (port 5181, .env.patient) now goes
// through the same session-gated path everyone else does: the real Login
// screen first, then PatientList, then a chosen patient's chart. Sign in
// with the Supabase Auth user created for this.
const DEV_PAGE = import.meta.env.VITE_DEV_PAGE;

// Which of the three post-login pages is showing, once signed in.
// Deliberately plain useState, not a routing library — none of these need
// a URL of their own (no deep-linking requirement for an
// always-signed-in-locally app). Going "back" to the list (PatientChart's/
// Calendar's own back button) or picking a different patient both just
// replace this state; nothing here persists across a real page reload.
// `patient` carries the whole selected PatientListItem, not just its id —
// PatientList.tsx/Calendar.tsx already have it in memory (usePatients()),
// so PatientChart.tsx's Frame 2 can render real patient-info fields
// immediately with no extra fetch. `patientId`/`patientLabel` stay
// separate top-level fields (rather than read off `patient` everywhere)
// since they were already threaded through before Frame 2 existed and
// several call sites key off them directly.
type Route =
  | { page: 'list' }
  | { page: 'chart'; patientId: string; patientLabel: string; patient: PatientListItem; openLabOrderId?: string }
  | { page: 'lab'; openOrderId?: string }
  | { page: 'reports' }
  | { page: 'sms' }
  | { page: 'calendar' }
  | { page: 'email' }
  | { page: 'settings'; section?: string }
  | { page: 'invoices' }
  | { page: 'warehouse' }
  // One invoice; `returnTo` is where its back link goes (the patient record
  // or the Računi list), kept when hopping to a credit note and back.
  | { page: 'invoice'; invoiceId: string; returnTo: Route; sale?: boolean };

function App() {
  const { session, loading, signIn, signOut, signInError, mustSetPassword, setPassword, requestPasswordReset, authLinkError } = useAuth();

  if (DEV_PAGE === 'showcase') return <StatusShowcase />;
  if (DEV_PAGE === 'patient-mockup') return <PatientPageMockup />;

  if (loading) return null;
  if (!session) return <Login onSignIn={signIn} error={signInError} onRequestReset={requestPasswordReset} linkError={authLinkError} />;
  // Opened from an invitation / password-reset link: choose a password first.
  if (mustSetPassword) {
    return (
      <SetPassword
        email={session.user.email ?? ''}
        invited={AUTH_LINK.type === 'invite'}
        onSetPassword={setPassword}
        onCancel={signOut}
      />
    );
  }

  return (
    <PracticeProvider session={session}>
      <SignedInApp onSignOut={signOut} />
    </PracticeProvider>
  );
}

// Every table's RLS now scopes rows to the signed-in user's own practice
// (supabase/migrations/011_add_multi_tenancy.sql) — PracticeProvider above
// resolves which one that is. Split out from App() so this can read
// usePracticeContext() (only valid inside the provider it's wrapped in).
// Phone version for staff (MobileApp.tsx, Gregor 2026-12-01): opens on a
// narrow screen or from the installed app (manifest start_url "/?mobile"),
// unless "Polna različica" was chosen on this device. Per browser, not
// practice data — localStorage, wrapped in try/catch like the calendar's view.
const MOBILE_PREF_KEY = 'dentalChart.mobileVersion';
function initialMobile(): boolean {
  try {
    if (new URLSearchParams(window.location.search).has('mobile')) {
      const pref = localStorage.getItem(MOBILE_PREF_KEY);
      return pref !== 'desktop';
    }
    const pref = localStorage.getItem(MOBILE_PREF_KEY);
    if (pref === 'mobile') return true;
    if (pref === 'desktop') return false;
  } catch {
    // no storage — fall back to the screen width
  }
  return window.matchMedia('(max-width: 767px)').matches;
}
function storeMobilePref(mobile: boolean) {
  try {
    localStorage.setItem(MOBILE_PREF_KEY, mobile ? 'mobile' : 'desktop');
  } catch {
    // ignore
  }
}

/** A lab order link from an email (?nalog=<id>, migration 090) — read once and
    removed from the address bar. */
function takeOrderLink(): string | null {
  const params = new URLSearchParams(window.location.search);
  const id = params.get('nalog');
  if (!id) return null;
  params.delete('nalog');
  const rest = params.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  return /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

function SignedInApp({ onSignOut }: { onSignOut: () => void }) {
  const { loading, error, kind } = usePracticeContext();
  const [orderLink] = useState(takeOrderLink);
  // On a phone a box label / email link opens the phone version's order view.
  const [mobile, setMobile] = useState(initialMobile);
  const [route, setRoute] = useState<Route>(() => (orderLink && !initialMobile() ? { page: 'lab', openOrderId: orderLink } : { page: 'list' }));
  // Bumped by every menu navigation and used as the page's key, so clicking
  // the section you're already in starts it afresh (cleared search, today's
  // date, first tab ...) instead of doing nothing.
  const [navCount, setNavCount] = useState(0);
  // A form with unsaved changes (e.g. a Skladišče receipt) asks before leaving.
  const leaveGuard = useRef<(() => boolean) | null>(null);
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  const setLeaveGuard = useCallback((guard: (() => boolean) | null) => {
    leaveGuard.current = guard;
  }, []);
  const confirmLeave = useCallback((action: () => void) => {
    if (leaveGuard.current?.()) setPendingLeave(() => action);
    else action();
  }, []);

  if (loading) return null;
  if (error) return <p className="p-6 text-sm text-[var(--danger,#b3261e)]">{error}</p>;
  // A dental lab's account gets the lab app (migration 090), never the practice's.
  if (kind === 'lab') return <LabApp onSignOut={onSignOut} initialOrderId={orderLink} />;

  if (mobile) {
    return (
      <MobileApp
        initialLabOrderId={orderLink}
        onSignOut={onSignOut}
        onFullVersion={() => {
          storeMobilePref(false);
          setMobile(false);
        }}
      />
    );
  }
  const goMobile = () =>
    confirmLeave(() => {
      leaveGuard.current = null;
      storeMobilePref(true);
      setMobile(true);
    });

  function selectPatient(patient: PatientListItem, patientLabel: string) {
    setRoute({ page: 'chart', patientId: patient.patientId, patientLabel, patient });
  }
  function go(next: Route) {
    confirmLeave(() => {
      leaveGuard.current = null;
      setRoute(next);
      setNavCount((n) => n + 1);
    });
  }
  const goList = () => go({ page: 'list' });
  const goCalendar = () => go({ page: 'calendar' });
  const goEmail = () => go({ page: 'email' });
  const goSettings = () => go({ page: 'settings' });
  const goInvoices = () => go({ page: 'invoices' });
  const goWarehouse = () => go({ page: 'warehouse' });
  const goLab = () => go({ page: 'lab' });
  const goReports = () => go({ page: 'reports' });
  const goSms = () => go({ page: 'sms' });
  async function openLabOrder(patientId: string, orderId: string) {
    const patient = await loadPatientListItem(patientId);
    if (!patient) return;
    confirmLeave(() => {
      leaveGuard.current = null;
      setRoute({ page: 'chart', patientId, patientLabel: `${patient.lastName} ${patient.firstName}`, patient, openLabOrderId: orderId });
      setNavCount((n) => n + 1);
    });
  }
  // From any page (Skladišče's "+ Prodaja" …): back returns to that page.
  const openInvoice = (invoiceId: string, options?: { sale?: boolean }) =>
    setRoute((from) => ({ page: 'invoice', invoiceId, returnTo: from.page === 'invoice' ? from.returnTo : from, sale: options?.sale }));

  return (
    <AppNavContext.Provider value={{ goWarehouse, goLab, goReports, goSms, openInvoice, setLeaveGuard, confirmLeave, goMobile }}>
      {page()}
      {pendingLeave && (
        <ConfirmDialog
          confirmLabel="Zapusti brez shranjevanja"
          onCancel={() => setPendingLeave(null)}
          onConfirm={() => {
            const action = pendingLeave;
            setPendingLeave(null);
            leaveGuard.current = null;
            action();
          }}
        >
          Spremembe niso shranjene in se bodo izgubile. Zapustim brez shranjevanja?
        </ConfirmDialog>
      )}
    </AppNavContext.Provider>
  );

  function page() {
    if (route.page === 'warehouse') {
      return (
        <Warehouse
          key={navCount}
          onBack={goList}
          onSignOut={onSignOut}
          onNavigateCalendar={goCalendar}
          onNavigateEmail={goEmail}
          onNavigateSettings={goSettings}
          onNavigateInvoices={goInvoices}
          onNavigateWarehouse={goWarehouse}
        />
      );
    }

    if (route.page === 'reports') {
      return (
        <Reports
          key={navCount}
          onBack={goList}
          onSignOut={onSignOut}
          onNavigateCalendar={goCalendar}
          onNavigateEmail={goEmail}
          onNavigateSettings={goSettings}
          onNavigateInvoices={goInvoices}
        />
      );
    }

    if (route.page === 'sms') {
      return (
        <SmsTemplates
          key={navCount}
          onBack={goList}
          onSignOut={onSignOut}
          onNavigateCalendar={goCalendar}
          onNavigateEmail={goEmail}
          onNavigateSettings={goSettings}
          onNavigateInvoices={goInvoices}
        />
      );
    }

    if (route.page === 'lab') {
      return (
        <LabOrders
          key={navCount}
          initialOrderId={route.openOrderId}
          onOpenOrder={openLabOrder}
          onBack={goList}
          onSignOut={onSignOut}
          onNavigateCalendar={goCalendar}
          onNavigateEmail={goEmail}
          onNavigateSettings={goSettings}
          onNavigateInvoices={goInvoices}
        />
      );
    }

    if (route.page === 'invoice') {
      const { returnTo } = route;
      return (
        <InvoiceEditor
          key={route.invoiceId}
          invoiceId={route.invoiceId}
          sale={route.sale}
          onBack={() => setRoute(returnTo)}
          backLabel={
            returnTo.page === 'chart'
              ? `Nazaj na pacienta ${returnTo.patientLabel}`
              : returnTo.page === 'warehouse'
                ? 'Nazaj na skladišče'
                : 'Nazaj na seznam računov'
          }
          onBackToInvoices={returnTo.page === 'chart' || returnTo.page === 'warehouse' ? goInvoices : undefined}
          onOpenInvoice={(invoiceId) => setRoute({ page: 'invoice', invoiceId, returnTo })}
          onSignOut={onSignOut}
          onNavigateHome={goList}
          onNavigateStoritve={goList}
          onNavigateCalendar={goCalendar}
          onNavigateEmail={goEmail}
          onNavigateSettings={goSettings}
          onNavigateInvoiceSettings={() => go({ page: 'settings', section: 'racuni' })}
          onNavigateProfileSettings={() => go({ page: 'settings', section: 'profil' })}
          onNavigateInvoices={goInvoices}
        />
      );
    }

    if (route.page === 'invoices') {
      return (
        <Invoices
          key={navCount}
          onOpenInvoice={(invoiceId, options) => setRoute({ page: 'invoice', invoiceId, returnTo: { page: 'invoices' }, sale: options?.sale })}
          onBack={goList}
          onSignOut={onSignOut}
          onNavigateCalendar={goCalendar}
          onNavigateEmail={goEmail}
          onNavigateSettings={goSettings}
          onNavigateInvoices={goInvoices}
        />
      );
    }

    if (route.page === 'chart') {
      return (
        <PatientChart
          key={navCount}
          patientId={route.patientId}
          patientLabel={route.patientLabel}
          patient={route.patient}
          initialLabOrderId={route.openLabOrderId}
          onBack={goList}
          onSignOut={onSignOut}
          onNavigateCalendar={goCalendar}
          onNavigateEmail={goEmail}
          onNavigateSettings={goSettings}
          onNavigateInvoices={goInvoices}
          onOpenInvoice={(invoiceId) => setRoute({ page: 'invoice', invoiceId, returnTo: route })}
        />
      );
    }

    if (route.page === 'calendar') {
      return (
        <Calendar
          key={navCount}
          onBack={goList}
          onSelectPatient={selectPatient}
          onSignOut={onSignOut}
          onNavigateCalendar={goCalendar}
          onNavigateEmail={goEmail}
          onNavigateSettings={goSettings}
          onNavigateTeamSettings={() => go({ page: 'settings', section: 'ekipa' })}
          onNavigateInvoices={goInvoices}
        />
      );
    }

    if (route.page === 'email') {
      return (
        <EmailTemplates
          key={navCount}
          onBack={goList}
          onSignOut={onSignOut}
          onNavigateCalendar={goCalendar}
          onNavigateEmail={goEmail}
          onNavigateSettings={goSettings}
          onNavigateInvoices={goInvoices}
        />
      );
    }

    if (route.page === 'settings') {
      return (
        <Settings
          key={`${navCount}-${route.section ?? 'default'}`}
          initialSection={route.section}
          onNavigateInvoices={goInvoices}
          onBack={goList}
          onSignOut={onSignOut}
          onNavigateCalendar={goCalendar}
          onNavigateEmail={goEmail}
          onNavigateSettings={goSettings}
        />
      );
    }

    return (
      <PatientList
        key={navCount}
        onSelectPatient={selectPatient}
        onSignOut={onSignOut}
        onNavigateCalendar={goCalendar}
        onNavigateEmail={goEmail}
        onNavigateSettings={goSettings}
        onNavigateStoritve={goList}
        onNavigateInvoices={goInvoices}
        onNavigateMaterials={() => go({ page: 'settings', section: 'materiali' })}
      />
    );
  }
}

export default App;
