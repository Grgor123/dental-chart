import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import PhoneInput from 'react-phone-number-input';
import { AppointmentImportDialog } from '../components/calendar/AppointmentImportDialog';
import 'react-phone-number-input/style.css';
import { usePatients, type PatientListItem } from '../hooks/usePatients';
import { usePracticeContext } from '../contexts/PracticeContext';
import { AppNavShell } from '../components/ui/AppNavShell';
import {
  useAppointmentsForDay,
  useAppointmentsForWeek,
  useAppointmentsForRange,
  type Appointment,
  type AppointmentFields,
  type AppointmentStatus,
  type AppointmentWithPatient,
  useNextFreeSlot,
} from '../hooks/useAppointments';
import { TimeSelect } from '../components/ui/TimeSelect';
import { useWorkingHours } from '../hooks/useWorkingHours';
import { durationOptions, usePracticeHours } from '../hooks/usePracticeHours';
import {
  ABSENCE_LABELS,
  bookableHours,
  outsideHoursMessage,
  practiceHoursForDate,
  type DayHours,
  type PracticeSchedule,
  type Schedule,
} from '../lib/workingHours';
import { isBookable, useTherapists, type Therapist } from '../hooks/useTherapists';
import { APPOINTMENT_STATUS_HINT, APPOINTMENT_STATUS_META, APPOINTMENT_STATUS_ORDER } from '../lib/appointmentStatus';
import { ConfirmRequestCheckbox } from '../components/calendar/ConfirmRequestCheckbox';
import { NoShowInvoiceDialog, type NoShowTarget } from '../components/calendar/NoShowInvoiceDialog';
import { useAppNav } from '../contexts/AppNavContext';
import { TimeGrid, type TimeGridColumn } from '../components/calendar/TimeGrid';
import { TherapistPanel } from '../components/calendar/TherapistPanel';
import { CalendarSearch } from '../components/calendar/CalendarSearch';
import { MonthOverview } from '../components/calendar/MonthOverview';
import { MiniCalendar } from '../components/calendar/MiniCalendar';

interface CalendarProps {
  onBack: () => void;
  /** Same signature PatientList.tsx already passes up to App.tsx — jumping
      from an appointment straight into that patient's chart. The full
      PatientListItem comes from this page's own usePatients() list (already
      loaded for the "+ Nov termin" patient picker below), not from the
      appointment row itself, which only carries first/last name. */
  onSelectPatient: (patient: PatientListItem, label: string) => void;
  onSignOut: () => void;
  onNavigateEmail: () => void;
  onNavigateSettings: () => void;
  /** Nastavitve → Ekipa, where therapists are managed (owners). */
  onNavigateTeamSettings: () => void;
  onNavigateInvoices: () => void;
  /** Its own menu item: starts this page afresh. */
  onNavigateCalendar: () => void;
}

type CalendarView = 'day' | 'week' | 'month';

// Remembers the last view/weekend-visibility the user picked (per Gregor's
// explicit request) so reopening the calendar later starts where they left
// off, rather than always defaulting back to Day. Per-browser only
// (localStorage, not a Supabase column) — a UI display preference, not
// practice data. Wrapped in try/catch since localStorage can throw (private
// browsing, disabled storage) — falling back to the plain defaults is fine
// either way, this is a convenience, not a correctness requirement.
const VIEW_STORAGE_KEY = 'dentalChart.calendarView';
// "Prikaži vse dni v tednu" (Gregor, 2026-12-01): off by default — the week
// shows only the days the clinic is open. A new key, so the old "Prikaži konce
// tedna" (on by default) doesn't carry over.
const SHOW_WEEKENDS_STORAGE_KEY = 'dentalChart.calendarAllDays';

function loadStoredView(): CalendarView {
  try {
    const stored = localStorage.getItem(VIEW_STORAGE_KEY);
    if (stored === 'day' || stored === 'week' || stored === 'month') return stored;
  } catch {
    // ignore — fall through to the default
  }
  return 'day';
}

function loadStoredShowWeekends(): boolean {
  try {
    const stored = localStorage.getItem(SHOW_WEEKENDS_STORAGE_KEY);
    if (stored !== null) return stored === 'true';
  } catch {
    // ignore — fall through to the default
  }
  return false;
}

function patientLabel(p: { firstName: string; lastName: string }): string {
  return `${p.lastName} ${p.firstName}`;
}

// Local-getter formatting, not `.toISOString().slice(0, 10)` — the latter
// round-trips a local-midnight Date through UTC, which rolls back a full
// calendar day for any timezone ahead of UTC (Slovenia's CET/CEST always
// is). That bug compounded across every addDays() call built on top of it
// (each re-parses the already-shifted string as a fresh local midnight,
// then shifts it again), landing Week view's whole column range and its
// underlying appointment-range query 1-2 days early. MiniCalendar.tsx and
// MonthOverview.tsx already used this same safe pattern; Calendar.tsx's
// own date helpers just hadn't been aligned with it.
function toDateIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function todayIso(): string {
  return toDateIso(new Date());
}

function addDays(dateIso: string, delta: number): string {
  const d = new Date(`${dateIso}T00:00:00`);
  d.setDate(d.getDate() + delta);
  return toDateIso(d);
}

function addMonths(dateIso: string, delta: number): string {
  const d = new Date(`${dateIso}T00:00:00`);
  d.setMonth(d.getMonth() + delta);
  return toDateIso(d);
}

function startOfWeekIso(dateIso: string): string {
  const d = new Date(`${dateIso}T00:00:00`);
  const weekday = (d.getDay() + 6) % 7; // 0 = Monday
  d.setDate(d.getDate() - weekday);
  return toDateIso(d);
}

