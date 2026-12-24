import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import PhoneInput from 'react-phone-number-input';
import 'react-phone-number-input/style.css';
import { DentalChart } from '../components/chart/DentalChart';
import { VoicePanel } from '../components/chart/VoicePanel';
import { useVoiceChartEntry } from '../hooks/useVoiceChartEntry';
import { useVoiceAliases } from '../hooks/useVoiceAliases';
import { hidesSurfaceDetail } from '../components/chart/ToothTopView';
import { samePerioPoint, type PerioPoint } from '../components/chart/perioStyle';
import { UPPER_LEFT, UPPER_RIGHT, LOWER_LEFT, LOWER_RIGHT } from '../data/toothMeta';
import { ToothDetailPanel } from '../components/ui/ToothDetailPanel';
import { StatusToolbar } from '../components/ui/StatusToolbar';
import { AppNavShell } from '../components/ui/AppNavShell';
import { usePracticeContext } from '../contexts/PracticeContext';
import { ChartPrintSheet } from '../components/chart/ChartPrintSheet';
import { useOpenVisit } from '../hooks/useOpenVisit';
import { useVisit } from '../hooks/useVisit';
import { useToothHistory } from '../hooks/useToothHistory';
import { usePatientHistory, type PatientHistoryEntry } from '../hooks/usePatientHistory';
import { logPatientAccess } from '../hooks/useAuditLog';
import { usePatientImages } from '../hooks/usePatientImages';
import { PatientImagesPanel } from '../components/imaging/PatientImagesPanel';
import { SignVisitModal } from '../components/chart/SignVisitModal';
import { PatientConsentsPanel } from '../components/consents/PatientConsentsPanel';
import { PatientPlansPanel } from '../components/plans/PatientPlansPanel';
import { TreatmentPlanPanel } from '../components/plans/TreatmentPlanPanel';
import { LabOrderPanel } from '../components/lab/LabOrderPanel';
import { PatientLabOrdersPanel } from '../components/lab/PatientLabOrdersPanel';
import { PatientLabDevices } from '../components/lab/PatientLabDevices';
import { usePatientLabDevices } from '../hooks/useLabOrders';
import { localParts } from '../lib/labOrderStatus';
import { usePatientDentition } from '../hooks/usePatientDentition';
import { chartQuadrants, childDentition, hasChildDentition, positionOf, uneruptedPositions, type PositionState } from '../lib/dentition';
import { deciduousAt, TOOTH_META } from '../data/toothMeta';
import { useUpcomingAppointments, useNextFreeSlot, type Appointment, type AppointmentStatus } from '../hooks/useAppointments';
import { TherapistWeekPicker } from '../components/calendar/TherapistWeekPicker';
import { ConfirmRequestCheckbox } from '../components/calendar/ConfirmRequestCheckbox';
import { useWorkingHours } from '../hooks/useWorkingHours';
import { durationOptions, usePracticeHours } from '../hooks/usePracticeHours';
import { outsideHoursMessage, toDateIso } from '../lib/workingHours';
import { TimeSelect } from '../components/ui/TimeSelect';
import { usePatients, type PatientListItem } from '../hooks/usePatients';
import { isBookable, useTherapists } from '../hooks/useTherapists';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { usePatientConsentStatus } from '../hooks/usePatientConsentStatus';
import { useHealthQuestionnaire } from '../hooks/useHealthQuestionnaire';
import { formatMessageTime, usePatientMessages, type MessageChannel, type MessageTone, type PatientMessage } from '../hooks/usePatientMessages';
import { invoiceState, useInvoiceList } from '../hooks/useInvoices';
import { formatDate, formatEur } from '../../supabase/functions/_shared/invoice/render';
import { contactDifferences, HealthBanner, HealthQuestionnaireModal } from '../components/questionnaire/HealthQuestionnaire';
import type { ContactData } from '../../supabase/functions/_shared/questionnaire';
import { MaterialsPanel } from '../components/materials/MaterialsPanel';
import { materialLabel, useMaterialSettings, usePatientMaterials } from '../hooks/useMaterials';
import { NoShowInvoiceDialog, type NoShowTarget } from '../components/calendar/NoShowInvoiceDialog';
import { APPOINTMENT_STATUS_HINT, APPOINTMENT_STATUS_META, APPOINTMENT_STATUS_ORDER } from '../lib/appointmentStatus';
import { SendMessageBox } from '../components/messages/SendMessageBox';
import type { Surface, ToothStatus, EndoStage, PocketDepths, GumMargin, BleedingPoints } from '../types/dental';

// Each arch's two quadrants combined, left-to-right as displayed — used by
// handleCreateBridge's boundary check below and by perio auto-advance
// (advancePerioPoint), which walks one row across the midline, 18 → 28 /
// 48 → 38, as a periodontal exam is done (Gregor 2026-12-17; it used to stop
// at the end of each quadrant). A bridge CAN span
// both quadrants of one arch (crossing the midline, e.g. 44 all the way to
// 31 — a real clinical case, per Monika's explicit correction of an
// earlier same-quadrant-only rule), but never crosses between the upper
// and lower arch, which isn't a bridge at all.
const ARCHES: readonly (readonly string[])[] = [
  [...UPPER_LEFT, ...UPPER_RIGHT],
  [...LOWER_LEFT, ...LOWER_RIGHT],
];

// Statuses whose own mark is drawn from `surfaces.all` directly, never
// resolved per individual surface — see redirectsSurfaceEditToWholeTooth's
// own comment (below, in the component) for the full reasoning. Module-level
// since the list itself never changes across renders.
const WHOLE_TOOTH_MARKER_STATUSES: ToothStatus[] = [
  'abrasion',
  'sealant_planned', 'sealant', 'sealant_existing',
  'overlay_planned', 'overlay', 'overlay_existing',
];

// Frame 3's Rentgeni / Fotografije tabs are real (PatientImagesPanel,
// migration 076).
// "Ni termina" has no equivalent in the real AppointmentStatus enum (see
// useAppointments.ts) — it means "no appointment row exists at all," not a
// status any row can hold. Kept as a small local addition to
// APPOINTMENT_STATUS_META's shape rather than widening that shared type
// with a value the database itself never stores.
const NI_TERMINA_META = { label: 'Ni termina', pillClass: 'border-2 border-[#9CA3AF] bg-white text-[var(--ink,#1c2624)]' };

// Frame 3's "Sporočila" tab is real (usePatientMessages) — status colors.
const MESSAGE_TONE_CLASSES: Record<MessageTone, string> = {
  ok: 'text-[var(--accent,#2e6e62)]',
  neutral: 'text-[var(--ink-soft,#45524f)]',
  warn: 'text-[#b26a00]',
  error: 'text-[var(--danger,#b3261e)]',
};

// "1982-03-12" -> "12.3.1982" — day.month.year, no leading zeros.
function formatSlovenianDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  if (!y || !m || !d) return iso;
  return `${Number(d)}.${Number(m)}.${y}`;
}

// Milk teeth (migration 062): what's at the selected tooth's position —
// Mlečni (51–85, positions 1–5 only) / Stalni / Še ni izrasel.
function DentitionSwitch({
  position,
  state,
  onChange,
}: {
  position: string;
  state: PositionState | null;
  onChange: (state: PositionState | null) => void;
}) {
  const milk = deciduousAt(position);
  const options: { key: PositionState | null; label: string }[] = [
    ...(milk ? [{ key: 'deciduous' as const, label: `Mlečni ${milk}` }] : []),
    { key: null, label: `Stalni ${position}` },
    { key: 'unerupted', label: 'Še ni izrasel' },
  ];
  return (
    <span className="flex items-center gap-1">
      {options.map((o) => (
        <button
          key={o.label}
          type="button"
          onClick={() => o.key !== state && onChange(o.key)}
          className={`rounded-full border px-2 py-0.5 text-xs ${
            o.key === state
              ? 'border-[var(--accent,#2e6e62)] bg-[var(--accent,#2e6e62)] text-white'
              : 'border-[var(--line,#ccd6d4)] text-[var(--ink-soft,#45524f)] hover:border-[var(--accent,#2e6e62)]'
          }`}
        >
          {o.label}
        </button>
      ))}
    </span>
  );
}

// ISO timestamp -> "12. 11. 2026, 14:05" (Ljubljana time).
function formatSlovenianDateTime(iso: string): string {
  return new Date(iso).toLocaleString('sl-SI', {
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Ljubljana',
  });
}

function signingDateLabel(entries: PatientHistoryEntry[], visitId: string): string {
  const entry = entries.find((e) => e.visitId === visitId);
  return formatSlovenianDate(entry?.date ?? new Date().toLocaleDateString('sv-SE'));
}

// Frame 8's signature line for one visit (migration 056): signed (who,
// when), in progress, or closed but not signed yet (with "Podpiši").
function VisitSignatureStatus({ visit, isCurrent, onSign }: { visit: PatientHistoryEntry; isCurrent: boolean; onSign: () => void }) {
  if (visit.signedAt) {
    return (
      <span className="text-xs text-[var(--accent,#2e6e62)]">
        ✓ Podpisal/a {visit.signedByName ?? '—'}, {formatSlovenianDateTime(visit.signedAt)}
      </span>
    );
  }
  if (isCurrent) return <span className="text-xs text-[var(--muted,#6f7c79)]">Trenutni obisk — še ni podpisan</span>;
  return (
    <>
      <span className="rounded-full bg-[#fff1cc] px-2 py-0.5 text-[11px] font-semibold text-[#8a5a00]">Nepodpisano</span>
      <button type="button" onClick={onSign} className="text-xs font-semibold text-[var(--accent,#2e6e62)] hover:underline">
        Podpiši
      </button>
    </>
  );
}

const GENDER_LABELS: Record<string, string> = { M: 'Moški', F: 'Ženski', '': 'Neznano' };

// Frame 2 field styling — deliberately NOT boxed (a bordered/padded input
// is taller than a bare line of text), matching PatientPageMockup.tsx's
// own approach exactly: edit-mode fields get only an underline (a
// box-shadow, not a border, since a border adds to the element's own box
// height) at the same font-size/line-height as the view-mode text.
const FIELD_INPUT_CLASSES =
  'w-full appearance-none border-0 bg-transparent px-0 py-0 text-base leading-6 text-[var(--ink,#1c2624)] shadow-[0_1px_0_0_var(--line,#ccd6d4)] focus:shadow-[0_1px_0_0_var(--accent,#2e6e62)] focus:outline-none disabled:cursor-not-allowed disabled:text-[var(--muted,#6f7c79)]';
const VIEW_LABEL_CLASSES = 'text-sm text-[var(--muted,#7e7e7d)]';
const VIEW_VALUE_CLASSES = 'text-base text-[var(--ink,#1c2624)]';
const PHONE_COMPACT_CSS = `
  .ppm-phone-compact .PhoneInputInput { border: none; padding: 0; background: transparent; font-size: 1rem; line-height: 1.5rem; }
  .ppm-phone-compact .PhoneInputCountryIcon { height: 1.1rem; }
`;

// SMS reminder consent (migration 015_add_sms_reminders.sql) — see
// usePatients.ts's PatientListItem.smsConsentStatus comment for the full
// state machine.
const SMS_CONSENT_LABEL: Record<PatientListItem['smsConsentStatus'], string> = {
  unknown: 'Ni zahtevano',
  pending: 'Čaka na potrditev',
  granted: 'Potrjeno',
  declined: 'Zavrnjeno',
};
const SMS_CONSENT_BADGE_CLASSES: Record<PatientListItem['smsConsentStatus'], string> = {
  unknown: 'bg-[var(--bg,#eef2f1)] text-[var(--muted,#6f7c79)]',
  pending: 'bg-[#fff4e5] text-[#b26a00]',
  granted: 'bg-[#e8f5e9] text-[#2e7d32]',
  declined: 'bg-[#fdecea] text-[var(--danger,#b3261e)]',
};

interface PatientChartProps {
  /** Which patient this chart belongs to — from PatientList.tsx's own selection. */
  patientId: string;
  /** Display label for the header ("Priimek Ime") — computed once in PatientList.tsx, not re-fetched here. */
  patientLabel: string;
  /** The whole selected patient record — PatientList.tsx already has this in memory (usePatients()), so Frame 2 below can render real fields immediately with no extra fetch. */
  patient: PatientListItem;
  /** A lab order to open beside the chart at once (menu Laboratorij, migration 090). */
  initialLabOrderId?: string;
  /** Back to the patient list — flushes any pending edits first, same as onSignOut below. */
  onBack: () => void;
  onSignOut: () => void;
  /** Wired to AppNavShell's "Koledar" button below. */
  onNavigateCalendar: () => void;
  /** Wired to AppNavShell's "E-pošta" button below. */
  onNavigateEmail: () => void;
  /** Wired to AppNavShell's "Nastavitve" button below. */
  onNavigateSettings: () => void;
  /** Wired to AppNavShell's "Računi" button below. */
  onNavigateInvoices: () => void;
  /** Opens one invoice (InvoiceEditor) — Frame 5's invoice panel. */
  onOpenInvoice: (invoiceId: string) => void;
}

// One chart target — a specific surface, or the whole tooth ('all').
interface Target {
  fdi: string;
  surface: Surface | 'all';
}

function sameTarget(a: Target, b: Target): boolean {
  return a.fdi === b.fdi && a.surface === b.surface;
}

