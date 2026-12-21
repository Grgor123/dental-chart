// Reads and checks the signature on a PDF signed in Acrobat (or any PAdES /
// adbe.pkcs7.detached signer): the last signature's /ByteRange and /Contents,
// the CMS signature over those bytes (pkijs, WebCrypto), the certificate chain
// to SI-TRUST Root, and who signed and when. Lab orders, phase 1, step 0.
// Not yet: revocation (OCSP / CRL) — the certificate could be revoked.
import * as asn1js from 'npm:asn1js@3.0.5';
import * as pkijs from 'npm:pkijs@3.2.4';
import { SI_TRUST_ROOT } from '../furs/caCerts.ts';

// pkijs keeps its crypto engine in a module variable OR global[process.pid],
// depending on whether `process` exists at that moment — in the Supabase Edge
// runtime that differs between loading and calling ("Please call 'setEngine'
// before call to 'getEngine'"; a setEngine at load crashed the worker — both
// seen live 2026-12-18). So our own engine is passed to every verify call.
function cryptoEngine(): pkijs.CryptoEngine {
  return new pkijs.CryptoEngine({ name: 'webcrypto', crypto: globalThis.crypto });
}

export interface SignatureCheck {
  ok: boolean; // signature valid, document unchanged, chain to SI-TRUST Root
  problems: string[];
  signerName: string | null;
  signerSubject: string;
  issuerName: string | null;
  serialHex: string;
  signedAt: string | null; // ISO
  qualified: boolean; // qcStatements extension present
  coversWholeFile: boolean; // nothing appended after signing
  chainValid: boolean;
  chain: string[]; // CNs of the validated path (issuing CA → root)
  pdfSignerName: string | null; // /Name in the signature dictionary
}

const OID_CN = '2.5.4.3';
const OID_SIGNING_TIME = '1.2.840.113549.1.9.5';
const OID_QC_STATEMENTS = '1.3.6.1.5.5.7.1.3';

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return s;
}

