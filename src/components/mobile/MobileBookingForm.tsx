import { useMemo, useState, type ReactNode } from 'react';
import PhoneInput from 'react-phone-number-input';
import 'react-phone-number-input/style.css';
import type { PatientListItem, usePatients } from '../../hooks/usePatients';
import type { Therapist } from '../../hooks/useTherapists';
import { toDateIso } from '../../lib/workingHours';

// The phone's "Nov termin" (Gregor, 2026-12-01, after the Google / Samsung
// calendar app): the patient as the title line, start → end with date and
// time (tap to change — native pickers), then rows with icons — therapist,
// service, notes, confirmation request — and Prekliči / Shrani at the bottom.

const WEEKDAYS_SHORT = ['ned', 'pon', 'tor', 'sre', 'čet', 'pet', 'sob'];
const MONTHS_SHORT = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'avg', 'sep', 'okt', 'nov', 'dec'];

export interface BookingDraft {
  startsAt: Date;
  therapistId: string | null;
  duration: number;
}

export interface BookingFields {
  patientId: string;
  startsAt: Date;
  endsAt: Date;
  therapistId: string | null;
  service: string;
  notes: string;
  requestConfirmation: boolean;
}

function patientLabel(p: { firstName: string; lastName: string }): string {
  return `${p.lastName} ${p.firstName}`;
}

/** Name, or phone digits ("041 234 567" also finds +386 41 234 567). */
function matchesPatient(p: PatientListItem, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return false;
  if (patientLabel(p).toLowerCase().includes(q) || `${p.firstName} ${p.lastName}`.toLowerCase().includes(q)) return true;
  const digits = q.replace(/\D/g, '');
  if (digits.length < 3 || !p.phone) return false;
  const phone = p.phone.replace(/\D/g, '');
  return phone.includes(digits) || (digits.startsWith('0') && phone.includes(digits.slice(1)));
}

