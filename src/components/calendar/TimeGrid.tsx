import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import type { AppointmentWithPatient } from '../../hooks/useAppointments';
import { layoutOverlappingEvents } from '../../lib/calendarLayout';
import type { Period } from '../../lib/workingHours';
import { AppointmentChip } from './AppointmentChip';

// Full 24-hour range, Google-Calendar-style — the grid used to stop at
// business hours (07-20) with no scroll, but Gregor asked for every hour
// to be reachable via vertical scroll instead, inside a frame whose own
// dimensions stay fixed across Day/Week/Month (see Calendar.tsx, which
// gives this component a fixed-height flex ancestor via h-screen).
export const GRID_START_HOUR = 0;
export const GRID_END_HOUR = 24;
// px per hour — 64 so a 30-minute appointment shows two lines, name and time
// (Gregor, 2026-11-10; it was 56). 15-minute ones use one line.
const HOUR_HEIGHT = 64;
// Where the grid's scroll position opens by default — the old business-hours
// window, now that 00-24 all exist but midnight isn't a useful starting
// scroll position, same as Google Calendar's own default scroll-into-view.
const DEFAULT_SCROLL_HOUR = 7;

export interface TimeGridColumn {
  key: string;
  /** Plain therapist name for Day view; Week view passes a richer node
      (weekday + circled date number, matching the mockup's "today"
      highlight) — see Calendar.tsx's weekColumns construction. */
  label: ReactNode;
  dateIso: string;
  events: AppointmentWithPatient[];
  /** Day view: the therapist's own color, shown as a header dot and used
      as every chip's color in that column. Week view leaves this unset —
      colors there come from `resolveEventColor` (per-appointment therapist
      lookup) instead, since a Week column is a day, not a resource. */
  accentColor?: string;
  /** Working hours for this column's day (lib/workingHours.ts) — the rest of
      the day is shaded. Undefined = no shading (e.g. Week view, everyone). */
  workingPeriods?: Period[];
  /** Shown under the header, e.g. "Dopust" on an absence day. */
  offLabel?: string;
}

interface TimeGridProps {
  columns: TimeGridColumn[];
  /** Week view only — resolves each chip's color from its own
      appointment's therapistId, since the column itself (a day) carries no
      single color. Day view omits this; TimeGrid falls back to the
      column's own accentColor. */
  resolveEventColor?: (appointment: AppointmentWithPatient) => string | undefined;
  onSlotClick: (columnKey: string, dateIso: string, timeHHmm: string) => void;
  onEventClick: (appointment: AppointmentWithPatient) => void;
  /** Called instead of onSlotClick when the clicked slot's own date/time
      has already passed — Calendar.tsx uses this to flash a notice rather
      than opening the create modal at all, since a past appointment can
      never actually be saved (see AppointmentModal's own handleSubmit
      guard). */
  onPastSlotClick?: () => void;
  /** An outlined block for the appointment being booked (the patient
   *  record's booking window — TherapistWeekPicker). */
  highlight?: { dateIso: string; startMin: number; endMin: number; label: string; color?: string };
  /** Narrower columns for a week inside a dialog (default 150 px). */
  minColumnWidth?: number;
  /** Where the hour body opens scrolled to, in minutes (default 07:00). */
  scrollToMinutes?: number;
}

/** The parts of the day outside the working periods (shaded in the grid). */
function offHourBands(periods: Period[]): Period[] {
  const bands: Period[] = [];
  let cursor = GRID_START_HOUR * 60;
  for (const p of [...periods].sort((a, b) => a.startMin - b.startMin)) {
    if (p.startMin > cursor) bands.push({ startMin: cursor, endMin: p.startMin });
    cursor = Math.max(cursor, p.endMin);
  }
  if (cursor < GRID_END_HOUR * 60) bands.push({ startMin: cursor, endMin: GRID_END_HOUR * 60 });
  return bands;
}

function minutesOfDay(iso: string): number {
  const d = new Date(iso);
  return d.getHours() * 60 + d.getMinutes();
}

/** An appointment's end in minutes of the column's day — 24:00 when it ends
 *  at or after midnight (it used to read as e.g. 00:30 and draw as 15 min,
 *  missing overlaps — code review 2026-12-08). */
function endMinutesOn(iso: string, dateIso: string): number {
  const d = new Date(iso);
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return day > dateIso ? 24 * 60 : d.getHours() * 60 + d.getMinutes();
}

