import { useCallback, useEffect, useState } from 'react';
import { AppNavShell } from '../components/ui/AppNavShell';
import { usePracticeContext } from '../contexts/PracticeContext';
import { supabase } from '../lib/supabase';
import { useLabOrdersUnread } from '../hooks/useLabOrders';
import { UnreadBadge } from '../components/lab/UnreadBadge';
import { CLINIC_STATUS_LABEL, STATUS_TONE, formatDue, isOpenStatus, type LabOrderStatus } from '../lib/labOrderStatus';

// Menu "Laboratorij" (migration 090, Gregor): every lab order of the practice —
// open ones, drafts, late ones, ones to fit — with unread messages from the
// lab. Clicking opens the patient record with the order beside the chart.

interface Row {
  id: string;
  number: string;
  status: LabOrderStatus;
  dueAt: string | null;
  createdAt: string;
  labName: string | null;
  firstItem: string | null;
  itemCount: number;
  patientId: string | null;
  patientName: string;
}

type Filter = 'lab' | 'tryin' | 'to_fit' | 'late' | 'draft' | 'done' | 'all';

interface Props {
  onOpenOrder: (patientId: string, orderId: string) => void;
  /** An order to open at once (the email link ?nalog=…). */
  initialOrderId?: string | null;
  onBack: () => void;
  onSignOut: () => void;
  onNavigateCalendar: () => void;
  onNavigateEmail: () => void;
  onNavigateSettings: () => void;
  onNavigateInvoices: () => void;
}

