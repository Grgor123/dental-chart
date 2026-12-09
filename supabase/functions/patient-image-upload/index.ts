// Deno Edge Function, PUBLIC (deploy with --no-verify-jwt) — JSON API behind
// "Slikaj s telefonom" (docs/image-upload.html on GitHub Pages; same reason
// as the other patient pages for why this only serves JSON). The practice
// phone scans the QR code shown on the patient record and uploads photos
// straight into that patient's record (migration 076).
//
//   GET  ?token=…                      -> practice, patient, kind, minutes left
//   POST ?token=… { action: 'start', mimeType, size, hasThumb }
//        -> { imageId, uploadUrl, thumbUploadUrl } — signed one-time upload
//           URLs into the private bucket; the phone uploads the file itself
//   POST ?token=… { action: 'finish', imageId, mimeType, fileName, width,
//                   height, hasThumb, category, stage }
//        -> checks the file arrived, then records the image
//
// The token (64 hex characters, valid 30 minutes, closed by "Zaključi") is the
// only credential. It shows the patient's name — the link is for the
// practice's own phone, never sent to the patient.
//
// Deploy: supabase functions deploy patient-image-upload --no-verify-jwt
import { createClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);
const BUCKET = 'patient-images';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...CORS_HEADERS } });
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
};
const MAX_SIZE = 50 * 1024 * 1024;
const MAX_PER_LINK = 200;
const CATEGORIES: Record<string, string[]> = {
  photo: ['intraoral', 'extraoral', 'smile', 'model', 'other'],
  xray: ['periapical', 'bitewing', 'panoramic', 'cephalometric', 'cbct', 'other'],
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface LinkRow {
  id: string;
  practice_id: string;
  patient_id: string;
  kind: 'photo' | 'xray';
  expires_at: string;
  closed_at: string | null;
  uploaded_count: number;
  created_by: string | null;
  created_by_name: string | null;
  patients: { first_name: string; last_name: string } | null;
  practices: { name: string } | null;
}

function ljubljanaToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Ljubljana' }).format(new Date());
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  const token = new URL(req.url).searchParams.get('token');
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return json({ error: 'invalid_token' }, 404);

  const { data } = await supabase
    .from('image_upload_links')
    .select('id, practice_id, patient_id, kind, expires_at, closed_at, uploaded_count, created_by, created_by_name, patients(first_name, last_name), practices(name)')
    .eq('token', token)
    .maybeSingle();
  const link = data as unknown as LinkRow | null;
  if (!link) return json({ error: 'invalid_token' }, 404);
  if (link.closed_at) return json({ status: 'closed' });
  const msLeft = new Date(link.expires_at).getTime() - Date.now();
  if (msLeft <= 0) return json({ status: 'expired' });

  if (req.method === 'GET') {
    return json({
      status: 'ok',
      practiceName: link.practices?.name ?? '',
      patientName: `${link.patients?.first_name ?? ''} ${link.patients?.last_name ?? ''}`.trim(),
      kind: link.kind,
      minutesLeft: Math.ceil(msLeft / 60000),
      uploaded: link.uploaded_count,
    });
  }
  if (req.method !== 'POST') return json({ error: 'method' }, 405);

  const input = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!input) return json({ error: 'bad_request' }, 400);
  const mimeType = String(input.mimeType ?? '');
  const ext = EXTENSIONS[mimeType];
  if (!ext) return json({ error: 'unsupported_type' }, 400);
  const folder = `${link.practice_id}/${link.patient_id}`;

  if (input.action === 'start') {
    const size = Number(input.size);
    if (!Number.isFinite(size) || size <= 0 || size > MAX_SIZE) return json({ error: 'too_large' }, 400);
    if (link.uploaded_count >= MAX_PER_LINK) return json({ error: 'limit' }, 429);
    const imageId = crypto.randomUUID();
    const upload = await supabase.storage.from(BUCKET).createSignedUploadUrl(`${folder}/${imageId}.${ext}`);
    if (upload.error || !upload.data) return json({ error: 'storage' }, 500);
    let thumbUploadUrl: string | null = null;
    if (input.hasThumb) {
      const thumb = await supabase.storage.from(BUCKET).createSignedUploadUrl(`${folder}/${imageId}_thumb.jpg`);
      thumbUploadUrl = thumb.data?.signedUrl ?? null;
    }
    return json({ imageId, uploadUrl: upload.data.signedUrl, thumbUploadUrl });
  }

  if (input.action === 'finish') {
    const imageId = String(input.imageId ?? '');
    if (!UUID.test(imageId)) return json({ error: 'bad_request' }, 400);
    const path = `${folder}/${imageId}.${ext}`;
    const thumbPath = `${folder}/${imageId}_thumb.jpg`;
    // A retried "finish" (the first answer was lost) for an image already
    // recorded: answer ok and touch nothing — the size / limit branches below
    // would otherwise delete the recorded image's files (code review round 10).
    const { data: recorded, error: recordedError } = await supabase.from('patient_images').select('id').eq('id', imageId).maybeSingle();
    if (recordedError) return json({ error: 'save_failed' }, 500);
    if (recorded) return json({ ok: true });
    const { data: files } = await supabase.storage.from(BUCKET).list(folder, { search: imageId, limit: 10 });
    const file = files?.find((f) => f.name === `${imageId}.${ext}`);
    if (!file) return json({ error: 'not_uploaded' }, 400);
    const size = Number((file.metadata as { size?: number } | null)?.size ?? 0);
    if (size > MAX_SIZE) {
      await supabase.storage.from(BUCKET).remove([path, thumbPath]);
      return json({ error: 'too_large' }, 400);
    }
    const hasThumb = !!files?.some((f) => f.name === `${imageId}_thumb.jpg`);
    const category = CATEGORIES[link.kind].includes(String(input.category)) ? String(input.category) : link.kind === 'photo' ? 'intraoral' : 'other';
    const stage = link.kind === 'photo' && (input.stage === 'before' || input.stage === 'after') ? input.stage : null;
    const width = Number(input.width);
    const height = Number(input.height);
    // A place under the link's limit, taken in one statement (migration 086)
    // — parallel uploads used to overwrite each other's count and could pass
    // the limit (code review 2026-12-08). Given back if the image isn't recorded.
    const { data: counted } = await supabase.rpc('image_link_count', { p_link_id: link.id, p_delta: 1, p_max: MAX_PER_LINK });
    if (!counted) {
      await supabase.storage.from(BUCKET).remove([path, thumbPath]);
      return json({ error: 'limit' }, 429);
    }
    const giveBack = () => supabase.rpc('image_link_count', { p_link_id: link.id, p_delta: -1, p_max: MAX_PER_LINK });
    const { error: insertError } = await supabase.from('patient_images').insert({
      id: imageId,
      practice_id: link.practice_id,
      patient_id: link.patient_id,
      kind: link.kind,
      category,
      stage,
      taken_on: ljubljanaToday(),
      storage_path: path,
      thumb_path: hasThumb ? thumbPath : null,
      file_name: String(input.fileName ?? '').slice(0, 255) || `${imageId}.${ext}`,
      mime_type: mimeType,
      size_bytes: size,
      width: Number.isInteger(width) && width > 0 ? width : null,
      height: Number.isInteger(height) && height > 0 ? height : null,
      source: 'phone',
      uploaded_by: link.created_by,
      uploaded_by_name: link.created_by_name,
    });
    if (insertError) {
      await giveBack();
      // Already recorded (a retried request) is fine.
      if (insertError.code === '23505') return json({ ok: true });
      return json({ error: 'save_failed' }, 500);
    }
    return json({ ok: true });
  }

  return json({ error: 'bad_request' }, 400);
});
