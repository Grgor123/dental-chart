// Statement for a custom-made device (MDR Annex XIII, section 1) as an A4 PDF,
// with an EMPTY signature field in the lower left corner. The lab opens it in
// Acrobat Reader, clicks the field and signs with its qualified SIGEN-CA
// certificate; the signed file is uploaded and checked by pdfSignature.ts.
// Lab orders, phase 1, step 0 (Gregor, 2026-12-18). Wording is a DRAFT — the
// lab (Dentalway, Jaka) must review it.
import {
  PDFDocument,
  PDFName,
  PDFString,
  rgb,
  type PDFFont,
  type PDFPage,
} from 'npm:pdf-lib@1.17.1';
import fontkit from 'npm:@pdf-lib/fontkit@1.1.1';
import { loadFonts } from '../consentPdf.ts';

export interface StatementMaterial {
  name: string;
  manufacturer: string;
  ce: string;
  lot: string;
}

export interface StatementInput {
  /** lab_statements.id — written into the PDF's keywords, so the signed file
      that comes back can be matched to this statement (Acrobat rewrites the
      whole file when signing, but keeps the document properties). */
  statementId: string;
  responsiblePerson: string | null;
  labName: string;
  labAddress: string;
  labRegistration: string;
  orderNumber: string;
  labWorkOrder: string | null;
  patientCode: string; // initials, e.g. "A. L."
  prescriberName: string;
  clinicName: string;
  clinicAddress: string;
  device: string;
  characteristics: string[];
  materials: StatementMaterial[];
  notFullyMet: string | null;
  place: string;
  date: string; // "1. 12. 2026"
}

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 56;
const INK = rgb(0.11, 0.15, 0.14);
const SOFT = rgb(0.35, 0.4, 0.39);
const LINE = rgb(0.75, 0.8, 0.79);

/** The signature field's place: lower left, like the signatures Gregor showed. */
export const SIGNATURE_RECT = { x: MARGIN, y: 70, width: 230, height: 80 };
export const SIGNATURE_FIELD_NAME = 'Podpis laboratorija';
const STATEMENT_KEYWORD = 'izjava-id:';

/** The statement id written into a statement PDF (also after signing), or null. */
export async function statementIdOf(file: Uint8Array): Promise<string | null> {
  try {
    const doc = await PDFDocument.load(file, { updateMetadata: false, ignoreEncryption: true });
    const keywords = doc.getKeywords() ?? '';
    const m = new RegExp(`${STATEMENT_KEYWORD}([0-9a-f-]{36})`, 'i').exec(keywords);
    return m ? m[1].toLowerCase() : null;
  } catch {
    return null;
  }
}

function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  for (const para of text.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) {
        lines.push(line);
        line = word;
      } else line = next;
    }
    lines.push(line);
  }
  return lines;
}

