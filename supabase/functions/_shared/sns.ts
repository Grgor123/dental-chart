// Amazon SNS message signature check, shared by the public webhooks AWS calls
// (ses-inbound-email, ses-bounce-webhook). A POST only counts when AWS signed
// it with a certificate from sns.<region>.amazonaws.com — and the caller also
// checks it came from its own topic, or anyone could subscribe the endpoint to
// a topic of their own (code review 2026-12-08).
// @deno-types="npm:@types/node-forge@1.3.11"
import forge from 'npm:node-forge@1.3.1';

export interface SnsEnvelope {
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

const certCache = new Map<string, forge.pki.Certificate>();

const AWS_SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com$/;

/** True when the message carries a valid AWS SNS signature. */
export async function verifySns(m: SnsEnvelope): Promise<boolean> {
  let certUrl: URL;
  try {
    certUrl = new URL(m.SigningCertURL);
  } catch {
    return false;
  }
  if (certUrl.protocol !== 'https:' || !AWS_SNS_HOST.test(certUrl.hostname)) return false;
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

/** A subscription-confirmation URL that really points at AWS SNS. */
export function isSnsUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && AWS_SNS_HOST.test(u.hostname);
  } catch {
    return false;
  }
}
