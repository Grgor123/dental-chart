// "Pošlji e-pošto in SMS za potrditev termina" (Gregor, 2026-11-11) — for
// phone bookings and rebooked patients whose appointment is too close for the
// regular reminders (email 2 days before at 09:00, SMS at 14:00). Ticked, the
// save sets appointments.confirm_requested_at (migration 055): the reminder
// email with the "Pridem / Ne pridem" link goes out at once, the SMS 2 hours
// later if still unanswered. Shared by Koledar's and the patient record's
// booking windows. The note follows menu SMS (migration 100): whether the
// confirmation SMS is switched on and whether it needs SMS consent.
import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

/** Menu SMS settings for this note; read once per window. */
function useConfirmSmsRules(): { smsOn: boolean; requireConsent: boolean } {
  const [rules, setRules] = useState({ smsOn: true, requireConsent: true });
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      supabase.from('sms_templates').select('enabled').eq('template_key', 'sms_confirm_request').maybeSingle(),
      supabase.from('practice_settings').select('sms_require_consent').maybeSingle(),
    ]).then(([t, s]) => {
      if (cancelled) return;
      setRules({
        smsOn: t.error ? true : t.data?.enabled !== false,
        requireConsent: s.error ? true : ((s.data?.sms_require_consent as boolean | undefined) ?? true),
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return rules;
}

function formatWhen(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()}. ${d.getMonth() + 1}. ob ${d.toLocaleTimeString('sl-SI', { hour: '2-digit', minute: '2-digit' })}`;
}

export function ConfirmRequestCheckbox({
  checked,
  onChange,
  lastRequestedAt,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** When it was last asked for this appointment, if ever. */
  lastRequestedAt?: string | null;
}) {
  const { smsOn, requireConsent } = useConfirmSmsRules();
  return (
    <label className="flex items-start gap-2 text-sm text-[var(--ink,#1c2624)]">
      <input type="checkbox" className="mt-0.5" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        {smsOn ? 'Pošlji e-pošto in SMS za potrditev termina' : 'Pošlji e-pošto za potrditev termina'}
        <span className="block text-xs text-[var(--muted,#6f7c79)]">
          {smsOn
            ? `E-pošta s povezavo »Pridem / Ne pridem« gre takoj ob shranjevanju, SMS čez 2 uri, če pacient ne odgovori (SMS le med 8. in 20. uro${
                requireConsent ? ' in pacientom s soglasjem za SMS' : '; ne pacientom, ki so SMS zavrnili'
              }).`
            : 'E-pošta s povezavo »Pridem / Ne pridem« gre takoj ob shranjevanju. SMS za potrditev termina je izklopljen (meni SMS).'}
          {lastRequestedAt && ` Zadnjič poslano ${formatWhen(lastRequestedAt)}.`}
        </span>
      </span>
    </label>
  );
}
