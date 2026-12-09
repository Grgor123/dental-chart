// UDI barcode → product code, lot, serial, expiry and every other field the
// code carries (MDR traceability, migration 063). Started from the tested
// parser of the Telegram UDI bot (Documents/MDR UDI Traceability/parser.js),
// extended to the full standards plus clean-up of what handheld scanners,
// camera libraries and copy-paste actually deliver.
//
// Shapes read:
//   GS1               element string of Application Identifiers (AI), e.g.
//                     "01…10…17…" — every AI of the GS1 General
//                     Specifications; an AI not in the table is still read
//                     (its length follows from its first two digits) and kept.
//                     Fields end with the GS character (ASCII 29); when a
//                     scanner drops it, the end of a variable field is
//                     found by checking that the rest of the code reads.
//   GS1 human form    "(01)0401234…(17)271231(10)AB12".
//   GS1 Digital Link  QR with a web address: https://…/01/<GTIN>/10/<LOT>?17=…
//   HIBC              "+" LIC + product number + unit of measure, then "/"
//                     secondary data (expiry in any HIBC format, lot or
//                     serial, quantity) and "/" supplemental fields, and a
//                     mod-43 check character.
//
// Nothing the code contains is thrown away: `fields` lists every field read
// (unknown ones too), and `raw` — the whole cleaned-up code — is stored with
// every package and use.

export const GS = '\u001d';

export type UdiCodeType = 'gs1' | 'hibc';

export interface UdiField {
  /** GS1: the AI ("17"). HIBC: a short key ("lic", "qty", "/Q"). */
  key: string;
  label: string;
  /** As in the code. */
  value: string;
  /** Readable form (dates as d. m. yyyy, measures with their unit). */
  display: string;
}

export interface ParsedUdi {
  codeType: UdiCodeType;
  /** GS1: the GTIN (UDI-DI). HIBC: LIC + product number + unit of measure. */
  productCode: string;
  lot: string | null;
  serial: string | null;
  /** ISO date (YYYY-MM-DD). */
  expiry: string | null;
  productionDate: string | null;
  /** Every field in the code, in order. */
  fields: UdiField[];
  /** The cleaned-up scan, as stored. */
  raw: string;
  /** False when part of the code couldn't be read (stored anyway). */
  fullyParsed: boolean;
}

// ---------------------------------------------------------------- dates

