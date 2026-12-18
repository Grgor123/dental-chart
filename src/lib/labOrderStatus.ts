// Lab order statuses (migration 090) — one vocabulary for the practice and the
// lab, so a status never reads two ways.

export type LabOrderStatus = 'draft' | 'sent' | 'accepted' | 'tryin' | 'completed' | 'received' | 'fitted' | 'cancelled';

/** As the PRACTICE reads it. */
export const CLINIC_STATUS_LABEL: Record<LabOrderStatus, string> = {
  draft: 'Osnutek',
  sent: 'Poslano — čaka na laboratorij',
  accepted: 'V laboratoriju',
  tryin: 'Na preizkusu v ordinaciji',
  completed: 'Izdelano — čaka na vstavitev',
  received: 'Prispelo — čaka na vstavitev',
  fitted: 'Vstavljeno',
  cancelled: 'Preklicano',
};

/** As the LAB reads it. */
export const LAB_STATUS_LABEL: Record<LabOrderStatus, string> = {
  draft: 'Osnutek',
  sent: 'Nov nalog',
  accepted: 'V delu',
  tryin: 'Na preizkusu v ordinaciji',
  completed: 'Zaključeno',
  received: 'Prevzeto v ordinaciji',
  fitted: 'Vstavljeno pacientu',
  cancelled: 'Preklicano',
};

export const STATUS_TONE: Record<LabOrderStatus, string> = {
  draft: 'bg-[#eef2f1] text-[var(--ink-soft,#45524f)]',
  sent: 'bg-[#fff6e5] text-[#6b4a00]',
  accepted: 'bg-[#e8f0fb] text-[#1d4f91]',
  tryin: 'bg-[#f3ecfb] text-[#5b2c91]',
  completed: 'bg-[#e6f4ef] text-[var(--accent,#2e6e62)]',
  received: 'bg-[#e6f4ef] text-[var(--accent,#2e6e62)]',
  fitted: 'bg-[#eef2f1] text-[var(--ink-soft,#45524f)]',
  cancelled: 'bg-[#fdecea] text-[var(--danger,#b3261e)]',
};

/** Still to be done by someone (counts as late after the due date). */
export function isOpenStatus(s: LabOrderStatus): boolean {
  return s === 'sent' || s === 'accepted' || s === 'tryin';
}

export function formatDue(iso: string | null): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('sl-SI', {
    weekday: 'short',
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Ljubljana',
  });
}

/** A due date as local date + time fields (and back). */
export function localParts(iso: string | null): { date: string; time: string } {
  if (!iso) return { date: '', time: '' };
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

export function toIso(date: string, time: string): string | null {
  if (!date) return null;
  const d = new Date(`${date}T${time || '12:00'}`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The order id in a scanned box label (QR "…/?nalog=<id>") or a bare id; else null. */
export function orderIdFromScan(text: string): string | null {
  const m = /(?:[?&]nalog=)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(text.trim());
  return m ? m[1].toLowerCase() : null;
}
