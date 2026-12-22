// Period choice shared by the "Poročila" tabs: a preset or own dates.
// `to` is EXCLUSIVE (the day after the last day), so a month is [1st, 1st of next).

export interface Period {
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD, exclusive
}

export type PresetKey = 'this-month' | 'last-month' | 'this-year' | 'last-year' | 'custom';

const PRESETS: { key: PresetKey; label: string }[] = [
  { key: 'this-month', label: 'Ta mesec' },
  { key: 'last-month', label: 'Prejšnji mesec' },
  { key: 'this-year', label: 'Letos' },
  { key: 'last-year', label: 'Lani' },
  { key: 'custom', label: 'Po meri' },
];

export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDaysIso(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return isoDate(new Date(y, m - 1, d + days));
}

export function presetPeriod(key: Exclude<PresetKey, 'custom'>, today = new Date()): Period {
  const y = today.getFullYear();
  const m = today.getMonth();
  switch (key) {
    case 'this-month':
      return { from: isoDate(new Date(y, m, 1)), to: isoDate(new Date(y, m + 1, 1)) };
    case 'last-month':
      return { from: isoDate(new Date(y, m - 1, 1)), to: isoDate(new Date(y, m, 1)) };
    case 'this-year':
      return { from: isoDate(new Date(y, 0, 1)), to: isoDate(new Date(y + 1, 0, 1)) };
    case 'last-year':
      return { from: isoDate(new Date(y - 1, 0, 1)), to: isoDate(new Date(y, 0, 1)) };
  }
}

/** The equally long period just before (for "compared with …"). */
export function previousPeriod(p: Period): Period {
  const [fy, fm, fd] = p.from.split('-').map(Number);
  const [ty, tm, td] = p.to.split('-').map(Number);
  // Whole months stay whole months (Feb vs Jan has a different number of days).
  if (fd === 1 && td === 1) {
    const months = (ty - fy) * 12 + (tm - fm);
    return { from: isoDate(new Date(fy, fm - 1 - months, 1)), to: p.from };
  }
  const days = Math.round((new Date(ty, tm - 1, td).getTime() - new Date(fy, fm - 1, fd).getTime()) / 86_400_000);
  return { from: addDaysIso(p.from, -days), to: p.from };
}

export function periodLabel(p: Period): string {
  const fmt = (iso: string) => {
    const [y, m, d] = iso.split('-').map(Number);
    return `${d}. ${m}. ${y}`;
  };
  return `${fmt(p.from)} – ${fmt(addDaysIso(p.to, -1))}`;
}

/** File-name part, e.g. "2026-11" for a month or "2026-01-01_2026-03-31". */
export function periodSlug(p: Period): string {
  const last = addDaysIso(p.to, -1);
  if (p.from.endsWith('-01-01') && p.to.endsWith('-01-01') && Number(p.to.slice(0, 4)) === Number(p.from.slice(0, 4)) + 1) return p.from.slice(0, 4);
  if (p.from.endsWith('-01') && addDaysIso(last, 1).endsWith('-01') && p.from.slice(0, 7) === last.slice(0, 7)) return p.from.slice(0, 7);
  return `${p.from}_${last}`;
}

interface PickerProps {
  preset: PresetKey;
  period: Period;
  onChange: (preset: PresetKey, period: Period) => void;
}

export function PeriodPicker({ preset, period, onChange }: PickerProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {PRESETS.map((p) => (
        <button
          key={p.key}
          type="button"
          onClick={() => onChange(p.key, p.key === 'custom' ? period : presetPeriod(p.key))}
          className={`rounded-full px-3 py-1.5 text-sm font-medium ${
            preset === p.key
              ? 'bg-[var(--accent,#2e6e62)] text-white'
              : 'border border-[var(--line,#ccd6d4)] text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)]'
          }`}
        >
          {p.label}
        </button>
      ))}
      {preset === 'custom' ? (
        <span className="flex items-center gap-1.5 text-sm">
          <input
            type="date"
            value={period.from}
            onChange={(e) => e.target.value && onChange('custom', { from: e.target.value, to: period.to > e.target.value ? period.to : addDaysIso(e.target.value, 1) })}
            className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1"
          />
          –
          <input
            type="date"
            value={addDaysIso(period.to, -1)}
            min={period.from}
            onChange={(e) => e.target.value && onChange('custom', { from: period.from, to: addDaysIso(e.target.value, 1) })}
            className="rounded border border-[var(--line,#ccd6d4)] px-2 py-1"
          />
        </span>
      ) : (
        <span className="text-sm text-[var(--ink-soft,#45524f)]">{periodLabel(period)}</span>
      )}
    </div>
  );
}