function pemToBuffer(pem: string): ArrayBuffer {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function nameAttr(name: pkijs.RelativeDistinguishedNames, oid: string): string | null {
  const t = name.typesAndValues.find((tv) => tv.type === oid);
  return t ? String(t.value.valueBlock.value) : null;
}

function nameString(name: pkijs.RelativeDistinguishedNames): string {
  const short: Record<string, string> = {
    '2.5.4.3': 'CN', '2.5.4.6': 'C', '2.5.4.7': 'L', '2.5.4.10': 'O', '2.5.4.11': 'OU',
    '2.5.4.4': 'SN', '2.5.4.42': 'G', '2.5.4.5': 'serialNumber', '2.5.4.97': 'organizationIdentifier',
  };
  return name.typesAndValues.map((tv) => `${short[tv.type] ?? tv.type}=${tv.value.valueBlock.value}`).join(', ');
}

function hex(view: Uint8Array): string {
  return Array.from(view, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** PDF date "D:20261218103000+01'00'" → ISO. */
function pdfDate(s: string): string | null {
  const m = /^D:(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(Z|[+-]\d{2}'?\d{2}'?)?/.exec(s);
  if (!m) return null;
  let tz = m[7] ?? 'Z';
  if (tz !== 'Z') tz = `${tz.slice(0, 3)}:${tz.replace(/'/g, '').slice(3, 5)}`;
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${tz}`).toISOString();
}

export async function checkPdfSignature(file: Uint8Array, extraCaPems: string[] = []): Promise<SignatureCheck> {
  const problems: string[] = [];
  const text = latin1(file);
  const brRe = /\/ByteRange\s*\[\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/g;
  let match: RegExpExecArray | null;
  let last: number[] | null = null;
  while ((match = brRe.exec(text))) last = match.slice(1, 5).map(Number);
  if (!last) throw new Error('Dokument ni podpisan (ni podpisa v PDF).');
  const [a, b, c, d] = last;
  if (a !== 0 || c + d > file.length || b >= c) throw new Error('Podpis v PDF je poškodovan (ByteRange).');

  const coversWholeFile = c + d === file.length;
  if (!coversWholeFile) problems.push('Za podpisom je bil dokument še spremenjen (dodatek na koncu datoteke).');

  // /Contents <hex> sits exactly in the gap.
  const hexContents = text.slice(b + 1, c - 1).replace(/[^0-9a-fA-F]/g, '');
  // The placeholder is padded with zeros; asn1js reads the one CMS element and
  // ignores what follows (stripping "00" pairs could cut a real last byte).
  const cms = new Uint8Array(hexContents.length / 2);
  for (let i = 0; i < cms.length; i++) cms[i] = parseInt(hexContents.substr(i * 2, 2), 16);

  const signed = new Uint8Array(b + d);
  signed.set(file.subarray(a, a + b), 0);
  signed.set(file.subarray(c, c + d), b);

  // Signature dictionary around the gap: /M (time) and /Name.
  const around = text.slice(Math.max(0, b - 4000), b) + text.slice(c, c + 4000);
  const mTime = /\/M\s*\((D:[^)]*)\)/.exec(around);
  const mName = /\/Name\s*\(([^)]*)\)/.exec(around);

  const asn = asn1js.fromBER(cms.buffer);
  if (asn.offset === -1) throw new Error('Podpisa ni mogoče prebrati (CMS).');
  const content = new pkijs.ContentInfo({ schema: asn.result });
  const sd = new pkijs.SignedData({ schema: content.content });
  const certs = (sd.certificates ?? []).filter((x): x is pkijs.Certificate => x instanceof pkijs.Certificate);

  let sigValid = false;
  try {
    const res = await sd.verify({ signer: 0, data: signed.buffer, extendedMode: true, checkChain: false }, cryptoEngine());
    sigValid = typeof res === 'boolean' ? res : res.signatureVerified === true;
  } catch (e) {
    problems.push(`Podpis ni veljaven: ${e instanceof Error ? e.message : (e as { message?: string })?.message ?? String(e)}`);
  }
  if (!sigValid && problems.length === 0) problems.push('Podpis ni veljaven — dokument je bil spremenjen ali podpis ni pravilen.');

  // Signer certificate = the one the SignerInfo names.
  const si = sd.signerInfos[0];
  const sid = si.sid as pkijs.IssuerAndSerialNumber;
  const signer =
    certs.find((x) => sid.serialNumber && x.serialNumber.isEqual(sid.serialNumber)) ?? certs[0];
  if (!signer) throw new Error('V podpisu ni potrdila podpisnika.');

  let signedAt: string | null = null;
  const st = si.signedAttrs?.attributes.find((x) => x.type === OID_SIGNING_TIME);
  if (st) {
    const v = st.values[0] as asn1js.UTCTime | asn1js.GeneralizedTime;
    signedAt = v.toDate().toISOString();
  } else if (mTime) signedAt = pdfDate(mTime[1]);

  const { chainValid, chain, problem } = await checkChain(signer, certs, signedAt ? new Date(signedAt) : new Date(), extraCaPems);
  if (problem) problems.push(problem);

  const qualified = isQualified(signer);

  return {
    ok: sigValid && chainValid && coversWholeFile,
    problems,
    signerName: nameAttr(signer.subject, OID_CN),
    signerSubject: nameString(signer.subject),
    issuerName: nameAttr(signer.issuer, OID_CN),
    serialHex: hex(signer.serialNumber.valueBlock.valueHexView),
    signedAt,
    qualified,
    coversWholeFile,
    chainValid,
    chain,
    pdfSignerName: mName ? mName[1] : null,
  };
}

export function isQualified(cert: pkijs.Certificate): boolean {
  return (cert.extensions ?? []).some((x) => x.extnID === OID_QC_STATEMENTS);
}

/** Validates signer → intermediates → SI-TRUST Root at `when`. */
export async function checkChain(
  signer: pkijs.Certificate,
  certs: pkijs.Certificate[],
  when: Date,
  extraCaPems: string[] = []
): Promise<{ chainValid: boolean; chain: string[]; problem: string | null }> {
  const root = pkijs.Certificate.fromBER(pemToBuffer(SI_TRUST_ROOT));
  const extra = extraCaPems.map((p) => pkijs.Certificate.fromBER(pemToBuffer(p)));
  try {
    const engine = new pkijs.CertificateChainValidationEngine({
      trustedCerts: [root],
      certs: [signer, ...certs.filter((x) => x !== signer), ...extra],
      checkDate: when,
    });
    const r = await engine.verify({}, cryptoEngine());
    const chain = (r.certificatePath ?? []).map((x) => nameAttr(x.subject, OID_CN) ?? nameString(x.subject));
    return r.result === true
      ? { chainValid: true, chain, problem: null }
      : { chainValid: false, chain, problem: `Veriga potrdil do SI-TRUST Root ni potrjena: ${r.resultMessage}` };
  } catch (e) {
    const msg = e as { resultMessage?: string; message?: string };
    return { chainValid: false, chain: [], problem: `Veriga potrdil do SI-TRUST Root ni potrjena: ${msg.resultMessage ?? msg.message ?? String(e)}` };
  }
}

/** Who a certificate names: CN of subject / issuer, serial (hex). */
export function certInfo(cert: pkijs.Certificate): { name: string | null; issuer: string | null; serialHex: string; subject: string } {
  return {
    name: nameAttr(cert.subject, OID_CN),
    issuer: nameAttr(cert.issuer, OID_CN),
    serialHex: hex(cert.serialNumber.valueBlock.valueHexView),
    subject: nameString(cert.subject),
  };
}
