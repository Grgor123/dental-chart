// Amazon SES wrapper — builds a raw MIME message (so it can always carry an
// optional .ics attachment) and sends it via SESv2's Content.Raw.Data,
// using the official AWS SDK v3 through Deno's native npm: specifier
// support (no hand-rolled SigV4 signing needed).
//
// Also resolves WHICH verified identity a given practice sends from: the
// shared platform domain by default, or a practice's own verified custom
// domain (supabase/migrations/016_add_email_notifications.sql,
// scripts/provision-practice-domain.mjs) — both live under the SAME AWS
// account/credentials already configured here, so this is just picking
// which already-verified "From" header to use, never a separate client or
// credential per domain.
import { SESv2Client, SendEmailCommand } from 'npm:@aws-sdk/client-sesv2@3';

const SES_ACCESS_KEY_ID = Deno.env.get('SES_ACCESS_KEY_ID')!;
const SES_SECRET_ACCESS_KEY = Deno.env.get('SES_SECRET_ACCESS_KEY')!;
const SES_REGION = Deno.env.get('SES_REGION')!;
// e.g. "notifications@mail.example.com" — the shared platform identity
// every practice sends from until/unless it has its own verified domain.
const SES_SENDER_ADDRESS = Deno.env.get('SES_SENDER_ADDRESS')!;

const sesClient = new SESv2Client({
  region: SES_REGION,
  credentials: { accessKeyId: SES_ACCESS_KEY_ID, secretAccessKey: SES_SECRET_ACCESS_KEY },
});

export interface PracticeSenderConfig {
  name: string;
  emailSendingMode: 'platform_default' | 'custom_domain';
  customDomain: string | null;
  customDomainSenderLocalPart: string;
  customDomainVerified: boolean;
}

export interface SenderIdentity {
  fromAddress: string;
  fromDomain: string;
  fromDisplayName: string;
}

// A practice mid-verification (or one whose mode was flipped before DNS
// actually propagated) silently falls back to the platform domain rather
// than sending from an unverified identity or failing outright — this is
// why customDomainVerified is checked, not just emailSendingMode.
export function resolveSenderIdentity(practice: PracticeSenderConfig): SenderIdentity {
  if (practice.emailSendingMode === 'custom_domain' && practice.customDomainVerified && practice.customDomain) {
    return {
      fromAddress: `${practice.customDomainSenderLocalPart}@${practice.customDomain}`,
      fromDomain: practice.customDomain,
      fromDisplayName: practice.name,
    };
  }
  const fromDomain = SES_SENDER_ADDRESS.split('@')[1] ?? SES_SENDER_ADDRESS;
  return { fromAddress: SES_SENDER_ADDRESS, fromDomain, fromDisplayName: practice.name };
}

function utf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

// MIME line-wrap for base64 content — RFC 2045 recommends 76 chars/line.
function wrapBase64(b64: string): string {
  return b64.replace(/(.{76})/g, '$1\r\n');
}

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 127) return false;
  }
  return true;
}

/** A header value with every line break / control character removed. */
function singleHeaderLine(text: string): string {
  return text.replace(/[\r\n\u0000-\u001f\u007f]+/g, '').trim();
}

// RFC 2047 encoded-word — only needed for headers containing non-ASCII
// (Slovene č/š/ž show up in practice names and subjects).
function encodeHeaderValue(text: string): string {
  // Never a line break in a header: a value taken from outside (an inbound
  // email's subject, a patient's name) could otherwise add its own headers
  // or body (review 2026-12-08).
  text = text.replace(/[\r\n\u0000-\u001f\u007f]+/g, ' ');
  if (isAscii(text)) return text;
  return `=?UTF-8?B?${utf8Base64(text)}?=`;
}

export interface SendEmailInput {
  to: string;
  sender: SenderIdentity;
  replyTo?: string | null;
  subject: string;
  html: string;
  /** Plain-text version sent alongside the HTML; derived from the HTML when
      not given. Gmail treats HTML-only mail as bulk (Gregor 2026-12-23). */
  text?: string;
  attachmentIcs?: { filename: string; content: string; method?: 'REQUEST' | 'CANCEL' } | null;
  /** Other files (e.g. an invoice PDF), already base64-encoded. */
  attachments?: { filename: string; contentType: string; base64: string }[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: ' ' };

/** A readable plain-text version of our own email HTML: links as
 *  "label: url", paragraphs and line breaks kept. */
export function htmlToText(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
      const text = label.replace(/<[^>]+>/g, '').trim();
      return text && text !== href ? `${text}: ${href}` : href;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h[1-6]|tr|div|li)>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_m, e: string) => ENTITIES[e])
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function sendEmail(input: SendEmailInput): Promise<{ messageId: string | null }> {
  const boundary = `----=_Part_${crypto.randomUUID()}`;
  const fromHeader = `${encodeHeaderValue(input.sender.fromDisplayName)} <${input.sender.fromAddress}>`;
  // Addresses come from patient records and settings: never a line break in a
  // header (code review 2026-12-08).
  const to = singleHeaderLine(input.to);
  const replyTo = input.replyTo ? singleHeaderLine(input.replyTo) : '';
  if (!to) throw new Error('No recipient address.');

  const headers = [
    `From: ${fromHeader}`,
    `To: ${to}`,
    ...(replyTo ? [`Reply-To: ${replyTo}`] : []),
    `Subject: ${encodeHeaderValue(input.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];

  // multipart/alternative: plain text first, HTML second (clients show the
  // last one they can render).
  const altBoundary = `----=_Alt_${crypto.randomUUID()}`;
  const text = (input.text ?? '').trim() || htmlToText(input.html);
  const htmlPart = [
    `--${boundary}`,
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    '',
    `--${altBoundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(utf8Base64(text)),
    `--${altBoundary}`,
    'Content-Type: text/html; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(utf8Base64(input.html)),
    `--${altBoundary}--`,
  ].join('\r\n');

  const icsPart = input.attachmentIcs
    ? [
        `--${boundary}`,
        `Content-Type: text/calendar; charset=UTF-8; method=${input.attachmentIcs.method ?? 'REQUEST'}; name="${input.attachmentIcs.filename}"`,
        'Content-Transfer-Encoding: base64',
        `Content-Disposition: attachment; filename="${input.attachmentIcs.filename}"`,
        '',
        wrapBase64(utf8Base64(input.attachmentIcs.content)),
      ].join('\r\n')
    : '';

  const fileParts = (input.attachments ?? []).map((file) => {
    const filename = file.filename.replace(/[^A-Za-z0-9._-]/g, '_');
    return [
      `--${boundary}`,
      `Content-Type: ${file.contentType}; name="${filename}"`,
      'Content-Transfer-Encoding: base64',
      `Content-Disposition: attachment; filename="${filename}"`,
      '',
      wrapBase64(file.base64.replace(/\s/g, '')),
    ].join('\r\n');
  });

  const raw = [headers.join('\r\n'), '', htmlPart, ...(icsPart ? [icsPart] : []), ...fileParts, `--${boundary}--`, ''].join('\r\n');

  const rawBytes = new TextEncoder().encode(raw);

  const result = await sesClient.send(
    new SendEmailCommand({
      FromEmailAddress: input.sender.fromAddress,
      Destination: { ToAddresses: [to] },
      Content: { Raw: { Data: rawBytes } },
    })
  );

  return { messageId: result.MessageId ?? null };
}