function hhmm(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function dateLabel(d: Date): string {
  return `${WEEKDAYS_SHORT[d.getDay()]} ${d.getDate()}. ${MONTHS_SHORT[d.getMonth()]}`;
}

function combine(dateIso: string, time: string): Date {
  const [y, m, d] = dateIso.split('-').map(Number);
  const [h, min] = time.split(':').map(Number);
  return new Date(y, m - 1, d, h, min);
}

const Icon = {
  person: <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z" />,
  tooth: <path d="M7 3c-2.5 0-4 2-4 4.5 0 3 1.5 4.5 2 7 .4 2 .8 6.5 2.5 6.5S9.5 16 12 16s2.8 5 4.5 5 2.1-4.5 2.5-6.5c.5-2.5 2-4 2-7C21 5 19.5 3 17 3c-2 0-3 1-5 1S9 3 7 3z" />,
  notes: <path d="M5 3h14a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM8 8h8M8 12h8M8 16h5" />,
  bell: <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />,
  clock: <path d="M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 6v6l4 2" />,
};

function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-4 border-t border-[#e3e8e7] px-4 py-3.5">
      <svg className="mt-0.5 flex-none text-[var(--ink-soft,#45524f)]" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
        {icon}
      </svg>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

/** A label that opens the native date/time picker underneath it. */
function PickerField({ type, value, onChange, children, className }: { type: 'date' | 'time'; value: string; onChange: (v: string) => void; children: ReactNode; className: string }) {
  return (
    <label className={`relative block cursor-pointer ${className}`}>
      {children}
      <input
        type={type}
        value={value}
        step={type === 'time' ? 300 : undefined}
        onChange={(e) => e.target.value && onChange(e.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
      />
    </label>
  );
}

const plainInput = 'w-full bg-transparent text-base text-[var(--ink,#1c2624)] placeholder:text-[#9aa6a3] focus:outline-none';

export function MobileBookingForm({
  draft,
  therapists,
  patients,
  blockOutsideHours,
  hoursMessage,
  onCreatePatient,
  onSave,
  onClose,
}: {
  draft: BookingDraft;
  therapists: Therapist[];
  patients: PatientListItem[];
  blockOutsideHours: boolean;
  hoursMessage: (therapistId: string | null, startsAt: Date, duration: number) => string | null;
  onCreatePatient: ReturnType<typeof usePatients>['createPatient'];
  onSave: (fields: BookingFields) => Promise<{ error?: string }>;
  onClose: () => void;
}) {
  const [startsAt, setStartsAt] = useState(draft.startsAt);
  const [duration, setDuration] = useState(draft.duration);
  const [therapistId, setTherapistId] = useState(draft.therapistId ?? '');
  const [patientId, setPatientId] = useState('');
  const [query, setQuery] = useState('');
  const [newPatient, setNewPatient] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [dob, setDob] = useState('');
  const [service, setService] = useState('');
  const [notes, setNotes] = useState('');
  const [requestConfirmation, setRequestConfirmation] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const endsAt = new Date(startsAt.getTime() + duration * 60000);
  const selected = patients.find((p) => p.patientId === patientId) ?? null;
  const matches = useMemo(() => patients.filter((p) => matchesPatient(p, query)).slice(0, 8), [patients, query]);
  const outside = hoursMessage(therapistId || null, startsAt, duration);
  const blocked = blockOutsideHours && outside != null;
  const past = startsAt.getTime() < Date.now();

  function setEnd(dateIso: string, time: string) {
    const end = combine(dateIso, time);
    const minutes = Math.round((end.getTime() - startsAt.getTime()) / 60000);
    if (minutes >= 5) setDuration(minutes);
    else setError('Konec mora biti za začetkom.');
  }

  async function save() {
    setError(null);
    if (past) {
      setError('Ni mogoče ustvariti termina v preteklosti.');
      return;
    }
    let id = patientId;
    if (!id && newPatient) {
      if (!firstName.trim() || !lastName.trim()) {
        setError('Vpišite ime in priimek pacienta.');
        return;
      }
      setSaving(true);
      const created = await onCreatePatient({
        firstName: firstName.trim(),
        lastName: lastName.trim(),
        phone: phone || undefined,
        email: email.trim() || undefined,
        dob: dob || undefined,
      });
      if ('error' in created) {
        setSaving(false);
        setError(created.error);
        return;
      }
      id = created.patientId;
      setPatientId(id);
      setNewPatient(false);
    }
    if (!id) {
      setError('Izberite ali dodajte pacienta.');
      return;
    }
    setSaving(true);
    const result = await onSave({
      patientId: id,
      startsAt,
      endsAt,
      therapistId: therapistId || null,
      service: service.trim(),
      notes: notes.trim(),
      requestConfirmation,
    });
    setSaving(false);
    if (result.error) setError(result.error);
  }

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[var(--bg,#eef2f1)] pt-[env(safe-area-inset-top)]">
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-3">
        <div className="overflow-hidden rounded-3xl bg-white shadow-sm">
          {/* Title line: the patient. */}
          <div className="px-5 pb-3 pt-5">
            {selected ? (
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-2xl text-[var(--ink,#1c2624)]">{patientLabel(selected)}</div>
                  <div className="text-sm text-[var(--muted,#6f7c79)]">
                    {[selected.dob ? `roj. ${selected.dob.split('-').reverse().join('. ')}` : null, selected.phone].filter(Boolean).join(' · ')}
                  </div>
                </div>
                <button type="button" onClick={() => setPatientId('')} className="flex-none text-sm text-[var(--accent,#2e6e62)]">
                  Spremeni
                </button>
              </div>
            ) : newPatient ? (
              <div className="flex flex-col gap-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-[var(--accent,#2e6e62)]">Nov pacient</span>
                  <button type="button" onClick={() => setNewPatient(false)} className="text-sm text-[var(--muted,#6f7c79)]">
                    Poišči obstoječega
                  </button>
                </div>
                <input value={firstName} onChange={(e) => setFirstName(e.target.value)} placeholder="Ime" className={`${plainInput} border-b border-[#e3e8e7] pb-2 text-xl`} autoFocus />
                <input value={lastName} onChange={(e) => setLastName(e.target.value)} placeholder="Priimek" className={`${plainInput} border-b border-[#e3e8e7] pb-2 text-xl`} />
                <PhoneInput defaultCountry="SI" value={phone} onChange={(value) => setPhone(value ?? '')} placeholder="Telefon" />
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="E-pošta (neobvezno)" className={`${plainInput} border-b border-[#e3e8e7] pb-2`} />
                <label className="flex flex-col gap-1 text-xs text-[var(--muted,#6f7c79)]">
                  Datum rojstva (neobvezno — lahko dopolnite pozneje)
                  <input type="date" value={dob} onChange={(e) => setDob(e.target.value)} className={`${plainInput} border-b border-[#e3e8e7] pb-2`} />
                </label>
              </div>
            ) : (
              <>
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Pacient (ime ali telefon)" className={`${plainInput} text-2xl`} autoFocus />
                {matches.length > 0 && (
                  <ul className="mt-3 flex flex-col divide-y divide-[#e3e8e7] rounded-xl border border-[#e3e8e7]">
                    {matches.map((p) => (
                      <li key={p.patientId}>
                        <button
                          type="button"
                          onClick={() => {
                            setPatientId(p.patientId);
                            setQuery('');
                          }}
                          className="flex w-full flex-col px-3 py-2.5 text-left active:bg-[var(--bg,#eef2f1)]"
                        >
                          <span className="text-base text-[var(--ink,#1c2624)]">{patientLabel(p)}</span>
                          <span className="text-xs text-[var(--muted,#6f7c79)]">
                            {[p.dob ? `roj. ${p.dob.split('-').reverse().join('. ')}` : null, p.phone].filter(Boolean).join(' · ')}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {query.trim() && matches.length === 0 && <p className="mt-2 text-sm text-[var(--muted,#6f7c79)]">Ni zadetkov.</p>}
                <button
                  type="button"
                  onClick={() => {
                    setNewPatient(true);
                    const words = query.trim().split(/\s+/).filter((w) => w && !/\d/.test(w));
                    if (words.length >= 2) {
                      setFirstName(words[0]);
                      setLastName(words.slice(1).join(' '));
                    } else if (words.length === 1) setFirstName(words[0]);
                  }}
                  className="mt-3 text-sm font-medium text-[var(--accent,#2e6e62)]"
                >
                  + Nov pacient
                </button>
              </>
            )}
          </div>

          {/* Start → end. */}
          <div className="flex items-center border-t border-[#e3e8e7] px-2 py-4">
            <div className="flex flex-1 flex-col items-center gap-2">
              <PickerField
                type="date"
                value={toDateIso(startsAt)}
                onChange={(v) => setStartsAt(combine(v, hhmm(startsAt)))}
                className="text-lg text-[var(--ink,#1c2624)]"
              >
                {dateLabel(startsAt)}
              </PickerField>
              <PickerField type="time" value={hhmm(startsAt)} onChange={(v) => setStartsAt(combine(toDateIso(startsAt), v))} className="text-2xl text-[var(--ink,#1c2624)]">
                {hhmm(startsAt)}
              </PickerField>
            </div>
            <span className="flex-none text-2xl text-[#9aa6a3]">→</span>
            <div className="flex flex-1 flex-col items-center gap-2">
              <span className="text-lg text-[var(--ink,#1c2624)]">{dateLabel(endsAt)}</span>
              <PickerField type="time" value={hhmm(endsAt)} onChange={(v) => setEnd(toDateIso(startsAt), v)} className="text-2xl text-[var(--ink,#1c2624)]">
                {hhmm(endsAt)}
              </PickerField>
            </div>
          </div>
          <div className="-mt-2 pb-3 text-center text-xs text-[var(--muted,#6f7c79)]">{duration} min</div>

          {therapists.length > 0 && (
            <Row icon={Icon.person}>
              <select value={therapistId} onChange={(e) => setTherapistId(e.target.value)} className={`${plainInput} appearance-none`}>
                {therapists.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
                <option value="">Nedodeljen</option>
              </select>
            </Row>
          )}
          <Row icon={Icon.tooth}>
            <input value={service} onChange={(e) => setService(e.target.value)} placeholder="Predvidena storitev" className={plainInput} />
          </Row>
          <Row icon={Icon.notes}>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Opombe" rows={1} className={`${plainInput} resize-none`} />
          </Row>
          <Row icon={Icon.bell}>
            <label className="flex items-center justify-between gap-3">
              <span className="text-base text-[var(--ink,#1c2624)]">
                Pošlji e-pošto in SMS za potrditev
                <span className="block text-xs text-[var(--muted,#6f7c79)]">E-pošta takoj, SMS čez 2 uri, če pacient ne odgovori.</span>
              </span>
              <input type="checkbox" checked={requestConfirmation} onChange={(e) => setRequestConfirmation(e.target.checked)} className="h-5 w-5 flex-none accent-[var(--accent,#2e6e62)]" />
            </label>
          </Row>
        </div>

        {outside &&
          (blocked ? (
            <p className="mt-3 rounded-xl bg-[#fdecea] px-3 py-2 text-sm text-[var(--danger,#b3261e)]">
              {outside} Naročanje izven delovnega časa ni mogoče — izberite drug čas.
            </p>
          ) : (
            <p className="mt-3 rounded-xl bg-[#fff6e5] px-3 py-2 text-sm text-[#6b4a00]">⚠ {outside} Termin lahko vseeno shranite.</p>
          ))}
        {error && <p className="mt-3 rounded-xl bg-[#fdecea] px-3 py-2 text-sm text-[var(--danger,#b3261e)]">{error}</p>}
      </div>

      <div className="grid flex-none grid-cols-2 bg-[var(--bg,#eef2f1)] pb-[env(safe-area-inset-bottom)]">
        <button type="button" onClick={onClose} className="py-4 text-lg font-semibold text-[var(--ink,#1c2624)]">
          Prekliči
        </button>
        <button
          type="button"
          onClick={save}
          disabled={saving || blocked}
          className="py-4 text-lg font-semibold text-[var(--accent,#2e6e62)] disabled:opacity-40"
        >
          {saving ? 'Shranjujem …' : outside && !blocked ? 'Vseeno shrani' : 'Shrani'}
        </button>
      </div>
    </div>
  );
}
