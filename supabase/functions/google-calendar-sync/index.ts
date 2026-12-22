// Deno Edge Function — appointments into each team member's Google calendar
// (roadmap item 5, migration 096). App → Google only; an event shows only the
// patient's initials and the time. One calendar per team member, shared by
// the practice with this app's Google service account ("Make changes to
// events").
//
// Called by the database (service role):
//   sync  { appointmentId } — trigger on appointments: create / move / update /
//                             delete that appointment's event
//   retry {}                — cron every 15 min: failed syncs again (max 10)
// Called by a signed-in user (owners — RLS on therapists decides):
//   info       {}                          → is it set up, the service account's email
//   connect    { therapistId, calendarId } → checks the service account can write
//                                             there, saves it, puts future appointments in
//   disconnect { therapistId }             → removes that person's future events, clears it
//   resync     { therapistId }             → puts future appointments in again
//
// Secret GOOGLE_SERVICE_ACCOUNT_JSON: the service account's JSON key (as is, or
// base64). Without it, info says "not set up" and everything else is refused.
//
// Deploy: supabase functions deploy google-calendar-sync (JWT verification ON —
// the trigger and cron send the service-role key).
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY')!;
const CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const TIME_ZONE = 'Europe/Ljubljana';

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

// ------------------------------------------------------------ service account
interface ServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

function serviceAccount(): ServiceAccount | null {
  const raw = Deno.env.get('GOOGLE_SERVICE_ACCOUNT_JSON')?.trim();
  if (!raw) return null;
  try {
    const text = raw.startsWith('{') ? raw : new TextDecoder().decode(Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)));
    const sa = JSON.parse(text) as ServiceAccount;
    return sa.client_email && sa.private_key ? sa : null;
  } catch {
    return null;
  }
}

function base64url(data: Uint8Array | string): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

let cachedToken: { token: string; expires: number } | null = null;

async function accessToken(sa: ServiceAccount): Promise<string> {
  if (cachedToken && cachedToken.expires > Date.now() + 60_000) return cachedToken.token;
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const tokenUri = sa.token_uri ?? 'https://oauth2.googleapis.com/token';
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(
    JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: tokenUri, iat: now, exp: now + 3600 })
  )}`;
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: `${unsigned}.${base64url(signature)}`,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    throw new Error(`Prijava v Google ni uspela (${res.status}${body.error ? `: ${body.error}` : ''}).`);
  }
  cachedToken = { token: body.access_token as string, expires: Date.now() + ((body.expires_in as number) ?? 3600) * 1000 };
  return cachedToken.token;
}

class GoogleError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function google(sa: ServiceAccount, method: string, path: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(`${CALENDAR_API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await accessToken(sa)}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return {};
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = (data as { error?: { message?: string } }).error?.message ?? res.statusText;
    throw new GoogleError(res.status, message);
  }
  return data as Record<string, unknown>;
}

function eventsPath(calendarId: string): string {
  return `/calendars/${encodeURIComponent(calendarId)}/events`;
}

/** Plain-language reason for a Google error on a calendar. */
function calendarProblem(e: unknown, serviceEmail: string): string {
  if (e instanceof GoogleError) {
    if (e.status === 404) return `Koledarja ni mogoče najti. Preverite ID koledarja in da je deljen z ${serviceEmail}.`;
    if (e.status === 403) {
      return `Aplikacija v ta koledar ne sme pisati. Koledar delite z ${serviceEmail} z dovoljenjem »Spreminjanje dogodkov« (Make changes to events).`;
    }
    if (e.status === 401) return 'Prijava aplikacije v Google ni veljavna (ključ storitvenega računa).';
    return `Google: ${e.message} (${e.status})`;
  }
  return e instanceof Error ? e.message : String(e);
}

// ------------------------------------------------------------ the sync
/** Google event id for an appointment: a–v / 0–9 only, so the uuid's hex fits. */
function eventIdFor(appointmentId: string): string {
  return `dc${appointmentId.replace(/-/g, '').toLowerCase()}`;
}

function initials(first: string | null, last: string | null): string {
  const letter = (s: string | null) => (s ?? '').trim().charAt(0).toLocaleUpperCase('sl-SI');
  const parts = [letter(first), letter(last)].filter(Boolean).map((l) => `${l}.`);
  return parts.join(' ') || 'Termin';
}

const HISTORY_MS = 24 * 60 * 60 * 1000; // past appointments older than this aren't added

