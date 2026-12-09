// Deno Edge Function, PUBLIC (deploy with --no-verify-jwt) — the JSON API the
// Windows helper "Prevzem slik" (tools/imaging-helper) talks to (migration
// 077). The helper watches the folder CLINIVIEW (or other X-ray software)
// exports into and sends every new file here. Authentication: the device key
// in the X-Device-Key header (made in Nastavitve → Slikovne naprave; only its
// SHA-256 hash is stored).
//
//   POST { action: 'hello', version, folder }
//        -> practice, device, the patient currently waiting (if any)
//   POST { action: 'start', fileName, size, isDicom }
//        -> { imageId, uploadUrl } — a signed one-time upload URL into
//           <practice>/device/<imageId>.<ext>
//   POST { action: 'finish', imageId, fileName, isDicom }
//        -> checks the file arrived, reads the DICOM header, and records it:
//           1. the patient waiting on the record ("Prevzemi iz CLINIVIEW"),
//              unless the file names someone else;
//           2. else the one patient whose name and birth date (or name and
//              internal record number) match the file;
//           3. else "Nerazvrščeni posnetki" (image_inbox).
//        -> { target: 'patient', patientName } | { target: 'inbox', reason }
//
// Deploy: supabase functions deploy imaging-device --no-verify-jwt
import { createClient } from 'npm:@supabase/supabase-js@2';
import dicomParser from 'npm:dicom-parser@1.8.21';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
const BUCKET = 'patient-images';
const MAX_SIZE = 50 * 1024 * 1024;
// DICOM headers are read only for files up to this size (2D X-rays are a few MB).
const PARSE_LIMIT = 40 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const MIME: Record<string, string> = {
  dcm: 'application/dicom',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  zip: 'application/zip',
  pdf: 'application/pdf',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The stored extension: DICOM files are always .dcm (CLINIVIEW may export without one). */
function extensionFor(fileName: string, isDicom: boolean): string | null {
  if (isDicom) return 'dcm';
  const m = fileName.toLowerCase().match(/\.([a-z0-9]{1,8})$/);
  const ext = m ? (m[1] === 'dicom' ? 'dcm' : m[1]) : null;
  return ext && MIME[ext] ? ext : null;
}

function ljubljanaToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Ljubljana' }).format(new Date());
}

// ---------------------------------------------------------------- DICOM header
interface FilePatient {
  name: string | null;
  birthDate: string | null; // YYYY-MM-DD
  id: string | null;
}
interface DicomInfo {
  meta: { modality: string | null; study_date: string | null; rows: number; columns: number; frames: number; transfer_syntax: string | null };
  patient: FilePatient;
}

const CHARSETS: Record<string, string> = {
  'ISO_IR 100': 'iso-8859-1',
  'ISO_IR 101': 'iso-8859-2',
  'ISO_IR 144': 'iso-8859-5',
  'ISO_IR 192': 'utf-8',
  'ISO 2022 IR 100': 'iso-8859-1',
  'ISO 2022 IR 101': 'iso-8859-2',
};

