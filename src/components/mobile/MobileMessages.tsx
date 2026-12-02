import { useMemo, useState } from 'react';
import { usePatients, type PatientListItem } from '../../hooks/usePatients';
import { formatMessageTime, usePatientMessages, useRecentMessages, type MessageTone, type PatientMessage } from '../../hooks/usePatientMessages';
import { SendMessageBox } from '../messages/SendMessageBox';

// The phone's Sporočila tab (Gregor, 2026-12-02 — feature list row 105):
// the latest messages across patients and a patient search; a patient shows
// the same history as the patient record's Sporočila tab (live) with the
// "Novo sporočilo" box — an SMS or email written by hand.

const TONE: Record<MessageTone, string> = {
  ok: 'text-[var(--accent,#2e6e62)]',
  neutral: 'text-[var(--ink-soft,#45524f)]',
  warn: 'text-[#b26a00]',
  error: 'text-[var(--danger,#b3261e)]',
};

function patientLabel(p: { firstName: string; lastName: string }): string {
  return `${p.lastName} ${p.firstName}`;
}

function shortTime(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString('sl-SI', { hour: '2-digit', minute: '2-digit' })
    : `${d.getDate()}. ${d.getMonth() + 1}.`;
}

export function MobileMessages() {
  const { patients } = usePatients();
  const recent = useRecentMessages();
  const [query, setQuery] = useState('');
  const [patientId, setPatientId] = useState<string | null>(null);
  const patient = patients.find((p) => p.patientId === patientId) ?? null;
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const digits = q.replace(/\D/g, '');
    return patients
      .filter(
        (p) =>
          patientLabel(p).toLowerCase().includes(q) ||
          `${p.firstName} ${p.lastName}`.toLowerCase().includes(q) ||
          (digits.length >= 3 && (p.phone ?? '').replace(/\D/g, '').includes(digits.replace(/^0/, '')))
      )
      .slice(0, 10);
  }, [patients, query]);

  if (patient) {
    return (
      <PatientThread
        patient={patient}
        onBack={() => {
          setPatientId(null);
          recent.reload();
        }}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg,#eef2f1)]">
      <div className="min-h-0 flex-1 overflow-y-auto p-3 pb-6">
        <h2 className="px-1 pb-2 pt-1 text-2xl font-bold text-[var(--ink,#1c2624)]">Sporočila</h2>
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Poišči pacienta (ime ali telefon) …"
          className="w-full rounded-full border border-[var(--line,#ccd6d4)] bg-white px-4 py-3 text-base text-[var(--ink,#1c2624)]"
        />
        {query.trim() ? (
          <ul className="mt-3 flex flex-col divide-y divide-[#e3e8e7] overflow-hidden rounded-xl bg-white shadow-sm">
            {matches.length === 0 && <li className="p-3 text-sm text-[var(--muted,#6f7c79)]">Ni zadetkov.</li>}
            {matches.map((p) => (
              <li key={p.patientId}>
                <button type="button" onClick={() => setPatientId(p.patientId)} className="flex w-full flex-col px-3 py-2.5 text-left active:bg-[var(--bg,#eef2f1)]">
                  <span className="text-base text-[var(--ink,#1c2624)]">{patientLabel(p)}</span>
                  <span className="text-xs text-[var(--muted,#6f7c79)]">{[p.phone, p.email].filter(Boolean).join(' · ') || 'brez kontakta'}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <>
            <div className="px-1 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-[var(--muted,#6f7c79)]">Zadnja sporočila</div>
            <ul className="flex flex-col divide-y divide-[#e3e8e7] overflow-hidden rounded-xl bg-white shadow-sm">
              {recent.loading && <li className="p-3 text-sm text-[var(--muted,#6f7c79)]">Nalagam …</li>}
              {!recent.loading && recent.items.length === 0 && <li className="p-3 text-sm text-[var(--muted,#6f7c79)]">Še ni sporočil.</li>}
              {recent.items.map((m) => (
                <li key={m.id}>
                  <button type="button" onClick={() => setPatientId(m.patientId)} className="flex w-full items-start gap-3 px-3 py-2.5 text-left active:bg-[var(--bg,#eef2f1)]">
                    <span className="mt-0.5 flex-none rounded bg-[var(--bg,#eef2f1)] px-1.5 py-px text-[10px] font-bold uppercase text-[var(--ink-soft,#45524f)]">
                      {m.channel === 'email' ? 'E-pošta' : 'SMS'}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-base text-[var(--ink,#1c2624)]">{m.patientName || 'Pacient'}</span>
                      <span className="block truncate text-sm text-[var(--ink-soft,#45524f)]">{m.title}</span>
                    </span>
                    <span className="flex-none text-xs text-[var(--muted,#6f7c79)]">{shortTime(m.sentAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}

function PatientThread({ patient, onBack }: { patient: PatientListItem; onBack: () => void }) {
  const history = usePatientMessages(patient.patientId, patient.phone ?? null, true);
  const [openEmail, setOpenEmail] = useState<PatientMessage | null>(null);

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg,#eef2f1)]">
      <div className="flex flex-none items-center gap-2 border-b border-[#e3e8e7] bg-white px-2 py-2">
        <button type="button" onClick={onBack} aria-label="Nazaj" className="flex h-10 w-10 items-center justify-center rounded-full text-2xl text-[var(--ink,#1c2624)] active:bg-[var(--bg,#eef2f1)]">
          ‹
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-lg font-semibold text-[var(--ink,#1c2624)]">{patientLabel(patient)}</div>
          <div className="truncate text-xs text-[var(--muted,#6f7c79)]">{[patient.phone, patient.email].filter(Boolean).join(' · ')}</div>
        </div>
        {patient.phone && (
          <a href={`tel:${patient.phone}`} className="flex-none rounded-full bg-[var(--accent,#2e6e62)] px-3 py-2 text-sm font-medium text-white">
            Pokliči
          </a>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3 pb-6">
        <SendMessageBox patient={patient} onSent={() => void history.reload()} />
        <div className="px-1 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-[var(--muted,#6f7c79)]">Zgodovina</div>
        {history.error ? (
          <p className="text-sm text-[var(--danger,#b3261e)]">Zgodovine ni bilo mogoče naložiti: {history.error}</p>
        ) : history.loading ? (
          <p className="text-sm text-[var(--muted,#6f7c79)]">Nalagam …</p>
        ) : history.messages.length === 0 ? (
          <p className="text-sm text-[var(--muted,#6f7c79)]">Pacientu še ni bilo poslano nobeno sporočilo.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {history.messages.map((m) => (
              <li key={m.id} className="rounded-xl bg-white p-3 text-sm text-[var(--ink,#1c2624)] shadow-sm">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="min-w-0">
                    <span className="mr-1.5 rounded bg-[var(--bg,#eef2f1)] px-1.5 py-px text-[10px] font-bold uppercase text-[var(--ink-soft,#45524f)]">
                      {m.channel === 'email' ? 'E-pošta' : 'SMS'}
                    </span>
                    <span className="font-semibold">{m.title}</span>
                  </span>
                </div>
                <div className="mt-1 flex items-baseline justify-between gap-2 text-xs">
                  <span className="text-[var(--muted,#6f7c79)]">{formatMessageTime(m.sentAt)}</span>
                  <span className={`flex-none font-semibold ${TONE[m.tone]}`}>{m.status}</span>
                </div>
                {m.note && <p className="mt-1 text-xs text-[var(--ink-soft,#45524f)]">{m.note}</p>}
                {m.text && (m.channel === 'sms' || !m.text.trimStart().startsWith('<')) ? (
                  <p className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-[var(--bg,#eef2f1)] p-2 text-sm">{m.text}</p>
                ) : m.text ? (
                  <button type="button" onClick={() => setOpenEmail(m)} className="mt-1 text-sm font-semibold text-[var(--accent,#2e6e62)]">
                    Prikaži e-pošto
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      {openEmail?.text && (
        <div className="fixed inset-0 z-50 flex flex-col bg-white pt-[env(safe-area-inset-top)]">
          <div className="flex flex-none items-center justify-between border-b border-[#e3e8e7] px-3 py-2">
            <span className="min-w-0 truncate font-semibold text-[var(--ink,#1c2624)]">{openEmail.title}</span>
            <button type="button" onClick={() => setOpenEmail(null)} className="h-10 w-10 text-xl" aria-label="Zapri">
              ✕
            </button>
          </div>
          {/* No scripts: the stored HTML is our own escaped render, shown as is. */}
          <iframe title={openEmail.title} sandbox="" srcDoc={openEmail.text} className="min-h-0 w-full flex-1 border-0" />
        </div>
      )}
    </div>
  );
}
