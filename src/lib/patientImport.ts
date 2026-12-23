// Patient import (migration 098): reads the rows of a CSV / Excel sheet into
// patients, recognising common column names (Slovene and English, with or
// without č/š/ž), Slovene and ISO dates and Excel date numbers, M/Ž, phone
// numbers (→ international format, Slovenia by default). Rows without a name
// are errors; a patient already in the practice (same name + birth date, or
// same name + phone when there's no birth date) or twice in the file is
// skipped. Pure — no Supabase, no React.
import { isValidPhoneNumber, parsePhoneNumber } from 'react-phone-number-input';
import type { Sheet } from './spreadsheet';
import type { ImportPatientRow } from '../hooks/usePatients';

export type ImportStatus = 'new' | 'duplicate' | 'error';

export interface ImportPreviewRow {
  line: number; // row number in the file (1 = header)
  status: ImportStatus;
  data: ImportPatientRow;
  problems: string[]; // errors (status 'error') or warnings (a value left out)
}

export interface ExistingPatient {
  firstName: string;
  lastName: string;
  dob: string | null;
  phone: string | null;
}

type Field = keyof ImportPatientRow | 'full_name' | 'full_name_last_first';

const ALIASES: Record<Field, string[]> = {
  first_name: ['ime', 'firstname', 'imepacienta', 'givenname'],
  last_name: ['priimek', 'lastname', 'surname', 'familyname', 'priimekpacienta'],
  full_name: ['imeinpriimek', 'pacient', 'imepriimek', 'name', 'fullname', 'ime_in_priimek'],
  full_name_last_first: ['priimekinime', 'priimekime'],
  dob: ['datumrojstva', 'rojstnidatum', 'datumroj', 'dob', 'birthdate', 'dateofbirth', 'rojen', 'rojstvo'],
  sex: ['spol', 'sex', 'gender'],
  phone: ['telefon', 'tel', 'gsm', 'mobilni', 'mobitel', 'mobilnitelefon', 'telefonskastevilka', 'phone', 'mobile', 'telefonmobilni'],
  email: ['email', 'eposta', 'epostninaslov', 'mail', 'emailnaslov'],
  address: ['naslov', 'ulica', 'address', 'street', 'ulicainhisnastevilka'],
  postal_code: ['postnastevilka', 'posta', 'postnast', 'zip', 'postcode', 'postalcode', 'postnaštevilka'],
  city: ['kraj', 'mesto', 'city', 'town'],
  health_card_number: ['stzdravstvenekartice', 'zdravstvenakartica', 'stevilkazdravstvenekartice', 'zzzs', 'kzz', 'stevilkakzz', 'zzzsstevilka', 'stkzz'],
  internal_record_number: ['stinterneevidence', 'internastevilka', 'kartoteka', 'stkartoteke', 'stevilkakartoteke', 'evidencnastevilka', 'interna', 'id', 'sifra', 'sifrapacienta'],
};

export const PATIENT_TEMPLATE_HEADERS = [
  'ime',
  'priimek',
  'datum_rojstva',
  'spol',
  'telefon',
  'e_posta',
  'naslov',
  'postna_stevilka',
  'kraj',
  'st_zdravstvene_kartice',
  'st_interne_evidence',
];

export function patientTemplateCsv(): string {
  return (
    '\uFEFF' +
    [
      PATIENT_TEMPLATE_HEADERS.join(';'),
      'Ana;Novak;12.3.1980;Ž;041 123 456;ana.novak@primer.si;Slovenska cesta 15;1000;Ljubljana;123456789;1001',
    ].join('\r\n') +
    '\r\n'
  );
}

export function norm(h: string): string {
  return h
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

const ALIAS_INDEX: [Field, string[]][] = (Object.entries(ALIASES) as [Field, string[]][]).map(([f, list]) => [f, list.map(norm)]);

function key(first: string, last: string): string {
  return `${norm(first)}|${norm(last)}`;
}

function isoFromParts(y: number, m: number, d: number, allowFuture = false): string | null {
  if (y < 100) y += y < 30 ? 2000 : 1900;
  const date = new Date(y, m - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;
  if (y < 1900 || (!allowFuture && date.getTime() > Date.now())) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** "12.3.1980", "12. 3. 1980", "12/03/1980", "1980-03-12", "12.3.80", an Excel date number.
 *  Birth dates by default (none in the future); `allowFuture` for appointments. */
export function parseDate(text: string, allowFuture = false): string | null {
  const t = text.trim();
  if (!t) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t);
  if (m) return isoFromParts(Number(m[1]), Number(m[2]), Number(m[3]), allowFuture);
  m = /^(\d{1,2})\s*[./-]\s*(\d{1,2})\s*[./-]\s*(\d{2}|\d{4})\.?$/.exec(t);
  if (m) return isoFromParts(Number(m[3]), Number(m[2]), Number(m[1]), allowFuture);
  if (/^\d{4,5}(\.0+)?$/.test(t)) {
    // Excel serial date (days since 1899-12-30).
    const d = new Date(Date.UTC(1899, 11, 30) + Number(t) * 86_400_000);
    return isoFromParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), allowFuture);
  }
  return null;
}