function dicomDate(value: string | null): string | null {
  const m = value?.trim().match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function readDicom(bytes: Uint8Array): DicomInfo | null {
  if (bytes.length < 132 || bytes[128] !== 0x44 || bytes[129] !== 0x49 || bytes[130] !== 0x43 || bytes[131] !== 0x4d) return null;
  let ds: ReturnType<typeof dicomParser.parseDicom>;
  try {
    ds = dicomParser.parseDicom(bytes, { untilTag: 'x7fe00010' });
  } catch {
    return null;
  }
  const charsetRaw = (ds.string('x00080005') ?? '').split('\\').map((s) => s.trim()).filter(Boolean).pop() ?? '';
  // No character set declared: the standard says ASCII, but Windows imaging
  // software often writes UTF-8 or CP1250 anyway — try UTF-8 strictly, then
  // windows-1250, so "Šuštar" stays one name and still matches the patient
  // (code review round 10). A declared set is used as declared.
  const declared = CHARSETS[charsetRaw];
  const decoder = new TextDecoder(declared ?? 'iso-8859-1');
  const utf8 = new TextDecoder('utf-8', { fatal: true });
  const cp1250 = new TextDecoder('windows-1250');
  const decode = (bytes: Uint8Array): string => {
    if (declared || !bytes.some((b) => b > 0x7f)) return decoder.decode(bytes);
    try {
      return utf8.decode(bytes);
    } catch {
      return cp1250.decode(bytes);
    }
  };
  const text = (tag: string): string | null => {
    const el = ds.elements[tag];
    if (!el || !el.length) return null;
    const raw = decode(ds.byteArray.subarray(el.dataOffset, el.dataOffset + el.length));
    const value = raw.replace(/\0/g, '').trim();
    return value || null;
  };
  // PN: "Last^First^Middle^Prefix^Suffix", groups separated by "=" — keep the first.
  const pn = text('x00100010');
  const name = pn ? pn.split('=')[0].replace(/\^+/g, ' ').trim() || null : null;
  return {
    meta: {
      modality: text('x00080060'),
      study_date: dicomDate(text('x00080020')) ?? dicomDate(text('x00080022')) ?? dicomDate(text('x00080023')),
      rows: ds.uint16('x00280010') ?? 0,
      columns: ds.uint16('x00280011') ?? 0,
      frames: Number(text('x00280008') ?? 1) || 1,
      transfer_syntax: text('x00020010'),
    },
    patient: { name, birthDate: dicomDate(text('x00100030')), id: text('x00100020') },
  };
}

function categoryFromModality(modality: string | null, frames: number): string | null {
  if (modality === 'CT' || frames > 1) return 'cbct';
  if (modality === 'PX') return 'panoramic';
  if (modality === 'IO') return 'periapical';
  return null;
}

// ---------------------------------------------------------------- Matching
function tokens(value: string | null | undefined): string[] {
  return (value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

interface PatientRow {
  id: string;
  first_name: string;
  last_name: string;
  dob: string | null;
  internal_record_number: string | null;
}

/** Every token of the patient's first and last name appears in the file's name. */
function nameMatches(p: PatientRow, fileTokens: string[]): boolean {
  const need = [...tokens(p.first_name), ...tokens(p.last_name)];
  return need.length > 0 && fileTokens.length > 0 && need.every((t) => fileTokens.includes(t));
}

/** The file clearly names someone else than the waiting patient. */
function contradicts(p: PatientRow, file: FilePatient): boolean {
  const fileTokens = tokens(file.name);
  if (fileTokens.length > 0 && !tokens(p.last_name).some((t) => fileTokens.includes(t))) return true;
  if (file.birthDate && p.dob && file.birthDate !== p.dob) return true;
  return false;
}

interface Device {
  id: string;
  practice_id: string;
  name: string;
  revoked_at: string | null;
  upload_count: number;
}

interface Session {
  id: string;
  patient_id: string;
  category: string | null;
  teeth: string[];
  created_by: string | null;
  created_by_name: string | null;
  received_count: number;
}

async function openSession(practiceId: string): Promise<Session | null> {
  const { data } = await supabase
    .from('image_capture_sessions')
    .select('id, patient_id, category, teeth, created_by, created_by_name, received_count')
    .eq('practice_id', practiceId)
    .is('closed_at', null)
    .gt('expires_at', new Date().toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as Session | null) ?? null;
}

function fullName(p: { first_name: string; last_name: string }): string {
  return `${p.first_name} ${p.last_name}`.trim();
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method' }, 405);
  const key = req.headers.get('x-device-key') ?? '';
  if (!/^img_[a-z0-9]{1,40}_[A-Za-z0-9]{40}$/.test(key)) return json({ error: 'invalid_key' }, 401);
  const { data: deviceData } = await supabase
    .from('imaging_devices')
    .select('id, practice_id, name, revoked_at, upload_count')
    .eq('key_hash', await sha256Hex(key))
    .maybeSingle();
  const found = deviceData as Device | null;
  if (!found) return json({ error: 'invalid_key' }, 401);
  if (found.revoked_at) return json({ error: 'revoked' }, 401);
  const device: Device = found;

  const input = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!input) return json({ error: 'bad_request' }, 400);
  const practiceId = device.practice_id;

  // ---------------------------------------------------------------- hello
  if (input.action === 'hello') {
    await supabase
      .from('imaging_devices')
      .update({
        last_seen_at: new Date().toISOString(),
        helper_version: String(input.version ?? '').slice(0, 40) || null,
        watch_folder: String(input.folder ?? '').slice(0, 260) || null,
      })
      .eq('id', device.id);
    const { data: practice } = await supabase.from('practices').select('name').eq('id', practiceId).maybeSingle();
    const session = await openSession(practiceId);
    let waiting: { patientName: string } | null = null;
    if (session) {
      const { data: p } = await supabase.from('patients').select('first_name, last_name').eq('id', session.patient_id).maybeSingle();
      if (p) waiting = { patientName: fullName(p as PatientRow) };
    }
    return json({ ok: true, practiceName: (practice as { name: string } | null)?.name ?? '', deviceName: device.name, waiting });
  }

  const fileName = String(input.fileName ?? '').slice(0, 255);
  const isDicomHint = input.isDicom === true;
  const ext = extensionFor(fileName, isDicomHint);
  if (!ext) return json({ error: 'unsupported_type' }, 400);
  const folder = `${practiceId}/device`;

  // ---------------------------------------------------------------- start
  if (input.action === 'start') {
    const size = Number(input.size);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_SIZE) return json({ error: 'too_large' }, 400);
    // Helper 1.1+ sends the file's SHA-256 (fileKey): the same file always
    // gets the same id and path, so a file re-sent after a lost answer (or a
    // failed move to Poslano) is recognised instead of stored twice (code
    // review round 10). Older helpers send none and get a random id.
    const fileKey = typeof input.fileKey === 'string' && /^[0-9a-f]{64}$/.test(input.fileKey) ? input.fileKey : null;
    let imageId = crypto.randomUUID();
    if (fileKey) {
      const h = await sha256Hex(`${device.id}:${fileKey}`);
      imageId = `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
      const path = `${folder}/${imageId}.${ext}`;
      const [{ data: doneImage }, { data: doneInbox }] = await Promise.all([
        supabase.from('patient_images').select('patient_id').eq('storage_path', path).maybeSingle(),
        supabase.from('image_inbox').select('id').eq('storage_path', path).maybeSingle(),
      ]);
      if (doneImage || doneInbox) {
        let patientName = '';
        if (doneImage) {
          const { data: p } = await supabase.from('patients').select('first_name, last_name').eq('id', (doneImage as { patient_id: string }).patient_id).maybeSingle();
          if (p) patientName = fullName(p as PatientRow);
        }
        return json({ imageId, duplicate: true, target: doneImage ? 'duplicate' : 'inbox', patientName });
      }
    }
    // upsert: a same-id upload that never got to "finish" may be redone.
    const upload = await supabase.storage.from(BUCKET).createSignedUploadUrl(`${folder}/${imageId}.${ext}`, { upsert: true });
    if (upload.error || !upload.data) return json({ error: 'storage' }, 500);
    return json({ imageId, uploadUrl: upload.data.signedUrl });
  }

  // ---------------------------------------------------------------- finish
  if (input.action !== 'finish') return json({ error: 'bad_request' }, 400);
  const imageId = String(input.imageId ?? '');
  if (!UUID.test(imageId)) return json({ error: 'bad_request' }, 400);
  const path = `${folder}/${imageId}.${ext}`;

  // A retried "finish" for a file already recorded.
  const [{ data: doneImage }, { data: doneInbox }] = await Promise.all([
    supabase.from('patient_images').select('id').eq('storage_path', path).maybeSingle(),
    supabase.from('image_inbox').select('id').eq('storage_path', path).maybeSingle(),
  ]);
  if (doneImage) return json({ ok: true, target: 'duplicate' });
  if (doneInbox) return json({ ok: true, target: 'inbox', reason: 'duplicate' });

  const { data: listed } = await supabase.storage.from(BUCKET).list(folder, { search: imageId, limit: 5 });
  const stored = listed?.find((f) => f.name === `${imageId}.${ext}`);
  if (!stored) return json({ error: 'not_uploaded' }, 400);
  const size = Number((stored.metadata as { size?: number } | null)?.size ?? 0);
  if (size > MAX_SIZE) {
    await supabase.storage.from(BUCKET).remove([path]);
    return json({ error: 'too_large' }, 400);
  }

  let dicom: DicomInfo | null = null;
  if (ext === 'dcm' && size <= PARSE_LIMIT) {
    const { data: blob } = await supabase.storage.from(BUCKET).download(path);
    if (blob) dicom = readDicom(new Uint8Array(await blob.arrayBuffer()));
  }
  const isDicom = ext === 'dcm';
  const filePatient: FilePatient = dicom?.patient ?? { name: null, birthDate: null, id: null };
  const hasFilePatient = !!(filePatient.name || filePatient.birthDate || filePatient.id);
  const base = {
    storage_path: path,
    file_name: fileName || `${imageId}.${ext}`,
    mime_type: MIME[ext],
    size_bytes: size,
    is_dicom: isDicom,
    dicom_meta: dicom?.meta ?? null,
    width: dicom?.meta.columns || null,
    height: dicom?.meta.rows || null,
  };
  const studyDate = dicom?.meta.study_date ?? null;
  const modalityCategory = dicom ? categoryFromModality(dicom.meta.modality, dicom.meta.frames) : null;

  async function toPatient(p: PatientRow, session: Session | null): Promise<Response> {
    const { error } = await supabase.from('patient_images').insert({
      ...base,
      id: imageId,
      practice_id: practiceId,
      patient_id: p.id,
      kind: 'xray',
      // The file's own modality (e.g. PX = OPG) wins over the choice made when waiting.
      category: modalityCategory ?? session?.category ?? 'other',
      teeth: session?.teeth ?? [],
      taken_on: studyDate ?? ljubljanaToday(),
      source: 'device',
      uploaded_by: session?.created_by ?? null,
      uploaded_by_name: session?.created_by_name ?? device.name,
    });
    if (error) {
      if (error.code === '23505') return json({ ok: true, target: 'duplicate' });
      return json({ error: 'save_failed' }, 500);
    }
    await touchDevice(session?.id ?? null);
    return json({ ok: true, target: 'patient', patientName: fullName(p) });
  }

  async function toInbox(reason: 'no_session' | 'no_match' | 'ambiguous' | 'mismatch', note: string | null): Promise<Response> {
    const { error } = await supabase.from('image_inbox').insert({
      ...base,
      id: imageId,
      practice_id: practiceId,
      device_id: device.id,
      device_name: device.name,
      study_date: studyDate,
      file_patient: hasFilePatient ? { name: filePatient.name, birth_date: filePatient.birthDate, id: filePatient.id } : null,
      reason,
      note,
    });
    if (error) {
      if (error.code === '23505') return json({ ok: true, target: 'inbox', reason: 'duplicate' });
      return json({ error: 'save_failed' }, 500);
    }
    await touchDevice();
    return json({ ok: true, target: 'inbox', reason });
  }

  /** Counts the upload on the device (and the waiting session) in one
   *  statement — the helper sends a batch in parallel (migration 084). */
  async function touchDevice(sessionId: string | null = null): Promise<void> {
    await supabase.rpc('imaging_count_upload', { p_device_id: device.id, p_session_id: sessionId });
  }

  // 1. The patient waiting on the record.
  const session = await openSession(practiceId);
  if (session) {
    const { data: waitingData } = await supabase
      .from('patients')
      .select('id, first_name, last_name, dob, internal_record_number')
      .eq('id', session.patient_id)
      .maybeSingle();
    const waiting = waitingData as PatientRow | null;
    if (waiting) {
      if (hasFilePatient && contradicts(waiting, filePatient)) {
        return toInbox('mismatch', `Čakal je pacient ${fullName(waiting)}, datoteka pa je označena z drugim imenom ali datumom rojstva.`);
      }
      return toPatient(waiting, session);
    }
  }

  // 2. The patient the file names.
  const fileTokens = tokens(filePatient.name);
  if (fileTokens.length > 0 && (filePatient.birthDate || filePatient.id)) {
    const matches = new Map<string, PatientRow>();
    if (filePatient.birthDate) {
      const { data } = await supabase
        .from('patients')
        .select('id, first_name, last_name, dob, internal_record_number')
        .eq('practice_id', practiceId)
        .eq('dob', filePatient.birthDate);
      for (const p of (data ?? []) as PatientRow[]) if (nameMatches(p, fileTokens)) matches.set(p.id, p);
    }
    if (filePatient.id) {
      const { data } = await supabase
        .from('patients')
        .select('id, first_name, last_name, dob, internal_record_number')
        .eq('practice_id', practiceId)
        .eq('internal_record_number', filePatient.id);
      for (const p of (data ?? []) as PatientRow[]) {
        if (nameMatches(p, fileTokens) && !(filePatient.birthDate && p.dob && p.dob !== filePatient.birthDate)) matches.set(p.id, p);
      }
    }
    if (matches.size === 1) return toPatient([...matches.values()][0], null);
    if (matches.size > 1) return toInbox('ambiguous', `Podatkom v datoteki ustreza ${matches.size} pacientov.`);
    return toInbox('no_match', null);
  }

  // 3. Nobody waiting and nothing to match by.
  return toInbox(hasFilePatient ? 'no_match' : 'no_session', null);
});