async function syncAppointment(service: SupabaseClient, sa: ServiceAccount, appointmentId: string): Promise<'ok' | 'skipped' | 'error'> {
  const [{ data: appt }, { data: mapping }] = await Promise.all([
    service
      .from('appointments')
      .select('id, practice_id, therapist_id, starts_at, ends_at, status, patients(first_name, last_name)')
      .eq('id', appointmentId)
      .maybeSingle(),
    service.from('appointment_google_events').select('*').eq('appointment_id', appointmentId).maybeSingle(),
  ]);

  let calendarId: string | null = null;
  if (appt && appt.status !== 'cancelled' && appt.therapist_id) {
    const { data: therapist } = await service
      .from('therapists')
      .select('google_calendar_id')
      .eq('id', appt.therapist_id)
      .eq('practice_id', appt.practice_id)
      .maybeSingle();
    calendarId = (therapist?.google_calendar_id as string | null) ?? null;
    // History isn't copied: a past appointment only stays updated if it already has an event.
    if (calendarId && !mapping && new Date(appt.ends_at as string).getTime() < Date.now() - HISTORY_MS) calendarId = null;
  }
  const eventId = eventIdFor(appointmentId);

  try {
    // Remove it from a calendar it no longer belongs in (other person, cancelled, deleted).
    if (mapping && mapping.calendar_id !== calendarId) {
      try {
        await google(sa, 'DELETE', `${eventsPath(mapping.calendar_id as string)}/${mapping.event_id}`);
      } catch (e) {
        if (!(e instanceof GoogleError && (e.status === 404 || e.status === 410))) throw e;
      }
      if (!calendarId) {
        await service.from('appointment_google_events').delete().eq('appointment_id', appointmentId);
        return 'ok';
      }
    }
    if (!appt || !calendarId) return 'skipped';

    const patient = (Array.isArray(appt.patients) ? appt.patients[0] : appt.patients) as
      | { first_name: string | null; last_name: string | null }
      | null;
    const event = {
      id: eventId,
      status: 'confirmed',
      summary: initials(patient?.first_name ?? null, patient?.last_name ?? null),
      start: { dateTime: appt.starts_at, timeZone: TIME_ZONE },
      end: { dateTime: appt.ends_at, timeZone: TIME_ZONE },
      transparency: 'opaque',
      reminders: { useDefault: true },
      extendedProperties: { private: { dentalChartAppointment: appointmentId } },
    };
    try {
      await google(sa, 'POST', eventsPath(calendarId), event);
    } catch (e) {
      // Already there (also a deleted one — the id stays reserved): update it.
      if (!(e instanceof GoogleError && e.status === 409)) throw e;
      await google(sa, 'PUT', `${eventsPath(calendarId)}/${eventId}`, event);
    }
    await service.from('appointment_google_events').upsert({
      appointment_id: appointmentId,
      practice_id: appt.practice_id,
      therapist_id: appt.therapist_id,
      calendar_id: calendarId,
      event_id: eventId,
      status: 'ok',
      last_error: null,
      attempts: 0,
      updated_at: new Date().toISOString(),
    });
    return 'ok';
  } catch (e) {
    const practiceId = (appt?.practice_id ?? mapping?.practice_id) as string | undefined;
    const errorCalendar = calendarId ?? (mapping?.calendar_id as string | undefined);
    if (practiceId && errorCalendar) {
      await service.from('appointment_google_events').upsert({
        appointment_id: appointmentId,
        practice_id: practiceId,
        therapist_id: appt?.therapist_id ?? mapping?.therapist_id ?? null,
        calendar_id: errorCalendar,
        event_id: mapping?.event_id ?? eventId,
        status: 'error',
        last_error: calendarProblem(e, sa.client_email).slice(0, 500),
        attempts: ((mapping?.attempts as number | undefined) ?? 0) + 1,
        updated_at: new Date().toISOString(),
      });
    }
    return 'error';
  }
}

/** All of a therapist's appointments from yesterday on, plus any that already
 *  have an event (so moved / cleared ones get removed). */
async function resyncTherapist(service: SupabaseClient, sa: ServiceAccount, therapistId: string): Promise<{ ok: number; errors: number }> {
  const since = new Date(Date.now() - HISTORY_MS).toISOString();
  const ids = new Set<string>();
  for (let from = 0; ; from += 1000) {
    const { data } = await service
      .from('appointments')
      .select('id')
      .eq('therapist_id', therapistId)
      .gte('ends_at', since)
      .order('starts_at')
      .range(from, from + 999);
    for (const r of data ?? []) ids.add(r.id as string);
    if (!data || data.length < 1000) break;
  }
  const { data: mapped } = await service.from('appointment_google_events').select('appointment_id').eq('therapist_id', therapistId);
  for (const r of mapped ?? []) ids.add(r.appointment_id as string);

  let ok = 0;
  let errors = 0;
  const list = [...ids];
  for (let i = 0; i < list.length; i += 4) {
    const results = await Promise.all(list.slice(i, i + 4).map((id) => syncAppointment(service, sa, id)));
    for (const r of results) {
      if (r === 'error') errors++;
      else if (r === 'ok') ok++;
    }
  }
  return { ok, errors };
}

