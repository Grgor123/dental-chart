import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode, type TouchEvent } from 'react';
import { currentUserId } from '../hooks/useAuth';
import { usePracticeContext } from '../contexts/PracticeContext';
import { usePatients } from '../hooks/usePatients';
import { isBookable, useTherapists, type Therapist } from '../hooks/useTherapists';
import { useWorkingHours } from '../hooks/useWorkingHours';
import { durationOptions, usePracticeHours } from '../hooks/usePracticeHours';
import { isSlotStillFree, useAppointmentsForRange, useFreeSlots, type AppointmentWithPatient } from '../hooks/useAppointments';
import { useAppointmentSearch } from '../hooks/useAppointmentSearch';
import { APPOINTMENT_STATUS_META } from '../lib/appointmentStatus';
import { listFreeSlots } from '../lib/nextFreeSlot';
import { ConfirmDialog } from '../components/ui/ConfirmDialog';
import { AppNavContext } from '../contexts/AppNavContext';
import { MobileTimeGrid, MOBILE_GUTTER, type GridSelection } from '../components/mobile/MobileTimeGrid';
import { MobileBookingForm, type BookingDraft } from '../components/mobile/MobileBookingForm';
import { MobileScan } from '../components/mobile/MobileScan';
import { MobileMessages } from '../components/mobile/MobileMessages';
import {
  bookableHours,
  outsideHoursMessage,
  practiceHoursForDate,
  toDateIso,
  type PracticeSchedule,
  type Schedule,
} from '../lib/workingHours';

// Phone version for staff (Gregor, 2026-12-01 — feature list rows 102–103).
// Monika has no receptionist: away from the practice she answers the company
// phone and books on her own phone. Laid out like the Google / Samsung
// calendar app (Gregor's screenshots): month, a strip of weekdays with the
// selected day boxed, a Week / 3-day / Day time grid (swipe between weeks),
// tap an empty spot → a box with "+", tap it → "Nov termin"; the bottom bar
// "Dodaj termin <day>" and the round + do the same for the selected day's
// first free time. The clock icon opens "Prosti termini" (free slots by day,
// same rules as the calendar's "+ Nov termin"). Sporočila and Skeniraj come
// in later steps.

type View = 'day' | '3day' | 'week';
const ALL = 'all';

const WEEKDAYS = ['nedelja', 'ponedeljek', 'torek', 'sreda', 'četrtek', 'petek', 'sobota'];
const WEEKDAY_LETTERS = ['N', 'P', 'T', 'S', 'Č', 'P', 'S'];
const MONTHS_SHORT = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'avg', 'sep', 'okt', 'nov', 'dec'];
const DAYS_STEP = 14;
const VIEW_KEY = 'dentalChart.mobileCalendarView';
const ALL_DAYS_KEY = 'dentalChart.mobileCalendarAllDays';
const VIEW_LABELS: Record<View, string> = { day: 'Dan', '3day': '3 dni', week: 'Teden' };

