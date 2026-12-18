// Deno Edge Function — tells the other side of a lab order (migration 090)
// that something happened: sent, accepted, try-in, returned, completed,
// cancelled, new due date, message. Called by the browser right after the
// change (useLabOrders.ts), with the signed-in user's session.
//
// The order is read THROUGH THE CALLER'S RLS (a user client with their JWT),
// so only someone who can see the order can trigger an email about it; the
// event must also be the latest event of that kind on the order, made by the
// caller's side in the last 10 minutes (no replays, no fake events).
//
// The email has NO patient data (Gregor): practice / lab name, order number,
// what happened, and a link to the app.
//
// Deploy: supabase functions deploy lab-order-notify
import { createClient } from 'npm:@supabase/supabase-js@2';
import { resolveSenderIdentity, sendEmail } from '../_shared/email/send.ts';
import { renderActionEmail } from '../_shared/email/templates.ts';
import { redirectTarget } from '../_shared/account.ts';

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

// What the RECIPIENT reads. {n} = order number, {from} = the sender's name.
const TEXT: Record<string, { subject: string; heading: string; message: string }> = {
  sent: { subject: 'Nov laboratorijski nalog {n}', heading: 'Nov nalog', message: 'Ordinacija **{from}** vam je poslala nov laboratorijski nalog **{n}**.' },
  accepted: { subject: 'Nalog {n} je sprejet', heading: 'Nalog je sprejet', message: 'Laboratorij **{from}** je sprejel nalog **{n}**.' },
  tryin: { subject: 'Nalog {n}: delo je pripravljeno za preizkus', heading: 'Preizkus', message: 'Laboratorij **{from}** je nalog **{n}** poslal v ordinacijo na preizkus.' },
  returned: { subject: 'Nalog {n} je vrnjen v laboratorij', heading: 'Vrnjeno po preizkusu', message: 'Ordinacija **{from}** je nalog **{n}** po preizkusu vrnila v laboratorij.' },
  completed: { subject: 'Nalog {n} je izdelan', heading: 'Izdelano', message: 'Laboratorij **{from}** je nalog **{n}** zaključil in podpisal izjavo za pripomoček po meri.' },
  cancelled: { subject: 'Nalog {n} je preklican', heading: 'Nalog je preklican', message: 'Ordinacija **{from}** je preklicala nalog **{n}**.' },
  due_changed: { subject: 'Nalog {n}: nov rok', heading: 'Nov rok', message: '**{from}** je pri nalogu **{n}** spremenil(a) rok.' },
  message: { subject: 'Nalog {n}: novo sporočilo', heading: 'Novo sporočilo', message: '**{from}** vam je pri nalogu **{n}** poslal(a) sporočilo.' },
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401);

  const body = await req.json().catch(() => null);
  const orderId = typeof body?.orderId === 'string' ? body.orderId : '';
  const event = typeof body?.event === 'string' ? body.event : '';
  if (!orderId || !TEXT[event]) return json({ error: 'Neveljavna zahteva.' }, 400);

  // The caller's view (RLS).
  const user = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false },
    global: { headers: { Authorization: authHeader } },
  });
  const { data: order } = await user
    .from('lab_orders')
    .select('id, number, practice_id, lab_practice_id, status')
    .eq('id', orderId)
    .maybeSingle();
  if (!order || !order.lab_practice_id) return json({ error: 'Naloga ni mogoče najti.' }, 404);

  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const { data: side } = await user.rpc('lab_order_side', { p_order_id: orderId });
  if (side !== 'clinic' && side !== 'lab') return json({ error: 'Naloga ni mogoče najti.' }, 404);

  // The event must really have just happened, by the caller's side.
  const { data: recent } = await service
    .from('lab_order_events')
    .select('created_at, side')
    .eq('order_id', orderId)
    .eq('kind', event)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!recent || recent.side !== side || Date.now() - new Date(recent.created_at as string).getTime() > 10 * 60 * 1000) {
    return json({ ok: true, skipped: 'no recent event' });
  }

  const fromPracticeId = (side === 'clinic' ? order.practice_id : order.lab_practice_id) as string;
  const toPracticeId = (side === 'clinic' ? order.lab_practice_id : order.practice_id) as string;

  const { data: fromPractice } = await service
    .from('practices')
    .select('name, contact_email, email_sending_mode, custom_domain, custom_domain_sender_local_part, custom_domain_verified')
    .eq('id', fromPracticeId)
    .single();
  const { data: toPractice } = await service.from('practices').select('contact_email').eq('id', toPracticeId).single();
  if (!fromPractice) return json({ error: 'Pošiljatelj ni najden.' }, 500);

  // Recipients: the practice's reply address if set, else every user of it.
  const recipients: string[] = [];
  if (toPractice?.contact_email) recipients.push(toPractice.contact_email as string);
  else {
    const { data: members } = await service.from('practice_members').select('user_id').eq('practice_id', toPracticeId);
    for (const m of members ?? []) {
      const { data: u } = await service.auth.admin.getUserById(m.user_id as string);
      if (u.user?.email && !u.user.banned_until) recipients.push(u.user.email);
    }
  }
  if (recipients.length === 0) return json({ ok: true, skipped: 'no recipient' });

  const fill = (s: string) => s.replaceAll('{n}', order.number as string).replaceAll('{from}', fromPractice.name as string);
  const t = TEXT[event];
  const link = `${redirectTarget(body?.appUrl)}?nalog=${orderId}`;
  const content = renderActionEmail({
    practiceName: fromPractice.name as string,
    heading: fill(t.heading),
    message: `Pozdravljeni,\n\n${fill(t.message)}\n\nPodrobnosti so v aplikaciji (zaradi varstva podatkov jih ne pošiljamo po e-pošti).`,
    action: { label: 'Odpri nalog', url: link },
    footnote: 'To je samodejno obvestilo o laboratorijskem nalogu.',
  });
  const sender = resolveSenderIdentity({
    name: fromPractice.name as string,
    emailSendingMode: fromPractice.email_sending_mode as 'platform_default' | 'custom_domain',
    customDomain: fromPractice.custom_domain as string | null,
    customDomainSenderLocalPart: fromPractice.custom_domain_sender_local_part as string,
    customDomainVerified: fromPractice.custom_domain_verified as boolean,
  });
  const failures: string[] = [];
  for (const to of [...new Set(recipients)]) {
    try {
      await sendEmail({ to, sender, replyTo: (fromPractice.contact_email as string | null) ?? null, subject: fill(t.subject), html: content.html });
    } catch (e) {
      failures.push(e instanceof Error ? e.message : String(e));
    }
  }
  return json({ ok: failures.length === 0, sent: recipients.length - failures.length, failures });
});
