import { useState } from 'react';
import { sendPatientMessage, type MessageChannel } from '../../hooks/usePatientMessages';

// "Novo sporočilo" on the patient's Sporočila tab (computer and phone,
// Gregor 2026-12-02, migration 078): an SMS or an email written by hand.
// SMS: to anyone with a phone except a patient who declined SMS; replies
// arrive on the phone number registered with Lertify. Email: not to a patient
// who unsubscribed; replies go to the practice's reply address. The function
// (send-patient-message) checks the same rules again.

const GSM_RE = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;
const MAX_SMS = 640;

/** "1 SMS" / "2 SMS" — how many messages the text costs. */
function smsSegments(text: string): number {
  const unicode = !GSM_RE.test(text);
  const single = unicode ? 70 : 160;
  const multi = unicode ? 67 : 153;
  return text.length <= single ? 1 : Math.ceil(text.length / multi);
}

export interface MessagePatient {
  patientId: string;
  phone?: string | null;
  email?: string | null;
  smsConsentStatus?: 'unknown' | 'pending' | 'granted' | 'declined';
  emailOptOut?: boolean;
}

export function SendMessageBox({ patient, onSent, compact = false }: { patient: MessagePatient; onSent?: () => void; compact?: boolean }) {
  const smsBlocked = !patient.phone ? 'Ni telefona' : patient.smsConsentStatus === 'declined' ? 'Pacient ne želi SMS-ov' : null;
  const emailBlocked = !patient.email ? 'Ni e-pošte' : patient.emailOptOut ? 'Odjavljen(a) od e-pošte' : null;
  const [channel, setChannel] = useState<MessageChannel>(smsBlocked && !emailBlocked ? 'email' : 'sms');
  const [text, setText] = useState('');
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; ok: boolean } | null>(null);
  const blocked = channel === 'sms' ? smsBlocked : emailBlocked;
  const tooLong = channel === 'sms' && text.length > MAX_SMS;

  async function send() {
    setBusy(true);
    setResult(null);
    const r = await sendPatientMessage({ patientId: patient.patientId, channel, text, subject: channel === 'email' ? subject : undefined });
    setBusy(false);
    if (r.error) {
      setResult({ text: r.error, ok: false });
      return;
    }
    setText('');
    setSubject('');
    setResult({ text: channel === 'sms' ? '✓ SMS je poslan.' : '✓ E-pošta je poslana.', ok: true });
    onSent?.();
  }

  const field = `w-full rounded border border-[var(--line,#ccd6d4)] bg-white px-2.5 py-2 text-[var(--ink,#1c2624)] ${compact ? 'text-sm' : 'text-base'}`;
  return (
    <div className="flex flex-col gap-2 rounded-md border border-[var(--line,#ccd6d4)] bg-white p-2.5">
      <div className="flex items-center gap-1.5">
        <span className={`mr-1 font-semibold text-[var(--ink,#1c2624)] ${compact ? 'text-xs' : 'text-sm'}`}>Novo sporočilo</span>
        {(['sms', 'email'] as const).map((c) => {
          const reason = c === 'sms' ? smsBlocked : emailBlocked;
          return (
            <button
              key={c}
              type="button"
              onClick={() => {
                setChannel(c);
                setResult(null);
              }}
              title={reason ?? undefined}
              className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                channel === c
                  ? 'border-[var(--accent,#2e6e62)] bg-[var(--accent,#2e6e62)] text-white'
                  : `border-[var(--line,#ccd6d4)] ${reason ? 'text-[#b6c0be]' : 'text-[var(--ink-soft,#45524f)]'}`
              }`}
            >
              {c === 'sms' ? 'SMS' : 'E-pošta'}
            </button>
          );
        })}
      </div>
      {blocked ? (
        <p className="text-xs text-[var(--muted,#6f7c79)]">{blocked} — {channel === 'sms' ? 'SMS-a' : 'e-pošte'} ni mogoče poslati.</p>
      ) : (
        <>
          {channel === 'email' && <input value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Zadeva (neobvezno)" className={field} />}
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={compact ? 3 : 4}
            placeholder={channel === 'sms' ? 'Besedilo SMS-a …' : 'Besedilo e-pošte …'}
            className={`${field} resize-y`}
          />
          <div className="flex items-center justify-between gap-2">
            <span className={`text-xs ${tooLong ? 'font-semibold text-[var(--danger,#b3261e)]' : 'text-[var(--muted,#6f7c79)]'}`}>
              {channel === 'sms'
                ? `${text.length}/${MAX_SMS} znakov · ${smsSegments(text)} SMS · odgovori pridejo na telefon ordinacije`
                : `Na ${patient.email} · odgovori pridejo na e-pošto ordinacije`}
            </span>
            <button
              type="button"
              disabled={busy || !text.trim() || tooLong}
              onClick={() => void send()}
              className="flex-none rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-50"
            >
              {busy ? 'Pošiljam …' : 'Pošlji'}
            </button>
          </div>
        </>
      )}
      {result && <p className={`text-xs ${result.ok ? 'text-[var(--accent,#2e6e62)]' : 'text-[var(--danger,#b3261e)]'}`}>{result.text}</p>}
    </div>
  );
}
