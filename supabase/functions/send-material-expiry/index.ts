// Deno Edge Function — expiry notifications for material stock (MDR
// traceability, migration 063; Gregor, 2026-11-18). Once a day at 07:00
// Europe/Ljubljana, each practice with the email on gets one message listing
// packages still in stock or open that have just entered the warning window
// (material_settings.warn_days, default 30) or have just expired. Each
// package is reported once per stage (expiry_warned_at / expired_warned_at),
// so nothing is repeated every day. No patient data.
//
// Two callers:
//   - pg_cron, hourly, with the service-role key (migration 063);
//   - "Pošlji obvestilo zdaj" (Nastavitve → Materiali), with the signed-in
//     user's JWT — sends the current full list of the user's own practice to
//     its configured recipient, without marking anything.
//
// Deploy: supabase functions deploy send-material-expiry
// (default JWT verification ON.)
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { resolveSenderIdentity, sendEmail } from '../_shared/email/send.ts';
import { escapeHtml, wrapEmailLayout } from '../_shared/email/templates.ts';
import { ljubljanaHour, toLjubljanaYmd } from '../_shared/email/time.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const admin = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

const SEND_HOUR = 7;
const DAY_MS = 86400000;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

interface PracticeRow {
  id: string;
  name: string;
  contact_email: string | null;
  email_sending_mode: 'platform_default' | 'custom_domain';
  custom_domain: string | null;
  custom_domain_sender_local_part: string;
  custom_domain_verified: boolean;
}

interface SettingsRow {
  warn_days: number;
  email_enabled: boolean;
  email_to: string | null;
}

interface ItemRow {
  id: string;
  lot: string | null;
  serial: string | null;
  expiry_date: string;
  status: 'in_stock' | 'open';
  expiry_warned_at: string | null;
  expired_warned_at: string | null;
  material_products: { name: string } | null;
  rooms: { name: string } | null;
}

const PRACTICE_COLUMNS = 'id, name, contact_email, email_sending_mode, custom_domain, custom_domain_sender_local_part, custom_domain_verified';
const CELL = 'padding:6px 8px;border-bottom:1px solid #eeeeee;font-size:13px;vertical-align:top;';
const HEAD = 'padding:6px 8px;border-bottom:2px solid #dddddd;font-size:12px;text-align:left;color:#666666;';

function slDate(ymd: string): string {
  const [y, m, d] = ymd.split('-');
  return `${Number(d)}. ${Number(m)}. ${y}`;
}

function daysBetween(fromYmd: string, toYmd: string): number {
  return Math.round((Date.parse(`${toYmd}T00:00:00Z`) - Date.parse(`${fromYmd}T00:00:00Z`)) / DAY_MS);
}

function table(title: string, color: string, items: ItemRow[], todayYmd: string): string {
  if (items.length === 0) return '';
  const rows = items
    .map((i) => {
      const days = daysBetween(todayYmd, i.expiry_date);
      const when = days < 0 ? `potekel pred ${-days} dn.` : days === 0 ? 'poteče danes' : `čez ${days} dn.`;
      const where = i.status === 'open' ? `odprt${i.rooms ? ` — ${i.rooms.name}` : ''}` : 'na zalogi';
      return `<tr><td style="${CELL}"><strong>${escapeHtml(i.material_products?.name ?? '')}</strong></td><td style="${CELL}">${escapeHtml(i.lot ?? '—')}${i.serial ? `<br><span style="color:#666666;">SN ${escapeHtml(i.serial)}</span>` : ''}</td><td style="${CELL}">${slDate(i.expiry_date)}<br><span style="color:${color};">${when}</span></td><td style="${CELL}">${escapeHtml(where)}</td></tr>`;
    })
    .join('\n');
  return `<h2 style="margin:20px 0 6px;font-size:15px;color:${color};">${escapeHtml(title)} (${items.length})</h2>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">
<tr><th style="${HEAD}">Izdelek</th><th style="${HEAD}">LOT</th><th style="${HEAD}">Rok uporabe</th><th style="${HEAD}">Kje</th></tr>
${rows}
</table>`;
}

async function loadSettings(client: SupabaseClient, practiceId: string): Promise<SettingsRow> {
  const { data } = await client.from('material_settings').select('warn_days, email_enabled, email_to').eq('practice_id', practiceId).maybeSingle();
  return (data as SettingsRow | null) ?? { warn_days: 30, email_enabled: true, email_to: null };
}

async function loadItems(client: SupabaseClient, practiceId: string, untilYmd: string): Promise<ItemRow[]> {
  const { data, error } = await client
    .from('material_items')
    .select('id, lot, serial, expiry_date, status, expiry_warned_at, expired_warned_at, material_products(name), rooms(name)')
    .eq('practice_id', practiceId)
    .in('status', ['in_stock', 'open'])
    .not('expiry_date', 'is', null)
    .lte('expiry_date', untilYmd)
    .order('expiry_date');
  if (error) throw new Error(error.message);
  return (data ?? []) as unknown as ItemRow[];
}