function parseIso(dateIso: string): Date {
  const [y, m, d] = dateIso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function addDaysIso(dateIso: string, n: number): string {
  const d = parseIso(dateIso);
  d.setDate(d.getDate() + n);
  return toDateIso(d);
}

function mondayOf(dateIso: string): string {
  const d = parseIso(dateIso);
  return addDaysIso(dateIso, -((d.getDay() + 6) % 7));
}

function dayHeading(dateIso: string): string {
  const today = toDateIso(new Date());
  const date = parseIso(dateIso);
  const name = dateIso === today ? 'Danes' : dateIso === addDaysIso(today, 1) ? 'Jutri' : WEEKDAYS[date.getDay()];
  return `${name.charAt(0).toUpperCase()}${name.slice(1)}, ${date.getDate()}. ${date.getMonth() + 1}.`;
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function whenLabel(d: Date): string {
  return `${dayHeading(toDateIso(d))} ob ${hhmm(d)}`;
}

function patientLabel(p: { firstName: string; lastName: string }): string {
  return `${p.lastName} ${p.firstName}`;
}

function loadView(): View {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === 'day' || v === '3day' ? v : 'week';
  } catch {
    return 'week';
  }
}

const inputClass = 'w-full rounded-lg border border-[var(--line,#ccd6d4)] bg-white px-3 py-2.5 text-base text-[var(--ink,#1c2624)]';
const labelClass = 'flex flex-col gap-1 text-sm text-[var(--ink-soft,#45524f)]';

interface MobileAppProps {
  onSignOut: () => void;
  onFullVersion: () => void;
  /** A lab order from a scanned box label / email link (?nalog=…) — opens Skeniraj → Laboratorijski nalog. */
  initialLabOrderId?: string | null;
}

export function MobileApp({ onSignOut, onFullVersion, initialLabOrderId }: MobileAppProps) {
  const { practiceName } = usePracticeContext();
  const { patients, createPatient, updatePatient } = usePatients();
  const { therapists: allTherapists, loading: therapistsLoading } = useTherapists();
  const { schedules } = useWorkingHours();
  const { practice, durations } = usePracticeHours();
  const therapists = useMemo(() => allTherapists.filter((t) => !t.archived && isBookable(t)), [allTherapists]);

  const [tab, setTab] = useState<'calendar' | 'messages' | 'scan'>(initialLabOrderId ? 'scan' : 'calendar');
  // A Prevzem being scanned is kept only once confirmed or saved as a draft
  // (Gregor, 2026-12-08): leaving it asks first.
  const leaveGuard = useRef<(() => boolean) | null>(null);
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);
  const nav = useMemo(
    () => ({
      setLeaveGuard: (guard: (() => boolean) | null) => {
        leaveGuard.current = guard;
      },
      confirmLeave: (action: () => void) => {
        if (leaveGuard.current?.()) setPendingLeave(() => action);
        else action();
      },
    }),
    []
  );
  const goTab = (next: 'calendar' | 'messages' | 'scan') => nav.confirmLeave(() => setTab(next));
  const [view, setView] = useState<View>(loadView);
  const [selectedDate, setSelectedDate] = useState(() => toDateIso(new Date()));
  // The team member linked to this login (Nastavitve → Ekipa → Uporabniški
  // račun), else the first in the team; '' = no team set up yet.
  const [ownTherapistId, setOwnTherapistId] = useState<string | null>(null);
  const [filter, setFilter] = useState<string | null>(null); // therapist id or ALL
  const [selection, setSelection] = useState<GridSelection | null>(null);
  const [draft, setDraft] = useState<BookingDraft | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [freeOpen, setFreeOpen] = useState(false);
  const [selected, setSelected] = useState<AppointmentWithPatient | null>(null);
  const [moving, setMoving] = useState<AppointmentWithPatient | null>(null);
  const [moveTarget, setMoveTarget] = useState<Date | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const touchStart = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (ownTherapistId !== null || therapistsLoading) return;
    let cancelled = false;
    currentUserId().then((userId) => {
      if (cancelled) return;
      const own = therapists.find((t) => t.userId && t.userId === userId);
      const id = own?.id ?? therapists[0]?.id ?? '';
      setOwnTherapistId(id);
      setFilter((f) => f ?? (id || ALL));
    });
    return () => {
      cancelled = true;
    };
  }, [ownTherapistId, therapistsLoading, therapists]);

  useEffect(() => {
    try {
      localStorage.setItem(VIEW_KEY, view);
    } catch {
      // ignore
    }
  }, [view]);

  const dayCount = view === 'week' ? 7 : view === '3day' ? 3 : 1;
  const firstDate = view === 'week' ? mondayOf(selectedDate) : selectedDate;
  const dates = useMemo(() => Array.from({ length: dayCount }, (_, i) => addDaysIso(firstDate, i)), [firstDate, dayCount]);
  const rangeStart = useMemo(() => parseIso(firstDate).toISOString(), [firstDate]);
  const rangeEnd = useMemo(() => parseIso(addDaysIso(firstDate, dayCount)).toISOString(), [firstDate, dayCount]);
  const range = useAppointmentsForRange(rangeStart, rangeEnd);
  // Week view shows only the days the clinic is open (Nastavitve → Delovni
  // čas; none set → Mon–Fri), plus any day that has an appointment anyway,
  // so nothing booked is ever hidden. "Prikaži vse dni" in the menu shows all 7.
  const [allDays, setAllDays] = useState(() => {
    try {
      return localStorage.getItem(ALL_DAYS_KEY) === 'true';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(ALL_DAYS_KEY, String(allDays));
    } catch {
      // ignore
    }
  }, [allDays]);
  const shownDates = useMemo(() => {
    if (view !== 'week' || allDays) return dates;
    const openWeekday = (iso: number) => (practice.weekly.length > 0 ? practice.weekly.some((w) => w.weekday === iso) : iso <= 5);
    const shown = dates.filter(
      (d) =>
        openWeekday(((parseIso(d).getDay() + 6) % 7) + 1) ||
        range.appointments.some((a) => a.status !== 'cancelled' && toDateIso(new Date(a.startsAt)) === d)
    );
    return shown.length > 0 ? shown : dates;
  }, [view, allDays, dates, practice.weekly, range.appointments]);

  const patientById = useMemo(() => new Map(patients.map((p) => [p.patientId, p])), [patients]);
  const therapistById = useMemo(() => new Map(allTherapists.map((t) => [t.id, t])), [allTherapists]);
  const filterTherapist = filter && filter !== ALL ? therapistById.get(filter) : undefined;
  // Who a new appointment is with: the shown therapist, or — "Vsi" — your own.
  const bookingTherapistId = filterTherapist?.id ?? (ownTherapistId || null);
  const visibleEvents = range.appointments.filter((a) => !filterTherapist || a.therapistId === filterTherapist.id);
  const today = toDateIso(new Date());

  function flash(message: string) {
    setNotice(message);
    window.setTimeout(() => setNotice((current) => (current === message ? null : current)), 5000);
  }

  function workingPeriodsOf(date: string) {
    return filterTherapist ? bookableHours(schedules.get(filterTherapist.id), date, practice).periods : practiceHoursForDate(practice, date).periods;
  }

  function hoursMessage(therapistId: string | null, startsAt: Date, duration: number): string | null {
    return outsideHoursMessage({
      date: toDateIso(startsAt),
      time: hhmm(startsAt),
      durationMinutes: duration,
      practice,
      therapistName: therapistId ? therapistById.get(therapistId)?.name : null,
      therapistSchedule: therapistId ? schedules.get(therapistId) : undefined,
      withTherapist: !!therapistId,
    });
  }

  function shift(direction: 1 | -1) {
    setSelection(null);
    setSelectedDate((d) => addDaysIso(d, direction * dayCount));
  }

  function handleEmptyTap(date: string, startMin: number) {
    const startsAt = new Date(parseIso(date).getTime() + startMin * 60000);
    // The week view marks the tapped day; day / 3-day views would shift.
    if (view === 'week') setSelectedDate(date);
    if (startsAt.getTime() + 30 * 60000 <= Date.now()) {
      setSelection(null);
      flash(moving ? 'Termina ni mogoče prestaviti v preteklost.' : 'Za preteklost ni mogoče ustvariti termina.');
      return;
    }
    if (moving) {
      setMoveTarget(startsAt);
      return;
    }
    setSelection({ date, startMin, endMin: startMin + 30 });
  }

  /** "Dodaj termin <day>" / +: the selected day's first free time (the
   *  shown appointments are enough to find it), else 08:00. */
  function addOnSelectedDay() {
    const date = selectedDate < today ? today : selectedDate;
    const busy = range.appointments
      .filter((a) => a.status !== 'cancelled' && a.status !== 'no_show' && (!bookingTherapistId || a.therapistId === bookingTherapistId))
      .map((a) => ({ start: Date.parse(a.startsAt), end: Date.parse(a.endsAt) }));
    const from = new Date(Math.max(Date.now(), parseIso(date).getTime()));
    const free = dates.includes(date)
      ? listFreeSlots(from, 1, 30, busy, bookingTherapistId ? schedules.get(bookingTherapistId) : undefined, practice, !!bookingTherapistId)
      : [];
    const startsAt = free[0]?.slots[0] ?? new Date(parseIso(date).getTime() + 8 * 3600000);
    setDraft({ startsAt, therapistId: bookingTherapistId, duration: 30 });
  }

  function onTouchStart(e: TouchEvent) {
    // Dragging the new-appointment box isn't a swipe to the next week.
    if ((e.target as HTMLElement).closest('[data-no-swipe]')) {
      touchStart.current = null;
      return;
    }
    touchStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }
  function onTouchEnd(e: TouchEvent) {
    const start = touchStart.current;
    touchStart.current = null;
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5) shift(dx < 0 ? 1 : -1);
  }

  async function assignTherapistIfMissing(patientId: string, id: string | null) {
    if (!id) return;
    const patient = patientById.get(patientId);
    const therapist = therapistById.get(id);
    if (!patient || patient.assignedTherapistId || !therapist) return;
    await updatePatient(patientId, { assignedTherapistId: therapist.id, assignedDentist: therapist.name });
  }

  const movingDuration = moving ? Math.round((Date.parse(moving.endsAt) - Date.parse(moving.startsAt)) / 60000) : 30;
  // A move keeps the appointment's own therapist; an unassigned one stays
  // unassigned, so it is checked against the clinic's hours and the other
  // unassigned appointments (review 2026-12-08).
  const moveTherapistId = moving?.therapistId ?? null;

  async function confirmMove() {
    if (!moving || !moveTarget) return;
    const target = moveTarget;
    setMoveTarget(null);
    const ends = new Date(target.getTime() + movingDuration * 60000);
    if (practice.blockOutsideHours && hoursMessage(moveTherapistId, target, movingDuration)) {
      flash('Naročanje izven delovnega časa ni mogoče — izberite drug čas.');
      return;
    }
    if (!(await isSlotStillFree(moveTherapistId, target, ends, moving.id, !moveTherapistId))) {
      flash('Ta čas je že zaseden — izberite drugega.');
      return;
    }
    const result = await range.updateAppointment(moving.id, { startsAt: target.toISOString(), endsAt: ends.toISOString() });
    if ('error' in result) {
      flash(`Napaka: ${result.error}`);
      return;
    }
    setMoving(null);
    flash(`Termin prestavljen na ${whenLabel(target)}.`);
  }

  const monthLabel = (() => {
    const first = parseIso(dates[0]);
    const last = parseIso(dates[dates.length - 1]);
    const a = MONTHS_SHORT[first.getMonth()].toUpperCase();
    const b = MONTHS_SHORT[last.getMonth()].toUpperCase();
    const year = first.getFullYear() !== new Date().getFullYear() ? ` ${first.getFullYear()}` : '';
    return a === b ? `${a}${year}` : `${a} – ${b}${year}`;
  })();
  const selectedDay = parseIso(selectedDate < today && dates.includes(today) ? today : selectedDate);

  return (
    <AppNavContext.Provider value={nav}>
    <div className="flex h-[100dvh] flex-col overflow-hidden bg-white pt-[env(safe-area-inset-top)]">
      {tab === 'scan' ? (
        <MobileScan initialLabOrderId={initialLabOrderId} />
      ) : tab === 'messages' ? (
        <MobileMessages />
      ) : (
        <>
      {/* Top bar: menu · free slots · search · today. */}
      <header className="flex flex-none items-center gap-1 px-2 pt-1">
        <IconButton label="Meni" onClick={() => setMenuOpen(true)}>
          <path d="M4 6h16M4 12h16M4 18h16" />
        </IconButton>
        <div className="flex-1" />
        <IconButton label="Prosti termini" onClick={() => setFreeOpen(true)}>
          <path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2" />
        </IconButton>
        <IconButton label="Iskanje" onClick={() => setSearchOpen(true)}>
          <path d="M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35" />
        </IconButton>
        <button
          type="button"
          aria-label="Danes"
          onClick={() => {
            setSelection(null);
            setSelectedDate(today);
          }}
          className="mx-1 flex h-8 w-8 items-center justify-center rounded-lg border-2 border-[var(--ink,#1c2624)] text-sm font-bold text-[var(--ink,#1c2624)]"
        >
          {new Date().getDate()}
        </button>
      </header>

      <div className="flex flex-none flex-col items-center pb-1">
        <div className="text-2xl font-bold tracking-wide text-[var(--ink,#1c2624)]">{monthLabel}</div>
        <button type="button" onClick={() => setMenuOpen(true)} className="flex items-center gap-1.5 text-xs text-[var(--ink-soft,#45524f)]">
          {filterTherapist && <span className="h-2 w-2 rounded-full" style={{ backgroundColor: filterTherapist.color }} />}
          {filterTherapist?.name ?? (therapists.length > 0 ? 'Vsi terapevti' : practiceName)} · {VIEW_LABELS[view]} ▾
        </button>
      </div>

      {/* Weekday strip. */}
      <div className="flex flex-none border-b border-[#e3e8e7] pr-0.5">
        <div className="flex-none" style={{ width: MOBILE_GUTTER }} />
        {shownDates.map((d) => {
          const date = parseIso(d);
          const isSunday = date.getDay() === 0;
          const isSelected = d === selectedDate && view !== 'day';
          return (
            <button
              key={d}
              type="button"
              onClick={() => {
                setSelection(null);
                setSelectedDate(d);
              }}
              className={`flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-lg border-2 py-1 ${
                isSelected ? 'border-[#9aa6a3]' : 'border-transparent'
              }`}
            >
              <span className={`text-xs font-medium ${isSunday ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--ink-soft,#45524f)]'}`}>
                {view === 'day' ? WEEKDAYS[date.getDay()] : WEEKDAY_LETTERS[date.getDay()]}
              </span>
              <span
                className={`flex h-7 min-w-7 items-center justify-center rounded-full px-1 text-base font-semibold ${
                  d === today ? 'bg-[var(--accent,#2e6e62)] text-white' : isSunday ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--ink,#1c2624)]'
                }`}
              >
                {date.getDate()}
              </span>
            </button>
          );
        })}
      </div>

      {moving && (
        <div className="flex flex-none items-center gap-2 bg-[#fff6e5] px-3 py-2 text-sm text-[#6b4a00]">
          <span className="min-w-0 flex-1">
            Prestavljate: <strong>{patientLabel({ firstName: moving.patientFirstName, lastName: moving.patientLastName })}</strong>. Tapnite nov čas.
          </span>
          <button type="button" onClick={() => setMoving(null)} className="flex-none font-medium underline">
            Prekliči
          </button>
        </div>
      )}
      {notice && <div className="flex-none bg-[var(--ink,#1c2624)] px-3 py-2 text-sm text-white">{notice}</div>}
      {range.error && <div className="flex-none px-3 py-2 text-sm text-[var(--danger,#b3261e)]">Napaka: {range.error}</div>}

      <div className="relative flex min-h-0 flex-1 flex-col" onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
        <MobileTimeGrid
          dates={shownDates}
          events={visibleEvents}
          colorOf={(a) => (a.therapistId ? therapistById.get(a.therapistId)?.color : undefined)}
          workingPeriodsOf={workingPeriodsOf}
          selection={selection}
          ghost={
            moving
              ? {
                  date: toDateIso(new Date(moving.startsAt)),
                  startMin: new Date(moving.startsAt).getHours() * 60 + new Date(moving.startsAt).getMinutes(),
                  endMin: new Date(moving.endsAt).getHours() * 60 + new Date(moving.endsAt).getMinutes(),
                }
              : null
          }
          onEmptyTap={handleEmptyTap}
          onSelectionTap={() => {
            if (!selection) return;
            setDraft({
              startsAt: new Date(parseIso(selection.date).getTime() + selection.startMin * 60000),
              therapistId: bookingTherapistId,
              duration: selection.endMin - selection.startMin,
            });
            setSelection(null);
          }}
          onSelectionChange={(next) => {
            setSelection(next);
            if (view === 'week') setSelectedDate(next.date);
          }}
          onEventTap={(a) => {
            setSelection(null);
            if (!moving) setSelected(a);
          }}
        />

        {!moving && (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-30 flex items-center gap-3">
            <button
              type="button"
              onClick={addOnSelectedDay}
              className="pointer-events-auto min-w-0 flex-1 truncate rounded-full border border-[#d5dcdb] bg-[#f1f4f3]/95 px-5 py-3.5 text-left text-base text-[var(--ink-soft,#45524f)] shadow-md backdrop-blur"
            >
              Dodaj termin {selectedDay.getDate()}. {MONTHS_SHORT[selectedDay.getMonth()]}.
            </button>
            <button
              type="button"
              onClick={addOnSelectedDay}
              aria-label="Nov termin"
              className="pointer-events-auto flex h-14 w-14 flex-none items-center justify-center rounded-full bg-[var(--accent,#2e6e62)] text-3xl font-light text-white shadow-lg active:scale-95"
            >
              +
            </button>
          </div>
        )}
      </div>

        </>
      )}

      <nav className="grid flex-none grid-cols-3 border-t border-[var(--line,#ccd6d4)] bg-white pb-[env(safe-area-inset-bottom)]">
        <NavButton active={tab === 'calendar'} label="Koledar" icon="calendar" onClick={() => goTab('calendar')} />
        <NavButton active={tab === 'messages'} label="Sporočila" icon="chat" onClick={() => goTab('messages')} />
        <NavButton active={tab === 'scan'} label="Skeniraj" icon="scan" onClick={() => goTab('scan')} />
      </nav>

      {menuOpen && (
        <MenuDrawer
          practiceName={practiceName ?? ''}
          view={view}
          onView={(v) => {
            setView(v);
            setSelection(null);
            setMenuOpen(false);
          }}
          therapists={therapists}
          filter={filter ?? ALL}
          onFilter={(f) => {
            setFilter(f);
            setMenuOpen(false);
          }}
          onFreeSlots={() => {
            setMenuOpen(false);
            setFreeOpen(true);
          }}
          allDays={allDays}
          onAllDays={(v) => {
            setAllDays(v);
            setMenuOpen(false);
          }}
          onFullVersion={onFullVersion}
          onSignOut={onSignOut}
          onClose={() => setMenuOpen(false)}
        />
      )}

      {searchOpen && (
        <SearchSheet
          patients={patients}
          onClose={() => setSearchOpen(false)}
          onPick={(a) => {
            setSearchOpen(false);
            setSelectedDate(toDateIso(new Date(a.startsAt)));
            setSelected(a);
          }}
        />
      )}

      {freeOpen && (
        <FreeSlotsSheet
          therapists={therapists}
          initialTherapistId={bookingTherapistId ?? ''}
          schedules={schedules}
          practice={practice}
          durations={durations}
          onClose={() => setFreeOpen(false)}
          onPick={(d) => {
            setFreeOpen(false);
            setDraft(d);
          }}
        />
      )}

      {draft && (
        <MobileBookingForm
          draft={draft}
          therapists={therapists}
          patients={patients}
          blockOutsideHours={practice.blockOutsideHours}
          hoursMessage={hoursMessage}
          onCreatePatient={createPatient}
          onClose={() => setDraft(null)}
          onSave={async (fields) => {
            if (!(await isSlotStillFree(fields.therapistId, fields.startsAt, fields.endsAt, undefined, !fields.therapistId))) {
              return { error: 'Ta čas je že zaseden — izberite drugega.' };
            }
            const result = await range.createAppointment({
              patientId: fields.patientId,
              startsAt: fields.startsAt.toISOString(),
              endsAt: fields.endsAt.toISOString(),
              service: fields.service || undefined,
              notes: fields.notes || undefined,
              therapistId: fields.therapistId,
              requestConfirmation: fields.requestConfirmation,
            });
            if ('error' in result) return result;
            await assignTherapistIfMissing(fields.patientId, fields.therapistId);
            setSelectedDate(toDateIso(fields.startsAt));
            flash(`Termin shranjen: ${whenLabel(fields.startsAt)}.`);
            setDraft(null);
            return {};
          }}
        />
      )}

      {selected && (
        <AppointmentSheet
          appointment={selected}
          phone={patientById.get(selected.patientId)?.phone ?? undefined}
          therapistName={selected.therapistId ? therapistById.get(selected.therapistId)?.name : undefined}
          onClose={() => setSelected(null)}
          onConfirm={async () => {
            const result = await range.updateAppointment(selected.id, { status: 'confirmed' });
            setSelected(null);
            flash('error' in result ? `Napaka: ${result.error}` : 'Termin označen kot potrjen.');
          }}
          onCancel={async () => {
            const result = await range.updateAppointment(selected.id, { status: 'cancelled' });
            setSelected(null);
            flash('error' in result ? `Napaka: ${result.error}` : 'Termin odpovedan — pacient dobi obvestilo po e-pošti.');
          }}
          onMove={() => {
            setMoving(selected);
            setSelected(null);
          }}
        />
      )}

      {moving && moveTarget && (
        <ConfirmDialog confirmLabel="Prestavi" onCancel={() => setMoveTarget(null)} onConfirm={confirmMove}>
          Prestavim termin pacienta {patientLabel({ firstName: moving.patientFirstName, lastName: moving.patientLastName })} na {whenLabel(moveTarget)}?{' '}
          {(() => {
            const msg = hoursMessage(moveTherapistId, moveTarget, movingDuration);
            return msg ? `⚠ ${msg} ` : '';
          })()}
          Pacient dobi obvestilo o spremembi po e-pošti.
        </ConfirmDialog>
      )}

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
          Ali res želite zapustiti? Skenirani podatki niso shranjeni in se bodo izgubili. Ostanejo le, če jih shranite z gumbom na dnu strani (prevzem: »Potrdi prevzem« ali »Shrani kot osnutek in zapri«; inventura: »Shrani in zapri«).
        </ConfirmDialog>
      )}
    </div>
    </AppNavContext.Provider>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} onClick={onClick} className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--ink,#1c2624)] active:bg-[var(--bg,#eef2f1)]">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
        {children}
      </svg>
    </button>
  );
}