export function LabOrders({ onOpenOrder, initialOrderId, onBack, onSignOut, onNavigateCalendar, onNavigateEmail, onNavigateSettings, onNavigateInvoices }: Props) {
  const { practiceName } = usePracticeContext();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('lab');
  const [query, setQuery] = useState('');
  const { unread } = useLabOrdersUnread();

  const load = useCallback(async () => {
    const { data, error: loadError } = await supabase
      .from('lab_orders')
      .select('id, number, status, due_at, created_at, labs(name), lab_order_items(description, sort_order), lab_order_patients(patient_id, patients(first_name, last_name))')
      .order('created_at', { ascending: false })
      .limit(1000);
    if (loadError) {
      setError(loadError.message);
      setLoading(false);
      return;
    }
    type One<T> = T | T[] | null;
    const first = <T,>(v: One<T>): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);
    type R = {
      id: string;
      number: string;
      status: LabOrderStatus;
      due_at: string | null;
      created_at: string;
      labs: One<{ name: string }>;
      lab_order_items: { description: string; sort_order: number }[];
      lab_order_patients: One<{ patient_id: string; patients: One<{ first_name: string; last_name: string }> }>;
    };
    setRows(
      (data as unknown as R[]).map((r) => {
        const items = [...(r.lab_order_items ?? [])].sort((a, b) => a.sort_order - b.sort_order);
        const link = first(r.lab_order_patients);
        const patient = link ? first(link.patients) : null;
        return {
          id: r.id,
          number: r.number,
          status: r.status,
          dueAt: r.due_at,
          createdAt: r.created_at,
          labName: first(r.labs)?.name ?? null,
          firstItem: items[0]?.description ?? null,
          itemCount: items.length,
          patientId: link?.patient_id ?? null,
          patientName: patient ? `${patient.last_name} ${patient.first_name}` : '—',
        };
      })
    );
    setError(null);
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  const unreadKey = Object.entries(unread)
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
  useEffect(() => {
    void load();
  }, [unreadKey, load]);

  // The email link: open that order's patient at once.
  useEffect(() => {
    if (!initialOrderId || loading) return;
    const row = rows.find((r) => r.id === initialOrderId);
    if (row?.patientId) onOpenOrder(row.patientId, row.id);
  }, [initialOrderId, loading, rows, onOpenOrder]);

  const now = Date.now();
  const isLate = (r: Row) => isOpenStatus(r.status) && r.status !== 'tryin' && !!r.dueAt && new Date(r.dueAt).getTime() < now;
  const inLab = (r: Row) => r.status === 'sent' || r.status === 'accepted';
  const toFit = (r: Row) => r.status === 'completed' || r.status === 'received';
  const done = (r: Row) => r.status === 'fitted' || r.status === 'cancelled';
  const counts = {
    lab: rows.filter(inLab).length,
    tryin: rows.filter((r) => r.status === 'tryin').length,
    toFit: rows.filter(toFit).length,
    late: rows.filter(isLate).length,
    draft: rows.filter((r) => r.status === 'draft').length,
    done: rows.filter(done).length,
  };
  const q = query.trim().toLowerCase();
  const shown = rows
    .filter((r) =>
      filter === 'lab'
        ? inLab(r)
        : filter === 'tryin'
          ? r.status === 'tryin'
          : filter === 'to_fit'
            ? toFit(r)
            : filter === 'late'
              ? isLate(r)
              : filter === 'draft'
                ? r.status === 'draft'
                : filter === 'done'
                  ? done(r)
                  : true
    )
    .filter((r) => !q || `${r.number} ${r.patientName} ${r.labName ?? ''} ${r.firstItem ?? ''}`.toLowerCase().includes(q));

  const chips: { key: Filter; label: string }[] = [
    { key: 'lab', label: `V laboratoriju (${counts.lab})` },
    { key: 'tryin', label: `Na preizkusu (${counts.tryin})` },
    { key: 'to_fit', label: `Za vstavitev (${counts.toFit})` },
    { key: 'late', label: `Zamujajo (${counts.late})` },
    { key: 'draft', label: `Osnutki (${counts.draft})` },
    { key: 'done', label: `Zaključeni (${counts.done})` },
    { key: 'all', label: `Vsi (${rows.length})` },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg,#f4f7f6)]">
      <AppNavShell
        userLabel={practiceName ?? undefined}
        onSignOut={onSignOut}
        activeSubmenu="laboratorij"
        onNavigateHome={onBack}
        onNavigateStoritve={onBack}
        onNavigateCalendar={onNavigateCalendar}
        onNavigateEmail={onNavigateEmail}
        onNavigateSettings={onNavigateSettings}
        onNavigateInvoices={onNavigateInvoices}
      />
      <div className="mx-auto flex max-w-[1300px] flex-col gap-5 p-6">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ink,#1c2624)]">Laboratorij</h1>
          <p className="mt-1.5 text-sm text-[var(--ink-soft,#45524f)]">
            Laboratorijski nalogi ordinacije. Nov nalog naredite na kartoteki pacienta (zavihek Laboratorij).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => setFilter(c.key)}
              className={`rounded-full border px-3 py-1 text-sm ${
                filter === c.key
                  ? 'border-[var(--accent,#2e6e62)] bg-[var(--accent,#2e6e62)] text-white'
                  : 'border-[var(--line,#ccd6d4)] bg-white text-[var(--ink-soft,#45524f)]'
              }`}
            >
              {c.label}
            </button>
          ))}
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Išči: pacient, nalog, laboratorij …"
            className="ml-auto w-72 rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm"
          />
        </div>
        {loading ? (
          <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>
        ) : error ? (
          <p className="text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {error}</p>
        ) : shown.length === 0 ? (
          <p className="rounded border border-dashed border-[var(--line,#ccd6d4)] bg-white p-6 text-sm text-[var(--muted,#6f7c79)]">Ni nalogov s tem filtrom.</p>
        ) : (
          <div className="overflow-x-auto rounded border border-[var(--line,#ccd6d4)] bg-white">
            <table className="w-full text-left text-sm">
              <thead className="bg-[#f7faf9] text-xs uppercase text-[var(--ink-soft,#45524f)]">
                <tr>
                  <th className="px-3 py-2 font-semibold">Nalog</th>
                  <th className="px-3 py-2 font-semibold">Pacient</th>
                  <th className="px-3 py-2 font-semibold">Laboratorij</th>
                  <th className="px-3 py-2 font-semibold">Delo</th>
                  <th className="px-3 py-2 font-semibold">Rok</th>
                  <th className="px-3 py-2 font-semibold">Stanje</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr
                    key={r.id}
                    onClick={() => r.patientId && onOpenOrder(r.patientId, r.id)}
                    className="cursor-pointer border-t border-[var(--line,#ccd6d4)] hover:bg-[#f7faf9]"
                  >
                    <td className="px-3 py-2 font-medium">
                      {r.number}
                      <UnreadBadge count={unread[r.id]} />
                    </td>
                    <td className="px-3 py-2">{r.patientName}</td>
                    <td className="px-3 py-2">{r.labName ?? '—'}</td>
                    <td className="px-3 py-2">
                      {r.firstItem ?? '—'}
                      {r.itemCount > 1 && <span className="text-xs text-[var(--muted,#6f7c79)]"> +{r.itemCount - 1}</span>}
                    </td>
                    <td className={`whitespace-nowrap px-3 py-2 ${isLate(r) ? 'font-semibold text-[var(--danger,#b3261e)]' : ''}`}>
                      {formatDue(r.dueAt)}
                      {isLate(r) && <div className="text-xs">Zamuja</div>}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS_TONE[r.status]}`}>{CLINIC_STATUS_LABEL[r.status]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
