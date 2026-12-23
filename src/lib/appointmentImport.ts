// Future appointments import (migration 099): reads a CSV / Excel sheet of
// booked appointments from another program. Each row names a patient (the
// internal record number, or name + birth date, or a name that's unique in
// the practice), a date and start time, an end time or duration, and
// optionally the dentist, service and a note. Patients must already be in the
// app (import them first); a patient that can't be matched surely is an error,
// never a guess. Dentists are matched by name to the team; unknown ones are
// left "Nedodeljen" with a warning. Past appointments and ones already in the
// calendar (same patient, same start) are skipped. Pure — no Supabase, no React.
import type { Sheet } from './spreadsheet';
import { norm, parseDate } from './patientImport';

export interface ImportPatientRef {
  id: string;
  firstName: string;
  lastName: string;
  dob: string | null;
  internalRecordNumber: string | null;
}

export interface ImportTherapistRef {
  id: string;
  name: string;
  title: string | null;
}

export interface ImportAppointmentRow {
  patient_id: string;
  therapist_id: string | null;
  starts_at: string; // ISO
  ends_at: string; // ISO
  service: string | null;
  notes: string | null;
}

export type AppointmentImportStatus = 'new' | 'skip' | 'error';

export interface AppointmentPreviewRow {
  line: number;
  status: AppointmentImportStatus;
  patientLabel: string;
  start: Date | null;
  end: Date | null;
  therapistLabel: string;
  service: string;
  data: ImportAppointmentRow | null;
  problems: string[];
}

type Field =
  | 'first_name'
  | 'last_name'
  | 'full_name'
  | 'full_name_last_first'
  | 'dob'
  | 'record'
  | 'date'
  | 'start'
  | 'end'
  | 'duration'
  | 'therapist'
  | 'service'
  | 'notes';

const ALIASES: Record<Field, string[]> = {
  first_name: ['ime', 'firstname', 'imepacienta'],
  last_name: ['priimek', 'lastname', 'surname', 'priimekpacienta'],
  full_name: ['imeinpriimek', 'pacient', 'imepriimek', 'name', 'fullname', 'patient'],
  full_name_last_first: ['priimekinime', 'priimekime'],
  dob: ['datumrojstva', 'rojstnidatum', 'dob', 'birthdate', 'dateofbirth', 'rojen'],
  record: ['stinterneevidence', 'internastevilka', 'kartoteka', 'stkartoteke', 'stevilkakartoteke', 'evidencnastevilka', 'sifrapacienta', 'idpacienta'],
  date: ['datum', 'dan', 'date', 'datumtermina', 'datumobiska'],
  start: ['ura', 'zacetek', 'od', 'cas', 'start', 'time', 'uraod', 'zacetektermina'],
  end: ['konec', 'do', 'end', 'urado', 'konectermina'],
  duration: ['trajanje', 'trajanjemin', 'minute', 'min', 'duration', 'dolzina'],
  therapist: ['zobozdravnik', 'terapevt', 'izvajalec', 'zdravnik', 'dentist', 'therapist', 'doctor'],
  service: ['storitev', 'vrsta', 'vrstaobiska', 'razlog', 'service', 'opis', 'poseg'],
  notes: ['opomba', 'opombe', 'note', 'notes', 'komentar'],
};

const ALIAS_INDEX: [Field, string[]][] = (Object.entries(ALIASES) as [Field, string[]][]).map(([f, list]) => [f, list.map(norm)]);

export const APPOINTMENT_TEMPLATE_HEADERS = [
  'ime',
  'priimek',
  'datum_rojstva',
  'st_interne_evidence',
  'datum',
  'ura',
  'konec',
  'trajanje',
  'zobozdravnik',
  'storitev',
  'opomba',
];

export function appointmentTemplateCsv(): string {
  return (
    '\uFEFF' +
    [
      APPOINTMENT_TEMPLATE_HEADERS.join(';'),
      'Ana;Novak;12.3.1980;1001;15.1.2027;9:00;9:30;;Monika Goslar;Pregled;',
      'Janez;Kovač;5.6.1985;;16.1.2027;10:15;;45;;Čiščenje zobnega kamna;prinese RTG',
    ].join('\r\n') +
    '\r\n'
  );
}

