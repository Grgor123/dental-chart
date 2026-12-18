// Deno Edge Function — Nastavitve → Laboratoriji (migration 090): the state of
// the practice's labs, and (owners only) inviting a lab or re-sending.
//
// Called from the browser with the signed-in user's session (default JWT
// verification ON); the caller's practice and role are read with the service
// role, never taken from the request. Emails carry no patient data.
//
// - status: per lab — 'none' (not invited), 'invited' (lab account made, nobody
//   signed in yet), 'active' (someone of the lab signed in).
// - invite { labId, email, fullName }:
//   * no account with that address → a lab_invitations row FIRST, then
//     generateLink('invite') creates the auth user; the signup trigger
//     (handle_new_user_practice) makes the lab tenant (kind 'lab') and links
//     the practice's lab row to it. The set-password link goes by email.
//   * the address belongs to a LAB's account (it works with another practice)
//     → link_lab() connects this practice's lab row to it + a short email.
//   * the address belongs to a practice (clinic) → refused.
// - resend { labId }: a new set-password link for a lab nobody signed in to yet.
//
// Deploy: supabase functions deploy lab-invite
import { createClient } from 'npm:@supabase/supabase-js@2';
import { EMAIL_RE, findUserByEmail, redirectTarget, sendAccountEmail } from '../_shared/account.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } });
}

