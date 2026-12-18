import { useState } from 'react';
import type { LabOrderEvent } from '../../hooks/useLabOrders';
import { formatDue } from '../../lib/labOrderStatus';

// An order's timeline (migration 090) — status changes and messages from both
// sides, oldest first, with a message box. Shared by the practice and the lab;
// `viewer` decides which side reads as "you".

const KIND_LABEL: Record<string, string> = {
  sent: 'Nalog poslan',
  accepted: 'Nalog sprejet',
  due_changed: 'Nov rok',
  tryin: 'Poslano na preizkus',
  returned: 'Vrnjeno v laboratorij',
  approved: 'Delo ustreza — potrjeno v ordinaciji',
  completed: 'Izdelano — izjava podpisana',
  received: 'Prispelo v ordinacijo',
  fitted: 'Vstavljeno pacientu',
  cancelled: 'Nalog preklican',
  statement_rejected: 'Izjava zavrnjena',
  message: 'Sporočilo',
};

function when(iso: string): string {
  return new Date(iso).toLocaleString('sl-SI', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Ljubljana' });
}

interface Props {
  events: LabOrderEvent[];
  viewer: 'clinic' | 'lab';
  /** Null hides the message box (draft, cancelled, fitted). */
  onMessage: ((body: string) => Promise<{ error?: string }>) | null;
}

export function LabOrderTimeline({ events, viewer, onMessage }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    if (!onMessage || !text.trim()) return;
    setBusy(true);
    const result = await onMessage(text.trim());
    setBusy(false);
    if (result.error) setError(result.error);
    else {
      setError(null);
      setText('');
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {events.length === 0 && <p className="text-xs italic text-[var(--muted,#6f7c79)]">Še ni dogodkov.</p>}
      <ul className="flex flex-col gap-1.5">
        {events.map((e) => {
          const mine = e.side === viewer;
          const who = e.side === 'clinic' ? 'Ordinacija' : e.side === 'lab' ? 'Laboratorij' : 'Sistem';
          if (e.kind === 'message') {
            return (
              <li key={e.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                <div className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${mine ? 'bg-[#e6f4ef]' : 'bg-[#f1f3f3]'}`}>
                  <div className="whitespace-pre-wrap">{e.body}</div>
                  <div className="mt-1 text-[11px] text-[var(--muted,#6f7c79)]">
                    {who}
                    {e.authorName ? ` · ${e.authorName}` : ''} · {when(e.createdAt)}
                  </div>
                </div>
              </li>
            );
          }
          return (
            <li key={e.id} className="text-xs text-[var(--ink-soft,#45524f)]">
              <span className="font-semibold">{KIND_LABEL[e.kind] ?? e.kind}</span>
              {e.dueAt && (e.kind === 'sent' || e.kind === 'accepted' || e.kind === 'due_changed' || e.kind === 'returned') && (
                <> · rok {formatDue(e.dueAt)}</>
              )}{' '}
              <span className="text-[var(--muted,#6f7c79)]">
                · {who}
                {e.authorName ? ` (${e.authorName})` : ''} · {when(e.createdAt)}
              </span>
              {e.body && <div className="ml-3 whitespace-pre-wrap text-[var(--ink,#1c2624)]">»{e.body}«</div>}
            </li>
          );
        })}
      </ul>
      {onMessage && (
        <div className="flex flex-col gap-1">
          <div className="flex gap-2">
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={2}
              maxLength={4000}
              placeholder={viewer === 'clinic' ? 'Sporočilo laboratoriju …' : 'Sporočilo ordinaciji …'}
              className="min-w-0 flex-1 rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm"
            />
            <button
              type="button"
              disabled={busy || !text.trim()}
              onClick={send}
              className="self-end rounded bg-[var(--accent,#2e6e62)] px-3 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
            >
              {busy ? '…' : 'Pošlji'}
            </button>
          </div>
          {error && <p className="text-xs text-[var(--danger,#b3261e)]">{error}</p>}
        </div>
      )}
    </div>
  );
}
