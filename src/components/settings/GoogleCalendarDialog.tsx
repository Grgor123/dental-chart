import { useState } from 'react';
import type { Therapist } from '../../hooks/useTherapists';
import type { SyncResult } from '../../hooks/useGoogleCalendar';

// Nastavitve → Ekipa → "Google koledar" (migration 096): connect one team
// member's Google calendar. The practice makes the calendar in Google, shares
// it with the app's service account ("Make changes to events") and with the
// person, then pastes its ID here. The app tests it and puts in the person's
// future appointments (initials + time only).

const INPUT = 'w-full rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm';

interface Props {
  therapist: Therapist;
  serviceAccountEmail: string | null;
  configured: boolean | null;
  failed: number;
  onConnect: (calendarId: string) => Promise<SyncResult>;
  onDisconnect: () => Promise<SyncResult>;
  onResync: () => Promise<SyncResult>;
  onClose: () => void;
}

function resultText(r: SyncResult, verb: string): string {
  const parts = [`${verb}`];
  if (r.ok !== undefined) parts.push(`terminov urejenih: ${r.ok}`);
  if (r.errors) parts.push(`neuspešnih: ${r.errors} (aplikacija jih poskusi znova vsakih 15 minut)`);
  return parts.join(' — ');
}

export function GoogleCalendarDialog({ therapist, serviceAccountEmail, configured, failed, onConnect, onDisconnect, onResync, onClose }: Props) {
  const [calendarId, setCalendarId] = useState(therapist.googleCalendarId ?? '');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const connected = !!therapist.googleCalendarId;

  async function run(action: () => Promise<SyncResult>, verb: string) {
    setBusy(true);
    setNotice(null);
    const r = await action();
    setBusy(false);
    setNotice(r.error ? { kind: 'error', text: r.error } : { kind: 'ok', text: resultText(r, verb) });
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        className="flex max-h-[90vh] w-full max-w-xl flex-col gap-3 overflow-y-auto rounded-lg bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-bold text-[var(--ink,#1c2624)]">Google koledar — {therapist.name}</h3>
          <button type="button" onClick={onClose} className="text-lg leading-none text-[var(--muted,#6f7c79)]" aria-label="Zapri">
            ×
          </button>
        </div>
        <p className="text-sm text-[var(--ink-soft,#45524f)]">
          Termini osebe se samodejno prepišejo v njen Google koledar — <strong>samo začetnice pacienta in čas</strong> (npr. »A. N.«
          9:00–9:30), brez storitve in drugih podatkov. Spremembe v aplikaciji (nov, prestavljen, odpovedan termin) se v Googlu
          pokažejo v nekaj sekundah; spremembe v Googlu se ne prenesejo nazaj.
        </p>

        {configured === false && (
          <p className="rounded bg-[#fdecea] px-3 py-2 text-sm text-[var(--danger,#b3261e)]">
            Povezava z Googlom v aplikaciji še ni nastavljena (storitveni račun). Ko bo nastavljena, se tu pokaže naslov, s katerim
            delite koledar.
          </p>
        )}

        {connected ? (
          <div className="flex flex-col gap-2 rounded border border-[#b9dccf] bg-[#e6f4ef] p-3 text-sm">
            <div className="font-semibold text-[var(--accent,#2e6e62)]">✓ Koledar je povezan</div>
            <div className="break-all font-mono text-xs">{therapist.googleCalendarId}</div>
            {failed > 0 && (
              <div className="text-xs text-[var(--danger,#b3261e)]">
                ⚠ {failed} {failed === 1 ? 'termin se ni prepisal' : 'terminov se ni prepisalo'} — aplikacija poskuša znova vsakih 15
                minut. Če ostane, preverite, da je koledar še deljen z aplikacijo.
              </div>
            )}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(onResync, 'Prihodnji termini so ponovno prepisani')}
                className="rounded border border-[var(--accent,#2e6e62)] bg-white px-3 py-1.5 text-sm font-medium text-[var(--accent,#2e6e62)] hover:bg-[#f0f7f5] disabled:opacity-50"
              >
                Ponovno prepiši termine
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void run(onDisconnect, 'Koledar je odklopljen, prihodnji termini so iz njega odstranjeni')}
                className="rounded border border-[var(--line,#ccd6d4)] bg-white px-3 py-1.5 text-sm font-medium text-[var(--danger,#b3261e)] hover:bg-[#fdecea] disabled:opacity-50"
              >
                Odklopi
              </button>
            </div>
          </div>
        ) : (
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
            <li>
              V <strong>Google Koledarju</strong> ordinacije (računalnik) levo pri »Drugi koledarji« kliknite <strong>+</strong> →{' '}
              <strong>Ustvari nov koledar</strong>, npr. »Termini – {therapist.name}«.
            </li>
            <li>
              V nastavitvah tega koledarja pri <strong>»Deli z določenimi osebami«</strong> dodajte:
              <ul className="mt-1 list-disc pl-5">
                <li>
                  aplikacijo:{' '}
                  {serviceAccountEmail ? (
                    <>
                      <code className="break-all rounded bg-[#f0f4f3] px-1 text-xs">{serviceAccountEmail}</code>{' '}
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard?.writeText(serviceAccountEmail).then(() => setCopied(true));
                        }}
                        className="text-xs font-semibold text-[var(--accent,#2e6e62)] hover:underline"
                      >
                        {copied ? 'Kopirano ✓' : 'Kopiraj'}
                      </button>
                    </>
                  ) : (
                    '…'
                  )}{' '}
                  z dovoljenjem <strong>»Spreminjanje dogodkov«</strong>;
                </li>
                <li>
                  osebo ({therapist.name}) z njenim Google naslovom — dovoljenje <strong>»Ogled vseh podrobnosti o dogodkih«</strong>.
                </li>
              </ul>
            </li>
            <li>
              V istih nastavitvah pri <strong>»Integracija koledarja«</strong> kopirajte <strong>ID koledarja</strong> (konča se z
              »@group.calendar.google.com«) in ga prilepite sem:
              <div className="mt-1.5 flex flex-wrap gap-2">
                <input
                  value={calendarId}
                  onChange={(e) => setCalendarId(e.target.value)}
                  placeholder="…@group.calendar.google.com"
                  className={`${INPUT} min-w-0 flex-1 font-mono text-xs`}
                />
                <button
                  type="button"
                  disabled={busy || !calendarId.trim() || configured === false}
                  onClick={() => void run(() => onConnect(calendarId.trim()), 'Koledar je povezan')}
                  className="rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {busy ? 'Preizkušam …' : 'Preizkusi in poveži'}
                </button>
              </div>
            </li>
          </ol>
        )}

        {busy && connected && <p className="text-sm text-[var(--muted,#6f7c79)]">Delam …</p>}
        {notice && (
          <p className={`text-sm ${notice.kind === 'error' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}`}>{notice.text}</p>
        )}
      </div>
    </div>
  );
}