function formatDayHeading(dateIso: string): string {
  const d = new Date(`${dateIso}T00:00:00`);
  return d.toLocaleDateString('sl-SI', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

function formatShortDate(dateIso: string): string {
  const d = new Date(`${dateIso}T00:00:00`);
  return d.toLocaleDateString('sl-SI', { day: 'numeric', month: 'short' });
}

function weekdayAbbr(dateIso: string): string {
  const d = new Date(`${dateIso}T00:00:00`);
  return d.toLocaleDateString('sl-SI', { weekday: 'short' }).toUpperCase().replace(/\.$/, '');
}

function formatMonthHeading(dateIso: string): string {
  const d = new Date(`${dateIso}T00:00:00`);
  return d.toLocaleDateString('sl-SI', { month: 'long', year: 'numeric' });
}

type TherapistFilter = { kind: 'all' } | { kind: 'only'; id: string } | { kind: 'except'; id: string };

type ModalState =
  | { mode: 'create'; prefillDateIso: string; prefillTime?: string; prefillTherapistId?: string | null }
  | { mode: 'edit'; appointment: AppointmentWithPatient };

const VIEW_LABELS: Record<CalendarView, string> = { day: 'Dan', week: 'Teden', month: 'Mesec' };

// Week view's own column header — weekday abbreviation + date number,
// with today's date circled in accent color, matching the mockup exactly.
function WeekColumnHeader({ dateIso, isToday }: { dateIso: string; isToday: boolean }) {
  const day = new Date(`${dateIso}T00:00:00`).getDate();
  return (
    <div className="flex flex-col items-center gap-0.5">
      <span className={`text-[10px] font-semibold ${isToday ? 'text-[var(--accent,#2e6e62)]' : 'text-[var(--muted,#6f7c79)]'}`}>
        {weekdayAbbr(dateIso)}
      </span>
      <span
        className={`flex h-6 w-6 items-center justify-center rounded-full text-sm ${
          isToday ? 'bg-[var(--accent,#2e6e62)] font-semibold text-white' : 'text-[var(--ink,#1c2624)]'
        }`}
      >
        {day}
      </span>
    </div>
  );
}

// Google-Calendar-style scheduling UI: therapist resource columns (Day
// view), a Day/Week/Month grid, status badges (red tick/cross, blur,
// dashed border), cross-date search, and click-to-create straight from an
// empty grid slot. Built on top of the same appointments table/RLS pattern
// as the original day-agenda slice (supabase/migrations/013_add_appointments.sql,
// 014_add_therapists.sql).
export function Calendar({ onBack, onSelectPatient, onSignOut, onNavigateEmail, onNavigateSettings, onNavigateTeamSettings, onNavigateInvoices, onNavigateCalendar }: CalendarProps) {
  const [view, setView] = useState<CalendarView>(loadStoredView);
  const [showWeekends, setShowWeekends] = useState(loadStoredShowWeekends);
  const [dateIso, setDateIso] = useState(todayIso());
  // Therapist filter (Gregor, 2026-10-22) — clicking a chip cycles: everyone
  // → only this one → everyone except this one → everyone again. Clicking a
  // different chip while filtered shows only that one.
  const [therapistFilter, setTherapistFilter] = useState<TherapistFilter>({ kind: 'all' });
  const [modalState, setModalState] = useState<ModalState | null>(null);
  // Saved as "Ni se zglasil/-a" → offer the invoice for the missed visit (migration 104).
  const [noShowTarget, setNoShowTarget] = useState<NoShowTarget | null>(null);
  const appNav = useAppNav();
  const [pastSlotNotice, setPastSlotNotice] = useState(false);
  const pastSlotNoticeTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (pastSlotNoticeTimeoutRef.current) clearTimeout(pastSlotNoticeTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_STORAGE_KEY, view);
    } catch {
      // ignore — see loadStoredView's own comment
    }
  }, [view]);
  useEffect(() => {
    try {
      localStorage.setItem(SHOW_WEEKENDS_STORAGE_KEY, String(showWeekends));
    } catch {
      // ignore — see loadStoredView's own comment
    }
  }, [showWeekends]);

  const { patients, createPatient, updatePatient } = usePatients();
  // The team is managed in Nastavitve → Ekipa (migration 046). Archived
  // members and assistants get no column; their appointments fall into
  // "Nedodeljen" but keep their color.
  const { therapists: allTherapists } = useTherapists();
  const [importOpen, setImportOpen] = useState(false);
  // Working hours (migration 047): shading, free-slot search, booking warning.
  const { schedules } = useWorkingHours();
  // The clinic's hours and closed days (migration 048).
  const { practice, durations } = usePracticeHours();
  const therapists = useMemo(() => allTherapists.filter((t) => !t.archived && isBookable(t)), [allTherapists]);
  const { practiceName, role } = usePracticeContext();

  const weekStartIso = startOfWeekIso(dateIso);
  const monthRangeStart = `${dateIso.slice(0, 7)}-01`;
  const monthRangeEndExclusive = useMemo(() => addMonths(monthRangeStart, 1), [monthRangeStart]);

  const dayData = useAppointmentsForDay(dateIso);
  const weekData = useAppointmentsForWeek(weekStartIso);
  const monthData = useAppointmentsForRange(
    new Date(`${monthRangeStart}T00:00:00`).toISOString(),
    new Date(`${monthRangeEndExclusive}T00:00:00`).toISOString()
  );

  // Writes always go through dayData's own create/update (identical insert
  // regardless of which range hook triggered it); the other two ranges are
  // then explicitly refreshed so switching views never shows stale data.
  async function createAppointmentEverywhere(
    input: AppointmentFields & { patientId: string }
  ): Promise<{ appointment: Appointment } | { error: string }> {
    const result = await dayData.createAppointment(input);
    if ('appointment' in result) await assignTherapistIfMissing(input.patientId, input.therapistId ?? null);
    weekData.reload();
    monthData.reload();
    return result;
  }
  // "Izbran terapevt": a patient who has none yet gets the therapist of the
  // appointment just saved (Gregor, 2026-10-22). An existing choice is never
  // overwritten from the calendar.
  async function assignTherapistIfMissing(patientId: string, therapistId: string | null) {
    if (!therapistId) return;
    const patient = patients.find((p) => p.patientId === patientId);
    const therapist = allTherapists.find((t) => t.id === therapistId);
    if (!patient || patient.assignedTherapistId || !therapist) return;
    await updatePatient(patientId, { assignedTherapistId: therapist.id, assignedDentist: therapist.name });
  }
  async function updateAppointmentEverywhere(
    id: string,
    fields: Partial<AppointmentFields>
  ): Promise<{ appointment: Appointment } | { error: string }> {
    const result = await dayData.updateAppointment(id, fields);
    if ('appointment' in result) await assignTherapistIfMissing(result.appointment.patientId, result.appointment.therapistId ?? null);
    weekData.reload();
    monthData.reload();
    return result;
  }

  function toggleTherapistVisibility(id: string) {
    setTherapistFilter((prev) => {
      if (prev.kind !== 'all' && prev.id === id) return prev.kind === 'only' ? { kind: 'except', id } : { kind: 'all' };
      return { kind: 'only', id };
    });
  }

  function openPatientChart(patientId: string) {
    const patient = patients.find((p) => p.patientId === patientId);
    if (patient) onSelectPatient(patient, patientLabel(patient));
  }

  function handlePrev() {
    if (view === 'day') setDateIso((d) => addDays(d, -1));
    else if (view === 'week') setDateIso((d) => addDays(d, -7));
    else setDateIso((d) => addMonths(d, -1));
  }
  function handleNext() {
    if (view === 'day') setDateIso((d) => addDays(d, 1));
    else if (view === 'week') setDateIso((d) => addDays(d, 7));
    else setDateIso((d) => addMonths(d, 1));
  }

  function heading(): string {
    if (view === 'day') return formatDayHeading(dateIso);
    if (view === 'week') return `${formatShortDate(weekStartIso)} – ${formatShortDate(addDays(weekStartIso, 6))}`;
    return formatMonthHeading(dateIso);
  }

  function handleSlotClick(columnKey: string, slotDateIso: string, time: string) {
    const prefillTherapistId = view === 'day' && columnKey !== 'unassigned' ? columnKey : null;
    setModalState({ mode: 'create', prefillDateIso: slotDateIso, prefillTime: time, prefillTherapistId });
  }
  // TimeGrid calls this instead of handleSlotClick for a slot that's
  // already in the past — no modal ever opens for it (it could never be
  // saved anyway, per AppointmentModal's own past-time guard), just a
  // brief top-of-calendar notice. Re-triggering resets the same timeout
  // rather than letting an earlier one cut a fresh click's notice short.
  function handlePastSlotClick() {
    setPastSlotNotice(true);
    if (pastSlotNoticeTimeoutRef.current) clearTimeout(pastSlotNoticeTimeoutRef.current);
    pastSlotNoticeTimeoutRef.current = setTimeout(() => setPastSlotNotice(false), 4000);
  }
  function handleEventClick(appt: AppointmentWithPatient) {
    setModalState({ mode: 'edit', appointment: appt });
  }
  function handleMonthDayClick(clickedDateIso: string) {
    setDateIso(clickedDateIso);
    setView('day');
  }
  function handleSearchSelect(appt: AppointmentWithPatient) {
    setDateIso(toDateInputValue(appt.startsAt)); // local date, not UTC (code review 2026-12-08)
    setView('day');
    setModalState({ mode: 'edit', appointment: appt });
  }

  const hiddenTherapistIds = new Set(
    therapistFilter.kind === 'only'
      ? therapists.filter((t) => t.id !== therapistFilter.id).map((t) => t.id)
      : therapistFilter.kind === 'except'
        ? [therapistFilter.id]
        : []
  );
  const visibleTherapists = therapists.filter((t) => !hiddenTherapistIds.has(t.id));
  const therapistColorById = new Map(allTherapists.map((t) => [t.id, t.color] as const));
  // Now that TherapistPanel's visibility toggle shows on every view (not
  // just Day, whose per-therapist columns already implied it), Week/Month
  // need to honor it too — an unassigned appointment (no therapistId, or
  // one pointing at a deleted therapist) stays visible — except while only
  // one therapist is shown.
  function isTherapistVisible(therapistId: string | null): boolean {
    if (therapistFilter.kind === 'only') return therapistId === therapistFilter.id;
    return !therapistId || !hiddenTherapistIds.has(therapistId);
  }

  function shading(hours: DayHours): Pick<TimeGridColumn, 'workingPeriods' | 'offLabel'> {
    return {
      workingPeriods: hours.periods,
      offLabel: hours.closed
        ? 'Zaprto'
        : hours.absence
          ? ABSENCE_LABELS[hours.absence.reason]
          : hours.periods.length === 0
            ? 'Ne dela'
            : undefined,
    };
  }
  /** A therapist's bookable hours (their own, cut to the clinic's). */
  function columnHours(therapistId: string, day: string): Pick<TimeGridColumn, 'workingPeriods' | 'offLabel'> {
    return shading(bookableHours(schedules.get(therapistId), day, practice));
  }
  /** The clinic's hours — only once they're set (or a closed day). */
  function clinicHours(day: string): Pick<TimeGridColumn, 'workingPeriods' | 'offLabel'> {
    const hours = practiceHoursForDate(practice, day);
    return hours.source === 'default' ? {} : shading(hours);
  }

  const dayColumns: TimeGridColumn[] =
    therapists.length === 0
      ? [{ key: 'unassigned', label: 'Ves urnik', dateIso, events: dayData.appointments }]
      : [
          ...visibleTherapists.map((t) => ({
            key: t.id,
            label: t.name,
            accentColor: t.color,
            dateIso,
            events: dayData.appointments.filter((a) => a.therapistId === t.id),
            ...columnHours(t.id, dateIso),
          })),
          ...(therapistFilter.kind === 'only'
            ? []
            : [
                {
                  key: 'unassigned',
                  label: 'Nedodeljen',
                  dateIso,
                  events: dayData.appointments.filter((a) => !a.therapistId || !therapists.some((t) => t.id === a.therapistId)),
                  ...clinicHours(dateIso),
                },
              ]),
        ];

  const weekDayIsos = (() => {
    const days: string[] = [];
    for (let i = 0; i < 7; i++) days.push(addDays(weekStartIso, i));
    if (showWeekends) return days;
    // Only the days the clinic is open (Nastavitve → Delovni čas; none set →
    // Mon–Fri), plus any day with an appointment, so nothing booked is hidden.
    const open = (dateIso: string) => {
      const weekday = ((new Date(`${dateIso}T00:00:00`).getDay() + 6) % 7) + 1;
      return practice.weekly.length > 0 ? practice.weekly.some((w) => w.weekday === weekday) : weekday <= 5;
    };
    const shown = days.filter(
      (d) => open(d) || weekData.appointments.some((a) => a.status !== 'cancelled' && toDateInputValue(a.startsAt) === d)
    );
    return shown.length > 0 ? shown : days;
  })();
  const today = todayIso();
  const weekColumns: TimeGridColumn[] = weekDayIsos.map((d) => ({
    key: d,
    label: <WeekColumnHeader dateIso={d} isToday={d === today} />,
    dateIso: d,
    events: weekData.appointments.filter((a) => toDateInputValue(a.startsAt) === d && isTherapistVisible(a.therapistId)),
    // With one therapist shown alone, Week view shades their hours too.
    ...(therapistFilter.kind === 'only' ? columnHours(therapistFilter.id, d) : clinicHours(d)),
  }));

  const loadError = dayData.error || weekData.error || monthData.error;

  return (
    // Fixed-viewport frame: the page itself never scrolls (h-screen +
    // overflow-hidden) — only the calendar's own hour body does, via
    // TimeGrid's internal `overflow-auto`. This is what keeps the
    // calendar's own footprint identical across Day/Week/Month (each just
    // fills whatever's left below the header/toolbar) and lands its
    // bottom edge exactly `pb-3` (12px) above the viewport bottom, per
    // Gregor's explicit request — matched to the dental-chart page's own
    // convention wasn't possible (no such 100vh/12px pattern actually
    // exists there — see the pixel values it uses instead, all fixed
    // per-card heights), so this is a new, self-contained convention.
    <div className="flex h-screen flex-col overflow-hidden">
      {importOpen && (
        <AppointmentImportDialog
          patients={patients}
          therapists={allTherapists}
          onImported={() => {
            dayData.reload();
            weekData.reload();
            monthData.reload();
          }}
          onClose={() => setImportOpen(false)}
        />
      )}
      <AppNavShell
        userLabel={practiceName ?? undefined}
        onSignOut={onSignOut}
        onNavigateHome={onBack}
        onNavigateStoritve={onBack}
        onNavigateEmail={onNavigateEmail}
        onNavigateSettings={onNavigateSettings}
        onNavigateInvoices={onNavigateInvoices}
        onNavigateCalendar={onNavigateCalendar}
        activeSubmenu="koledar"
      />
      <div className="mx-auto flex min-h-0 w-full max-w-[1800px] flex-1 flex-col gap-4 overflow-hidden p-6 pb-3">
        <div className="flex flex-none flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDateIso(todayIso())}
              className="rounded-full border border-[var(--line,#ccd6d4)] px-4 py-1.5 text-sm text-[var(--ink-soft,#45524f)]"
            >
              Danes
            </button>
            <button
              type="button"
              onClick={handlePrev}
              aria-label="Nazaj"
              className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--ink-soft,#45524f)] hover:bg-[var(--bg,#eef2f1)]"
            >
              ‹
            </button>
            <button
              type="button"
              onClick={handleNext}
              aria-label="Naprej"
              className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--ink-soft,#45524f)] hover:bg-[var(--bg,#eef2f1)]"
            >
              ›
            </button>
            <span className="ml-1 text-lg font-medium capitalize text-[var(--ink,#1c2624)]">{heading()}</span>
          </div>
          {/* Sits in the same toolbar row as the date heading/search box —
              not a row of its own below the toolbar — so it appearing/
              disappearing never pushes the calendar frame down. Renders
              nothing (not even an empty node) when there's no notice, so
              justify-between still lands the two side groups at the row's
              edges exactly as before. */}
          {pastSlotNotice && (
            <p className="flex-none whitespace-nowrap rounded-md bg-[#fdecea] px-3 py-2 text-sm text-[var(--danger,#b3261e)]">
              Za preteklost ni možno ustvariti termina.
            </p>
          )}
          <div className="flex items-center gap-2">
            <CalendarSearch patients={patients} onSelectResult={handleSearchSelect} />
            <ViewSwitcher view={view} onSetView={setView} showWeekends={showWeekends} onSetShowWeekends={setShowWeekends} />
            <button
              type="button"
              onClick={() => setModalState({ mode: 'create', prefillDateIso: dateIso })}
              className="rounded bg-[var(--accent,#2e6e62)] px-3 py-2 text-sm font-medium text-white"
            >
              + Nov termin
            </button>
            {role === 'owner' && (
              <button
                type="button"
                onClick={() => setImportOpen(true)}
                title="Prihodnji termini iz drugega programa (CSV / Excel)"
                className="rounded border border-[var(--line,#ccd6d4)] bg-white px-3 py-2 text-sm font-medium text-[var(--ink-soft,#45524f)] hover:border-[var(--accent,#2e6e62)] hover:text-[var(--accent,#2e6e62)]"
              >
                Uvozi termine
              </button>
            )}
          </div>
        </div>

        {loadError && (
          <p className="flex-none text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {loadError}</p>
        )}

        <div className="flex min-h-0 flex-1 items-stretch gap-4">
          <div className="flex w-64 flex-none flex-col">
            {/* Shown on every view now (Day/Week/Month alike), not just
                Day — the therapist color legend/visibility toggle is
                useful regardless of whether the grid itself has
                per-therapist columns (see the hidden-therapist filtering
                applied to week/monthData below). flex-1 stretches its own
                frame down to sit exactly 12px (mt-3) above MiniCalendar,
                which — via items-stretch on the row above — lands level
                with the calendar frame's own bottom edge too. */}
            <div className="flex min-h-0 flex-1 flex-col">
              <TherapistPanel
                therapists={therapists}
                hiddenIds={hiddenTherapistIds}
                filter={therapistFilter}
                onToggleVisibility={toggleTherapistVisibility}
                onEditTeam={role === 'owner' ? onNavigateTeamSettings : undefined}
              />
            </div>
            <div className="mt-3">
              <MiniCalendar selectedDateIso={dateIso} onSelectDate={setDateIso} />
            </div>
          </div>
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
            {view === 'day' && (
              <TimeGrid
                columns={dayColumns}
                onSlotClick={handleSlotClick}
                onEventClick={handleEventClick}
                onPastSlotClick={handlePastSlotClick}
              />
            )}
            {view === 'week' && (
              <TimeGrid
                columns={weekColumns}
                resolveEventColor={(a) => (a.therapistId ? therapistColorById.get(a.therapistId) : undefined)}
                onSlotClick={handleSlotClick}
                onEventClick={handleEventClick}
                onPastSlotClick={handlePastSlotClick}
              />
            )}
            {view === 'month' && (
              <MonthOverview
                monthDateIso={dateIso}
                appointments={monthData.appointments.filter((a) => isTherapistVisible(a.therapistId))}
                onDayClick={handleMonthDayClick}
                resolveEventColor={(a) => (a.therapistId ? therapistColorById.get(a.therapistId) : undefined)}
              />
            )}
          </div>
        </div>

        {modalState && (
          <AppointmentModal
            mode={modalState.mode}
            appointment={modalState.mode === 'edit' ? modalState.appointment : null}
            defaultDateIso={modalState.mode === 'create' ? modalState.prefillDateIso : dateIso}
            defaultTime={modalState.mode === 'create' ? modalState.prefillTime : undefined}
            defaultTherapistId={modalState.mode === 'create' ? (modalState.prefillTherapistId ?? null) : null}
            patients={patients}
            therapists={
              modalState.mode === 'edit' && modalState.appointment.therapistId && !therapists.some((t) => t.id === modalState.appointment.therapistId)
                ? [...therapists, ...allTherapists.filter((t) => t.id === modalState.appointment.therapistId)]
                : therapists
            }
            schedules={schedules}
            practice={practice}
            durations={durations}
            onCreate={createAppointmentEverywhere}
            onUpdate={updateAppointmentEverywhere}
            onCreatePatient={createPatient}
            onOpenPatientChart={openPatientChart}
            onMarkedNoShow={setNoShowTarget}
            onClose={() => setModalState(null)}
          />
        )}
        {noShowTarget && (
          <NoShowInvoiceDialog
            target={noShowTarget}
            onOpenInvoice={(id) => {
              setNoShowTarget(null);
              appNav.openInvoice?.(id);
            }}
            onClose={() => setNoShowTarget(null)}
          />
        )}
      </div>
    </div>
  );
}

