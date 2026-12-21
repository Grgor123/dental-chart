// Signing a statement PDF IN THE APP (migration 094, Gregor 2026-12-21): the
// server prepares everything, the Windows program "Podpis izjav" only signs one
// SHA-256 hash with the private key of the lab's certificate.
//
// 1. preparePdf(): the statement gets a signature dictionary on its empty field
//    (/ByteRange + a zero-filled /Contents placeholder) and the visible text
//    "Digitalno podpisal(a) …" in the field's box.
// 2. signedAttributes(): the CMS signed attributes (content type, signing time,
//    message digest of the ByteRange bytes, signing certificate v2 — PAdES
//    B-B) as DER; the program signs SHA-256 of these bytes (RSA PKCS#1 v1.5).
// 3. assembleCms() + embedCms(): the CMS SignedData around that signature goes
//    into /Contents. The result is then checked like an uploaded file
//    (pdfSignature.ts), so a wrong signature can never be accepted.
import { PDFDocument, PDFDict, PDFHexString, PDFName, PDFString, rgb } from 'npm:pdf-lib@1.17.1';
import fontkit from 'npm:@pdf-lib/fontkit@1.1.1';
import * as asn1js from 'npm:asn1js@3.0.5';
import * as pkijs from 'npm:pkijs@3.2.4';
import { loadFonts } from '../consentPdf.ts';
import { SIGNATURE_RECT } from './statementPdf.ts';

/** Room for the CMS (signature + certificate chain); a SIGEN-CA chain is ~6 kB. */
export const SIG_BYTES = 16384;
const BR_PLACEHOLDER = '**********';

const OID_DATA = '1.2.840.113549.1.7.1';
const OID_SIGNED_DATA = '1.2.840.113549.1.7.2';
const OID_CONTENT_TYPE = '1.2.840.113549.1.9.3';
const OID_MESSAGE_DIGEST = '1.2.840.113549.1.9.4';
const OID_SIGNING_TIME = '1.2.840.113549.1.9.5';
const OID_SIGNING_CERT_V2 = '1.2.840.113549.1.9.16.2.47';
const OID_SHA256 = '2.16.840.1.101.3.4.2.1';
const OID_RSA = '1.2.840.113549.1.1.1';

function latin1(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return s;
}

/** A copy as a plain ArrayBuffer (what WebCrypto / asn1js / pkijs want). */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const out = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(out).set(bytes);
  return out;
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', toArrayBuffer(data)));
}

function when(d: Date): string {
  return d.toLocaleString('sl-SI', {
    day: 'numeric',
    month: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Ljubljana',
  });
}

export interface PreparedPdf {
  pdf: Uint8Array;
  byteRange: [number, number, number, number];
}