// The real Patient Record page — ports PatientPageMockup.tsx's full
// 8-frame layout onto this page's own real, Supabase-backed chart/
// toolbar/detail-panel logic (unchanged from before this port). Sections
// with no real backend yet stayed placeholder content at first; Frame 1's
// health banner, Frame 3 (images, messages, consents, plans) and Frame 5
// have since become real. Frame 2 (patient info) and Frame 8
// (Pretekli termini) are real now — see their own sections below.
//
// Two ways to set a status, both wired to the same underlying data so
// they can never disagree:
//  1. Click a tooth → detail panel opens below → click a surface chip or
//     "Cel zob" → inline picker → pick a status (ToothDetailPanel.tsx,
//     unchanged from before — kept for notes editing and as a guided
//     fallback, rendered separately below the frame grid, same as always).
//  2. Click surfaces/whole teeth directly on the chart (Ctrl/Cmd+click to
//     select several at once, Escape to clear), then pick a status in the
//     always-visible StatusToolbar (now embedded in Frame 7's "Legenda"
//     tab) to apply it to the whole selection at once.
// Loads and saves against ONE real Supabase visit, resolved fresh for
// `patientId` on every mount — see useOpenVisit.ts and useVisit.ts's own
// comments for exactly what each does.
export function PatientChart({ patientId, patientLabel, patient, initialLabOrderId, onBack, onSignOut, onNavigateCalendar, onNavigateEmail, onNavigateSettings, onNavigateInvoices, onOpenInvoice }: PatientChartProps) {
  const { visitId, loading: visitLoading, error: visitError, startNew: startNewVisit } = useOpenVisit(patientId);
  // Audit log (migration 056): opening a patient's record counts as viewing
  // it. Once per patient — the ref also absorbs StrictMode's double effect.
  const viewLoggedFor = useRef<string | null>(null);
  useEffect(() => {
    if (viewLoggedFor.current === patientId) return;
    viewLoggedFor.current = patientId;
    void logPatientAccess(patientId, 'view');
  }, [patientId]);
  const { updatePatient, setSmsConsentStatus, setEmailOptOut, withdrawMarketingConsent, requestMarketingConsent } = usePatients();
  const { practiceName } = usePracticeContext();
  const [selectedFdi, setSelectedFdi] = useState<string | undefined>();
  // Milk teeth (migration 062): which tooth each position shows.
  const { dentition, saveDentition } = usePatientDentition(patientId);
  const chartQuads = useMemo(() => chartQuadrants(dentition), [dentition]);
  const unerupted = useMemo(() => uneruptedPositions(dentition), [dentition]);
  const [dentitionError, setDentitionError] = useState<string | null>(null);
  // "Natisni karto": while true, ChartPrintSheet renders the A4 printout and
  // opens the print dialog; it clears this once the dialog closes.
  const [printingChart, setPrintingChart] = useState(false);
  // The predračun open next to the chart (migration 061; Gregor 2026-11-13):
  // it takes the right-hand side of the page while the chart stays editable.
  const [openPlanId, setOpenPlanIdState] = useState<string | null>(null);
  // A lab order open beside the chart the same way (migration 090); only one
  // of the two at a time.
  const [openLabOrderId, setOpenLabOrderIdState] = useState<string | null>(initialLabOrderId ?? null);
  const setOpenPlanId = (id: string | null) => {
    setOpenLabOrderIdState(null);
    setOpenPlanIdState(id);
  };
  const setOpenLabOrderId = (id: string | null) => {
    setOpenPlanIdState(null);
    setOpenLabOrderIdState(id);
  };
  const sidePanelOpen = !!openPlanId || !!openLabOrderId;
  // Fitted custom-made devices from labs: Materiali tab + chart printout.
  const labDevices = usePatientLabDevices(patientId);
  // The predračun frame's height when it sits beside the chart: from where it
  // starts on the page down to the bottom of the window (12 px margin), so it
  // gets its own scrollbar. Null when it sits below the chart (narrow screen).
  const planFrameRef = useRef<HTMLDivElement>(null);
  const [planFrameHeight, setPlanFrameHeight] = useState<number | null>(null);
  useEffect(() => {
    if (!sidePanelOpen) return;
    function measure() {
      const frame = planFrameRef.current;
      if (!frame) return;
      const rect = frame.getBoundingClientRect();
      const besideChart = rect.left > window.innerWidth / 3;
      const top = rect.top + window.scrollY;
      setPlanFrameHeight(besideChart ? Math.max(window.innerHeight - top - 12, 360) : null);
    }
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [sidePanelOpen]);
  const {
    surfacesByFdi,
    setSurfacesByFdi,
    notesByFdi,
    setNotesByFdi,
    postByFdi,
    setPostByFdi,
    endoByFdi,
    setEndoByFdi,
    pocketsBuccalByFdi,
    setPocketsBuccalByFdi,
    pocketsLingualByFdi,
    setPocketsLingualByFdi,
    gumMarginByFdi,
    setGumMarginByFdi,
    bleedingBuccalByFdi,
    setBleedingBuccalByFdi,
    bleedingLingualByFdi,
    setBleedingLingualByFdi,
    bridgeGroupByFdi,
    setBridgeGroupByFdi,
    loading,
    loadError,
    saveStatus,
    flush,
    closeVisit,
    closeVisitIfUsed,
  } = useVisit(patientId, visitId);
  // Nothing entered on the chart yet (no saved or pending entries) — the
  // "Zobovje: Stalno / Mlečno" choice is offered only then.
  const chartIsEmpty = [
    surfacesByFdi,
    postByFdi,
    endoByFdi,
    pocketsBuccalByFdi,
    pocketsLingualByFdi,
    gumMarginByFdi,
    bleedingBuccalByFdi,
    bleedingLingualByFdi,
    notesByFdi,
    bridgeGroupByFdi,
  ].every((map) => Object.keys(map).length === 0);

  // Voice entry (microphone button next to the print icon): recognised
  // phrases change the same chart state as clicks/typing — see
  // useVoiceChartEntry.ts and lib/voice/parseVoiceCommand.ts.
  const voiceSetters = useMemo(
    () => ({
      setSurfacesByFdi,
      setNotesByFdi,
      setPostByFdi,
      setEndoByFdi,
      setPocketsBuccalByFdi,
      setPocketsLingualByFdi,
      setGumMarginByFdi,
      setBleedingBuccalByFdi,
      setBleedingLingualByFdi,
      setBridgeGroupByFdi,
    }),
    [
      setSurfacesByFdi,
      setNotesByFdi,
      setPostByFdi,
      setEndoByFdi,
      setPocketsBuccalByFdi,
      setPocketsLingualByFdi,
      setGumMarginByFdi,
      setBleedingBuccalByFdi,
      setBleedingLingualByFdi,
      setBridgeGroupByFdi,
    ]
  );
  const voiceAliases = useVoiceAliases();
  const voice = useVoiceChartEntry({
    maps: {
      surfacesByFdi,
      notesByFdi,
      postByFdi,
      endoByFdi,
      pocketsBuccalByFdi,
      pocketsLingualByFdi,
      gumMarginByFdi,
      bleedingBuccalByFdi,
      bleedingLingualByFdi,
      bridgeGroupByFdi,
    },
    setters: voiceSetters,
    isWholeToothStatus: (status) => redirectsSurfaceEditToWholeTooth(status),
    onSelectTooth: (fdi) => setSelectedFdi(fdi),
    aliases: voiceAliases.map,
    // A milk tooth shown at the position, or the permanent one not yet through.
    notProbeable: (fdi) => dentition[fdi] != null,
  });
  const [voicePanelOpen, setVoicePanelOpen] = useState(false);
  function handleVoiceButton() {
    setVoicePanelOpen(true);
    if (voice.listening) voice.stop();
    else voice.start();
  }

  // Which single probing point is currently focused for keyboard entry, if
  // any — see PerioPoint (perioStyle.ts). Mutually exclusive with `selection`
  // below (entering numbers and painting statuses are two separate modes;
  // starting one clears the other, see handlePerioPointClick/handleTargetClick).
  const [focusedPerioPoint, setFocusedPerioPoint] = useState<PerioPoint | null>(null);

  const [selection, setSelection] = useState<Target[]>([]);
  const [bridgeMessage, setBridgeMessage] = useState<string | null>(null);

  // Frame 7: "Legenda" (holding the clickable status toolbar) is the
  // first/default tab.
  const [activeTab, setActiveTab] = useState<'legenda' | 'storitve' | 'materiali'>('legenda');

  // ---- Frame 2: patient info — REAL, per Gregor's explicit request
  // (including two fields with no prior column, added via migration
  // 010_add_patient_care_fields.sql: assignedDentist/internalRecordNumber
  // — neither hardcoded). Local editable copy seeded from the `patient`
  // prop, same edit/view toggle shape PatientPageMockup.tsx already
  // established; "Shrani" calls updatePatient() for real instead of just
  // flipping editMode off.
  const [editMode, setEditMode] = useState(false);
  const [patientDraft, setPatientDraft] = useState(patient);
  // "Izbran terapevt" — picked from Nastavitve → Ekipa (migration 046).
  const { therapists } = useTherapists();
  const assignedTherapist = therapists.find((t) => t.id === patientDraft.assignedTherapistId);
  const assignedTherapistText = assignedTherapist ? assignedTherapist.name : patientDraft.assignedDentist || '—';
  const [savingPatient, setSavingPatient] = useState(false);
  const [patientSaveError, setPatientSaveError] = useState<string | null>(null);
  function updatePatientDraft<K extends keyof PatientListItem>(key: K, value: PatientListItem[K]) {
    setPatientDraft((prev) => ({ ...prev, [key]: value }));
  }
  async function handleSavePatientInfo() {
    setSavingPatient(true);
    setPatientSaveError(null);
    const result = await updatePatient(patientId, {
      firstName: patientDraft.firstName,
      lastName: patientDraft.lastName,
      dob: patientDraft.dob,
      sex: patientDraft.sex,
      phone: patientDraft.phone ?? null,
      email: patientDraft.email ?? null,
      address: patientDraft.address ?? null,
      postalCode: patientDraft.postalCode ?? null,
      city: patientDraft.city ?? null,
      healthCardNumber: patientDraft.healthCardNumber ?? null,
      assignedDentist: patientDraft.assignedDentist ?? null,
      assignedTherapistId: patientDraft.assignedTherapistId ?? null,
      internalRecordNumber: patientDraft.internalRecordNumber ?? null,
    });
    setSavingPatient(false);
    if ('error' in result) {
      setPatientSaveError(result.error);
      return;
    }
    setPatientDraft(result.patient);
    setEditMode(false);
  }
  // Marketing consent — staff can only withdraw it (the patient gives it on
  // the health questionnaire); see usePatients.ts's withdrawMarketingConsent().
  const [marketingSaving, setMarketingSaving] = useState(false);
  const [marketingError, setMarketingError] = useState<string | null>(null);
  async function handleWithdrawMarketing() {
    setMarketingSaving(true);
    setMarketingError(null);
    const result = await withdrawMarketingConsent(patientId);
    setMarketingSaving(false);
    if ('error' in result) setMarketingError(`Soglasja ni bilo mogoče preklicati: ${result.error}`);
    else setPatientDraft(result.patient);
  }
  // Live consent badges (migration 040): the patient confirms by SMS/email
  // outside this page, so the four status fields are merged in whenever they
  // change — only those fields, so an open Uredi draft is never overwritten.
  const { status: consentStatus, reload: reloadConsentStatus } = usePatientConsentStatus(patientId);
  useEffect(() => {
    if (!consentStatus) return;
    const { smsConsentStatus, emailOptOut, emailBounced, marketingConsent } = consentStatus;
    setPatientDraft((prev) =>
      prev.smsConsentStatus === smsConsentStatus &&
      prev.emailOptOut === emailOptOut &&
      prev.emailBounced === emailBounced &&
      prev.marketingConsent === marketingConsent
        ? prev
        : { ...prev, smsConsentStatus, emailOptOut, emailBounced, marketingConsent }
    );
  }, [consentStatus]);
  // "Pošlji soglasje": asks the patient by email (double opt-in) — staff can't
  // grant consent themselves. While the request waits for the patient, the
  // button reads "Soglasje poslano" (a click re-sends the same link).
  async function handleRequestMarketing() {
    setMarketingSaving(true);
    setMarketingError(null);
    const result = await requestMarketingConsent(patientId);
    setMarketingSaving(false);
    if (result.error) setMarketingError(result.error);
    reloadConsentStatus();
  }
  const consentRequestPending = consentStatus?.consentRequestPending ?? false;
  // Health questionnaire (Frame 1) — see useHealthQuestionnaire.ts.
  const healthQuestionnaire = useHealthQuestionnaire(patientId);
  // "Prevzemi" on the patient's own contact corrections — same updatePatient()
  // path as Frame 2's Shrani. An empty birth date is never written (dob is
  // required on the record).
  async function handleApplyQuestionnaireContact(fields: Partial<ContactData>): Promise<{ error?: string }> {
    const { dob, ...rest } = fields;
    const result = await updatePatient(patientId, dob ? { ...rest, dob } : rest);
    if ('error' in result) return { error: result.error };
    setPatientDraft(result.patient);
    return {};
  }
  // Manual override for SMS reminder consent — a deliberate compliance
  // action (patient asked by phone to stop, or staff re-sending an opt-in
  // request), independent of the Uredi/Shrani edit toggle above; see
  // usePatients.ts's own setSmsConsentStatus() comment for why this isn't
  // just another updatePatient() field.
  const [smsConsentSaving, setSmsConsentSaving] = useState(false);
  async function handleSetSmsConsent(status: PatientListItem['smsConsentStatus']) {
    setSmsConsentSaving(true);
    const result = await setSmsConsentStatus(patientId, status);
    setSmsConsentSaving(false);
    if (!('error' in result)) {
      setPatientDraft(result.patient);
    }
  }
  // Manual override for email opt-out — same shape as the SMS override
  // above, but a plain boolean flip (migration 016_add_email_notifications.sql
  // uses opt-out, not SMS's 4-state opt-in) — see usePatients.ts's own
  // setEmailOptOut() comment.
  const [emailOptOutSaving, setEmailOptOutSaving] = useState(false);
  async function handleSetEmailOptOut(optOut: boolean) {
    setEmailOptOutSaving(true);
    const result = await setEmailOptOut(patientId, optOut);
    setEmailOptOutSaving(false);
    if (!('error' in result)) {
      setPatientDraft(result.patient);
    }
  }
  // Notes: its own submit flow, independent of the Edit toggle above —
  // still local-only (no patient-level notes-log table exists yet, same
  // gap the mockup's own version had — see the plan history for this
  // port). Starts empty every session; nothing here persists across a
  // reload, unlike every other field on this card.
  const [noteDraft, setNoteDraft] = useState('');
  const [noteLog, setNoteLog] = useState<{ date: string; text: string }[]>([]);
  function handleSubmitNote() {
    const text = noteDraft.trim();
    if (!text) return;
    setNoteLog((prev) => [{ date: new Date().toLocaleDateString('sl-SI'), text }, ...prev]);
    setNoteDraft('');
  }

  // ---- Frame 3 placeholder local state — copied verbatim from
  // PatientPageMockup.tsx, per Gregor's explicit choice to keep this
  // section fabricated (no real imaging/messaging backend).
  const [questionnaireOpen, setQuestionnaireOpen] = useState(false);
  const [infoTab, setInfoTab] = useState<'rentgeni' | 'fotografije' | 'sporocila' | 'soglasja' | 'predracuni' | 'laboratorij'>(initialLabOrderId ? 'laboratorij' : 'rentgeni');
  const [messageFilter, setMessageFilter] = useState<'all' | MessageChannel>('all');
  const [openEmail, setOpenEmail] = useState<PatientMessage | null>(null);
  const patientImages = usePatientImages(patientId);
  const patientMessages = usePatientMessages(patientId, patientDraft.phone ?? null, infoTab === 'sporocila');
  
  // ---- Frame 5: this patient's invoices — drafts to finish, and issued
  // bank-transfer invoices not yet paid (cash/card are paid on the spot).
  const { invoices: patientInvoices, createDraft } = useInvoiceList(patientId);
  const draftInvoices = patientInvoices.filter((inv) => inv.status === 'draft');
  const unpaidInvoices = patientInvoices.filter((inv) => invoiceState(inv) === 'unpaid');
  const totalUnpaid = unpaidInvoices.reduce((sum, inv) => sum + inv.totalEur, 0);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);

  // ---- Frame 5: every upcoming appointment (supabase/migrations/
  // 013_add_appointments.sql), each with "Prestavi"; one modal handles both
  // "Naroči nov termin" (editingAppointment null) and editing a listed one.
  const { appointments: upcomingAppointments, scheduleAppointment } = useUpcomingAppointments(patientId);
  const nextAppointment = upcomingAppointments[0] ?? null;
  const [editingAppointment, setEditingAppointment] = useState<Appointment | null>(null);
  // Saved as "Ni se zglasil/-a" → offer the invoice for the missed visit (migration 104).
  const [noShowTarget, setNoShowTarget] = useState<NoShowTarget | null>(null);
  const [appointmentModalOpen, setAppointmentModalOpen] = useState(false);
  const [appointmentModalError, setAppointmentModalError] = useState<string | null>(null);
  const [appointmentModalSaving, setAppointmentModalSaving] = useState(false);
  const [appointmentDate, setAppointmentDate] = useState('');
  const [appointmentTime, setAppointmentTime] = useState('09:00');
  const [appointmentDuration, setAppointmentDuration] = useState(30);
  const [appointmentService, setAppointmentService] = useState('');
  const [appointmentStatus, setAppointmentStatus] = useState<AppointmentStatus>('scheduled');
  // Same rules as the calendar's appointment window (Gregor, 2026-11-09):
  // therapist, first free slot for a new appointment, 5-minute times, and
  // the working-hours warning / block (outsideHoursMessage, shared).
  const [appointmentTherapistId, setAppointmentTherapistId] = useState('');
  const [appointmentSlotAuto, setAppointmentSlotAuto] = useState(false);
  const [appointmentRequestConfirmation, setAppointmentRequestConfirmation] = useState(false);
  const { schedules: workingSchedules } = useWorkingHours();
  const { practice: practiceHours, durations: appointmentDurations } = usePracticeHours();
  const bookableTherapists = therapists.filter(
    (t) => (!t.archived && isBookable(t)) || t.id === editingAppointment?.therapistId
  );
  const todayDateIso = toDateIso(new Date());
  const [slotSearchFromIso] = useState(() => new Date(`${toDateIso(new Date())}T00:00:00`).toISOString());
  const appointmentSchedule = appointmentTherapistId ? workingSchedules.get(appointmentTherapistId) : undefined;
  const appointmentNextSlot = useNextFreeSlot(
    appointmentTherapistId || null,
    appointmentDuration,
    slotSearchFromIso,
    appointmentModalOpen && appointmentSlotAuto,
    appointmentSchedule,
    practiceHours
  );
  useEffect(() => {
    if (!appointmentModalOpen || !appointmentSlotAuto || !appointmentNextSlot.slot) return;
    const d = appointmentNextSlot.slot;
    setAppointmentDate(toDateIso(d));
    setAppointmentTime(`${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
  }, [appointmentModalOpen, appointmentSlotAuto, appointmentNextSlot.slot]);
  const appointmentOutsideHours = appointmentModalOpen
    ? outsideHoursMessage({
        date: appointmentDate,
        time: appointmentTime,
        durationMinutes: appointmentDuration,
        cancelled: appointmentStatus === 'cancelled',
        practice: practiceHours,
        therapistName: therapists.find((t) => t.id === appointmentTherapistId)?.name,
        therapistSchedule: appointmentSchedule,
        withTherapist: !!appointmentTherapistId,
      })
    : null;
  // An existing appointment whose time isn't changed can still be edited
  // (e.g. marked "Opravljen") even if it lies outside the hours.
  const appointmentTimeChanged =
    !editingAppointment ||
    new Date(`${appointmentDate}T${appointmentTime}`).getTime() !== new Date(editingAppointment.startsAt).getTime() ||
    appointmentDuration !==
      Math.round((new Date(editingAppointment.endsAt).getTime() - new Date(editingAppointment.startsAt).getTime()) / 60000);
  const appointmentBlocked = practiceHours.blockOutsideHours && appointmentOutsideHours != null && appointmentTimeChanged;

  /** The patient's own therapist, if they can be booked. */
  function ownBookableTherapistId(): string {
    const own = therapists.find((t) => t.id === patientDraft.assignedTherapistId);
    return own && !own.archived && isBookable(own) ? own.id : '';
  }

  function openAppointmentModal(appointment: Appointment | null) {
    setEditingAppointment(appointment);
    setAppointmentRequestConfirmation(false);
    if (appointment) {
      const starts = new Date(appointment.startsAt);
      setAppointmentDate(
        `${starts.getFullYear()}-${String(starts.getMonth() + 1).padStart(2, '0')}-${String(starts.getDate()).padStart(2, '0')}`
      );
      setAppointmentTime(`${String(starts.getHours()).padStart(2, '0')}:${String(starts.getMinutes()).padStart(2, '0')}`);
      setAppointmentDuration(Math.round((new Date(appointment.endsAt).getTime() - starts.getTime()) / 60000));
      setAppointmentService(appointment.service ?? '');
      setAppointmentStatus(appointment.status);
      setAppointmentTherapistId(appointment.therapistId ?? ownBookableTherapistId());
      setAppointmentSlotAuto(false);
    } else {
      const today = new Date();
      setAppointmentDate(
        `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
      );
      setAppointmentTime('09:00');
      setAppointmentDuration(30);
      setAppointmentService('');
      setAppointmentStatus('scheduled');
      setAppointmentTherapistId(ownBookableTherapistId());
      // A new appointment starts on the first free slot, like the calendar.
      setAppointmentSlotAuto(true);
    }
    setAppointmentModalError(null);
    setAppointmentModalOpen(true);
  }

  async function handleSaveAppointment() {
    if (appointmentBlocked) return;
    if (!editingAppointment && new Date(`${appointmentDate}T${appointmentTime}`).getTime() < Date.now()) {
      setAppointmentModalError('Ni mogoče ustvariti termina v preteklosti.');
      return;
    }
    setAppointmentModalSaving(true);
    setAppointmentModalError(null);
    const startsAt = new Date(`${appointmentDate}T${appointmentTime}`).toISOString();
    const endsAt = new Date(new Date(`${appointmentDate}T${appointmentTime}`).getTime() + appointmentDuration * 60000).toISOString();
    const result = await scheduleAppointment(
      {
        startsAt,
        endsAt,
        // '' clears the service (the field is shown and editable here).
        service: appointmentService.trim(),
        status: appointmentStatus,
        therapistId: appointmentTherapistId || null,
        requestConfirmation: appointmentRequestConfirmation,
      },
      editingAppointment?.id ?? null
    );
    if ('error' in result) {
      setAppointmentModalSaving(false);
      setAppointmentModalError(result.error);
      return;
    }
    // Like the calendar: a patient without a therapist gets this one.
    const chosen = therapists.find((t) => t.id === appointmentTherapistId);
    if (chosen && !patientDraft.assignedTherapistId) {
      const assigned = await updatePatient(patientId, { assignedTherapistId: chosen.id, assignedDentist: chosen.name });
      if (!('error' in assigned)) {
        setPatientDraft((prev) => ({ ...prev, assignedTherapistId: chosen.id, assignedDentist: chosen.name }));
      }
    }
    setAppointmentModalSaving(false);
    setAppointmentModalOpen(false);
    if (editingAppointment && appointmentStatus === 'no_show' && editingAppointment.status !== 'no_show') {
      setNoShowTarget({ appointmentId: editingAppointment.id, patientId, patientName: patientLabel, startsAt });
    }
  }

  // ---- Frame 8: real cross-tooth visit rollup (usePatientHistory.ts) —
  // replaces PatientPageMockup.tsx's fabricated MOCK_VISIT_HISTORY.
  const patientHistory = usePatientHistory(patientId);
  const patientHistoryEntries = patientHistory.entries;
  // Materials/devices used (MDR traceability, migration 063) — Frame 7's
  // "Materiali" tab; the visit history reloads after each change.
  const patientMaterials = usePatientMaterials(patientId);
  // The practice's MDR switch (Nastavitve → Materiali): off hides the tab.
  const mdrEnabled = useMaterialSettings().settings.mdrEnabled;
  const visitDates = useMemo(
    () => Object.fromEntries(patientHistoryEntries.map((e) => [e.visitId, e.date])),
    [patientHistoryEntries]
  );
  // The teeth selected on the chart, in chart-number order.
  const selectedTeeth = useMemo(
    () => [...new Set(selection.map((t) => t.fdi))].sort((a, b) => Number(a) - Number(b)),
    [selection]
  );
  const withHistoryReload =
    <A extends unknown[]>(fn: (...args: A) => Promise<{ error?: string }>) =>
    async (...args: A) => {
      const result = await fn(...args);
      if (!result.error) patientHistory.reload();
      return result;
    };
  // "Podpiši obisk" (migration 056): which visit the signing window is for.
  const [signingVisitId, setSigningVisitId] = useState<string | null>(null);
  const [signPrepareError, setSignPrepareError] = useState<string | null>(null);
  // Addendum being written under a signed visit in Frame 8.
  const [addendumFor, setAddendumFor] = useState<string | null>(null);
  const [addendumText, setAddendumText] = useState('');
  const [addendumError, setAddendumError] = useState<string | null>(null);
  const [addendumBusy, setAddendumBusy] = useState(false);

  // Signing the visit in progress: save the chart first, so what's signed is
  // what's on screen.
  async function handleSignCurrentVisit() {
    if (!visitId) return;
    setSignPrepareError(null);
    const saved = await flush();
    if (!saved) {
      setSignPrepareError('Karte ni bilo mogoče shraniti — obisk ni podpisan.');
      return;
    }
    patientHistory.reload();
    setSigningVisitId(visitId);
  }

  async function handleSign(targetVisitId: string, note: string) {
    const result = await patientHistory.signVisit(targetVisitId, note);
    // The signed visit is closed; further work goes into a new one.
    if (!result.error && targetVisitId === visitId) startNewVisit();
    return result;
  }

  async function handleAddAddendum(targetVisitId: string) {
    setAddendumBusy(true);
    setAddendumError(null);
    const result = await patientHistory.addAddendum(targetVisitId, addendumText);
    setAddendumBusy(false);
    if (result.error) {
      setAddendumError(result.error);
      return;
    }
    setAddendumFor(null);
    setAddendumText('');
  }

  // Statuses that need to land on the whole tooth (`surfaces.all`) no
  // matter which individual surface was actually clicked to apply them —
  // see hidesSurfaceDetail()/WHOLE_TOOTH_MARKER_STATUSES.
  function redirectsSurfaceEditToWholeTooth(status: ToothStatus): boolean {
    return WHOLE_TOOTH_MARKER_STATUSES.includes(status) || hidesSurfaceDetail(status);
  }

  function handleSurfaceStatusChange(fdi: string, surface: Surface, status: ToothStatus) {
    if (redirectsSurfaceEditToWholeTooth(status)) {
      handleWholeToothStatusChange(fdi, status);
      return;
    }
    setSurfacesByFdi((prev) => ({ ...prev, [fdi]: { ...prev[fdi], [surface]: status } }));
  }

  function handleWholeToothStatusChange(fdi: string, status: ToothStatus) {
    setSurfacesByFdi((prev) => ({ ...prev, [fdi]: { all: status } }));
  }

  function applyStatusToTarget(target: Target, status: ToothStatus) {
    if (target.surface === 'all') handleWholeToothStatusChange(target.fdi, status);
    else handleSurfaceStatusChange(target.fdi, target.surface, status);
  }

  function isTargetSelected(fdi: string, surface: Surface | 'all'): boolean {
    return selection.some((t) => sameTarget(t, { fdi, surface }));
  }

  function isFdiSelected(fdi: string): boolean {
    return selection.some((t) => t.fdi === fdi);
  }

  function handleTargetClick(fdi: string, surface: Surface | 'all', e: MouseEvent) {
    const target: Target = { fdi, surface };
    const extend = e.ctrlKey || e.metaKey || e.shiftKey;
    setSelection((prev) => {
      const idx = prev.findIndex((t) => sameTarget(t, target));
      if (extend) {
        return idx >= 0 ? prev.filter((_, i) => i !== idx) : [...prev, target];
      }
      return [target];
    });
    setFocusedPerioPoint(null);
    setBridgeMessage(null);
  }

  function handleStatusClick(status: ToothStatus) {
    if (selection.length === 0) return;
    if (status === 'bridge_pontic') {
      handleCreateBridge();
      return;
    }
    selection.forEach((target) => applyStatusToTarget(target, status));
  }

  function handleCreateBridge() {
    const fdis = [...new Set(selection.map((t) => t.fdi))];
    if (fdis.length < 2) {
      setBridgeMessage(
        'Za most izberite vsaj dva zoba skupaj — pridržite Ctrl (ali Cmd na Macu) med klikom na drugi zob, da ostane izbran tudi prvi.'
      );
      return;
    }
    const arch = ARCHES.find((a) => fdis.every((fdi) => a.includes(fdi)));
    if (!arch) {
      setBridgeMessage('Izbrani zobje morajo biti v isti čeljusti (zgornji ali spodnji).');
      return;
    }
    const anchors = fdis.filter((fdi) => {
      const status = surfacesByFdi[fdi]?.all;
      return status === 'crown' || status === 'implant';
    });
    if (anchors.length === 0) {
      setBridgeMessage('Izbira mora vsebovati zob, ki že ima prevleko ali implantat — most se pripne nanj.');
      return;
    }
    const anchorTypes = new Set(anchors.map((fdi) => surfacesByFdi[fdi]?.all));
    if (anchorTypes.size > 1) {
      setBridgeMessage('Oba sidra mostu morata biti istega tipa — obe prevleki ali oba implantata, ne kombinacija.');
      return;
    }
    const pontics = fdis.filter((fdi) => !anchors.includes(fdi));
    if (pontics.length === 0) {
      setBridgeMessage('Poleg prevleke/implantata izberite še vsaj en zob, ki naj postane člen mostu.');
      return;
    }
    setBridgeMessage(null);
    setSurfacesByFdi((prev) => {
      const next = { ...prev };
      for (const fdi of pontics) next[fdi] = { all: 'bridge_pontic' };
      return next;
    });
    const groupId = `bridge-${fdis.slice().sort().join('_')}-${Date.now()}`;
    setBridgeGroupByFdi((prev) => {
      const next = { ...prev };
      for (const fdi of fdis) next[fdi] = groupId;
      return next;
    });
  }

  function handleClearSelection() {
    setSelection([]);
    setBridgeMessage(null);
  }

  function handleTogglePost() {
    const fdis = [...new Set(selection.map((t) => t.fdi))];
    if (fdis.length === 0) return;
    const allHavePost = fdis.every((fdi) => postByFdi[fdi]);
    setPostByFdi((prev) => {
      const next = { ...prev };
      // Off = no key at all (as endo does), so an untouched tooth stays empty.
      for (const fdi of fdis) {
        if (allHavePost) delete next[fdi];
        else next[fdi] = true;
      }
      return next;
    });
  }

  // Milk teeth (migration 062): what stands at each selected position — the
  // milk tooth, the permanent one (it has come through; also positions 6–8
  // once the molars erupt), or nothing yet. Applies to the whole selection;
  // the milk-tooth choice skips positions 6–8, which have none. When every
  // position ends up permanent the dentition is empty again — an adult chart.
  async function handleSetDentition(state: PositionState | null) {
    const positions = [...new Set(selection.map((t) => positionOf(t.fdi)))];
    if (positions.length === 0) {
      setDentitionError('Najprej izberite zob (ali več zob s Ctrl) na karti.');
      return;
    }
    const applicable = state === 'deciduous' ? positions.filter((p) => deciduousAt(p)) : positions;
    if (applicable.length === 0) {
      setDentitionError('Na mestih 6–8 ni mlečnih zob.');
      return;
    }
    const next = { ...dentition };
    for (const p of applicable) {
      if (state) next[p] = state;
      else delete next[p];
    }
    setDentitionError(null);
    const result = await saveDentition(next);
    if (result.error) {
      setDentitionError(result.error);
      return;
    }
    // Keep the same positions selected, under the number they show now.
    const shown = (position: string) => (next[position] === 'deciduous' ? deciduousAt(position) ?? position : position);
    setSelection((prev) => prev.map((t) => ({ ...t, fdi: shown(positionOf(t.fdi)) })));
    if (selectedFdi) setSelectedFdi(shown(positionOf(selectedFdi)));
  }

  function handleSetEndoStage(stage: EndoStage) {
    const fdis = [...new Set(selection.map((t) => t.fdi))];
    if (fdis.length === 0) return;
    const allHaveStage = fdis.every((fdi) => endoByFdi[fdi] === stage);
    setEndoByFdi((prev) => {
      const next = { ...prev };
      for (const fdi of fdis) {
        if (allHaveStage) delete next[fdi];
        else next[fdi] = stage;
      }
      return next;
    });
  }

  function advancePerioPoint(point: PerioPoint): PerioPoint | null {
    if (point.index < 2) return { ...point, index: (point.index + 1) as 0 | 1 | 2 };
    const row = ARCHES.find((a) => a.includes(point.fdi));
    if (!row) return null;
    // Skip positions with nothing to probe — the same rule the rows use for
    // their own points (PocketDepthRow / PerioGraphRow): a milk tooth or a
    // not-yet-erupted permanent tooth at that position, or an impacted tooth.
    // Otherwise the next digits would be saved to a tooth that isn't drawn.
    const probeable = (fdi: string) =>
      dentition[fdi] == null && !TOOTH_META[fdi]?.deciduous && surfacesByFdi[fdi]?.all !== 'impacted';
    const nextFdi = row.slice(row.indexOf(point.fdi) + 1).find(probeable);
    if (!nextFdi) return null;
    return point.kind === 'pocket' ? { kind: 'pocket', fdi: nextFdi, surface: point.surface, index: 0 } : { kind: 'gum', fdi: nextFdi, index: 0 };
  }

  const toggleBleeding = useCallback(
    (point: Extract<PerioPoint, { kind: 'pocket' }>) => {
      const setter = point.surface === 'buccal' ? setBleedingBuccalByFdi : setBleedingLingualByFdi;
      setter((prev) => {
        const cur = prev[point.fdi] ?? [false, false, false];
        const next = [...cur] as BleedingPoints;
        next[point.index] = !next[point.index];
        return { ...prev, [point.fdi]: next };
      });
    },
    [setBleedingBuccalByFdi, setBleedingLingualByFdi]
  );

  const toggleGumSign = useCallback(
    (point: Extract<PerioPoint, { kind: 'gum' }>) => {
      setGumMarginByFdi((prev) => {
        const cur = prev[point.fdi];
        if (cur == null || cur[point.index] == null) return prev;
        const next = [...cur] as GumMargin;
        next[point.index] = -(next[point.index] as number);
        return { ...prev, [point.fdi]: next };
      });
    },
    [setGumMarginByFdi]
  );

  function handlePerioPointClick(point: PerioPoint) {
    setSelection([]);
    if (samePerioPoint(focusedPerioPoint, point)) {
      if (point.kind === 'pocket') toggleBleeding(point);
      else toggleGumSign(point);
      return;
    }
    setFocusedPerioPoint(point);
  }

  const applyPerioDigit = useCallback(
    (point: PerioPoint, digit: number, shiftHeld: boolean) => {
      if (point.kind === 'pocket') {
        const setter = point.surface === 'buccal' ? setPocketsBuccalByFdi : setPocketsLingualByFdi;
        setter((prev) => {
          const cur = prev[point.fdi] ?? [null, null, null];
          const next = [...cur] as PocketDepths;
          next[point.index] = digit;
          return { ...prev, [point.fdi]: next };
        });
        if (shiftHeld) toggleBleeding(point);
      } else {
        setGumMarginByFdi((prev) => {
          const cur = prev[point.fdi] ?? [null, null, null];
          const priorValue = cur[point.index];
          const priorSign = priorValue != null && priorValue > 0 ? 1 : -1;
          const next = [...cur] as GumMargin;
          next[point.index] = priorSign * digit;
          return { ...prev, [point.fdi]: next };
        });
        if (shiftHeld) toggleGumSign(point);
      }
    },
    [setPocketsBuccalByFdi, setPocketsLingualByFdi, toggleBleeding, setGumMarginByFdi, toggleGumSign]
  );

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT') return;
      if (e.key === 'Escape') {
        setSelection([]);
        setFocusedPerioPoint(null);
        setBridgeMessage(null);
        return;
      }
      // With Shift held, e.key is the shifted character ('#', '"' …), so the
      // digit is read from the physical key (e.code) for Shift+digit.
      const codeDigit = /^(?:Digit|Numpad)([0-9])$/.exec(e.code)?.[1];
      const digit = /^[0-9]$/.test(e.key) ? e.key : e.shiftKey ? codeDigit : undefined;
      if (focusedPerioPoint && digit != null && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        applyPerioDigit(focusedPerioPoint, Number(digit), e.shiftKey);
        setFocusedPerioPoint(advancePerioPoint(focusedPerioPoint));
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [focusedPerioPoint, applyPerioDigit, dentition, surfacesByFdi]);

  useEffect(() => {
    const timer = setTimeout(() => {
      flush();
    }, 30000);
    return () => clearTimeout(timer);
  }, [
    surfacesByFdi,
    postByFdi,
    endoByFdi,
    pocketsBuccalByFdi,
    pocketsLingualByFdi,
    gumMarginByFdi,
    bleedingBuccalByFdi,
    bleedingLingualByFdi,
    notesByFdi,
    bridgeGroupByFdi,
    flush,
  ]);

  useEffect(() => {
    const timer = setTimeout(
      async () => {
        // A closed visit is never written to again, so once the safety net
        // closes it the page moves on to a fresh visit — later edits land
        // there, not in the closed one (code review 2026-12-08). An empty
        // visit is left open (see closeVisitIfUsed).
        if (!(await flush())) return;
        if (await closeVisitIfUsed()) startNewVisit();
      },
      30 * 60 * 1000
    );
    return () => clearTimeout(timer);
  }, [
    surfacesByFdi,
    postByFdi,
    endoByFdi,
    pocketsBuccalByFdi,
    pocketsLingualByFdi,
    gumMarginByFdi,
    bleedingBuccalByFdi,
    bleedingLingualByFdi,
    notesByFdi,
    bridgeGroupByFdi,
    flush,
    closeVisitIfUsed,
    startNewVisit,
  ]);

  // Leaving the patient (back, menu, sign-out) saves first; if that fails
  // (no connection) the page stays and asks, instead of dropping the unsaved
  // chart edits and closing the visit (code review 2026-12-08).
  const [leaveUnsaved, setLeaveUnsaved] = useState<(() => void) | null>(null);
  async function leaveChart(then: () => void) {
    if (!(await flush())) {
      setLeaveUnsaved(() => then);
      return;
    }
    await closeVisit();
    then();
  }
  function handleBackClick() {
    void leaveChart(onBack);
  }
  // Leaving for the invoice editor: save the chart first, but keep the visit
  // open — coming back resumes it.
  async function openInvoice(invoiceId: string) {
    await flush();
    onOpenInvoice(invoiceId);
  }
  async function handleNewInvoice() {
    setInvoiceError(null);
    const emptyDraft = draftInvoices.find((inv) => inv.totalEur === 0);
    if (emptyDraft) {
      await openInvoice(emptyDraft.id);
      return;
    }
    // Both dates in Ljubljana time: startsAt is a UTC timestamp, so its first
    // ten characters are the UTC date (code review 2026-12-08).
    const ljubljanaDate = (d: Date) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Ljubljana' });
    const today = ljubljanaDate(new Date());
    const appointmentId = nextAppointment && ljubljanaDate(new Date(nextAppointment.startsAt)) === today ? nextAppointment.id : null;
    const result = await createDraft(patientId, appointmentId);
    if (result.error || !result.id) {
      setInvoiceError(result.error ?? 'Računa ni bilo mogoče ustvariti.');
      return;
    }
    await openInvoice(result.id);
  }
  function handleSignOutClick() {
    void leaveChart(onSignOut);
  }

  if (visitLoading || loading) {
    return <p className="p-6 text-sm text-[var(--ink-soft,#45524f)]">Nalaganje…</p>;
  }
  if (visitError) {
    return <p className="p-6 text-sm text-[var(--danger,#b3261e)]">Napaka pri odpiranju obiska: {visitError}</p>;
  }
  if (loadError) {
    return <p className="p-6 text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {loadError}</p>;
  }

  // ---- Shared frame content, rendered at two different responsive
  // positions below 1400px vs. >=1400px — same sharing pattern
  // PatientPageMockup.tsx established (appointmentCardContent/
  // visitHistoryContent/rentgeniCardContent), so each frame's actual
  // markup exists once, not as two independently-maintained copies.
  const appointmentCardContent = (
    <>
      <h2 className="mb-3 text-lg font-bold text-[var(--ink,#1c2624)]">Podrobnosti termina</h2>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
          <button
            type="button"
            onClick={() => openAppointmentModal(null)}
            className="w-fit rounded-full bg-[var(--accent,#2e6e62)] px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90"
          >
            Naroči nov termin
          </button>
          {upcomingAppointments.length === 0 ? (
            <span className={`w-fit rounded-full px-4 py-1.5 text-sm font-semibold ${NI_TERMINA_META.pillClass}`}>{NI_TERMINA_META.label}</span>
          ) : (
            <ul className="flex max-h-56 w-full flex-col gap-1.5 overflow-y-auto pr-1">
              {upcomingAppointments.map((a) => {
                const therapist = therapists.find((t) => t.id === a.therapistId);
                return (
                  <li key={a.id} className="rounded border border-[var(--line,#ccd6d4)] px-2.5 py-1.5 text-sm text-[var(--ink,#1c2624)]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold">
                        {formatSlovenianDate(toDateIso(new Date(a.startsAt)))} ob{' '}
                        {new Date(a.startsAt).toLocaleTimeString('sl-SI', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      <span className={`flex-none rounded-full px-2 py-0.5 text-[11px] font-semibold ${APPOINTMENT_STATUS_META[a.status].pillClass}`}>
                        {APPOINTMENT_STATUS_META[a.status].label}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-xs text-[var(--ink-soft,#45524f)]">
                      <span className="truncate">
                        {[a.service, therapist?.name, a.source === 'online' ? 'spletno' : null].filter(Boolean).join(' · ') || '—'}
                      </span>
                      <button
                        type="button"
                        onClick={() => openAppointmentModal(a)}
                        className="flex-none font-semibold text-[var(--accent,#2e6e62)] hover:underline"
                      >
                        Prestavi
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex w-[150px] flex-none flex-col gap-1.5">
          <button
            type="button"
            onClick={handleNewInvoice}
            className="w-fit rounded-full bg-[var(--accent,#2e6e62)] px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90"
          >
            Nov račun
          </button>
          {invoiceError && <span className="text-xs text-[var(--danger,#b3261e)]">{invoiceError}</span>}
          {draftInvoices.length > 0 && (
            <ul className="flex flex-col gap-1">
              {draftInvoices.map((inv) => (
                <li key={inv.id}>
                  <button
                    type="button"
                    onClick={() => openInvoice(inv.id)}
                    className="w-full rounded border border-dashed border-[#9CA3AF] px-2 py-1 text-left text-xs text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]"
                  >
                    <div className="font-medium">Osnutek</div>
                    <div className="text-[var(--muted,#6f7c79)]">{formatEur(inv.totalEur)}</div>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {unpaidInvoices.length > 0 ? (
            <>
              <span className="w-fit rounded-full bg-[#e0231c] px-3 py-1 text-xs font-semibold text-white">
                {unpaidInvoices.length === 1 ? 'Neplačan račun' : 'Neplačani računi'}
              </span>
              <ul className="flex flex-col gap-1">
                {unpaidInvoices.map((inv) => (
                  <li key={inv.id}>
                    <button
                      type="button"
                      onClick={() => openInvoice(inv.id)}
                      className="w-full rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-left text-xs text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]"
                    >
                      <div className="font-medium">{inv.number}</div>
                      <div className="text-[var(--muted,#6f7c79)]">
                        {inv.dueDate ? `rok ${formatDate(inv.dueDate)} · ` : ''}
                        {formatEur(inv.totalEur)}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
              <span className="mt-1 text-xs font-semibold text-[var(--ink,#1c2624)]">
                Skupaj: {formatEur(totalUnpaid)}
              </span>
            </>
          ) : (
            patientInvoices.some((inv) => inv.status === 'issued') && (
              <span className="w-fit rounded-full bg-[#4CAF50] px-3 py-1 text-xs font-medium text-white">
                Računi plačani
              </span>
            )
          )}
        </div>
      </div>
    </>
  );

  // Frame 8 — real cross-tooth rollup (usePatientHistory above).
  const visitHistoryContent = (
    <>
      <h2 className="mb-3 flex-none text-xl font-bold text-[var(--ink,#1c2624)]">Pretekli termini in storitve</h2>
      <ul className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {patientHistoryEntries.length === 0 && (
          <li className="text-sm italic text-[var(--muted,#6f7c79)]">Za tega pacienta še ni zabeležene zgodovine.</li>
        )}
        {patientHistoryEntries.map((visit) => (
          <li key={visit.visitId} className="flex-none rounded-md bg-[#e7e7e7] p-3">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-mono text-xs text-[var(--muted,#6f7c79)]">{formatSlovenianDate(visit.date)}</span>
              <VisitSignatureStatus
                visit={visit}
                isCurrent={visit.visitId === visitId}
                onSign={() => setSigningVisitId(visit.visitId)}
              />
            </div>
            {visit.items.length + visit.materials.length > 0 && (
              <ul className="mt-1 flex flex-col gap-0.5 text-sm text-[var(--ink,#1c2624)]">
                {[...visit.items, ...visit.materials].map((item, j) => (
                  <li key={j}>• {item}</li>
                ))}
              </ul>
            )}
            {visit.note && <p className="mt-1.5 whitespace-pre-wrap text-sm text-[var(--ink,#1c2624)]">{visit.note}</p>}
            {visit.addenda.map((addendum) => (
              <div key={addendum.id} className="mt-1.5 border-l-2 border-[#b26a00] pl-2 text-sm text-[var(--ink,#1c2624)]">
                <span className="block text-xs text-[var(--muted,#6f7c79)]">
                  Dopolnilo · {addendum.createdByName ?? '—'} · {formatSlovenianDateTime(addendum.createdAt)}
                </span>
                <span className="whitespace-pre-wrap">{addendum.body}</span>
              </div>
            ))}
            {visit.signedAt &&
              (addendumFor === visit.visitId ? (
                <div className="mt-2 flex flex-col gap-1.5">
                  <textarea
                    value={addendumText}
                    onChange={(e) => setAddendumText(e.target.value)}
                    rows={3}
                    autoFocus
                    placeholder="Dopolnilo k podpisanemu obisku …"
                    className="w-full rounded border border-[var(--line,#ccd6d4)] bg-white px-2 py-1.5 text-sm text-[var(--ink,#1c2624)]"
                  />
                  {addendumError && <span className="text-xs text-[var(--danger,#b3261e)]">{addendumError}</span>}
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleAddAddendum(visit.visitId)}
                      disabled={addendumBusy || !addendumText.trim()}
                      className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                    >
                      {addendumBusy ? 'Shranjujem …' : 'Dodaj dopolnilo'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setAddendumFor(null)}
                      disabled={addendumBusy}
                      className="rounded border border-[var(--line,#ccd6d4)] bg-white px-3 py-1 text-xs text-[var(--ink,#1c2624)]"
                    >
                      Prekliči
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setAddendumFor(visit.visitId);
                    setAddendumText('');
                    setAddendumError(null);
                  }}
                  className="mt-1.5 text-xs font-semibold text-[var(--accent,#2e6e62)] hover:underline"
                >
                  + Dopolnilo
                </button>
              ))}
          </li>
        ))}
      </ul>
    </>
  );

  const rentgeniCardContent = (
    <>
      <div className="mb-3 flex flex-none items-center justify-between border-b border-[var(--line,#ccd6d4)]">
        <div className="flex flex-wrap gap-x-1">
          {(
            [
              ['rentgeni', 'Rentgeni'],
              ['fotografije', 'Fotografije'],
              ['sporocila', 'Sporočila'],
              ['soglasja', 'Soglasja'],
              ['predracuni', 'Predračuni'],
              ['laboratorij', 'Laboratorij'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setInfoTab(key);
                // Fresh on every visit to the tab — a questionnaire or
                // invoice may have been emailed since the page opened.
                if (key === 'sporocila') patientMessages.reload();
              }}
              className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${
                infoTab === key
                  ? 'border-[var(--accent,#2e6e62)] text-[var(--accent,#2e6e62)]'
                  : 'border-transparent text-[var(--ink-soft,#45524f)]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {(infoTab === 'rentgeni' || infoTab === 'fotografije') && (
        <PatientImagesPanel
          key={infoTab}
          kind={infoTab === 'rentgeni' ? 'xray' : 'photo'}
          patientId={patientId}
          patientName={`${patientDraft.firstName} ${patientDraft.lastName}`.trim()}
          api={patientImages}
          selectedTeeth={[...new Set(selection.map((t) => t.fdi))]}
        />
      )}
      {infoTab === 'predracuni' && (
        <PatientPlansPanel
          patientId={patientId}
          onOpenPlan={setOpenPlanId}
        />
      )}
      {infoTab === 'laboratorij' && <PatientLabOrdersPanel patientId={patientId} onOpenOrder={setOpenLabOrderId} />}
      {infoTab === 'soglasja' && (
        <PatientConsentsPanel
          patientId={patientId}
          patientName={`${patientDraft.firstName} ${patientDraft.lastName}`.trim()}
          patientDob={patientDraft.dob ? formatSlovenianDate(patientDraft.dob) : null}
          patientEmail={patientDraft.email || null}
          practiceName={practiceName ?? ''}
        />
      )}
      {infoTab === 'sporocila' && (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="flex-none">
            <SendMessageBox compact patient={{ ...patientDraft, patientId }} onSent={() => patientMessages.reload()} />
          </div>
          <div className="flex flex-none gap-1">
            {(
              [
                ['all', 'Vse'],
                ['email', 'E-pošta'],
                ['sms', 'SMS'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setMessageFilter(key)}
                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  messageFilter === key
                    ? 'border-[var(--accent,#2e6e62)] bg-[var(--accent,#2e6e62)] text-white'
                    : 'border-[var(--line,#ccd6d4)] text-[var(--ink-soft,#45524f)] hover:border-[var(--accent,#2e6e62)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {patientMessages.error ? (
              <p className="text-sm text-[var(--danger,#b3261e)]">Zgodovine sporočil ni bilo mogoče naložiti: {patientMessages.error}</p>
            ) : patientMessages.loading ? (
              <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
            ) : (
              (() => {
                const shown = patientMessages.messages.filter((m) => messageFilter === 'all' || m.channel === messageFilter);
                if (shown.length === 0) {
                  return <p className="text-sm text-[var(--muted,#6f7c79)]">Pacientu še ni bilo poslano nobeno sporočilo.</p>;
                }
                return (
                  <ul className="flex flex-col gap-2">
                    {shown.map((m) => (
                      <li key={m.id} className="rounded-md bg-[#f1f4f3] p-2.5 text-sm text-[var(--ink,#1c2624)]">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="min-w-0">
                            <span className="mr-1.5 rounded bg-white px-1.5 py-px text-[10px] font-bold uppercase tracking-wide text-[var(--ink-soft,#45524f)]">
                              {m.channel === 'email' ? 'E-pošta' : 'SMS'}
                            </span>
                            <span className="font-semibold">{m.title}</span>
                          </span>
                          <span className="flex-none text-xs text-[var(--muted,#6f7c79)]">{formatMessageTime(m.sentAt)}</span>
                        </div>
                        <div className="mt-1 flex items-baseline justify-between gap-2 text-xs">
                          <span className="min-w-0 truncate text-[var(--muted,#6f7c79)]">{m.recipient}</span>
                          <span className={`flex-none font-semibold ${MESSAGE_TONE_CLASSES[m.tone]}`}>{m.status}</span>
                        </div>
                        {m.note && <p className="mt-1 text-xs text-[var(--ink-soft,#45524f)]">{m.note}</p>}
                        {m.text && !m.html && (
                          <p className="mt-1.5 whitespace-pre-wrap break-words rounded bg-white p-2 text-xs text-[var(--ink,#1c2624)]">{m.text}</p>
                        )}
                        {m.text && m.html && (
                          <button
                            type="button"
                            onClick={() => setOpenEmail(m)}
                            className="mt-1 text-xs font-semibold text-[var(--accent,#2e6e62)] hover:underline"
                          >
                            Prikaži e-pošto
                          </button>
                        )}
                        {!m.text && (
                          <p className="mt-1 text-[11px] italic text-[var(--muted,#6f7c79)]">Besedilo ni shranjeno (poslano pred začetkom arhiviranja).</p>
                        )}
                      </li>
                    ))}
                  </ul>
                );
              })()
            )}
          </div>
        </div>
      )}
    </>
  );

  return (
    <>
      <AppNavShell
        userLabel={practiceName ?? undefined}
        onSignOut={handleSignOutClick}
        onNavigateCalendar={onNavigateCalendar}
        onNavigateEmail={onNavigateEmail}
        onNavigateSettings={onNavigateSettings}
        onNavigateInvoices={onNavigateInvoices}
        onNavigateHome={handleBackClick}
        onNavigateStoritve={handleBackClick}
        activeSubmenu="storitve"
      />
      <style>{PHONE_COMPACT_CSS}</style>
      {leaveUnsaved && (
        <ConfirmDialog
          confirmLabel="Vseeno zapusti"
          onCancel={() => setLeaveUnsaved(null)}
          onConfirm={() => {
            const then = leaveUnsaved;
            setLeaveUnsaved(null);
            // The visit stays open: the changes are lost, nothing else.
            then();
          }}
        >
          Sprememb na karti ni bilo mogoče shraniti (morda ni povezave). Če zapustite pacienta zdaj, se izgubijo. Počakajte, da se povezava
          vrne, in poskusite znova.
        </ConfirmDialog>
      )}
      {openEmail?.text && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setOpenEmail(null)}>
          <div
            role="dialog"
            aria-label={openEmail.title}
            className="flex h-[85vh] w-full max-w-[720px] flex-col rounded-lg bg-white shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-[var(--line,#ccd6d4)] px-5 py-3">
              <div className="min-w-0">
                <div className="font-semibold text-[var(--ink,#1c2624)]">{openEmail.title}</div>
                <div className="text-xs text-[var(--muted,#6f7c79)]">
                  {openEmail.recipient} · {formatMessageTime(openEmail.sentAt)} · {openEmail.status}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpenEmail(null)}
                className="flex-none rounded-full border border-[var(--line,#ccd6d4)] px-3 py-1 text-xs font-semibold text-[var(--ink-soft,#45524f)] hover:border-[var(--accent,#2e6e62)]"
              >
                Zapri
              </button>
            </div>
            {/* The email exactly as sent. Sandboxed without scripts; same-origin
                only so Chrome paints it in-process (see InvoicePreview.tsx). */}
            <iframe title="Poslana e-pošta" sandbox="allow-same-origin" srcDoc={openEmail.text} className="min-h-0 flex-1 rounded-b-lg border-0" />
          </div>
        </div>
      )}
      {voicePanelOpen && (
        <VoicePanel
          listening={voice.listening}
          interim={voice.interim}
          error={voice.error}
          log={voice.log}
          canUndo={voice.canUndo}
          onStart={voice.start}
          onStop={voice.stop}
          onUndo={voice.undo}
          onClose={() => setVoicePanelOpen(false)}
          aliases={voiceAliases.aliases}
          onTeach={async (heard, meaning, phrase) => {
            const result = await voiceAliases.teach(heard, meaning);
            if (result.error || !result.map) return result.error ?? 'Ni shranjeno.';
            voice.reprocess(phrase, result.map);
            return null;
          }}
          onForget={(id) => voiceAliases.forget(id)}
        />
      )}
      {signingVisitId && (
        <SignVisitModal
          key={signingVisitId}
          dateLabel={signingDateLabel(patientHistoryEntries, signingVisitId)}
          items={(() => {
            const entry = patientHistoryEntries.find((e) => e.visitId === signingVisitId);
            return entry ? [...entry.items, ...entry.materials] : [];
          })()}
          itemsLoading={patientHistory.loading}
          initialNote={patientHistoryEntries.find((e) => e.visitId === signingVisitId)?.note ?? ''}
          onSign={(note) => handleSign(signingVisitId, note)}
          onClose={() => setSigningVisitId(null)}
        />
      )}
      {printingChart && (
        <ChartPrintSheet
          practiceName={practiceName}
          patient={{
            name: `${patientDraft.firstName} ${patientDraft.lastName}`.trim(),
            dob: patientDraft.dob,
            healthCardNumber: patientDraft.healthCardNumber,
            internalRecordNumber: patientDraft.internalRecordNumber,
          }}
          chart={{
            surfacesByFdi,
            pocketsBuccal: pocketsBuccalByFdi,
            pocketsLingual: pocketsLingualByFdi,
            gumMargin: gumMarginByFdi,
            bleedingBuccal: bleedingBuccalByFdi,
            bleedingLingual: bleedingLingualByFdi,
            postByFdi,
            endoByFdi,
            bridgeGroupByFdi,
            quadrants: chartQuads,
            uneruptedFdis: unerupted,
          }}
          notesByFdi={notesByFdi}
          labDevices={labDevices.devices.map((d) => ({
            date: localParts(d.fittedAt).date,
            work: d.work.join(', ') || 'Pripomoček po meri',
            teeth: d.teeth,
            lab: `${d.labName ?? '—'} · ${d.number}`,
            materials: d.materials.map((m) => `${m.name} ${m.lot ?? ''}`.trim()).join('; '),
            statement: d.statement ? `podpisal ${d.statement.signerName ?? '—'} (${d.statement.issuerName ?? ''})` : '—',
          }))}
          materials={patientMaterials.usages.map((u) => ({
            date: visitDates[u.visitId] ?? u.createdAt.slice(0, 10),
            name: materialLabel(u),
            code: u.productCode,
            lot: u.lot,
            serial: u.serial,
            expiry: u.expiryDate,
            teeth: u.teeth,
          }))}
          onDone={() => setPrintingChart(false)}
        />
      )}
      <div className="flex w-full flex-col gap-1.5 pb-4 pt-1.5">
        {/* ---- Frame 1: health banner + Vprašalnik — real, from the
            patient's latest submitted health questionnaire (see
            components/questionnaire/HealthQuestionnaire.tsx). Back-link and autosave status are real
            (handleBackClick/saveStatus) — folded into this same row rather
            than a title strip of their own, so this page's total height
            matches the mockup's exactly (an earlier version added a
            separate title/autosave row above this one, which pushed every
            frame below it down ~50px versus the mockup at the same
            viewport — enough to tip a 17" screen into vertical scroll that
            the mockup never had; Gregor caught this by comparing the two
            side by side). */}
        <div className="flex items-center gap-4 px-4">
          <button
            type="button"
            // With a predračun open, back to the patient record itself
            // (the panel saves on closing).
            onClick={sidePanelOpen ? () => setOpenPlanId(null) : handleBackClick}
            className="flex-none text-sm text-[var(--ink-soft,#45524f)] hover:text-[var(--accent,#2e6e62)]"
          >
            {sidePanelOpen ? '← Nazaj na kartoteko' : '← Nazaj na seznam pacientov'}
          </button>
          <button
            type="button"
            onClick={() => {
              setPrintingChart(true);
              void logPatientAccess(patientId, 'print', { document: 'karta' });
            }}
            disabled={printingChart}
            title="Natisni karto (A4)"
            aria-label="Natisni karto"
            className="flex-none rounded p-1 text-[var(--ink-soft,#45524f)] hover:bg-[#eef3f2] hover:text-[var(--accent,#2e6e62)] disabled:opacity-50"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M7 9V3h10v6" />
              <rect x="3" y="9" width="18" height="8" rx="2" />
              <path d="M7 14h10v7H7z" />
            </svg>
          </button>
          <button
            type="button"
            onClick={handleVoiceButton}
            disabled={!voice.supported}
            title={
              !voice.supported
                ? 'Glasovni vnos deluje v brskalnikih Chrome in Edge.'
                : voice.listening
                  ? 'Izklopi glasovni vnos'
                  : 'Glasovni vnos v karto'
            }
            aria-label="Glasovni vnos"
            aria-pressed={voice.listening}
            className={`flex-none rounded p-1 disabled:opacity-40 ${
              voice.listening
                ? 'bg-[#fdecea] text-[#d32f2f]'
                : 'text-[var(--ink-soft,#45524f)] hover:bg-[#eef3f2] hover:text-[var(--accent,#2e6e62)]'
            }`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="9" y="3" width="6" height="11" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0" />
              <path d="M12 18v3" />
            </svg>
          </button>
          <button
            type="button"
            onClick={handleSignCurrentVisit}
            disabled={!visitId}
            title="Zaključi obisk z zapisom in podpisom — po podpisu ga ni več mogoče spreminjati."
            className="flex-none rounded-full border border-[var(--ink,#1c2624)] px-3 py-0.5 text-xs font-semibold text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)] hover:text-[var(--accent,#2e6e62)] disabled:opacity-50"
          >
            Podpiši obisk
          </button>
          {signPrepareError && <span className="flex-none text-xs text-[var(--danger,#b3261e)]">{signPrepareError}</span>}
          <span className="flex-none text-xs text-[var(--muted,#6f7c79)]">
            {saveStatus === 'saving' && 'Shranjujem …'}
            {saveStatus === 'saved' && 'Shranjeno'}
            {saveStatus === 'error' && <span className="text-[var(--danger,#b3261e)]">Napaka pri shranjevanju</span>}
          </span>
          <HealthBanner
            questionnaire={healthQuestionnaire.latestSubmitted}
            pending={healthQuestionnaire.pending}
            hasContactChanges={contactDifferences(healthQuestionnaire.latestSubmitted, patientDraft).length > 0}
            onOpen={() => setQuestionnaireOpen(true)}
            onSend={async () => {
              const result = await healthQuestionnaire.send();
              // The questionnaire email is in the log now — show it at once.
              patientMessages.reload();
              return result;
            }}
          />
        </div>

        {questionnaireOpen && (
          <HealthQuestionnaireModal
            questionnaire={healthQuestionnaire.latestSubmitted}
            pending={healthQuestionnaire.pending}
            patient={patientDraft}
            onClose={() => setQuestionnaireOpen(false)}
            onMarkReviewed={healthQuestionnaire.markReviewed}
            onApplyContact={handleApplyQuestionnaireContact}
            onDismissContact={healthQuestionnaire.markContactHandled}
          />
        )}

        <div
          className={`grid grid-cols-1 items-start gap-3 px-3 sm:grid-cols-2 ${
            sidePanelOpen ? 'min-[1400px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]' : 'min-[1400px]:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)]'
          }`}
        >
          {/* ---- Left column: Frame 2 (patient info, REAL) + Frame 8
              (Pretekli termini, REAL) ---- */}
          <div className={`contents min-[1400px]:order-1 ${sidePanelOpen ? 'min-[1400px]:hidden' : 'min-[1400px]:flex min-[1400px]:flex-col min-[1400px]:gap-3'}`}>
            <div className="order-0 flex flex-col gap-2 rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4 sm:col-span-2 min-[1400px]:col-span-1 min-[1400px]:gap-4">
              <div className="flex items-start justify-between gap-3">
                <h1 className="text-3xl font-bold text-[var(--ink,#1c2624)]">{patientLabel}</h1>
                <button
                  type="button"
                  onClick={() => (editMode ? handleSavePatientInfo() : setEditMode(true))}
                  disabled={savingPatient}
                  className={
                    editMode
                      ? 'flex-none rounded-full bg-[var(--accent,#2e6e62)] px-5 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60'
                      : 'flex-none rounded-full border border-[var(--ink,#1c2624)] px-5 py-1.5 text-sm font-semibold text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)] hover:text-[var(--accent,#2e6e62)]'
                  }
                >
                  {savingPatient ? 'Shranjujem …' : editMode ? 'Shrani' : 'Uredi'}
                </button>
              </div>
              {patientSaveError && <p className="text-xs text-[var(--danger,#b3261e)]">Napaka pri shranjevanju: {patientSaveError}</p>}

              <div className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-4 min-[1400px]:grid-cols-2 min-[1400px]:gap-y-3">
                <div className="flex flex-col gap-1">
                  <span className={VIEW_LABEL_CLASSES}>Spol</span>
                  {editMode ? (
                    <select
                      value={patientDraft.sex ?? ''}
                      onChange={(e) => updatePatientDraft('sex', (e.target.value || null) as PatientListItem['sex'])}
                      className={FIELD_INPUT_CLASSES}
                    >
                      <option value="">Neznano</option>
                      <option value="F">Ženski</option>
                      <option value="M">Moški</option>
                    </select>
                  ) : (
                    <span className={VIEW_VALUE_CLASSES}>{GENDER_LABELS[patientDraft.sex ?? '']}</span>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <span className={VIEW_LABEL_CLASSES}>Izbran terapevt</span>
                  {editMode ? (
                    <select
                      value={patientDraft.assignedTherapistId ?? ''}
                      onChange={(e) => {
                        const t = therapists.find((x) => x.id === e.target.value);
                        setPatientDraft((prev) => ({
                          ...prev,
                          assignedTherapistId: t?.id ?? null,
                          // The name is kept as text too (older app versions show it).
                          assignedDentist: t ? t.name : undefined,
                        }));
                      }}
                      className={FIELD_INPUT_CLASSES}
                    >
                      <option value="">
                        {!patientDraft.assignedTherapistId && patientDraft.assignedDentist ? `${patientDraft.assignedDentist} (ni v ekipi)` : '—'}
                      </option>
                      {therapists
                        .filter((t) => (!t.archived && isBookable(t)) || t.id === patientDraft.assignedTherapistId)
                        .map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                            {t.archived ? ' (arhiviran)' : ''}
                          </option>
                        ))}
                    </select>
                  ) : (
                    <span className={VIEW_VALUE_CLASSES}>{assignedTherapistText}</span>
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className={VIEW_LABEL_CLASSES}>Datum rojstva</span>
                    {!patientDraft.dob && (
                      <span className="rounded-full bg-[#fff4e0] px-2 py-0.5 text-xs font-semibold text-[#8a5a00]">
                        {patient.source === 'online' ? 'Spletno naročilo — dopolnite' : 'Dopolnite'}
                      </span>
                    )}
                  </div>
                  {editMode ? (
                    <input
                      value={patientDraft.dob}
                      onChange={(e) => updatePatientDraft('dob', e.target.value)}
                      placeholder="LLLL-MM-DD"
                      className={FIELD_INPUT_CLASSES}
                    />
                  ) : (
                    <span className={VIEW_VALUE_CLASSES}>{patientDraft.dob ? formatSlovenianDate(patientDraft.dob) : '—'}</span>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <div className="flex items-center gap-2">
                    <span className={VIEW_LABEL_CLASSES}>E-pošta</span>
                    {patientDraft.emailBounced && (
                      <span className="rounded-full bg-[#fdecea] px-2 py-0.5 text-xs font-semibold text-[#b3261e]">
                        Preveri email naslov
                      </span>
                    )}
                  </div>
                  {editMode ? (
                    <input
                      type="email"
                      value={patientDraft.email ?? ''}
                      onChange={(e) => updatePatientDraft('email', e.target.value)}
                      className={FIELD_INPUT_CLASSES}
                    />
                  ) : (
                    <span className={VIEW_VALUE_CLASSES}>{patientDraft.email || '—'}</span>
                  )}
                </div>

                <div className="flex flex-col gap-1">
                  <span className={VIEW_LABEL_CLASSES}>Naslov</span>
                  {editMode ? (
                    <div className="flex flex-col">
                      <input
                        value={patientDraft.address ?? ''}
                        onChange={(e) => updatePatientDraft('address', e.target.value)}
                        className={FIELD_INPUT_CLASSES}
                      />
                      <div className="flex gap-1.5">
                        <input
                          value={patientDraft.postalCode ?? ''}
                          onChange={(e) => updatePatientDraft('postalCode', e.target.value)}
                          inputMode="numeric"
                          placeholder="Poštna št."
                          className={FIELD_INPUT_CLASSES + ' w-20'}
                        />
                        <input
                          value={patientDraft.city ?? ''}
                          onChange={(e) => updatePatientDraft('city', e.target.value)}
                          placeholder="Kraj"
                          className={FIELD_INPUT_CLASSES + ' flex-1'}
                        />
                      </div>
                    </div>
                  ) : (
                    <span className={VIEW_VALUE_CLASSES}>
                      {patientDraft.address || '—'}
                      <br />
                      {patientDraft.postalCode} {patientDraft.city}
                    </span>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <span className={VIEW_LABEL_CLASSES}>Telefonska številka</span>
                  {editMode ? (
                    <div className="ppm-phone-compact w-full shadow-[0_1px_0_0_var(--line,#ccd6d4)]">
                      <PhoneInput defaultCountry="SI" value={patientDraft.phone ?? ''} onChange={(v) => updatePatientDraft('phone', v ?? '')} />
                    </div>
                  ) : (
                    <span className={VIEW_VALUE_CLASSES}>{patientDraft.phone || '—'}</span>
                  )}
                </div>

                {/* SMS-consent indicator — shown on every profile (Gregor's
                    request), greyed "Ni telefona" with no actions until a
                    phone exists, matching the trigger's own condition (no
                    phone, no consent flow at all). Always actionable
                    regardless of the Uredi/Shrani toggle above, since it's a
                    status action, not a draft text edit. */}
                <div className="flex flex-col gap-1">
                  <span className={VIEW_LABEL_CLASSES}>SMS opomniki</span>
                  {!patientDraft.phone ? (
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-[#eef2f1] px-2 py-0.5 text-xs font-semibold text-[var(--muted,#6f7c79)]">Ni telefona</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${SMS_CONSENT_BADGE_CLASSES[patientDraft.smsConsentStatus]}`}
                      >
                        {SMS_CONSENT_LABEL[patientDraft.smsConsentStatus]}
                      </span>
                      {patientDraft.smsConsentStatus === 'granted' ? (
                        <button
                          type="button"
                          disabled={smsConsentSaving}
                          onClick={() => handleSetSmsConsent('declined')}
                          className="text-xs text-[var(--danger,#b3261e)] hover:underline disabled:opacity-60"
                        >
                          Prekliči soglasje
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={smsConsentSaving}
                          onClick={() => handleSetSmsConsent('granted')}
                          className="text-xs text-[var(--accent,#2e6e62)] hover:underline disabled:opacity-60"
                        >
                          Označi kot potrjeno
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Email opt-out indicator — shown on every profile like the
                    SMS badge above, greyed "Ni e-pošte" with no actions until
                    an email is on file. Opt-out model, not SMS's opt-in: an
                    email on file is treated as implied consent, so this only
                    needs 2 states and 1 toggle, not SMS's 4. */}
                <div className="flex flex-col gap-1">
                  <span className={VIEW_LABEL_CLASSES}>E-pošta o terminih in računih</span>
                  {!patientDraft.email ? (
                    <div className="flex items-center gap-2">
                      <span className="rounded-full bg-[#eef2f1] px-2 py-0.5 text-xs font-semibold text-[var(--muted,#6f7c79)]">Ni e-pošte</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                          patientDraft.emailOptOut
                            ? 'bg-[#fdecea] text-[#b3261e]'
                            : 'bg-[#e8f5e9] text-[#2e7d32]'
                        }`}
                      >
                        {patientDraft.emailOptOut ? 'Odjavljen(a)' : 'Aktivno'}
                      </span>
                      {patientDraft.emailOptOut ? (
                        <button
                          type="button"
                          disabled={emailOptOutSaving}
                          onClick={() => handleSetEmailOptOut(false)}
                          className="text-xs text-[var(--accent,#2e6e62)] hover:underline disabled:opacity-60"
                        >
                          Ponovno omogoči
                        </button>
                      ) : (
                        <button
                          type="button"
                          disabled={emailOptOutSaving}
                          onClick={() => handleSetEmailOptOut(true)}
                          className="text-xs text-[var(--danger,#b3261e)] hover:underline disabled:opacity-60"
                        >
                          Odjavi
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Marketing consent — opt-in only from the patient's own
                    health questionnaire, so the only staff action is
                    withdrawing it on request. */}
                <div className="flex flex-col gap-1">
                  <span className={VIEW_LABEL_CLASSES}>Marketing (novice, promocije)</span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                        patientDraft.marketingConsent ? 'bg-[#e8f5e9] text-[#2e7d32]' : 'bg-[#eef2f1] text-[var(--muted,#6f7c79)]'
                      }`}
                    >
                      {patientDraft.marketingConsent ? 'Soglaša' : 'Ni soglasja'}
                    </span>
                    {patientDraft.marketingConsent && (
                      <button
                        type="button"
                        disabled={marketingSaving}
                        onClick={handleWithdrawMarketing}
                        className="text-xs text-[var(--danger,#b3261e)] hover:underline disabled:opacity-60"
                      >
                        {marketingSaving ? 'Preklicujem …' : 'Prekliči soglasje'}
                      </button>
                    )}
                    {!patientDraft.marketingConsent && patientDraft.email && !patientDraft.emailOptOut && (
                      <button
                        type="button"
                        disabled={marketingSaving}
                        onClick={handleRequestMarketing}
                        title={
                          consentRequestPending
                            ? `Čaka na potrditev pacienta (${patientDraft.email}). Klik pošlje povezavo znova.`
                            : `Pošlje prošnjo za soglasje na ${patientDraft.email}.`
                        }
                        className={`text-xs hover:underline disabled:opacity-60 ${
                          consentRequestPending ? 'text-[var(--muted,#6f7c79)]' : 'text-[var(--accent,#2e6e62)]'
                        }`}
                      >
                        {marketingSaving ? 'Pošiljam …' : consentRequestPending ? 'Soglasje poslano' : 'Pošlji soglasje'}
                      </button>
                    )}
                  </div>
                  {marketingError && <span className="text-xs text-[var(--danger,#b3261e)]">{marketingError}</span>}
                </div>

                <div className="flex flex-col gap-1">
                  <span className={VIEW_LABEL_CLASSES}>Št. ZZZS</span>
                  {editMode ? (
                    <input
                      value={patientDraft.healthCardNumber ?? ''}
                      onChange={(e) => updatePatientDraft('healthCardNumber', e.target.value)}
                      inputMode="numeric"
                      className={FIELD_INPUT_CLASSES}
                    />
                  ) : (
                    <span className={VIEW_VALUE_CLASSES}>{patientDraft.healthCardNumber || '—'}</span>
                  )}
                </div>
                <div className="flex flex-col gap-1">
                  <span className={VIEW_LABEL_CLASSES}>Št. interne evidence</span>
                  {editMode ? (
                    <input
                      value={patientDraft.internalRecordNumber ?? ''}
                      onChange={(e) => updatePatientDraft('internalRecordNumber', e.target.value)}
                      className={FIELD_INPUT_CLASSES}
                    />
                  ) : (
                    <span className={VIEW_VALUE_CLASSES}>{patientDraft.internalRecordNumber || '—'}</span>
                  )}
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <span className={VIEW_LABEL_CLASSES}>Opombe</span>
                <div className="flex items-stretch gap-2 min-[1400px]:relative min-[1400px]:block">
                  <textarea
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    placeholder="Dodaj opombo o pacientu…"
                    rows={4}
                    className="h-10 w-full resize-none rounded-xl border-none bg-[#d2d0ca] px-3 py-2 text-[var(--ink,#1c2624)] placeholder:text-[var(--ink,#1c2624)]/50 min-[1400px]:h-auto min-[1400px]:pb-12"
                  />
                  <button
                    type="button"
                    onClick={handleSubmitNote}
                    disabled={!noteDraft.trim()}
                    className="flex-none self-center rounded-full bg-[#1800ad] px-5 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40 min-[1400px]:absolute min-[1400px]:bottom-3 min-[1400px]:right-3 min-[1400px]:self-auto"
                  >
                    Shrani
                  </button>
                </div>
                {noteLog.length > 0 && (
                  <ul className="mt-2 flex flex-col gap-1.5 border-t border-[var(--line,#ccd6d4)] pt-2">
                    {noteLog.map((entry, i) => (
                      <li key={i} className="flex gap-3 text-sm text-[var(--ink,#1c2624)]">
                        <span className="w-20 flex-none font-mono text-xs text-[var(--muted,#6f7c79)]">{entry.date}</span>
                        <span>{entry.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="hidden h-[271px] flex-col rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4 min-[1400px]:flex">
              {visitHistoryContent}
            </div>
          </div>

          {/* ---- Middle column: chart + StatusToolbar + Legenda/Storitve po zobeh — REAL ---- */}
          <div className="order-1 flex flex-col gap-1.5 sm:col-span-2 sm:flex-row sm:items-start sm:gap-3 min-[1400px]:order-2 min-[1400px]:col-span-1 min-[1400px]:flex-col min-[1400px]:gap-1.5">
            <div className="flex flex-col gap-3 sm:flex-none min-[1400px]:contents">
              <div className="mx-auto w-full max-[1399px]:max-w-[990px] sm:mx-0 sm:flex-none">
                <DentalChart
                  quadrants={chartQuads}
                  uneruptedFdis={unerupted}
                  instructionText={
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {chartIsEmpty && (
                          // A new patient's first chart: adult or child
                          // dentition (Gregor) — offered until something is
                          // entered on the chart.
                          <label className="flex items-center gap-1.5">
                            Zobovje
                            <select
                              value={hasChildDentition(dentition) ? 'child' : 'adult'}
                              onChange={async (e) => {
                                setDentitionError(null);
                                const result = await saveDentition(e.target.value === 'child' ? childDentition() : {});
                                if (result.error) setDentitionError(result.error);
                              }}
                              className="rounded border border-[var(--line,#ccd6d4)] bg-white px-1.5 py-0.5 text-xs text-[var(--ink,#1c2624)]"
                            >
                              <option value="adult">Stalno</option>
                              <option value="child">Mlečno</option>
                            </select>
                          </label>
                        )}
                        <span>{selectedFdi ? `Izbran zob: ${selectedFdi}` : 'Kliknite na zob za izbiro in urejanje statusa/storitev spodaj.'}</span>
                        {selectedFdi && hasChildDentition(dentition) && (
                          <DentitionSwitch
                            position={positionOf(selectedFdi)}
                            state={dentition[positionOf(selectedFdi)] ?? null}
                            onChange={async (state) => {
                              const position = positionOf(selectedFdi);
                              const next = { ...dentition };
                              if (state) next[position] = state;
                              else delete next[position];
                              setDentitionError(null);
                              const result = await saveDentition(next);
                              if (result.error) setDentitionError(result.error);
                              else setSelectedFdi(state === 'deciduous' ? deciduousAt(position) ?? position : position);
                            }}
                          />
                        )}
                        {dentitionError && <span className="text-[var(--danger,#b3261e)]">{dentitionError}</span>}
                      </span>
                      <span>Za vnos globine žepka ali umika dlesni kliknite eno od točk ob zobeh.</span>
                    </div>
                  }
                  surfacesByFdi={surfacesByFdi}
                  pocketsBuccal={pocketsBuccalByFdi}
                  pocketsLingual={pocketsLingualByFdi}
                  gumMargin={gumMarginByFdi}
                  bleedingBuccal={bleedingBuccalByFdi}
                  bleedingLingual={bleedingLingualByFdi}
                  postByFdi={postByFdi}
                  endoByFdi={endoByFdi}
                  bridgeGroupByFdi={bridgeGroupByFdi}
                  onSelect={setSelectedFdi}
                  onTargetClick={handleTargetClick}
                  isTargetSelected={isTargetSelected}
                  isFdiSelected={isFdiSelected}
                  onPerioPointClick={handlePerioPointClick}
                  focusedPerioPoint={focusedPerioPoint}
                  hideArchLabels
                  compact
                  fitWidth
                />
              </div>

              <div className={`hidden flex-col gap-3 sm:flex-row sm:items-start sm:gap-3 min-[1400px]:hidden ${sidePanelOpen ? '' : 'sm:flex'}`}>
                <div className="flex flex-col gap-3 sm:min-w-0 sm:flex-1">
                  <div className="rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4">{appointmentCardContent}</div>
                  <div className="flex h-[271px] flex-col rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4">{visitHistoryContent}</div>
                </div>
                <div className="flex h-[589px] flex-col rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4 sm:min-w-0 sm:flex-1">
                  {rentgeniCardContent}
                </div>
              </div>
            </div>

            <div className="flex flex-col rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4 sm:min-w-0 sm:flex-1 min-[1400px]:flex-none min-[1400px]:w-full">
              <div className="mb-3 flex flex-none flex-col items-stretch gap-2 border-b border-[var(--line,#ccd6d4)] min-[1400px]:flex-row min-[1400px]:items-center min-[1400px]:justify-between min-[1400px]:gap-3">
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setActiveTab('legenda')}
                    className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${
                      activeTab === 'legenda' ? 'border-[var(--accent,#2e6e62)] text-[var(--accent,#2e6e62)]' : 'border-transparent text-[var(--ink-soft,#45524f)]'
                    }`}
                  >
                    Legenda
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('storitve')}
                    className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${
                      activeTab === 'storitve' ? 'border-[var(--accent,#2e6e62)] text-[var(--accent,#2e6e62)]' : 'border-transparent text-[var(--ink-soft,#45524f)]'
                    }`}
                  >
                    Storitve po zobeh
                  </button>
                  {mdrEnabled && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('materiali')}
                    className={`-mb-px border-b-2 px-3 py-2 text-sm font-semibold ${
                      activeTab === 'materiali' ? 'border-[var(--accent,#2e6e62)] text-[var(--accent,#2e6e62)]' : 'border-transparent text-[var(--ink-soft,#45524f)]'
                    }`}
                  >
                    Materiali
                  </button>
                  )}
                </div>
                {activeTab === 'legenda' && (
                  <div className="mb-2 flex flex-wrap items-center gap-2 min-[1400px]:flex-none min-[1400px]:flex-nowrap">
                    {selection.length > 0 ? (
                      <>
                        <span className="text-xs text-[var(--ink,#1c2624)]">
                          <strong>{selection.length}</strong> {selection.length === 1 ? 'izbrana ploskev/zob' : 'izbranih'} — kliknite status za uporabo.
                        </span>
                        <button
                          type="button"
                          onClick={handleClearSelection}
                          className="flex-none rounded border border-[var(--line,#ccd6d4)] px-2 py-1 text-xs text-[var(--ink-soft,#45524f)]"
                        >
                          Prekliči izbiro (Esc)
                        </button>
                      </>
                    ) : (
                      <span className="text-right text-xs text-[var(--ink-soft,#45524f)]">
                        Kliknite ploskev ali cel zob na karti (Ctrl/Cmd za več), nato status spodaj za uporabo.
                      </span>
                    )}
                  </div>
                )}
              </div>

              {activeTab === 'legenda' && (
                <StatusToolbar
                  bare
                  hideHeader
                  className="w-full"
                  selectionCount={selection.length}
                  onStatusClick={handleStatusClick}
                  onClearSelection={handleClearSelection}
                  onTogglePost={handleTogglePost}
                  onSetEndoStage={handleSetEndoStage}
                  bridgeMessage={bridgeMessage}
                  onSetDentition={hasChildDentition(dentition) ? handleSetDentition : undefined}
                  dentitionMessage={dentitionError}
                />
              )}

              {activeTab === 'materiali' && mdrEnabled && (
                <MaterialsPanel
                  visitId={visitId ?? null}
                  selectedTeeth={selectedTeeth}
                  usages={patientMaterials.usages}
                  visitDates={visitDates}
                  addUsageFromItem={withHistoryReload(patientMaterials.addUsageFromItem)}
                  removeUsage={withHistoryReload(patientMaterials.removeUsage)}
                  setUsageTeeth={withHistoryReload(patientMaterials.setUsageTeeth)}
                  loadError={patientMaterials.error}
                />
              )}
              {activeTab === 'materiali' && mdrEnabled && <PatientLabDevices devices={labDevices.devices} error={labDevices.error} />}

              {activeTab === 'storitve' && (
                <div className="max-h-[220px] overflow-y-auto">
                  {!selectedFdi ? (
                    <p className="text-sm italic text-[var(--muted,#6f7c79)]">Kliknite zob na karti zgoraj, da vidite kronološko zgodovino storitev.</p>
                  ) : (
                    <StoritvePoZobehTab patientId={patientId} fdi={selectedFdi} />
                  )}
                </div>
              )}
            </div>
          </div>

          {/* ---- Right column: Frame 5 (appointment, placeholder) + Frame 3 (Rentgeni tabs, placeholder) —
              or, while a predračun is open, the predračun (below the chart on
              narrower screens). ---- */}
          {openLabOrderId ? (
            <div
              ref={planFrameRef}
              className="order-3 col-span-full rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4 min-[1400px]:col-span-1"
              style={planFrameHeight ? { height: planFrameHeight, overflowY: 'auto' } : undefined}
            >
              <LabOrderPanel
                key={openLabOrderId}
                orderId={openLabOrderId}
                selectedTeeth={selectedTeeth}
                currentVisitId={visitId ?? null}
                onFitted={() => void labDevices.reload()}
                onClose={() => setOpenLabOrderId(null)}
              />
            </div>
          ) : openPlanId ? (
            <div
              ref={planFrameRef}
              className="order-3 col-span-full rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4 min-[1400px]:col-span-1"
              // Next to the chart it ends at the bottom of the window and
              // scrolls on its own, so the chart stays in view (Gregor).
              style={planFrameHeight ? { height: planFrameHeight, overflowY: 'auto' } : undefined}
            >
              <TreatmentPlanPanel
                key={openPlanId}
                planId={openPlanId}
                patientId={patientId}
                patientLabel={`${patientDraft.firstName} ${patientDraft.lastName}`.trim()}
                patientEmail={patientDraft.email || null}
                surfacesByFdi={surfacesByFdi}
                endoByFdi={endoByFdi}
                onClose={() => setOpenPlanId(null)}
              />
            </div>
          ) : (
            <div className="order-3 hidden flex-col gap-3 min-[1400px]:flex">
              <div className="rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4">{appointmentCardContent}</div>
              <div className="flex h-[589px] flex-col rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4">{rentgeniCardContent}</div>
            </div>
          )}
        </div>

        {selectedFdi && (
          <div className="px-3">
            <ToothDetailPanel
              key={selectedFdi}
              patientId={patientId}
              fdi={selectedFdi}
              surfaces={surfacesByFdi[selectedFdi]}
              notes={notesByFdi[selectedFdi]}
              onSurfaceStatusChange={(surface, status) => handleSurfaceStatusChange(selectedFdi, surface, status)}
              onWholeToothStatusChange={(status) => handleWholeToothStatusChange(selectedFdi, status)}
              onNotesChange={(text) => setNotesByFdi((prev) => ({ ...prev, [selectedFdi]: text }))}
            />
          </div>
        )}

        {noShowTarget && (
          <NoShowInvoiceDialog
            target={noShowTarget}
            onOpenInvoice={(id) => {
              setNoShowTarget(null);
              void openInvoice(id);
            }}
            onClose={() => setNoShowTarget(null)}
          />
        )}
        {appointmentModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={() => setAppointmentModalOpen(false)}>
            <div
              className="flex max-h-[92vh] w-full max-w-[1200px] flex-col rounded-md bg-[var(--surface,#fff)] p-6 shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mb-4 flex items-center justify-between">
                <h2 className="text-xl font-bold text-[var(--ink,#1c2624)]">{editingAppointment ? 'Prestavi termin' : 'Naroči nov termin'}</h2>
                <button type="button" onClick={() => setAppointmentModalOpen(false)} className="text-[var(--ink-soft,#45524f)] hover:text-[var(--accent,#2e6e62)]">
                  ✕
                </button>
              </div>
              {/* Fields on top in two rows — date/time, then therapist and
                  service — and the therapist's week below at full width
                  (Gregor, 2026-11-09): pick the time in the fields or by
                  clicking the calendar. */}
              <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
                    Datum
                    <input
                      type="date"
                      value={appointmentDate}
                      min={editingAppointment ? undefined : todayDateIso}
                      onChange={(e) => {
                        setAppointmentDate(e.target.value);
                        setAppointmentSlotAuto(false);
                      }}
                      className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
                    Ura
                    <TimeSelect
                      value={appointmentTime}
                      onChange={(next) => {
                        setAppointmentTime(next);
                        setAppointmentSlotAuto(false);
                      }}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
                    Trajanje
                    <select
                      value={appointmentDuration}
                      onChange={(e) => setAppointmentDuration(Number(e.target.value))}
                      className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
                    >
                      {durationOptions(appointmentDurations, appointmentDuration).map((m) => (
                          <option key={m} value={m}>
                            {m} min
                          </option>
                        ))}
                    </select>
                  </label>
                  {appointmentSlotAuto && (
                    <p className="pb-2.5 text-xs text-[var(--muted,#6f7c79)]">
                      {appointmentNextSlot.loading
                        ? 'Iščem prvi prosti termin …'
                        : appointmentNextSlot.slot
                          ? `Prvi prosti termin${
                              appointmentTherapistId
                                ? ` za ${therapists.find((t) => t.id === appointmentTherapistId)?.name ?? 'terapevta'}`
                                : ''
                            }.`
                          : 'V naslednjih 60 dneh ni prostega termina — izberite ga ročno.'}
                    </p>
                  )}
                </div>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)] w-56">
                    Terapevt
                    <select
                      value={appointmentTherapistId}
                      onChange={(e) => setAppointmentTherapistId(e.target.value)}
                      className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
                    >
                      <option value="">Nedodeljen</option>
                      {bookableTherapists.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                          {t.archived ? ' (arhiviran)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)] min-w-[220px] flex-1">
                    Predvidena storitev
                    <input
                      value={appointmentService}
                      onChange={(e) => setAppointmentService(e.target.value)}
                      placeholder="npr. Pregled + čiščenje"
                      className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
                    />
                  </label>
                  {editingAppointment && (
                    <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)] w-48" title={APPOINTMENT_STATUS_HINT}>
                      Status
                      <select
                        value={appointmentStatus}
                        onChange={(e) => setAppointmentStatus(e.target.value as AppointmentStatus)}
                        className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
                      >
                        {APPOINTMENT_STATUS_ORDER.map((s) => (
                          <option key={s} value={s}>
                            {APPOINTMENT_STATUS_META[s].label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                <div className="h-[min(560px,58vh)] min-h-[320px] w-full">
                  <TherapistWeekPicker
                    therapistId={appointmentTherapistId || null}
                    therapistColor={therapists.find((t) => t.id === appointmentTherapistId)?.color}
                    schedule={appointmentSchedule}
                    practice={practiceHours}
                    date={appointmentDate}
                    time={appointmentTime}
                    durationMinutes={appointmentDuration}
                    label={`${patientDraft.lastName} ${patientDraft.firstName}`}
                    editingAppointmentId={editingAppointment?.id ?? null}
                    onPick={(dateIso, hhmm) => {
                      setAppointmentDate(dateIso);
                      setAppointmentTime(hhmm);
                      setAppointmentSlotAuto(false);
                    }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-end gap-3">
                  {appointmentOutsideHours &&
                    (appointmentBlocked ? (
                      <p className="mr-auto rounded bg-[#fdecea] px-3 py-2 text-sm text-[var(--danger,#b3261e)]">
                        {appointmentOutsideHours} Naročanje izven delovnega časa ni mogoče — izberite drug čas.
                      </p>
                    ) : (
                      <p className="mr-auto rounded bg-[#fff6e5] px-3 py-2 text-sm text-[#6b4a00]">
                        ⚠ {appointmentOutsideHours} Termin lahko vseeno shranite.
                      </p>
                    ))}
                  {appointmentModalError && <p className="mr-auto text-sm text-[var(--danger,#b3261e)]">Napaka: {appointmentModalError}</p>}
                  <div className="mr-auto">
                    <ConfirmRequestCheckbox
                      checked={appointmentRequestConfirmation}
                      onChange={setAppointmentRequestConfirmation}
                      lastRequestedAt={editingAppointment?.confirmRequestedAt}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setAppointmentModalOpen(false)}
                    className="rounded-full border border-[var(--line,#ccd6d4)] px-4 py-1.5 text-sm font-semibold text-[var(--ink-soft,#45524f)] hover:border-[var(--accent,#2e6e62)]"
                  >
                    Prekliči
                  </button>
                  <button
                    type="button"
                    onClick={handleSaveAppointment}
                    disabled={appointmentModalSaving || appointmentBlocked}
                    className="rounded-full bg-[var(--accent,#2e6e62)] px-4 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60"
                  >
                    {appointmentModalSaving
                      ? 'Shranjujem …'
                      : appointmentOutsideHours && !appointmentBlocked
                        ? 'Vseeno shrani'
                        : editingAppointment
                          ? 'Shrani spremembe'
                          : 'Ustvari termin'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

      </div>
    </>
  );
}

// "Storitve po zobeh" tab (Frame 7) — a quick, read-only glance at one
// tooth's real chronological history, using the same useToothHistory.ts
// hook and its per-visit change lines (describeToothChange) as ToothDetailPanel.tsx's own
// "Zgodovina" tab uses, so the two can never disagree. Deliberately a
// separate component (not inlined in the parent's JSX) so the hook only
// ever runs while this tab is actually the one being looked at.
function StoritvePoZobehTab({ patientId, fdi }: { patientId: string; fdi: string }) {
  const { entries, loading, error } = useToothHistory(patientId, fdi);
  if (loading) return <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>;
  if (error) return <p className="text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {error}</p>;

  const rows = entries.flatMap((entry) =>
    entry.lines.map((line) => ({ date: entry.date, line: entry.toothId !== fdi ? `zob ${entry.toothId}: ${line}` : line }))
  );
  if (rows.length === 0) {
    return <p className="text-sm italic text-[var(--muted,#6f7c79)]">Ni zabeleženih storitev za ta zob.</p>;
  }
  return (
    <div>
      <h3 className="mb-2 font-semibold text-[var(--ink,#1c2624)]">Zob {fdi}</h3>
      <ul className="flex flex-col gap-1.5">
        {rows.map((row, i) => (
          <li key={i} className="flex gap-3 text-sm text-[var(--ink,#1c2624)]">
            <span className="w-24 flex-none font-mono text-xs text-[var(--muted,#6f7c79)]">{formatSlovenianDate(row.date)}</span>
            <span>{row.line}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