type LabState = 'none' | 'invited' | 'active';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS_HEADERS });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401);

  // The caller from the verified token's claims (see practice-users).
  const service = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const jwt = authHeader.replace(/^Bearer\s+/i, '');
  let claims: { sub?: string; role?: string; email?: string; exp?: number } = {};
  try {
    claims = JSON.parse(atob(jwt.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  } catch {
    // rejected below
  }
  if (claims.role !== 'authenticated' || !claims.sub || (claims.exp ?? 0) * 1000 < Date.now()) {
    return json({ error: 'Prijava ni veljavna. Odjavite se in se prijavite znova.' }, 401);
  }
  const callerId = claims.sub;
  const { data: membership } = await service
    .from('practice_members')
    .select('practice_id, role, practices(kind)')
    .eq('user_id', callerId)
    .limit(1)
    .maybeSingle();
  if (!membership) return json({ error: 'Vaš račun ni povezan z ordinacijo.' }, 403);
  const practiceId = membership.practice_id as string;
  const kindRow = membership.practices as unknown as { kind: string } | { kind: string }[] | null;
  const kind = Array.isArray(kindRow) ? kindRow[0]?.kind : kindRow?.kind;
  if (kind !== 'clinic') return json({ error: 'Laboratorije vabi ordinacija.' }, 403);

  const body = await req.json().catch(() => null);
  const action = typeof body?.action === 'string' ? body.action : 'status';

  async function lastSignIn(labPracticeId: string): Promise<string | null> {
    const { data: members } = await service.from('practice_members').select('user_id').eq('practice_id', labPracticeId);
    let last: string | null = null;
    for (const m of members ?? []) {
      const { data: u } = await service.auth.admin.getUserById(m.user_id as string);
      const t = u.user?.last_sign_in_at ?? null;
      if (t && (!last || t > last)) last = t;
    }
    return last;
  }

  async function status() {
    const { data: labs, error } = await service
      .from('labs')
      .select('id, lab_practice_id, invited_at')
      .eq('practice_id', practiceId);
    if (error) return json({ error: error.message }, 500);
    const out: { labId: string; state: LabState; invitedAt: string | null; lastSignInAt: string | null }[] = [];
    for (const lab of labs ?? []) {
      const labPracticeId = lab.lab_practice_id as string | null;
      const last = labPracticeId ? await lastSignIn(labPracticeId) : null;
      out.push({
        labId: lab.id as string,
        state: !labPracticeId ? 'none' : last ? 'active' : 'invited',
        invitedAt: (lab.invited_at as string | null) ?? null,
        lastSignInAt: last,
      });
    }
    return json({ callerRole: membership!.role, labs: out });
  }

  if (action === 'status') return status();
  if (membership.role !== 'owner') return json({ error: 'Laboratorije lahko vabi le lastnik ordinacije.' }, 403);

  const labId = typeof body?.labId === 'string' ? body.labId : '';
  const { data: lab } = await service
    .from('labs')
    .select('id, name, email, lab_practice_id, archived_at')
    .eq('id', labId)
    .eq('practice_id', practiceId)
    .maybeSingle();
  if (!lab || lab.archived_at) return json({ error: 'Laboratorija ni mogoče najti.' }, 404);

  const { data: callerProfile } = await service.from('user_profiles').select('full_name').eq('user_id', callerId).maybeSingle();
  const inviterName = (callerProfile?.full_name as string | null) || claims.email || null;
  const redirectTo = redirectTarget(body?.redirectTo);

  // ---- invite ----------------------------------------------------------------
  if (action === 'invite') {
    if (lab.lab_practice_id) return json({ error: 'Laboratorij je že povezan. Uporabite »Pošlji znova«.' }, 409);
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    const fullName = typeof body?.fullName === 'string' ? body.fullName.trim().slice(0, 120) : '';
    if (!EMAIL_RE.test(email)) return json({ error: 'Vpišite veljaven e-poštni naslov.' }, 400);

    const existing = await findUserByEmail(service, email);
    if (existing) {
      const { data: other } = await service
        .from('practice_members')
        .select('practice_id, practices(kind)')
        .eq('user_id', existing.id)
        .limit(1)
        .maybeSingle();
      const otherKindRow = other?.practices as unknown as { kind: string } | { kind: string }[] | null;
      const otherKind = Array.isArray(otherKindRow) ? otherKindRow[0]?.kind : otherKindRow?.kind;
      if (!other || otherKind !== 'lab') {
        return json({ error: 'Ta e-poštni naslov že uporablja ordinacija, ne laboratorij. Vpišite naslov laboratorija.' }, 409);
      }
      const { error: linkError } = await service.rpc('link_lab', { p_lab_id: lab.id, p_lab_practice_id: other.practice_id });
      if (linkError) return json({ error: linkError.message }, 500);
      await service.from('labs').update({ email }).eq('id', lab.id);
      try {
        await sendAccountEmail(service, practiceId, email, 'lab_connected', redirectTo, inviterName);
      } catch {
        // connected anyway; the lab sees the orders in the app
      }
      return status();
    }

    // The invitation first — the signup trigger looks for it.
    const { data: invitation, error: invError } = await service
      .from('lab_invitations')
      .insert({ practice_id: practiceId, lab_id: lab.id, email, full_name: fullName || null, invited_by: callerId })
      .select('id')
      .single();
    if (invError) return json({ error: invError.message }, 500);
    await service.from('labs').update({ email, invited_at: new Date().toISOString() }).eq('id', lab.id);
    const { data: link, error: linkError } = await service.auth.admin.generateLink({
      type: 'invite',
      email,
      options: { redirectTo, data: fullName ? { full_name: fullName } : undefined },
    });
    if (linkError || !link) {
      await service.from('lab_invitations').delete().eq('id', invitation.id);
      return json({ error: linkError?.message ?? 'Vabila ni bilo mogoče ustvariti.' }, 500);
    }
    try {
      await sendAccountEmail(service, practiceId, email, 'lab_invite', link.properties.action_link, inviterName);
    } catch (sendError) {
      return json({ error: `Laboratorij je dodan, e-pošte pa ni bilo mogoče poslati: ${sendError instanceof Error ? sendError.message : sendError}. Poskusite »Pošlji znova«.` }, 502);
    }
    return status();
  }

  // ---- resend ----------------------------------------------------------------
  if (action === 'resend') {
    if (!lab.lab_practice_id) return json({ error: 'Laboratorij še ni povabljen.' }, 409);
    if (await lastSignIn(lab.lab_practice_id as string)) return json({ error: 'Laboratorij se je že prijavil.' }, 409);
    const { data: owner } = await service
      .from('practice_members')
      .select('user_id')
      .eq('practice_id', lab.lab_practice_id)
      .eq('role', 'owner')
      .limit(1)
      .maybeSingle();
    const { data: u } = owner ? await service.auth.admin.getUserById(owner.user_id as string) : { data: { user: null } };
    const email = u.user?.email;
    if (!email) return json({ error: 'Laboratorij nima e-poštnega naslova.' }, 400);
    const { data: link, error: linkError } = await service.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo } });
    if (linkError || !link) return json({ error: linkError?.message ?? 'Povezave ni bilo mogoče ustvariti.' }, 500);
    try {
      await sendAccountEmail(service, practiceId, email, 'lab_invite', link.properties.action_link, inviterName);
    } catch (sendError) {
      return json({ error: `E-pošte ni bilo mogoče poslati: ${sendError instanceof Error ? sendError.message : sendError}` }, 502);
    }
    return status();
  }

  return json({ error: 'Unknown action' }, 400);
});