function MenuDrawer({
  practiceName,
  view,
  onView,
  therapists,
  filter,
  onFilter,
  onFreeSlots,
  allDays,
  onAllDays,
  onFullVersion,
  onSignOut,
  onClose,
}: {
  practiceName: string;
  view: View;
  onView: (v: View) => void;
  therapists: Therapist[];
  filter: string;
  onFilter: (f: string) => void;
  onFreeSlots: () => void;
  allDays: boolean;
  onAllDays: (v: boolean) => void;
  onFullVersion: () => void;
  onSignOut: () => void;
  onClose: () => void;
}) {
  const item = (active: boolean) =>
    `flex w-full items-center gap-3 rounded-full px-4 py-2.5 text-left text-base ${
      active ? 'bg-[var(--accent,#2e6e62)]/10 font-semibold text-[var(--accent,#2e6e62)]' : 'text-[var(--ink,#1c2624)]'
    }`;
  return (
    <div className="fixed inset-0 z-40 flex bg-black/30" onClick={onClose}>
      <div
        className="flex h-full w-[80%] max-w-xs flex-col gap-1 overflow-y-auto bg-white px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-[calc(1rem+env(safe-area-inset-top))] shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 pb-3 text-lg font-semibold text-[var(--ink,#1c2624)]">{practiceName}</div>
        <div className="px-4 pt-1 text-xs font-semibold uppercase tracking-wide text-[var(--muted,#6f7c79)]">Pogled</div>
        {(['day', '3day', 'week'] as const).map((v) => (
          <button key={v} type="button" onClick={() => onView(v)} className={item(view === v)}>
            {VIEW_LABELS[v]}
          </button>
        ))}
        {view === 'week' && (
          <label className="flex items-center justify-between gap-3 px-4 py-2 text-sm text-[var(--ink-soft,#45524f)]">
            <span>
              Prikaži vse dni v tednu
              <span className="block text-xs text-[var(--muted,#6f7c79)]">Sicer le dnevi, ko je ambulanta odprta.</span>
            </span>
            <input type="checkbox" checked={allDays} onChange={(e) => onAllDays(e.target.checked)} className="h-5 w-5 flex-none accent-[var(--accent,#2e6e62)]" />
          </label>
        )}
        {therapists.length > 0 && (
          <>
            <div className="mt-3 px-4 pt-1 text-xs font-semibold uppercase tracking-wide text-[var(--muted,#6f7c79)]">Terapevt</div>
            {therapists.map((t) => (
              <button key={t.id} type="button" onClick={() => onFilter(t.id)} className={item(filter === t.id)}>
                <span className="h-3 w-3 flex-none rounded-full" style={{ backgroundColor: t.color }} />
                {t.name}
              </button>
            ))}
            {therapists.length > 1 && (
              <button type="button" onClick={() => onFilter(ALL)} className={item(filter === ALL)}>
                <span className="h-3 w-3 flex-none rounded-full border border-[var(--muted,#6f7c79)]" />
                Vsi terapevti
              </button>
            )}
          </>
        )}
        <div className="my-3 border-t border-[#e3e8e7]" />
        <button type="button" onClick={onFreeSlots} className={item(false)}>
          Prosti termini
        </button>
        <button type="button" onClick={onFullVersion} className={item(false)}>
          Polna različica
        </button>
        <button type="button" onClick={onSignOut} className={item(false)}>
          Odjava
        </button>
      </div>
    </div>
  );
}

