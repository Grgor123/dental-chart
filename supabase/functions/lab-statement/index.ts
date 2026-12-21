// Deno Edge Function — the statement for a custom-made device (MDR Annex XIII,
// migration 090), lab side. Called by the LAB's signed-in user (JWT on).
//
// - prepare { orderId }: builds the statement PDF from the order, its lines,
//   the lab's details (lab_settings) and the materials (LOT / CE), with an
//   empty signature field in the lower left corner and the statement's id in
//   the PDF keywords; stores it under <order>/statements/ and records a
//   lab_statements row. Returns a download link.
// - upload { statementId, pdf (base64) }: the PDF signed in Acrobat with a
//   qualified SIGEN-CA certificate. Checked: the signature is valid and covers
//   the whole file, the certificate is qualified and chains to SI-TRUST Root,
//   and the PDF carries THIS statement's id. Then it's stored, the statement
//   locked (verified_at) and the order completed (complete_lab_order).
//   Not checked yet: revocation (OCSP / CRL).
// - sign_request { statementId }: signing IN THE APP (migration 094) — a
//   lab_sign_requests row with a one-time token and the podpis-izjav:// link
//   the browser opens; the Windows program "Podpis izjav" then talks to the
//   lab-sign function with that token.
//
// Access: the order is read through the caller's RLS, and the caller must be
// on the lab's side of it (lab_order_side = 'lab'). Writes use the service role.
//
// Deploy: supabase functions deploy lab-statement
import { createClient } from 'npm:@supabase/supabase-js@2';
import { buildStatementPdf } from '../_shared/lab/statementPdf.ts';
import { finishStatement } from '../_shared/lab/finishStatement.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const BUCKET = 'lab-orders';
const MAX_PDF = 8 * 1024 * 1024;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

const SHAPE: Record<string, string> = { square: 'kvadratna', oval: 'ovalna', triangle: 'trikotna' };

