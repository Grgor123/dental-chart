// A supplier's delivery note as a DataMatrix (migration 081). Dentalversender
// prints an ISO/IEC 15434 message (format "06", ANSI MH10.8.2 data
// identifiers) — a despatch advice (DESADV):
//
//   [)> RS 06 GS 4F1/2/QCDEUN303390        part 1 of 2 of message QCDEUN303390
//   F01 001S 12P DESADV 18V… 9V844211      header: our customer number,
//       K5191337 1K14286322 11K303390      order numbers, delivery note number
//   F02 010I3 1P126084 14D20290831         one segment per delivered line:
//       1T010925 Q5                        supplier article number, expiry
//   F03 010I3 1P49832 S1000451             (YYYYMMDD), LOT, serial, quantity
//                                          (no Q = 1)
//
// A long note is split over several codes ("4F1/2", "4F2/2"); each part's
// header repeats the message id, only part 1 carries 12P / 9V / 11K, and line
// segments restart at F02 in every part. Backorders and shipping are not in it.
//
// Fields end with GS (ASCII 29) and the record with RS / EOT. The phone's
// camera keeps them; reader apps and copy-paste often drop them, so the
// parser also reads the run-together form (checked against two real notes).

const GS = '\u001d';

export interface DeliveryNoteLine {
  /** The supplier's article number (1P), e.g. "62341". */
  supplierCode: string;
  quantity: number;
  lot: string | null;
  /** ISO date (14D). */
  expiry: string | null;
  serial: string | null;
}

export interface DeliveryNotePart {
  /** Message id shared by every part (or the delivery note number). */
  id: string;
  part: number;
  total: number;
  deliveryNote: string | null;
  /** Our customer number with the supplier (9V). */
  customerNumber: string | null;
  lines: DeliveryNoteLine[];
}

export interface DeliveryNote {
  id: string;
  deliveryNote: string | null;
  customerNumber: string | null;
  lines: DeliveryNoteLine[];
}

/** Is this scan a delivery note code (not a product's UDI)? */
export function isDeliveryNoteCode(text: string): boolean {
  return /^\s*(?:\][A-Za-z]\d)?\[\)>/.test(text);
}

function isoDate(yyyymmdd: string | null | undefined): string | null {
  if (!yyyymmdd || !/^\d{8}$/.test(yyyymmdd)) return null;
  const y = yyyymmdd.slice(0, 4);
  const m = yyyymmdd.slice(4, 6);
  const d = yyyymmdd.slice(6, 8);
  if (+m < 1 || +m > 12 || +d < 1 || +d > 31) return null;
  return `${y}-${m}-${d}`;
}

const LINE_DIS = ['14D', '1T', '1P', 'S', 'Q'] as const;

/** A segment whose fields are separated by GS: each field starts with its DI. */
function lineFromFields(fields: string[]): DeliveryNoteLine | null {
  const v: Partial<Record<(typeof LINE_DIS)[number], string>> = {};
  for (const f of fields) {
    const di = LINE_DIS.find((d) => f.startsWith(d));
    if (di && v[di] === undefined) v[di] = f.slice(di.length).trim();
  }
  if (!v['1P']) return null;
  const qty = v.Q && /^\d+$/.test(v.Q) ? Number(v.Q) : 1;
  return {
    supplierCode: v['1P'],
    quantity: qty > 0 ? qty : 1,
    lot: v['1T'] || null,
    expiry: isoDate(v['14D']),
    serial: v.S || null,
  };
}

/** A run-together segment: "010I31P12608414D202908311T010925Q5". */
function lineFromText(text: string): DeliveryNoteLine | null {
  const m = /^(?:\d{3}I\d)?1P([0-9A-Z.\-/]+?)(?:14D(\d{8}))?(?:1T(.*?))?(?:S(.+?))?(?:Q(\d+))?$/.exec(text);
  if (!m) return null;
  let lot = m[3] || null;
  let serial = m[4] || null;
  // A LOT that contains "S" would be cut in two here; the supplier sends
  // either a LOT or a serial, so both together means it was one LOT.
  if (lot && serial) {
    lot = `${lot}S${serial}`;
    serial = null;
  }
  const qty = m[5] ? Number(m[5]) : 1;
  return { supplierCode: m[1], quantity: qty > 0 ? qty : 1, lot, expiry: isoDate(m[2]), serial };
}

