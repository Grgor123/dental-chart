// Deno Edge Function — a message written by hand to a patient (Sporočila tab
// on the patient record, computer and phone; migration 078).
//
// Called from the browser with the signed-in user's own session (default JWT
// verification ON). The patient is read through a client carrying THAT
// user's JWT, so RLS decides whether this user may reach the patient at all.
// Only then does the service-role client send and log.
//
//   SMS   via Lertify (same account / sender as the reminders), to anyone
//         with a phone except a patient who declined SMS (Gregor 2026-12-02:
//         a message written by staff about the patient's care is like a
//         phone call). Logged in patient_messages; Lertify's delivery report
//         updates it. Replies arrive on the phone number registered as the
//         sender with Lertify, not in the app.
//   Email via SES from the practice's identity; refused for a patient who
//         unsubscribed. Logged in email_log as 'patient_message' (delivery
//         reports / bounces as for every email). Reply-To: with the secret
//         REPLY_DOMAIN set (migration 079), odgovor+<patient reply_token>@
//         REPLY_DOMAIN — SES receives the reply and ses-inbound-email puts it
//         in the patient's Sporočila (and forwards a copy to the practice);
//         without it, the practice's contact address as before.
//
// Deploy: supabase functions deploy send-patient-message
import { createClient } from 'npm:@supabase/supabase-js@2';
import { resolveSenderIdentity, sendEmail } from '../_shared/email/send.ts';
import { renderPlainEmail } from '../_shared/email/templates.ts';
import { logEmail } from '../_shared/email/log.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const LERTIFY_API_KEY = Deno.env.get('LERTIFY_API_KEY') ?? '';
const LERTIFY_SENDER = Deno.env.get('LERTIFY_SENDER') ?? '';
const REPLY_DOMAIN = (Deno.env.get('REPLY_DOMAIN') ?? '').trim().toLowerCase();

const MAX_SMS = 640; // up to ~4–10 segments depending on the characters
const MAX_EMAIL = 5000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

/** One line, no control characters — the subject goes into a raw MIME header. */
function singleLine(text: string, max: number): string {
  return text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, max);
}