interface ViewSwitcherProps {
  view: CalendarView;
  onSetView: (v: CalendarView) => void;
  showWeekends: boolean;
  onSetShowWeekends: (v: boolean) => void;
}

function ViewSwitcher({ view, onSetView, showWeekends, onSetShowWeekends }: ViewSwitcherProps) {
  const [open, setOpen] = useState(false);

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="rounded-full border border-[var(--line,#ccd6d4)] px-4 py-1.5 text-sm text-[var(--ink,#1c2624)]"
      >
        {VIEW_LABELS[view]} ▾
      </button>
      {open && (
        // z-30, not z-20: TimeGrid's own sticky day/hour header uses z-20
        // for its own (unrelated) purpose, and — being later in the DOM
        // than this toolbar — would otherwise win the tie and paint over
        // this dropdown instead of under it.
        <div
          className="absolute right-0 top-full z-30 mt-1 flex w-48 flex-col gap-0.5 rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-2 shadow-lg"
          onMouseLeave={() => setOpen(false)}
        >
          {(['day', 'week', 'month'] as const).map((v) => (
            <button
              key={v}
              type="button"
              onClick={() => {
                onSetView(v);
                setOpen(false);
              }}
              className={`rounded px-2 py-1.5 text-left text-sm ${
                view === v ? 'bg-[var(--bg,#eef2f1)] font-semibold text-[var(--ink,#1c2624)]' : 'text-[var(--ink-soft,#45524f)]'
              }`}
            >
              {VIEW_LABELS[v]}
            </button>
          ))}
          <label className="mt-1 flex items-center gap-2 border-t border-[var(--line,#ccd6d4)] pt-2 text-sm text-[var(--ink-soft,#45524f)]">
            <input type="checkbox" checked={showWeekends} onChange={(e) => onSetShowWeekends(e.target.checked)} />
            Prikaži vse dni v tednu
          </label>
          <p className="pl-6 text-xs text-[var(--muted,#6f7c79)]">Sicer le dnevi, ko je ambulanta odprta.</p>
        </div>
      )}
    </div>
  );
}


