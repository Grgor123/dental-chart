// Throwaway verification script for the multi-tenancy migration
// (supabase/migrations/011_add_multi_tenancy.sql / 012_replace_rls_policies.sql)
// — NOT shipped as part of the app, not a permanent test suite. Confirms
// the actual security property that matters: a second practice's account
// can create its own data and genuinely cannot see (or write into) the
// first practice's patient records.
//
// Also exercises 013_add_appointments.sql and 014_add_therapists.sql's
// identical cross-account isolation, once those are run live too.
//
// Usage (run from the repo root, after running BOTH migrations live):
//   ACCOUNT1_EMAIL=... ACCOUNT1_PASSWORD=... \
//   ACCOUNT2_EMAIL=... ACCOUNT2_PASSWORD=... \
//   node scripts/verify-tenant-isolation.mjs
//
// ACCOUNT1 = an existing real account (e.g. goslar.monika@gmail.com) whose
// practice already has patients. ACCOUNT2 = a fresh throwaway account
// created via Supabase Dashboard -> Authentication -> Add user (this
// sidesteps the email-confirmation question entirely, and still exercises
// the same handle_new_user_practice() trigger that provisions a brand new
// practice for it).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

function loadEnv(path) {
  const out = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1).trim();
  }
  return out;
}

const env = loadEnv(fileURLToPath(new URL('../.env', import.meta.url)));
const SUPABASE_URL = env.VITE_SUPABASE_URL;
const SUPABASE_ANON_KEY = env.VITE_SUPABASE_ANON_KEY;

const ACCOUNT1_EMAIL = process.env.ACCOUNT1_EMAIL;
const ACCOUNT1_PASSWORD = process.env.ACCOUNT1_PASSWORD;
const ACCOUNT2_EMAIL = process.env.ACCOUNT2_EMAIL;
const ACCOUNT2_PASSWORD = process.env.ACCOUNT2_PASSWORD;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  console.error('Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY in .env');
  process.exit(1);
}
if (!ACCOUNT1_EMAIL || !ACCOUNT1_PASSWORD || !ACCOUNT2_EMAIL || !ACCOUNT2_PASSWORD) {
  console.error('Set ACCOUNT1_EMAIL/ACCOUNT1_PASSWORD/ACCOUNT2_EMAIL/ACCOUNT2_PASSWORD env vars first.');
  process.exit(1);
}