/** The unsigned statement → the same PDF ready to be signed. */
export async function preparePdf(
  unsigned: Uint8Array,
  signer: { name: string; issuer: string; serialHex: string },
  signingTime: Date
): Promise<PreparedPdf> {
  const doc = await PDFDocument.load(unsigned, { updateMetadata: false });
  doc.registerFontkit(fontkit);
  const [regularBytes] = await loadFonts();
  const font = await doc.embedFont(regularBytes, { subset: true });
  const page = doc.getPage(0);

  // The visible signature, inside the field's box.
  const r = SIGNATURE_RECT;
  const ink = rgb(0.11, 0.15, 0.14);
  const soft = rgb(0.35, 0.4, 0.39);
  const lines: [string, number, ReturnType<typeof rgb>][] = [
    ['Digitalno podpisal(a):', 7.5, soft],
    [signer.name, 10, ink],
    [`Potrdilo: ${signer.issuer}, št. ${signer.serialHex}`, 6.5, soft],
    [`Datum: ${when(signingTime)}`, 7.5, soft],
  ];
  let y = r.y + r.height - 14;
  for (const [text, size, color] of lines) {
    let t = text;
    while (t.length > 4 && font.widthOfTextAtSize(t, size) > r.width - 12) t = t.slice(0, -2);
    page.drawText(t === text ? t : `${t}…`, {
      x: r.x + 6,
      y,
      size,
      font,
      color,
    });
    y -= size * 1.55 + 2;
  }

  // The signature dictionary on the existing (empty) signature field.
  const sig = doc.context.obj({
    Type: 'Sig',
    Filter: 'Adobe.PPKLite',
    SubFilter: 'ETSI.CAdES.detached',
    ByteRange: [0, PDFName.of(BR_PLACEHOLDER), PDFName.of(BR_PLACEHOLDER), PDFName.of(BR_PLACEHOLDER)],
    Contents: PDFHexString.of('0'.repeat(SIG_BYTES * 2)),
    M: PDFString.fromDate(signingTime),
    Name: PDFHexString.fromText(signer.name),
    Reason: PDFHexString.fromText('Izjava za medicinski pripomoček, izdelan po meri'),
  });
  const sigRef = doc.context.register(sig);
  let field: PDFDict | null = null;
  for (const ref of page.node.Annots()?.asArray() ?? []) {
    const annot = doc.context.lookup(ref);
    if (annot instanceof PDFDict && annot.get(PDFName.of('FT')) === PDFName.of('Sig')) field = annot;
  }
  if (!field) throw new Error('V izjavi ni polja za podpis — pripravite izjavo znova.');
  field.set(PDFName.of('V'), sigRef);
  doc.catalog.getOrCreateAcroForm().dict.set(PDFName.of('SigFlags'), doc.context.obj(3));

  const pdf = await doc.save({ useObjectStreams: false });

  // Fill in the real /ByteRange around the /Contents gap.
  const text = latin1(pdf);
  const contentsHex = `<${'0'.repeat(SIG_BYTES * 2)}>`;
  const start = text.indexOf(contentsHex);
  if (start < 0 || text.indexOf(contentsHex, start + 1) >= 0) throw new Error('Podpisnega prostora v PDF ni mogoče najti.');
  const end = start + contentsHex.length;
  const brRe = /\/ByteRange\s*\[\s*0\s+\/\*{10}\s+\/\*{10}\s+\/\*{10}\s*\]/;
  const m = brRe.exec(text);
  if (!m) throw new Error('Podpisnega prostora v PDF ni mogoče najti (ByteRange).');
  const byteRange: [number, number, number, number] = [0, start, end, pdf.length - end];
  const value = `/ByteRange [${byteRange.join(' ')}]`;
  if (value.length > m[0].length) throw new Error('ByteRange je predolg.');
  const padded = value.padEnd(m[0].length, ' ');
  for (let i = 0; i < padded.length; i++) pdf[m.index + i] = padded.charCodeAt(i);
  return { pdf, byteRange };
}

/** The bytes a PDF signature covers: everything but the /Contents gap. */
export function rangeBytes(pdf: Uint8Array, [a, b, c, d]: number[]): Uint8Array {
  const out = new Uint8Array(b + d);
  out.set(pdf.subarray(a, a + b), 0);
  out.set(pdf.subarray(c, c + d), b);
  return out;
}

