import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { usePracticeContext } from '../contexts/PracticeContext';
import { SMS_TEMPLATE_DEFS, type SmsTemplateKey } from '../../supabase/functions/_shared/sms/templateDefs';
import { SMS_REMINDER_DAYS_BEFORE, SMS_REMINDER_HOUR } from '../../supabase/functions/_shared/email/templateDefs';

// Menu "SMS" (migration 100): the automatic SMS texts, on / off, the name for
// {ordinacija}, the consent rule — plus what is due to go out and what went
// out lately. Everyone reads, owners write (RLS).

export interface SmsOverride {
  body: string | null;
  enabled: boolean;
}

export interface SmsGeneral {
  /** Saved name, '' = the practice's own name. */
  senderName: string;
  requireConsent: boolean;
}

export interface QueueRow {
  appointmentId: string;
  patientName: string;
  startsAt: string;
  /** When it goes out (ISO), or null when it won't. */
  sendAt: string | null;
  /** Why not, when sendAt is null. */
  reason: string | null;
}

export interface SentRow {
  id: string;
  sentAt: string;
  patientName: string;
  text: string | null;
  delivery: string | null;
}

interface PatientJoin {
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  sms_consent_status: string | null;
}

function nameOf(p: { first_name?: string | null; last_name?: string | null } | null | undefined): string {
  return `${p?.last_name ?? ''} ${p?.first_name ?? ''}`.trim() || '—';
}

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

const HOUR_MS = 3600000;

export function useSmsTemplates() {
  const { practiceId } = usePracticeContext();
  const [overrides, setOverrides] = useState<Partial<Record<SmsTemplateKey, SmsOverride>>>({});
  const [general, setGeneral] = useState<SmsGeneral>({ senderName: '', requireConsent: true });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [t, s] = await Promise.all([
      supabase.from('sms_templates').select('template_key, body, enabled'),
      supabase.from('practice_settings').select('sms_sender_name, sms_require_consent').maybeSingle(),
    ]);
    setLoading(false);
    if (t.error || s.error) {
      setError((t.error ?? s.error)!.message);
      return;
    }
    setError(null);
    const next: Partial<Record<SmsTemplateKey, SmsOverride>> = {};
    for (const r of t.data ?? []) next[r.template_key as SmsTemplateKey] = { body: r.body as string | null, enabled: r.enabled as boolean };
    setOverrides(next);
    setGeneral({
      senderName: (s.data?.sms_sender_name as string | null | undefined) ?? '',
      requireConsent: (s.data?.sms_require_consent as boolean | undefined) ?? true,
    });
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** Saves text and / or on-off. A text equal to the default is stored as null. */
  async function saveTemplate(key: SmsTemplateKey, fields: { body?: string | null; enabled?: boolean }): Promise<{ error?: string }> {
    if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
    const current = overrides[key];
    let body = fields.body !== undefined ? fields.body : (current?.body ?? null);
    if (body !== null && body.trim() === SMS_TEMPLATE_DEFS[key].defaultBody) body = null;
    const { error: upsertError } = await supabase.from('sms_templates').upsert(
      {
        practice_id: practiceId,
        template_key: key,
        body: body === null ? null : body.trim(),
        enabled: fields.enabled ?? current?.enabled ?? true,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'practice_id,template_key' }
    );
    await reload();
    return upsertError ? { error: upsertError.message } : {};
  }

  async function saveGeneral(fields: Partial<SmsGeneral>): Promise<{ error?: string }> {
    if (!practiceId) return { error: 'Ordinacija ni bila najdena.' };
    const values: Record<string, unknown> = { practice_id: practiceId, updated_at: new Date().toISOString() };
    if (fields.senderName !== undefined) values.sms_sender_name = fields.senderName.trim() || null;
    if (fields.requireConsent !== undefined) values.sms_require_consent = fields.requireConsent;
    const { error: upsertError } = await supabase.from('practice_settings').upsert(values);
    await reload();
    return upsertError ? { error: upsertError.message } : {};
  }

  return { overrides, general, loading, error, saveTemplate, saveGeneral, reload };
}

/** Whether a patient may get a reminder SMS — same rule as the function. */
function blockReason(p: PatientJoin | null, requireConsent: boolean): string | null {
  if (!p?.phone) return 'ni telefona';
  if (p.sms_consent_status === 'declined') return 'SMS je zavrnil(a)';
  if (p.sms_consent_status === 'granted' || !requireConsent) return null;
  return p.sms_consent_status === 'pending' ? 'soglasje še ni potrjeno' : 'ni soglasja';
}

/** Lists of reminders since each appointment's request (or ever). */
async function smsSentAfter(appointmentIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (appointmentIds.length === 0) return map;
  const { data } = await supabase.from('appointment_reminders').select('appointment_id, sent_at').in('appointment_id', appointmentIds);
  for (const r of data ?? []) {
    const list = map.get(r.appointment_id as string) ?? [];
    list.push(r.sent_at as string);
    map.set(r.appointment_id as string, list);
  }
  return map;
}

function sentSince(map: Map<string, string[]>, id: string, since: string | null): boolean {
  const list = map.get(id) ?? [];
  return since ? list.some((t) => t >= since) : list.length > 0;
}