/** "GMT+01" in winter, "GMT+02" in summer (it was fixed text). */
function gmtLabel(): string {
  const offset = -new Date().getTimezoneOffset();
  const h = Math.floor(Math.abs(offset) / 60);
  const m = Math.abs(offset) % 60;
  return `GMT${offset < 0 ? '-' : '+'}${String(h).padStart(2, '0')}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

// Local-getter formatting, not `.toISOString().slice(0, 10)` — the latter
// round-trips through UTC and would misreport "today" during the local
// 00:00-02:00 window in Slovenia's UTC+1/+2 timezone. Same fix applied to
// Calendar.tsx's own date helpers, which had a worse (always-wrong, not
// just near-midnight) form of this same bug.
function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function nowOffsetPx(): number {
  const now = new Date();
  return ((now.getHours() * 60 + now.getMinutes() - GRID_START_HOUR * 60) / 60) * HOUR_HEIGHT;
}

// Renders both the (sticky) header row and the scrollable hour body inside
// one shared `overflow-auto` ancestor — `position: sticky` pins the header
// to the top of that scroll container on the vertical axis while still
// panning with it horizontally, so the two rows can never drift out of
// alignment the way two independently-scrolled containers would.
export function TimeGrid({
  columns,
  resolveEventColor,
  onSlotClick,
  onEventClick,
  onPastSlotClick,
  highlight,
  minColumnWidth = 150,
  scrollToMinutes = DEFAULT_SCROLL_HOUR * 60,
}: TimeGridProps) {
  const hours: number[] = [];
  for (let h = GRID_START_HOUR; h < GRID_END_HOUR; h++) hours.push(h);
  const gridHeight = (GRID_END_HOUR - GRID_START_HOUR) * HOUR_HEIGHT;
  const today = todayIso();
  const nowY = nowOffsetPx();
  const scrollRef = useRef<HTMLDivElement>(null);
  const rangeKey = columns.map((c) => c.dateIso).join(',');

  // Opens scrolled to business hours rather than midnight — only on
  // mount/when the visible date range actually changes (Day/Week
  // navigation), not on every re-render (appointment edits, etc.), so it
  // never fights a scroll position the user has already set by hand.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: (scrollToMinutes / 60) * HOUR_HEIGHT });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeKey]);

  function handleColumnClick(e: MouseEvent<HTMLDivElement>, column: TimeGridColumn) {
    const rect = e.currentTarget.getBoundingClientRect();
    const offsetY = e.clientY - rect.top;
    const rawMinutes = GRID_START_HOUR * 60 + (offsetY / HOUR_HEIGHT) * 60;
    const snapped = Math.min(Math.max(Math.round(rawMinutes / 15) * 15, GRID_START_HOUR * 60), GRID_END_HOUR * 60 - 15);
    const hh = String(Math.floor(snapped / 60)).padStart(2, '0');
    const mm = String(snapped % 60).padStart(2, '0');
    const slotStart = new Date(`${column.dateIso}T${hh}:${mm}:00`);
    if (slotStart.getTime() < Date.now()) {
      onPastSlotClick?.();
      return;
    }
    onSlotClick(column.key, column.dateIso, `${hh}:${mm}`);
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)]">
      <div ref={scrollRef} className="flex-1 overflow-auto">
        <div className="flex min-w-fit flex-col">
          <div className="sticky top-0 z-20 flex flex-none bg-[var(--surface,#fff)]">
            <div
              className="flex h-14 flex-none items-center justify-center border-b border-[var(--line,#ccd6d4)]"
              style={{ width: 52 }}
            >
              <span className="text-[9px] text-[var(--muted,#6f7c79)]">{gmtLabel()}</span>
            </div>
            {columns.map((column) => (
              <div
                key={column.key}
                className="flex h-14 flex-1 items-center justify-center gap-1.5 border-b border-l border-[var(--line,#ccd6d4)] px-2"
                style={{ minWidth: minColumnWidth }}
              >
                {column.accentColor && (
                  <span className="h-2 w-2 flex-none rounded-full" style={{ backgroundColor: column.accentColor }} />
                )}
                <div className="flex min-w-0 flex-col items-center">
                  {typeof column.label === 'string' ? (
                    <span className="truncate text-xs font-semibold text-[var(--ink,#1c2624)]">{column.label}</span>
                  ) : (
                    column.label
                  )}
                  {column.offLabel && <span className="text-[10px] font-semibold text-[var(--danger,#b3261e)]">{column.offLabel}</span>}
                </div>
              </div>
            ))}
          </div>

          <div className="flex flex-none">
            <div className="flex-none" style={{ width: 52 }}>
              {hours.map((h) => (
                <div
                  key={h}
                  className="border-b border-[var(--line,#eef2f1)] pr-1.5 text-right text-[11px] text-[var(--muted,#6f7c79)]"
                  style={{ height: HOUR_HEIGHT }}
                >
                  {String(h).padStart(2, '0')}:00
                </div>
              ))}
            </div>

            {columns.map((column) => {
              const laidOut = layoutOverlappingEvents(
                column.events.map((a) => ({ id: a.id, startMinutes: minutesOfDay(a.startsAt), endMinutes: endMinutesOn(a.endsAt, column.dateIso) }))
              );
              // How much of this column is already in the past — the
              // whole column for an earlier day, everything above the
              // "now" line for today, nothing for a future day. Purely a
              // visual cue (a faint tint); handleColumnClick's own
              // Date.now() check is what actually blocks the click,
              // matching Gregor's explicit request for both together.
              const pastBoundaryY =
                column.dateIso < today ? gridHeight : column.dateIso === today ? Math.min(Math.max(nowY, 0), gridHeight) : 0;
              return (
                <div
                  key={column.key}
                  className="relative flex-1 cursor-pointer border-l border-[var(--line,#ccd6d4)]"
                  style={{ height: gridHeight, minWidth: minColumnWidth }}
                  onClick={(e) => handleColumnClick(e, column)}
                >
                  {column.workingPeriods &&
                    offHourBands(column.workingPeriods).map((band) => (
                      <div
                        key={band.startMin}
                        className="pointer-events-none absolute left-0 right-0"
                        style={{
                          top: ((band.startMin - GRID_START_HOUR * 60) / 60) * HOUR_HEIGHT,
                          height: ((band.endMin - band.startMin) / 60) * HOUR_HEIGHT,
                          background: 'repeating-linear-gradient(135deg, rgba(28,38,36,0.07) 0 6px, rgba(28,38,36,0.03) 6px 12px)',
                        }}
                      />
                    ))}
                  {pastBoundaryY > 0 && (
                    <div
                      className="pointer-events-none absolute left-0 right-0 top-0 bg-[rgba(28,38,36,0.04)]"
                      style={{ height: pastBoundaryY }}
                    />
                  )}
                  {hours.map((h, i) => (
                    <div
                      key={h}
                      className="pointer-events-none absolute left-0 right-0 border-b border-[var(--line,#eef2f1)]"
                      style={{ top: i * HOUR_HEIGHT }}
                    />
                  ))}
                  {column.dateIso === today && nowY >= 0 && nowY <= gridHeight && (
                    <div className="pointer-events-none absolute left-0 right-0 z-10" style={{ top: nowY }}>
                      <div
                        className="absolute h-2.5 w-2.5 rounded-full bg-[var(--danger,#b3261e)]"
                        style={{ left: -5, top: -4.5 }}
                      />
                      <div className="border-t-2 border-[var(--danger,#b3261e)]" />
                    </div>
                  )}
                  {highlight && highlight.dateIso === column.dateIso && (
                    <div
                      className="pointer-events-none absolute left-0.5 right-0.5 z-[15] overflow-hidden rounded-md border-2 border-dashed px-1.5 py-0.5 text-[11px] font-semibold leading-tight text-[var(--ink,#1c2624)]"
                      style={{
                        top: ((highlight.startMin - GRID_START_HOUR * 60) / 60) * HOUR_HEIGHT,
                        height: Math.max(((highlight.endMin - highlight.startMin) / 60) * HOUR_HEIGHT, 22),
                        borderColor: highlight.color ?? 'var(--accent,#2e6e62)',
                        background: 'rgba(255,255,255,0.85)',
                      }}
                    >
                      {highlight.label}
                    </div>
                  )}
                  {column.events.map((appt) => {
                    const layout = laidOut.find((l) => l.id === appt.id);
                    const startM = Math.max(minutesOfDay(appt.startsAt), GRID_START_HOUR * 60);
                    const endM = Math.max(endMinutesOn(appt.endsAt, column.dateIso), startM + 15);
                    const top = ((startM - GRID_START_HOUR * 60) / 60) * HOUR_HEIGHT;
                    const height = ((endM - startM) / 60) * HOUR_HEIGHT;
                    const columnCount = layout?.columnCount ?? 1;
                    const columnIndex = layout?.columnIndex ?? 0;
                    const widthPct = 100 / columnCount;
                    return (
                      <AppointmentChip
                        key={appt.id}
                        appointment={appt}
                        color={resolveEventColor?.(appt) ?? column.accentColor}
                        style={{
                          position: 'absolute',
                          top,
                          height: Math.max(height, 22),
                          left: `${columnIndex * widthPct}%`,
                          width: `calc(${widthPct}% - 2px)`,
                        }}
                        onClick={(e) => {
                          e.stopPropagation();
                          onEventClick(appt);
                        }}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