const DEFAULT_MINUTES = 30;

/** "9:00", "09.30", "9 h", "930", an Excel time fraction (0.375) → minutes after midnight. */
export function parseTime(text: string): number | null {
  const t = text.trim().toLowerCase().replace(/\s*h$/, '');
  if (!t) return null;
  let m = /^(\d{1,2})[:.](\d{2})(?::\d{2})?$/.exec(t);
  if (!m) m = /^(\d{1,2})(\d{2})$/.exec(t);
  if (m) {
    const h = Number(m[1]);
    const min = Number(m[2]);
    return h < 24 && min < 60 ? h * 60 + min : null;
  }
  if (/^\d{1,2}$/.test(t) && Number(t) < 24) return Number(t) * 60;
  if (/^0?\.\d+$/.test(t)) {
    const minutes = Math.round(Number(t) * 24 * 60);
    return minutes >= 0 && minutes < 24 * 60 ? minutes : null;
  }
  return null;
}

/** A date cell that may also carry the time ("15.1.2027 9:00", "2027-01-15T09:00", Excel 46402.375). */
function splitDateTime(text: string): { date: string | null; minutes: number | null } {
  const t = text.trim();
  if (/^\d{4,5}\.\d+$/.test(t)) {
    const [whole, frac] = t.split('.');
    return { date: parseDate(whole, true), minutes: parseTime(`0.${frac}`) };
  }
  const m = /^(.+?)[\sT]+(\d{1,2}[:.]\d{2}(?::\d{2})?)$/.exec(t);
  if (m) return { date: parseDate(m[1], true), minutes: parseTime(m[2]) };
  return { date: parseDate(t, true), minutes: null };
}

function at(dateIso: string, minutes: number): Date {
  const [y, mo, d] = dateIso.split('-').map(Number);
  return new Date(y, mo - 1, d, Math.floor(minutes / 60), minutes % 60);
}