// GSM 03.38 basic set + extension: anything else (č, š, ž …) needs Unicode SMS.
const GSM = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà^{}\\[~]|€'
);
function needsUnicode(text: string): boolean {
  for (const ch of text) if (!GSM.has(ch)) return true;
  return false;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401);
  // The caller, from the claims of their access token (the gateway already
  // verified it — see practice-users for why not auth.getUser()).
  let claims: { sub?: string; role?: string; email?: string } = {};
  try {
    claims = JSON.parse(atob(authHeader.replace(/^Bearer\s+/i, '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    return json({ error: 'Unauthorized' }, 401);
  }
  if (claims.role !== 'authenticated' || !claims.sub) return json({ error: 'Unauthorized' }, 401);

  const body = await req.json().catch(() => null);
  const patientId = typeof body?.patientId === 'string' ? body.patientId : null;
  const channel = body?.channel === 'sms' || body?.channel === 'email' ? (body.channel as 'sms' | 'email') : null;
  const text = typeof body?.text === 'string' ? body.text.replace(/\r\n/g, '\n').trim() : '';
  const subjectIn = typeof body?.subject === 'string' ? singleLine(body.subject, 200) : '';
  if (!patientId || !channel) return json({ error: 'Manjkajo podatki.' }, 400);
  if (!text) return json({ error: 'Vpišite besedilo sporočila.' }, 400);
  if (channel === 'sms' && text.length > MAX_SMS) return json({ error: `SMS je predolg (največ ${MAX_SMS} znakov).` }, 400);
  if (channel === 'email' && text.length > MAX_EMAIL) return json({ error: 'Sporočilo je predolgo.' }, 400);

  // The patient, through the user's own RLS.
  const asUser = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authHeader } } });
  const { data: patient } = await asUser
    .from('patients')
    .select('id, practice_id, first_name, last_name, phone, email, sms_consent_status, email_opt_out')
    .eq('id', patientId)
    .maybeSingle();
  if (!patient) return json({ error: 'Pacient ni bil najden.' }, 404);

  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  const { data: profile } = await service.from('user_profiles').select('full_name').eq('user_id', claims.sub).maybeSingle();
  const senderName = ((profile?.full_name as string | null) ?? '').trim() || claims.email || null;

  if (channel === 'sms') {
    if (!patient.phone) return json({ error: 'Pacient nima telefonske številke.' }, 400);
    if (patient.sms_consent_status === 'declined') return json({ error: 'Pacient ne želi prejemati SMS-ov.' }, 409);
    if (!LERTIFY_API_KEY || !LERTIFY_SENDER) return json({ error: 'Pošiljanje SMS ni nastavljeno.' }, 500);

    const res = await fetch('https://api.lertify.app/v1/sms/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apiKey: LERTIFY_API_KEY },
      body: JSON.stringify({
        sender: LERTIFY_SENDER,
        destinations: [patient.phone],
        message: { content: text, isUnicode: needsUnicode(text) },
        deliveryReportUrl: `${SUPABASE_URL}/functions/v1/lertify-delivery-webhook`,
      }),
    });
    const resBody: { messages?: { messageId?: string }[] } | null = await res.json().catch(() => null);
    const ok = res.ok;
    const row = {
      practice_id: patient.practice_id,
      patient_id: patient.id,
      channel: 'sms',
      direction: 'out',
      address: patient.phone,
      body: text,
      status: ok ? 'sent' : 'failed',
      delivery_status: ok ? 'SENT' : null,
      provider_message_id: resBody?.messages?.[0]?.messageId ?? null,
      error_message: ok ? null : `Lertify ${res.status}`,
      sent_by: claims.sub,
      sent_by_name: senderName,
    };
    const { error: logError } = await service.from('patient_messages').insert(row);
    if (logError) console.error('patient_messages insert failed:', logError.message);
    if (!ok) {
      console.error('Lertify send failed:', res.status, resBody);
      return json({ error: 'SMS-a ni bilo mogoče poslati.' }, 502);
    }
    return json({ ok: true });
  }

  // Email
  if (!patient.email) return json({ error: 'Pacient nima e-poštnega naslova.' }, 400);
  if (patient.email_opt_out) return json({ error: 'Pacient se je odjavil od e-pošte.' }, 409);
  const { data: practice } = await service
    .from('practices')
    .select('name, contact_email, email_sending_mode, custom_domain, custom_domain_sender_local_part, custom_domain_verified')
    .eq('id', patient.practice_id)
    .single();
  if (!practice) return json({ error: 'Ordinacija ni bila najdena.' }, 500);
  const sender = resolveSenderIdentity({
    name: practice.name,
    emailSendingMode: practice.email_sending_mode,
    customDomain: practice.custom_domain,
    customDomainSenderLocalPart: practice.custom_domain_sender_local_part,
    customDomainVerified: practice.custom_domain_verified,
  });
  const subject = subjectIn || `Sporočilo — ${practice.name}`;
  // The patient's own reply address (migration 079), else the practice's.
  let replyTo: string | null = practice.contact_email;
  if (REPLY_DOMAIN) {
    const { data: tokenRow } = await service.from('patients').select('reply_token').eq('id', patient.id).maybeSingle();
    const token = (tokenRow as { reply_token?: string } | null)?.reply_token;
    if (token) replyTo = `odgovor+${token}@${REPLY_DOMAIN}`;
  }
  const html = renderPlainEmail({ practiceName: practice.name, heading: subject, message: text });
  try {
    const { messageId } = await sendEmail({ to: patient.email, sender, replyTo, subject, html });
    await logEmail(service, {
      patientId: patient.id,
      emailType: 'patient_message',
      recipientEmail: patient.email,
      subject,
      bodyHtml: html,
      status: 'sent',
      providerMessageId: messageId,
      senderDomain: sender.fromDomain,
    });
    if (senderName && messageId) {
      await service.from('email_log').update({ sent_by_name: senderName }).eq('provider_message_id', messageId);
    }
    return json({ ok: true });
  } catch (sendError) {
    const errorMessage = sendError instanceof Error ? sendError.message : String(sendError);
    console.error('Patient email failed:', sendError);
    await logEmail(service, {
      patientId: patient.id,
      emailType: 'patient_message',
      recipientEmail: patient.email,
      subject,
      bodyHtml: html,
      status: 'failed',
      senderDomain: sender.fromDomain,
      errorMessage,
    });
    return json({ error: 'E-pošte ni bilo mogoče poslati.' }, 502);
  }
});