async function send(practice: PracticeRow, recipient: string, expired: ItemRow[], soon: ItemRow[], warnDays: number, todayYmd: string, intro: string) {
  const bodyHtml = [
    `<p style="margin:0 0 8px;line-height:1.5;">${escapeHtml(intro)}</p>`,
    expired.length > 0
      ? '<p style="margin:0 0 8px;line-height:1.5;color:#666666;font-size:13px;">Pretečenih paketov ne uporabljajte — v aplikaciji jih označite kot zavržene (Nastavitve → Materiali).</p>'
      : '',
    table('Rok uporabe je potekel', '#b3261e', expired, todayYmd),
    table(`Rok uporabe poteče v ${warnDays} dneh`, '#b26a00', soon, todayYmd),
  ].join('\n');
  const html = wrapEmailLayout({ practiceName: practice.name, heading: 'Roki uporabe materialov', bodyHtml, unsubscribeUrl: null });
  const sender = resolveSenderIdentity({
    name: practice.name,
    emailSendingMode: practice.email_sending_mode,
    customDomain: practice.custom_domain,
    customDomainSenderLocalPart: practice.custom_domain_sender_local_part,
    customDomainVerified: practice.custom_domain_verified,
  });
  const parts = [expired.length && `${expired.length} poteklih`, soon.length && `${soon.length} s kratkim rokom`].filter(Boolean).join(', ');
  await sendEmail({ to: recipient, sender, replyTo: practice.contact_email, subject: `Roki uporabe materialov: ${parts}`, html });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  const auth = req.headers.get('Authorization') ?? '';
  const todayYmd = toLjubljanaYmd(new Date().toISOString());

  // ---- cron: every practice, at 07:00, only what's new
  if (auth === `Bearer ${SERVICE_ROLE_KEY}`) {
    if (ljubljanaHour() !== SEND_HOUR) return new Response('Not the scheduled hour, skipping.', { status: 200 });
    const { data: practices, error } = await admin.from('practices').select(PRACTICE_COLUMNS);
    if (error) return new Response(`Query failed: ${error.message}`, { status: 500 });
    let sent = 0;
    for (const practice of (practices ?? []) as PracticeRow[]) {
      try {
        const settings = await loadSettings(admin, practice.id);
        if (!settings.email_enabled) continue;
        const recipient = settings.email_to || practice.contact_email;
        if (!recipient) continue;
        const until = toLjubljanaYmd(new Date(Date.now() + settings.warn_days * DAY_MS).toISOString());
        const items = await loadItems(admin, practice.id, until);
        const expired = items.filter((i) => i.expiry_date < todayYmd && !i.expired_warned_at);
        const soon = items.filter((i) => i.expiry_date >= todayYmd && !i.expiry_warned_at);
        if (expired.length === 0 && soon.length === 0) continue;
        await send(practice, recipient, expired, soon, settings.warn_days, todayYmd, 'Pri teh paketih na zalogi ali v uporabi se rok uporabe izteka ali je potekel:');
        const now = new Date().toISOString();
        if (expired.length) {
          await admin
            .from('material_items')
            .update({ expired_warned_at: now, expiry_warned_at: now })
            .in('id', expired.map((i) => i.id));
        }
        if (soon.length) await admin.from('material_items').update({ expiry_warned_at: now }).in('id', soon.map((i) => i.id));
        sent++;
      } catch (e) {
        console.error(`Expiry notice for practice ${practice.id} failed:`, e);
      }
    }
    return new Response(`Sent ${sent} notice(s).`, { status: 200 });
  }

  // ---- "Pošlji obvestilo zdaj": the signed-in user's own practice, full list
  if (!auth.startsWith('Bearer ')) return json({ error: 'Unauthorized' }, 401);
  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: auth } } });
  const { data: own } = await userClient.from('practices').select(PRACTICE_COLUMNS).limit(1).maybeSingle();
  if (!own) return json({ error: 'Ordinacija ni bila najdena.' }, 403);
  const practice = own as PracticeRow;
  try {
    const settings = await loadSettings(userClient, practice.id);
    const recipient = settings.email_to || practice.contact_email;
    if (!recipient) return json({ sent: false, message: 'Ni naslova za obvestila — vpišite ga.' });
    const until = toLjubljanaYmd(new Date(Date.now() + settings.warn_days * DAY_MS).toISOString());
    const items = await loadItems(userClient, practice.id, until);
    const expired = items.filter((i) => i.expiry_date < todayYmd);
    const soon = items.filter((i) => i.expiry_date >= todayYmd);
    if (items.length === 0) return json({ sent: false, message: `Noben paket ne poteče v ${settings.warn_days} dneh — obvestilo ni bilo poslano.` });
    await send(practice, recipient, expired, soon, settings.warn_days, todayYmd, 'Trenutno stanje rokov uporabe na zalogi in v uporabi:');
    return json({ sent: true, recipient });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