/** DER of the CMS signed attributes (as a SET — what gets signed). */
export async function signedAttributes(
  signedBytes: Uint8Array,
  signerCertDer: Uint8Array,
  signingTime: Date
): Promise<Uint8Array> {
  const digest = await sha256(signedBytes);
  const certHash = await sha256(signerCertDer);
  const attrs = [
    new pkijs.Attribute({
      type: OID_CONTENT_TYPE,
      values: [new asn1js.ObjectIdentifier({ value: OID_DATA })],
    }),
    new pkijs.Attribute({
      type: OID_SIGNING_TIME,
      values: [new asn1js.UTCTime({ valueDate: signingTime })],
    }),
    new pkijs.Attribute({
      type: OID_MESSAGE_DIGEST,
      values: [new asn1js.OctetString({ valueHex: digest })],
    }),
    // SigningCertificateV2 { certs: SEQUENCE OF ESSCertIDv2 { certHash } } (SHA-256 is the default algorithm).
    new pkijs.Attribute({
      type: OID_SIGNING_CERT_V2,
      values: [
        new asn1js.Sequence({
          value: [
            new asn1js.Sequence({
              value: [
                new asn1js.Sequence({
                  value: [new asn1js.OctetString({ valueHex: certHash })],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
  ];
  // DER: a SET OF is sorted by its encoded elements.
  const encoded = attrs.map((a) => new Uint8Array(a.toSchema().toBER(false)));
  encoded.sort((x, y) => {
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i] - y[i];
    return x.length - y.length;
  });
  const total = encoded.reduce((n, e) => n + e.length, 0);
  const len = total < 0x80 ? [total] : total < 0x100 ? [0x81, total] : total < 0x10000 ? [0x82, total >> 8, total & 0xff] : null;
  if (!len) throw new Error('Podpisani atributi so preveliki.');
  const out = new Uint8Array(1 + len.length + total);
  out[0] = 0x31; // SET
  out.set(len, 1);
  let o = 1 + len.length;
  for (const e of encoded) {
    out.set(e, o);
    o += e.length;
  }
  return out;
}

/** CMS SignedData (detached) from the signed attributes and the RSA signature. */
export function assembleCms(signedAttrsDer: Uint8Array, signature: Uint8Array, chainDer: Uint8Array[]): Uint8Array {
  const certs = chainDer.map((d) => pkijs.Certificate.fromBER(toArrayBuffer(d)));
  const set = asn1js.fromBER(toArrayBuffer(signedAttrsDer));
  if (set.offset === -1) throw new Error('Podpisanih atributov ni mogoče prebrati.');
  const attributes = (set.result as asn1js.Set).valueBlock.value.map((v) => new pkijs.Attribute({ schema: v }));
  const signer = certs[0];
  const signerInfo = new pkijs.SignerInfo({
    version: 1,
    sid: new pkijs.IssuerAndSerialNumber({
      issuer: signer.issuer,
      serialNumber: signer.serialNumber,
    }),
    digestAlgorithm: new pkijs.AlgorithmIdentifier({ algorithmId: OID_SHA256 }),
    signedAttrs: new pkijs.SignedAndUnsignedAttributes({ type: 0, attributes }),
    signatureAlgorithm: new pkijs.AlgorithmIdentifier({
      algorithmId: OID_RSA,
      algorithmParams: new asn1js.Null(),
    }),
    signature: new asn1js.OctetString({ valueHex: signature }),
  });
  const signedData = new pkijs.SignedData({
    version: 1,
    digestAlgorithms: [new pkijs.AlgorithmIdentifier({ algorithmId: OID_SHA256 })],
    encapContentInfo: new pkijs.EncapsulatedContentInfo({
      eContentType: OID_DATA,
    }),
    certificates: certs,
    signerInfos: [signerInfo],
  });
  const info = new pkijs.ContentInfo({
    contentType: OID_SIGNED_DATA,
    content: signedData.toSchema(true),
  });
  return new Uint8Array(info.toSchema().toBER(false));
}

/** The prepared PDF with the CMS written into its /Contents gap. */
export function embedCms(prepared: Uint8Array, byteRange: number[], cms: Uint8Array): Uint8Array {
  const hex = Array.from(cms, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  if (hex.length > SIG_BYTES * 2) throw new Error('Podpis je prevelik za pripravljeni prostor v PDF.');
  const out = new Uint8Array(prepared);
  const start = byteRange[1] + 1; // after "<"
  const padded = hex.padEnd(SIG_BYTES * 2, '0');
  for (let i = 0; i < padded.length; i++) out[start + i] = padded.charCodeAt(i);
  return out;
}

export async function sha256Of(bytes: Uint8Array): Promise<Uint8Array> {
  return await sha256(bytes);
}