function sloDate(d: Date): string {
  return d.toLocaleDateString('sl-SI', { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'Europe/Ljubljana' });
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401);

  const body = await req.json().catch(() => null);
  const action = typeof body?.action === 'string' ? body.action : '';

  const user = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false }, global: { headers: { Authorization: authHeader } } });
  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });

  async function labOrder(orderId: string) {
    const { data: side } = await user.rpc('lab_order_side', { p_order_id: orderId });
    if (side !== 'lab') return null;
    const { data } = await service.from('lab_orders').select('*').eq('id', orderId).maybeSingle();
    return data;
  }

  // Who uploaded: from the verified token (the gateway checked it), name from
  // Moj profil, else the login email.
  async function uploaderName(): Promise<string | null> {
    let claims: { sub?: string; email?: string } = {};
    try {
      claims = JSON.parse(atob(authHeader!.replace(/^Bearer\s+/i, '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    } catch {
      return null;
    }
    if (!claims.sub) return claims.email ?? null;
    const { data } = await service.from('user_profiles').select('full_name').eq('user_id', claims.sub).maybeSingle();
    return ((data?.full_name as string | null) || claims.email) ?? null;
  }

  // ---- prepare ----------------------------------------------------------------
  if (action === 'prepare') {
    const orderId = typeof body?.orderId === 'string' ? body.orderId : '';
    const order = await labOrder(orderId);
    if (!order) return json({ error: 'Naloga ni mogoče najti.' }, 404);
    if (order.status !== 'accepted' && order.status !== 'tryin') return json({ error: 'Izjavo lahko pripravite, dokler je nalog v delu.' }, 409);

    const [{ data: settings }, { data: lab }, { data: items }, { data: materials }] = await Promise.all([
      service.from('lab_settings').select('*').eq('practice_id', order.lab_practice_id).maybeSingle(),
      service.from('practices').select('name').eq('id', order.lab_practice_id).single(),
      service.from('lab_order_items').select('quantity, description, teeth').eq('order_id', orderId).order('sort_order'),
      service.from('lab_order_materials').select('name, manufacturer, ce_mark, lot').eq('order_id', orderId).order('sort_order').order('created_at'),
    ]);
    if (!settings?.legal_name || !settings?.address) {
      return json({ error: 'Najprej vpišite podatke laboratorija (Nastavitve → Podatki laboratorija: naziv in naslov).' }, 409);
    }
    if (!materials || materials.length === 0) {
      return json({ error: 'Najprej vpišite uporabljene materiale (LOT / CE).' }, 409);
    }

    const statementId = crypto.randomUUID();
    const teeth = (order.teeth as string[] | null) ?? [];
    const characteristics: string[] = [];
    for (const i of items ?? []) {
      const t = (i.teeth as string[] | null) ?? [];
      characteristics.push(`${String(i.quantity).replace('.', ',')} × ${i.description}${t.length ? ` (zobje ${t.join(', ')})` : ''}`);
    }
    if (teeth.length) characteristics.push(`Zobje: ${teeth.join(', ')}`);
    if (order.shade) characteristics.push(`Barva: ${order.shade}`);
    if (order.shape) characteristics.push(`Oblika: ${SHAPE[order.shape as string] ?? order.shape}`);

    const pdf = await buildStatementPdf({
      statementId,
      responsiblePerson: (settings.responsible_person as string | null) ?? null,
      labName: settings.legal_name as string,
      labAddress: settings.address as string,
      labRegistration: (settings.registration_no as string | null) ?? '—',
      orderNumber: order.number as string,
      labWorkOrder: (order.lab_work_order as string | null) ?? null,
      patientCode: order.patient_initials as string,
      prescriberName: (order.prescriber_name as string | null) ?? '—',
      clinicName: (order.clinic_name as string | null) ?? '—',
      clinicAddress: (order.clinic_address as string | null) ?? '',
      device: (items ?? []).map((i) => i.description as string).join('; ') || '—',
      characteristics,
      materials: materials.map((m) => ({
        name: m.name as string,
        manufacturer: (m.manufacturer as string | null) ?? '—',
        ce: (m.ce_mark as string | null) ?? '—',
        lot: (m.lot as string | null) ?? '—',
      })),
      notFullyMet: null,
      place: (settings.statement_place as string | null) || (lab?.name as string) || '',
      date: sloDate(new Date()),
    });

    const path = `${orderId}/statements/${statementId}.pdf`;
    const { error: upError } = await service.storage.from(BUCKET).upload(path, pdf, { contentType: 'application/pdf' });
    if (upError) return json({ error: upError.message }, 500);
    const { error: insError } = await service.from('lab_statements').insert({
      id: statementId,
      order_id: orderId,
      practice_id: order.practice_id,
      lab_practice_id: order.lab_practice_id,
      unsigned_path: path,
    });
    if (insError) {
      await service.storage.from(BUCKET).remove([path]);
      return json({ error: insError.message }, 500);
    }
    const { data: link } = await service.storage
      .from(BUCKET)
      .createSignedUrl(path, 600, { download: `izjava-${order.number}.pdf` });
    return json({ statementId, url: link?.signedUrl ?? null });
  }

  // ---- upload -----------------------------------------------------------------
  if (action === 'upload') {
    const statementId = typeof body?.statementId === 'string' ? body.statementId : '';
    const b64 = typeof body?.pdf === 'string' ? body.pdf : '';
    if (!statementId || !b64) return json({ error: 'Manjka datoteka.' }, 400);
    if (b64.length > (MAX_PDF * 4) / 3 + 16) return json({ error: 'Datoteka je prevelika.' }, 413);

    const { data: statement } = await service.from('lab_statements').select('*').eq('id', statementId).maybeSingle();
    if (!statement) return json({ error: 'Izjave ni mogoče najti.' }, 404);
    const order = await labOrder(statement.order_id as string);
    if (!order) return json({ error: 'Naloga ni mogoče najti.' }, 404);
    if (statement.verified_at) return json({ error: 'Ta izjava je že podpisana.' }, 409);
    if (order.status !== 'accepted' && order.status !== 'tryin') return json({ error: 'Nalog ni več v delu.' }, 409);

    let file: Uint8Array;
    try {
      file = fromBase64(b64);
    } catch {
      return json({ error: 'Datoteke ni mogoče prebrati.' }, 400);
    }
    if (!(file[0] === 0x25 && file[1] === 0x50 && file[2] === 0x44 && file[3] === 0x46)) {
      return json({ error: 'To ni datoteka PDF.' }, 400);
    }

    const r = await finishStatement(service, order, statementId, file, { uploadedByName: await uploaderName(), signedInApp: false });
    if (r.error) return json({ error: r.error }, 500);
    return json(r);
  }

  // ---- sign_request -------------------------------------------------------------
  // Signing in the app (migration 094): a one-time token for the Windows program
  // "Podpis izjav", opened by the browser through a podpis-izjav:// link.
  if (action === 'sign_request') {
    const statementId = typeof body?.statementId === 'string' ? body.statementId : '';
    const { data: statement } = await service.from('lab_statements').select('*').eq('id', statementId).maybeSingle();
    if (!statement) return json({ error: 'Izjave ni mogoče najti.' }, 404);
    const order = await labOrder(statement.order_id as string);
    if (!order) return json({ error: 'Naloga ni mogoče najti.' }, 404);
    if (statement.verified_at) return json({ error: 'Ta izjava je že podpisana.' }, 409);
    if (order.status !== 'accepted' && order.status !== 'tryin') return json({ error: 'Nalog ni več v delu.' }, 409);

    // Earlier attempts for this statement stop.
    await service
      .from('lab_sign_requests')
      .update({ status: 'cancelled', message: 'Začeto znova.', updated_at: new Date().toISOString() })
      .eq('statement_id', statementId)
      .in('status', ['waiting', 'opened', 'prepared']);

    const raw = crypto.getRandomValues(new Uint8Array(32));
    const token = btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))), (b) =>
      b.toString(16).padStart(2, '0')
    ).join('');
    let createdBy: string | null = null;
    try {
      createdBy = JSON.parse(atob(authHeader.replace(/^Bearer\s+/i, '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub ?? null;
    } catch {
      createdBy = null;
    }
    const { data: request, error: insError } = await service
      .from('lab_sign_requests')
      .insert({
        statement_id: statementId,
        order_id: order.id,
        lab_practice_id: order.lab_practice_id,
        token_hash: hash,
        created_by: createdBy,
        created_by_name: await uploaderName(),
      })
      .select('id, expires_at')
      .single();
    if (insError) return json({ error: insError.message }, 500);
    const ref = new URL(SUPABASE_URL).hostname.split('.')[0];
    return json({
      requestId: request.id,
      expiresAt: request.expires_at,
      url: `podpis-izjav://podpis/?r=${request.id}&t=${token}&p=${ref}`,
    });
  }

  return json({ error: 'Unknown action' }, 400);
});
