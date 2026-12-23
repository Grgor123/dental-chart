import { useEffect, useRef, useState } from 'react';
import { AppNavShell } from '../components/ui/AppNavShell';
import { CardTabs } from '../components/ui/CardTabs';
import { usePracticeContext } from '../contexts/PracticeContext';
import {
  loadConfirmQueue,
  loadRecentSms,
  loadReminderQueue,
  useSmsTemplates,
  type QueueRow,
  type SentRow,
  type SmsGeneral,
} from '../hooks/useSmsTemplates';
import {
  SMS_MAX_BODY,
  SMS_PLACEHOLDER_LABELS,
  SMS_TEMPLATE_DEFS,
  SMS_TEMPLATE_KEYS,
  renderSms,
  smsBodyProblems,
  smsNeedsUnicode,
  smsSegments,
  type SmsTemplateKey,
} from '../../supabase/functions/_shared/sms/templateDefs';

// Menu "SMS" (migration 100, Gregor 2026-12-23): the automatic SMS messages
// like the E-pošta page — one tab each with on / off, the text with
// placeholders, a preview with the length in SMS, and what is due to go out /
// went out lately. Hand-written SMS (Sporočila → Novo sporočilo) aren't here.

const INPUT_CLASS =
  'rounded border border-[var(--line,#ccd6d4)] px-2 py-1.5 text-sm text-[var(--ink,#1c2624)] focus:border-[var(--accent,#2e6e62)] focus:outline-none disabled:bg-[#f4f6f6]';

const BUTTON_CLASS =
  'rounded border border-[var(--line,#ccd6d4)] px-3 py-1.5 text-sm font-medium text-[var(--ink,#1c2624)] hover:border-[var(--accent,#2e6e62)] disabled:opacity-50';

const PRIMARY_CLASS =
  'rounded bg-[var(--accent,#2e6e62)] px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50';

const DELIVERY_LABEL: Record<string, string> = {
  SENT: 'poslano',
  DELIVERED: 'dostavljeno',
  FAILED: 'ni uspelo',
  REJECTED: 'zavrnjeno',
  UNKNOWN: 'neznano',
  CANCELLED: 'preklicano',
};

