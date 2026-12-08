// Deno Edge Function, PUBLIC (deploy with --no-verify-jwt — AWS SNS calls
// this, it holds no Supabase session at all). Receives SES's Bounce/
// Complaint/Delivery events via an SNS topic subscription and:
//   - updates the matching email_log row's status
//   - on a PERMANENT bounce or ANY complaint, opts the patient out of
//     future email (email_opt_out = true) — see CLAUDE.md's "Email
//     notifications" section for why this is load-bearing, not optional:
//     AWS enforces bounce-rate/complaint-rate thresholds and will throttle
//     or suspend a sending account that exceeds them.
//
// Since the code review of 2026-12-08:
//   - a message counts only with a valid AWS SNS signature AND from our own
//     topic (SES_BOUNCE_TOPIC_ARN; default below) — a forged POST used to be
//     able to opt any address out, and make the function fetch any URL;
//   - only the patient(s) the email was actually sent to (its email_log rows)
//     are opted out — not every patient with that address in every practice;
//   - a Transient bounce (full mailbox) leaves the log status alone instead of
//     showing staff "vrnjena — napačen naslov".
//
// Deploy: supabase functions deploy ses-bounce-webhook --no-verify-jwt
import { createClient } from 'npm:@supabase/supabase-js@2';
import { isSnsUrl, verifySns, type SnsEnvelope } from '../_shared/sns.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
// The SES configuration set's Bounce/Complaint topic (CLAUDE.md, "Email
// notifications"). A new project sets SES_BOUNCE_TOPIC_ARN to its own topic.
const TOPIC_ARN = Deno.env.get('SES_BOUNCE_TOPIC_ARN') ?? 'arn:aws:sns:eu-central-1:374313599169:ses-bounce-complaint-notifications';
const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

interface SesMailEvent {
  eventType?: string; // 'Bounce' | 'Complaint' | 'Delivery' | ...
  notificationType?: string; // the older SES notification format
  mail?: { messageId?: string; commonHeaders?: { to?: string[] }; destination?: string[] };
  bounce?: { bounceType?: string; bouncedRecipients?: { emailAddress?: string }[] };
  complaint?: { complaintFeedbackType?: string; complainedRecipients?: { emailAddress?: string }[] };
}

/** "Ana <ana@x.si>" or "ana@x.si" → "ana@x.si". */
function bareAddress(value: string | undefined): string | null {
  if (!value) return null;
  const m = /<([^>]+)>/.exec(value);
  return (m ? m[1] : value).trim().toLowerCase() || null;
}

/** The patients this email went to: its email_log rows (one per recipient),
 *  limited to the recipients the event names. */
async function patientsOfMessage(messageId: string | undefined, recipients: string[]): Promise<string[]> {
  if (!messageId) return [];
  const { data } = await supabase.from('email_log').select('patient_id, recipient_email').eq('provider_message_id', messageId);
  const wanted = new Set(recipients);
  return [
    ...new Set(
      ((data ?? []) as { patient_id: string | null; recipient_email: string }[])
        .filter((r) => r.patient_id && (wanted.size === 0 || wanted.has(r.recipient_email.trim().toLowerCase())))
        .map((r) => r.patient_id as string),
    ),
  ];
}

async function updateLog(messageId: string | undefined, status: 'bounced' | 'complained' | 'delivered'): Promise<void> {
  if (!messageId) return;
  await supabase.from('email_log').update({ status, updated_at: new Date().toISOString() }).eq('provider_message_id', messageId);
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });

  const envelope = (await req.json().catch(() => null)) as SnsEnvelope | null;
  if (!envelope?.Type) return new Response('Invalid JSON', { status: 400 });
  if (envelope.TopicArn !== TOPIC_ARN) return new Response('Unknown topic', { status: 403 });
  if (!(await verifySns(envelope))) return new Response('Bad signature', { status: 403 });

  // SNS subscription-confirmation handshake — handled on every request
  // defensively, since SNS can re-send it if a topic is recreated.
  if (envelope.Type === 'SubscriptionConfirmation') {
    if (isSnsUrl(envelope.SubscribeURL)) {
      try {
        await fetch(envelope.SubscribeURL!);
      } catch (confirmError) {
        console.error('Failed to confirm SNS subscription:', confirmError);
        return new Response('Failed to confirm subscription', { status: 500 });
      }
    }
    return new Response('Subscription confirmed', { status: 200 });
  }
  if (envelope.Type !== 'Notification') return new Response('Ignored', { status: 200 });

  // The SNS Message field is itself a JSON string holding the SES event.
  let sesEvent: SesMailEvent;
  try {
    sesEvent = JSON.parse(envelope.Message ?? '{}');
  } catch {
    return new Response('Ignored', { status: 200 });
  }
  const eventType = sesEvent.eventType ?? sesEvent.notificationType;
  const messageId = sesEvent.mail?.messageId;
  const now = new Date().toISOString();

  if (eventType === 'Bounce') {
    // Only a PERMANENT bounce means the address doesn't work. A Transient one
    // (full mailbox, temporary failure) leaves the log status as it is.
    if (sesEvent.bounce?.bounceType === 'Permanent') {
      await updateLog(messageId, 'bounced');
      const recipients = (sesEvent.bounce.bouncedRecipients ?? []).map((r) => bareAddress(r.emailAddress)).filter((e): e is string => !!e);
      const patientIds = await patientsOfMessage(messageId, recipients);
      if (patientIds.length) {
        await supabase.from('patients').update({ email_opt_out: true, email_opt_out_at: now }).in('id', patientIds).eq('email_opt_out', false);
        await supabase.from('patients').update({ email_bounced: true }).in('id', patientIds);
      }
    }
  } else if (eventType === 'Complaint') {
    await updateLog(messageId, 'complained');
    const recipients = (sesEvent.complaint?.complainedRecipients ?? []).map((r) => bareAddress(r.emailAddress)).filter((e): e is string => !!e);
    const patientIds = await patientsOfMessage(messageId, recipients);
    if (patientIds.length) {
      await supabase.from('patients').update({ email_opt_out: true, email_opt_out_at: now }).in('id', patientIds).eq('email_opt_out', false);
    }
  } else if (eventType === 'Delivery') {
    await updateLog(messageId, 'delivered');
  } else {
    console.error('Unrecognized SES event type:', eventType);
  }

  return new Response('OK', { status: 200 });
});