function toDateInputValue(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function toTimeInputValue(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function durationMinutes(startsAt: string, endsAt: string): number {
  return Math.round((new Date(endsAt).getTime() - new Date(startsAt).getTime()) / 60000);
}

interface NewPatientInput {
  firstName: string;
  lastName: string;
  dob: string;
  phone?: string;
  email?: string;
}

interface AppointmentModalProps {
  mode: 'create' | 'edit';
  appointment: AppointmentWithPatient | null;
  defaultDateIso: string;
  defaultTime?: string;
  defaultTherapistId: string | null;
  patients: PatientListItem[];
  therapists: Therapist[];
  schedules: Map<string, Schedule>;
  practice: PracticeSchedule;
  /** Nastavitve → Delovni čas → Trajanja terminov (migration 051). */
  durations: number[];
  onCreate: (input: AppointmentFields & { patientId: string }) => Promise<{ appointment: Appointment } | { error: string }>;
  onUpdate: (id: string, fields: Partial<AppointmentFields>) => Promise<{ appointment: Appointment } | { error: string }>;
  onCreatePatient: (input: NewPatientInput) => Promise<{ patientId: string } | { error: string }>;
  onOpenPatientChart: (patientId: string) => void;
  /** Called after an edit saved the status as "Ni se zglasil/-a". */
  onMarkedNoShow?: (target: NoShowTarget) => void;
  onClose: () => void;
}

// Same modal for creating and editing — only the patient field differs
// (a search-and-pick control, plus an inline "+ Dodaj novega pacienta"
// mini-form, on create; a fixed link to the patient's chart on edit, since
// an appointment's patient isn't meant to change after the fact — cancel
// and create a new one instead).
function AppointmentModal({
  mode,
  appointment,
  defaultDateIso,
  defaultTime,
  defaultTherapistId,
  patients,
  therapists,
  schedules,
  practice,
  durations,
  onCreate,
  onUpdate,
  onCreatePatient,
  onOpenPatientChart,
  onMarkedNoShow,
  onClose,
}: AppointmentModalProps) {
  const [patientId, setPatientIdState] = useState(appointment?.patientId ?? '');
  /** The patient's "Izbran terapevt", if they have one and it's bookable. */
  function patientTherapistId(id: string): string {
    const assigned = patients.find((p) => p.patientId === id)?.assignedTherapistId;
    return assigned && therapists.some((t) => t.id === assigned) ? assigned : '';
  }
  const [patientQuery, setPatientQuery] = useState('');
  const [showNewPatientForm, setShowNewPatientForm] = useState(false);
  const [newFirstName, setNewFirstName] = useState('');
  const [newLastName, setNewLastName] = useState('');
  const [newDob, setNewDob] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPatientSaving, setNewPatientSaving] = useState(false);
  const [newPatientError, setNewPatientError] = useState<string | null>(null);

  const [date, setDate] = useState(appointment ? toDateInputValue(appointment.startsAt) : defaultDateIso);
  const [time, setTime] = useState(appointment ? toTimeInputValue(appointment.startsAt) : (defaultTime ?? '09:00'));
  const [duration, setDuration] = useState(appointment ? durationMinutes(appointment.startsAt, appointment.endsAt) : 30);
  const [service, setService] = useState(appointment?.service ?? '');
  const [status, setStatus] = useState<AppointmentStatus>(appointment?.status ?? 'scheduled');
  // Empty field → the patient's own therapist (an edit of an appointment
  // without one too). A Day-view column click keeps that column's therapist;
  // a hint below offers the patient's own one instead.
  const [therapistId, setTherapistId] = useState(
    appointment?.therapistId ?? defaultTherapistId ?? (appointment ? patientTherapistId(appointment.patientId) : '')
  );
  const [therapistTouched, setTherapistTouched] = useState(false);
  function setPatientId(id: string) {
    setPatientIdState(id);
    const own = patientTherapistId(id);
    if (own && !therapistTouched && !therapistId) setTherapistId(own);
  }
  const ownTherapistId = patientId ? patientTherapistId(patientId) : '';
  const ownTherapist = therapists.find((t) => t.id === ownTherapistId);
  const [notes, setNotes] = useState(appointment?.notes ?? '');
  const [requestConfirmation, setRequestConfirmation] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // "+ Nov termin" (no slot clicked): propose the first free slot for the
  // chosen therapist and duration, from today or the day being viewed —
  // until date or time is changed by hand. A clicked slot keeps its time.
  const [slotAuto, setSlotAuto] = useState(mode === 'create' && defaultTime === undefined);
  const [slotFromIso] = useState(() => new Date(`${defaultDateIso}T00:00:00`).toISOString());
  const therapistSchedule = therapistId ? schedules.get(therapistId) : undefined;
  const nextSlot = useNextFreeSlot(therapistId || null, duration, slotFromIso, slotAuto, therapistSchedule, practice);
  // Outside the clinic's or the therapist's hours: a warning, or — with
  // "Naročanje izven delovnega časa ni mogoče" — not saveable. The database
  // enforces the clinic window as well (migration 048).
  const outsideHours = outsideHoursMessage({
    date,
    time,
    durationMinutes: duration,
    cancelled: status === 'cancelled',
    practice,
    therapistName: therapists.find((t) => t.id === therapistId)?.name,
    therapistSchedule,
    withTherapist: !!therapistId,
  });
  // An existing appointment whose time isn't changed can still be edited
  // (e.g. marked "Opravljen") even if it lies outside the hours.
  const timeChanged =
    mode === 'create' ||
    (appointment != null &&
      (date !== toDateInputValue(appointment.startsAt) ||
        time !== toTimeInputValue(appointment.startsAt) ||
        duration !== durationMinutes(appointment.startsAt, appointment.endsAt)));
  const blockedByHours = practice.blockOutsideHours && outsideHours != null && timeChanged;
  useEffect(() => {
    if (!slotAuto || !nextSlot.slot) return;
    setDate(toDateInputValue(nextSlot.slot.toISOString()));
    setTime(toTimeInputValue(nextSlot.slot.toISOString()));
  }, [slotAuto, nextSlot.slot]);

  const selectedPatient = patients.find((p) => p.patientId === patientId) ?? null;
  const todayDateValue = toDateInputValue(new Date().toISOString());

  const filteredPatients = useMemo(() => {
    const q = patientQuery.trim().toLowerCase();
    if (!q) return [];
    return patients.filter((p) => patientLabel(p).toLowerCase().includes(q)).slice(0, 8);
  }, [patients, patientQuery]);

  async function handleCreatePatientInline(e: FormEvent) {
    e.preventDefault();
    if (!newFirstName.trim() || !newLastName.trim() || !newDob) {
      setNewPatientError('Izpolnite ime, priimek in datum rojstva.');
      return;
    }
    setNewPatientSaving(true);
    setNewPatientError(null);
    const result = await onCreatePatient({
      firstName: newFirstName.trim(),
      lastName: newLastName.trim(),
      dob: newDob,
      phone: newPhone || undefined,
      email: newEmail.trim() || undefined,
    });
    setNewPatientSaving(false);
    if ('error' in result) {
      setNewPatientError(result.error);
      return;
    }
    setPatientId(result.patientId);
    setShowNewPatientForm(false);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!patientId) {
      setFormError('Izberite pacienta.');
      return;
    }
    // Create-only: an edit can legitimately keep (or land back on) a past
    // date/time — that's how a past visit gets marked "Opravljen"/"Ni se
    // zglasil/-a" after the fact — so this only blocks scheduling a brand
    // new appointment in the past, not editing an existing one. Compares
    // the full timestamp, not just the date, so a past *time* on today's
    // date is caught too (the date picker's own `min` above only stops a
    // past day outright).
    if (mode === 'create' && new Date(`${date}T${time}`).getTime() < Date.now()) {
      setFormError('Ni mogoče ustvariti termina v preteklosti.');
      return;
    }
    setSubmitting(true);
    setFormError(null);
    const startsAt = new Date(`${date}T${time}`).toISOString();
    const endsAt = new Date(new Date(`${date}T${time}`).getTime() + duration * 60000).toISOString();
    const fields: AppointmentFields = {
      startsAt,
      endsAt,
      service: service.trim() || undefined,
      status,
      notes: notes.trim() || undefined,
      therapistId: therapistId || null,
      requestConfirmation,
    };
    const result = mode === 'create' ? await onCreate({ ...fields, patientId }) : await onUpdate(appointment!.id, fields);
    setSubmitting(false);
    if ('error' in result) {
      setFormError(result.error);
      return;
    }
    onClose();
    if (mode === 'edit' && appointment && status === 'no_show' && appointment.status !== 'no_show') {
      onMarkedNoShow?.({
        appointmentId: appointment.id,
        patientId: appointment.patientId,
        patientName: `${appointment.patientFirstName} ${appointment.patientLastName}`.trim(),
        startsAt,
      });
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-6" onClick={onClose}>
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-md flex-col gap-3 rounded-md bg-[var(--surface,#fff)] p-6 shadow-xl"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-[var(--ink,#1c2624)]">{mode === 'create' ? 'Nov termin' : 'Uredi termin'}</h2>
          <button type="button" onClick={onClose} className="text-[var(--ink-soft,#45524f)] hover:text-[var(--accent,#2e6e62)]">
            ✕
          </button>
        </div>

        {mode === 'create' ? (
          <div className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
            Pacient
            {selectedPatient ? (
              <div className="flex items-center justify-between rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]">
                <span>{patientLabel(selectedPatient)}</span>
                <button type="button" onClick={() => setPatientId('')} className="text-xs text-[var(--accent,#2e6e62)]">
                  Spremeni
                </button>
              </div>
            ) : showNewPatientForm ? (
              <div className="flex flex-col gap-2 rounded border border-[var(--line,#ccd6d4)] p-3">
                <div className="flex gap-2">
                  <input
                    value={newFirstName}
                    onChange={(e) => setNewFirstName(e.target.value)}
                    placeholder="Ime"
                    className="w-1/2 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)]"
                  />
                  <input
                    value={newLastName}
                    onChange={(e) => setNewLastName(e.target.value)}
                    placeholder="Priimek"
                    className="w-1/2 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)]"
                  />
                </div>
                <input
                  type="date"
                  value={newDob}
                  onChange={(e) => setNewDob(e.target.value)}
                  className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)]"
                />
                {/* Same component/format as Storitve's own "+ Nov pacient"
                    form (PatientList.tsx) — country flag/dial-code
                    dropdown, defaults to Slovenia, emits E.164 directly.
                    Optional here too, matching that form: staff booking a
                    quick appointment shouldn't be blocked from creating the
                    patient if a phone/email isn't at hand yet, but having
                    them lets staff actually reach the patient about the
                    appointment. */}
                <PhoneInput
                  defaultCountry="SI"
                  value={newPhone}
                  onChange={(value) => setNewPhone(value ?? '')}
                  placeholder="Telefon"
                />
                {/* No className above — the plain `.PhoneInput` global CSS
                    rule (index.css) already gives it the same
                    border/padding/rounded look as every other input here
                    and on Storitve's own form; adding Tailwind classes on
                    top would double up the border/padding instead of
                    matching it. */}
                <input
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="E-pošta"
                  className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)]"
                />
                {newPatientError && <p className="text-xs text-[var(--danger,#b3261e)]">{newPatientError}</p>}
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={newPatientSaving}
                    onClick={handleCreatePatientInline}
                    className="rounded bg-[var(--accent,#2e6e62)] px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-60"
                  >
                    {newPatientSaving ? 'Shranjujem …' : 'Dodaj pacienta'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowNewPatientForm(false)}
                    className="rounded border border-[var(--line,#ccd6d4)] px-2.5 py-1.5 text-xs text-[var(--ink-soft,#45524f)]"
                  >
                    Prekliči
                  </button>
                </div>
              </div>
            ) : (
              <>
                <input
                  value={patientQuery}
                  onChange={(e) => setPatientQuery(e.target.value)}
                  placeholder="Iskanje po imenu ali priimku …"
                  className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
                />
                {filteredPatients.length > 0 && (
                  <ul className="flex flex-col gap-1 rounded border border-[var(--line,#ccd6d4)] p-1">
                    {filteredPatients.map((p) => (
                      <li key={p.patientId}>
                        <button
                          type="button"
                          onClick={() => {
                            setPatientId(p.patientId);
                            setPatientQuery('');
                          }}
                          className="w-full rounded px-2 py-1 text-left text-sm text-[var(--ink,#1c2624)] hover:bg-[var(--bg,#eef2f1)]"
                        >
                          {patientLabel(p)}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <button
                  type="button"
                  onClick={() => setShowNewPatientForm(true)}
                  className="self-start text-xs text-[var(--accent,#2e6e62)] hover:underline"
                >
                  + Dodaj novega pacienta
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
            Pacient
            <button
              type="button"
              onClick={() => onOpenPatientChart(appointment!.patientId)}
              className="w-fit text-left text-sm font-medium text-[var(--accent,#2e6e62)] hover:underline"
            >
              {appointment!.patientLastName} {appointment!.patientFirstName}
            </button>
          </div>
        )}

        <div className="flex gap-3">
          <label className="flex flex-1 flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
            Datum
            <input
              type="date"
              required
              value={date}
              // Only on create — an existing (edit-mode) appointment can
              // genuinely be in the past already (e.g. marking a past
              // visit "Opravljen"/"Ni se zglasil/-a"), and that date needs
              // to stay pickable/visible as-is rather than being blocked
              // by the browser's own date-picker min. This is a UX nicety
              // for the common case (picking a past day outright) —
              // handleSubmit's own check below is what actually enforces
              // this for every case, including a past time on today's date.
              min={mode === 'create' ? todayDateValue : undefined}
              onChange={(e) => {
                setDate(e.target.value);
                setSlotAuto(false);
              }}
              className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
            />
          </label>
          <label className="flex flex-none flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
            Ura
            <TimeSelect
              value={time}
              onChange={(next) => {
                setTime(next);
                setSlotAuto(false);
              }}
            />
          </label>
          <label className="flex flex-1 flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
            Trajanje
            <select
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value))}
              className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
            >
              {durationOptions(durations, duration).map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </select>
          </label>
        </div>
        {slotAuto && (
          <p className="-mt-1 text-xs text-[var(--muted,#6f7c79)]">
            {nextSlot.loading
              ? 'Iščem prvi prosti termin …'
              : nextSlot.slot
                ? `Prvi prosti termin${therapistId ? ` za ${therapists.find((t) => t.id === therapistId)?.name ?? 'terapevta'}` : ''}${
                    therapistId && therapistSchedule && therapistSchedule.weekly.length > 0
                      ? ' v njegovem delovnem času.'
                      : practice.weekly.length > 0
                        ? ' v delovnem času ambulante.'
                        : ' (delovni čas ni nastavljen — privzeto pon–pet 8–19 h).'
                  }`
                : 'V naslednjih 60 dneh ni prostega termina — izberite ga ročno.'}
          </p>
        )}

        <div className="flex gap-3">
          <label className="flex flex-1 flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
            Predvidena storitev
            <input
              value={service}
              onChange={(e) => setService(e.target.value)}
              placeholder="npr. Pregled + čiščenje"
              className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
            />
          </label>
          <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
            Terapevt
            <select
              value={therapistId}
              onChange={(e) => {
                setTherapistId(e.target.value);
                setTherapistTouched(true);
              }}
              className="w-full rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
            >
              <option value="">Nedodeljen</option>
              {therapists.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                  {t.archived ? ' (arhiviran)' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
        {ownTherapist && therapistId !== ownTherapist.id && (
          <p className="-mt-1 text-xs text-[var(--muted,#6f7c79)]">
            Izbrani terapevt pacienta: {ownTherapist.name}{' '}
            <button
              type="button"
              onClick={() => {
                setTherapistId(ownTherapist.id);
                setTherapistTouched(true);
              }}
              className="font-medium text-[var(--accent,#2e6e62)] hover:underline"
            >
              Izberi
            </button>
          </p>
        )}
        {patientId && !ownTherapistId && !patients.find((p) => p.patientId === patientId)?.assignedTherapistId && therapistId && (
          <p className="-mt-1 text-xs text-[var(--muted,#6f7c79)]">Pacient še nima izbranega terapevta — ob shranjevanju dobi tega.</p>
        )}

        <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
          Status
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value as AppointmentStatus)}
            className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
          >
            {APPOINTMENT_STATUS_ORDER.map((s) => (
              <option key={s} value={s}>
                {APPOINTMENT_STATUS_META[s].label}
              </option>
            ))}
            {/* An old appointment may still be "Poslano" until migration 102 runs. */}
            {!APPOINTMENT_STATUS_ORDER.includes(status) && <option value={status}>{APPOINTMENT_STATUS_META[status].label}</option>}
          </select>
          <span className="text-xs text-[var(--muted,#6f7c79)]">{APPOINTMENT_STATUS_HINT}</span>
        </label>

        <label className="flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]">
          Opombe
          <textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={2}
            className="rounded border border-[var(--line,#ccd6d4)] px-3 py-2 text-[var(--ink,#1c2624)]"
          />
        </label>

        <ConfirmRequestCheckbox
          checked={requestConfirmation}
          onChange={setRequestConfirmation}
          lastRequestedAt={appointment?.confirmRequestedAt}
        />

        {outsideHours &&
          (blockedByHours ? (
            <p className="rounded bg-[#fdecea] px-3 py-2 text-sm text-[var(--danger,#b3261e)]">
              {outsideHours} Naročanje izven delovnega časa ni mogoče — izberite drug čas.
            </p>
          ) : (
            <p className="rounded bg-[#fff6e5] px-3 py-2 text-sm text-[#6b4a00]">⚠ {outsideHours} Termin lahko vseeno shranite.</p>
          ))}

        {formError && <p className="text-sm text-[var(--danger,#b3261e)]">Napaka: {formError}</p>}

        <button
          type="submit"
          disabled={submitting || blockedByHours}
          className="self-start rounded bg-[var(--accent,#2e6e62)] px-3 py-2 text-sm font-medium text-white disabled:opacity-60"
        >
          {submitting
            ? 'Shranjujem …'
            : outsideHours && !blockedByHours
              ? 'Vseeno shrani'
              : mode === 'create'
                ? 'Ustvari termin'
                : 'Shrani spremembe'}
        </button>
      </form>
    </div>
  );
}
