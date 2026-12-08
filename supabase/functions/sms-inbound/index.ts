// Deno Edge Function, PUBLIC (deploy with --no-verify-jwt — the practice's
// business phone calls this). Patients' SMS replies into the app (Gregor,
// 2026-12-03): Lertify delivers replies to the sender number
// (+38668679415, a business-only phone); the app "SMS Gateway for Android"
// (capcom6/android-sms-gateway, local mode) on that phone posts each incoming
// SMS here as an `sms:received` webhook.
//
//   1. Checks the app's signature: X-Signature = hex HMAC-SHA256 of
//      (raw body + X-Timestamp) with SMS_WEBHOOK_SIGNING_KEY (the key from the
//      app's Settings → Webhooks → Signing Key). Anything else → 401.
//   2. Keeps ONLY messages from a phone number in a patient record of the
//      practice (SMS_INBOUND_PRACTICE_ID). Everything else — suppliers, the
//      bank, colleagues — is dropped at once: not stored, its content never
//      logged (GDPR: data minimisation; a business-only phone).
//   3. A number shared by several patients (a parent's phone on children's
//      records): the patient who most recently got an SMS from us there.
//   4. Stores it in patient_messages (channel 'sms', direction 'in') — live
//      in the patient's Sporočila. SMS has no threads: it shows in time order
//      after whatever we sent last. Nothing is confirmed or cancelled from
//      the text.
//   Always 2xx for a valid request, so the app doesn't retry; the envelope
//   id dedupes its retries.
//
// Secrets: SMS_WEBHOOK_SIGNING_KEY, SMS_INBOUND_PRACTICE_ID. One SMS sender
// for the whole installation today (LERTIFY_SENDER), hence one practice.
//
// Deploy: supabase functions deploy sms-inbound --no-verify-jwt
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SIGNING_KEY = Deno.env.get('SMS_WEBHOOK_SIGNING_KEY') ?? '';
const PRACTICE_ID = Deno.env.get('SMS_INBOUND_PRACTICE_ID') ?? '';
const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const MAX_BODY = 4800; // room for the shared-number note (column limit 5000)

async function hmacHex(key: string, data: string): Promise<string> {
  const cryptoKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(data)));
  return [...sig].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Digits in international form without "+": "041 234 567" → "38641234567",
 *  "+386 41 …" / "0038641…" → "38641…". Slovenian national numbers assumed. */
export function phoneKey(raw: string): string {
  let d = raw.replace(/\D/g, '');
  if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = `386${d.slice(1)}`;
  return d;
}

interface Envelope {
  id?: string;
  event?: string;
  deviceId?: string;
  payload?: { messageId?: string; message?: string; sender?: string; recipient?: string | null; receivedAt?: string };
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!SIGNING_KEY || !PRACTICE_ID) return new Response('Not configured', { status: 503 });

  const raw = await req.text();
  const signature = (req.headers.get('X-Signature') ?? '').toLowerCase();
  const timestamp = req.headers.get('X-Timestamp') ?? '';
  if (!signature || !timestamp || !sameText(signature, await hmacHex(SIGNING_KEY, raw + timestamp))) {
    return new Response('Bad signature', { status: 401 });
  }

  let envelope: Envelope;
  try {
    envelope = JSON.parse(raw);
  } catch {
    return new Response('Invalid JSON', { status: 400 });
  }
  if (envelope.event !== 'sms:received') return new Response('Ignored', { status: 200 });
  const text = (envelope.payload?.message ?? '').trim();
  const sender = envelope.payload?.sender ?? '';
  const key = phoneKey(sender);
  if (!text || key.length < 8) return new Response('Ignored', { status: 200 });

  const dedupeId = `sms-gate:${envelope.id ?? `${envelope.payload?.messageId}:${envelope.payload?.receivedAt}`}`;
  const { data: seen } = await supabase.from('patient_messages').select('id').eq('provider_message_id', dedupeId).maybeSingle();
  if (seen) return new Response('OK', { status: 200 });

  // Patients of the practice with this number (phones are stored E.164; the
  // last 8 digits narrow the search, the full key decides).
  const { data: candidates, error } = await supabase
    .from('patients')
    .select('id, phone')
    .eq('practice_id', PRACTICE_ID)
    .like('phone', `%${key.slice(-8)}`);
  if (error) return new Response('Lookup failed', { status: 500 });
  const matches = (candidates ?? []).filter((p) => p.phone && phoneKey(p.phone as string) === key);
  // Not a patient: dropped, nothing stored or logged about it.
  if (matches.length === 0) return new Response('OK', { status: 200 });

  let patientId = matches[0].id as string;
  if (matches.length > 1) {
    // Who did we text last on this number?
    const ids = matches.map((m) => m.id as string);
    const [hand, reminders] = await Promise.all([
      supabase.from('patient_messages').select('patient_id, created_at').in('patient_id', ids).eq('channel', 'sms').eq('direction', 'out').order('created_at', { ascending: false }).limit(1),
      supabase.from('appointment_reminders').select('sent_at, appointments!inner(patient_id)').in('appointments.patient_id', ids).order('sent_at', { ascending: false }).limit(1),
    ]);
    const lastHand = hand.data?.[0] as { patient_id: string; created_at: string } | undefined;
    const lastReminder = reminders.data?.[0] as unknown as { sent_at: string; appointments: { patient_id: string } } | undefined;
    if (lastHand && (!lastReminder || lastHand.created_at >= lastReminder.sent_at)) patientId = lastHand.patient_id;
    else if (lastReminder) patientId = lastReminder.appointments.patient_id;
  }

  const body = text.length > MAX_BODY ? `${text.slice(0, MAX_BODY - 1)}…` : text;
  // The phone's receive time; an unreadable one falls back to now — throwing
  // here would make the app retry the same SMS forever (review 2026-12-08).
  const receivedAt = envelope.payload?.receivedAt ? new Date(envelope.payload.receivedAt) : null;
  const { error: insertError } = await supabase.from('patient_messages').insert({
    practice_id: PRACTICE_ID,
    patient_id: patientId,
    channel: 'sms',
    direction: 'in',
    address: sender,
    body: matches.length > 1 ? `${body}\n\n[Ta številka je vpisana pri ${matches.length} pacientih — pripisano tistemu, ki mu je bil zadnji poslan SMS.]` : body,
    status: 'received',
    provider_message_id: dedupeId,
    ...(receivedAt && !isNaN(receivedAt.getTime()) ? { created_at: receivedAt.toISOString() } : {}),
  });
  // 23505: a parallel retry of the same SMS stored it already (migration 084).
  if (insertError && insertError.code !== '23505') return new Response('Store failed', { status: 500 }); // the app retries
  return new Response('OK', { status: 200 });
});