export async function buildStatementPdf(input: StatementInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const [regularBytes, boldBytes] = await loadFonts();
  const regular = await pdf.embedFont(regularBytes, { subset: true });
  const bold = await pdf.embedFont(boldBytes, { subset: true });
  pdf.setTitle(`Izjava za pripomoček po meri ${input.orderNumber}`);
  pdf.setAuthor(input.labName);
  pdf.setLanguage('sl-SI');
  pdf.setKeywords([`${STATEMENT_KEYWORD}${input.statementId}`]);
  pdf.setSubject('Izjava za medicinski pripomoček, izdelan po meri (Priloga XIII Uredbe (EU) 2017/745)');

  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const width = PAGE_W - 2 * MARGIN;
  let y = PAGE_H - MARGIN;

  const text = (s: string, opts: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb>; gap?: number } = {}) => {
    const size = opts.size ?? 10;
    const font = opts.font ?? regular;
    for (const line of wrap(s, font, size, width)) {
      page.drawText(line, { x: MARGIN, y: y - size, size, font, color: opts.color ?? INK });
      y -= size * 1.4;
    }
    y -= opts.gap ?? 4;
  };
  const heading = (s: string) => {
    y -= 6;
    text(s, { size: 10.5, font: bold, gap: 2 });
  };
  const row = (label: string, value: string) => {
    page.drawText(label, { x: MARGIN, y: y - 10, size: 9, font: regular, color: SOFT });
    const lines = wrap(value, regular, 10, width - 150);
    lines.forEach((l, i) => page.drawText(l, { x: MARGIN + 150, y: y - 10 - i * 14, size: 10, font: regular, color: INK }));
    y -= Math.max(1, lines.length) * 14 + 2;
  };

  text(input.labName, { size: 12, font: bold, gap: 0 });
  text(input.labAddress, { size: 9.5, color: SOFT, gap: 0 });
  text(`Registracija pri JAZMP: ${input.labRegistration}`, { size: 9.5, color: SOFT, gap: 14 });

  text('IZJAVA ZA MEDICINSKI PRIPOMOČEK, IZDELAN PO MERI', { size: 14, font: bold, gap: 2 });
  text('v skladu s Prilogo XIII Uredbe (EU) 2017/745 o medicinskih pripomočkih', { size: 9.5, color: SOFT, gap: 12 });

  row('Nalog ordinacije', input.orderNumber);
  if (input.labWorkOrder) row('Delovni nalog laboratorija', input.labWorkOrder);
  row('Pacient (oznaka)', input.patientCode);
  row('Predpisal', input.prescriberName);
  row('Zdravstveni zavod', `${input.clinicName}, ${input.clinicAddress}`);
  row('Pripomoček', input.device);

  heading('Posebne značilnosti po naročilu');
  for (const c of input.characteristics) text(`• ${c}`, { gap: 0 });
  y -= 4;

  heading('Uporabljeni materiali');
  const cols = [MARGIN, MARGIN + 170, MARGIN + 300, MARGIN + 380];
  const head = ['Material', 'Proizvajalec', 'CE', 'LOT'];
  head.forEach((h, i) => page.drawText(h, { x: cols[i], y: y - 9, size: 8.5, font: bold, color: SOFT }));
  y -= 13;
  page.drawLine({ start: { x: MARGIN, y }, end: { x: MARGIN + width, y }, thickness: 0.5, color: LINE });
  y -= 2;
  for (const m of input.materials) {
    [m.name, m.manufacturer, m.ce, m.lot].forEach((v, i) =>
      page.drawText(v, { x: cols[i], y: y - 10, size: 9.5, font: regular, color: INK })
    );
    y -= 14;
  }
  y -= 6;

  heading('Izjava');
  text(
    `Izjavljamo, da je zgoraj navedeni pripomoček izdelan po meri izključno za pacienta z oznako ${input.patientCode} ` +
      `po pisnem naročilu ${input.orderNumber} (predpisal: ${input.prescriberName}) ter da je skladen s splošnimi zahtevami ` +
      'glede varnosti in učinkovitosti iz Priloge I Uredbe (EU) 2017/745.'
  );
  text(
    input.notFullyMet
      ? `Zahteve, ki niso v celoti izpolnjene, in razlogi: ${input.notFullyMet}`
      : 'Vse zahteve iz Priloge I, ki veljajo za ta pripomoček, so izpolnjene.'
  );
  text('Pripomoček ne vsebuje zdravilne učinkovine, krvi ali tkiv človeškega ali živalskega izvora.');
  text(
    'Dokumentacijo o pripomočku hranimo najmanj 10 let (pri vsadnih pripomočkih 15 let). ' +
      'Izjava je na voljo pacientu, za katerega je pripomoček izdelan.',
    { gap: 10 }
  );
  text(`${input.place}, ${input.date}`, { gap: 0 });

  // Label above the field; the field itself is empty until the lab signs.
  const r = SIGNATURE_RECT;
  page.drawText(
    input.responsiblePerson ? `Podpis odgovorne osebe laboratorija (${input.responsiblePerson}):` : 'Podpis odgovorne osebe laboratorija:',
    { x: r.x, y: r.y + r.height + 6, size: 8.5, font: regular, color: SOFT }
  );
  page.drawText(`Oznaka izjave: ${input.statementId}`, { x: PAGE_W - MARGIN - 250, y: 40, size: 7, font: regular, color: SOFT });
  page.drawRectangle({ x: r.x, y: r.y, width: r.width, height: r.height, borderColor: LINE, borderWidth: 0.5 });
  addSignatureField(pdf, page);

  return await pdf.save({ useObjectStreams: false });
}

/** An unsigned /Sig field (widget annotation) on the page, in the AcroForm. */
function addSignatureField(pdf: PDFDocument, page: PDFPage): void {
  const r = SIGNATURE_RECT;
  const widget = pdf.context.obj({
    Type: 'Annot',
    Subtype: 'Widget',
    FT: 'Sig',
    Rect: [r.x, r.y, r.x + r.width, r.y + r.height],
    T: PDFString.of(SIGNATURE_FIELD_NAME),
    F: 4, // print
    P: page.ref,
  });
  const ref = pdf.context.register(widget);
  page.node.addAnnot(ref);
  const form = pdf.catalog.getOrCreateAcroForm();
  form.addField(ref);
  form.dict.set(PDFName.of('SigFlags'), pdf.context.obj(1));
}