function validDate(y: number, m: number, d: number): string | null {
  if (!Number.isFinite(y) || m < 1 || m > 12 || d < 1 || d > new Date(Date.UTC(y, m, 0)).getUTCDate()) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

const lastDayOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

/** GS1 YYMMDD → ISO date; DD = 00 means the end of that month. */
export function gs1Date(yymmdd: string): string | null {
  if (!/^\d{6}$/.test(yymmdd)) return null;
  const yy = Number(yymmdd.slice(0, 2));
  const year = yy >= 51 ? 1900 + yy : 2000 + yy;
  const month = Number(yymmdd.slice(2, 4));
  if (month < 1 || month > 12) return null;
  let day = Number(yymmdd.slice(4, 6));
  if (day === 0) day = lastDayOfMonth(year, month);
  return validDate(year, month, day);
}

function yyyymmdd(d: string): string | null {
  return /^\d{8}$/.test(d) ? validDate(Number(d.slice(0, 4)), Number(d.slice(4, 6)), Number(d.slice(6, 8))) : null;
}

/** YY + day of year → ISO date. */
function julianDate(yy: string, jjj: string): string | null {
  if (!/^\d{2}$/.test(yy) || !/^\d{3}$/.test(jjj)) return null;
  const year = 2000 + Number(yy);
  const day = Number(jjj);
  if (day < 1 || day > 366) return null;
  const d = new Date(Date.UTC(year, 0, day));
  return d.getUTCFullYear() === year ? d.toISOString().slice(0, 10) : null;
}

const slDate = (iso: string | null) => {
  if (!iso) return null;
  const [y, m, d] = iso.split('-');
  return `${Number(d)}. ${Number(m)}. ${y}`;
};

// ---------------------------------------------------------------- GS1 AIs

type Gs1Format = 'text' | 'num' | 'date' | 'datetime' | 'measure' | 'gtin';

interface Gs1Def {
  label: string;
  /** Fixed value length, or the maximum for a variable one. */
  len: number;
  fixed?: boolean;
  format?: Gs1Format;
  unit?: string;
}

const fixed = (label: string, len: number, format: Gs1Format = 'num'): Gs1Def => ({ label, len, fixed: true, format });
const vari = (label: string, len: number, format: Gs1Format = 'text'): Gs1Def => ({ label, len, format });

// GS1 General Specifications, AI table (3- and 4-digit families are filled in below).
const GS1_AI: Record<string, Gs1Def> = {
  '00': fixed('SSCC (logistična enota)', 18),
  '01': fixed('GTIN (UDI-DI)', 14, 'gtin'),
  '02': fixed('GTIN vsebovanih izdelkov', 14, 'gtin'),
  '03': fixed('GTIN (izdelek po naročilu)', 14, 'gtin'),
  '10': vari('LOT (serija)', 20),
  '11': fixed('Datum proizvodnje', 6, 'date'),
  '12': fixed('Datum zapadlosti plačila', 6, 'date'),
  '13': fixed('Datum pakiranja', 6, 'date'),
  '15': fixed('Najboljše uporabiti do', 6, 'date'),
  '16': fixed('Prodati do', 6, 'date'),
  '17': fixed('Rok uporabe', 6, 'date'),
  '20': fixed('Različica izdelka', 2),
  '21': vari('Serijska številka (SN)', 20),
  '22': vari('Različica izdelka (CPV)', 20),
  '235': vari('Serijska številka tretje osebe (TPX)', 28),
  '240': vari('Dodatna oznaka izdelka', 30),
  '241': vari('Številka dela pri kupcu', 30),
  '242': vari('Različica po naročilu', 6, 'num'),
  '243': vari('Številka komponente pakiranja', 20),
  '250': vari('Sekundarna serijska številka', 30),
  '251': vari('Sklic na izvorno enoto', 30),
  '253': vari('Globalna oznaka dokumenta (GDTI)', 30),
  '254': vari('Razširitev GLN', 20),
  '255': vari('Globalna oznaka kupona (GCN)', 25, 'num'),
  '30': vari('Količina', 8, 'num'),
  '37': vari('Število enot', 8, 'num'),
  '400': vari('Številka naročilnice', 30),
  '401': vari('Številka pošiljke (GINC)', 30),
  '402': fixed('Številka odpreme (GSIN)', 17),
  '403': vari('Pot dostave', 30),
  '410': fixed('Dostava na (GLN)', 13),
  '411': fixed('Račun na (GLN)', 13),
  '412': fixed('Kupljeno od (GLN)', 13),
  '413': fixed('Končni prejemnik (GLN)', 13),
  '414': fixed('Lokacija (GLN)', 13),
  '415': fixed('Izdajatelj računa (GLN)', 13),
  '416': fixed('Lokacija proizvodnje (GLN)', 13),
  '417': fixed('Stranka (GLN)', 13),
  '420': vari('Poštna številka dostave', 20),
  '421': vari('Poštna številka dostave (z državo)', 12),
  '422': fixed('Država porekla', 3),
  '423': vari('Država začetne obdelave', 15, 'num'),
  '424': fixed('Država obdelave', 3),
  '425': vari('Država razreza', 15, 'num'),
  '426': fixed('Država celotne obdelave', 3),
  '427': vari('Regija porekla', 3),
  '4321': fixed('Nevarno blago', 1),
  '4322': fixed('Podpis ob dostavi', 1),
  '4323': fixed('Preverjanje starosti', 1),
  '4324': fixed('Ne dostaviti pred', 10, 'datetime'),
  '4325': fixed('Ne dostaviti po', 10, 'datetime'),
  '4326': fixed('Datum izdaje', 6, 'date'),
  '7001': fixed('NATO številka (NSN)', 13),
  '7002': vari('Razvrstitev mesa', 30),
  '7003': fixed('Rok uporabe (z uro)', 10, 'datetime'),
  '7004': vari('Aktivna snov', 4, 'num'),
  '7005': vari('Območje ulova', 12),
  '7006': fixed('Datum prvega zamrzovanja', 6, 'date'),
  '7007': vari('Datum zakola', 12, 'num'),
  '7008': vari('Vrsta (ribištvo)', 3),
  '7009': vari('Ribolovno orodje', 10),
  '7010': vari('Način pridelave', 2),
  '7011': vari('Datum testa', 10, 'num'),
  '7020': vari('Prenovljena serija', 20),
  '7021': vari('Funkcionalno stanje', 20),
  '7022': vari('Stanje revizije', 20),
  '7023': vari('Oznaka sklopa (GIAI)', 30),
  '7040': vari('Oznaka obdelave GS1 UIC', 4),
  '7041': vari('Vrsta embalaže', 4),
  '7240': vari('Protokol', 20),
  '7241': fixed('Vrsta medicinskega pakiranja (AIDC)', 2),
  '7242': vari('Identifikator primera (AIDC)', 25),
  '7250': fixed('Datum rojstva', 8),
  '7251': fixed('Datum in čas rojstva', 12),
  '7252': fixed('Biološki spol', 1),
  '7253': vari('Ime osebe', 40),
  '7254': vari('Priimek osebe', 40),
  '7255': vari('Predpona imena', 10),
  '7256': vari('Polno ime', 90),
  '7257': vari('Alternativno ime', 70),
  '7258': fixed('Zaporedje rojstva', 3),
  '7259': vari('Opis osebe', 40),
  '8001': fixed('Dimenzije zvitka', 14),
  '8002': vari('Serijska številka mobilnega telefona', 20),
  '8003': vari('Povratna embalaža (GRAI)', 30),
  '8004': vari('Oznaka sredstva (GIAI)', 30),
  '8005': fixed('Cena na enoto', 6),
  '8006': fixed('Komponenta izdelka (ITIP)', 18),
  '8007': vari('IBAN', 34),
  '8008': vari('Datum in čas proizvodnje', 12, 'num'),
  '8009': vari('Senzor', 50),
  '8010': vari('Oznaka komponente (CPID)', 30),
  '8011': vari('Serijska številka CPID', 12, 'num'),
  '8012': vari('Različica programske opreme', 20),
  '8013': vari('Model izdelka (GMN)', 25),
  '8014': vari('Model medicinskega pripomočka (MUDI)', 25),
  '8017': fixed('Oznaka izvajalca storitve (GSRN)', 18),
  '8018': fixed('Oznaka prejemnika storitve (GSRN)', 18),
  '8019': vari('Primer storitve', 10, 'num'),
  '8020': vari('Sklic na plačilni nalog', 25),
  '8026': fixed('ITIP vsebine', 18),
  '8030': vari('Digitalni podpis', 90),
  '8110': vari('Kupon (Severna Amerika)', 70),
  '8111': fixed('Točke zvestobe', 4),
  '8112': vari('Kupon (Severna Amerika)', 70),
  '8200': vari('Spletna povezava izdelka', 70),
  '90': vari('Dogovorjeni podatek', 30),
};
for (let i = 91; i <= 99; i += 1) GS1_AI[String(i)] = vari(`Interni podatek (${i})`, 90);
for (let i = 710; i <= 716; i += 1) GS1_AI[String(i)] = vari('Nacionalna oznaka zdravila (NHRN)', 20);
for (let i = 0; i <= 9; i += 1) {
  GS1_AI[`723${i}`] = vari('Certifikacijska referenca', 30);
  GS1_AI[`703${i}`] = vari('Država obdelave in obdelovalec', 30);
  GS1_AI[`390${i}`] = vari('Znesek za plačilo', 15, 'num');
  GS1_AI[`391${i}`] = vari('Znesek za plačilo (z valuto)', 18, 'num');
  GS1_AI[`392${i}`] = vari('Znesek za plačilo (ena valuta)', 15, 'num');
  GS1_AI[`393${i}`] = vari('Znesek za plačilo (z valuto)', 18, 'num');
  GS1_AI[`394${i}`] = fixed('Odstotek popusta', 4);
  GS1_AI[`395${i}`] = fixed('Znesek na enoto', 6);
}
// 31nn–36nn: measures, 6 digits, the 4th AI digit = decimal places.
const MEASURES: Record<string, [string, string]> = {
  '310': ['Neto teža', 'kg'],
  '311': ['Dolžina', 'm'],
  '312': ['Širina', 'm'],
  '313': ['Višina', 'm'],
  '314': ['Površina', 'm²'],
  '315': ['Neto prostornina', 'l'],
  '316': ['Neto prostornina', 'm³'],
  '320': ['Neto teža', 'lb'],
  '330': ['Bruto teža', 'kg'],
  '331': ['Dolžina (logistična)', 'm'],
  '332': ['Širina (logistična)', 'm'],
  '333': ['Višina (logistična)', 'm'],
  '334': ['Površina (logistična)', 'm²'],
  '335': ['Bruto prostornina', 'l'],
  '336': ['Bruto prostornina', 'm³'],
  '337': ['Gramatura', 'kg/m²'],
};
for (let p = 310; p <= 369; p += 1) {
  const [label, unit] = MEASURES[String(p)] ?? ['Mera', ''];
  for (let d = 0; d <= 9; d += 1) GS1_AI[`${p}${d}`] = { label, len: 6, fixed: true, format: 'measure', unit };
}

/** The AI's length (in digits) from its first two digits, per GS1. */
function aiLength(two: string): number | null {
  const n = Number(two);
  if (!/^\d{2}$/.test(two)) return null;
  if (n <= 22 || n === 30 || n === 37 || n >= 90) return 2;
  if ((n >= 23 && n <= 25) || (n >= 40 && n <= 42) || n === 71) return 3;
  if ((n >= 31 && n <= 36) || n === 39 || n === 43 || n === 70 || n === 72 || (n >= 80 && n <= 82)) return 4;
  return null;
}

/** An AI at the start of `s`: its code and definition (unknown AIs get a generic one). */
function aiAt(s: string): { ai: string; def: Gs1Def; known: boolean } | null {
  const len = aiLength(s.slice(0, 2));
  if (!len || s.length < len || !/^\d+$/.test(s.slice(0, len))) return null;
  const ai = s.slice(0, len);
  const def = GS1_AI[ai];
  return def ? { ai, def, known: true } : { ai, def: vari(`Podatek AI ${ai}`, 90), known: false };
}

function gtinValid(gtin: string): boolean {
  if (!/^\d{14}$/.test(gtin)) return false;
  let sum = 0;
  for (let i = 0; i < 13; i += 1) sum += Number(gtin[i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10 === Number(gtin[13]);
}

/** Is this a value the AI could hold (so a guessed split is believable)? */
function plausible(def: Gs1Def, value: string): boolean {
  if (def.format === 'date') return gs1Date(value) !== null;
  if (def.format === 'datetime') return gs1Date(value.slice(0, 6)) !== null && /^\d+$/.test(value);
  if (def.format === 'gtin') return gtinValid(value);
  if (def.format === 'num' || def.format === 'measure') return /^\d+$/.test(value);
  return value.length > 0;
}

// AIs a guessed split may start at (what follows a lot or serial on real
// medical packaging) — anything rarer needs the GS separator.
const GUESS_FOLLOWERS = new Set([
  '10',
  '11',
  '12',
  '13',
  '15',
  '16',
  '17',
  '20',
  '21',
  '22',
  '30',
  '240',
  '241',
  '250',
  '251',
  '7003',
  '8020',
  '710',
  '711',
  '712',
  '713',
  '714',
  '715',
  '716',
]);

interface RawField {
  ai: string;
  def: Gs1Def;
  value: string;
  known: boolean;
}

/**
 * Reads AI fields from `s` to the end. Returns null when the rest can't be
 * read. A variable field without a GS after it ends where the remainder
 * reads as further fields (the first such place, never repeating an AI).
 */
function readGs1(s: string, seen: Set<string>, strict = false): RawField[] | null {
  while (s[0] === GS) s = s.slice(1);
  if (s === '') return [];
  const head = aiAt(s);
  if (!head || seen.has(head.ai) || (strict && !head.known)) return null;
  const { ai, def, known } = head;
  const after = s.slice(ai.length);
  const nextSeen = new Set(seen).add(ai);
  if (def.fixed) {
    const value = after.slice(0, def.len);
    if (value.length !== def.len || !plausible(def, value)) return null;
    const rest = readGs1(after.slice(def.len), nextSeen, strict);
    return rest ? [{ ai, def, value, known }, ...rest] : null;
  }
  const gsIdx = after.indexOf(GS);
  if (gsIdx !== -1) {
    const value = after.slice(0, gsIdx);
    if (value.length === 0 || value.length > def.len) return null;
    const rest = readGs1(after.slice(gsIdx + 1), nextSeen, strict);
    return rest ? [{ ai, def, value, known }, ...rest] : null;
  }
  // No separator: the first cut where a field that commonly follows starts
  // and the rest reads as known fields only.
  const limit = Math.min(after.length, def.len);
  for (let i = 1; i < limit; i += 1) {
    const value = after.slice(0, i);
    const next = aiAt(after.slice(i));
    if (!next || !GUESS_FOLLOWERS.has(next.ai) || !plausible(def, value)) continue;
    const rest = readGs1(after.slice(i), nextSeen, true);
    if (rest) return [{ ai, def, value, known }, ...rest];
  }
  if (after.length <= def.len && after.length > 0) return [{ ai, def, value: after, known }];
  return null;
}

/** Best effort when the code doesn't read cleanly: left to right, stopping at the first problem. */
function readGs1Loose(s: string): { fields: RawField[]; rest: string } {
  const fields: RawField[] = [];
  while (s.length) {
    if (s[0] === GS) {
      s = s.slice(1);
      continue;
    }
    const head = aiAt(s);
    if (!head) break;
    const after = s.slice(head.ai.length);
    let len: number;
    if (head.def.fixed) len = head.def.len;
    else {
      const gsIdx = after.indexOf(GS);
      len = Math.min(gsIdx === -1 ? after.length : gsIdx, head.def.len);
    }
    if (len <= 0 || after.length < len) break;
    fields.push({ ai: head.ai, def: head.def, value: after.slice(0, len), known: head.known });
    s = after.slice(len);
  }
  return { fields, rest: s };
}

function gs1Display(f: RawField): string {
  const { def, value, ai } = f;
  if (def.format === 'date') return slDate(gs1Date(value)) ?? value;
  if (def.format === 'datetime') {
    const date = slDate(gs1Date(value.slice(0, 6)));
    const hm = value.slice(6);
    return date ? `${date}${hm.length >= 2 ? ` ${hm.slice(0, 2)}:${hm.slice(2, 4) || '00'}` : ''}` : value;
  }
  if (def.format === 'measure') {
    const decimals = Number(ai[3]);
    const num = Number(value) / 10 ** decimals;
    return `${num.toLocaleString('sl-SI', { maximumFractionDigits: decimals })}${def.unit ? ` ${def.unit}` : ''}`;
  }
  return value;
}

function parseGs1(raw: string): ParsedUdi {
  let fields = readGs1(raw, new Set());
  let ok = fields !== null;
  if (!fields) fields = readGs1Loose(raw).fields;
  const get = (ai: string) => fields?.find((f) => f.ai === ai)?.value ?? null;
  const gtin = get('01') ?? '';
  if (gtin && !gtinValid(gtin)) ok = false;
  const expiry = (get('17') && gs1Date(get('17') as string)) || (get('7003') && gs1Date((get('7003') as string).slice(0, 6))) || null;
  return {
    codeType: 'gs1',
    productCode: gtin,
    lot: get('10') || null,
    serial: get('21') || null,
    expiry,
    productionDate: get('11') ? gs1Date(get('11') as string) : null,
    fields: fields.map((f) => ({ key: f.ai, label: f.def.label, value: f.value, display: gs1Display(f) })),
    raw,
    fullyParsed: ok,
  };
}

/** GS1 Digital Link (QR): https://host/…/01/<gtin>/10/<lot>?17=…  → element string. */
function digitalLinkToElementString(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const parts = u.pathname.split('/').filter(Boolean);
  const start = parts.findIndex((p, i) => (p === '01' || p === '00' || p === '8006' || p === '8004') && i + 1 < parts.length);
  if (start === -1) return null;
  const pairs: [string, string][] = [];
  // A damaged percent-escape (a misread QR) makes decodeURIComponent throw —
  // the raw segment is kept then, so the scan is reported, not silently lost.
  const decode = (v: string) => {
    try {
      return decodeURIComponent(v);
    } catch {
      return v;
    }
  };
  for (let i = start; i + 1 < parts.length; i += 2) pairs.push([parts[i], decode(parts[i + 1])]);
  u.searchParams.forEach((value, key) => {
    if (/^\d{2,4}$/.test(key)) pairs.push([key, value]);
  });
  // GTIN-8/12/13 in a link are padded to 14 digits.
  return pairs.map(([ai, v]) => ai + (ai === '01' ? v.padStart(14, '0') : v)).join(GS);
}

// ---------------------------------------------------------------- HIBC

// HIBC (ANSI/HIBC 2.6). "+" LIC(4) + product/catalogue number + unit of
// measure (1 digit) = the HIBC-DI; then, after "/" in a concatenated code,
// the secondary data: "$$" + [quantity: "8"+2 or "9"+5 digits] + expiry
// format + date + lot ("$$+" = serial instead of lot, "$" = lot only, "$+" =
// serial only, no "$" = YYJJJ + lot), then optional "/" supplemental fields
// (/S serial, /14D expiry YYYYMMDD, /16D manufacture YYYYMMDD, /Q quantity).
// The last character is a mod-43 check character over everything before it.
const HIBC_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%';

function hibcCheckChar(data: string): string | null {
  let sum = 0;
  for (const ch of data) {
    const idx = HIBC_CHARS.indexOf(ch);
    if (idx < 0) return null;
    sum += idx;
  }
  return HIBC_CHARS[sum % 43];
}

function parseHibc(raw: string): ParsedUdi {
  let body = raw.slice(1).toUpperCase();
  let ok = true;
  const fields: UdiField[] = [];
  const add = (key: string, label: string, value: string, display = value) => {
    if (value) fields.push({ key, label, value, display });
  };
  // The check character: dropped when it matches. Without a match the code
  // is still read, but flagged so LOT and expiry get checked by eye.
  if (body.length > 1 && hibcCheckChar('+' + body.slice(0, -1)) === body.slice(-1)) body = body.slice(0, -1);
  else ok = false;

  const slash = body.indexOf('/');
  const primary = slash === -1 ? body : body.slice(0, slash);
  const parts = slash === -1 ? [] : body.slice(slash + 1).split('/');
  if (!/^[A-Z][A-Z0-9]{3}[A-Z0-9]{1,18}\d$/.test(primary)) ok = false;
  add('di', 'HIBC-DI (UDI-DI)', primary);
  add('lic', 'Oznaka proizvajalca (LIC)', primary.slice(0, 4));
  add('pcn', 'Kataloška številka', primary.slice(4, -1));
  add('uom', 'Raven pakiranja', primary.slice(-1), primary.slice(-1) === '0' ? '0 (posamezna enota)' : primary.slice(-1));

  let lot: string | null = null;
  let serial: string | null = null;
  let expiry: string | null = null;
  let productionDate: string | null = null;

  const main = parts.shift();
  if (main !== undefined && main !== '') {
    let s = main;
    let isSerial = false;
    let value: string;
    if (s.startsWith('$$')) {
      s = s.slice(2);
      if (s.startsWith('+')) {
        isSerial = true;
        s = s.slice(1);
      }
      const take = (n: number) => {
        const d = s.slice(0, n);
        s = s.slice(n);
        if (!/^\d+$/.test(d) || d.length !== n) ok = false;
        return d;
      };
      // Quantity first, when present.
      if (s[0] === '8' || s[0] === '9') {
        const q = s[0] === '8' ? ((s = s.slice(1)), take(2)) : ((s = s.slice(1)), take(5));
        add('qty', 'Količina v pakiranju', String(Number(q)));
      }
      const fmt = s[0];
      if (fmt === '0' || fmt === '1') {
        const d = take(4); // MMYY
        const y = 2000 + Number(d.slice(2, 4));
        const m = Number(d.slice(0, 2));
        expiry = m >= 1 && m <= 12 ? validDate(y, m, lastDayOfMonth(y, m)) : null;
      } else if (fmt === '2') {
        s = s.slice(1);
        const d = take(6); // MMDDYY
        expiry = validDate(2000 + Number(d.slice(4, 6)), Number(d.slice(0, 2)), Number(d.slice(2, 4)));
      } else if (fmt === '3' || fmt === '4') {
        s = s.slice(1);
        const d = take(fmt === '3' ? 6 : 8); // YYMMDD(HH)
        expiry = validDate(2000 + Number(d.slice(0, 2)), Number(d.slice(2, 4)), Number(d.slice(4, 6)));
      } else if (fmt === '5' || fmt === '6') {
        s = s.slice(1);
        const d = take(fmt === '5' ? 5 : 7); // YYJJJ(HH)
        expiry = julianDate(d.slice(0, 2), d.slice(2, 5));
      } else if (fmt === '7') {
        s = s.slice(1); // no expiry
      } else {
        ok = false;
      }
      if (expiry === null && fmt !== '7') ok = false;
      value = s;
    } else if (s.startsWith('$+')) {
      isSerial = true;
      value = s.slice(2);
    } else if (s.startsWith('$')) {
      value = s.slice(1);
    } else {
      // Older form: YYJJJ + lot.
      expiry = julianDate(s.slice(0, 2), s.slice(2, 5));
      if (!expiry) ok = false;
      value = s.slice(5);
    }
    if (isSerial) serial = value || null;
    else lot = value || null;
  }
  for (const part of parts) {
    if (part.startsWith('16D')) {
      productionDate = yyyymmdd(part.slice(3)) ?? productionDate;
    } else if (part.startsWith('14D')) {
      expiry = yyyymmdd(part.slice(3)) ?? expiry;
    } else if (part.startsWith('S')) {
      serial = part.slice(1) || serial;
    } else if (part.startsWith('Q')) {
      add('/Q', 'Količina v pakiranju', part.slice(1));
    } else if (part) {
      add(`/${part.slice(0, 3)}`, 'Dodatni podatek', part);
    }
  }
  if (lot) add('lot', 'LOT (serija)', lot);
  if (serial) add('sn', 'Serijska številka (SN)', serial);
  if (expiry) add('exp', 'Rok uporabe', expiry, slDate(expiry) ?? expiry);
  if (productionDate) add('mfg', 'Datum proizvodnje', productionDate, slDate(productionDate) ?? productionDate);
  return {
    codeType: 'hibc',
    productCode: primary,
    lot,
    serial,
    expiry,
    productionDate,
    fields,
    raw,
    fullyParsed: ok,
  };
}

// ---------------------------------------------------------------- input

/** What scanners send, made into a plain element string. */
export function normalizeScan(input: string): string {
  let s = input.replace(/[\r\n]+/g, '').trim();
  // AIM symbology identifier some scanners prefix (]d2 DataMatrix, ]C1 GS1-128, ]Q3 QR, ]e0 DataBar).
  s = s.replace(/^\][A-Za-z]\d/, '');
  // A leading FNC1 (GS) some readers keep at the start of a GS1 DataMatrix —
  // String.trim() leaves control characters in place.
  s = s.replace(/^[\u0000-\u001f\u00e8]+/, '').replace(/[\u0000-\u001f]+$/, '');
  // Spelled-out separators from scanner keyboard settings.
  s = s.replace(/<GS>|\{GS\}|\[GS\]|\^\]|<FNC1>/gi, GS);
  // GS1 Digital Link (QR with a web address).
  if (/^https?:\/\//i.test(s)) {
    const element = digitalLinkToElementString(s);
    if (element) return element;
  }
  // Human-readable form: "(01)04012345678901(17)271231(10)AB12".
  if (/^\(\d{2,4}\)/.test(s)) {
    const pairs = [...s.matchAll(/\((\d{2,4})\)([^(]*)/g)];
    return pairs.map((m) => m[1] + m[2].trim()).join(GS);
  }
  // A GS1 element string never contains spaces (its character set has none):
  // a space or tab inside one is the GS separator, lost in copy-paste.
  if (/^\d{2}/.test(s)) s = s.replace(/[ \t]+/g, GS);
  // Code 39 start/stop asterisks around an HIBC code.
  if (/^\*\+.*\*$/.test(s)) s = s.slice(1, -1);
  return s;
}

/** A scanned UDI, or null when the text isn't a GS1/HIBC product code. */
export function parseUdi(input: string): ParsedUdi | null {
  const raw = normalizeScan(input);
  // A "+$…" code is a separate secondary-data label (LOT/expiry only, no
  // product) — not usable alone.
  if (raw.startsWith('+') && !raw.startsWith('+$') && raw.length >= 7) {
    const parsed = parseHibc(raw);
    return /^[A-Z][A-Z0-9]{3}[A-Z0-9]{2,}$/.test(parsed.productCode) ? parsed : null;
  }
  if (/^\d{2}/.test(raw) && raw.length <= 300) {
    const parsed = parseGs1(raw);
    // A product code needs its GTIN (AI 01); a pallet label (SSCC only) isn't one.
    return /^\d{14}$/.test(parsed.productCode) ? parsed : null;
  }
  return null;
}
