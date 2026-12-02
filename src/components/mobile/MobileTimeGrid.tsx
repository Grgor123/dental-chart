import { useEffect, useRef, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { AppointmentWithPatient } from '../../hooks/useAppointments';
import { layoutOverlappingEvents } from '../../lib/calendarLayout';
import { lightShade } from '../../lib/therapistColors';
import { toDateIso, type Period } from '../../lib/workingHours';

// The phone calendar's time grid (Gregor, 2026-12-01: "like the Google /
// Samsung calendar app"): narrow day columns, hour lines with dotted half
// hours, the "now" line, small coloured blocks. First tap on an empty spot
// marks a 30-minute box with "+"; tapping the box opens the new appointment.

export const MOBILE_HOUR_HEIGHT = 56;
export const MOBILE_GUTTER = 34;
const NEUTRAL = '#9CA3AF';

export interface GridSelection {
  date: string;
  startMin: number;
  endMin: number;
}

interface MobileTimeGridProps {
  dates: string[];
  events: AppointmentWithPatient[];
  colorOf: (a: AppointmentWithPatient) => string | undefined;
  /** Bookable periods per date — the rest is shaded. Undefined = no shading. */
  workingPeriodsOf?: (date: string) => Period[] | undefined;
  selection: GridSelection | null;
  /** The appointment being moved, drawn as a dashed outline. */
  ghost?: GridSelection | null;
  onEmptyTap: (date: string, startMin: number) => void;
  onSelectionTap: () => void;
  /** The box was dragged: moved, or its start / end changed (15-min steps). */
  onSelectionChange: (selection: GridSelection) => void;
  onEventTap: (a: AppointmentWithPatient) => void;
}

function minutesOf(iso: string): number {
  const d = new Date(iso);
  return d.getHours() * 60 + d.getMinutes();
}

function offBands(periods: Period[]): Period[] {
  const bands: Period[] = [];
  let cursor = 0;
  for (const p of [...periods].sort((a, b) => a.startMin - b.startMin)) {
    if (p.startMin > cursor) bands.push({ startMin: cursor, endMin: p.startMin });
    cursor = Math.max(cursor, p.endMin);
  }
  if (cursor < 1440) bands.push({ startMin: cursor, endMin: 1440 });
  return bands;
}

const y = (min: number) => (min / 60) * MOBILE_HOUR_HEIGHT;
const SNAP = 15;
const fmt = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export function MobileTimeGrid({
  dates,
  events,
  colorOf,
  workingPeriodsOf,
  selection,
  ghost,
  onEmptyTap,
  onSelectionTap,
  onSelectionChange,
  onEventTap,
}: MobileTimeGridProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const today = toDateIso(new Date());
  const now = new Date();
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const narrow = dates.length > 3;

  // Opens at 07:00 (once), like the desktop calendar.
  useEffect(() => {
    scrollRef.current?.scrollTo({ top: y(7 * 60) - 8 });
  }, []);

  // Dragging the selection box or its handles. Pointer capture keeps the
  // moves coming while the finger leaves the box; a press that hardly moved
  // is a tap (opens the new appointment).
  const columnsRef = useRef<HTMLDivElement>(null);
  function startDrag(e: ReactPointerEvent<HTMLElement>, mode: 'move' | 'start' | 'end') {
    if (!selection) return;
    e.stopPropagation();
    e.preventDefault();
    const origin = { x: e.clientX, y: e.clientY };
    const initial = selection;
    const length = initial.endMin - initial.startMin;
    let moved = false;
    let latest = initial;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const onMove = (ev: PointerEvent) => {
      const dy = ev.clientY - origin.y;
      if (!moved && Math.abs(dy) < 6 && Math.abs(ev.clientX - origin.x) < 6) return;
      moved = true;
      const delta = Math.round(((dy / MOBILE_HOUR_HEIGHT) * 60) / SNAP) * SNAP;
      let next: GridSelection = initial;
      if (mode === 'start') {
        next = { ...initial, startMin: Math.min(Math.max(initial.startMin + delta, 0), initial.endMin - SNAP) };
      } else if (mode === 'end') {
        next = { ...initial, endMin: Math.max(Math.min(initial.endMin + delta, 1440), initial.startMin + SNAP) };
      } else {
        const startMin = Math.min(Math.max(initial.startMin + delta, 0), 1440 - length);
        let date = initial.date;
        const rect = columnsRef.current?.getBoundingClientRect();
        if (rect && dates.length > 1) {
          const width = (rect.width - MOBILE_GUTTER) / dates.length;
          const index = Math.floor((ev.clientX - rect.left - MOBILE_GUTTER) / width);
          date = dates[Math.min(Math.max(index, 0), dates.length - 1)];
        }
        next = { date, startMin, endMin: startMin + length };
      }
      if (next.date !== latest.date || next.startMin !== latest.startMin || next.endMin !== latest.endMin) {
        latest = next;
        onSelectionChange(next);
      }
    };
    const onUp = () => {
      target.removeEventListener('pointermove', onMove);
      target.removeEventListener('pointerup', onUp);
      target.removeEventListener('pointercancel', onUp);
      if (!moved && mode === 'move') onSelectionTap();
    };
    target.addEventListener('pointermove', onMove);
    target.addEventListener('pointerup', onUp);
    target.addEventListener('pointercancel', onUp);
  }

  function handleColumnTap(e: MouseEvent<HTMLDivElement>, date: string) {
    const rect = e.currentTarget.getBoundingClientRect();
    const raw = ((e.clientY - rect.top) / MOBILE_HOUR_HEIGHT) * 60;
    const startMin = Math.min(Math.max(Math.floor(raw / 30) * 30, 0), 1410);
    if (selection && selection.date === date && raw >= selection.startMin && raw < selection.endMin) {
      onSelectionTap();
      return;
    }
    onEmptyTap(date, startMin);
  }

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-white">
      <div ref={columnsRef} className="relative flex" style={{ height: y(1440) }}>
        <div className="relative flex-none" style={{ width: MOBILE_GUTTER }}>
          {Array.from({ length: 23 }, (_, i) => i + 1).map((h) => (
            <span
              key={h}
              className="absolute right-1.5 -translate-y-1/2 text-[11px] text-[var(--muted,#6f7c79)]"
              style={{ top: y(h * 60) }}
            >
              {h}
            </span>
          ))}
        </div>
        {dates.map((date) => {
          const dayEvents = events.filter((a) => toDateIso(new Date(a.startsAt)) === date);
          const laid = layoutOverlappingEvents(
            dayEvents.map((a) => ({ id: a.id, startMinutes: minutesOf(a.startsAt), endMinutes: Math.max(minutesOf(a.endsAt), minutesOf(a.startsAt) + 15) }))
          );
          const periods = workingPeriodsOf?.(date);
          const pastHeight = date < today ? y(1440) : date === today ? y(nowMin) : 0;
          return (
            <div
              key={date}
              className="relative min-w-0 flex-1 border-l border-[#e3e8e7]"
              onClick={(e) => handleColumnTap(e, date)}
            >
              {periods &&
                offBands(periods).map((b) => (
                  <div
                    key={b.startMin}
                    className="pointer-events-none absolute inset-x-0 bg-[#f3f5f5]"
                    style={{ top: y(b.startMin), height: y(b.endMin - b.startMin) }}
                  />
                ))}
              {pastHeight > 0 && (
                <div className="pointer-events-none absolute inset-x-0 top-0 bg-[rgba(28,38,36,0.025)]" style={{ height: pastHeight }} />
              )}
              {Array.from({ length: 24 }, (_, h) => (
                <div key={h} className="pointer-events-none absolute inset-x-0" style={{ top: y(h * 60), height: MOBILE_HOUR_HEIGHT }}>
                  <div className="border-t border-[#e3e8e7]" />
                  <div className="absolute inset-x-0 border-t border-dotted border-[#e3e8e7]" style={{ top: MOBILE_HOUR_HEIGHT / 2 }} />
                </div>
              ))}
              {date === today && (
                <div className="pointer-events-none absolute inset-x-0 z-20" style={{ top: y(nowMin) }}>
                  <div className="absolute -left-1 -top-[4px] h-2 w-2 rounded-full bg-[var(--danger,#b3261e)]" />
                  <div className="border-t-2 border-[var(--danger,#b3261e)]" />
                </div>
              )}
              {ghost && ghost.date === date && (
                <div
                  className="pointer-events-none absolute inset-x-0.5 z-10 rounded-md border-2 border-dashed border-[#c9a13b] bg-[#fff6e5]/70"
                  style={{ top: y(ghost.startMin), height: Math.max(y(ghost.endMin - ghost.startMin), 18) }}
                />
              )}
              {dayEvents.map((a) => {
                const l = laid.find((x) => x.id === a.id);
                const start = minutesOf(a.startsAt);
                const end = Math.max(minutesOf(a.endsAt), start + 15);
                const count = l?.columnCount ?? 1;
                const index = l?.columnIndex ?? 0;
                const accent = colorOf(a) || NEUTRAL;
                const cancelled = a.status === 'cancelled';
                const confirmed = a.status === 'confirmed';
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onEventTap(a);
                    }}
                    className={`absolute z-10 overflow-hidden rounded-[5px] px-1 py-0.5 text-left leading-tight text-[var(--ink,#1c2624)] ${
                      cancelled ? 'opacity-45' : ''
                    }`}
                    style={{
                      top: y(start) + 1,
                      height: Math.max(y(end - start) - 2, 16),
                      left: `calc(${(index * 100) / count}% + 1px)`,
                      width: `calc(${100 / count}% - 2px)`,
                      backgroundColor: lightShade(accent),
                      borderLeft: `3px solid ${accent}`,
                      borderStyle: a.status === 'sent' ? 'dashed' : undefined,
                    }}
                  >
                    <span className={`block break-words ${narrow ? 'text-[10px]' : 'text-xs font-medium'} ${cancelled ? 'line-through' : ''}`}>
                      {confirmed && <span className="text-[#1e8e3e]">✓ </span>}
                      {cancelled && <span className="text-[#e0231c]">✕ </span>}
                      {narrow ? a.patientLastName : `${a.patientLastName} ${a.patientFirstName}`}
                    </span>
                    {!narrow && (
                      <span className="block truncate text-[11px] text-[var(--ink-soft,#45524f)]">
                        {new Date(a.startsAt).toLocaleTimeString('sl-SI', { hour: '2-digit', minute: '2-digit' })}
                        {a.service ? ` · ${a.service}` : ''}
                      </span>
                    )}
                  </button>
                );
              })}
              {selection && selection.date === date && (
                <div
                  className="absolute inset-x-0.5 z-[25] flex touch-none items-center justify-center rounded-md border-2 border-[var(--accent,#2e6e62)] bg-[var(--accent,#2e6e62)]/15 text-xl font-light text-[var(--accent,#2e6e62)]"
                  style={{ top: y(selection.startMin), height: y(selection.endMin - selection.startMin) }}
                  data-no-swipe
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => startDrag(e, 'move')}
                >
                  <span className="pointer-events-none text-[11px] font-medium leading-tight">
                    {fmt(selection.startMin)}–{fmt(selection.endMin)}
                  </span>
                  {/* Handles (Google Calendar): top = start, bottom = end. */}
                  <span
                    className="absolute -top-[7px] left-1.5 h-3.5 w-3.5 touch-none rounded-full border-2 border-[var(--accent,#2e6e62)] bg-white"
                    onPointerDown={(e) => startDrag(e, 'start')}
                  />
                  <span
                    className="absolute -bottom-[7px] right-1.5 h-3.5 w-3.5 touch-none rounded-full border-2 border-[var(--accent,#2e6e62)] bg-white"
                    onPointerDown={(e) => startDrag(e, 'end')}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