/** The next 14:00 run and the appointments it covers. */
export async function loadReminderQueue(requireConsent: boolean): Promise<{ runAt: string; rows: QueueRow[]; error?: string }> {
  const now = new Date();
  const run = new Date(now);
  run.setHours(SMS_REMINDER_HOUR, 0, 0, 0);
  // The job sends during the 14:00 hour; after it, the next run is tomorrow.
  if (now.getHours() > SMS_REMINDER_HOUR) run.setDate(run.getDate() + 1);
  const dayStart = new Date(run);
  dayStart.setDate(dayStart.getDate() + SMS_REMINDER_DAYS_BEFORE);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);

  const { data, error } = await supabase
    .from('appointments')
    .select('id, starts_at, status, confirm_requested_at, patients(first_name, last_name, phone, sms_consent_status)')
    .gte('starts_at', dayStart.toISOString())
    .lt('starts_at', dayEnd.toISOString())
    .neq('status', 'cancelled')
    .order('starts_at');
  if (error) return { runAt: run.toISOString(), rows: [], error: error.message };
  const sent = await smsSentAfter((data ?? []).map((a) => a.id as string));
  const rows: QueueRow[] = (data ?? []).map((a) => {
    const patient = one(a.patients as PatientJoin | PatientJoin[] | null);
    const requested = a.confirm_requested_at as string | null;
    let reason: string | null = null;
    if (['confirmed', 'completed', 'no_show'].includes(a.status as string)) reason = 'že potrdil(a)';
    else if (requested && Date.parse(requested) > run.getTime() - 2 * HOUR_MS) reason = 'gre SMS za potrditev termina';
    else if (sentSince(sent, a.id as string, requested)) reason = 'SMS je že poslan';
    else reason = blockReason(patient, requireConsent);
    return {
      appointmentId: a.id as string,
      patientName: nameOf(patient),
      startsAt: a.starts_at as string,
      sendAt: reason ? null : run.toISOString(),
      reason,
    };
  });
  return { runAt: run.toISOString(), rows };
}

/** Requested confirmations still waiting for their SMS. */
export async function loadConfirmQueue(requireConsent: boolean): Promise<{ rows: QueueRow[]; error?: string }> {
  const now = Date.now();
  const { data, error } = await supabase
    .from('appointments')
    .select('id, starts_at, status, confirm_requested_at, patients(first_name, last_name, phone, sms_consent_status)')
    .not('confirm_requested_at', 'is', null)
    .gte('confirm_requested_at', new Date(now - 3 * 24 * HOUR_MS).toISOString())
    .gt('starts_at', new Date(now).toISOString())
    .in('status', ['scheduled', 'sent'])
    .order('starts_at');
  if (error) return { rows: [], error: error.message };
  const sent = await smsSentAfter((data ?? []).map((a) => a.id as string));
  const rows: QueueRow[] = [];
  for (const a of data ?? []) {
    const requested = a.confirm_requested_at as string;
    if (sentSince(sent, a.id as string, requested)) continue;
    const patient = one(a.patients as PatientJoin | PatientJoin[] | null);
    const reason = blockReason(patient, requireConsent);
    // 2 hours after the request, only 08:00–20:00 (the job runs every 15 minutes).
    const at = new Date(Math.max(Date.parse(requested) + 2 * HOUR_MS, now));
    if (at.getHours() < 8) at.setHours(8, 0, 0, 0);
    else if (at.getHours() >= 20) {
      at.setDate(at.getDate() + 1);
      at.setHours(8, 0, 0, 0);
    }
    rows.push({
      appointmentId: a.id as string,
      patientName: nameOf(patient),
      startsAt: a.starts_at as string,
      sendAt: reason ? null : at.toISOString(),
      reason,
    });
  }
  return { rows };
}

/** The last SMS of one kind. Reminders and requested confirmations share a
 *  table; a reminder sent after the appointment's request counts as the
 *  confirmation SMS. */
export async function loadRecentSms(key: SmsTemplateKey): Promise<{ rows: SentRow[]; error?: string }> {
  if (key === 'sms_consent') {
    const { data, error } = await supabase
      .from('patient_sms_consents')
      .select('id, requested_at, message_text, patients(first_name, last_name)')
      .order('requested_at', { ascending: false })
      .limit(15);
    if (error) return { rows: [], error: error.message };
    return {
      rows: (data ?? []).map((r) => ({
        id: r.id as string,
        sentAt: r.requested_at as string,
        patientName: nameOf(one(r.patients as unknown as { first_name: string; last_name: string } | null)),
        text: (r.message_text as string | null) ?? null,
        delivery: null,
      })),
    };
  }
  const { data, error } = await supabase
    .from('appointment_reminders')
    .select('id, sent_at, message_text, delivery_status, appointments(confirm_requested_at, patients(first_name, last_name))')
    .order('sent_at', { ascending: false })
    .limit(60);
  if (error) return { rows: [], error: error.message };
  const rows: SentRow[] = [];
  for (const r of data ?? []) {
    const appt = one(
      r.appointments as unknown as
        | { confirm_requested_at: string | null; patients: { first_name: string; last_name: string } | null }
        | { confirm_requested_at: string | null; patients: { first_name: string; last_name: string } | null }[]
        | null
    );
    const requested = appt?.confirm_requested_at ?? null;
    const isConfirm = !!requested && (r.sent_at as string) >= requested;
    if ((key === 'sms_confirm_request') !== isConfirm) continue;
    rows.push({
      id: r.id as string,
      sentAt: r.sent_at as string,
      patientName: nameOf(one(appt?.patients ?? null)),
      text: (r.message_text as string | null) ?? null,
      delivery: (r.delivery_status as string | null) ?? null,
    });
    if (rows.length >= 15) break;
  }
  return { rows };
}
