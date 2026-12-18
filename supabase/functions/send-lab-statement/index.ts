// Deno Edge Function — the signed statement for a custom-made device (MDR
// Annex XIII, lab orders) to the patient by email, as a PDF attachment
// (Gregor, 2026-12-18). Called by the PRACTICE's signed-in user (JWT on).
//
// The order is checked through the caller's RLS (lab_order_side = 'clinic');
// the patient, the signed PDF and the sending use the service role. Same path
// as the consent / predračun copies (sendPdfCopy): only to a patient with an
// address who didn't unsubscribe; logged in email_log as 'lab_statement'
// (shows in the patient's Sporočila).
//
// Deploy: supabase functions deploy send-lab-statement   (after migration 093)
import { createClient } from 'npm:@supabase/supabase-js@2';
import { sendPdfCopy } from '../_shared/email/sendPdfCopy.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401);

  const body = await req.json().catch(() => null);
  const orderId = typeof body?.orderId === 'string' ? body.orderId : '';
  if (!orderId) return json({ error: 'Neveljavna zahteva.' }, 400);

  const user = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false }, global: { headers: { Authorization: authHeader } } });
  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });

  const { data: side } = await user.rpc('lab_order_side', { p_order_id: orderId });
  if (side !== 'clinic') return json({ error: 'Naloga ni mogoče najti.' }, 404);

  const [{ data: order }, { data: link }, { data: statement }] = await Promise.all([
    service.from('lab_orders').select('number, clinic_name').eq('id', orderId).single(),
    service.from('lab_order_patients').select('patient_id').eq('order_id', orderId).single(),
    service
      .from('lab_statements')
      .select('signed_path')
      .eq('order_id', orderId)
      .not('verified_at', 'is', null)
      .order('verified_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (!order || !link) return json({ error: 'Naloga ni mogoče najti.' }, 404);
  if (!statement?.signed_path) return json({ error: 'Laboratorij izjave še ni podpisal.' }, 409);

  const { data: patient } = await service.from('patients').select('email, email_opt_out').eq('id', link.patient_id).single();
  if (!patient?.email) return json({ sent: false, reason: 'Pacient nima e-poštnega naslova — izjavo natisnite.' });
  if (patient.email_opt_out) return json({ sent: false, reason: 'Pacient je odjavljen od e-pošte — izjavo natisnite.' });

  const { data: file, error: dlError } = await service.storage.from('lab-orders').download(statement.signed_path as string);
  if (dlError || !file) return json({ error: 'Izjave ni mogoče prebrati.' }, 500);

  const sent = await sendPdfCopy(service, {
    patientId: link.patient_id as string,
    emailType: 'lab_statement',
    subject: 'Izjava za vaš zobni pripomoček, izdelan po meri',
    heading: 'Izjava za pripomoček po meri',
    paragraphs: [
      'v prilogi vam pošiljamo izjavo zobotehničnega laboratorija za pripomoček, ki je bil izdelan po meri za vas in vam je bil vstavljen.',
      'Izjava je podpisana s kvalificiranim elektronskim podpisom. Shranite jo skupaj s svojo dokumentacijo.',
    ],
    pdf: { filename: `izjava-${order.number}.pdf`, base64: toBase64(new Uint8Array(await file.arrayBuffer())) },
  });
  return sent ? json({ sent: true, to: patient.email }) : json({ error: 'E-pošte ni bilo mogoče poslati.' }, 502);
});
