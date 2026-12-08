// Deno Edge Function, PUBLIC (deploy with --no-verify-jwt — AWS SNS calls
// this). A patient's reply to a hand-written email (migration 079):
//
//   SES receipt rule for REPLY_DOMAIN → (S3 bucket, for big replies) → SNS
//   topic → this function. It
//     1. checks the SNS signature (certificate from sns.<region>.amazonaws.com)
//        and that the topic is SES_INBOUND_TOPIC_ARN — a forged POST could
//        otherwise put a fake "reply" into a patient's record;
//     2. takes the raw email from the notification (SNS action, ≤ 150 KB) or
//        from S3 (S3 action + topic: the object is read, then deleted);
//     3. finds the patient by odgovor+<reply_token>@REPLY_DOMAIN, keeps the
//        new text without the quoted original, and stores it in
//        patient_messages (direction 'in') — live in the patient's Sporočila;
//     4. forwards a copy (with attachments) to the practice's reply address,
//        so nothing depends on the app alone.
//   Spam / virus marked by SES, unknown tokens and repeats are dropped.
//
// Secrets: REPLY_DOMAIN, SES_INBOUND_TOPIC_ARN (+ the SES_* ones the senders
// already use; with S3 the same IAM user needs s3:GetObject and
// s3:DeleteObject on the bucket).
//
// Deploy: supabase functions deploy ses-inbound-email --no-verify-jwt
import { createClient } from 'npm:@supabase/supabase-js@2';
// @deno-types="npm:@types/node-forge@1.3.11"
import forge from 'npm:node-forge@1.3.1';
import PostalMime from 'npm:postal-mime@2';
import { DeleteObjectCommand, GetObjectCommand, S3Client } from 'npm:@aws-sdk/client-s3@3';
import { resolveSenderIdentity, sendEmail } from '../_shared/email/send.ts';
import { renderPlainEmail } from '../_shared/email/templates.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const TOPIC_ARN = Deno.env.get('SES_INBOUND_TOPIC_ARN') ?? '';
const REPLY_DOMAIN = (Deno.env.get('REPLY_DOMAIN') ?? '').trim().toLowerCase();
const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const s3 = new S3Client({
  region: Deno.env.get('SES_REGION') ?? 'eu-central-1',
  credentials: { accessKeyId: Deno.env.get('SES_ACCESS_KEY_ID') ?? '', secretAccessKey: Deno.env.get('SES_SECRET_ACCESS_KEY') ?? '' },
});

const MAX_BODY = 5000;

interface SnsEnvelope {
  Type: string;
  MessageId: string;
  TopicArn: string;
  Subject?: string;
  Message: string;
  Timestamp: string;
  SignatureVersion: string;
  Signature: string;
  SigningCertURL: string;
  SubscribeURL?: string;
  Token?: string;
}

// ---------------------------------------------------------------- SNS signature

const certCache = new Map<string, forge.pki.Certificate>();

async function verifySns(m: SnsEnvelope): Promise<boolean> {
  let certUrl: URL;
  try {
    certUrl = new URL(m.SigningCertURL);
  } catch {
    return false;
  }
  if (certUrl.protocol !== 'https:' || !/^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(certUrl.hostname)) return false;
  let cert = certCache.get(certUrl.href);
  if (!cert) {
    const res = await fetch(certUrl.href);
    if (!res.ok) return false;
    cert = forge.pki.certificateFromPem(await res.text());
    certCache.set(certUrl.href, cert);
  }
  const fields =
    m.Type === 'Notification'
      ? ['Message', 'MessageId', ...(m.Subject != null ? ['Subject'] : []), 'Timestamp', 'TopicArn', 'Type']
      : ['Message', 'MessageId', 'SubscribeURL', 'Timestamp', 'Token', 'TopicArn', 'Type'];
  const canonical = fields.map((f) => `${f}\n${(m as unknown as Record<string, string>)[f]}\n`).join('');
  const md = m.SignatureVersion === '2' ? forge.md.sha256.create() : forge.md.sha1.create();
  md.update(canonical, 'utf8');
  try {
    return (cert.publicKey as forge.pki.rsa.PublicKey).verify(md.digest().bytes(), forge.util.decode64(m.Signature));
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- Reply text

/** The new text only: cut at the quoted original ("> …", "On … wrote:",
 *  "V tor., … napisal(a):", "From: / Od:" blocks, "-----Original Message-----"). */
const DATE_LINE = /^(on|v|dne|am|le|il)\s/i;

export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const header =
      /^>/.test(line) ||
      // "On … wrote:" / "V … je … napisal(a):" — the colon is required, and the
      // line (or the one before, when the client wrapped it) starts like a date
      // line or names an address; "…, kot je napisal" in a reply is the reply.
      (/(wrote|napisal|napisala|napisal\(a\)|schrieb|a écrit|ha scritto)\s*:\s*$/i.test(line) &&
        (DATE_LINE.test(line) || DATE_LINE.test((lines[i - 1] ?? '').trim()) || /@|<[^>]+>/.test(line))) ||
      /^-{2,}\s*(original message|izvirno sporočilo|prvotno sporočilo|forwarded message|posredovano sporočilo)/i.test(line) ||
      /^_{10,}$/.test(line) ||
      (/^(from|od):\s/i.test(line) && /^(sent|date|poslano|datum|to|za):\s/i.test((lines[i + 1] ?? '').trim()));
    if (header) {
      cut = i > 0 && DATE_LINE.test(lines[i - 1].trim()) && !DATE_LINE.test(line) && !/^>/.test(line) ? i - 1 : i;
      break;
    }
  }
  const kept = lines.slice(0, cut).join('\n').trim();
  return kept || text.trim();
}