function Sheet({ title, subtitle, onClose, children }: { title: string; subtitle?: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[var(--bg,#eef2f1)] pt-[env(safe-area-inset-top)]">
      <div className="flex flex-none items-center justify-between bg-white px-4 py-3 shadow-sm">
        <div className="min-w-0">
          <div className="text-base font-semibold text-[var(--ink,#1c2624)]">{title}</div>
          {subtitle && <div className="truncate text-sm text-[var(--ink-soft,#45524f)]">{subtitle}</div>}
        </div>
        <button type="button" onClick={onClose} className="h-10 w-10 flex-none text-xl text-[var(--ink-soft,#45524f)]" aria-label="Zapri">
          ✕
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">{children}</div>
    </div>
  );
}

function SearchSheet({
  patients,
  onClose,
  onPick,
}: {
  patients: ReturnType<typeof usePatients>['patients'];
  onClose: () => void;
  onPick: (a: AppointmentWithPatient) => void;
}) {
  const [query, setQuery] = useState('');
  const { results, loading } = useAppointmentSearch(query, patients);
  const now = Date.now();
  // Upcoming first (soonest), then past ones (latest first).
  const sorted = [...results.filter((a) => Date.parse(a.endsAt) >= now), ...results.filter((a) => Date.parse(a.endsAt) < now).reverse()];
  return (
    <Sheet title="Iskanje terminov" onClose={onClose}>
      <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Ime ali priimek pacienta …" className={inputClass} autoFocus />
      {loading && <p className="px-1 text-sm text-[var(--muted,#6f7c79)]">Iščem …</p>}
      {!loading && query.trim() && sorted.length === 0 && <p className="px-1 text-sm text-[var(--muted,#6f7c79)]">Ni terminov.</p>}
      {sorted.length > 0 && (
        <ul className="flex flex-col divide-y divide-[#e3e8e7] overflow-hidden rounded-xl bg-white shadow-sm">
          {sorted.map((a) => {
            const start = new Date(a.startsAt);
            const past = Date.parse(a.endsAt) < now;
            return (
              <li key={a.id}>
                <button type="button" onClick={() => onPick(a)} className={`flex w-full items-center gap-3 px-3 py-2.5 text-left ${past ? 'opacity-60' : ''}`}>
                  <div className="w-24 flex-none text-sm text-[var(--ink,#1c2624)]">
                    {start.getDate()}. {start.getMonth() + 1}. {start.getFullYear() !== new Date().getFullYear() ? start.getFullYear() : ''}
                    <div className="text-xs text-[var(--muted,#6f7c79)]">{hhmm(start)}</div>
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-base text-[var(--ink,#1c2624)]">
                      {a.patientLastName} {a.patientFirstName}
                    </div>
                    <div className="truncate text-xs text-[var(--muted,#6f7c79)]">{[a.service, APPOINTMENT_STATUS_META[a.status].label].filter(Boolean).join(' · ')}</div>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
  );
}

function FreeSlotsSheet({
  therapists,
  initialTherapistId,
  schedules,
  practice,
  durations,
  onClose,
  onPick,
}: {
  therapists: Therapist[];
  initialTherapistId: string;
  schedules: Map<string, Schedule>;
  practice: PracticeSchedule;
  durations: number[];
  onClose: () => void;
  onPick: (draft: BookingDraft) => void;
}) {
  const [therapistId, setTherapistId] = useState(initialTherapistId);
  const [duration, setDuration] = useState(30);
  const [fromDate, setFromDate] = useState(() => toDateIso(new Date()));
  const [days, setDays] = useState(DAYS_STEP);
  const free = useFreeSlots(therapistId || null, duration, fromDate, days, therapistId ? schedules.get(therapistId) : undefined, practice);

  return (
    <Sheet title="Prosti termini" subtitle="Tapnite čas za nov termin" onClose={onClose}>
      <div className="grid flex-none grid-cols-2 gap-2 rounded-xl bg-white p-3 shadow-sm">
        {therapists.length > 0 && (
          <label className={`${labelClass} col-span-2`}>
            Terapevt
            <select value={therapistId} onChange={(e) => setTherapistId(e.target.value)} className={inputClass}>
              {therapists.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className={labelClass}>
          Trajanje
          <select value={duration} onChange={(e) => setDuration(Number(e.target.value))} className={inputClass}>
            {durationOptions(durations, duration).map((m) => (
              <option key={m} value={m}>
                {m} min
              </option>
            ))}
          </select>
        </label>
        <label className={labelClass}>
          Od dne
          <input
            type="date"
            value={fromDate}
            min={toDateIso(new Date())}
            onChange={(e) => {
              if (!e.target.value) return;
              setFromDate(e.target.value);
              setDays(DAYS_STEP);
            }}
            className={inputClass}
          />
        </label>
      </div>
      {free.error && <p className="text-sm text-[var(--danger,#b3261e)]">Napaka: {free.error}</p>}
      {free.loading && free.freeDays.length === 0 ? (
        <p className="px-1 text-sm text-[var(--muted,#6f7c79)]">Iščem proste termine …</p>
      ) : free.freeDays.length === 0 ? (
        <p className="px-1 text-sm text-[var(--muted,#6f7c79)]">V tem obdobju ni prostega termina.</p>
      ) : (
        free.freeDays.map((day) => (
          <FreeDayCard
            key={day.date}
            date={day.date}
            slots={day.slots}
            onPick={(startsAt) => onPick({ startsAt, therapistId: therapistId || null, duration })}
          />
        ))
      )}
      <button
        type="button"
        onClick={() => setDays((d) => d + DAYS_STEP)}
        className="flex-none rounded-xl border border-[var(--line,#ccd6d4)] bg-white py-2.5 text-sm font-medium text-[var(--accent,#2e6e62)]"
      >
        Pokaži naslednjih {DAYS_STEP} dni
      </button>
    </Sheet>
  );
}

function FreeDayCard({ date, slots, onPick }: { date: string; slots: Date[]; onPick: (d: Date) => void }) {
  const [expanded, setExpanded] = useState(false);
  const LIMIT = 12;
  const shown = expanded ? slots : slots.slice(0, LIMIT);
  return (
    <div className="flex-none rounded-xl bg-white p-3 shadow-sm">
      <div className="mb-2 flex items-baseline justify-between">
        <h3 className="text-sm font-semibold text-[var(--ink,#1c2624)]">{dayHeading(date)}</h3>
        <span className="text-xs text-[var(--muted,#6f7c79)]">{slots.length} prostih</span>
      </div>
      <div className="grid grid-cols-4 gap-2">
        {shown.map((s) => (
          <button
            key={s.getTime()}
            type="button"
            onClick={() => onPick(s)}
            className="rounded-lg border border-[var(--accent,#2e6e62)] py-2 text-sm font-medium text-[var(--accent,#2e6e62)] active:bg-[var(--accent,#2e6e62)] active:text-white"
          >
            {hhmm(s)}
          </button>
        ))}
      </div>
      {slots.length > LIMIT && (
        <button type="button" onClick={() => setExpanded((e) => !e)} className="mt-2 text-xs font-medium text-[var(--accent,#2e6e62)]">
          {expanded ? 'Manj' : `Še ${slots.length - LIMIT} …`}
        </button>
      )}
    </div>
  );
}

function AppointmentSheet({
  appointment: a,
  phone,
  therapistName,
  onClose,
  onConfirm,
  onCancel,
  onMove,
}: {
  appointment: AppointmentWithPatient;
  phone?: string;
  therapistName?: string;
  onClose: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  onMove: () => void;
}) {
  const [askCancel, setAskCancel] = useState(false);
  const start = new Date(a.startsAt);
  const end = new Date(a.endsAt);
  const cancelled = a.status === 'cancelled';
  const past = end.getTime() < Date.now();
  const meta = APPOINTMENT_STATUS_META[a.status];
  return (
    <div className="fixed inset-0 z-40 flex items-end bg-black/30" onClick={onClose}>
      <div className="w-full rounded-t-3xl bg-white p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--line,#ccd6d4)]" />
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xl font-semibold text-[var(--ink,#1c2624)]">
              {a.patientLastName} {a.patientFirstName}
            </div>
            <div className="text-sm text-[var(--ink-soft,#45524f)]">
              {dayHeading(toDateIso(start))}, {hhmm(start)}–{hhmm(end)}
            </div>
            <div className="text-sm text-[var(--ink-soft,#45524f)]">
              {[a.service, therapistName, a.source === 'online' ? 'spletno naročilo' : null].filter(Boolean).join(' · ')}
            </div>
          </div>
          <span className={`flex-none rounded-full px-2 py-0.5 text-xs ${meta.pillClass}`}>{meta.label}</span>
        </div>
        {a.notes && <p className="mt-2 whitespace-pre-wrap text-sm text-[var(--ink-soft,#45524f)]">{a.notes}</p>}
        {phone && <p className="mt-2 text-sm text-[var(--ink-soft,#45524f)]">{phone}</p>}
        <div className="mt-4 grid grid-cols-2 gap-2">
          {phone && (
            <a href={`tel:${phone}`} className="rounded-full bg-[var(--accent,#2e6e62)] py-2.5 text-center text-sm font-medium text-white">
              Pokliči
            </a>
          )}
          {!cancelled && !past && a.status !== 'confirmed' && (
            <button type="button" onClick={onConfirm} className="rounded-full border border-[var(--line,#ccd6d4)] py-2.5 text-sm text-[var(--ink,#1c2624)]">
              Potrjen
            </button>
          )}
          {!cancelled && !past && (
            <button type="button" onClick={onMove} className="rounded-full border border-[var(--line,#ccd6d4)] py-2.5 text-sm text-[var(--ink,#1c2624)]">
              Prestavi
            </button>
          )}
          {!cancelled && !past && (
            <button type="button" onClick={() => setAskCancel(true)} className="rounded-full border border-[#e8b4b0] py-2.5 text-sm text-[var(--danger,#b3261e)]">
              Odpovej
            </button>
          )}
        </div>
      </div>
      {askCancel && (
        <div onClick={(e) => e.stopPropagation()}>
          <ConfirmDialog
            confirmLabel="Odpovej termin"
            onCancel={() => setAskCancel(false)}
            onConfirm={() => {
              setAskCancel(false);
              onCancel();
            }}
          >
            Odpovem termin {a.patientLastName} {a.patientFirstName}, {whenLabel(start)}? Pacient dobi obvestilo o odpovedi po e-pošti.
          </ConfirmDialog>
        </div>
      )}
    </div>
  );
}

function NavButton({
  active,
  label,
  disabled,
  icon,
  onClick,
}: {
  active: boolean;
  label: string;
  disabled?: boolean;
  icon: 'calendar' | 'chat' | 'scan';
  onClick?: () => void;
}) {
  const paths: Record<typeof icon, ReactElement> = {
    calendar: (
      <>
        <rect x="3" y="5" width="18" height="16" rx="2" />
        <path d="M3 10h18M8 3v4M16 3v4" />
      </>
    ),
    chat: <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />,
    scan: <path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M11 8v8M14 8v8M17 8v8" />,
  };
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex flex-col items-center gap-0.5 py-1.5 text-[11px] ${
        active ? 'font-semibold text-[var(--accent,#2e6e62)]' : disabled ? 'text-[#b6c0be]' : 'text-[var(--ink-soft,#45524f)]'
      }`}
    >
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        {paths[icon]}
      </svg>
      {label}
      {disabled && <span className="-mt-0.5 text-[9px]">kmalu</span>}
    </button>
  );
}