const results = [];
function check(name, pass, detail) {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? `: ${detail}` : ''}`);
}

function freshClient() {
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
}

async function main() {
  // 1. Account 1 (existing practice) still sees its own patients.
  const client1 = freshClient();
  const { error: signIn1Error } = await client1.auth.signInWithPassword({
    email: ACCOUNT1_EMAIL,
    password: ACCOUNT1_PASSWORD,
  });
  if (signIn1Error) {
    check('sign in as account 1', false, signIn1Error.message);
    process.exit(1);
  }
  const { data: account1Patients, error: account1SelectError } = await client1.from('patients').select('id').limit(50);
  check(
    'account 1 sees its own existing patients (regression check)',
    !account1SelectError && (account1Patients?.length ?? 0) > 0,
    account1SelectError?.message ?? `${account1Patients?.length ?? 0} patients`
  );
  const foreignPatientId = account1Patients?.[0]?.id;

  // Account 1's own practice_id — needed below to test that account 2
  // can't spoof it onto a therapists row (therapists has no parent row to
  // auto-stamp practice_id from, same as patients, so it's the one place a
  // malicious/buggy client could try to attach a fabricated practice_id).
  const { data: account1Membership } = await client1.from('practice_members').select('practice_id').limit(1).maybeSingle();
  const account1PracticeId = account1Membership?.practice_id;

  // 2. Account 2 (a throwaway practice) sees none of account 1's patients.
  // It may see its own (an earlier run that stopped before its cleanup), so
  // the check compares ids instead of requiring an empty list.
  const client2 = freshClient();
  const { error: signIn2Error } = await client2.auth.signInWithPassword({
    email: ACCOUNT2_EMAIL,
    password: ACCOUNT2_PASSWORD,
  });
  if (signIn2Error) {
    check('sign in as account 2', false, signIn2Error.message);
    process.exit(1);
  }
  const { data: account2Patients, error: account2SelectError } = await client2.from('patients').select('id');
  const account1Ids = new Set((account1Patients ?? []).map((p) => p.id));
  const leakedPatients = (account2Patients ?? []).filter((p) => account1Ids.has(p.id)).length;
  check(
    "account 2 sees none of account 1's patients",
    !account2SelectError && leakedPatients === 0,
    account2SelectError?.message ?? `${leakedPatients} of account 1's patients visible (${account2Patients?.length ?? 0} patients in its own practice)`
  );

  // 3. Account 2 cannot fetch a specific patient id belonging to account 1.
  if (foreignPatientId) {
    const { data: foreignFetch, error: foreignFetchError } = await client2
      .from('patients')
      .select('id')
      .eq('id', foreignPatientId);
    check(
      "account 2 cannot fetch account 1's patient by id",
      !foreignFetchError && (foreignFetch?.length ?? 0) === 0,
      foreignFetchError?.message ?? `returned ${foreignFetch?.length ?? 0} rows`
    );

    // 4. Account 2 cannot insert a visit against account 1's patient.
    const { error: foreignVisitError } = await client2
      .from('visits')
      .insert({ patient_id: foreignPatientId, date: new Date().toISOString().slice(0, 10) });
    check(
      "account 2 cannot insert a visit against account 1's patient",
      !!foreignVisitError,
      foreignVisitError ? foreignVisitError.message : 'insert unexpectedly succeeded'
    );

    // 4b. Same check for appointments (013_add_appointments.sql) — the
    // trigger-derived practice_id + WITH CHECK should reject this exactly
    // like the visits check above.
    const nowIso = new Date().toISOString();
    const inOneHourIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const { error: foreignAppointmentError } = await client2
      .from('appointments')
      .insert({ patient_id: foreignPatientId, starts_at: nowIso, ends_at: inOneHourIso });
    check(
      "account 2 cannot insert an appointment against account 1's patient",
      !!foreignAppointmentError,
      foreignAppointmentError ? foreignAppointmentError.message : 'insert unexpectedly succeeded'
    );
  } else {
    check("account 2 cannot fetch account 1's patient by id", false, 'skipped — account 1 had no patients to test against');
    check("account 2 cannot insert a visit against account 1's patient", false, 'skipped — account 1 had no patients to test against');
    check("account 2 cannot insert an appointment against account 1's patient", false, 'skipped — account 1 had no patients to test against');
  }

  // 4c. Account 2 cannot spoof account 1's practice_id onto a therapists
  // row (014_add_therapists.sql) — therapists is a root table like
  // patients, so the client sets practice_id explicitly rather than an
  // auto-stamp trigger deriving it; the insert WITH CHECK must still
  // reject a fabricated foreign practice_id.
  if (account1PracticeId) {
    const { error: foreignTherapistError } = await client2
      .from('therapists')
      .insert({ practice_id: account1PracticeId, name: 'Spoofed Therapist' });
    check(
      "account 2 cannot insert a therapist under account 1's practice_id",
      !!foreignTherapistError,
      foreignTherapistError ? foreignTherapistError.message : 'insert unexpectedly succeeded'
    );
  } else {
    check("account 2 cannot insert a therapist under account 1's practice_id", false, "skipped — couldn't resolve account 1's practice_id");
  }

  // 4d. Same spoof check for email_templates (019_add_email_templates.sql) —
  // another root table where the client sets practice_id explicitly. Run only
  // after 019 is live.
  if (account1PracticeId) {
    const { error: foreignTemplateError } = await client2
      .from('email_templates')
      .insert({ practice_id: account1PracticeId, template_key: 'recall', subject: 'Spoofed' });
    check(
      "account 2 cannot insert an email template under account 1's practice_id",
      !!foreignTemplateError,
      foreignTemplateError ? foreignTemplateError.message : 'insert unexpectedly succeeded'
    );
  } else {
    check("account 2 cannot insert an email template under account 1's practice_id", false, "skipped — couldn't resolve account 1's practice_id");
  }

  // 4e. Price list (020_add_price_list.sql) — service_categories and services
  // are root tables too, so account 2 must not be able to spoof account 1's
  // practice_id onto either, nor read account 1's rows. Run only after 020 is
  // live.
  if (account1PracticeId) {
    const { error: foreignCategoryError } = await client2
      .from('service_categories')
      .insert({ practice_id: account1PracticeId, name: 'Spoofed category' });
    check(
      "account 2 cannot insert a service category under account 1's practice_id",
      !!foreignCategoryError,
      foreignCategoryError ? foreignCategoryError.message : 'insert unexpectedly succeeded'
    );

    const { error: foreignServiceError } = await client2
      .from('services')
      .insert({ practice_id: account1PracticeId, name: 'Spoofed service', price_eur: 1 });
    check(
      "account 2 cannot insert a service under account 1's practice_id",
      !!foreignServiceError,
      foreignServiceError ? foreignServiceError.message : 'insert unexpectedly succeeded'
    );

    const { data: account1Category } = await client1.from('service_categories').select('id').limit(1).maybeSingle();
    if (account1Category) {
      const { data: leaked } = await client2.from('service_categories').select('id').eq('id', account1Category.id);
      check("account 2 cannot read account 1's service categories", !leaked || leaked.length === 0, `${leaked?.length ?? 0} row(s) visible`);
    }
  } else {
    check("account 2 cannot insert price-list rows under account 1's practice_id", false, "skipped — couldn't resolve account 1's practice_id");
  }

  // 4f. Health questionnaires (021_add_health_questionnaires.sql) — account 2
  // can't attach one to account 1's patient (the auto-stamp trigger copies
  // account 1's practice_id, which the insert WITH CHECK then rejects), and
  // can't read account 1's. Run only after 021 is live.
  if (foreignPatientId) {
    const { error: foreignQuestionnaireError } = await client2.from('health_questionnaires').insert({
      patient_id: foreignPatientId,
      token: `verify-${Date.now()}`,
      expires_at: new Date(Date.now() + 86400000).toISOString(),
    });
    check(
      "account 2 cannot create a health questionnaire for account 1's patient",
      !!foreignQuestionnaireError,
      foreignQuestionnaireError ? foreignQuestionnaireError.message : 'insert unexpectedly succeeded'
    );
    const { data: leakedQuestionnaires } = await client2.from('health_questionnaires').select('id').eq('patient_id', foreignPatientId);
    check(
      "account 2 cannot read account 1's health questionnaires",
      !leakedQuestionnaires || leakedQuestionnaires.length === 0,
      `${leakedQuestionnaires?.length ?? 0} row(s) visible`
    );
  }

  // 4g. Invoicing (023_add_invoicing.sql) — account 2 can't open an invoice
  // for account 1's patient, can't spoof account 1's issuer settings, can't
  // read account 1's invoices, and can't issue or cancel one of them through
  // the security-definer functions. Run only after 023 is live.
  if (foreignPatientId) {
    const { error: foreignInvoiceError } = await client2.from('invoices').insert({ patient_id: foreignPatientId });
    check(
      "account 2 cannot create an invoice for account 1's patient",
      !!foreignInvoiceError,
      foreignInvoiceError ? foreignInvoiceError.message : 'insert unexpectedly succeeded'
    );
    const { data: leakedInvoices } = await client2.from('invoices').select('id').eq('patient_id', foreignPatientId);
    check("account 2 cannot read account 1's invoices", !leakedInvoices || leakedInvoices.length === 0, `${leakedInvoices?.length ?? 0} row(s) visible`);
  }
  if (account1PracticeId) {
    // 025: an invoice without a patient carries a client-set practice_id —
    // account 2 must not be able to point one at account 1's practice.
    const { error: foreignPayerInvoiceError } = await client2.from('invoices').insert({ practice_id: account1PracticeId });
    check(
      "account 2 cannot create a patient-less invoice under account 1's practice_id",
      !!foreignPayerInvoiceError,
      foreignPayerInvoiceError ? foreignPayerInvoiceError.message : 'insert unexpectedly succeeded'
    );
    const { error: foreignSettingsError } = await client2
      .from('invoice_settings')
      .upsert({ practice_id: account1PracticeId, legal_name: 'Spoofed issuer' });
    check(
      "account 2 cannot write account 1's invoice settings",
      !!foreignSettingsError,
      foreignSettingsError ? foreignSettingsError.message : 'upsert unexpectedly succeeded'
    );
  }
  const { data: account1Invoice } = await client1.from('invoices').select('id').limit(1).maybeSingle();
  if (account1Invoice) {
    const { error: foreignIssueError } = await client2.rpc('issue_invoice', { p_invoice_id: account1Invoice.id });
    check("account 2 cannot issue account 1's invoice", !!foreignIssueError, foreignIssueError ? foreignIssueError.message : 'rpc unexpectedly succeeded');
    const { error: foreignCancelError } = await client2.rpc('cancel_invoice', { p_invoice_id: account1Invoice.id });
    check("account 2 cannot cancel account 1's invoice", !!foreignCancelError, foreignCancelError ? foreignCancelError.message : 'rpc unexpectedly succeeded');
  }

  // 4h. FURS (032_furs_fiscalization.sql) — account 2 can't write a profile or
  // a premise into account 1's practice, and can't read account 1's premise.
  if (account1PracticeId) {
    const { data: me2 } = await client2.auth.getUser();
    const { error: foreignProfileError } = await client2
      .from('user_profiles')
      .insert({ user_id: me2.user?.id, practice_id: account1PracticeId, tax_number: '10713450' });
    check(
      "account 2 cannot create a user profile in account 1's practice",
      !!foreignProfileError,
      foreignProfileError ? foreignProfileError.message : 'insert unexpectedly succeeded'
    );
    const { error: premiseWriteError } = await client2.from('furs_premises').insert({
      practice_id: account1PracticeId, premise_code: 'PX', cadastral_number: 1, building_number: 1, building_section_number: 1,
      street: 'x', house_number: '1', community: 'x', city: 'x', postal_code: '1000', validity_date: '2026-01-01',
      environment: 'test', registered_at: new Date().toISOString(),
    });
    check('no browser can write a FURS premise (function only)', !!premiseWriteError, premiseWriteError ? premiseWriteError.message : 'insert unexpectedly succeeded');
    const { data: leakedPremises } = await client2.from('furs_premises').select('premise_code').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's FURS premise", !leakedPremises || leakedPremises.length === 0, `${leakedPremises?.length ?? 0} row(s) visible`);
  }

  // 4i. ZZZS + chart billing (033_zzzs_and_chart_billing.sql) — the ZZZS
  // catalogue is read-only for every login; account 2 can't link a chart mark
  // to account 1's service, can't record a performed service for account 1's
  // patient, and can't read account 1's links or performed services.
  const { error: zzzsWriteError } = await client2.from('zzzs_services').insert({
    list_code: '15.119', list_name: 'x', code: '99999', short_name: 'Spoofed', valid_from: '2026-01-01', edition_year: 2026, edition_no: 1,
  });
  check('no browser can write the ZZZS catalogue (loader only)', !!zzzsWriteError, zzzsWriteError ? zzzsWriteError.message : 'insert unexpectedly succeeded');
  const { data: account1Service } = await client1.from('services').select('id').limit(1).maybeSingle();
  if (account1PracticeId && account1Service) {
    const { error: foreignLinkError } = await client2
      .from('service_chart_links')
      .insert({ practice_id: account1PracticeId, trigger_key: 'extraction', service_id: account1Service.id });
    check(
      "account 2 cannot link a chart mark under account 1's practice_id",
      !!foreignLinkError,
      foreignLinkError ? foreignLinkError.message : 'insert unexpectedly succeeded'
    );
    const { data: leakedLinks } = await client2.from('service_chart_links').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's chart links", !leakedLinks || leakedLinks.length === 0, `${leakedLinks?.length ?? 0} row(s) visible`);
  }
  if (foreignPatientId) {
    const { data: account1Visit } = await client1.from('visits').select('id').eq('patient_id', foreignPatientId).limit(1).maybeSingle();
    if (account1Visit) {
      const { error: foreignPerformedError } = await client2.from('performed_services').insert({
        patient_id: foreignPatientId, visit_id: account1Visit.id, tooth_fdi: '36', trigger_key: 'extraction',
        performed_on: new Date().toISOString().slice(0, 10),
      });
      check(
        "account 2 cannot record a performed service for account 1's patient",
        !!foreignPerformedError,
        foreignPerformedError ? foreignPerformedError.message : 'insert unexpectedly succeeded'
      );
    }
    const { data: leakedPerformed } = await client2.from('performed_services').select('id').eq('patient_id', foreignPatientId);
    check("account 2 cannot read account 1's performed services", !leakedPerformed || leakedPerformed.length === 0, `${leakedPerformed?.length ?? 0} row(s) visible`);
  }

  // 4j. Aftercare topics (034_aftercare_topics.sql) — account 2 can't spoof a
  // topic or a topic↔category link into account 1's practice, can't read
  // account 1's topics, and can't run the seeding function.
  if (account1PracticeId) {
    const { error: foreignTopicError } = await client2
      .from('aftercare_topics')
      .insert({ practice_id: account1PracticeId, title: 'Spoofed topic', body: 'x' });
    check(
      "account 2 cannot insert an aftercare topic under account 1's practice_id",
      !!foreignTopicError,
      foreignTopicError ? foreignTopicError.message : 'insert unexpectedly succeeded'
    );
    const { data: leakedTopics } = await client2.from('aftercare_topics').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's aftercare topics", !leakedTopics || leakedTopics.length === 0, `${leakedTopics?.length ?? 0} row(s) visible`);
    const { data: account1Topic } = await client1.from('aftercare_topics').select('id').limit(1).maybeSingle();
    const { data: account1Category } = await client1.from('service_categories').select('id').limit(1).maybeSingle();
    if (account1Topic && account1Category) {
      const { error: foreignTopicLinkError } = await client2
        .from('aftercare_topic_categories')
        .insert({ practice_id: account1PracticeId, topic_id: account1Topic.id, category_id: account1Category.id });
      check(
        "account 2 cannot link account 1's aftercare topic to a category",
        !!foreignTopicLinkError,
        foreignTopicLinkError ? foreignTopicLinkError.message : 'insert unexpectedly succeeded'
      );
    }
    const { error: seedError } = await client2.rpc('seed_default_aftercare_topics', { p_practice_id: account1PracticeId });
    check('no browser can run the aftercare seeding function', !!seedError, seedError ? seedError.message : 'rpc unexpectedly succeeded');
  }

  // 4k. Staff invitations (036_practice_invitations.sql) — no browser can
  // write an invitation (that would let anyone join a practice), account 2
  // can't read account 1's, and the practice-users function lists only
  // account 2's own practice.
  if (account1PracticeId) {
    const { error: inviteWriteError } = await client2
      .from('practice_invitations')
      .insert({ practice_id: account1PracticeId, email: 'spoof@example.com', role: 'owner' });
    check('no browser can create an invitation (function only)', !!inviteWriteError, inviteWriteError ? inviteWriteError.message : 'insert unexpectedly succeeded');
    const { data: leakedInvites } = await client2.from('practice_invitations').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's invitations", !leakedInvites || leakedInvites.length === 0, `${leakedInvites?.length ?? 0} row(s) visible`);
    const { data: usersList, error: usersError } = await client2.functions.invoke('practice-users', { body: { action: 'list' } });
    const listed = (usersList?.users ?? []).map((u) => u.email);
    check(
      "practice-users lists only account 2's own practice",
      !usersError && !listed.includes(ACCOUNT1_EMAIL.toLowerCase()),
      usersError ? usersError.message : `${listed.length} user(s) listed`
    );
  }

  // 4l. Outbound webhooks (037_outbound_webhooks.sql) — account 2 can't add a
  // webhook to account 1's practice (that would leak its patients' contacts),
  // can't read account 1's webhooks/delivery log, can't start a backfill or a
  // test send for them, and can't call the queue-claiming function at all.
  if (account1PracticeId) {
    const { error: hookSpoofError } = await client2
      .from('webhooks')
      .insert({ practice_id: account1PracticeId, name: 'Spoof', url: 'https://example.com/hook' });
    check("account 2 cannot add a webhook to account 1's practice", !!hookSpoofError, hookSpoofError ? hookSpoofError.message : 'insert unexpectedly succeeded');
    const { data: account1Hooks } = await client1.from('webhooks').select('id').limit(1);
    const account1HookId = account1Hooks?.[0]?.id;
    const { data: leakedHooks } = await client2.from('webhooks').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's webhooks", !leakedHooks || leakedHooks.length === 0, `${leakedHooks?.length ?? 0} row(s) visible`);
    const { data: leakedDeliveries } = await client2.from('webhook_deliveries').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's webhook deliveries", !leakedDeliveries || leakedDeliveries.length === 0, `${leakedDeliveries?.length ?? 0} row(s) visible`);
    const { error: claimError } = await client2.rpc('claim_webhook_deliveries', { p_limit: 1 });
    check('no browser can claim webhook deliveries (service role only)', !!claimError, claimError ? claimError.message : 'call unexpectedly succeeded');
    if (account1HookId) {
      const { error: backfillError } = await client2.rpc('queue_webhook_backfill', { p_webhook_id: account1HookId });
      check("account 2 cannot start a backfill on account 1's webhook", !!backfillError, backfillError ? backfillError.message : 'call unexpectedly succeeded');
      const { error: testError } = await client2.functions.invoke('deliver-webhooks', { body: { action: 'test', webhookId: account1HookId } });
      check("account 2 cannot send a test on account 1's webhook", !!testError, testError ? 'refused' : 'test unexpectedly sent');
    }
  }

  // 4m. Inbound API keys (042_inbound_api.sql) — account 2 can't add or read
  // API keys of account 1's practice, and the public API refuses a request
  // without a key.
  if (account1PracticeId) {
    const { error: keySpoofError } = await client2.from('api_keys').insert({
      practice_id: account1PracticeId, name: 'Spoof', prefix: 'dc_spoof', key_hash: '0'.repeat(64), scopes: ['unsubscribe'],
    });
    check("account 2 cannot add an API key to account 1's practice", !!keySpoofError, keySpoofError ? keySpoofError.message : 'insert unexpectedly succeeded');
    const { data: leakedKeys } = await client2.from('api_keys').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's API keys", !leakedKeys || leakedKeys.length === 0, `${leakedKeys?.length ?? 0} row(s) visible`);
    const noKey = await fetch(`${SUPABASE_URL}/functions/v1/public-api/ping`, { method: 'POST' });
    check('the public API refuses a request without a key', noKey.status === 401, `HTTP ${noKey.status}`);
  }

  // 4n. Voice entry's taught words (045_voice_aliases.sql) — account 2 can't
  // add a word to account 1's practice or read its words.
  if (account1PracticeId) {
    const { error: aliasSpoofError } = await client2
      .from('voice_aliases')
      .insert({ practice_id: account1PracticeId, heard: 'spoof', meaning: 'karies' });
    check("account 2 cannot teach a voice word to account 1's practice", !!aliasSpoofError, aliasSpoofError ? aliasSpoofError.message : 'insert unexpectedly succeeded');
    const { data: leakedAliases } = await client2.from('voice_aliases').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's voice words", !leakedAliases || leakedAliases.length === 0, `${leakedAliases?.length ?? 0} row(s) visible`);
  }

  // 4o. Team and rooms (046_team_and_rooms.sql) — account 2 can't add a room
  // to account 1's practice or read its rooms.
  if (account1PracticeId) {
    const { error: roomSpoofError } = await client2.from('rooms').insert({ practice_id: account1PracticeId, name: 'Spoof' });
    check("account 2 cannot add a room to account 1's practice", !!roomSpoofError, roomSpoofError ? roomSpoofError.message : 'insert unexpectedly succeeded');
    const { data: leakedRooms } = await client2.from('rooms').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's rooms", !leakedRooms || leakedRooms.length === 0, `${leakedRooms?.length ?? 0} row(s) visible`);
  }

  // 4p. Working hours (047_working_hours.sql) — account 2 can't read account
  // 1's hours or absences, and can't add any to account 1's therapists
  // (practice_id comes from the therapist row, and RLS hides that row).
  if (account1PracticeId) {
    const { data: leakedHours } = await client2.from('therapist_hours').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's working hours", !leakedHours || leakedHours.length === 0, `${leakedHours?.length ?? 0} row(s) visible`);
    const { data: leakedAbsences } = await client2.from('therapist_absences').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's absences", !leakedAbsences || leakedAbsences.length === 0, `${leakedAbsences?.length ?? 0} row(s) visible`);
    const { data: account1Therapist } = await client1.from('therapists').select('id').limit(1).maybeSingle();
    if (account1Therapist) {
      const { error: absenceSpoofError } = await client2
        .from('therapist_absences')
        .insert({ therapist_id: account1Therapist.id, date_from: '2030-01-01', date_to: '2030-01-02' });
      check("account 2 cannot add an absence to account 1's therapist", !!absenceSpoofError, absenceSpoofError ? absenceSpoofError.message : 'insert unexpectedly succeeded');
    }
  }

  // 4q. Clinic hours (048_practice_hours.sql) — account 2 can't set account
  // 1's hours or settings, or read them.
  if (account1PracticeId) {
    const { error: hoursSpoofError } = await client2
      .from('practice_hours')
      .insert({ practice_id: account1PracticeId, weekday: 1, start_time: '08:00', end_time: '09:00' });
    check("account 2 cannot set account 1's clinic hours", !!hoursSpoofError, hoursSpoofError ? hoursSpoofError.message : 'insert unexpectedly succeeded');
    const { error: settingsSpoofError } = await client2
      .from('practice_settings')
      .upsert({ practice_id: account1PracticeId, block_outside_hours: true });
    check("account 2 cannot change account 1's booking settings", !!settingsSpoofError, settingsSpoofError ? settingsSpoofError.message : 'upsert unexpectedly succeeded');
    const { data: leakedClosed } = await client2.from('practice_closed_days').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's closed days", !leakedClosed || leakedClosed.length === 0, `${leakedClosed?.length ?? 0} row(s) visible`);
  }

  // 4r. Online booking (050_online_booking.sql) — account 2 can't change
  // account 1's online booking settings (or learn its embed key), add or read
  // its visit types, link its therapists, or read its booking consents; the
  // rate-limit table is closed to browsers.
  if (account1PracticeId) {
    const { error: obSettingsSpoof } = await client2
      .from('online_booking_settings')
      .upsert({ practice_id: account1PracticeId, enabled: true }, { onConflict: 'practice_id' });
    check("account 2 cannot change account 1's online booking settings", !!obSettingsSpoof, obSettingsSpoof ? obSettingsSpoof.message : 'upsert unexpectedly succeeded');
    const { data: leakedObSettings } = await client2.from('online_booking_settings').select('public_key').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's embed key", !leakedObSettings || leakedObSettings.length === 0, `${leakedObSettings?.length ?? 0} row(s) visible`);
    const { error: visitTypeSpoof } = await client2
      .from('online_visit_types')
      .insert({ practice_id: account1PracticeId, name: 'Spoof', duration_minutes: 30 });
    check("account 2 cannot add a visit type to account 1's practice", !!visitTypeSpoof, visitTypeSpoof ? visitTypeSpoof.message : 'insert unexpectedly succeeded');
    const { data: leakedVisitTypes } = await client2.from('online_visit_types').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's visit types", !leakedVisitTypes || leakedVisitTypes.length === 0, `${leakedVisitTypes?.length ?? 0} row(s) visible`);
    const { data: account1VisitType } = await client1.from('online_visit_types').select('id').limit(1).maybeSingle();
    const { data: account1Therapist } = await client1.from('therapists').select('id').limit(1).maybeSingle();
    if (account1VisitType && account1Therapist) {
      const { error: linkSpoof } = await client2
        .from('online_visit_type_therapists')
        .insert({ visit_type_id: account1VisitType.id, therapist_id: account1Therapist.id, practice_id: account1PracticeId });
      check("account 2 cannot link account 1's visit type to a therapist", !!linkSpoof, linkSpoof ? linkSpoof.message : 'insert unexpectedly succeeded');
    }
    const { data: leakedConsents } = await client2.from('online_booking_consents').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's online booking consents", !leakedConsents || leakedConsents.length === 0, `${leakedConsents?.length ?? 0} row(s) visible`);
    const { error: attemptsError } = await client2.from('online_booking_attempts').insert({ ip_hash: 'x', kind: 'book' });
    check('a browser cannot write the online booking rate-limit table', !!attemptsError, attemptsError ? attemptsError.message : 'insert unexpectedly succeeded');
  }

  // 4s. Contact email (055_confirm_request_and_contact_email.sql) —
  // set_practice_contact_email() only ever changes the caller's own practice.
  if (account1PracticeId) {
    const { data: before } = await client1.from('practices').select('contact_email').eq('id', account1PracticeId).maybeSingle();
    await client2.rpc('set_practice_contact_email', { p_email: 'spoof@example.com' });
    const { data: after } = await client1.from('practices').select('contact_email').eq('id', account1PracticeId).maybeSingle();
    check(
      "account 2 cannot change account 1's contact email",
      (before?.contact_email ?? null) === (after?.contact_email ?? null),
      `before ${before?.contact_email ?? 'null'}, after ${after?.contact_email ?? 'null'}`
    );
  }

  // 4t. Signed visits and the audit log (056_signed_visits_and_audit_log.sql)
  // — account 2 can't sign account 1's visit, add an addendum to it, read
  // its addenda or audit log, log access to its patient, or write the audit
  // log directly.
  if (foreignPatientId && account1PracticeId) {
    const { data: account1Visit } = await client1.from('visits').select('id').eq('patient_id', foreignPatientId).limit(1).maybeSingle();
    if (account1Visit) {
      const { error: signSpoof } = await client2.rpc('sign_visit', { p_visit_id: account1Visit.id, p_note: 'Spoof' });
      check("account 2 cannot sign account 1's visit", !!signSpoof, signSpoof ? signSpoof.message : 'sign unexpectedly succeeded');
      const { error: addendumSpoof } = await client2.rpc('add_visit_addendum', { p_visit_id: account1Visit.id, p_body: 'Spoof' });
      check("account 2 cannot add an addendum to account 1's visit", !!addendumSpoof, addendumSpoof ? addendumSpoof.message : 'addendum unexpectedly succeeded');
    }
    const { data: leakedAddenda } = await client2.from('visit_addenda').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's addenda", !leakedAddenda || leakedAddenda.length === 0, `${leakedAddenda?.length ?? 0} row(s) visible`);
    const { data: leakedAudit } = await client2.from('audit_log').select('id').eq('practice_id', account1PracticeId).limit(5);
    check("account 2 cannot read account 1's audit log", !leakedAudit || leakedAudit.length === 0, `${leakedAudit?.length ?? 0} row(s) visible`);
    const { error: accessSpoof } = await client2.rpc('log_patient_access', { p_patient_id: foreignPatientId, p_action: 'view', p_details: null });
    check("account 2 cannot log access to account 1's patient", !!accessSpoof, accessSpoof ? accessSpoof.message : 'call unexpectedly succeeded');
    const { error: auditInsert } = await client2
      .from('audit_log')
      .insert({ practice_id: account1PracticeId, actor: 'spoof', action: 'view', entity: 'patients' });
    check('a browser cannot write the audit log directly', !!auditInsert, auditInsert ? auditInsert.message : 'insert unexpectedly succeeded');
  }

  // 4u. Informed consents (058_patient_consents.sql, 060) — account 2 can't
  // add a consent form to account 1's library or read it, can't create a
  // consent for account 1's patient, read its consents, confirm / cancel one,
  // or get its QR link.
  if (foreignPatientId && account1PracticeId) {
    const { error: templateSpoof } = await client2
      .from('consent_templates')
      .insert({ practice_id: account1PracticeId, title: 'Spoof', body: 'x' });
    check("account 2 cannot add a consent form to account 1's library", !!templateSpoof, templateSpoof ? templateSpoof.message : 'insert unexpectedly succeeded');
    const { data: leakedTemplates } = await client2.from('consent_templates').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's consent forms", !leakedTemplates || leakedTemplates.length === 0, `${leakedTemplates?.length ?? 0} row(s) visible`);
    const { error: consentSpoof } = await client2
      .from('patient_consents')
      .insert({ practice_id: account1PracticeId, patient_id: foreignPatientId, title: 'Spoof', body: 'x' });
    check("account 2 cannot create a consent for account 1's patient", !!consentSpoof, consentSpoof ? consentSpoof.message : 'insert unexpectedly succeeded');
    const { data: leakedConsents } = await client2.from('patient_consents').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's patient consents", !leakedConsents || leakedConsents.length === 0, `${leakedConsents?.length ?? 0} row(s) visible`);
    const { data: account1Consent } = await client1.from('patient_consents').select('id').limit(1).maybeSingle();
    if (account1Consent) {
      const { error: explainSpoof } = await client2.rpc('confirm_consent_explained', { p_consent_id: account1Consent.id });
      check("account 2 cannot confirm account 1's consent", !!explainSpoof, explainSpoof ? explainSpoof.message : 'confirm unexpectedly succeeded');
      const { error: cancelSpoof } = await client2.rpc('cancel_patient_consent', { p_consent_id: account1Consent.id });
      check("account 2 cannot cancel account 1's consent", !!cancelSpoof, cancelSpoof ? cancelSpoof.message : 'cancel unexpectedly succeeded');
      const { error: linkSpoof } = await client2.rpc('prepare_consent_link', { p_consent_id: account1Consent.id });
      check("account 2 cannot get the link of account 1's consent", !!linkSpoof, linkSpoof ? linkSpoof.message : 'call unexpectedly succeeded');
    }
  }

  // 4v. Treatment plans / predračun (061_treatment_plans.sql) — account 2
  // can't create a plan for account 1's patient, read its plans, variants or
  // items, accept / cancel one, get its link, or call the patient-side
  // signing function directly.
  if (foreignPatientId && account1PracticeId) {
    const { error: planSpoof } = await client2
      .from('treatment_plans')
      .insert({ practice_id: account1PracticeId, patient_id: foreignPatientId });
    check("account 2 cannot create a predračun for account 1's patient", !!planSpoof, planSpoof ? planSpoof.message : 'insert unexpectedly succeeded');
    const { data: leakedPlans } = await client2.from('treatment_plans').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's predračuni", !leakedPlans || leakedPlans.length === 0, `${leakedPlans?.length ?? 0} row(s) visible`);
    const { data: leakedPlanItems } = await client2.from('treatment_plan_items').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's predračun items", !leakedPlanItems || leakedPlanItems.length === 0, `${leakedPlanItems?.length ?? 0} row(s) visible`);
    const { data: account1Plan } = await client1.from('treatment_plans').select('id').limit(1).maybeSingle();
    if (account1Plan) {
      const { data: account1Variant } = await client1.from('treatment_plan_variants').select('id').eq('plan_id', account1Plan.id).limit(1).maybeSingle();
      const { error: variantSpoof } = await client2
        .from('treatment_plan_variants')
        .insert({ plan_id: account1Plan.id, practice_id: account1PracticeId, name: 'Spoof' });
      check("account 2 cannot add a variant to account 1's predračun", !!variantSpoof, variantSpoof ? variantSpoof.message : 'insert unexpectedly succeeded');
      if (account1Variant) {
        const { error: acceptSpoof } = await client2.rpc('accept_treatment_plan_verbally', { p_plan_id: account1Plan.id, p_variant_id: account1Variant.id });
        check("account 2 cannot accept account 1's predračun", !!acceptSpoof, acceptSpoof ? acceptSpoof.message : 'accept unexpectedly succeeded');
      }
      const { error: cancelPlanSpoof } = await client2.rpc('cancel_treatment_plan', { p_plan_id: account1Plan.id });
      check("account 2 cannot cancel account 1's predračun", !!cancelPlanSpoof, cancelPlanSpoof ? cancelPlanSpoof.message : 'cancel unexpectedly succeeded');
      const { error: planLinkSpoof } = await client2.rpc('prepare_treatment_plan_link', { p_plan_id: account1Plan.id });
      check("account 2 cannot get the link of account 1's predračun", !!planLinkSpoof, planLinkSpoof ? planLinkSpoof.message : 'call unexpectedly succeeded');
    }
    const { error: signRpc } = await client2.rpc('sign_treatment_plan', {
      p_token: '0'.repeat(64),
      p_variant_id: '00000000-0000-0000-0000-000000000000',
      p_signer_name: 'Spoof',
      p_signature_png: 'data:image/png;base64,x',
      p_user_agent: 'verify',
    });
    check('a browser cannot call the predračun signing function', !!signRpc, signRpc ? signRpc.message : 'call unexpectedly succeeded');
  }

  // 4w. Materials / MDR traceability (063_material_traceability.sql) —
  // account 2 can't add a product to account 1's catalogue or read it, can't
  // record a material in account 1's visit, read its materials, or change /
  // delete one.
  if (foreignPatientId && account1PracticeId) {
    const { error: productSpoof } = await client2
      .from('material_products')
      .insert({ practice_id: account1PracticeId, code_type: 'gs1', product_code: '09999999999999', name: 'Spoof' });
    check("account 2 cannot add a product to account 1's material catalogue", !!productSpoof, productSpoof ? productSpoof.message : 'insert unexpectedly succeeded');
    const { data: leakedProducts } = await client2.from('material_products').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's material catalogue", !leakedProducts || leakedProducts.length === 0, `${leakedProducts?.length ?? 0} row(s) visible`);
    const { data: account1Visit } = await client1.from('visits').select('id').eq('patient_id', foreignPatientId).limit(1).maybeSingle();
    if (account1Visit) {
      const { error: usageSpoof } = await client2.from('material_usages').insert({
        practice_id: account1PracticeId,
        patient_id: foreignPatientId,
        visit_id: account1Visit.id,
        code_type: 'gs1',
        product_code: '09999999999999',
        raw_code: '0109999999999999',
      });
      check("account 2 cannot record a material in account 1's visit", !!usageSpoof, usageSpoof ? usageSpoof.message : 'insert unexpectedly succeeded');
    }
    const { data: leakedUsages } = await client2.from('material_usages').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's recorded materials", !leakedUsages || leakedUsages.length === 0, `${leakedUsages?.length ?? 0} row(s) visible`);
    const { data: account1Usage } = await client1.from('material_usages').select('id').limit(1).maybeSingle();
    if (account1Usage) {
      const { data: changed } = await client2.from('material_usages').update({ lot: 'SPOOF' }).eq('id', account1Usage.id).select('id');
      check("account 2 cannot change account 1's recorded material", !changed || changed.length === 0, `${changed?.length ?? 0} row(s) changed`);
      const { data: deleted } = await client2.from('material_usages').delete().eq('id', account1Usage.id).select('id');
      check("account 2 cannot delete account 1's recorded material", !deleted || deleted.length === 0, `${deleted?.length ?? 0} row(s) deleted`);
    }
    // Stock packages, opening, expiry settings.
    const { data: account1Product } = await client1.from('material_products').select('id').limit(1).maybeSingle();
    const { error: itemSpoof } = await client2.from('material_items').insert({
      practice_id: account1PracticeId,
      product_id: account1Product?.id ?? '00000000-0000-0000-0000-000000000000',
      code_type: 'gs1',
      product_code: '09999999999999',
      raw_code: '0109999999999999',
    });
    check("account 2 cannot add a package to account 1's stock", !!itemSpoof, itemSpoof ? itemSpoof.message : 'insert unexpectedly succeeded');
    const { data: leakedItems } = await client2.from('material_items').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's stock", !leakedItems || leakedItems.length === 0, `${leakedItems?.length ?? 0} row(s) visible`);
    const { data: account1Item } = await client1.from('material_items').select('id').limit(1).maybeSingle();
    if (account1Item) {
      const { data: changedItem } = await client2.from('material_items').update({ status: 'discarded' }).eq('id', account1Item.id).select('id');
      check("account 2 cannot change account 1's stock package", !changedItem || changedItem.length === 0, `${changedItem?.length ?? 0} row(s) changed`);
      const { error: openSpoof } = await client2.rpc('open_material_item', { p_item_id: account1Item.id, p_room_id: null });
      check("account 2 cannot open account 1's stock package", !!openSpoof, openSpoof ? openSpoof.message : 'call unexpectedly succeeded');
    }
    const { error: settingsSpoof } = await client2.from('material_settings').insert({ practice_id: account1PracticeId, warn_days: 1 });
    check("account 2 cannot set account 1's expiry notifications", !!settingsSpoof, settingsSpoof ? settingsSpoof.message : 'insert unexpectedly succeeded');
  }

  // 4x. Izdajatelji (065_issuers.sql) — account 2 can't add an issuer to
  // account 1's practice, read its issuers, change one, make one the default,
  // or put one of account 1's issuers on an invoice or price-list item.
  if (account1PracticeId) {
    const { error: issuerSpoof } = await client2.from('issuers').insert({ practice_id: account1PracticeId, short_name: 'Spoof' });
    check("account 2 cannot add an issuer to account 1's practice", !!issuerSpoof, issuerSpoof ? issuerSpoof.message : 'insert unexpectedly succeeded');
    const { data: leakedIssuers } = await client2.from('issuers').select('id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's issuers", !leakedIssuers || leakedIssuers.length === 0, `${leakedIssuers?.length ?? 0} row(s) visible`);
    const { data: account1Issuer } = await client1.from('issuers').select('id').limit(1).maybeSingle();
    if (account1Issuer) {
      const { data: changedIssuer } = await client2.from('issuers').update({ iban: 'SPOOF' }).eq('id', account1Issuer.id).select('id');
      check("account 2 cannot change account 1's issuer", !changedIssuer || changedIssuer.length === 0, `${changedIssuer?.length ?? 0} row(s) changed`);
      const { error: defaultSpoof } = await client2.rpc('set_default_issuer', { p_issuer_id: account1Issuer.id });
      check("account 2 cannot make account 1's issuer a default", !!defaultSpoof, defaultSpoof ? defaultSpoof.message : 'call unexpectedly succeeded');
      const { data: account2PracticeRow } = await client2.from('practice_members').select('practice_id').limit(1).maybeSingle();
      const { data: invoiceSpoof, error: invoiceSpoofError } = await client2
        .from('invoices')
        .insert({ practice_id: account2PracticeRow?.practice_id, issuer_id: account1Issuer.id })
        .select('id');
      check(
        "account 2 cannot issue as account 1's issuer",
        !!invoiceSpoofError,
        invoiceSpoofError ? invoiceSpoofError.message : `insert unexpectedly succeeded (${invoiceSpoof?.length ?? 0})`
      );
      if (invoiceSpoof?.length) await client2.from('invoices').delete().eq('id', invoiceSpoof[0].id);
      const { data: serviceSpoof, error: serviceSpoofError } = await client2
        .from('services')
        .insert({ practice_id: account2PracticeRow?.practice_id, name: 'Spoof', price_eur: 1, issuer_id: account1Issuer.id })
        .select('id');
      check(
        "account 2 cannot sell a price-list item as account 1's issuer",
        !!serviceSpoofError,
        serviceSpoofError ? serviceSpoofError.message : `insert unexpectedly succeeded (${serviceSpoof?.length ?? 0})`
      );
      if (serviceSpoof?.length) await client2.from('services').delete().eq('id', serviceSpoof[0].id);
    }
    // 067: account 2 can't issue (split) a draft of account 1.
    const { data: account1Draft } = await client1.from('invoices').select('id').eq('status', 'draft').limit(1).maybeSingle();
    if (account1Draft) {
      const { error: billSpoof } = await client2.rpc('issue_bill', { p_invoice_id: account1Draft.id, p_methods: {} });
      check("account 2 cannot issue account 1's draft", !!billSpoof, billSpoof ? billSpoof.message : 'call unexpectedly succeeded');
    }
    // 066: certificates — public details readable only by the own practice;
    // the Vault read/write functions are closed to browsers.
    const { data: leakedCerts } = await client2.from('issuer_furs_certificates').select('issuer_id').eq('practice_id', account1PracticeId);
    check("account 2 cannot read account 1's FURS certificates", !leakedCerts || leakedCerts.length === 0, `${leakedCerts?.length ?? 0} row(s) visible`);
    if (account1Issuer) {
      const { error: certReadSpoof } = await client2.rpc('get_issuer_furs_certificate', { p_issuer_id: account1Issuer.id });
      check('a browser cannot read a FURS certificate key', !!certReadSpoof, certReadSpoof ? certReadSpoof.message : 'call unexpectedly succeeded');
      const { error: certWriteSpoof } = await client2.rpc('set_issuer_furs_certificate', {
        p_issuer_id: account1Issuer.id,
        p_secret: '{}',
        p_subject: 'CN=Spoof',
        p_issuer_name: 'CN=Spoof',
        p_serial: '1',
        p_tax_number: '12345678',
        p_valid_from: null,
        p_valid_to: null,
        p_user: null,
      });
      check('a browser cannot store a FURS certificate', !!certWriteSpoof, certWriteSpoof ? certWriteSpoof.message : 'call unexpectedly succeeded');
    }
    const { error: sequenceRead } = await client2.from('issuer_invoice_sequences').select('issuer_id').limit(1);
    const { data: sequences } = await client2.from('issuer_invoice_sequences').select('issuer_id').limit(1);
    check('a browser cannot read invoice numbering', !!sequenceRead || !sequences || sequences.length === 0, `${sequences?.length ?? 0} row(s) visible`);
  }

  // 4y. Skladišče (068_warehouse.sql) — account 2 can't read or write account
  // 1's suppliers, warehouses, stock documents, lines, ledger or balances,
  // can't use account 1's issuer for its own articles / warehouses /
  // documents, and can't post or cancel account 1's documents.
  if (account1PracticeId) {
    const { data: account2Practice } = await client2.from('practice_members').select('practice_id').limit(1).maybeSingle();
    const ownPracticeId = account2Practice?.practice_id;
    const { error: supplierSpoof } = await client2.from('suppliers').insert({ practice_id: account1PracticeId, name: 'Spoof' });
    check("account 2 cannot add a supplier to account 1's practice", !!supplierSpoof, supplierSpoof ? supplierSpoof.message : 'insert unexpectedly succeeded');
    for (const table of ['suppliers', 'warehouses', 'stock_documents', 'stock_document_lines', 'stock_movements', 'stock_balances']) {
      const { data: leaked } = await client2.from(table).select('practice_id').eq('practice_id', account1PracticeId).limit(5);
      check(`account 2 cannot read account 1's ${table}`, !leaked || leaked.length === 0, `${leaked?.length ?? 0} row(s) visible`);
    }
    const { data: sequences } = await client2.from('stock_doc_sequences').select('issuer_id').limit(1);
    check('a browser cannot read stock document numbering', !sequences || sequences.length === 0, `${sequences?.length ?? 0} row(s) visible`);
    const { data: account1Issuer } = await client1.from('issuers').select('id').limit(1).maybeSingle();
    const { data: account1Warehouse } = await client1.from('warehouses').select('id, issuer_id').limit(1).maybeSingle();
    if (account1Issuer) {
      const { data: whSpoof, error: whSpoofError } = await client2
        .from('warehouses')
        .insert({ practice_id: ownPracticeId, issuer_id: account1Issuer.id, name: 'Spoof' })
        .select('id');
      check("account 2 cannot add a warehouse to account 1's issuer", !!whSpoofError, whSpoofError ? whSpoofError.message : `insert unexpectedly succeeded (${whSpoof?.length ?? 0})`);
      const { data: articleSpoof, error: articleSpoofError } = await client2
        .from('material_products')
        .insert({ practice_id: ownPracticeId, issuer_id: account1Issuer.id, name: 'Spoof' })
        .select('id');
      check("account 2 cannot add an article as account 1's issuer", !!articleSpoofError, articleSpoofError ? articleSpoofError.message : `insert unexpectedly succeeded (${articleSpoof?.length ?? 0})`);
      if (articleSpoof?.length) await client2.from('material_products').delete().eq('id', articleSpoof[0].id);
      const { data: report } = await client2.rpc('stock_report', { p_issuer_id: account1Issuer.id, p_warehouse_id: null, p_date: '2100-01-01' });
      check("account 2 cannot see account 1's stock report", !report || report.length === 0, `${report?.length ?? 0} row(s) visible`);
    }
    if (account1Warehouse) {
      const { data: docSpoof, error: docSpoofError } = await client2
        .from('stock_documents')
        .insert({ practice_id: ownPracticeId, issuer_id: account1Warehouse.issuer_id, warehouse_id: account1Warehouse.id, kind: 'receipt' })
        .select('id');
      check("account 2 cannot create a receipt in account 1's warehouse", !!docSpoofError, docSpoofError ? docSpoofError.message : `insert unexpectedly succeeded (${docSpoof?.length ?? 0})`);
      if (docSpoof?.length) await client2.from('stock_documents').delete().eq('id', docSpoof[0].id);
    }
    const { data: account1Doc } = await client1.from('stock_documents').select('id').limit(1).maybeSingle();
    if (account1Doc) {
      const { error: postSpoof } = await client2.rpc('post_stock_document', { p_document_id: account1Doc.id });
      check("account 2 cannot post account 1's stock document", !!postSpoof, postSpoof ? postSpoof.message : 'call unexpectedly succeeded');
      const { error: cancelSpoof } = await client2.rpc('cancel_stock_document', { p_document_id: account1Doc.id });
      check("account 2 cannot cancel account 1's stock document", !!cancelSpoof, cancelSpoof ? cancelSpoof.message : 'call unexpectedly succeeded');
      const { data: account1Article } = await client1.from('material_products').select('id').limit(1).maybeSingle();
      const { error: lineSpoof } = await client2
        .from('stock_document_lines')
        .insert({ document_id: account1Doc.id, practice_id: account1PracticeId, article_id: account1Article?.id, quantity: 1 });
      check("account 2 cannot add a line to account 1's stock document", !!lineSpoof, lineSpoof ? lineSpoof.message : 'insert unexpectedly succeeded');
    }
  }

  // 4ai. Internal stock functions (084_review_fixes.sql) — neither a signed-in
  // user nor the anon key may call them at all (they take ids directly and
  // don't check the practice). Called with random ids, so nothing changes
  // even on a database without 084; only "permission denied" counts as a pass.
  {
    const anonClient = freshClient();
    const nobody = crypto.randomUUID();
    const calls = [
      ['_stock_apply', { p_warehouse_id: nobody, p_article_id: nobody, p_quantity: 0, p_value: 0, p_kind: 'writeoff', p_document_id: null, p_line_id: null, p_item_id: null, p_room_id: null, p_on: '2100-01-01', p_invoice_line_id: null }],
      ['_post_stock_document', { p_document_id: nobody, p_create_packages: false }],
      ['_post_stock_outflow', { p_document_id: nobody }],
      ['_post_stock_count', { p_document_id: nobody }],
    ];
    for (const [fn, args] of calls) {
      for (const [who, client] of [['account 2', client2], ['an anonymous caller', anonClient]]) {
        const { error } = await client.rpc(fn, args);
        const denied = !!error && /permission denied/i.test(error.message);
        check(`${who} cannot call ${fn}()`, denied, error ? error.message : 'call unexpectedly succeeded');
      }
    }
  }

  // 4aa. Odpis / Vračilo / Poraba (071_stock_outflows.sql) — account 2 can't
  // write off from account 1's warehouse, and can't name account 1's article
  // or package on its own write-off.
  if (account1PracticeId) {
    const { data: account2Practice } = await client2.from('practice_members').select('practice_id').limit(1).maybeSingle();
    const { data: account1Warehouse } = await client1.from('warehouses').select('id, issuer_id').limit(1).maybeSingle();
    if (account1Warehouse) {
      const { data: spoofDoc, error: spoofDocError } = await client2
        .from('stock_documents')
        .insert({ practice_id: account2Practice?.practice_id, issuer_id: account1Warehouse.issuer_id, warehouse_id: account1Warehouse.id, kind: 'writeoff' })
        .select('id');
      check("account 2 cannot write off from account 1's warehouse", !!spoofDocError, spoofDocError ? spoofDocError.message : `insert unexpectedly succeeded (${spoofDoc?.length ?? 0})`);
      if (spoofDoc?.length) await client2.from('stock_documents').delete().eq('id', spoofDoc[0].id);
    }
    const { data: ownWarehouse } = await client2.from('warehouses').select('id, issuer_id').limit(1).maybeSingle();
    const { data: account1Item } = await client1.from('material_items').select('id, product_id').limit(1).maybeSingle();
    if (ownWarehouse && account1Item) {
      const { data: ownDoc } = await client2
        .from('stock_documents')
        .insert({ practice_id: account2Practice?.practice_id, issuer_id: ownWarehouse.issuer_id, warehouse_id: ownWarehouse.id, kind: 'writeoff' })
        .select('id')
        .single();
      if (ownDoc) {
        const { error: lineSpoof } = await client2
          .from('stock_document_lines')
          .insert({ document_id: ownDoc.id, practice_id: account2Practice?.practice_id, article_id: account1Item.product_id, item_id: account1Item.id, quantity: 1 });
        check("account 2 cannot write off account 1's package", !!lineSpoof, lineSpoof ? lineSpoof.message : 'insert unexpectedly succeeded');
        await client2.from('stock_documents').delete().eq('id', ownDoc.id);
      }
    }
  }

  // 4ab. Scan codes (072_article_scan_code.sql) — account 2 can't switch
  // account 1's packaged article to quantity.
  if (account1PracticeId) {
    const { data: account1Packaged } = await client1.from('material_products').select('id').not('product_code', 'is', null).limit(1).maybeSingle();
    if (account1Packaged) {
      const { error: convertSpoof } = await client2.rpc('article_to_quantity', { p_article_id: account1Packaged.id });
      check("account 2 cannot switch account 1's article to quantity", !!convertSpoof, convertSpoof ? convertSpoof.message : 'call unexpectedly succeeded');
    }
  }

  // 4ac. Extra article codes (073_article_codes.sql) — account 2 can't add a
  // code to account 1's article or read account 1's codes.
  if (account1PracticeId) {
    const { data: account2Practice } = await client2.from('practice_members').select('practice_id').limit(1).maybeSingle();
    const { data: account1Article } = await client1.from('material_products').select('id').is('product_code', null).limit(1).maybeSingle();
    if (account1Article) {
      for (const practiceId of [account1PracticeId, account2Practice?.practice_id]) {
        const { error: codeSpoof } = await client2
          .from('article_codes')
          .insert({ practice_id: practiceId, article_id: account1Article.id, code: 'gs1:09999999999994' });
        check(`account 2 cannot add a code to account 1's article (practice ${practiceId === account1PracticeId ? '1' : '2'})`, !!codeSpoof, codeSpoof ? codeSpoof.message : 'insert unexpectedly succeeded');
      }
    }
    const { data: leakedCodes } = await client2.from('article_codes').select('id').eq('practice_id', account1PracticeId).limit(5);
    check("account 2 cannot read account 1's article codes", !leakedCodes || leakedCodes.length === 0, `${leakedCodes?.length ?? 0} row(s) visible`);
  }

  // 4ad. Inventura (074_inventory_count.sql) — account 2 can't read account
  // 1's count lines or count into account 1's warehouse.
  if (account1PracticeId) {
    const { data: leakedCounts } = await client2.from('stock_count_lines').select('id').eq('practice_id', account1PracticeId).limit(5);
    check("account 2 cannot read account 1's count lines", !leakedCounts || leakedCounts.length === 0, `${leakedCounts?.length ?? 0} row(s) visible`);
    const { data: account2Practice } = await client2.from('practice_members').select('practice_id').limit(1).maybeSingle();
    const { data: account1Warehouse } = await client1.from('warehouses').select('id, issuer_id').limit(1).maybeSingle();
    if (account1Warehouse) {
      const { data: spoofCount, error: spoofCountError } = await client2
        .from('stock_documents')
        .insert({ practice_id: account2Practice?.practice_id, issuer_id: account1Warehouse.issuer_id, warehouse_id: account1Warehouse.id, kind: 'inventory' })
        .select('id');
      check("account 2 cannot start a count in account 1's warehouse", !!spoofCountError, spoofCountError ? spoofCountError.message : `insert unexpectedly succeeded (${spoofCount?.length ?? 0})`);
      if (spoofCount?.length) await client2.from('stock_documents').delete().eq('id', spoofCount[0].id);
    }
  }

  // 4ae. X-rays and photos (076_patient_images.sql) — account 2 can't read
  // account 1's images, files or phone links, put an image on account 1's
  // patient, upload into account 1's folder, or open a phone link for account
  // 1's patient.
  if (account1PracticeId) {
    const { data: account2Practice } = await client2.from('practice_members').select('practice_id').limit(1).maybeSingle();
    const { data: leakedImages } = await client2.from('patient_images').select('id').eq('practice_id', account1PracticeId).limit(5);
    check("account 2 cannot read account 1's images", !leakedImages || leakedImages.length === 0, `${leakedImages?.length ?? 0} row(s) visible`);
    const { data: leakedLinks } = await client2.from('image_upload_links').select('id').eq('practice_id', account1PracticeId).limit(5);
    check("account 2 cannot read account 1's phone upload links", !leakedLinks || leakedLinks.length === 0, `${leakedLinks?.length ?? 0} row(s) visible`);
    if (foreignPatientId) {
      for (const folderPractice of [account1PracticeId, account2Practice?.practice_id]) {
        const id = crypto.randomUUID();
        const { error: imageSpoof } = await client2.from('patient_images').insert({
          id,
          practice_id: account2Practice?.practice_id,
          patient_id: foreignPatientId,
          kind: 'photo',
          storage_path: `${folderPractice}/${foreignPatientId}/${id}.jpg`,
          mime_type: 'image/jpeg',
          size_bytes: 1,
        });
        check(`account 2 cannot add an image to account 1's patient (folder of practice ${folderPractice === account1PracticeId ? '1' : '2'})`, !!imageSpoof, imageSpoof ? imageSpoof.message : 'insert unexpectedly succeeded');
      }
      const { error: linkSpoof } = await client2.rpc('create_image_upload_link', { p_patient_id: foreignPatientId, p_kind: 'photo' });
      check("account 2 cannot open a phone upload link for account 1's patient", !!linkSpoof, linkSpoof ? linkSpoof.message : 'call unexpectedly succeeded');
      const { error: uploadSpoof } = await client2.storage
        .from('patient-images')
        .upload(`${account1PracticeId}/${foreignPatientId}/verify-${crypto.randomUUID()}.txt`, new Blob(['x'], { type: 'text/plain' }));
      check("account 2 cannot upload into account 1's folder", !!uploadSpoof, uploadSpoof ? uploadSpoof.message : 'upload unexpectedly succeeded');
      const { data: listed } = await client2.storage.from('patient-images').list(`${account1PracticeId}/${foreignPatientId}`, { limit: 5 });
      check("account 2 cannot list account 1's files", !listed || listed.length === 0, `${listed?.length ?? 0} file(s) visible`);
    }
    const { data: account1Image } = await client1.from('patient_images').select('storage_path').limit(1).maybeSingle();
    if (account1Image) {
      const { data: signed } = await client2.storage.from('patient-images').createSignedUrl(account1Image.storage_path, 60);
      check("account 2 cannot open account 1's image file", !signed?.signedUrl, signed?.signedUrl ? 'signed URL issued' : '');
    }
  }

  // 4af. Imaging devices (077_imaging_devices.sql) — account 2 can't read
  // account 1's devices, waiting sessions or unassigned X-rays, add a device to
  // account 1's practice, make account 1's practice wait for X-rays, or
  // assign / discard account 1's unassigned X-rays.
  if (account1PracticeId) {
    for (const table of ['imaging_devices', 'image_capture_sessions', 'image_inbox']) {
      const { data: leaked } = await client2.from(table).select('id').eq('practice_id', account1PracticeId).limit(5);
      check(`account 2 cannot read account 1's ${table}`, !leaked || leaked.length === 0, `${leaked?.length ?? 0} row(s) visible`);
    }
    const { error: deviceSpoof } = await client2.from('imaging_devices').insert({
      practice_id: account1PracticeId,
      name: 'Verify',
      key_prefix: 'img_verify',
      key_hash: '0'.repeat(64),
    });
    check("account 2 cannot add a device to account 1's practice", !!deviceSpoof, deviceSpoof ? deviceSpoof.message : 'insert unexpectedly succeeded');
    if (foreignPatientId) {
      const { error: captureSpoof } = await client2.rpc('start_image_capture', { p_patient_id: foreignPatientId, p_category: null, p_teeth: [] });
      check("account 2 cannot start waiting for X-rays for account 1's patient", !!captureSpoof, captureSpoof ? captureSpoof.message : 'call unexpectedly succeeded');
    }
    const { data: account1Inbox } = await client1.from('image_inbox').select('id').limit(1).maybeSingle();
    if (account1Inbox) {
      const { error: assignSpoof } = await client2.rpc('assign_inbox_image', { p_inbox_id: account1Inbox.id, p_patient_id: foreignPatientId });
      check("account 2 cannot assign account 1's unassigned X-ray", !!assignSpoof, assignSpoof ? assignSpoof.message : 'call unexpectedly succeeded');
      const { error: discardSpoof } = await client2.rpc('discard_inbox_image', { p_inbox_id: account1Inbox.id });
      check("account 2 cannot discard account 1's unassigned X-ray", !!discardSpoof, discardSpoof ? discardSpoof.message : 'call unexpectedly succeeded');
    }
  }

  // 4ag. Hand-written messages (078_patient_messages.sql) — account 2 can't
  // read account 1's messages or write one into account 1's practice. (The
  // send function itself isn't called with account 1's patient here: if it
  // were broken, a real SMS would go out — it reads the patient through the
  // caller's RLS, the same rule the read check below proves.)
  if (account1PracticeId) {
    const { data: leakedMessages } = await client2.from('patient_messages').select('id').eq('practice_id', account1PracticeId).limit(5);
    check("account 2 cannot read account 1's patient_messages", !leakedMessages || leakedMessages.length === 0, `${leakedMessages?.length ?? 0} row(s) visible`);
    if (foreignPatientId) {
      const { error: messageSpoof } = await client2.from('patient_messages').insert({
        practice_id: account1PracticeId,
        patient_id: foreignPatientId,
        channel: 'sms',
        address: '+38600000000',
        body: 'Verify',
        status: 'sent',
      });
      check("account 2 cannot write a message into account 1's practice", !!messageSpoof, messageSpoof ? messageSpoof.message : 'insert unexpectedly succeeded');
    }
  }

  // 4ah. Supplier article numbers (081_supplier_article_codes.sql) — account 2
  // can't read account 1's, write one into account 1's practice, or link its
  // own row to account 1's supplier / article.
  if (account1PracticeId) {
    const { data: leakedCodes } = await client2.from('supplier_article_codes').select('id').eq('practice_id', account1PracticeId).limit(5);
    check("account 2 cannot read account 1's supplier_article_codes", !leakedCodes || leakedCodes.length === 0, `${leakedCodes?.length ?? 0} row(s) visible`);
    const { data: account1Supplier } = await client1.from('suppliers').select('id').limit(1).maybeSingle();
    const { data: account1Article } = await client1.from('material_products').select('id').limit(1).maybeSingle();
    if (account1Supplier && account1Article) {
      const { error: codeSpoof } = await client2.from('supplier_article_codes').insert({
        practice_id: account1PracticeId,
        supplier_id: account1Supplier.id,
        supplier_code: 'VERIFY',
        article_id: account1Article.id,
      });
      check("account 2 cannot add a supplier article number in account 1's practice", !!codeSpoof, codeSpoof ? codeSpoof.message : 'insert unexpectedly succeeded');
      const { data: account2Practice } = await client2.from('practice_members').select('practice_id').limit(1).maybeSingle();
      const { error: linkSpoof } = await client2.from('supplier_article_codes').insert({
        practice_id: account2Practice?.practice_id,
        supplier_id: account1Supplier.id,
        supplier_code: 'VERIFY',
        article_id: account1Article.id,
      });
      check("account 2 cannot link its supplier article number to account 1's supplier / article", !!linkSpoof, linkSpoof ? linkSpoof.message : 'insert unexpectedly succeeded');
    }
  }

  // 4z. Sales (070_warehouse_sales.sql) — account 2 can't sell account 1's
  // article on its own invoice (that would move account 1's stock on issue),
  // and can't switch account 1's issuer to "no buyer name".
  if (account1PracticeId) {
    const { data: account2Practice } = await client2.from('practice_members').select('practice_id').limit(1).maybeSingle();
    const { data: account1Article } = await client1.from('material_products').select('id').limit(1).maybeSingle();
    const { data: ownDraft } = await client2
      .from('invoices')
      .insert({ practice_id: account2Practice?.practice_id, buyer: { name: 'Verify' } })
      .select('id')
      .single();
    if (ownDraft && account1Article) {
      const { error: saleSpoof } = await client2
        .from('invoice_lines')
        .insert({ invoice_id: ownDraft.id, article_id: account1Article.id, name: 'Spoof', quantity: 1, unit_price_eur: 1 });
      check("account 2 cannot put account 1's article on its invoice", !!saleSpoof, saleSpoof ? saleSpoof.message : 'insert unexpectedly succeeded');
    }
    if (ownDraft) await client2.from('invoices').delete().eq('id', ownDraft.id);
    const { data: account1Issuer } = await client1.from('issuers').select('id, anonymous_buyer').limit(1).maybeSingle();
    if (account1Issuer) {
      const { data: changed } = await client2
        .from('issuers')
        .update({ anonymous_buyer: !account1Issuer.anonymous_buyer })
        .eq('id', account1Issuer.id)
        .select('id');
      check("account 2 cannot change account 1's issuer (no buyer name)", !changed || changed.length === 0, `${changed?.length ?? 0} row(s) changed`);
    }
  }

  // 5. Account 2 can create its own patient, and account 1 still can't see it.
  // patients.practice_id has no auto-stamp trigger (it's the root table, no
  // parent row to derive it from) — the real app sets it explicitly via
  // usePracticeContext() (see usePatients.ts createPatient), so this test
  // must do the same lookup rather than omitting it.
  const { data: account2Membership, error: membershipError } = await client2
    .from('practice_members')
    .select('practice_id')
    .limit(1)
    .maybeSingle();
  check(
    'account 2 can resolve its own practice_id',
    !membershipError && !!account2Membership,
    membershipError?.message ?? (account2Membership ? account2Membership.practice_id : 'no practice_members row found')
  );

  const { data: newPatient, error: createError } = await client2
    .from('patients')
    .insert({
      practice_id: account2Membership?.practice_id,
      first_name: 'Verify',
      last_name: 'Tenant',
      dob: '2000-01-01',
      sex: 'F',
    })
    .select('id')
    .single();
  check('account 2 can create its own patient', !createError, createError?.message);

  if (newPatient) {
    const { data: account1SeesNew, error: account1SeesNewError } = await client1
      .from('patients')
      .select('id')
      .eq('id', newPatient.id);
    check(
      "account 1 cannot see account 2's new patient",
      !account1SeesNewError && (account1SeesNew?.length ?? 0) === 0,
      account1SeesNewError?.message ?? `returned ${account1SeesNew?.length ?? 0} rows`
    );

    // 6. Account 2 can create an appointment for its own patient (practice_id
    // auto-stamped by the trigger, no explicit value sent), and account 1
    // can't see it.
    const nowIso = new Date().toISOString();
    const inOneHourIso = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const { data: newAppointment, error: appointmentCreateError } = await client2
      .from('appointments')
      .insert({ patient_id: newPatient.id, starts_at: nowIso, ends_at: inOneHourIso })
      .select('id')
      .single();
    check('account 2 can create an appointment for its own patient', !appointmentCreateError, appointmentCreateError?.message);

    if (newAppointment) {
      const { data: account1SeesAppointment, error: account1SeesAppointmentError } = await client1
        .from('appointments')
        .select('id')
        .eq('id', newAppointment.id);
      check(
        "account 1 cannot see account 2's appointment",
        !account1SeesAppointmentError && (account1SeesAppointment?.length ?? 0) === 0,
        account1SeesAppointmentError?.message ?? `returned ${account1SeesAppointment?.length ?? 0} rows`
      );
    }

    // 7. Account 2 can create its own therapist (practice_id set
    // explicitly from its own resolved membership, same as patients
    // above), and account 1 can't see it.
    const { data: newTherapist, error: therapistCreateError } = await client2
      .from('therapists')
      .insert({ practice_id: account2Membership?.practice_id, name: 'Verify Therapist' })
      .select('id')
      .single();
    check('account 2 can create its own therapist', !therapistCreateError, therapistCreateError?.message);

    if (newTherapist) {
      const { data: account1SeesTherapist, error: account1SeesTherapistError } = await client1
        .from('therapists')
        .select('id')
        .eq('id', newTherapist.id);
      check(
        "account 1 cannot see account 2's therapist",
        !account1SeesTherapistError && (account1SeesTherapist?.length ?? 0) === 0,
        account1SeesTherapistError?.message ?? `returned ${account1SeesTherapist?.length ?? 0} rows`
      );

      // 7b. (046) Account 2's team member can't be linked to account 1's
      // login, and account 2's patient can't be assigned account 1's therapist.
      const { data: session1 } = await client1.auth.getSession();
      const account1UserId = session1.session?.user.id;
      if (account1UserId) {
        const { error: linkError } = await client2.from('therapists').update({ user_id: account1UserId }).eq('id', newTherapist.id);
        check("account 2 cannot link its team member to account 1's login", !!linkError, linkError ? linkError.message : 'update unexpectedly succeeded');
      }
      const { data: account1Therapists } = await client1.from('therapists').select('id').limit(1);
      if (newPatient && account1Therapists && account1Therapists.length > 0) {
        const { error: assignError } = await client2
          .from('patients')
          .update({ assigned_therapist_id: account1Therapists[0].id })
          .eq('id', newPatient.id);
        check("account 2 cannot assign account 1's therapist to its patient", !!assignError, assignError ? assignError.message : 'update unexpectedly succeeded');
      }
    }
  }

  // 4aj. Lab orders (090_lab_orders.sql) — labs, orders and everything on an
  // order stay inside the practice (and, once sent, its lab). Account 2
  // makes its own lab + draft order; account 1 must not see or act on it, and
  // account 2 can't add a lab or an order to account 1's practice.
  let verifyOrderId = null;
  if (account1PracticeId) {
    const { error: foreignLabError } = await client2
      .from('labs')
      .insert({ practice_id: account1PracticeId, name: 'Spoofed lab' });
    check("account 2 cannot add a lab to account 1's practice", !!foreignLabError, foreignLabError ? foreignLabError.message : 'insert unexpectedly succeeded');
  }
  if (foreignPatientId) {
    const { data: anyLab } = await client2.from('labs').select('id').limit(1).maybeSingle();
    const { error: foreignOrderError } = await client2.rpc('create_lab_order', {
      p_patient_id: foreignPatientId,
      p_lab_id: anyLab?.id ?? '00000000-0000-0000-0000-000000000000',
    });
    check("account 2 cannot create a lab order for account 1's patient", !!foreignOrderError, foreignOrderError ? foreignOrderError.message : 'rpc unexpectedly succeeded');
  }
  if (newPatient && account2Membership) {
    let { data: verifyLab } = await client2.from('labs').select('id').eq('name', 'Verify Lab').limit(1).maybeSingle();
    if (!verifyLab) {
      const created = await client2
        .from('labs')
        .insert({ practice_id: account2Membership.practice_id, name: 'Verify Lab' })
        .select('id')
        .single();
      verifyLab = created.data;
      check('account 2 can add its own lab', !created.error, created.error?.message);
    }
    if (verifyLab) {
      const { error: linkSpoofError } = await client2
        .from('labs')
        .update({ lab_practice_id: account1PracticeId })
        .eq('id', verifyLab.id);
      check('account 2 cannot link its lab to another tenant by hand', !!linkSpoofError, linkSpoofError ? linkSpoofError.message : 'update unexpectedly succeeded');

      const { data: orderId, error: orderError } = await client2.rpc('create_lab_order', {
        p_patient_id: newPatient.id,
        p_lab_id: verifyLab.id,
      });
      check('account 2 can create a lab order for its own patient', !orderError, orderError?.message);
      verifyOrderId = orderId ?? null;
    }
  }
  if (verifyOrderId) {
    const { data: o1 } = await client1.from('lab_orders').select('id').eq('id', verifyOrderId);
    check("account 1 cannot see account 2's lab order", (o1?.length ?? 0) === 0, `returned ${o1?.length ?? 0} rows`);
    const { data: p1 } = await client1.from('lab_order_patients').select('order_id').eq('order_id', verifyOrderId);
    check("account 1 cannot see which patient account 2's order is for", (p1?.length ?? 0) === 0, `returned ${p1?.length ?? 0} rows`);
    const { error: itemError } = await client1
      .from('lab_order_items')
      .insert({ order_id: verifyOrderId, practice_id: account1PracticeId, description: 'Spoofed' });
    check("account 1 cannot add a line to account 2's order", !!itemError, itemError ? itemError.message : 'insert unexpectedly succeeded');
    const { error: fileError } = await client1
      .from('lab_order_files')
      .insert({ order_id: verifyOrderId, practice_id: account1PracticeId, side: 'clinic', name: 'x', storage_path: `${verifyOrderId}/x.pdf` });
    check("account 1 cannot attach a file to account 2's order", !!fileError, fileError ? fileError.message : 'insert unexpectedly succeeded');
    const { error: upError } = await client1.storage
      .from('lab-orders')
      .upload(`${verifyOrderId}/spoof.txt`, new Blob(['x'], { type: 'text/plain' }));
    check("account 1 cannot upload into account 2's order folder", !!upError, upError ? upError.message : 'upload unexpectedly succeeded');
    const { error: msgError } = await client1.rpc('add_lab_order_message', { p_order_id: verifyOrderId, p_body: 'Spoofed' });
    check("account 1 cannot write a message on account 2's order", !!msgError, msgError ? msgError.message : 'rpc unexpectedly succeeded');
    const { error: cancelError } = await client1.rpc('cancel_lab_order', { p_order_id: verifyOrderId, p_reason: 'x' });
    check("account 1 cannot cancel account 2's order", !!cancelError, cancelError ? cancelError.message : 'rpc unexpectedly succeeded');
    const { error: sendError } = await client1.rpc('send_lab_order', { p_order_id: verifyOrderId });
    check("account 1 cannot send account 2's order", !!sendError, sendError ? sendError.message : 'rpc unexpectedly succeeded');
    const { error: completeError } = await client2.rpc('complete_lab_order', {
      p_order_id: verifyOrderId,
      p_statement_id: '00000000-0000-0000-0000-000000000000',
    });
    check('a signed-in user cannot complete an order (service role only)', !!completeError, completeError ? completeError.message : 'rpc unexpectedly succeeded');
    const { error: directError } = await client2.from('lab_orders').update({ status: 'completed' }).eq('id', verifyOrderId);
    check('account 2 cannot set an order status by hand', !!directError, directError ? directError.message : 'update unexpectedly succeeded');
    const { error: readError } = await client1.rpc('mark_lab_order_read', { p_order_id: verifyOrderId });
    check("account 1 cannot mark account 2's order as read (091)", !!readError, readError ? readError.message : 'rpc unexpectedly succeeded');
    // The draft goes (lines and the patient link cascade).
    await client2.from('lab_orders').delete().eq('id', verifyOrderId);
  }
  {
    const { data: s2 } = await client2.from('lab_statements').select('id').limit(5);
    check("account 2 reads no lab statements (it has no orders at a lab)", (s2?.length ?? 0) === 0, `returned ${s2?.length ?? 0} rows`);
  }

  // 4al. Signing in the app (094) — signing attempts are written only by the
  // Edge Functions and read only by the lab; lab-sign needs the one-time token.
  {
    const { data: r1 } = await client1.from('lab_sign_requests').select('id').limit(5);
    check('account 1 reads no signing attempts (it is not a lab)', (r1?.length ?? 0) === 0, `returned ${r1?.length ?? 0} rows`);
    const { error: insError } = await client2.from('lab_sign_requests').insert({
      statement_id: '00000000-0000-0000-0000-000000000000',
      order_id: '00000000-0000-0000-0000-000000000000',
      lab_practice_id: account1PracticeId ?? '00000000-0000-0000-0000-000000000000',
      token_hash: 'x',
    });
    check('a browser cannot write a signing attempt', !!insError, insError ? insError.message : 'insert unexpectedly succeeded');
    const { error: signError } = await client2.functions.invoke('lab-sign', {
      body: { action: 'info', requestId: crypto.randomUUID(), token: 'a'.repeat(43) },
    });
    check('lab-sign refuses a request without its token', !!signError, signError ? 'refused' : 'answered without a valid token');
  }

  // 4an. Google Calendar sync (096) — the event records stay inside the
  // practice and only the function writes them; another practice's team
  // member can't be connected; the sync actions are for the database only.
  {
    const { data: ev1 } = await client1.from('appointment_google_events').select('appointment_id').limit(1).maybeSingle();
    if (ev1) {
      const { data: evSeen } = await client2.from('appointment_google_events').select('appointment_id').eq('appointment_id', ev1.appointment_id);
      check("account 2 reads none of account 1's Google events", (evSeen?.length ?? 0) === 0, `returned ${evSeen?.length ?? 0} rows`);
    }
    const { error: evInsertError } = await client2.from('appointment_google_events').insert({
      appointment_id: crypto.randomUUID(),
      practice_id: account1PracticeId ?? '00000000-0000-0000-0000-000000000000',
      calendar_id: 'x@group.calendar.google.com',
      event_id: 'x',
    });
    check('a browser cannot write a Google event record', !!evInsertError, evInsertError ? evInsertError.message : 'insert unexpectedly succeeded');
    const { data: t1 } = await client1.from('therapists').select('id').limit(1).maybeSingle();
    if (t1) {
      const { error: connectError } = await client2.functions.invoke('google-calendar-sync', {
        body: { action: 'connect', therapistId: t1.id, calendarId: 'spoof@group.calendar.google.com' },
      });
      check("account 2 cannot connect a calendar for account 1's team member", !!connectError, connectError ? 'refused' : 'request unexpectedly succeeded');
    }
    const { error: syncError } = await client2.functions.invoke('google-calendar-sync', {
      body: { action: 'retry' },
    });
    check('a signed-in user cannot run the sync jobs (database only)', !!syncError, syncError ? 'refused' : 'request unexpectedly succeeded');
  }

  // 4ao. Reports (097) — commission rates stay inside the practice (owners
  // only); an invoice can't be credited to another practice's team member.
  {
    const { data: t1 } = await client1.from('therapists').select('id').limit(1).maybeSingle();
    if (t1 && account1PracticeId) {
      const { error: rateError } = await client2
        .from('therapist_commissions')
        .insert({ therapist_id: t1.id, practice_id: account1PracticeId, percent: 50 });
      check("account 2 cannot set a commission for account 1's team member", !!rateError, rateError ? rateError.message : 'insert unexpectedly succeeded');
      const { data: rateSeen } = await client2.from('therapist_commissions').select('therapist_id').eq('therapist_id', t1.id);
      check("account 2 reads none of account 1's commission rates", (rateSeen?.length ?? 0) === 0, `returned ${rateSeen?.length ?? 0} rows`);
      const { data: inv2 } = await client2.from('invoices').select('id').limit(1).maybeSingle();
      if (inv2) {
        const { error: invError } = await client2.from('invoices').update({ therapist_id: t1.id }).eq('id', inv2.id);
        check("account 2 cannot credit its invoice to account 1's team member", !!invError, invError ? invError.message : 'update unexpectedly succeeded');
      }
    }
  }

  // 4ap. Patient import (098) — import_patients() always writes into the
  // caller's own practice, and an import sends no SMS consent request.
  {
    const marker = `Uvoz${Date.now()}`;
    const { data: imported, error: importError } = await client2.rpc('import_patients', {
      p_rows: [{ first_name: 'Test', last_name: marker, dob: '1980-01-01', phone: '+38640000001' }],
      p_request_sms_consent: false,
    });
    check('account 2 can import a patient into its own practice', !importError && imported === 1, importError ? importError.message : `returned ${imported}`);
    const { data: seen1 } = await client1.from('patients').select('id').eq('last_name', marker);
    check("account 1 doesn't see account 2's imported patient", (seen1?.length ?? 0) === 0, `returned ${seen1?.length ?? 0} rows`);
    const { data: mine } = await client2.from('patients').select('id, sms_consent_status, source').eq('last_name', marker).maybeSingle();
    check('an import sends no SMS consent request', mine?.sms_consent_status === 'unknown' && mine?.source === 'import', `status ${mine?.sms_consent_status}, source ${mine?.source}`);
    if (mine) await client2.from('patients').delete().eq('id', mine.id);
  }

  // 4aq. Appointment import (099) — only for the caller's own patients and
  // team; another practice's patient is refused.
  {
    const start = new Date(Date.now() + 30 * 86_400_000);
    start.setMinutes(0, 0, 0);
    const end = new Date(start.getTime() + 30 * 60_000);
    if (foreignPatientId) {
      const { error: foreignError } = await client2.rpc('import_appointments', {
        p_rows: [{ patient_id: foreignPatientId, starts_at: start.toISOString(), ends_at: end.toISOString() }],
      });
      check("account 2 cannot import an appointment for account 1's patient", !!foreignError, foreignError ? foreignError.message : 'rpc unexpectedly succeeded');
    }
    const marker = `Termin${Date.now()}`;
    await client2.rpc('import_patients', { p_rows: [{ first_name: 'Test', last_name: marker }], p_request_sms_consent: false });
    const { data: own } = await client2.from('patients').select('id').eq('last_name', marker).maybeSingle();
    if (own) {
      const { data: n, error: ownError } = await client2.rpc('import_appointments', {
        p_rows: [{ patient_id: own.id, starts_at: start.toISOString(), ends_at: end.toISOString(), service: 'Test' }],
      });
      check('account 2 can import an appointment for its own patient', !ownError && n === 1, ownError ? ownError.message : `returned ${n}`);
      const { data: seen } = await client1.from('appointments').select('id').eq('patient_id', own.id);
      check("account 1 doesn't see account 2's imported appointment", (seen?.length ?? 0) === 0, `returned ${seen?.length ?? 0} rows`);
      await client2.from('patients').delete().eq('id', own.id); // the appointment goes with it
    }
  }

  // 4ar. SMS templates (100) — another practice's SMS text / on-off can't be
  // written or read.
  if (account1PracticeId) {
    const { error: foreignSmsError } = await client2
      .from('sms_templates')
      .insert({ practice_id: account1PracticeId, template_key: 'sms_consent', enabled: false });
    check(
      "account 2 cannot switch off account 1's consent SMS",
      !!foreignSmsError,
      foreignSmsError ? foreignSmsError.message : 'insert unexpectedly succeeded'
    );
    const { data: leakedSms } = await client2.from('sms_templates').select('id').eq('practice_id', account1PracticeId);
    check("account 2 can't read account 1's SMS templates", (leakedSms?.length ?? 0) === 0, `returned ${leakedSms?.length ?? 0} rows`);
  }

  // 4as. No-show invoice item (104) — a practice can't remember another
  // practice's Cenik item as its no-show service.
  {
    const { data: acc1Service } = await client1.from('services').select('id').limit(1).maybeSingle();
    const { data: acc2Member } = await client2.from('practice_members').select('practice_id').limit(1).maybeSingle();
    if (acc1Service && acc2Member) {
      const { error: noShowSpoofError } = await client2
        .from('practice_settings')
        .upsert({ practice_id: acc2Member.practice_id, no_show_service_id: acc1Service.id });
      check(
        "account 2 can't use account 1's Cenik item as its no-show service",
        !!noShowSpoofError,
        noShowSpoofError ? noShowSpoofError.message : 'upsert unexpectedly succeeded'
      );
    }
  }

  // 4ak. A LAB's account (090) — only when LAB_EMAIL / LAB_PASSWORD are given
  // (a lab invited from Nastavitve → Laboratoriji). It sees nothing of any
  // practice: no patients, visits, appointments, invoices, images, labs list,
  // patient links of orders, drafts; it can't create orders or labs.
  if (process.env.LAB_EMAIL && process.env.LAB_PASSWORD) {
    const labClient = freshClient();
    const { error: labSignInError } = await labClient.auth.signInWithPassword({
      email: process.env.LAB_EMAIL,
      password: process.env.LAB_PASSWORD,
    });
    check('sign in as the lab account', !labSignInError, labSignInError?.message);
    if (!labSignInError) {
      for (const table of ['patients', 'visits', 'tooth_records', 'appointments', 'invoices', 'patient_images', 'labs', 'lab_order_patients', 'therapists']) {
        const { data } = await labClient.from(table).select('*').limit(5);
        check(`the lab sees no ${table}`, (data?.length ?? 0) === 0, `returned ${data?.length ?? 0} rows`);
      }
      const { data: drafts } = await labClient.from('lab_orders').select('id').eq('status', 'draft');
      check('the lab sees no draft orders', (drafts?.length ?? 0) === 0, `returned ${drafts?.length ?? 0} rows`);
      if (foreignPatientId) {
        const { error: labOrderError } = await labClient.rpc('create_lab_order', {
          p_patient_id: foreignPatientId,
          p_lab_id: '00000000-0000-0000-0000-000000000000',
        });
        check('the lab cannot create an order', !!labOrderError, labOrderError ? labOrderError.message : 'rpc unexpectedly succeeded');
      }
      const { data: labMembership } = await labClient.from('practice_members').select('practice_id').limit(1).maybeSingle();
      const { error: labLabError } = await labClient.from('labs').insert({ practice_id: labMembership?.practice_id, name: 'Spoofed' });
      check('the lab cannot add a lab to a practice list', !!labLabError, labLabError ? labLabError.message : 'insert unexpectedly succeeded');
      if (account1PracticeId) {
        const { error: labSettingsError } = await labClient
          .from('lab_settings')
          .upsert({ practice_id: account1PracticeId, legal_name: 'Spoofed' });
        check("the lab cannot write lab settings for another tenant", !!labSettingsError, labSettingsError ? labSettingsError.message : 'upsert unexpectedly succeeded');
      }
      await labClient.auth.signOut();
    }
  }

  // Cleanup: remove the test rows in account 2's throwaway practice,
  // so repeated runs don't pile up test rows (the appointment goes with the
  // patient — on delete cascade).
  // RLS limits client2 to its own practice, so this also clears leftovers of
  // earlier runs and can never touch account 1's data.
  await client2.from('patients').delete().eq('first_name', 'Verify').eq('last_name', 'Tenant');
  await client2.from('therapists').delete().eq('name', 'Verify Therapist');

  await client1.auth.signOut();
  await client2.auth.signOut();

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Script error:', err);
  process.exit(1);
});