function fmtDateTime(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

interface Props {
  onBack: () => void;
  onSignOut: () => void;
  onNavigateCalendar: () => void;
  onNavigateEmail: () => void;
  onNavigateSettings: () => void;
  onNavigateInvoices: () => void;
}

export function SmsTemplates({ onBack, onSignOut, onNavigateCalendar, onNavigateEmail, onNavigateSettings, onNavigateInvoices }: Props) {
  const { practiceName, role } = usePracticeContext();
  const readOnly = role !== 'owner';
  const { overrides, general, loading, error, saveTemplate, saveGeneral } = useSmsTemplates();
  const [tab, setTab] = useState<SmsTemplateKey>('sms_reminder');
  const consentOff = overrides.sms_consent?.enabled === false;
  const senderName = general.senderName.trim() || practiceName || '';

  return (
    <>
      <AppNavShell
        userLabel={practiceName ?? undefined}
        onSignOut={onSignOut}
        onNavigateHome={onBack}
        onNavigateStoritve={onBack}
        onNavigateCalendar={onNavigateCalendar}
        onNavigateEmail={onNavigateEmail}
        onNavigateInvoices={onNavigateInvoices}
        onNavigateSettings={onNavigateSettings}
        activeSubmenu="sms"
      />
      <div className="mx-auto flex max-w-[1300px] flex-col gap-5 p-6">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ink,#1c2624)]">SMS sporočila</h1>
          <p className="mt-1.5 text-sm text-[var(--ink-soft,#45524f)]">
            Samodejna SMS sporočila pacientom: kdaj gredo, besedilo in kaj čaka na pošiljanje. Vsako lahko izklopite. Ročno napisana SMS
            (Sporočila → Novo sporočilo) se pošiljajo ne glede na te nastavitve.
            {readOnly && ' Spreminja jih lahko lastnik ordinacije.'}
          </p>
        </div>

        {loading && <p className="text-sm text-[var(--ink-soft,#45524f)]">Nalaganje …</p>}
        {error && <p className="text-sm text-[var(--danger,#b3261e)]">Napaka pri nalaganju: {error}</p>}

        {!loading && !error && (
          <>
            <GeneralBox general={general} practiceName={practiceName ?? ''} readOnly={readOnly} onSave={saveGeneral} />
            <CardTabs
              tabs={SMS_TEMPLATE_KEYS.map((key) => ({
                key,
                label: SMS_TEMPLATE_DEFS[key].tabLabel,
                badge: (
                  <>
                    {overrides[key]?.body && <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[var(--accent,#2e6e62)]" />}
                    {overrides[key]?.enabled === false && (
                      <span className="ml-1.5 rounded bg-[#fbe9e7] px-1 text-[10px] font-semibold text-[var(--danger,#b3261e)]">Izklopljeno</span>
                    )}
                  </>
                ),
              }))}
              selectedKey={tab}
              onSelect={(k) => setTab(k as SmsTemplateKey)}
            >
              {({ squareTopLeft }) => (
                <div className={`rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-5 ${squareTopLeft ? 'rounded-tl-none' : ''}`}>
                  <TemplateEditor
                    key={tab}
                    templateKey={tab}
                    body={overrides[tab]?.body ?? null}
                    enabled={overrides[tab]?.enabled ?? true}
                    senderName={senderName}
                    readOnly={readOnly}
                    consentWarning={tab !== 'sms_consent' && consentOff && general.requireConsent}
                    onSave={(fields) => saveTemplate(tab, fields)}
                  />
                  <div className="mt-6 grid gap-6 border-t border-[var(--line,#ccd6d4)] pt-5 lg:grid-cols-2">
                    {tab !== 'sms_consent' ? (
                      <QueueList templateKey={tab} requireConsent={general.requireConsent} enabled={overrides[tab]?.enabled ?? true} />
                    ) : (
                      <div>
                        <h3 className="text-sm font-bold text-[var(--ink,#1c2624)]">Čaka na pošiljanje</h3>
                        <p className="mt-2 text-sm text-[var(--muted,#6f7c79)]">
                          Ta SMS ne čaka v vrsti — pošlje se takoj, ko pacientu vpišete ali spremenite telefon.
                        </p>
                      </div>
                    )}
                    <RecentList templateKey={tab} />
                  </div>
                </div>
              )}
            </CardTabs>
          </>
        )}
      </div>
    </>
  );
}

function GeneralBox({
  general,
  practiceName,
  readOnly,
  onSave,
}: {
  general: SmsGeneral;
  practiceName: string;
  readOnly: boolean;
  onSave: (fields: Partial<SmsGeneral>) => Promise<{ error?: string }>;
}) {
  const [name, setName] = useState(general.senderName);
  useEffect(() => setName(general.senderName), [general.senderName]);
  const [message, setMessage] = useState<string | null>(null);

  async function commitName() {
    if (name.trim() === general.senderName.trim()) return;
    if (name.trim().length > 40) {
      setMessage('Ime je lahko dolgo največ 40 znakov.');
      return;
    }
    const r = await onSave({ senderName: name });
    setMessage(r.error ?? null);
  }

  return (
    <section className="flex flex-col gap-3 rounded-md border border-[var(--line,#ccd6d4)] bg-[var(--surface,#fff)] p-4">
      <label className="flex flex-wrap items-center gap-2 text-sm text-[var(--ink-soft,#45524f)]">
        Ime ordinacije v SMS <span className="text-xs text-[var(--muted,#6f7c79)]">({'{ordinacija}'})</span>
        <input
          value={name}
          disabled={readOnly}
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          onBlur={commitName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
          placeholder={practiceName}
          className={`${INPUT_CLASS} w-72`}
        />
        <span className="text-xs text-[var(--muted,#6f7c79)]">Prazno = {practiceName || 'ime ordinacije'}. Brez č/š/ž je SMS cenejši.</span>
      </label>
      <label className="flex items-start gap-2 text-sm text-[var(--ink,#1c2624)]">
        <input
          type="checkbox"
          className="mt-0.5"
          checked={general.requireConsent}
          disabled={readOnly}
          onChange={async (e) => {
            const r = await onSave({ requireConsent: e.target.checked });
            setMessage(r.error ?? null);
          }}
        />
        <span>
          Opomnike pošiljaj le pacientom, ki so dali soglasje za SMS
          <span className="block text-xs text-[var(--muted,#6f7c79)]">
            Če ne označite, dobijo opomnike vsi pacienti s telefonom, razen tistih, ki so SMS zavrnili — tako kot opomnike po e-pošti.
          </span>
        </span>
      </label>
      {message && <span className="text-sm text-[var(--danger,#b3261e)]">{message}</span>}
    </section>
  );
}

function TemplateEditor({
  templateKey,
  body,
  enabled,
  senderName,
  readOnly,
  consentWarning,
  onSave,
}: {
  templateKey: SmsTemplateKey;
  body: string | null;
  enabled: boolean;
  senderName: string;
  readOnly: boolean;
  consentWarning: boolean;
  onSave: (fields: { body?: string | null; enabled?: boolean }) => Promise<{ error?: string }>;
}) {
  const def = SMS_TEMPLATE_DEFS[templateKey];
  const [text, setText] = useState(body ?? def.defaultBody);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const saved = body ?? def.defaultBody;
  const dirty = text !== saved;
  const problems = smsBodyProblems(text);

  const preview = renderSms(text, {
    ordinacija: senderName,
    ime: 'Ana',
    priimek: 'Novak',
    datum: '15. 1. 2027',
    ura: '09:30',
    // Same shape and length as the real short link (smsLinkUrl), so the SMS count is right.
    povezava: `https://dental-chart.pages.dev/${templateKey === 'sms_consent' ? 's' : 'c'}/Ab3dE7gH9k`,
  });
  const segments = smsSegments(preview);
  const unicode = smsNeedsUnicode(preview);

  function insertPlaceholder(key: string) {
    const el = textRef.current;
    const token = `{${key}}`;
    if (!el) {
      setText((t) => t + token);
      return;
    }
    const start = el.selectionStart ?? text.length;
    const end = el.selectionEnd ?? text.length;
    const next = text.slice(0, start) + token + text.slice(end);
    setText(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + token.length, start + token.length);
    });
  }

  async function save() {
    if (problems.length > 0) return;
    setSaving(true);
    const r = await onSave({ body: text });
    setSaving(false);
    setMessage(r.error ? { kind: 'error', text: r.error } : { kind: 'ok', text: 'Shranjeno.' });
  }

  async function reset() {
    setText(def.defaultBody);
    setSaving(true);
    const r = await onSave({ body: null });
    setSaving(false);
    setMessage(r.error ? { kind: 'error', text: r.error } : { kind: 'ok', text: 'Ponastavljeno na privzeto besedilo.' });
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-3">
        <div>
          <h2 className="text-base font-bold text-[var(--ink,#1c2624)]">{def.label}</h2>
          <p className="mt-1 text-sm text-[var(--ink-soft,#45524f)]">{def.description}</p>
        </div>
        <label className="flex items-center gap-2 text-sm font-medium text-[var(--ink,#1c2624)]">
          <input
            type="checkbox"
            checked={enabled}
            disabled={readOnly}
            onChange={async (e) => {
              const r = await onSave({ enabled: e.target.checked });
              if (r.error) setMessage({ kind: 'error', text: r.error });
            }}
          />
          Pošiljanje vklopljeno
        </label>
        {!enabled && (
          <p className="rounded bg-[#fbe9e7] px-3 py-2 text-sm text-[var(--danger,#b3261e)]">
            Izklopljeno — ta SMS se ne pošilja.
            {templateKey === 'sms_consent' && ' Stanje soglasja pacientov ostane, kot je; soglasje lahko zabeležite na kartoteki pacienta.'}
          </p>
        )}
        {consentWarning && enabled && (
          <p className="rounded bg-[#fff4e0] px-3 py-2 text-sm text-[#8a5a00]">
            Prošnja za soglasje je izklopljena, opomnike pa pošiljate le pacientom s soglasjem — novi pacienti jih ne bodo dobili. Odznačite
            »Opomnike pošiljaj le pacientom, ki so dali soglasje« zgoraj.
          </p>
        )}
        <div className="text-sm text-[var(--ink-soft,#45524f)]">
          <span className="font-semibold text-[var(--ink,#1c2624)]">Kdaj: </span>
          {def.when}
        </div>
        <label className="flex flex-col gap-1 text-sm font-medium text-[var(--ink,#1c2624)]">
          Besedilo
          <textarea
            ref={textRef}
            value={text}
            disabled={readOnly}
            rows={4}
            maxLength={SMS_MAX_BODY}
            onChange={(e) => {
              setText(e.target.value);
              setMessage(null);
            }}
            className={`${INPUT_CLASS} font-normal`}
          />
        </label>
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-[var(--muted,#6f7c79)]">Vstavi:</span>
            {def.placeholders.map((p) => (
              <button
                key={p}
                type="button"
                title={SMS_PLACEHOLDER_LABELS[p]}
                onClick={() => insertPlaceholder(p)}
                className="rounded-full border border-[var(--line,#ccd6d4)] px-2 py-0.5 text-xs text-[var(--ink-soft,#45524f)] hover:border-[var(--accent,#2e6e62)]"
              >
                {`{${p}}`} <span className="text-[var(--muted,#6f7c79)]">{SMS_PLACEHOLDER_LABELS[p]}</span>
              </button>
            ))}
          </div>
        )}
        {problems.length > 0 && <p className="text-sm text-[var(--danger,#b3261e)]">{problems.join(' ')}</p>}
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className={PRIMARY_CLASS} disabled={!dirty || problems.length > 0 || saving} onClick={save}>
              Shrani
            </button>
            <button type="button" className={BUTTON_CLASS} disabled={saving || (body === null && !dirty)} onClick={reset}>
              Ponastavi na privzeto
            </button>
            {message && (
              <span className={`text-sm ${message.kind === 'error' ? 'text-[var(--danger,#b3261e)]' : 'text-[var(--accent,#2e6e62)]'}`}>
                {message.text}
              </span>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-bold text-[var(--ink,#1c2624)]">Predogled</span>
        <div className="rounded-lg bg-[#eef2f1] p-4">
          <div className="max-w-[320px] rounded-2xl rounded-bl-sm bg-white px-3.5 py-2.5 text-sm leading-relaxed text-[var(--ink,#1c2624)] shadow-sm [overflow-wrap:anywhere]">
            {preview}
          </div>
        </div>
        <span className={`text-xs ${segments > 1 ? 'text-[#8a5a00]' : 'text-[var(--muted,#6f7c79)]'}`}>
          {preview.length} znakov · {segments} SMS{unicode ? ' · s č/š/ž ali drugimi posebnimi znaki (krajši SMS — 70 namesto 160 znakov)' : ''}
        </span>
        <span className="text-xs text-[var(--muted,#6f7c79)]">Primer: Ana Novak, termin 15. 1. 2027 ob 09:30. Povezava je v resničnem SMS drugačna, a enako dolga.</span>
      </div>
    </div>
  );
}

function QueueList({ templateKey, requireConsent, enabled }: { templateKey: SmsTemplateKey; requireConsent: boolean; enabled: boolean }) {
  const [rows, setRows] = useState<QueueRow[] | null>(null);
  const [runAt, setRunAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    const load =
      templateKey === 'sms_reminder'
        ? loadReminderQueue(requireConsent)
        : loadConfirmQueue(requireConsent).then((r) => ({ ...r, runAt: null as string | null }));
    void load.then((r) => {
      if (cancelled) return;
      setRows(r.rows);
      setRunAt(r.runAt);
      setError(r.error ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [templateKey, requireConsent]);

  const going = (rows ?? []).filter((r) => r.sendAt);
  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-bold text-[var(--ink,#1c2624)]">Čaka na pošiljanje</h3>
      {templateKey === 'sms_reminder' && runAt && (
        <p className="text-sm text-[var(--ink-soft,#45524f)]">
          Naslednje pošiljanje: <span className="font-semibold">{fmtDateTime(runAt)}</span> — termini čez 2 dni.
        </p>
      )}
      {!enabled && <p className="text-sm text-[var(--danger,#b3261e)]">Izklopljeno — spodnjim pacientom SMS ne bo poslan.</p>}
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
      {rows === null ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">Nalaganje …</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">
          {templateKey === 'sms_reminder' ? 'Ta dan ni terminov.' : 'Nobena potrditev ne čaka na SMS.'}
        </p>
      ) : (
        <>
          <p className="text-xs text-[var(--muted,#6f7c79)]">
            {enabled ? `Poslanih bo ${going.length} od ${rows.length}.` : `${rows.length} terminov.`}
          </p>
          <table className="w-full text-sm">
            <tbody>
              {rows.map((r) => (
                <tr key={r.appointmentId} className="border-t border-[var(--line,#ccd6d4)]">
                  <td className="py-1.5 pr-2 text-[var(--ink,#1c2624)]">{r.patientName}</td>
                  <td className="py-1.5 pr-2 text-[var(--ink-soft,#45524f)]">termin {fmtDateTime(r.startsAt)}</td>
                  <td className="py-1.5 text-right">
                    {r.sendAt && enabled ? (
                      <span className="text-[var(--accent,#2e6e62)]">
                        {templateKey === 'sms_reminder' ? 'bo poslan' : `okoli ${fmtDateTime(r.sendAt).split(' ').pop()}`}
                      </span>
                    ) : (
                      <span className="text-[var(--muted,#6f7c79)]">{r.reason ?? 'izklopljeno'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

function RecentList({ templateKey }: { templateKey: SmsTemplateKey }) {
  const [rows, setRows] = useState<SentRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRows(null);
    void loadRecentSms(templateKey).then((r) => {
      if (cancelled) return;
      setRows(r.rows);
      setError(r.error ?? null);
    });
    return () => {
      cancelled = true;
    };
  }, [templateKey]);

  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-sm font-bold text-[var(--ink,#1c2624)]">Zadnje poslano</h3>
      {error && <p className="text-sm text-[var(--danger,#b3261e)]">{error}</p>}
      {rows === null ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">Nalaganje …</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-[var(--muted,#6f7c79)]">Še nič.</p>
      ) : (
        <table className="w-full text-sm">
          <tbody>
            {rows.map((r) => (
              <tr
                key={r.id}
                className="cursor-pointer border-t border-[var(--line,#ccd6d4)] align-top hover:bg-[#f7f9f9]"
                onClick={() => setOpen(open === r.id ? null : r.id)}
              >
                <td className="py-1.5 pr-2 whitespace-nowrap text-[var(--ink-soft,#45524f)]">{fmtDateTime(r.sentAt)}</td>
                <td className="py-1.5 pr-2 text-[var(--ink,#1c2624)]">
                  {r.patientName}
                  {open === r.id && (
                    <span className="mt-1 block text-xs text-[var(--ink-soft,#45524f)] [overflow-wrap:anywhere]">
                      {r.text ?? 'Besedilo ni shranjeno.'}
                    </span>
                  )}
                </td>
                <td className="py-1.5 text-right text-[var(--muted,#6f7c79)]">{r.delivery ? (DELIVERY_LABEL[r.delivery] ?? r.delivery) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
