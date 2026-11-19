// Deno Edge Function — uploads an issuer's FURS digital certificate
// (Nastavitve → Izdajatelji → Davčno potrjevanje → "Naloži potrdilo";
// migration 066). Called from the browser with the signed-in OWNER's JWT and
// {issuerId, p12Base64, password}. The .p12 is opened here, never stored as
// such: the certificate and its private key (PEM) go into Supabase Vault
// through set_issuer_furs_certificate() (service role), and only the
// certificate's public details reach the browser. The password is used once
// to open the file and not kept.
//
// The certificate must be issued for the issuer's own tax number (FURS
// certificates carry it in the subject, e.g. OU=10713450).
//
// Deploy: supabase functions deploy furs-certificate
import { createClient } from 'npm:@supabase/supabase-js@2';
// @deno-types="npm:@types/node-forge@1.3.11"
import forge from 'npm:node-forge@1.3.1';
import { FURS_ENV } from '../_shared/furs/client.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

// Attribute names as `openssl … -nameopt RFC2253` prints them — FURS checks
// the JWS header's subject/issuer against exactly this form.
const SHORT_NAMES: Record<string, string> = {
  '2.5.4.3': 'CN',
  '2.5.4.5': 'serialNumber',
  '2.5.4.6': 'C',
  '2.5.4.7': 'L',
  '2.5.4.8': 'ST',
  '2.5.4.10': 'O',
  '2.5.4.11': 'OU',
  '2.5.4.97': 'organizationIdentifier',
  '1.2.840.113549.1.9.1': 'emailAddress',
};

function escapeRfc2253(value: string): string {
  let v = value.replace(/([,+"\\<>;])/g, '\\$1');
  if (v.startsWith('#') || v.startsWith(' ')) v = `\\${v}`;
  if (v.endsWith(' ')) v = `${v.slice(0, -1)}\\ `;
  return v;
}

/** RFC 2253 string of a certificate name: last attribute first, comma separated. */
function rfc2253(attributes: forge.pki.CertificateField[]): string {
  return [...attributes]
    .reverse()
    .map((a) => `${SHORT_NAMES[a.type as string] ?? a.shortName ?? a.type}=${escapeRfc2253(String(a.value))}`)
    .join(',');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401);

  const asUser = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authHeader } } });
  const { data: userData } = await asUser.auth.getUser();
  if (!userData?.user) return json({ error: 'Unauthorized' }, 401);
  const { data: role } = await asUser.rpc('current_practice_role');
  if (role !== 'owner') return json({ error: 'Digitalno potrdilo lahko naloži le lastnik ordinacije.' }, 403);

  const body = await req.json().catch(() => ({}));
  const issuerId = typeof body.issuerId === 'string' ? body.issuerId : null;
  const p12Base64 = typeof body.p12Base64 === 'string' ? body.p12Base64 : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!issuerId || !p12Base64) return json({ error: 'Izberite datoteko s potrdilom (.p12).' }, 400);
  if (p12Base64.length > 200_000) return json({ error: 'Datoteka je prevelika za digitalno potrdilo.' }, 400);

  // The issuer, through the caller's RLS (only their own practice).
  const { data: issuer } = await asUser.from('issuers').select('id, tax_number').eq('id', issuerId).maybeSingle();
  if (!issuer) return json({ error: 'Izdajatelj ni bil najden.' }, 404);

  let certPem: string;
  let keyPem: string;
  let cert: forge.pki.Certificate;
  try {
    const der = forge.util.decode64(p12Base64);
    const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), password);
    const certBags = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
    const keyBags =
      p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ??
      p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ??
      [];
    const key = keyBags[0]?.key as forge.pki.rsa.PrivateKey | undefined;
    if (!key) return json({ error: 'V datoteki ni zasebnega ključa.' }, 400);
    // The certificate that belongs to the key (a .p12 may also hold CA certificates).
    const own = certBags
      .map((b) => b.cert)
      .find((c): c is forge.pki.Certificate => !!c && (c.publicKey as forge.pki.rsa.PublicKey).n.equals(key.n));
    if (!own) return json({ error: 'V datoteki ni potrdila, ki pripada ključu.' }, 400);
    cert = own;
    certPem = forge.pki.certificateToPem(cert);
    keyPem = forge.pki.privateKeyInfoToPem(forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(key)));
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (/mac|password|invalid/i.test(message)) return json({ error: 'Napačno geslo ali poškodovana datoteka.' }, 400);
    return json({ error: `Datoteke ni bilo mogoče prebrati: ${message}` }, 400);
  }

  const subject = rfc2253(cert.subject.attributes);
  const issuerName = rfc2253(cert.issuer.attributes);
  const serial = BigInt(`0x${cert.serialNumber}`).toString();
  // FURS certificates carry the tax number as an 8-digit OU (or serialNumber).
  const taxNumbers = cert.subject.attributes.map((a) => String(a.value)).filter((v) => /^\d{8}$/.test(v));
  const issuerTax = String(issuer.tax_number ?? '').replace(/\D/g, '');
  const taxNumber = taxNumbers.includes(issuerTax) ? issuerTax : taxNumbers[0];
  if (!taxNumber) return json({ error: 'V potrdilu ni davčne številke — je to potrdilo FURS za davčno potrjevanje?' }, 400);
  // On the FURS test environment every test certificate belongs to FURS's
  // test company, so a different tax number is only a warning there.
  let warning: string | undefined;
  if (issuerTax && taxNumber !== issuerTax) {
    const text = `Potrdilo je izdano za davčno številko ${taxNumber}, izdajatelj pa ima ${issuerTax}.`;
    if (FURS_ENV === 'production') return json({ error: `${text} Preverite datoteko ali davčno številko izdajatelja.` }, 400);
    warning = `${text} V testnem okolju FURS je to pričakovano (testno potrdilo).`;
  }
  if (cert.validity.notAfter.getTime() < Date.now()) return json({ error: 'Potrdilu je potekla veljavnost.' }, 400);

  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
  const { error } = await service.rpc('set_issuer_furs_certificate', {
    p_issuer_id: issuerId,
    p_secret: JSON.stringify({ certPem, keyPem, subject, issuer: issuerName, serial, taxNumber: Number(taxNumber) }),
    p_subject: subject,
    p_issuer_name: issuerName,
    p_serial: serial,
    p_tax_number: taxNumber,
    p_valid_from: cert.validity.notBefore.toISOString(),
    p_valid_to: cert.validity.notAfter.toISOString(),
    p_user: userData.user.id,
  });
  if (error) return json({ error: `Potrdila ni bilo mogoče shraniti: ${error.message}` }, 500);
  return json({ ok: true, subject, taxNumber, validTo: cert.validity.notAfter.toISOString(), environment: FURS_ENV, warning });
});