// ------------------------------------------------------------ handler
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const authHeader = req.headers.get('Authorization') ?? '';
  const body = await req.json().catch(() => ({}));
  const action = typeof body?.action === 'string' ? body.action : '';
  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const sa = serviceAccount();
  const isService = authHeader === `Bearer ${SERVICE_ROLE_KEY}`;

  // ---- from the database
  if (action === 'sync' || action === 'retry') {
    if (!isService) return json({ error: 'Forbidden' }, 403);
    if (!sa) return json({ error: 'Google ni nastavljen.' }, 503);
    if (action === 'sync') {
      const id = typeof body?.appointmentId === 'string' ? body.appointmentId : '';
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: 'appointmentId' }, 400);
      return json({ result: await syncAppointment(service, sa, id) });
    }
    const { data: failed } = await service
      .from('appointment_google_events')
      .select('appointment_id')
      .eq('status', 'error')
      .lt('attempts', 10)
      .order('updated_at')
      .limit(100);
    let ok = 0;
    for (const r of failed ?? []) if ((await syncAppointment(service, sa, r.appointment_id as string)) !== 'error') ok++;
    return json({ retried: failed?.length ?? 0, ok });
  }

  // ---- from the app (signed-in user)
  if (!authHeader.startsWith('Bearer ')) return json({ error: 'Unauthorized' }, 401);
  const user = createClient(SUPABASE_URL, ANON_KEY, { auth: { persistSession: false }, global: { headers: { Authorization: authHeader } } });

  if (action === 'info') {
    return json({ configured: !!sa, serviceAccountEmail: sa?.client_email ?? null });
  }
  if (!sa) return json({ error: 'Povezava z Googlom v aplikaciji še ni nastavljena (storitveni račun).' }, 503);

  const therapistId = typeof body?.therapistId === 'string' ? body.therapistId : '';
  // The therapist through the caller's RLS — another practice's isn't visible.
  const { data: therapist } = await user.from('therapists').select('id, name, google_calendar_id').eq('id', therapistId).maybeSingle();
  if (!therapist) return json({ error: 'Člana ekipe ni mogoče najti.' }, 404);

  /** The change through the caller's RLS: only owners may update the team. */
  async function saveCalendar(calendarId: string | null, error: string | null): Promise<boolean> {
    const { data } = await user
      .from('therapists')
      .update({ google_calendar_id: calendarId, google_calendar_error: error, google_calendar_checked_at: new Date().toISOString() })
      .eq('id', therapistId)
      .select('id');
    return (data?.length ?? 0) > 0;
  }

  if (action === 'connect') {
    const calendarId = typeof body?.calendarId === 'string' ? body.calendarId.trim() : '';
    if (calendarId.length < 5 || calendarId.length > 255 || /\s/.test(calendarId)) {
      return json({ error: 'Vpišite ID koledarja (Google Koledar → nastavitve koledarja → »ID koledarja«).' }, 400);
    }
    // Can we write there? A short test event, removed at once.
    try {
      const start = new Date(Date.now() + 24 * 3600 * 1000);
      const created = await google(sa, 'POST', eventsPath(calendarId), {
        summary: 'Preizkus povezave (aplikacija) — izbriše se samodejno',
        start: { dateTime: start.toISOString(), timeZone: TIME_ZONE },
        end: { dateTime: new Date(start.getTime() + 60_000).toISOString(), timeZone: TIME_ZONE },
      });
      await google(sa, 'DELETE', `${eventsPath(calendarId)}/${created.id}`);
    } catch (e) {
      return json({ error: calendarProblem(e, sa.client_email) }, 409);
    }
    if (!(await saveCalendar(calendarId, null))) return json({ error: 'Koledarje ekipe ureja lastnik ordinacije.' }, 403);
    const result = await resyncTherapist(service, sa, therapistId);
    return json({ connected: true, ...result });
  }

  if (action === 'disconnect') {
    if (!(await saveCalendar(null, null))) return json({ error: 'Koledarje ekipe ureja lastnik ordinacije.' }, 403);
    const result = await resyncTherapist(service, sa, therapistId);
    return json({ disconnected: true, ...result });
  }

  if (action === 'resync') {
    if (!therapist.google_calendar_id) return json({ error: 'Koledar ni povezan.' }, 409);
    if (!(await saveCalendar(therapist.google_calendar_id as string, null))) {
      return json({ error: 'Koledarje ekipe ureja lastnik ordinacije.' }, 403);
    }
    return json(await resyncTherapist(service, sa, therapistId));
  }

  return json({ error: 'Unknown action' }, 400);
});