function htmlToText(html: string): string {
  return html
    .replace(/<(br|\/p|\/div|\/li)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

// ---------------------------------------------------------------- Handler

interface SesReceived {
  notificationType?: string;
  mail?: { messageId?: string };
  receipt?: {
    recipients?: string[];
    spamVerdict?: { status?: string };
    virusVerdict?: { status?: string };
    action?: { type?: string; encoding?: string; bucketName?: string; objectKey?: string };
  };
  content?: string;
}

async function rawEmail(n: SesReceived): Promise<string | null> {
  const action = n.receipt?.action;
  if (n.content) return action?.encoding === 'BASE64' ? new TextDecoder().decode(Uint8Array.from(atob(n.content), (c) => c.charCodeAt(0))) : n.content;
  if (action?.type === 'S3' && action.bucketName && action.objectKey) {
    const obj = await s3.send(new GetObjectCommand({ Bucket: action.bucketName, Key: action.objectKey }));
    return (await obj.Body?.transformToString('utf-8')) ?? null;
  }
  return null;
}

/** The copy in S3 isn't kept once the reply is stored (or was dropped). */
async function deleteFromS3(n: SesReceived): Promise<void> {
  const action = n.receipt?.action;
  if (action?.type !== 'S3' || !action.bucketName || !action.objectKey) return;
  await s3.send(new DeleteObjectCommand({ Bucket: action.bucketName, Key: action.objectKey })).catch((e) => console.error('S3 delete failed:', e));
}

async function handleReceived(n: SesReceived): Promise<void> {
  if (n.receipt?.virusVerdict?.status === 'FAIL' || n.receipt?.spamVerdict?.status === 'FAIL') {
    console.warn('Inbound email dropped: spam/virus verdict', n.mail?.messageId);
    await deleteFromS3(n);
    return;
  }
  const tokenRe = new RegExp(`^odgovor\\+([a-z0-9]{8,64})@${REPLY_DOMAIN.replace(/\./g, '\\.')}$`, 'i');
  const token = (n.receipt?.recipients ?? []).map((r) => tokenRe.exec(r.trim())?.[1]).find(Boolean)?.toLowerCase();
  if (!token) {
    console.warn('Inbound email without a reply token:', n.receipt?.recipients);
    await deleteFromS3(n);
    return;
  }
  const messageId = n.mail?.messageId ?? null;
  if (messageId) {
    const { data: seen } = await supabase.from('patient_messages').select('id').eq('provider_message_id', messageId).maybeSingle();
    if (seen) {
      await deleteFromS3(n); // SNS delivers at least once
      return;
    }
  }
  const { data: patient } = await supabase
    .from('patients')
    .select('id, practice_id, first_name, last_name, email')
    .eq('reply_token', token)
    .maybeSingle();
  if (!patient) {
    console.warn('Inbound email for an unknown reply token');
    await deleteFromS3(n);
    return;
  }
  const raw = await rawEmail(n);
  if (!raw) {
    console.error('Inbound email without content (use the S3 action for large emails):', messageId);
    return;
  }
  const email = await PostalMime.parse(raw);
  const from = (email.from?.address ?? '').toLowerCase();
  const fullText = (email.text?.trim() ? email.text : htmlToText(email.html ?? '')).trim();
  const reply = stripQuoted(fullText);
  const attachments = (email.attachments ?? []).filter((a) => a.disposition !== 'inline' || !a.contentId);
  let body = reply || '(brez besedila)';
  if (attachments.length) body += `\n\n[${attachments.length === 1 ? 'Priloga' : `Priloge (${attachments.length})`}: ${attachments.map((a) => a.filename ?? 'datoteka').join(', ')} — v kopiji v e-pošti ordinacije]`;
  if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY - 1)}…`;

  const { error } = await supabase.from('patient_messages').insert({
    practice_id: patient.practice_id,
    patient_id: patient.id,
    channel: 'email',
    direction: 'in',
    address: from || 'neznan pošiljatelj',
    subject: (email.subject ?? '').replace(/[\r\n]+/g, ' ').slice(0, 200) || null,
    body,
    status: 'received',
    provider_message_id: messageId,
  });
  // 23505: a parallel delivery of the same notification stored it (unique
  // index, migration 084) — that one also forwards the copy.
  if (error?.code === '23505') return;
  if (error) throw new Error(`patient_messages insert failed: ${error.message}`); // SNS retries
  await deleteFromS3(n);

  // A copy to the practice (attachments included).
  const { data: practice } = await supabase
    .from('practices')
    .select('name, contact_email, email_sending_mode, custom_domain, custom_domain_sender_local_part, custom_domain_verified')
    .eq('id', patient.practice_id)
    .single();
  if (!practice?.contact_email) return;
  const name = `${patient.first_name} ${patient.last_name}`;
  const otherAddress = patient.email && from && patient.email.toLowerCase() !== from ? ` (pozor: z drugega naslova kot v kartoteki)` : '';
  try {
    await sendEmail({
      to: practice.contact_email,
      sender: resolveSenderIdentity({
        name: practice.name,
        emailSendingMode: practice.email_sending_mode,
        customDomain: practice.custom_domain,
        customDomainSenderLocalPart: practice.custom_domain_sender_local_part,
        customDomainVerified: practice.custom_domain_verified,
      }),
      replyTo: from || null,
      subject: `Odgovor pacienta ${name}: ${(email.subject ?? '').replace(/[\r\n]+/g, ' ')}`.slice(0, 200),
      html: renderPlainEmail({
        practiceName: practice.name,
        heading: `Odgovor pacienta ${name}`,
        message: `${name} <${from}>${otherAddress} je odgovoril(a) na sporočilo. Shranjeno je tudi v aplikaciji (Sporočila pri pacientu).\n\n${fullText}`,
      }),
      attachments: attachments
        .filter((a) => typeof a.content !== 'string')
        .map((a) => ({
          filename: (a.filename ?? 'priloga').replace(/[^\w.\-]/g, '_').slice(0, 80),
          contentType: a.mimeType || 'application/octet-stream',
          base64: bytesToBase64(new Uint8Array(a.content as ArrayBuffer)),
        })),
    });
  } catch (e) {
    console.error('Forwarding the reply to the practice failed:', e);
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (!TOPIC_ARN || !REPLY_DOMAIN) return new Response('Not configured', { status: 503 });
  // SNS posts JSON as text/plain.
  const envelope = (await req.json().catch(() => null)) as SnsEnvelope | null;
  if (!envelope?.Type || envelope.TopicArn !== TOPIC_ARN) return new Response('Unknown topic', { status: 403 });
  if (!(await verifySns(envelope))) return new Response('Bad signature', { status: 403 });

  if (envelope.Type === 'SubscriptionConfirmation' && envelope.SubscribeURL) {
    const url = new URL(envelope.SubscribeURL);
    if (/^sns\.[a-z0-9-]+\.amazonaws\.com$/.test(url.hostname)) await fetch(url.href);
    return new Response('Subscribed', { status: 200 });
  }
  if (envelope.Type !== 'Notification') return new Response('OK', { status: 200 });

  const notification = JSON.parse(envelope.Message) as SesReceived;
  if (notification.notificationType === 'Received') {
    try {
      await handleReceived(notification);
    } catch (e) {
      // 500 → SNS retries later.
      console.error('Inbound email failed:', e);
      return new Response('Error', { status: 500 });
    }
  }
  return new Response('OK', { status: 200 });
});