/** One scanned code → its part, or null when it isn't a readable delivery note. */
export function parseDeliveryNoteCode(input: string): DeliveryNotePart | null {
  if (!isDeliveryNoteCode(input)) return null;
  let s = input
    .replace(/[\r\n]/g, '')
    .trim()
    .replace(/^\][A-Za-z]\d/, '')
    .replace(/<GS>|\{GS\}|\[GS\]/gi, GS)
    .replace(/<RS>|\{RS\}|\[RS\]/gi, '\u001e');
  s = s.replace(/^\[\)>\u001e?06/, '');
  if (s === input) return null;
  s = s.replace(/[\u001e\u0004]/g, GS).replace(/^\u001d+|\u001d+$/g, '');
  const hasSeparators = s.includes(GS);

  // Structured append: "4F1/2/<message id>".
  let part = 1;
  let total = 1;
  let id: string | null = null;
  const append = /^4F(\d+)\/(\d+)\/([^\u001d]*?)\u001d?(?=F\d{2})/.exec(s);
  if (append) {
    part = Number(append[1]);
    total = Number(append[2]);
    id = append[3] || null;
    s = s.slice(append[0].length);
  }
  if (!(part >= 1 && total >= 1 && part <= total)) return null;

  // Segments: F01 header, F02… lines.
  const marks = [...s.matchAll(/F(\d{2})(?=\u001d?\d{3}\u001d?[A-Z])/g)];
  if (marks.length === 0) return null;
  const segments = marks.map((m, i) => ({
    no: Number(m[1]),
    text: s.slice(m.index! + m[0].length, i + 1 < marks.length ? marks[i + 1].index : undefined).replace(/^\u001d+|\u001d+$/g, ''),
  }));

  let deliveryNote: string | null = null;
  let customerNumber: string | null = null;
  const lines: DeliveryNoteLine[] = [];
  for (const seg of segments) {
    if (seg.no === 1) {
      if (hasSeparators) {
        for (const f of seg.text.split(GS)) {
          if (f.startsWith('11K')) deliveryNote = f.slice(3) || null;
          else if (f.startsWith('9V')) customerNumber = f.slice(2) || null;
        }
      }
      const flat = seg.text.split(GS).join('');
      if (!deliveryNote) {
        // 11K is the header's last field; "…9V844211K…" contains "11K" too.
        const at = flat.lastIndexOf('11K');
        if (at >= 0 && /^[0-9A-Z\-/]+$/.test(flat.slice(at + 3))) deliveryNote = flat.slice(at + 3) || null;
      }
      if (!customerNumber) customerNumber = /9V(\d+)(?=1?K)/.exec(flat)?.[1] ?? null;
      continue;
    }
    const line = (hasSeparators ? lineFromFields(seg.text.split(GS)) : null) ?? lineFromText(seg.text.split(GS).join(''));
    if (line) lines.push(line);
  }
  const messageId = id ?? deliveryNote;
  if (!messageId || (lines.length === 0 && !deliveryNote)) return null;
  return { id: messageId, part, total, deliveryNote, customerNumber, lines };
}

/** The parts scanned so far → the whole note once every part is there. */
export function joinDeliveryNote(parts: DeliveryNotePart[]): DeliveryNote | null {
  if (parts.length === 0) return null;
  const total = parts[0].total;
  const byPart = new Map(parts.map((p) => [p.part, p]));
  for (let i = 1; i <= total; i++) if (!byPart.has(i)) return null;
  const ordered = [...byPart.values()].sort((a, b) => a.part - b.part);
  return {
    id: parts[0].id,
    deliveryNote: ordered.find((p) => p.deliveryNote)?.deliveryNote ?? null,
    customerNumber: ordered.find((p) => p.customerNumber)?.customerNumber ?? null,
    lines: ordered.flatMap((p) => p.lines),
  };
}

/** The code read from the product's box for an unknown delivery note line
 *  (Gregor 2026-12-07: the first time an article arrives, its UDI / EAN must
 *  be in the system — for stock and MDR). */
export interface ScannedBox {
  /** As scanned (stored as the article's extra code when attached). */
  raw: string;
  /** Normalised key ("gs1:<GTIN>", "hibc:…"). */
  key: string;
  /** A UDI's product part; null for a plain EAN. */
  udi: { codeType: 'gs1' | 'hibc'; productCode: string } | null;
  ean: string | null;
  lot: string | null;
  expiry: string | null;
  serial: string | null;
}

/** A delivered line the app couldn't match to an article yet. */
export interface PendingDeliveryLine extends DeliveryNoteLine {
  key: string;
  /** The box's code, once scanned. */
  box?: ScannedBox | null;
  /** "Izdelek nima kode" — named without a code. */
  noCode?: boolean;
  /** The box's code belongs to this article, which already has another
   *  number from the supplier — waiting for confirmation. */
  boxArticleId?: string | null;
}

/** What a receipt draft keeps about scanned delivery notes (migration 082):
 *  the notes already read and the open question, so the phone and the
 *  computer can take turns. */
export interface DeliveryNoteScanState {
  done: string[];
  pending:
    | { kind: 'supplier'; note: DeliveryNote }
    | { kind: 'article'; supplierId: string; deliveryNote: string | null; lines: PendingDeliveryLine[] }
    | null;
}