export function parseSex(text: string): 'M' | 'F' | null {
  const t = norm(text);
  if (['m', 'moski', 'male', 'man', '1', 'mo'].includes(t)) return 'M';
  if (['z', 'f', 'zenski', 'zenska', 'female', 'woman', '2', 'zen'].includes(t)) return 'F';
  return null;
}

export function parsePhone(text: string): string | null {
  const t = text.trim();
  if (!t) return null;
  const cleaned = t.replace(/^00/, '+');
  try {
    const parsed = parsePhoneNumber(cleaned, 'SI');
    if (parsed && isValidPhoneNumber(parsed.number)) return parsed.number;
  } catch {
    // not a phone number
  }
  return null;
}

export function buildPatientPreview(sheet: Sheet, existing: ExistingPatient[]): { rows: ImportPreviewRow[]; error?: string } {
  if (sheet.length < 2) return { rows: [], error: 'Datoteka nima vrstic s pacienti (prva vrstica mora biti glava stolpcev).' };
  const headers = sheet[0].map(norm);
  const col = {} as Record<Field, number>;
  for (const [field, list] of ALIAS_INDEX) col[field] = headers.findIndex((h) => list.includes(h));
  const hasNames = (col.first_name >= 0 && col.last_name >= 0) || col.full_name >= 0 || col.full_name_last_first >= 0;
  if (!hasNames) {
    return {
      rows: [],
      error: 'Ne najdem stolpcev »ime« in »priimek« (ali »ime in priimek«). Preverite prvo vrstico ali uporabite predlogo.',
    };
  }
  const cell = (row: string[], f: Field) => (col[f] >= 0 ? String(row[col[f]] ?? '').trim() : '');

  const byNameDob = new Set<string>();
  const byNamePhone = new Set<string>();
  for (const p of existing) {
    const k = key(p.firstName, p.lastName);
    if (p.dob) byNameDob.add(`${k}|${p.dob}`);
    if (p.phone) byNamePhone.add(`${k}|${p.phone}`);
  }
  const seenInFile = new Set<string>();

  const rows: ImportPreviewRow[] = [];
  sheet.slice(1).forEach((row, i) => {
    if (row.every((c) => !String(c ?? '').trim())) return; // empty line
    const problems: string[] = [];
    let first = cell(row, 'first_name');
    let last = cell(row, 'last_name');
    if ((!first || !last) && col.full_name >= 0) {
      const parts = cell(row, 'full_name').split(/\s+/).filter(Boolean);
      if (parts.length >= 2) {
        last = last || parts[parts.length - 1];
        first = first || parts.slice(0, -1).join(' ');
      }
    }
    if ((!first || !last) && col.full_name_last_first >= 0) {
      const parts = cell(row, 'full_name_last_first').split(/\s+/).filter(Boolean);
      if (parts.length >= 2) {
        last = last || parts[0];
        first = first || parts.slice(1).join(' ');
      }
    }

    const dobText = cell(row, 'dob');
    const dob = parseDate(dobText);
    if (dobText && !dob) problems.push(`datum rojstva »${dobText}« ni prepoznan — ne bo uvožen`);
    const sexText = cell(row, 'sex');
    const sex = sexText ? parseSex(sexText) : null;
    if (sexText && !sex) problems.push(`spol »${sexText}« ni prepoznan`);
    const phoneText = cell(row, 'phone');
    const phone = parsePhone(phoneText);
    if (phoneText && !phone) problems.push(`telefon »${phoneText}« ni veljaven — ne bo uvožen`);
    const emailText = cell(row, 'email');
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailText) ? emailText.toLowerCase() : null;
    if (emailText && !email) problems.push(`e-pošta »${emailText}« ni veljavna — ne bo uvožena`);
    const cardText = cell(row, 'health_card_number').replace(/\s/g, '');
    const card = /^\d{9}$/.test(cardText) ? cardText : null;
    if (cardText && !card) problems.push(`št. zdravstvene kartice »${cardText}« nima 9 številk — ne bo uvožena`);
    const postal = cell(row, 'postal_code').replace(/^SI[-\s]?/i, '').replace(/\.0+$/, '');

    const data: ImportPatientRow = {
      first_name: first,
      last_name: last,
      dob,
      sex,
      phone,
      email,
      address: cell(row, 'address') || null,
      postal_code: postal || null,
      city: cell(row, 'city') || null,
      health_card_number: card,
      internal_record_number: cell(row, 'internal_record_number').replace(/\.0+$/, '') || null,
    };

    let status: ImportStatus = 'new';
    if (!first || !last) {
      status = 'error';
      problems.unshift('manjka ime ali priimek');
    } else {
      const k = key(first, last);
      const fileKey = `${k}|${dob ?? ''}|${dob ? '' : (phone ?? '')}`;
      if ((dob && byNameDob.has(`${k}|${dob}`)) || (!dob && phone && byNamePhone.has(`${k}|${phone}`))) {
        status = 'duplicate';
        problems.unshift('pacient je že v ordinaciji');
      } else if (seenInFile.has(fileKey) && (dob || phone)) {
        status = 'duplicate';
        problems.unshift('v datoteki že prej');
      }
      seenInFile.add(fileKey);
    }
    rows.push({ line: i + 2, status, data, problems });
  });
  return { rows };
}