export function buildAppointmentPreview(
  sheet: Sheet,
  patients: ImportPatientRef[],
  therapists: ImportTherapistRef[],
  existingStarts: Set<string>, // `${patientId}|${startIso}` of appointments already in the calendar
  now = new Date()
): { rows: AppointmentPreviewRow[]; error?: string } {
  if (sheet.length < 2) return { rows: [], error: 'Datoteka nima vrstic s termini (prva vrstica mora biti glava stolpcev).' };
  const headers = sheet[0].map(norm);
  const col = {} as Record<Field, number>;
  for (const [field, list] of ALIAS_INDEX) col[field] = headers.findIndex((h) => list.includes(h));
  const hasPatient = col.record >= 0 || (col.first_name >= 0 && col.last_name >= 0) || col.full_name >= 0 || col.full_name_last_first >= 0;
  if (!hasPatient) return { rows: [], error: 'Ne najdem stolpcev za pacienta (ime in priimek ali št. interne evidence). Uporabite predlogo.' };
  if (col.date < 0) return { rows: [], error: 'Ne najdem stolpca »datum«. Uporabite predlogo.' };
  const cell = (row: string[], f: Field) => (col[f] >= 0 ? String(row[col[f]] ?? '').trim() : '');

  const byRecord = new Map<string, ImportPatientRef[]>();
  const byName = new Map<string, ImportPatientRef[]>();
  for (const p of patients) {
    if (p.internalRecordNumber) {
      const k = norm(p.internalRecordNumber);
      byRecord.set(k, [...(byRecord.get(k) ?? []), p]);
    }
    const k = `${norm(p.firstName)}|${norm(p.lastName)}`;
    byName.set(k, [...(byName.get(k) ?? []), p]);
  }
  const therapistByName = new Map<string, ImportTherapistRef>();
  for (const t of therapists) {
    therapistByName.set(norm(t.name), t);
    if (t.title) therapistByName.set(norm(`${t.title} ${t.name}`), t);
    // "Goslar Monika" as well as "Monika Goslar"
    therapistByName.set(norm(t.name.split(/\s+/).reverse().join(' ')), t);
  }
  const seen = new Set<string>();

  const rows: AppointmentPreviewRow[] = [];
  sheet.slice(1).forEach((row, i) => {
    if (row.every((c) => !String(c ?? '').trim())) return;
    const problems: string[] = [];
    // --- patient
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
    const record = cell(row, 'record').replace(/\.0+$/, '');
    const dob = parseDate(cell(row, 'dob'));
    let patient: ImportPatientRef | null = null;
    let patientProblem: string | null = null;
    if (record && byRecord.get(norm(record))?.length === 1) {
      patient = byRecord.get(norm(record))![0];
    } else {
      const candidates = first && last ? (byName.get(`${norm(first)}|${norm(last)}`) ?? []) : [];
      const withDob = dob ? candidates.filter((p) => p.dob === dob) : candidates;
      if (withDob.length === 1) patient = withDob[0];
      else if (withDob.length > 1) patientProblem = 'več pacientov s tem imenom — dodajte datum rojstva ali št. interne evidence';
      else if (!first && !last && !record) patientProblem = 'manjka pacient';
      else patientProblem = 'pacienta ni v aplikaciji — najprej ga uvozite ali dodajte';
    }
    const patientLabel = patient ? `${patient.lastName} ${patient.firstName}` : [last, first].filter(Boolean).join(' ') || (record ? `št. ${record}` : '—');

    // --- time
    const dt = splitDateTime(cell(row, 'date'));
    const startMinutes = dt.minutes ?? parseTime(cell(row, 'start'));
    let start: Date | null = null;
    let end: Date | null = null;
    let timeProblem: string | null = null;
    if (!dt.date) timeProblem = `datum »${cell(row, 'date')}« ni prepoznan`;
    else if (startMinutes === null) timeProblem = 'manjka ura začetka';
    else {
      start = at(dt.date, startMinutes);
      const endMinutes = parseTime(cell(row, 'end'));
      const durationText = cell(row, 'duration').replace(/\s*min.*$/i, '').replace(',', '.');
      const duration = durationText ? Number(durationText) : NaN;
      if (endMinutes !== null && endMinutes > startMinutes) end = at(dt.date, endMinutes);
      else if (Number.isFinite(duration) && duration > 0 && duration <= 600) end = new Date(start.getTime() + duration * 60_000);
      else {
        end = new Date(start.getTime() + DEFAULT_MINUTES * 60_000);
        problems.push(`ni konca / trajanja — ${DEFAULT_MINUTES} min`);
      }
    }

    // --- dentist
    const therapistText = cell(row, 'therapist');
    const therapist = therapistText ? (therapistByName.get(norm(therapistText)) ?? null) : null;
    if (therapistText && !therapist) problems.push(`zobozdravnik »${therapistText}« ni v ekipi — Nedodeljen`);
    const service = cell(row, 'service');
    const notes = cell(row, 'notes');

    let status: AppointmentImportStatus = 'new';
    if (patientProblem || timeProblem) {
      status = 'error';
      problems.unshift(...[patientProblem, timeProblem].filter((x): x is string => !!x));
    } else if (start && start.getTime() < now.getTime()) {
      status = 'skip';
      problems.unshift('v preteklosti — uvažajo se samo prihodnji termini');
    } else if (patient && start) {
      const k = `${patient.id}|${start.toISOString()}`;
      if (existingStarts.has(k)) {
        status = 'skip';
        problems.unshift('termin je že v koledarju');
      } else if (seen.has(k)) {
        status = 'skip';
        problems.unshift('v datoteki že prej');
      }
      seen.add(k);
    }

    rows.push({
      line: i + 2,
      status,
      patientLabel,
      start,
      end,
      therapistLabel: therapist ? therapist.name : therapistText ? 'Nedodeljen' : 'Nedodeljen',
      service,
      data:
        status === 'new' && patient && start && end
          ? {
              patient_id: patient.id,
              therapist_id: therapist?.id ?? null,
              starts_at: start.toISOString(),
              ends_at: end.toISOString(),
              service: service || null,
              notes: notes || null,
            }
          : null,
      problems,
    });
  });
  return { rows };
}
