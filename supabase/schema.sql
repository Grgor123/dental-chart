-- Dental Practice Management App — Phase 1 schema
-- Paste this whole file into the Supabase SQL Editor (Project → SQL Editor →
-- New query) and click Run. Safe to run once on a fresh project — this
-- already includes everything from migrations 001-016 baked in directly
-- (gum margin, bleeding surfaces, dental post, endo, visit lifecycle,
-- bridge grouping, restricting sex to M/F, patient contact fields, split
-- address fields, patient care fields, the multi-tenancy foundation:
-- practices/practice_members + practice_id on every table + real
-- per-practice RLS, a native appointments table, practice-scoped
-- therapists, SMS reminders/consent via Lertify, and email
-- notifications/opt-out via Amazon SES), so a brand-new
-- project only needs this ONE file, not this file plus sixteen migrations
-- run afterward in order. The migrations/
-- folder stays as-is for a project
-- that already has an OLDER version of these tables and needs to catch up
-- incrementally instead.
-- Source of truth: CLAUDE.md "Supabase Schema" section — keep both in sync.
--
-- NOTE: this fresh-project version has no existing data to backfill, so it
-- skips migration 011's backfill/not-null-afterward dance and just creates
-- practice_id as `not null` directly. It also has no "existing accounts to
-- link" step — the very first user to sign up (or be added via the
-- Supabase dashboard) gets their own practice via the same
-- handle_new_user_practice() trigger every later signup uses.

-- Practices (multi-tenancy) ------------------------------------------------
create table practices (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  -- Email notifications (see CLAUDE.md's "Email notifications" section /
  -- migrations/016_add_email_notifications.sql): contact_email is the
  -- Reply-To on outgoing email (falls back to the shared platform sending
  -- address if null). email_sending_mode starts 'platform_default' (zero
  -- setup, the shared verified domain) for every practice; 'custom_domain'
  -- is opt-in, provisioned by hand via scripts/provision-practice-domain.mjs
  -- (no in-app self-service flow yet — see that script's own header).
  contact_email text,
  email_sending_mode text not null default 'platform_default'
    check (email_sending_mode in ('platform_default','custom_domain')),
  custom_domain text,
  custom_domain_sender_local_part text not null default 'obvestila',
  custom_domain_verified boolean not null default false,
  custom_domain_dkim_tokens jsonb,  -- the 3 DKIM CNAME records SES returned, so DNS instructions can be regenerated from the DB alone
  custom_domain_requested_at timestamptz,
  custom_domain_verified_at timestamptz,
  created_at timestamptz not null default now()
);

-- Composite PK (not unique(user_id)) so a user could belong to more than
-- one practice later at zero schema cost — not meaningful today
-- (current_practice_id() below picks one via LIMIT 1), but the
-- invite/multi-practice-switcher UI that would make it meaningful doesn't
-- exist yet.
create table practice_members (
  practice_id uuid not null references practices(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'owner' check (role in ('owner','staff')),
  created_at timestamptz not null default now(),
  primary key (practice_id, user_id)
);
create index practice_members_user_id_idx on practice_members(user_id);

-- SECURITY DEFINER so it reads practice_members without re-triggering that
-- table's own RLS, and so it's safely callable from inside every other
-- table's RLS policy without cross-table RLS re-evaluation. search_path
-- pinned to close the classic SECURITY DEFINER search-path-hijack
-- privilege-escalation vector.
create or replace function current_practice_id()
returns uuid
language sql stable security definer set search_path = public, pg_temp
as $$
  select practice_id from practice_members
  where user_id = auth.uid() limit 1
$$;
revoke all on function current_practice_id() from public;
grant execute on function current_practice_id() to authenticated;

-- Auto-provisioning: fires on every new auth.users row (self-serve signup
-- later, or Supabase dashboard "Add user" today) — atomic with account
-- creation, so a new login can never end up with no practice at all.
create or replace function handle_new_user_practice()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  new_practice_id uuid;
  practice_name text;
begin
  practice_name := coalesce(nullif(trim(new.raw_user_meta_data->>'practice_name'), ''), 'New practice');
  practice_name := left(practice_name, 200);
  insert into practices (name) values (practice_name) returning id into new_practice_id;
  insert into practice_members (practice_id, user_id, role) values (new_practice_id, new.id, 'owner');
  perform seed_default_service_categories(new_practice_id);  -- starter price-list categories — see 020_add_price_list.sql
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_provision_practice on auth.users;
create trigger on_auth_user_created_provision_practice
  after insert on auth.users
  for each row execute function handle_new_user_practice();

-- Patients
create table patients (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),
  first_name text not null,
  last_name text not null,
  dob date not null,
  sex text check (sex in ('M','F')),  -- only two options offered, per Monika's explicit request — see migrations/007_restrict_sex_to_mf.sql for a project that already has the older 'other' value allowed
  phone text,
  email text,
  address text,        -- street + house number only — see postal_code/city below for the rest, per Monika's explicit request to split these
  postal_code text,
  city text,
  health_card_number text,  -- št. zdravstvene kartice (ZZZS) — captured for future use, not read anywhere in the app yet (eZdravje/ZZZS integration is a later phase — see CLAUDE.md's "Out of Scope for Phase 1")
  assigned_dentist text,          -- Izbran terapevt — plain editable text, not hardcoded (single-dentist assumption doesn't hold once other practices sign up)
  internal_record_number text,    -- Št. interne evidence — this practice's own internal patient record number
  diagnoses text[] default '{}',
  -- SMS reminders (see "Native scheduling calendar" / SMS section of
  -- CLAUDE.md) — a double opt-in: 'pending' the moment a phone number is
  -- set (request_sms_consent_on_phone_change_trigger below sends the
  -- one-button opt-in SMS), 'granted' only once that link is actually
  -- clicked. Appointment reminders never send to anyone but 'granted'.
  sms_consent_status text not null default 'unknown'
    check (sms_consent_status in ('unknown','pending','granted','declined')),
  sms_consent_requested_at timestamptz,
  sms_consent_responded_at timestamptz,
  -- Email notifications (see CLAUDE.md's "Email notifications" section) —
  -- a lighter-touch, opt-out model rather than SMS's double opt-in: an
  -- email on file is treated as implied consent, so this starts false
  -- (subscribed) with no separate request/grant step.
  -- email_unsubscribe_token is one persistent token per patient (not
  -- per-message like SMS's tokens), created lazily the first time an email
  -- actually goes out to them.
  email_opt_out boolean not null default false,
  email_opt_out_at timestamptz,
  email_unsubscribe_token text unique,
  email_bounced boolean not null default false,  -- hard-bounced address (migration 017) — shows "Preveri email naslov"; auto-cleared when email changes, see trigger below
  created_at timestamptz default now()
);
create index patients_practice_id_idx on patients(practice_id);

-- Visits
create table visits (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from the parent patient row, see set_visit_practice_id() below — application code never sets this directly
  patient_id uuid references patients(id) on delete cascade,
  date date not null,
  notes text,
  created_at timestamptz default now(),
  closed_at timestamptz  -- null = still open (dentist may still be actively working in it — see CLAUDE.md's "Visit lifecycle"); set once, never un-set
);
create index visits_practice_id_idx on visits(practice_id);

-- Tooth records per visit — ONE ROW PER TOOTH PER VISIT, not one shared row
-- per tooth overall. See CLAUDE.md's "Visit lifecycle" section: this is
-- what gives per-tooth chronological history for free (every row for one
-- tooth_id, ordered by its visit's date, IS that tooth's history) with no
-- separate event-log table. While a visit is open, the app upserts THIS
-- SAME row on every autosave flush (on the unique constraint below) rather
-- than inserting a new one each time; once the visit closes, its rows are
-- never written to again.
create table tooth_records (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from the parent visit row, see set_tooth_record_practice_id() below — application code never sets this directly
  visit_id uuid references visits(id) on delete cascade,
  tooth_id text not null,           -- FDI: '11', '36', etc.
  surfaces jsonb not null default '{}',
  pockets_buccal int[] default '{0,0,0}',
  pockets_lingual int[] default '{0,0,0}',
  gum_margin_buccal int[] default '{0,0,0}',   -- signed mm from CEJ; negative = recession
  gum_margin_lingual int[] default '{0,0,0}',
  bleeding_buccal boolean[] default '{false,false,false}',   -- bleeding on probing (BOP)
  bleeding_lingual boolean[] default '{false,false,false}',
  furcation smallint default 0,
  mobility smallint default 0,
  endo text check (endo in ('planned','done','existing')),  -- endodontsko zdravljenje (kanal) — see ToothData.endo / EndoStage — supersedes the older unused `canal boolean` column
  post boolean default false,       -- zobni zatiček — see ToothData.post
  bridge_group_id text,             -- which explicit bridge this tooth belongs to, if any — see CLAUDE.md's "Bridge display" (bridgeGroupByFdi); not a foreign key, the id itself has no meaning beyond "these rows share the same value"
  notes text,
  created_at timestamptz default now()
);
create index tooth_records_practice_id_idx on tooth_records(practice_id);

-- Unique INDEX (not an inline `unique` column constraint) so this stays
-- consistent with migration 005_add_visit_lifecycle.sql's own `create
-- unique index if not exists` — see that file's comment for why.
create unique index if not exists tooth_records_visit_tooth_unique
  on tooth_records (visit_id, tooth_id);

-- Treatment plan entries
create table treatment_entries (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from the parent visit row, see set_treatment_entry_practice_id() below — application code never sets this directly
  visit_id uuid references visits(id) on delete cascade,
  tooth_id text not null,
  surfaces text[],
  procedure text not null,
  price_eur numeric(8,2),
  status text check (status in ('planned','completed')) default 'planned',
  completed_date date,
  created_at timestamptz default now()
);
create index treatment_entries_practice_id_idx on treatment_entries(practice_id);

-- Appointments (native scheduling calendar) — status set is deliberately
-- narrower than an earlier UI mock's, which included states only an
-- automated online-booking/SMS flow could ever set; this covers what a
-- staff member actually does by hand.
create table appointments (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from the parent patient row, see set_appointment_practice_id() below — application code never sets this directly
  patient_id uuid not null references patients(id) on delete cascade,
  starts_at timestamptz not null,
  ends_at timestamptz not null check (ends_at > starts_at),
  status text not null default 'scheduled'
    check (status in ('scheduled','sent','confirmed','completed','cancelled','no_show')),
  service text,  -- "Predvidena storitev" — free text; no services catalog exists yet
  notes text,
  created_at timestamptz not null default now()
);
create index appointments_practice_id_idx on appointments(practice_id);
create index appointments_patient_id_idx on appointments(patient_id);
create index appointments_starts_at_idx on appointments(starts_at);

-- Terapevti (therapists) — practice-scoped calendar resources. Like
-- patients, a therapist has no parent row to derive practice_id from, so
-- the client sets it explicitly on insert rather than an auto-stamp
-- trigger deriving it.
create table therapists (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),
  name text not null,
  color text not null default '#2e6e62',  -- hex, used for the therapist's column header + their appointment chips
  created_at timestamptz not null default now()
);
create index therapists_practice_id_idx on therapists(practice_id);

alter table appointments add column therapist_id uuid references therapists(id) on delete set null;
create index appointments_therapist_id_idx on appointments(therapist_id);

-- SMS consent audit trail (patient_sms_consents) and appointment reminders
-- (appointment_reminders) — see supabase/migrations/015_add_sms_reminders.sql
-- and CLAUDE.md's SMS section for the full design (sent via Lertify, same
-- account as the sibling "dental calendar" booking-widget project).
create table patient_sms_consents (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from the parent patient row
  patient_id uuid not null references patients(id) on delete cascade,
  consent_token text not null unique,
  consent_text text not null,  -- exact wording shown on the confirmation page
  requested_at timestamptz not null default now(),
  granted_at timestamptz
);
create index patient_sms_consents_patient_id_idx on patient_sms_consents(patient_id);

create table appointment_reminders (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from the parent appointment row
  appointment_id uuid not null references appointments(id) on delete cascade,
  patient_phone text not null,  -- E.164, copied at send time
  sent_at timestamptz not null default now(),
  lertify_message_id text,
  confirm_token text not null unique,
  status text not null default 'pending' check (status in ('pending','confirmed','declined')),
  replied_at timestamptz,
  delivery_status text check (delivery_status in ('SENT','DELIVERED','FAILED','REJECTED','UNKNOWN','CANCELLED'))
);
create unique index appointment_reminders_appointment_id_idx on appointment_reminders(appointment_id);

-- Email audit log — see supabase/migrations/016_add_email_notifications.sql
-- and CLAUDE.md's "Email notifications" section (sent via Amazon SES).
-- Generic on purpose (email_type, not a dedicated table per email type) so
-- a future email type needs only a new email_type value, not a new table.
create table email_log (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from appointment_id (falling back to patient_id)
  patient_id uuid references patients(id) on delete cascade,
  appointment_id uuid references appointments(id) on delete cascade,
  email_type text not null check (email_type in (
    'appointment_confirmation','appointment_reminder','appointment_cancelled',
    'appointment_rescheduled','post_visit','recall','health_questionnaire'
  )),
  recipient_email text not null,
  subject text not null,
  status text not null default 'sent' check (status in ('sent','delivered','bounced','complained','failed')),
  provider_message_id text,
  sender_domain text not null,  -- the shared platform domain, or a practice's own verified custom domain
  error_message text,
  sent_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- A confirmation and a reminder for the same appointment coexist (different
-- email_type); each type sends at most once per appointment — except
-- 'appointment_rescheduled', since an appointment can move more than once
-- (recall is keyed to the patient's last completed appointment, so it's once
-- per last visit).
create unique index email_log_appointment_id_email_type_idx
  on email_log(appointment_id, email_type)
  where appointment_id is not null and email_type <> 'appointment_rescheduled';
create index email_log_patient_id_idx on email_log(patient_id);
create index email_log_practice_id_idx on email_log(practice_id);

-- Per-practice email template OVERRIDES — see
-- supabase/migrations/019_add_email_templates.sql. Platform defaults live in
-- code (supabase/functions/_shared/email/templateDefs.ts); a null column or
-- no row at all means "use the default". Like patients/therapists, no parent
-- row to derive practice_id from, so the client sets it on insert.
create table email_templates (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),
  template_key text not null check (template_key in (
    'appointment_confirmation','appointment_reminder','appointment_cancelled',
    'appointment_rescheduled','post_visit','recall','health_questionnaire'
  )),
  subject text,
  heading text,
  body text,
  enabled boolean not null default true,
  -- reminder = days before, post_visit = hours after, recall = months; null = default
  timing_value integer check (timing_value is null or timing_value between 0 and 60),
  -- Europe/Ljubljana hour of day (reminder/recall only); null = default
  send_hour smallint check (send_hour is null or send_hour between 0 and 23),
  updated_at timestamptz not null default now(),
  unique (practice_id, template_key)
);

-- Health questionnaires (vprašalnik o zdravju) — see
-- supabase/migrations/021_add_health_questionnaires.sql. One row per
-- questionnaire sent; answers filled in once the patient submits. The
-- questions themselves live in code (supabase/functions/_shared/questionnaire.ts).
create table health_questionnaires (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),  -- auto-stamped from patient_id
  patient_id uuid not null references patients(id) on delete cascade,
  appointment_id uuid references appointments(id) on delete set null,  -- null for a manual send
  token text not null unique,
  sent_at timestamptz not null default now(),
  expires_at timestamptz not null,
  submitted_at timestamptz,
  language text check (language in ('sl','en')),
  form_version smallint,
  answers jsonb,
  signature_name text,
  submitted_contact jsonb,      -- as the patient submitted it; staff apply differences by hand
  contact_applied_at timestamptz,
  reviewed_at timestamptz,      -- "Pregledano" (the paper form's "Inspected by")
  reviewed_by text,
  marketing_consent boolean,    -- the optional marketing checkbox, as submitted
  marketing_consent_text text,  -- the exact wording shown
  created_at timestamptz not null default now()
);
create index health_questionnaires_practice_id_idx on health_questionnaires(practice_id);
create index health_questionnaires_patient_id_idx on health_questionnaires(patient_id, sent_at desc);

create or replace function set_health_questionnaire_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select practice_id into new.practice_id from patients where id = new.patient_id;
  if new.practice_id is null then raise exception 'cannot resolve practice_id for patient %', new.patient_id; end if;
  return new;
end;
$$;
create trigger set_health_questionnaire_practice_id_trigger
  before insert or update of patient_id on health_questionnaires
  for each row execute function set_health_questionnaire_practice_id();

-- Price list (Nastavitve → Cenik) — see supabase/migrations/020_add_price_list.sql.
-- Root tables like therapists: the client sets practice_id on insert.
create table service_categories (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),
  name text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  unique (practice_id, name)
);
create index service_categories_practice_id_idx on service_categories(practice_id);

create table services (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references practices(id),
  category_id uuid references service_categories(id) on delete restrict,  -- a category that still has services can't be deleted
  code text,  -- šifra
  name text not null,
  description text,
  price_eur numeric(10,2) not null check (price_eur >= 0),
  vat_rate numeric(4,1) not null default 0 check (vat_rate between 0 and 100),  -- percent; 0 = exempt (health services generally are in Slovenia)
  is_active boolean not null default true,  -- archive, never hard-delete: invoices will reference services
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index services_practice_code_idx
  on services(practice_id, lower(code)) where code is not null and code <> '';
create index services_practice_id_idx on services(practice_id);
create index services_category_id_idx on services(category_id);

-- A service may only point at a category of the SAME practice.
create or replace function check_service_category_practice()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.category_id is not null and not exists (
    select 1 from service_categories c
    where c.id = new.category_id and c.practice_id = new.practice_id
  ) then
    raise exception 'category does not belong to this practice';
  end if;
  return new;
end;
$$;
create trigger check_service_category_practice_trigger
  before insert or update of category_id, practice_id on services
  for each row execute function check_service_category_practice();

-- Starter categories every practice gets (called by handle_new_user_practice()
-- above); only seeds a practice that has none.
create or replace function seed_default_service_categories(p_practice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from service_categories where practice_id = p_practice_id) then
    return;
  end if;
  insert into service_categories (practice_id, name, sort_order) values
    (p_practice_id, 'Preventiva', 10),
    (p_practice_id, 'Diagnostika in RTG', 20),
    (p_practice_id, 'Restavrativa', 30),
    (p_practice_id, 'Endodontija', 40),
    (p_practice_id, 'Parodontologija', 50),
    (p_practice_id, 'Kirurgija', 60),
    (p_practice_id, 'Implantologija', 70),
    (p_practice_id, 'Protetika', 80),
    (p_practice_id, 'Ortodontija', 90);
end;
$$;

-- Auto-stamp triggers: derive practice_id from the parent row, so
-- useOpenVisit.ts / useVisit.ts never need to know practice_id exists at
-- all, and any client-supplied value is always overwritten by the real one
-- computed here (a buggy or malicious client can't smuggle a row into
-- another practice by attaching a fabricated practice_id).
create or replace function set_visit_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select practice_id into new.practice_id from patients where id = new.patient_id;
  if new.practice_id is null then raise exception 'cannot resolve practice_id for patient %', new.patient_id; end if;
  return new;
end;
$$;
create trigger set_visit_practice_id_trigger
  before insert or update of patient_id on visits
  for each row execute function set_visit_practice_id();

create or replace function set_tooth_record_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select practice_id into new.practice_id from visits where id = new.visit_id;
  if new.practice_id is null then raise exception 'cannot resolve practice_id for visit %', new.visit_id; end if;
  return new;
end;
$$;
create trigger set_tooth_record_practice_id_trigger
  before insert or update of visit_id on tooth_records
  for each row execute function set_tooth_record_practice_id();

create or replace function set_treatment_entry_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select practice_id into new.practice_id from visits where id = new.visit_id;
  if new.practice_id is null then raise exception 'cannot resolve practice_id for visit %', new.visit_id; end if;
  return new;
end;
$$;
create trigger set_treatment_entry_practice_id_trigger
  before insert or update of visit_id on treatment_entries
  for each row execute function set_treatment_entry_practice_id();

create or replace function set_appointment_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select practice_id into new.practice_id from patients where id = new.patient_id;
  if new.practice_id is null then raise exception 'cannot resolve practice_id for patient %', new.patient_id; end if;
  return new;
end;
$$;
create trigger set_appointment_practice_id_trigger
  before insert or update of patient_id on appointments
  for each row execute function set_appointment_practice_id();

create or replace function set_patient_sms_consent_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select practice_id into new.practice_id from patients where id = new.patient_id;
  if new.practice_id is null then raise exception 'cannot resolve practice_id for patient %', new.patient_id; end if;
  return new;
end;
$$;
create trigger set_patient_sms_consent_practice_id_trigger
  before insert or update of patient_id on patient_sms_consents
  for each row execute function set_patient_sms_consent_practice_id();

create or replace function set_appointment_reminder_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select practice_id into new.practice_id from appointments where id = new.appointment_id;
  if new.practice_id is null then raise exception 'cannot resolve practice_id for appointment %', new.appointment_id; end if;
  return new;
end;
$$;
create trigger set_appointment_reminder_practice_id_trigger
  before insert or update of appointment_id on appointment_reminders
  for each row execute function set_appointment_reminder_practice_id();

create or replace function set_email_log_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.appointment_id is not null then
    select practice_id into new.practice_id from appointments where id = new.appointment_id;
  elsif new.patient_id is not null then
    select practice_id into new.practice_id from patients where id = new.patient_id;
  end if;
  if new.practice_id is null then
    raise exception 'cannot resolve practice_id for email_log row (need appointment_id or patient_id)';
  end if;
  return new;
end;
$$;
create trigger set_email_log_practice_id_trigger
  before insert or update of appointment_id, patient_id on email_log
  for each row execute function set_email_log_practice_id();

-- When a bounced email address (email_bounced) is edited, clears the flag
-- AND re-enables sending (migrations 017/018) — a corrected address gets a
-- fresh chance. Safe because email_bounced is only set alongside an
-- automatic hard-bounce opt-out, so a patient who unsubscribed themselves
-- is never re-enabled by an address edit.
create or replace function reset_email_bounced_on_email_change()
returns trigger language plpgsql as $$
begin
  if new.email is distinct from old.email and old.email_bounced then
    new.email_bounced := false;
    new.email_opt_out := false;
    new.email_opt_out_at := null;
  end if;
  return new;
end;
$$;
create trigger reset_email_bounced_on_email_change_trigger
  before update of email on patients
  for each row execute function reset_email_bounced_on_email_change();

-- Trigger: request SMS consent whenever a patient's phone is set/changes.
-- pg_net is Supabase's built-in async HTTP extension — this queues the
-- call as part of the same transaction (so it never fires if the write
-- rolls back) and returns immediately, never blocking a patient save. The
-- caller-auth secret is read from Supabase Vault by name, not embedded
-- here — see the SETUP NOTES at the bottom of
-- supabase/migrations/015_add_sms_reminders.sql for the one-time,
-- not-committed `vault.create_secret(...)` call this depends on.
create extension if not exists pg_net;

-- The project's own address (migration 044): every pg_net call to an Edge
-- Function reads it from the Vault secret "project_url", set once per project:
--   select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
-- Set it right after running this file, before the first patient is saved.
create or replace function public.edge_function_url(p_name text)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select rtrim(decrypted_secret, '/') || '/functions/v1/' || p_name
  from vault.decrypted_secrets where name = 'project_url'
$$;
revoke all on function public.edge_function_url(text) from public, anon, authenticated;

create or replace function request_sms_consent_on_phone_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_role_key text;
begin
  if new.phone is null or trim(new.phone) = '' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.phone is not distinct from new.phone then
    return new;
  end if;

  select decrypted_secret into v_service_role_key
    from vault.decrypted_secrets where name = 'edge_function_service_role_key';

  new.sms_consent_status := 'pending';
  new.sms_consent_requested_at := now();
  new.sms_consent_responded_at := null;

  if v_service_role_key is not null then
    -- Hardcoded to this project's own URL rather than a Postgres runtime
    -- setting — Supabase doesn't reliably expose one for this. If this
    -- schema.sql is ever run fresh against a genuinely different Supabase
    -- project, update this URL (and the one in the cron job below) to
    -- match.
    perform net.http_post(
      url := public.edge_function_url('request-sms-consent'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_service_role_key),
      body := jsonb_build_object('patientId', new.id)
    );
  end if;

  return new;
end;
$$;
create trigger request_sms_consent_on_phone_change_trigger
  before insert or update of phone on patients
  for each row execute function request_sms_consent_on_phone_change();

-- Trigger: send the confirmation email whenever an appointment is created —
-- see supabase/migrations/016_add_email_notifications.sql and CLAUDE.md's
-- "Email notifications" section. Same pg_net + Vault-secret pattern as
-- request_sms_consent_on_phone_change above, reusing the SAME
-- 'edge_function_service_role_key' Vault secret — no new secret needed.
create or replace function send_appointment_confirmation_email()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_role_key text;
begin
  select decrypted_secret into v_service_role_key
    from vault.decrypted_secrets where name = 'edge_function_service_role_key';

  if v_service_role_key is not null then
    perform net.http_post(
      url := public.edge_function_url('send-appointment-confirmation-email'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_service_role_key),
      body := jsonb_build_object('appointmentId', new.id)
    );
  end if;

  return new;
end;
$$;
create trigger send_appointment_confirmation_email_trigger
  after insert on appointments
  for each row execute function send_appointment_confirmation_email();

-- Trigger: email the patient when an appointment is cancelled or moved to a
-- new time — see supabase/migrations/019_add_email_templates.sql. Same
-- pg_net + Vault pattern as above. A 'cancelled' status flip also happens
-- when a patient taps "Ne pridem" on the SMS confirm page, so they get the
-- cancellation email too (intended).
create or replace function send_appointment_change_email()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_role_key text;
  v_kind text;
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    v_kind := 'cancelled';
  elsif new.starts_at is distinct from old.starts_at
        and new.status <> 'cancelled'
        and new.starts_at > now() then
    v_kind := 'rescheduled';
  end if;

  if v_kind is null then
    return new;
  end if;

  select decrypted_secret into v_service_role_key
    from vault.decrypted_secrets where name = 'edge_function_service_role_key';

  if v_service_role_key is not null then
    perform net.http_post(
      url := public.edge_function_url('send-appointment-change-email'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_service_role_key),
      body := jsonb_build_object('appointmentId', new.id, 'kind', v_kind)
    );
  end if;

  return new;
end;
$$;
create trigger send_appointment_change_email_trigger
  after update of status, starts_at on appointments
  for each row execute function send_appointment_change_email();

-- Trigger: send the health questionnaire when an appointment becomes
-- 'confirmed' (only if none in 12 months — rules in
-- supabase/functions/_shared/email/sendQuestionnaireEmail.ts) — see
-- supabase/migrations/022_questionnaire_on_confirmation.sql.
create or replace function send_questionnaire_on_confirmation()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_role_key text;
begin
  if new.status <> 'confirmed' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.status = 'confirmed' then
    return new;
  end if;

  select decrypted_secret into v_service_role_key
    from vault.decrypted_secrets where name = 'edge_function_service_role_key';

  if v_service_role_key is not null then
    perform net.http_post(
      url := public.edge_function_url('send-health-questionnaire'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_service_role_key),
      body := jsonb_build_object('appointmentId', new.id)
    );
  end if;

  return new;
end;
$$;
create trigger send_questionnaire_on_confirmation_trigger
  after insert or update of status on appointments
  for each row execute function send_questionnaire_on_confirmation();

-- Daily cron: send reminders 2 days ahead. Requires the Supabase Pro plan
-- or above (pg_cron isn't on the Free tier) — if this fails, trigger
-- send-appointment-reminders from an external scheduler instead (same
-- Edge Function URL, same Authorization header). Fires hourly rather than
-- at one fixed UTC time, since 14:00 Europe/Ljubljana shifts between 12:00
-- and 13:00 UTC across daylight saving — send-appointment-reminders itself
-- checks the current Ljubljana wall-clock hour and no-ops unless it's 14.
create extension if not exists pg_cron;

select cron.schedule(
  'send-appointment-reminders-hourly',
  '0 * * * *',
  $$
  select net.http_post(
    url := public.edge_function_url('send-appointment-reminders'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := '{}'::jsonb
  );
  $$
);

-- Hourly cron: send reminder EMAILS ahead of each appointment. Each practice
-- picks its own days-before and send hour (email_templates.timing_value/
-- send_hour, defaults 2 days / 09:00 Ljubljana — deliberately not SMS's
-- 14:00, so the two channels aren't coupled in time); the function gates
-- per practice. See CLAUDE.md's "Email notifications" section for why they're
-- fully separate functions.
select cron.schedule(
  'send-appointment-reminder-emails-hourly',
  '0 * * * *',
  $$
  select net.http_post(
    url := public.edge_function_url('send-appointment-reminder-emails'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := '{}'::jsonb
  );
  $$
);

-- Hourly crons: post-visit follow-up email (N hours after a completed
-- appointment ends) and recall email (N months after the last visit, no
-- upcoming appointment). Both decide per practice inside the function — see
-- supabase/migrations/019_add_email_templates.sql.
select cron.schedule(
  'send-post-visit-emails-hourly',
  '0 * * * *',
  $$
  select net.http_post(
    url := public.edge_function_url('send-post-visit-emails'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := '{}'::jsonb
  );
  $$
);

select cron.schedule(
  'send-recall-emails-hourly',
  '0 * * * *',
  $$
  select net.http_post(
    url := public.edge_function_url('send-recall-emails'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := '{}'::jsonb
  );
  $$
);

-- Row Level Security — enable on all tables
alter table patients enable row level security;
alter table visits enable row level security;
alter table tooth_records enable row level security;
alter table treatment_entries enable row level security;
alter table appointments enable row level security;
alter table therapists enable row level security;

-- Policy: each practice can only see/write its own rows. Split into 4
-- explicit per-operation policies per table (not one "for all") so a
-- future tightening of one operation can never silently affect the other
-- three — see current_practice_id() above.
create policy patients_select on patients for select
  using (practice_id = current_practice_id());
create policy patients_insert on patients for insert
  with check (practice_id = current_practice_id());
create policy patients_update on patients for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy patients_delete on patients for delete
  using (practice_id = current_practice_id());

create policy visits_select on visits for select
  using (practice_id = current_practice_id());
create policy visits_insert on visits for insert
  with check (practice_id = current_practice_id());
create policy visits_update on visits for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy visits_delete on visits for delete
  using (practice_id = current_practice_id());

create policy tooth_records_select on tooth_records for select
  using (practice_id = current_practice_id());
create policy tooth_records_insert on tooth_records for insert
  with check (practice_id = current_practice_id());
create policy tooth_records_update on tooth_records for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy tooth_records_delete on tooth_records for delete
  using (practice_id = current_practice_id());

create policy treatment_entries_select on treatment_entries for select
  using (practice_id = current_practice_id());
create policy treatment_entries_insert on treatment_entries for insert
  with check (practice_id = current_practice_id());
create policy treatment_entries_update on treatment_entries for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy treatment_entries_delete on treatment_entries for delete
  using (practice_id = current_practice_id());

create policy appointments_select on appointments for select
  using (practice_id = current_practice_id());
create policy appointments_insert on appointments for insert
  with check (practice_id = current_practice_id());
create policy appointments_update on appointments for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy appointments_delete on appointments for delete
  using (practice_id = current_practice_id());

create policy therapists_select on therapists for select
  using (practice_id = current_practice_id());
create policy therapists_insert on therapists for insert
  with check (practice_id = current_practice_id());
create policy therapists_update on therapists for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy therapists_delete on therapists for delete
  using (practice_id = current_practice_id());

alter table patient_sms_consents enable row level security;
create policy patient_sms_consents_select on patient_sms_consents for select
  using (practice_id = current_practice_id());
create policy patient_sms_consents_insert on patient_sms_consents for insert
  with check (practice_id = current_practice_id());
create policy patient_sms_consents_update on patient_sms_consents for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy patient_sms_consents_delete on patient_sms_consents for delete
  using (practice_id = current_practice_id());

alter table appointment_reminders enable row level security;
create policy appointment_reminders_select on appointment_reminders for select
  using (practice_id = current_practice_id());
create policy appointment_reminders_insert on appointment_reminders for insert
  with check (practice_id = current_practice_id());
create policy appointment_reminders_update on appointment_reminders for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy appointment_reminders_delete on appointment_reminders for delete
  using (practice_id = current_practice_id());

alter table email_log enable row level security;
create policy email_log_select on email_log for select
  using (practice_id = current_practice_id());
create policy email_log_insert on email_log for insert
  with check (practice_id = current_practice_id());
create policy email_log_update on email_log for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy email_log_delete on email_log for delete
  using (practice_id = current_practice_id());

alter table email_templates enable row level security;
create policy email_templates_select on email_templates for select
  using (practice_id = current_practice_id());
create policy email_templates_insert on email_templates for insert
  with check (practice_id = current_practice_id());
create policy email_templates_update on email_templates for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy email_templates_delete on email_templates for delete
  using (practice_id = current_practice_id());

alter table service_categories enable row level security;
create policy service_categories_select on service_categories for select
  using (practice_id = current_practice_id());
create policy service_categories_insert on service_categories for insert
  with check (practice_id = current_practice_id());
create policy service_categories_update on service_categories for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy service_categories_delete on service_categories for delete
  using (practice_id = current_practice_id());

alter table services enable row level security;
create policy services_select on services for select
  using (practice_id = current_practice_id());
create policy services_insert on services for insert
  with check (practice_id = current_practice_id());
create policy services_update on services for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy services_delete on services for delete
  using (practice_id = current_practice_id());

alter table health_questionnaires enable row level security;
create policy health_questionnaires_select on health_questionnaires for select
  using (practice_id = current_practice_id());
create policy health_questionnaires_insert on health_questionnaires for insert
  with check (practice_id = current_practice_id());
create policy health_questionnaires_update on health_questionnaires for update
  using (practice_id = current_practice_id())
  with check (practice_id = current_practice_id());
create policy health_questionnaires_delete on health_questionnaires for delete
  using (practice_id = current_practice_id());

-- ---- Marketing consent ------------------------------------------------------
-- Explicit, optional opt-in for marketing messages (news, offers, preventive
-- check-up invitations) — separate from the transactional email/SMS consent,
-- which only covers appointment messages. Collected on the health
-- questionnaire as an unticked, optional checkbox; staff can only WITHDRAW it
-- (on the patient's request), never grant it, so every "true" traces back to
-- the patient ticking it themselves. Nothing sends marketing yet — the
-- planned tags/webhooks feature (CLAUDE.md) will only ever include patients
-- with marketing_consent = true.
alter table patients
  add column marketing_consent boolean not null default false,
  add column marketing_consent_at timestamptz,          -- when it was last granted or withdrawn
  add column marketing_consent_source text check (marketing_consent_source in ('questionnaire','staff')),
  add column marketing_consent_text text;               -- the exact wording the patient agreed to

-- ---- Invoicing (phase 1) --------------------------------------------------------
-- Baked in from supabase/migrations/023_add_invoicing.sql — see that file for
-- the full reasoning (gapless FURS-shaped numbering, immutable issued invoices,
-- storno via credit note).

-- ---- Issuer settings (Nastavitve → Podatki za račune) -------------------------
-- A separate table rather than columns on `practices`: practices only has a
-- select policy, and opening an update policy there would also expose the
-- email-domain columns. Root table, so the client sets practice_id.
create table public.invoice_settings (
  practice_id uuid primary key references public.practices(id),
  legal_name text,                 -- full legal name of the issuer
  address text,
  postal_code text,
  city text,                       -- also the "kraj izdaje" on the invoice
  tax_number text,                 -- davčna številka (8 digits; "SI" prefix printed for VAT payers)
  registration_number text,        -- matična številka
  vat_payer boolean not null default true,
  iban text,
  bank_name text,
  premise_code text not null default 'P1',  -- FURS business premise label (registered in phase 2)
  device_code text not null default 'B1',   -- FURS electronic device label
  vat_exempt_note text not null default 'Oproščeno plačila DDV po 2. točki 1. odstavka 42. člena ZDDV-1.',
  payment_due_days integer not null default 8 check (payment_due_days between 0 and 365),
  footer_note text,
  receipt_width_mm integer not null default 80 check (receipt_width_mm in (58, 80)),
  updated_at timestamptz not null default now()
);

alter table public.invoice_settings enable row level security;
create policy invoice_settings_select on public.invoice_settings for select
  using (practice_id = public.current_practice_id());
create policy invoice_settings_insert on public.invoice_settings for insert
  with check (practice_id = public.current_practice_id());
create policy invoice_settings_update on public.invoice_settings for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy invoice_settings_delete on public.invoice_settings for delete
  using (practice_id = public.current_practice_id());

-- ---- Sequences ------------------------------------------------------------------
-- RLS on with NO policies: only the security-definer issuing function below
-- ever reads or writes this, so a client can't skip or reuse a number.
create table public.invoice_sequences (
  practice_id uuid not null references public.practices(id),
  premise_code text not null,
  year integer not null,
  last_number integer not null,
  primary key (practice_id, premise_code, year)
);
alter table public.invoice_sequences enable row level security;

-- ---- Invoices ---------------------------------------------------------------------
create table public.invoices (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),  -- auto-stamped from the patient row
  patient_id uuid not null references public.patients(id),    -- no cascade: issued invoices must outlive edits
  appointment_id uuid references public.appointments(id) on delete set null,
  kind text not null default 'invoice' check (kind in ('invoice','credit_note')),
  original_invoice_id uuid references public.invoices(id),    -- set on a credit note (storno)
  status text not null default 'draft' check (status in ('draft','issued')),
  -- Numbering — null while a draft, set once by issue_invoice().
  premise_code text,
  device_code text,
  year integer,
  sequence_number integer,
  number text,
  issued_at timestamptz,
  issued_by uuid references auth.users(id),
  issued_by_email text,
  service_date date not null default current_date,  -- datum opravljene storitve
  due_date date,
  payment_method text not null default 'cash' check (payment_method in ('cash','card','transfer')),
  paid_at timestamptz,
  cancelled_at timestamptz,        -- set on the ORIGINAL when it's cancelled by a credit note
  -- Snapshots taken at issue time, so a reprint years later is identical even
  -- if the patient's address or the practice's details change.
  issuer jsonb,
  buyer jsonb,
  total_eur numeric(12,2),
  vat_breakdown jsonb,             -- [{rate, gross, net, vat}], computed at issue
  note text,
  created_at timestamptz not null default now()
);
create unique index invoices_number_idx
  on public.invoices(practice_id, premise_code, year, sequence_number) where sequence_number is not null;
create index invoices_practice_id_idx on public.invoices(practice_id);
create index invoices_patient_id_idx on public.invoices(patient_id);
create index invoices_issued_at_idx on public.invoices(issued_at);

create table public.invoice_lines (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),  -- auto-stamped from the invoice row
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  position integer not null default 0,
  service_id uuid references public.services(id),
  -- Snapshots of the price-list row when the line was added.
  code text,
  name text not null,
  vat_rate numeric(4,1) not null default 0 check (vat_rate between 0 and 100),
  tooth_fdi text,
  quantity numeric(10,2) not null default 1 check (quantity <> 0),
  -- Final price per unit, VAT INCLUDED (price-list prices are final prices).
  unit_price_eur numeric(10,2) not null check (unit_price_eur >= 0),
  discount_percent numeric(5,2) not null default 0 check (discount_percent between 0 and 100),
  line_total_eur numeric(12,2) not null default 0,  -- always recomputed by the trigger below
  created_at timestamptz not null default now()
);
create index invoice_lines_invoice_id_idx on public.invoice_lines(invoice_id);
create index invoice_lines_practice_id_idx on public.invoice_lines(practice_id);

-- ---- Triggers: practice stamping + integrity ----------------------------------------

-- Every guard below can be bypassed only from inside issue/cancel (a
-- transaction-local flag that only those security-definer functions set —
-- set_config isn't reachable through the API).
create or replace function public.invoice_issuing_in_progress()
returns boolean language sql stable set search_path = public, pg_temp as $$
  select coalesce(current_setting('app.invoice_issuing', true), '') = 'on';
$$;

create or replace function public.set_invoice_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select practice_id into new.practice_id from public.patients where id = new.patient_id;
  if new.practice_id is null then raise exception 'cannot resolve practice_id for patient %', new.patient_id; end if;
  if new.appointment_id is not null and not exists (
    select 1 from public.appointments a where a.id = new.appointment_id and a.practice_id = new.practice_id
  ) then
    raise exception 'appointment does not belong to this practice';
  end if;
  return new;
end;
$$;
create trigger set_invoice_practice_id_trigger
  before insert or update of patient_id, appointment_id on public.invoices
  for each row execute function public.set_invoice_practice_id();

-- Drafts are free; issued invoices are permanent. A client may only ever
-- create a plain draft, and may never issue one by hand (status/number are
-- set exclusively by issue_invoice()).
create or replace function public.guard_invoice()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
    return old;
  end if;

  if public.invoice_issuing_in_progress() then return new; end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' or new.kind <> 'invoice' or new.original_invoice_id is not null
       or new.number is not null or new.sequence_number is not null or new.issued_at is not null
       or new.paid_at is not null or new.cancelled_at is not null then
      raise exception 'invoice_must_start_as_draft';
    end if;
    return new;
  end if;

  -- UPDATE
  if old.status = 'issued' then
    if (to_jsonb(new) - 'paid_at' - 'cancelled_at') is distinct from (to_jsonb(old) - 'paid_at' - 'cancelled_at') then
      raise exception 'invoice_issued_immutable';
    end if;
    if old.cancelled_at is not null and new.cancelled_at is distinct from old.cancelled_at then
      raise exception 'invoice_issued_immutable';
    end if;
    if old.cancelled_at is null and new.cancelled_at is not null then
      raise exception 'use_cancel_invoice';
    end if;
    return new;
  end if;

  -- A draft stays a draft with no number until issue_invoice() runs.
  if new.status <> 'draft' or new.kind is distinct from old.kind
     or new.original_invoice_id is distinct from old.original_invoice_id
     or new.number is not null or new.sequence_number is not null or new.issued_at is not null
     or new.paid_at is not null or new.cancelled_at is not null then
    raise exception 'use_issue_invoice';
  end if;
  return new;
end;
$$;
create trigger guard_invoice_trigger
  before insert or update or delete on public.invoices
  for each row execute function public.guard_invoice();

-- Lines: stamp practice_id from the invoice, block any change once the
-- invoice is issued, and recompute the line total server-side so the client
-- never decides an amount.
create or replace function public.prepare_invoice_line()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_status text;
  v_practice uuid;
begin
  if tg_op = 'DELETE' then
    select status into v_status from public.invoices where id = old.invoice_id;
    -- v_status is null while the parent itself is being deleted (cascade).
    if v_status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
    return old;
  end if;

  select status, practice_id into v_status, v_practice from public.invoices where id = new.invoice_id;
  if v_practice is null then raise exception 'invoice not found'; end if;
  if v_status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
  if tg_op = 'UPDATE' and new.invoice_id <> old.invoice_id then raise exception 'cannot move a line'; end if;
  if new.service_id is not null and not exists (
    select 1 from public.services s where s.id = new.service_id and s.practice_id = v_practice
  ) then
    raise exception 'service does not belong to this practice';
  end if;

  new.practice_id := v_practice;
  new.line_total_eur := round(new.quantity * new.unit_price_eur * (1 - new.discount_percent / 100), 2);
  return new;
end;
$$;
create trigger prepare_invoice_line_trigger
  before insert or update or delete on public.invoice_lines
  for each row execute function public.prepare_invoice_line();

-- ---- RLS ----------------------------------------------------------------------------
alter table public.invoices enable row level security;
create policy invoices_select on public.invoices for select
  using (practice_id = public.current_practice_id());
create policy invoices_insert on public.invoices for insert
  with check (practice_id = public.current_practice_id());
create policy invoices_update on public.invoices for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy invoices_delete on public.invoices for delete
  using (practice_id = public.current_practice_id());

alter table public.invoice_lines enable row level security;
create policy invoice_lines_select on public.invoice_lines for select
  using (practice_id = public.current_practice_id());
create policy invoice_lines_insert on public.invoice_lines for insert
  with check (practice_id = public.current_practice_id());
create policy invoice_lines_update on public.invoice_lines for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy invoice_lines_delete on public.invoice_lines for delete
  using (practice_id = public.current_practice_id());

-- ---- Issuing -----------------------------------------------------------------------

-- Internal: does the actual issuing, no caller check. Not callable through the
-- API (execute revoked below) — only from issue_invoice()/cancel_invoice().
create or replace function public.issue_invoice_internal(p_invoice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  inv public.invoices;
  s public.invoice_settings;
  p public.patients;
  v_now timestamptz := now();
  v_year integer;
  v_number integer;
  v_total numeric(12,2);
  v_breakdown jsonb;
begin
  select * into inv from public.invoices where id = p_invoice_id for update;
  if inv.id is null then raise exception 'invoice_not_found'; end if;
  if inv.status <> 'draft' then raise exception 'invoice_not_draft'; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = inv.id) then
    raise exception 'invoice_no_lines';
  end if;

  select * into s from public.invoice_settings where practice_id = inv.practice_id;
  if s.practice_id is null or coalesce(trim(s.legal_name), '') = '' or coalesce(trim(s.tax_number), '') = '' then
    raise exception 'invoice_settings_incomplete';
  end if;
  select * into p from public.patients where id = inv.patient_id;

  perform set_config('app.invoice_issuing', 'on', true);

  -- Gapless: the upsert takes a row lock, so two invoices issued at the same
  -- moment on two computers queue up rather than share a number.
  v_year := extract(year from (v_now at time zone 'Europe/Ljubljana'))::integer;
  insert into public.invoice_sequences (practice_id, premise_code, year, last_number)
  values (inv.practice_id, s.premise_code, v_year, 1)
  on conflict (practice_id, premise_code, year)
    do update set last_number = public.invoice_sequences.last_number + 1
  returning last_number into v_number;

  -- Totals from the lines (line_total_eur is already server-computed).
  -- Prices include VAT: vat = gross * rate / (100 + rate).
  select coalesce(sum(line_total_eur), 0) into v_total from public.invoice_lines where invoice_id = inv.id;
  select coalesce(jsonb_agg(jsonb_build_object('rate', rate, 'gross', gross, 'vat', vat, 'net', gross - vat) order by rate), '[]'::jsonb)
    into v_breakdown
  from (
    select vat_rate as rate, sum(line_total_eur) as gross,
           round(sum(line_total_eur) * vat_rate / (100 + vat_rate), 2) as vat
    from public.invoice_lines where invoice_id = inv.id group by vat_rate
  ) g;

  update public.invoices set
    status = 'issued',
    premise_code = s.premise_code,
    device_code = s.device_code,
    year = v_year,
    sequence_number = v_number,
    number = s.premise_code || '-' || s.device_code || '-' || v_number,
    issued_at = v_now,
    issued_by = auth.uid(),
    issued_by_email = auth.jwt() ->> 'email',
    due_date = case when inv.payment_method = 'transfer'
                    then (v_now at time zone 'Europe/Ljubljana')::date + s.payment_due_days end,
    -- Cash/card are settled on the spot; so is a credit note.
    paid_at = case when inv.payment_method in ('cash','card') or inv.kind = 'credit_note' then v_now end,
    issuer = to_jsonb(s) - 'practice_id' - 'updated_at',
    buyer = coalesce(inv.buyer, jsonb_build_object(
      'name', trim(p.first_name || ' ' || p.last_name),
      'address', p.address,
      'postal_code', p.postal_code,
      'city', p.city)),
    total_eur = v_total,
    vat_breakdown = v_breakdown
  where id = inv.id;

  perform set_config('app.invoice_issuing', 'off', true);
end;
$$;

create or replace function public.issue_invoice(p_invoice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (
    select 1 from public.invoices where id = p_invoice_id and practice_id = public.current_practice_id()
  ) then
    raise exception 'invoice_not_found';
  end if;
  perform public.issue_invoice_internal(p_invoice_id);
end;
$$;

-- Storno: a credit note with every line negated, issued at once with its own
-- number, referencing the original; the original is marked cancelled.
-- Returns the credit note's id.
create or replace function public.cancel_invoice(p_invoice_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  orig public.invoices;
  v_new uuid;
begin
  select * into orig from public.invoices
  where id = p_invoice_id and practice_id = public.current_practice_id()
  for update;
  if orig.id is null then raise exception 'invoice_not_found'; end if;
  if orig.status <> 'issued' or orig.kind <> 'invoice' then raise exception 'invoice_not_cancellable'; end if;
  if orig.cancelled_at is not null then raise exception 'invoice_already_cancelled'; end if;

  perform set_config('app.invoice_issuing', 'on', true);

  insert into public.invoices (patient_id, appointment_id, kind, original_invoice_id, service_date, payment_method, buyer, note)
  values (orig.patient_id, orig.appointment_id, 'credit_note', orig.id, orig.service_date, orig.payment_method, orig.buyer,
          'Storno računa ' || orig.number)
  returning id into v_new;

  insert into public.invoice_lines (invoice_id, position, service_id, code, name, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent)
  select v_new, position, service_id, code, name, vat_rate, tooth_fdi, -quantity, unit_price_eur, discount_percent
  from public.invoice_lines where invoice_id = orig.id;

  perform public.issue_invoice_internal(v_new);

  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set cancelled_at = now() where id = orig.id;
  perform set_config('app.invoice_issuing', 'off', true);
  return v_new;
end;
$$;

revoke execute on function public.issue_invoice_internal(uuid) from public, anon, authenticated;
revoke execute on function public.issue_invoice(uuid) from public, anon;
revoke execute on function public.cancel_invoice(uuid) from public, anon;
grant execute on function public.issue_invoice(uuid) to authenticated;
grant execute on function public.cancel_invoice(uuid) to authenticated;


-- ---- Invoice appearance -----------------------------------------------------------
-- Baked in from supabase/migrations/024_invoice_appearance.sql.

alter table public.invoice_settings
  add column logo_data_url text check (logo_data_url is null or length(logo_data_url) <= 700000),
  add column phone text,
  add column email text,
  add column website text,
  add column show_phone boolean not null default true,
  add column show_email boolean not null default true,
  add column show_website boolean not null default true;

alter table public.invoices
  add column buyer_tax_number text;

create or replace function public.issue_invoice_internal(p_invoice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  inv public.invoices;
  s public.invoice_settings;
  p public.patients;
  v_now timestamptz := now();
  v_year integer;
  v_number integer;
  v_total numeric(12,2);
  v_breakdown jsonb;
begin
  select * into inv from public.invoices where id = p_invoice_id for update;
  if inv.id is null then raise exception 'invoice_not_found'; end if;
  if inv.status <> 'draft' then raise exception 'invoice_not_draft'; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = inv.id) then
    raise exception 'invoice_no_lines';
  end if;

  select * into s from public.invoice_settings where practice_id = inv.practice_id;
  if s.practice_id is null or coalesce(trim(s.legal_name), '') = '' or coalesce(trim(s.tax_number), '') = '' then
    raise exception 'invoice_settings_incomplete';
  end if;
  select * into p from public.patients where id = inv.patient_id;

  perform set_config('app.invoice_issuing', 'on', true);

  -- Gapless: the upsert takes a row lock, so two invoices issued at the same
  -- moment on two computers queue up rather than share a number.
  v_year := extract(year from (v_now at time zone 'Europe/Ljubljana'))::integer;
  insert into public.invoice_sequences (practice_id, premise_code, year, last_number)
  values (inv.practice_id, s.premise_code, v_year, 1)
  on conflict (practice_id, premise_code, year)
    do update set last_number = public.invoice_sequences.last_number + 1
  returning last_number into v_number;

  -- Totals from the lines (line_total_eur is already server-computed).
  -- Prices include VAT: vat = gross * rate / (100 + rate).
  select coalesce(sum(line_total_eur), 0) into v_total from public.invoice_lines where invoice_id = inv.id;
  select coalesce(jsonb_agg(jsonb_build_object('rate', rate, 'gross', gross, 'vat', vat, 'net', gross - vat) order by rate), '[]'::jsonb)
    into v_breakdown
  from (
    select vat_rate as rate, sum(line_total_eur) as gross,
           round(sum(line_total_eur) * vat_rate / (100 + vat_rate), 2) as vat
    from public.invoice_lines where invoice_id = inv.id group by vat_rate
  ) g;

  update public.invoices set
    status = 'issued',
    premise_code = s.premise_code,
    device_code = s.device_code,
    year = v_year,
    sequence_number = v_number,
    number = s.premise_code || '-' || s.device_code || '-' || v_number,
    issued_at = v_now,
    issued_by = auth.uid(),
    issued_by_email = auth.jwt() ->> 'email',
    due_date = case when inv.payment_method = 'transfer'
                    then (v_now at time zone 'Europe/Ljubljana')::date + s.payment_due_days end,
    -- Cash/card are settled on the spot; so is a credit note.
    paid_at = case when inv.payment_method in ('cash','card') or inv.kind = 'credit_note' then v_now end,
    -- The logo is left out of the snapshot (it's an image, and copying it into
    -- every invoice row would bloat the table); prints use the current logo.
    issuer = to_jsonb(s) - 'practice_id' - 'updated_at' - 'logo_data_url',
    buyer = coalesce(inv.buyer, jsonb_build_object(
      'name', trim(p.first_name || ' ' || p.last_name),
      'address', p.address,
      'postal_code', p.postal_code,
      'city', p.city,
      'tax_number', nullif(trim(inv.buyer_tax_number), ''))),
    total_eur = v_total,
    vat_breakdown = v_breakdown
  where id = inv.id;

  perform set_config('app.invoice_issuing', 'off', true);
end;
$$;

revoke execute on function public.issue_invoice_internal(uuid) from public, anon, authenticated;


-- ---- Invoices without a patient + editable payer --------------------------------
-- Baked in from supabase/migrations/025_invoice_payer.sql.

alter table public.invoices alter column patient_id drop not null;

create or replace function public.set_invoice_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.patient_id is not null then
    select practice_id into new.practice_id from public.patients where id = new.patient_id;
    if new.practice_id is null then raise exception 'cannot resolve practice_id for patient %', new.patient_id; end if;
  elsif new.practice_id is null then
    raise exception 'practice_id is required for an invoice without a patient';
  end if;
  if new.appointment_id is not null and not exists (
    select 1 from public.appointments a where a.id = new.appointment_id and a.practice_id = new.practice_id
  ) then
    raise exception 'appointment does not belong to this practice';
  end if;
  return new;
end;
$$;

create or replace function public.issue_invoice_internal(p_invoice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  inv public.invoices;
  s public.invoice_settings;
  p public.patients;
  v_now timestamptz := now();
  v_year integer;
  v_number integer;
  v_total numeric(12,2);
  v_breakdown jsonb;
begin
  select * into inv from public.invoices where id = p_invoice_id for update;
  if inv.id is null then raise exception 'invoice_not_found'; end if;
  if inv.status <> 'draft' then raise exception 'invoice_not_draft'; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = inv.id) then
    raise exception 'invoice_no_lines';
  end if;

  select * into s from public.invoice_settings where practice_id = inv.practice_id;
  if s.practice_id is null or coalesce(trim(s.legal_name), '') = '' or coalesce(trim(s.tax_number), '') = '' then
    raise exception 'invoice_settings_incomplete';
  end if;
  select * into p from public.patients where id = inv.patient_id;
  -- A payer must be known: entered on the draft, or the linked patient.
  if coalesce(trim(inv.buyer ->> 'name'), '') = '' and p.id is null then
    raise exception 'invoice_no_buyer';
  end if;

  perform set_config('app.invoice_issuing', 'on', true);

  -- Gapless: the upsert takes a row lock, so two invoices issued at the same
  -- moment on two computers queue up rather than share a number.
  v_year := extract(year from (v_now at time zone 'Europe/Ljubljana'))::integer;
  insert into public.invoice_sequences (practice_id, premise_code, year, last_number)
  values (inv.practice_id, s.premise_code, v_year, 1)
  on conflict (practice_id, premise_code, year)
    do update set last_number = public.invoice_sequences.last_number + 1
  returning last_number into v_number;

  -- Totals from the lines (line_total_eur is already server-computed).
  -- Prices include VAT: vat = gross * rate / (100 + rate).
  select coalesce(sum(line_total_eur), 0) into v_total from public.invoice_lines where invoice_id = inv.id;
  select coalesce(jsonb_agg(jsonb_build_object('rate', rate, 'gross', gross, 'vat', vat, 'net', gross - vat) order by rate), '[]'::jsonb)
    into v_breakdown
  from (
    select vat_rate as rate, sum(line_total_eur) as gross,
           round(sum(line_total_eur) * vat_rate / (100 + vat_rate), 2) as vat
    from public.invoice_lines where invoice_id = inv.id group by vat_rate
  ) g;

  update public.invoices set
    status = 'issued',
    premise_code = s.premise_code,
    device_code = s.device_code,
    year = v_year,
    sequence_number = v_number,
    number = s.premise_code || '-' || s.device_code || '-' || v_number,
    issued_at = v_now,
    issued_by = auth.uid(),
    issued_by_email = auth.jwt() ->> 'email',
    due_date = case when inv.payment_method = 'transfer'
                    then (v_now at time zone 'Europe/Ljubljana')::date + s.payment_due_days end,
    -- Cash/card are settled on the spot; so is a credit note.
    paid_at = case when inv.payment_method in ('cash','card') or inv.kind = 'credit_note' then v_now end,
    -- The logo is left out of the snapshot (it's an image, and copying it into
    -- every invoice row would bloat the table); prints use the current logo.
    issuer = to_jsonb(s) - 'practice_id' - 'updated_at' - 'logo_data_url',
    buyer = coalesce(inv.buyer, jsonb_build_object(
      'name', trim(p.first_name || ' ' || p.last_name),
      'address', p.address,
      'postal_code', p.postal_code,
      'city', p.city,
      'tax_number', nullif(trim(inv.buyer_tax_number), ''))),
    total_eur = v_total,
    vat_breakdown = v_breakdown
  where id = inv.id;

  perform set_config('app.invoice_issuing', 'off', true);
end;
$$;

create or replace function public.cancel_invoice(p_invoice_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  orig public.invoices;
  v_new uuid;
begin
  select * into orig from public.invoices
  where id = p_invoice_id and practice_id = public.current_practice_id()
  for update;
  if orig.id is null then raise exception 'invoice_not_found'; end if;
  if orig.status <> 'issued' or orig.kind <> 'invoice' then raise exception 'invoice_not_cancellable'; end if;
  if orig.cancelled_at is not null then raise exception 'invoice_already_cancelled'; end if;

  perform set_config('app.invoice_issuing', 'on', true);

  insert into public.invoices (practice_id, patient_id, appointment_id, kind, original_invoice_id, service_date, payment_method, buyer, note)
  values (orig.practice_id, orig.patient_id, orig.appointment_id, 'credit_note', orig.id, orig.service_date, orig.payment_method, orig.buyer,
          'Storno računa ' || orig.number)
  returning id into v_new;

  insert into public.invoice_lines (invoice_id, position, service_id, code, name, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent)
  select v_new, position, service_id, code, name, vat_rate, tooth_fdi, -quantity, unit_price_eur, discount_percent
  from public.invoice_lines where invoice_id = orig.id;

  perform public.issue_invoice_internal(v_new);

  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set cancelled_at = now() where id = orig.id;
  perform set_config('app.invoice_issuing', 'off', true);
  return v_new;
end;
$$;

revoke execute on function public.issue_invoice_internal(uuid) from public, anon, authenticated;
revoke execute on function public.cancel_invoice(uuid) from public, anon;
grant execute on function public.cancel_invoice(uuid) to authenticated;


-- ---- Invoice email ------------------------------------------------------------------
-- Baked in from supabase/migrations/026_invoice_email.sql.

alter table public.email_log
  add column invoice_id uuid references public.invoices(id) on delete set null;
create index email_log_invoice_id_idx on public.email_log(invoice_id);

alter table public.email_log drop constraint if exists email_log_email_type_check;
alter table public.email_log add constraint email_log_email_type_check check (email_type in (
  'appointment_confirmation',
  'appointment_reminder',
  'appointment_cancelled',
  'appointment_rescheduled',
  'post_visit',
  'recall',
  'health_questionnaire',
  'invoice'
));

create or replace function public.set_email_log_practice_id()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.appointment_id is not null then
    select practice_id into new.practice_id from public.appointments where id = new.appointment_id;
  elsif new.patient_id is not null then
    select practice_id into new.practice_id from public.patients where id = new.patient_id;
  elsif new.invoice_id is not null then
    select practice_id into new.practice_id from public.invoices where id = new.invoice_id;
  end if;
  if new.practice_id is null then
    raise exception 'cannot resolve practice_id for email_log row (need appointment_id, patient_id or invoice_id)';
  end if;
  return new;
end;
$$;
drop trigger if exists set_email_log_practice_id_trigger on public.email_log;
create trigger set_email_log_practice_id_trigger
  before insert or update of appointment_id, patient_id, invoice_id on public.email_log
  for each row execute function public.set_email_log_practice_id();


-- ---- Invoice email templates --------------------------------------------------------
-- Baked in from supabase/migrations/027_invoice_email_templates.sql.

alter table public.email_templates drop constraint if exists email_templates_template_key_check;
alter table public.email_templates add constraint email_templates_template_key_check check (template_key in (
  'appointment_confirmation',
  'appointment_reminder',
  'appointment_cancelled',
  'appointment_rescheduled',
  'post_visit',
  'recall',
  'health_questionnaire',
  'invoice',
  'credit_note'
));


-- ---- Default print format -----------------------------------------------------------
-- Baked in from supabase/migrations/028_default_print_format.sql.

alter table public.invoice_settings
  add column default_print_format text not null default 'a4'
    check (default_print_format in ('a4', 'receipt'));



-- ---- Unit (EM) per service --------------------------------------------------------
-- Baked in from supabase/migrations/029_service_unit.sql.
alter table public.services
  add column unit text not null default 'kos' check (length(trim(unit)) between 1 and 12);

alter table public.invoice_lines
  add column unit text not null default 'kos' check (length(trim(unit)) between 1 and 12);

-- Same as 025's version, plus the unit copied onto the credit note's lines.
create or replace function public.cancel_invoice(p_invoice_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  orig public.invoices;
  v_new uuid;
begin
  select * into orig from public.invoices
  where id = p_invoice_id and practice_id = public.current_practice_id()
  for update;
  if orig.id is null then raise exception 'invoice_not_found'; end if;
  if orig.status <> 'issued' or orig.kind <> 'invoice' then raise exception 'invoice_not_cancellable'; end if;
  if orig.cancelled_at is not null then raise exception 'invoice_already_cancelled'; end if;

  perform set_config('app.invoice_issuing', 'on', true);

  insert into public.invoices (practice_id, patient_id, appointment_id, kind, original_invoice_id, service_date, payment_method, buyer, note)
  values (orig.practice_id, orig.patient_id, orig.appointment_id, 'credit_note', orig.id, orig.service_date, orig.payment_method, orig.buyer,
          'Storno računa ' || orig.number)
  returning id into v_new;

  insert into public.invoice_lines (invoice_id, position, service_id, code, name, unit, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent)
  select v_new, position, service_id, code, name, unit, vat_rate, tooth_fdi, -quantity, unit_price_eur, discount_percent
  from public.invoice_lines where invoice_id = orig.id;

  perform public.issue_invoice_internal(v_new);

  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set cancelled_at = now() where id = orig.id;
  perform set_config('app.invoice_issuing', 'off', true);
  return v_new;
end;
$$;

revoke execute on function public.cancel_invoice(uuid) from public, anon;
grant execute on function public.cancel_invoice(uuid) to authenticated;


-- ---- Message text (Sporočila tab) -------------------------------------------------
-- Baked in from supabase/migrations/030_message_text.sql.

alter table public.email_log add column body_html text;
alter table public.appointment_reminders add column message_text text;
alter table public.patient_sms_consents add column message_text text;


-- ---- Realtime for the Sporočila tab ------------------------------------------------
-- Baked in from supabase/migrations/031_realtime_messages.sql.

alter publication supabase_realtime add table public.email_log, public.appointment_reminders, public.patient_sms_consents;


-- ---- FURS davčno potrjevanje --------------------------------------------------------
-- Baked in from supabase/migrations/032_furs_fiscalization.sql.

-- ---- User profile ----------------------------------------------------------
create table public.user_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  full_name text,
  tax_number text check (tax_number is null or tax_number ~ '^\d{8}$'),
  updated_at timestamptz not null default now()
);
alter table public.user_profiles enable row level security;
-- Only your own profile — colleagues don't see each other's tax numbers.
create policy user_profiles_select on public.user_profiles for select
  using (user_id = auth.uid() and practice_id = public.current_practice_id());
create policy user_profiles_insert on public.user_profiles for insert
  with check (user_id = auth.uid() and practice_id = public.current_practice_id());
create policy user_profiles_update on public.user_profiles for update
  using (user_id = auth.uid() and practice_id = public.current_practice_id())
  with check (user_id = auth.uid() and practice_id = public.current_practice_id());

-- ---- Business premise ------------------------------------------------------
create table public.furs_premises (
  practice_id uuid not null references public.practices(id),
  premise_code text not null,
  cadastral_number integer not null,
  building_number integer not null,
  building_section_number integer not null,
  street text not null,
  house_number text not null,
  house_number_additional text,
  community text not null,
  city text not null,
  postal_code text not null,
  validity_date date not null,
  -- Which FURS environment it is registered with ('test' / 'production'):
  -- switching environments needs a fresh registration.
  environment text not null check (environment in ('test', 'production')),
  registered_at timestamptz not null,
  registered_by uuid references auth.users(id),
  primary key (practice_id, premise_code)
);
alter table public.furs_premises enable row level security;
-- Read-only for the practice; only furs-register-premise (service role) writes.
create policy furs_premises_select on public.furs_premises for select
  using (practice_id = public.current_practice_id());

-- ---- Invoice FURS fields ---------------------------------------------------
alter table public.invoices
  -- null = not sent to FURS (bank transfer, or FURS not set up)
  add column furs_status text check (furs_status in ('pending', 'confirmed', 'failed')),
  add column furs_zoi text,
  add column furs_eor text,
  -- The 60-digit value of the FURS QR code printed on the invoice.
  add column furs_qr text,
  add column furs_operator_tax_number text,
  add column furs_error text,
  add column furs_attempts integer not null default 0,
  add column furs_last_attempt_at timestamptz,
  add column furs_confirmed_at timestamptz;
create index invoices_furs_pending_idx on public.invoices(furs_status) where furs_status = 'pending';

-- The one way to write FURS results onto an issued invoice (guard_invoice
-- otherwise rejects any change). Service role only — the Edge Function.
create or replace function public.record_invoice_furs(
  p_invoice_id uuid,
  p_status text,
  p_zoi text,
  p_eor text,
  p_qr text,
  p_operator_tax_number text,
  p_error text
)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set
    furs_status = p_status,
    furs_zoi = coalesce(furs_zoi, p_zoi),  -- the ZOI never changes once set
    furs_eor = coalesce(p_eor, furs_eor),
    furs_qr = coalesce(furs_qr, p_qr),
    furs_operator_tax_number = coalesce(furs_operator_tax_number, p_operator_tax_number),
    furs_error = p_error,
    furs_attempts = furs_attempts + case when p_status = 'confirmed' or p_error is not null then 1 else 0 end,
    furs_last_attempt_at = case when p_status = 'confirmed' or p_error is not null then now() else furs_last_attempt_at end,
    furs_confirmed_at = case when p_status = 'confirmed' then now() else furs_confirmed_at end
  where id = p_invoice_id and status = 'issued';
  perform set_config('app.invoice_issuing', 'off', true);
end;
$$;
revoke execute on function public.record_invoice_furs(uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_invoice_furs(uuid, text, text, text, text, text, text) to service_role;

-- ---- Retry: re-send invoices waiting for FURS ------------------------------
select cron.schedule(
  'fiscalize-pending-invoices',
  '*/10 * * * *',
  $$
  select net.http_post(
    url := public.edge_function_url('fiscalize-invoice'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := '{"retryPending": true}'::jsonb
  );
  $$
);


-- ---- ZZZS šifrant, chart → service links, performed services ----------------------
-- Baked in from supabase/migrations/033_zzzs_and_chart_billing.sql.

-- ---- ZZZS catalogue ----------------------------------------------------------
create table public.zzzs_editions (
  edition_year integer not null,
  edition_no integer not null,
  published_on date,
  comment text,
  loaded_at timestamptz not null default now(),
  primary key (edition_year, edition_no)
);

create table public.zzzs_services (
  id uuid primary key default gen_random_uuid(),
  list_code text not null,            -- e.g. '15.119'
  list_name text not null,            -- e.g. 'Storitve zobozdravstvene dejavnosti za odrasle - zdravljenje'
  code text not null,                 -- e.g. '52321'
  short_name text not null,           -- 'Zalivka na 2 ploskvah'
  long_name text,
  unit_name text,                     -- 'Točka'
  points numeric(10,2),               -- for a later concession module; meaningless for private practices
  valid_from date not null,
  valid_to date,                      -- null = still valid in the latest edition
  edition_year integer not null,
  edition_no integer not null,
  unique (list_code, code, valid_from)
);
create index zzzs_services_code_idx on public.zzzs_services(code);

-- Reference data: every signed-in user may read it, nobody writes it through
-- the API (no insert/update/delete policies — only the service role loader).
alter table public.zzzs_editions enable row level security;
create policy zzzs_editions_select on public.zzzs_editions for select to authenticated using (true);
alter table public.zzzs_services enable row level security;
create policy zzzs_services_select on public.zzzs_services for select to authenticated using (true);

-- ---- Price list + settings ---------------------------------------------------
alter table public.services
  add column zzzs_code text check (zzzs_code is null or zzzs_code ~ '^[0-9A-Za-z]{1,10}$');
create index services_practice_zzzs_code_idx on public.services(practice_id, zzzs_code) where zzzs_code is not null;

alter table public.invoice_settings
  add column use_zzzs_sifrant boolean not null default false,
  -- Reserved for the concession module (ZZZS contract); nothing reads it yet.
  add column zzzs_contract boolean not null default false;

-- ---- Chart mark → service links ------------------------------------------------
-- trigger_key is the chart's own vocabulary (ToothStatus / EndoStage / post /
-- perio measurements), not a billing taxonomy. variant is used only where the
-- chart itself decides it: the filling's surface count ('1', '2', '3+').
-- excluded = true records that the practice removed an AUTOMATIC link (one
-- derived from the service's ZZZS code), so it isn't re-added.
create table public.service_chart_links (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  trigger_key text not null check (trigger_key in (
    'filling', 'extraction', 'root_canal', 'crown', 'overlay', 'sealant',
    'bridge_pontic', 'post', 'prosthesis', 'implant', 'perio')),
  variant text check (variant in ('1', '2', '3+')),
  service_id uuid not null references public.services(id) on delete cascade,
  excluded boolean not null default false,
  created_at timestamptz not null default now(),
  check ((trigger_key = 'filling') = (variant is not null))
);
create unique index service_chart_links_unique_idx
  on public.service_chart_links(practice_id, trigger_key, coalesce(variant, ''), service_id);
create index service_chart_links_service_id_idx on public.service_chart_links(service_id);

-- The service must belong to the same practice (the FK alone accepts a
-- guessed id from another practice).
create or replace function public.check_service_chart_link()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (
    select 1 from public.services s where s.id = new.service_id and s.practice_id = new.practice_id
  ) then
    raise exception 'service does not belong to this practice';
  end if;
  return new;
end;
$$;
create trigger check_service_chart_link_trigger
  before insert or update on public.service_chart_links
  for each row execute function public.check_service_chart_link();

alter table public.service_chart_links enable row level security;
create policy service_chart_links_select on public.service_chart_links for select
  using (practice_id = public.current_practice_id());
create policy service_chart_links_insert on public.service_chart_links for insert
  with check (practice_id = public.current_practice_id());
create policy service_chart_links_update on public.service_chart_links for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy service_chart_links_delete on public.service_chart_links for delete
  using (practice_id = public.current_practice_id());

-- ---- Performed services --------------------------------------------------------
-- One row per chart change billed from a visit: a filled tooth, an
-- extraction, a perio session (tooth_fdi null = whole mouth). The unique index
-- keeps one row per visit + tooth + mark, so the same work can't be recorded
-- twice; re-billing after a storno reuses the row. practice_id is stamped from
-- the patient, never sent by the client.
create table public.performed_services (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete cascade,
  visit_id uuid not null references public.visits(id) on delete cascade,
  tooth_fdi text check (tooth_fdi is null or tooth_fdi ~ '^[1-8][1-8]$'),
  trigger_key text not null check (trigger_key in (
    'filling', 'extraction', 'root_canal', 'crown', 'overlay', 'sealant',
    'bridge_pontic', 'post', 'prosthesis', 'implant', 'perio')),
  variant text check (variant in ('1', '2', '3+')),
  service_id uuid references public.services(id),
  quantity numeric(10,2) not null default 1 check (quantity > 0),
  performed_on date not null,
  -- 'zzzs' is reserved for the concession module; for now always 'patient'.
  payer text not null default 'patient' check (payer in ('patient', 'zzzs')),
  created_by uuid default auth.uid() references auth.users(id),
  created_at timestamptz not null default now()
);
create unique index performed_services_visit_item_idx
  on public.performed_services(visit_id, coalesce(tooth_fdi, ''), trigger_key);
create index performed_services_practice_id_idx on public.performed_services(practice_id);
create index performed_services_patient_id_idx on public.performed_services(patient_id);

create or replace function public.prepare_performed_service()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  select practice_id into new.practice_id from public.patients where id = new.patient_id;
  if new.practice_id is null then raise exception 'patient not found'; end if;
  if not exists (select 1 from public.visits v where v.id = new.visit_id and v.patient_id = new.patient_id) then
    raise exception 'visit does not belong to this patient';
  end if;
  if new.service_id is not null and not exists (
    select 1 from public.services s where s.id = new.service_id and s.practice_id = new.practice_id
  ) then
    raise exception 'service does not belong to this practice';
  end if;
  return new;
end;
$$;
create trigger prepare_performed_service_trigger
  before insert or update on public.performed_services
  for each row execute function public.prepare_performed_service();

alter table public.performed_services enable row level security;
create policy performed_services_select on public.performed_services for select
  using (practice_id = public.current_practice_id());
create policy performed_services_insert on public.performed_services for insert
  with check (practice_id = public.current_practice_id());
create policy performed_services_update on public.performed_services for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy performed_services_delete on public.performed_services for delete
  using (practice_id = public.current_practice_id());

-- ---- Invoice lines ---------------------------------------------------------------
-- Not unique: saveDraft() writes the new lines before deleting the old ones,
-- so a draft briefly holds two lines for the same performed service. A
-- performed service counts as billed while a line on a non-cancelled invoice
-- points at it. "on delete set null" can't strip an issued line — the line
-- guard below rejects any change to an issued invoice's lines — so a billed
-- performed service effectively can't be deleted.
alter table public.invoice_lines
  add column performed_service_id uuid references public.performed_services(id) on delete set null;
create index invoice_lines_performed_service_id_idx on public.invoice_lines(performed_service_id)
  where performed_service_id is not null;

-- Same as 023's version, plus: the performed service must belong to the same
-- practice.
create or replace function public.prepare_invoice_line()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_status text;
  v_practice uuid;
begin
  if tg_op = 'DELETE' then
    select status into v_status from public.invoices where id = old.invoice_id;
    -- v_status is null while the parent itself is being deleted (cascade).
    if v_status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
    return old;
  end if;

  select status, practice_id into v_status, v_practice from public.invoices where id = new.invoice_id;
  if v_practice is null then raise exception 'invoice not found'; end if;
  if v_status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
  if tg_op = 'UPDATE' and new.invoice_id <> old.invoice_id then raise exception 'cannot move a line'; end if;
  if new.service_id is not null and not exists (
    select 1 from public.services s where s.id = new.service_id and s.practice_id = v_practice
  ) then
    raise exception 'service does not belong to this practice';
  end if;
  if new.performed_service_id is not null and not exists (
    select 1 from public.performed_services p where p.id = new.performed_service_id and p.practice_id = v_practice
  ) then
    raise exception 'performed service does not belong to this practice';
  end if;

  new.practice_id := v_practice;
  new.line_total_eur := round(new.quantity * new.unit_price_eur * (1 - new.discount_percent / 100), 2);
  return new;
end;
$$;

-- Same as 029's version, plus performed_service_id copied onto the credit
-- note's lines.
create or replace function public.cancel_invoice(p_invoice_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  orig public.invoices;
  v_new uuid;
begin
  select * into orig from public.invoices
  where id = p_invoice_id and practice_id = public.current_practice_id()
  for update;
  if orig.id is null then raise exception 'invoice_not_found'; end if;
  if orig.status <> 'issued' or orig.kind <> 'invoice' then raise exception 'invoice_not_cancellable'; end if;
  if orig.cancelled_at is not null then raise exception 'invoice_already_cancelled'; end if;

  perform set_config('app.invoice_issuing', 'on', true);

  insert into public.invoices (practice_id, patient_id, appointment_id, kind, original_invoice_id, service_date, payment_method, buyer, note)
  values (orig.practice_id, orig.patient_id, orig.appointment_id, 'credit_note', orig.id, orig.service_date, orig.payment_method, orig.buyer,
          'Storno računa ' || orig.number)
  returning id into v_new;

  insert into public.invoice_lines (invoice_id, position, service_id, code, name, unit, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent, performed_service_id)
  select v_new, position, service_id, code, name, unit, vat_rate, tooth_fdi, -quantity, unit_price_eur, discount_percent, performed_service_id
  from public.invoice_lines where invoice_id = orig.id;

  perform public.issue_invoice_internal(v_new);

  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set cancelled_at = now() where id = orig.id;
  perform set_config('app.invoice_issuing', 'off', true);
  return v_new;
end;
$$;

revoke execute on function public.cancel_invoice(uuid) from public, anon;
grant execute on function public.cancel_invoice(uuid) to authenticated;



-- ---- Aftercare topics ("Navodila po posegu") ---------------------------------------
-- Baked in from supabase/migrations/034_aftercare_topics.sql.

-- ---- Topics ------------------------------------------------------------------
create table public.aftercare_topics (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  title text not null check (length(trim(title)) between 1 and 120),
  -- Plain text like the email templates: blank line = new paragraph, single
  -- line break kept, **bold** the only markup. Never HTML.
  body text not null default '',
  sort_order integer not null default 0,
  is_active boolean not null default true,
  -- A starter text nobody has reviewed yet (cleared on the first save).
  needs_review boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index aftercare_topics_practice_id_idx on public.aftercare_topics(practice_id);

alter table public.aftercare_topics enable row level security;
create policy aftercare_topics_select on public.aftercare_topics for select
  using (practice_id = public.current_practice_id());
create policy aftercare_topics_insert on public.aftercare_topics for insert
  with check (practice_id = public.current_practice_id());
create policy aftercare_topics_update on public.aftercare_topics for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy aftercare_topics_delete on public.aftercare_topics for delete
  using (practice_id = public.current_practice_id());

-- ---- Topic ↔ category ----------------------------------------------------------
create table public.aftercare_topic_categories (
  practice_id uuid not null references public.practices(id),
  topic_id uuid not null references public.aftercare_topics(id) on delete cascade,
  category_id uuid not null references public.service_categories(id) on delete cascade,
  primary key (topic_id, category_id)
);
create index aftercare_topic_categories_category_id_idx on public.aftercare_topic_categories(category_id);

-- Topic and category must both belong to the row's practice (the FKs alone
-- accept a guessed id from another practice).
create or replace function public.check_aftercare_topic_category()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.aftercare_topics t where t.id = new.topic_id and t.practice_id = new.practice_id)
     or not exists (select 1 from public.service_categories c where c.id = new.category_id and c.practice_id = new.practice_id) then
    raise exception 'topic or category does not belong to this practice';
  end if;
  return new;
end;
$$;
create trigger check_aftercare_topic_category_trigger
  before insert or update on public.aftercare_topic_categories
  for each row execute function public.check_aftercare_topic_category();

alter table public.aftercare_topic_categories enable row level security;
create policy aftercare_topic_categories_select on public.aftercare_topic_categories for select
  using (practice_id = public.current_practice_id());
create policy aftercare_topic_categories_insert on public.aftercare_topic_categories for insert
  with check (practice_id = public.current_practice_id());
create policy aftercare_topic_categories_delete on public.aftercare_topic_categories for delete
  using (practice_id = public.current_practice_id());

-- ---- Invoice, email log, template key ----------------------------------------
alter table public.invoices add column aftercare_topic_ids uuid[];

alter table public.email_log drop constraint if exists email_log_email_type_check;
alter table public.email_log add constraint email_log_email_type_check check (email_type in (
  'appointment_confirmation',
  'appointment_reminder',
  'appointment_cancelled',
  'appointment_rescheduled',
  'post_visit',
  'recall',
  'health_questionnaire',
  'invoice',
  'aftercare'
));

alter table public.email_templates drop constraint if exists email_templates_template_key_check;
alter table public.email_templates add constraint email_templates_template_key_check check (template_key in (
  'appointment_confirmation',
  'appointment_reminder',
  'appointment_cancelled',
  'appointment_rescheduled',
  'post_visit',
  'recall',
  'health_questionnaire',
  'invoice',
  'credit_note',
  'aftercare'
));

-- ---- Starter topics ---------------------------------------------------------------
-- Five topics with DRAFT texts (needs_review = true): general aftercare
-- guidance, to be reviewed and adjusted by the dentist before patients get
-- them. Linked to the starter categories by name, when the practice still
-- has them. Only seeds a practice with no topics yet, so re-running never
-- duplicates or resurrects deleted ones.
create or replace function public.seed_default_aftercare_topics(p_practice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_topic uuid;
  v_seed record;
begin
  if exists (select 1 from public.aftercare_topics where practice_id = p_practice_id) then
    return;
  end if;
  for v_seed in
    select * from (values
      (10, 'Po izdrtju zoba', array['Kirurgija'], $t$– Gazo trdno stiskajte med zobmi 30 minut, nato jo odstranite.
– Dokler popušča anestezija (2–3 ure), ne jejte in ne pijte vročega — da se ne ugriznete v lice ali ustnico.
– Prvih 24 ur ne izpirajte ust, ne pljuvajte in ne pijte po slamici: krvni strdek mora ostati v rani.
– Vsaj 24 ur ne kadite in ne pijte alkohola.
– Na lice lahko polagate hladen obkladek (10 minut, nato premor).
– Prve dni jejte mehko, mlačno hrano in žvečite na drugi strani.
– Zobe ščetkajte kot običajno, ob rani previdno.
– Ob bolečini vzemite protibolečinsko zdravilo, kot vam je bilo svetovano.

Če krvavitev ne preneha, ponovno 30 minut stiskajte čisto gazo. Če krvavitev, bolečina ali oteklina po 2–3 dneh narašča ali dobite vročino, nas pokličite.$t$),
      (20, 'Po zalivki (plombi)', array['Restavrativa'], $t$– Dokler popušča anestezija (2–3 ure), ne jejte in ne pijte vročega.
– Po beli (kompozitni) zalivki lahko jeste takoj, ko anestezija popusti.
– Zob je lahko nekaj dni občutljiv na mraz, toploto ali ugriz; to običajno samo mine.
– Redno ščetkajte in čistite medzobne prostore, da ob robu zalivke ne nastane nov karies.

Če je zalivka previsoka (zob se ob ugrizu dotakne prej kot ostali) ali če občutljivost po nekaj dneh ne pojenja ali se stopnjuje, nas pokličite — pregled je hiter.$t$),
      (30, 'Po endodontskem zdravljenju (zdravljenju kanalov)', array['Endodontija'], $t$– Zob je lahko nekaj dni občutljiv na ugriz; po potrebi vzemite protibolečinsko zdravilo, kot vam je bilo svetovano.
– Dokler zdravljenje ni končano in zob nima dokončne zalivke ali prevleke, na njem ne grizite trde hrane — začasna zalivka in zob sta krhka.
– Če začasna zalivka odpade, nas obvestite.
– Zob po zdravljenju kanalov je bolj krhek in pogosto potrebuje prevleko (krono); o tem se bomo pogovorili.

Če se pojavi oteklina, močna ali naraščajoča bolečina ali vročina, nas takoj pokličite.$t$),
      (40, 'Po vstavitvi implantata', array['Implantologija'], $t$– Gazo stiskajte 30 minut. Prvi dan ne izpirajte ust in ne pijte po slamici.
– Prva 2 dni hladite lice (10 minut, nato premor); manjša oteklina in modrica sta običajni.
– Vsaj nekaj dni ne kadite — kajenje močno poveča tveganje, da se implantat ne vraste.
– Prve dni jejte mehko, mlačno hrano in ne žvečite na mestu implantata.
– Zobe ščetkajte kot običajno, mesto implantata previdno z mehko ščetko.
– Zdravila (antibiotik, protibolečinsko zdravilo, ustno vodo) uporabljajte po navodilih.
– Na kontrolo in odstranitev šivov pridite ob dogovorjenem terminu.

Ob močni krvavitvi, naraščajoči bolečini ali oteklini ali vročini nas pokličite.$t$),
      (50, 'Pravilno ščetkanje zob', array['Preventiva', 'Parodontologija'], $t$– Zobe ščetkajte dvakrat na dan po 2 minuti, z mehko ščetko in zobno pasto s fluoridom.
– Ščetko nagnite proti dlesni in z majhnimi krožnimi gibi očistite vse ploskve zob — zunanje, notranje in žvečne.
– Enkrat na dan očistite medzobne prostore z zobno nitko ali medzobno ščetko.
– Po ščetkanju pasto izpljunite, ust pa ne izpirajte z vodo — fluorid tako dlje ščiti zobe.
– Ščetko ali nastavek električne ščetke zamenjajte vsake 3 mesece oziroma prej, ko se ščetine razkrečijo.
– Omejite sladke prigrizke in pijače med obroki.$t$)
    ) as s(sort_order, title, categories, body)
  loop
    insert into public.aftercare_topics (practice_id, title, body, sort_order, needs_review)
    values (p_practice_id, v_seed.title, v_seed.body, v_seed.sort_order, true)
    returning id into v_topic;
    insert into public.aftercare_topic_categories (practice_id, topic_id, category_id)
    select p_practice_id, v_topic, c.id
    from public.service_categories c
    where c.practice_id = p_practice_id and c.name = any (v_seed.categories);
  end loop;
end;
$$;
revoke execute on function public.seed_default_aftercare_topics(uuid) from public, anon, authenticated;

-- Backfill every existing practice...
do $$
declare
  p record;
begin
  for p in select id from public.practices loop
    perform public.seed_default_aftercare_topics(p.id);
  end loop;
end;
$$;

-- ...and every future one: the signup trigger (020's version) now also
-- seeds the topics, after the categories they link to.
create or replace function public.handle_new_user_practice()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  new_practice_id uuid;
  practice_name text;
begin
  practice_name := coalesce(nullif(trim(new.raw_user_meta_data->>'practice_name'), ''), 'New practice');
  practice_name := left(practice_name, 200);
  insert into practices (name) values (practice_name) returning id into new_practice_id;
  insert into practice_members (practice_id, user_id, role) values (new_practice_id, new.id, 'owner');
  perform public.seed_default_service_categories(new_practice_id);
  perform public.seed_default_aftercare_topics(new_practice_id);
  return new;
end;
$$;



-- ---- Puljenje category -------------------------------------------------------------
-- Baked in from supabase/migrations/035_puljenje_category.sql.

-- ---- Category for every existing practice ---------------------------------------
insert into public.service_categories (practice_id, name, sort_order)
select p.id, 'Puljenje', 55
from public.practices p
where not exists (
  select 1 from public.service_categories c where c.practice_id = p.id and lower(c.name) = 'puljenje'
);

-- ---- The extraction topic --------------------------------------------------------
update public.aftercare_topics
set title = 'Po puljenju zoba', updated_at = now()
where title = 'Po izdrtju zoba' and needs_review;

delete from public.aftercare_topic_categories l
using public.aftercare_topics t, public.service_categories c
where l.topic_id = t.id and l.category_id = c.id
  and t.title = 'Po puljenju zoba' and c.name = 'Kirurgija';

insert into public.aftercare_topic_categories (practice_id, topic_id, category_id)
select t.practice_id, t.id, c.id
from public.aftercare_topics t
join public.service_categories c on c.practice_id = t.practice_id and c.name = 'Puljenje'
where t.title = 'Po puljenju zoba'
on conflict do nothing;

-- ---- Starter sets for new practices ------------------------------------------------
create or replace function public.seed_default_service_categories(p_practice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.service_categories where practice_id = p_practice_id) then
    return;
  end if;
  insert into public.service_categories (practice_id, name, sort_order) values
    (p_practice_id, 'Preventiva', 10),
    (p_practice_id, 'Diagnostika in RTG', 20),
    (p_practice_id, 'Restavrativa', 30),
    (p_practice_id, 'Endodontija', 40),
    (p_practice_id, 'Parodontologija', 50),
    (p_practice_id, 'Puljenje', 55),
    (p_practice_id, 'Kirurgija', 60),
    (p_practice_id, 'Implantologija', 70),
    (p_practice_id, 'Protetika', 80),
    (p_practice_id, 'Ortodontija', 90);
end;
$$;

-- Same as 034's version, with the extraction topic renamed and linked to
-- Puljenje.
create or replace function public.seed_default_aftercare_topics(p_practice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_topic uuid;
  v_seed record;
begin
  if exists (select 1 from public.aftercare_topics where practice_id = p_practice_id) then
    return;
  end if;
  for v_seed in
    select * from (values
      (10, 'Po puljenju zoba', array['Puljenje'], $t$– Gazo trdno stiskajte med zobmi 30 minut, nato jo odstranite.
– Dokler popušča anestezija (2–3 ure), ne jejte in ne pijte vročega — da se ne ugriznete v lice ali ustnico.
– Prvih 24 ur ne izpirajte ust, ne pljuvajte in ne pijte po slamici: krvni strdek mora ostati v rani.
– Vsaj 24 ur ne kadite in ne pijte alkohola.
– Na lice lahko polagate hladen obkladek (10 minut, nato premor).
– Prve dni jejte mehko, mlačno hrano in žvečite na drugi strani.
– Zobe ščetkajte kot običajno, ob rani previdno.
– Ob bolečini vzemite protibolečinsko zdravilo, kot vam je bilo svetovano.

Če krvavitev ne preneha, ponovno 30 minut stiskajte čisto gazo. Če krvavitev, bolečina ali oteklina po 2–3 dneh narašča ali dobite vročino, nas pokličite.$t$),
      (20, 'Po zalivki (plombi)', array['Restavrativa'], $t$– Dokler popušča anestezija (2–3 ure), ne jejte in ne pijte vročega.
– Po beli (kompozitni) zalivki lahko jeste takoj, ko anestezija popusti.
– Zob je lahko nekaj dni občutljiv na mraz, toploto ali ugriz; to običajno samo mine.
– Redno ščetkajte in čistite medzobne prostore, da ob robu zalivke ne nastane nov karies.

Če je zalivka previsoka (zob se ob ugrizu dotakne prej kot ostali) ali če občutljivost po nekaj dneh ne pojenja ali se stopnjuje, nas pokličite — pregled je hiter.$t$),
      (30, 'Po endodontskem zdravljenju (zdravljenju kanalov)', array['Endodontija'], $t$– Zob je lahko nekaj dni občutljiv na ugriz; po potrebi vzemite protibolečinsko zdravilo, kot vam je bilo svetovano.
– Dokler zdravljenje ni končano in zob nima dokončne zalivke ali prevleke, na njem ne grizite trde hrane — začasna zalivka in zob sta krhka.
– Če začasna zalivka odpade, nas obvestite.
– Zob po zdravljenju kanalov je bolj krhek in pogosto potrebuje prevleko (krono); o tem se bomo pogovorili.

Če se pojavi oteklina, močna ali naraščajoča bolečina ali vročina, nas takoj pokličite.$t$),
      (40, 'Po vstavitvi implantata', array['Implantologija'], $t$– Gazo stiskajte 30 minut. Prvi dan ne izpirajte ust in ne pijte po slamici.
– Prva 2 dni hladite lice (10 minut, nato premor); manjša oteklina in modrica sta običajni.
– Vsaj nekaj dni ne kadite — kajenje močno poveča tveganje, da se implantat ne vraste.
– Prve dni jejte mehko, mlačno hrano in ne žvečite na mestu implantata.
– Zobe ščetkajte kot običajno, mesto implantata previdno z mehko ščetko.
– Zdravila (antibiotik, protibolečinsko zdravilo, ustno vodo) uporabljajte po navodilih.
– Na kontrolo in odstranitev šivov pridite ob dogovorjenem terminu.

Ob močni krvavitvi, naraščajoči bolečini ali oteklini ali vročini nas pokličite.$t$),
      (50, 'Pravilno ščetkanje zob', array['Preventiva', 'Parodontologija'], $t$– Zobe ščetkajte dvakrat na dan po 2 minuti, z mehko ščetko in zobno pasto s fluoridom.
– Ščetko nagnite proti dlesni in z majhnimi krožnimi gibi očistite vse ploskve zob — zunanje, notranje in žvečne.
– Enkrat na dan očistite medzobne prostore z zobno nitko ali medzobno ščetko.
– Po ščetkanju pasto izpljunite, ust pa ne izpirajte z vodo — fluorid tako dlje ščiti zobe.
– Ščetko ali nastavek električne ščetke zamenjajte vsake 3 mesece oziroma prej, ko se ščetine razkrečijo.
– Omejite sladke prigrizke in pijače med obroki.$t$)
    ) as s(sort_order, title, categories, body)
  loop
    insert into public.aftercare_topics (practice_id, title, body, sort_order, needs_review)
    values (p_practice_id, v_seed.title, v_seed.body, v_seed.sort_order, true)
    returning id into v_topic;
    insert into public.aftercare_topic_categories (practice_id, topic_id, category_id)
    select p_practice_id, v_topic, c.id
    from public.service_categories c
    where c.practice_id = p_practice_id and c.name = any (v_seed.categories);
  end loop;
end;
$$;
revoke execute on function public.seed_default_aftercare_topics(uuid) from public, anon, authenticated;
revoke execute on function public.seed_default_service_categories(uuid) from public, anon, authenticated;



-- ---- Staff invitations -------------------------------------------------------------
-- Baked in from supabase/migrations/036_practice_invitations.sql.

create table public.practice_invitations (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  email text not null check (email = lower(trim(email)) and email like '%@%'),
  full_name text,
  role text not null default 'staff' check (role in ('owner', 'staff')),
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- Set by the signup trigger when the auth user is created and joined.
  linked_at timestamptz,
  user_id uuid references auth.users(id) on delete set null
);
create index practice_invitations_pending_email_idx on public.practice_invitations(email) where linked_at is null;
create index practice_invitations_practice_id_idx on public.practice_invitations(practice_id);

alter table public.practice_invitations enable row level security;
create policy practice_invitations_select on public.practice_invitations for select
  using (practice_id = public.current_practice_id());

-- 035's version, plus: a pending invitation for the new user's address joins
-- them to that practice (and fills in their name in user_profiles) instead of
-- creating a new practice.
create or replace function public.handle_new_user_practice()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  new_practice_id uuid;
  practice_name text;
  inv public.practice_invitations;
begin
  select * into inv from public.practice_invitations
  where email = lower(trim(new.email)) and linked_at is null
  order by created_at desc
  limit 1;
  if inv.id is not null then
    insert into practice_members (practice_id, user_id, role) values (inv.practice_id, new.id, inv.role)
      on conflict do nothing;
    update public.practice_invitations set linked_at = now(), user_id = new.id where id = inv.id;
    if nullif(trim(inv.full_name), '') is not null then
      insert into public.user_profiles (user_id, practice_id, full_name)
      values (new.id, inv.practice_id, trim(inv.full_name))
      on conflict (user_id) do nothing;
    end if;
    return new;
  end if;

  practice_name := coalesce(nullif(trim(new.raw_user_meta_data->>'practice_name'), ''), 'New practice');
  practice_name := left(practice_name, 200);
  insert into practices (name) values (practice_name) returning id into new_practice_id;
  insert into practice_members (practice_id, user_id, role) values (new_practice_id, new.id, 'owner');
  perform public.seed_default_service_categories(new_practice_id);
  perform public.seed_default_aftercare_topics(new_practice_id);
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/037_outbound_webhooks.sql.
-- ---------------------------------------------------------------------------
-- The signed-in user's role in their practice (RLS helper, like
-- current_practice_id()).
create or replace function public.current_practice_role()
returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select role from public.practice_members
  where user_id = auth.uid() and practice_id = public.current_practice_id()
  limit 1
$$;
revoke all on function public.current_practice_role() from public;
grant execute on function public.current_practice_role() to authenticated;

create table public.webhooks (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  name text not null check (length(trim(name)) between 1 and 80),
  url text not null check (url ~ '^https://[^\s]+$' and length(url) <= 2000),
  events text[] not null default '{consent_granted}' check (events <@ array['consent_granted']::text[]),
  -- Shared with the receiver to check the X-Webhook-Signature header.
  secret text not null default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''),
  enabled boolean not null default true,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index webhooks_practice_id_idx on public.webhooks(practice_id);

alter table public.webhooks enable row level security;
-- Owners only — a webhook sends patient contact data out of the app.
create policy webhooks_select on public.webhooks for select
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy webhooks_insert on public.webhooks for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy webhooks_update on public.webhooks for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy webhooks_delete on public.webhooks for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

create table public.webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  webhook_id uuid not null references public.webhooks(id) on delete cascade,
  event text not null check (event in ('consent_granted', 'test')),
  -- 'trigger' (live event), 'backfill' ("Pošlji obstoječe"), 'test'.
  origin text not null default 'trigger' check (origin in ('trigger', 'backfill', 'test')),
  patient_id uuid references public.patients(id) on delete cascade,
  status text not null default 'pending'
    check (status in ('pending', 'sending', 'delivered', 'failed', 'skipped')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  payload jsonb,              -- what was actually sent (last attempt)
  response_status int,
  last_error text,
  created_at timestamptz not null default now(),
  delivered_at timestamptz
);
create index webhook_deliveries_due_idx on public.webhook_deliveries(next_attempt_at) where status in ('pending', 'sending');
create index webhook_deliveries_webhook_idx on public.webhook_deliveries(webhook_id, created_at desc);

alter table public.webhook_deliveries enable row level security;
-- Read-only for owners (the delivery log); only the Edge Function writes.
create policy webhook_deliveries_select on public.webhook_deliveries for select
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

-- Wake the deliver-webhooks function now (the cron job is the safety net).
create or replace function public.kick_webhook_delivery()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_role_key text;
begin
  select decrypted_secret into v_service_role_key
    from vault.decrypted_secrets where name = 'edge_function_service_role_key';
  if v_service_role_key is not null then
    perform net.http_post(
      url := public.edge_function_url('deliver-webhooks'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_service_role_key),
      body := '{"processQueue": true}'::jsonb
    );
  end if;
end;
$$;
revoke execute on function public.kick_webhook_delivery() from public, anon, authenticated;

-- consent_granted: marketing_consent turned on.
create or replace function public.enqueue_webhook_consent_granted()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_count int;
begin
  if not new.marketing_consent then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.marketing_consent then
    return new;
  end if;
  insert into public.webhook_deliveries (practice_id, webhook_id, event, origin, patient_id)
  select w.practice_id, w.id, 'consent_granted', 'trigger', new.id
  from public.webhooks w
  where w.practice_id = new.practice_id and w.enabled and 'consent_granted' = any(w.events);
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform public.kick_webhook_delivery();
  end if;
  return new;
end;
$$;

create trigger enqueue_webhook_consent_granted_trigger
  after insert or update of marketing_consent on public.patients
  for each row execute function public.enqueue_webhook_consent_granted();

-- "Pošlji obstoječe": queue every patient who currently has consent (skipping
-- those already waiting in this webhook's queue). Owner only.
create or replace function public.queue_webhook_backfill(p_webhook_id uuid)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_webhook public.webhooks;
  v_count int;
begin
  if public.current_practice_role() is distinct from 'owner' then
    raise exception 'Samo lastnik ordinacije lahko pošilja podatke prek integracij.';
  end if;
  select * into v_webhook from public.webhooks
  where id = p_webhook_id and practice_id = public.current_practice_id();
  if v_webhook.id is null then
    raise exception 'Integracija ne obstaja.';
  end if;
  if not v_webhook.enabled then
    raise exception 'Integracija je izklopljena.';
  end if;
  insert into public.webhook_deliveries (practice_id, webhook_id, event, origin, patient_id)
  select p.practice_id, v_webhook.id, 'consent_granted', 'backfill', p.id
  from public.patients p
  where p.practice_id = v_webhook.practice_id
    and p.marketing_consent
    and not exists (
      select 1 from public.webhook_deliveries d
      where d.webhook_id = v_webhook.id and d.patient_id = p.id and d.status in ('pending', 'sending')
    );
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform public.kick_webhook_delivery();
  end if;
  return v_count;
end;
$$;
revoke execute on function public.queue_webhook_backfill(uuid) from public, anon;
grant execute on function public.queue_webhook_backfill(uuid) to authenticated;

-- Hand the function a batch of due deliveries, marking them 'sending' so a
-- second concurrent run can't post the same one twice. A row stuck in
-- 'sending' for 5 minutes (function crashed) is due again. Service role only.
create or replace function public.claim_webhook_deliveries(p_limit int)
returns setof public.webhook_deliveries
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return query
  update public.webhook_deliveries d
  set status = 'sending', locked_at = now()
  where d.id in (
    select id from public.webhook_deliveries
    where next_attempt_at <= now()
      and (status = 'pending' or (status = 'sending' and locked_at < now() - interval '5 minutes'))
    order by next_attempt_at
    limit p_limit
    for update skip locked
  )
  returning d.*;
end;
$$;
revoke execute on function public.claim_webhook_deliveries(int) from public, anon, authenticated;
grant execute on function public.claim_webhook_deliveries(int) to service_role;

-- Retries: every 5 minutes.
select cron.schedule(
  'deliver-webhooks',
  '*/5 * * * *',
  $$
  select net.http_post(
    url := public.edge_function_url('deliver-webhooks'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := '{"processQueue": true}'::jsonb
  );
  $$
);

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/038_webhook_custom_body_and_withdrawal.sql.
-- ---------------------------------------------------------------------------
alter table public.webhooks drop constraint webhooks_events_check;
alter table public.webhooks add constraint webhooks_events_check
  check (cardinality(events) >= 1 and events <@ array['consent_granted', 'consent_withdrawn']::text[]);

alter table public.webhooks
  add column body_template text check (body_template is null or length(body_template) <= 10000),
  add column headers jsonb not null default '{}'::jsonb check (jsonb_typeof(headers) = 'object');

alter table public.webhook_deliveries drop constraint webhook_deliveries_event_check;
alter table public.webhook_deliveries add constraint webhook_deliveries_event_check
  check (event in ('consent_granted', 'consent_withdrawn', 'test'));

-- Replaces 037's trigger function: both transitions.
create or replace function public.enqueue_webhook_consent_granted()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_event text;
  v_count int;
begin
  if new.marketing_consent and (tg_op = 'INSERT' or not old.marketing_consent) then
    v_event := 'consent_granted';
  elsif tg_op = 'UPDATE' and old.marketing_consent and not new.marketing_consent then
    v_event := 'consent_withdrawn';
  else
    return new;
  end if;
  insert into public.webhook_deliveries (practice_id, webhook_id, event, origin, patient_id)
  select w.practice_id, w.id, v_event, 'trigger', new.id
  from public.webhooks w
  where w.practice_id = new.practice_id and w.enabled and v_event = any(w.events);
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform public.kick_webhook_delivery();
  end if;
  return new;
end;
$$;

-- 037's version, plus: only for a webhook that receives consent_granted.
create or replace function public.queue_webhook_backfill(p_webhook_id uuid)
returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_webhook public.webhooks;
  v_count int;
begin
  if public.current_practice_role() is distinct from 'owner' then
    raise exception 'Samo lastnik ordinacije lahko pošilja podatke prek integracij.';
  end if;
  select * into v_webhook from public.webhooks
  where id = p_webhook_id and practice_id = public.current_practice_id();
  if v_webhook.id is null then
    raise exception 'Integracija ne obstaja.';
  end if;
  if not v_webhook.enabled then
    raise exception 'Integracija je izklopljena.';
  end if;
  if not ('consent_granted' = any(v_webhook.events)) then
    raise exception 'Integracija ne prejema dogodka »soglasje dano«.';
  end if;
  insert into public.webhook_deliveries (practice_id, webhook_id, event, origin, patient_id)
  select p.practice_id, v_webhook.id, 'consent_granted', 'backfill', p.id
  from public.patients p
  where p.practice_id = v_webhook.practice_id
    and p.marketing_consent
    and not exists (
      select 1 from public.webhook_deliveries d
      where d.webhook_id = v_webhook.id and d.patient_id = p.id and d.status in ('pending', 'sending')
    );
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform public.kick_webhook_delivery();
  end if;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/039_marketing_consent_requests.sql.
-- ---------------------------------------------------------------------------
create table public.marketing_consent_requests (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete cascade,
  token text not null unique,
  email text not null,
  consent_text text not null,       -- the exact wording the patient will confirm
  requested_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  confirmed_at timestamptz
);
create index marketing_consent_requests_patient_idx on public.marketing_consent_requests(patient_id);

alter table public.marketing_consent_requests enable row level security;
-- Read-only for the practice; only the Edge Functions write (service role).
create policy marketing_consent_requests_select on public.marketing_consent_requests for select
  using (practice_id = public.current_practice_id());

alter table public.patients drop constraint if exists patients_marketing_consent_source_check;
alter table public.patients add constraint patients_marketing_consent_source_check
  check (marketing_consent_source in ('questionnaire', 'staff', 'email', 'unsubscribe'));

-- Unsubscribing from email (staff "Odjavi", the patient's unsubscribe link, a
-- hard bounce) also withdraws marketing consent — someone who wants no email
-- wants no marketing (Gregor, 2026-10-15). Re-enabling email does NOT restore
-- it; that needs the patient's own confirmation ("Pošlji soglasje").
create or replace function public.withdraw_marketing_on_email_opt_out()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if new.email_opt_out and not coalesce(old.email_opt_out, false) and new.marketing_consent then
    new.marketing_consent := false;
    new.marketing_consent_at := now();
    new.marketing_consent_source := 'unsubscribe';
    new.marketing_consent_text := null;
  end if;
  return new;
end;
$$;

create trigger withdraw_marketing_on_email_opt_out_trigger
  before update of email_opt_out on public.patients
  for each row execute function public.withdraw_marketing_on_email_opt_out();

-- The webhook trigger (037/038) listened to "update OF marketing_consent",
-- which doesn't fire when a BEFORE trigger (above) changes the column. Listen
-- to every update instead; the function itself compares old and new.
drop trigger enqueue_webhook_consent_granted_trigger on public.patients;
create trigger enqueue_webhook_consent_granted_trigger
  after insert or update on public.patients
  for each row execute function public.enqueue_webhook_consent_granted();

alter table public.email_log drop constraint if exists email_log_email_type_check;
alter table public.email_log add constraint email_log_email_type_check check (email_type in (
  'appointment_confirmation',
  'appointment_reminder',
  'appointment_cancelled',
  'appointment_rescheduled',
  'post_visit',
  'recall',
  'health_questionnaire',
  'invoice',
  'aftercare',
  'marketing_consent'
));

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/040_realtime_patient_consents.sql.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['patients', 'marketing_consent_requests'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/042_inbound_api.sql.
-- ---------------------------------------------------------------------------
create table public.api_keys (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  name text not null check (length(trim(name)) between 1 and 80),
  prefix text not null,                    -- first characters, to recognise a key
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  scopes text[] not null check (cardinality(scopes) >= 1 and scopes <@ array['unsubscribe']::text[]),
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  use_count int not null default 0,
  revoked_at timestamptz
);
create index api_keys_practice_id_idx on public.api_keys(practice_id);

alter table public.api_keys enable row level security;
create policy api_keys_select on public.api_keys for select
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy api_keys_insert on public.api_keys for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy api_keys_update on public.api_keys for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy api_keys_delete on public.api_keys for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

-- From the browser only the name can change and the key be revoked; the hash,
-- scopes and usage stay as created (usage is written by the function).
create or replace function public.guard_api_key_changes()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if auth.role() = 'service_role' then
    return new;
  end if;
  if new.key_hash <> old.key_hash or new.prefix <> old.prefix or new.scopes <> old.scopes
     or new.practice_id <> old.practice_id or new.use_count <> old.use_count
     or new.last_used_at is distinct from old.last_used_at then
    raise exception 'api_key_immutable';
  end if;
  if old.revoked_at is not null and new.revoked_at is null then
    raise exception 'api_key_revoked';
  end if;
  return new;
end;
$$;
create trigger guard_api_key_changes_trigger
  before update on public.api_keys
  for each row execute function public.guard_api_key_changes();

alter table public.patients drop constraint if exists patients_marketing_consent_source_check;
alter table public.patients add constraint patients_marketing_consent_source_check
  check (marketing_consent_source in ('questionnaire', 'staff', 'email', 'unsubscribe', 'api'));

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/043_remove_tags_add_email_sent.sql
-- (041's tags are not baked in — 043 removed them again).
-- ---------------------------------------------------------------------------
-- ---- Remove tags (041) -------------------------------------------------------------
select cron.unschedule(jobid) from cron.job where jobname = 'refresh-activity-tags';
drop trigger if exists tag_patient_on_invoice_issued_trigger on public.invoices;
drop table if exists public.patient_tags;
drop table if exists public.tags;
drop function if exists public.tag_patient_on_invoice_issued();
drop function if exists public.refresh_activity_tags();
drop function if exists public.ensure_auto_tag(uuid, text, text);
drop function if exists public.enqueue_webhook_tag_change();
drop function if exists public.kick_webhooks_after_statement();
drop function if exists public.set_patient_tag_practice_id();
drop function if exists public.guard_tag_changes();

delete from public.webhook_deliveries where event in ('tag_added', 'tag_removed');
alter table public.webhook_deliveries drop column if exists tag_id;
alter table public.webhook_deliveries drop column if exists tag_name;

-- ---- email_sent ------------------------------------------------------------------------
alter table public.webhooks drop constraint if exists webhooks_events_check;
update public.webhooks
  set events = array(select e from unnest(events) e where e in ('consent_granted', 'consent_withdrawn'))
  where events && array['tag_added', 'tag_removed'];
-- A webhook that only had tag events keeps a valid event but is switched off.
update public.webhooks set events = array['consent_granted'], enabled = false where cardinality(events) = 0;
alter table public.webhooks add constraint webhooks_events_check
  check (cardinality(events) >= 1 and events <@ array['consent_granted', 'consent_withdrawn', 'email_sent']::text[]);

-- Which email types fire email_sent for this webhook (email_log.email_type).
alter table public.webhooks add column if not exists email_types text[] not null default '{}';

alter table public.webhook_deliveries drop constraint if exists webhook_deliveries_event_check;
alter table public.webhook_deliveries add constraint webhook_deliveries_event_check
  check (event in ('consent_granted', 'consent_withdrawn', 'email_sent', 'test'));
alter table public.webhook_deliveries add column if not exists email_type text;

-- An email logged as sent to a consented patient → queue for the webhooks that
-- ticked its type.
create or replace function public.enqueue_webhook_email_sent()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_count int;
begin
  if new.status <> 'sent' or new.patient_id is null then
    return new;
  end if;
  if not exists (select 1 from public.patients where id = new.patient_id and marketing_consent) then
    return new;
  end if;
  insert into public.webhook_deliveries (practice_id, webhook_id, event, origin, patient_id, email_type)
  select w.practice_id, w.id, 'email_sent', 'trigger', new.patient_id, new.email_type
  from public.webhooks w
  join public.patients p on p.id = new.patient_id and p.practice_id = w.practice_id
  where w.enabled and 'email_sent' = any(w.events) and new.email_type = any(w.email_types);
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform public.kick_webhook_delivery();
  end if;
  return new;
end;
$$;

drop trigger if exists enqueue_webhook_email_sent_trigger on public.email_log;
create trigger enqueue_webhook_email_sent_trigger
  after insert on public.email_log
  for each row execute function public.enqueue_webhook_email_sent();

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/045_voice_aliases.sql.
-- ---------------------------------------------------------------------------
create table public.voice_aliases (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  heard text not null check (heard = lower(heard) and length(heard) between 1 and 60),
  meaning text not null check (length(meaning) between 1 and 40),
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (practice_id, heard)
);
create index voice_aliases_practice_id_idx on public.voice_aliases(practice_id);

alter table public.voice_aliases enable row level security;
create policy voice_aliases_select on public.voice_aliases for select
  using (practice_id = public.current_practice_id());
create policy voice_aliases_insert on public.voice_aliases for insert
  with check (practice_id = public.current_practice_id());
create policy voice_aliases_update on public.voice_aliases for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy voice_aliases_delete on public.voice_aliases for delete
  using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/046_team_and_rooms.sql.
-- ---------------------------------------------------------------------------
create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  name text not null check (length(trim(name)) between 1 and 60),
  sort_order integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index rooms_practice_id_idx on public.rooms(practice_id);

alter table public.rooms enable row level security;
create policy rooms_select on public.rooms for select
  using (practice_id = public.current_practice_id());
create policy rooms_insert on public.rooms for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy rooms_update on public.rooms for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy rooms_delete on public.rooms for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

-- Team members. A therapist row is a person who treats or assists; a login
-- (practice_members) is optional and linked by user_id — reception has a login
-- but no row here, an assistant may have a row but no login.
alter table public.therapists
  add column title text check (title is null or length(title) <= 60),
  add column kind text not null default 'dentist'
    check (kind in ('dentist', 'specialist', 'hygienist', 'assistant')),
  add column user_id uuid references auth.users(id) on delete set null,
  add column room_id uuid references public.rooms(id) on delete set null,
  add column sort_order integer not null default 0,
  add column archived_at timestamptz;
create unique index therapists_practice_user_unique
  on public.therapists(practice_id, user_id) where user_id is not null;

-- A therapist's room and login must belong to the same practice
-- (practice_members is only readable row-by-own-row, hence security definer).
create or replace function public.check_therapist_refs()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if new.room_id is not null and not exists (
    select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id
  ) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.';
  end if;
  if new.user_id is not null and not exists (
    select 1 from public.practice_members where user_id = new.user_id and practice_id = new.practice_id
  ) then
    raise exception 'Uporabnik ni član te ordinacije.';
  end if;
  return new;
end;
$$;
create trigger check_therapist_refs_trigger
  before insert or update of room_id, user_id, practice_id on public.therapists
  for each row execute function public.check_therapist_refs();

drop policy therapists_insert on public.therapists;
drop policy therapists_update on public.therapists;
drop policy therapists_delete on public.therapists;
create policy therapists_insert on public.therapists for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapists_update on public.therapists for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapists_delete on public.therapists for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

-- "Izbran terapevt" on the patient record becomes a pick from the team. The
-- old free-text assigned_dentist stays (the app writes the name there too, so
-- older app versions still show it).
alter table public.patients
  add column assigned_therapist_id uuid references public.therapists(id) on delete set null;

create or replace function public.check_patient_therapist()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if new.assigned_therapist_id is not null and not exists (
    select 1 from public.therapists where id = new.assigned_therapist_id and practice_id = new.practice_id
  ) then
    raise exception 'Terapevt ne pripada tej ordinaciji.';
  end if;
  return new;
end;
$$;
create trigger check_patient_therapist_trigger
  before insert or update of assigned_therapist_id, practice_id on public.patients
  for each row execute function public.check_patient_therapist();

-- Backfill: link where the typed name matches exactly one therapist.
update public.patients p
set assigned_therapist_id = t.id
from public.therapists t
where p.assigned_therapist_id is null
  and p.assigned_dentist is not null
  and t.practice_id = p.practice_id
  and lower(trim(t.name)) = lower(trim(p.assigned_dentist))
  and (select count(*) from public.therapists t2
       where t2.practice_id = p.practice_id and lower(trim(t2.name)) = lower(trim(p.assigned_dentist))) = 1;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/047_working_hours.sql.
-- ---------------------------------------------------------------------------
alter table public.therapists
  add column alternating_weeks boolean not null default false;

create table public.therapist_hours (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  therapist_id uuid not null references public.therapists(id) on delete cascade,
  -- 'all' unless the therapist works alternating weeks ('odd' / 'even' ISO week).
  week_parity text not null default 'all' check (week_parity in ('all', 'odd', 'even')),
  weekday smallint not null check (weekday between 1 and 7), -- 1 = Monday (ISO)
  start_time time not null,
  end_time time not null,
  check (end_time > start_time),
  created_at timestamptz not null default now()
);
create index therapist_hours_therapist_idx on public.therapist_hours(therapist_id);

create table public.therapist_day_hours (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  therapist_id uuid not null references public.therapists(id) on delete cascade,
  date date not null,
  start_time time not null,
  end_time time not null,
  check (end_time > start_time),
  note text check (note is null or length(note) <= 200),
  created_at timestamptz not null default now()
);
create index therapist_day_hours_therapist_date_idx on public.therapist_day_hours(therapist_id, date);

create table public.therapist_absences (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  therapist_id uuid not null references public.therapists(id) on delete cascade,
  date_from date not null,
  date_to date not null,
  check (date_to >= date_from),
  reason text not null default 'dopust' check (reason in ('dopust', 'bolniska', 'izobrazevanje', 'drugo')),
  note text check (note is null or length(note) <= 200),
  created_at timestamptz not null default now()
);
create index therapist_absences_therapist_idx on public.therapist_absences(therapist_id, date_from);

create or replace function public.set_practice_id_from_therapist()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  select practice_id into new.practice_id from public.therapists where id = new.therapist_id;
  if new.practice_id is null then
    raise exception 'Terapevt ne obstaja.';
  end if;
  return new;
end;
$$;

create trigger set_therapist_hours_practice_id before insert or update on public.therapist_hours
  for each row execute function public.set_practice_id_from_therapist();
create trigger set_therapist_day_hours_practice_id before insert or update on public.therapist_day_hours
  for each row execute function public.set_practice_id_from_therapist();
create trigger set_therapist_absences_practice_id before insert or update on public.therapist_absences
  for each row execute function public.set_practice_id_from_therapist();

alter table public.therapist_hours enable row level security;
alter table public.therapist_day_hours enable row level security;
alter table public.therapist_absences enable row level security;

create policy therapist_hours_select on public.therapist_hours for select
  using (practice_id = public.current_practice_id());
create policy therapist_hours_insert on public.therapist_hours for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_hours_update on public.therapist_hours for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_hours_delete on public.therapist_hours for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

create policy therapist_day_hours_select on public.therapist_day_hours for select
  using (practice_id = public.current_practice_id());
create policy therapist_day_hours_insert on public.therapist_day_hours for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_day_hours_update on public.therapist_day_hours for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_day_hours_delete on public.therapist_day_hours for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

create policy therapist_absences_select on public.therapist_absences for select
  using (practice_id = public.current_practice_id());
create policy therapist_absences_insert on public.therapist_absences for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_absences_update on public.therapist_absences for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_absences_delete on public.therapist_absences for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/048_practice_hours.sql.
-- ---------------------------------------------------------------------------
create table public.practice_hours (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  weekday smallint not null check (weekday between 1 and 7), -- 1 = Monday (ISO)
  start_time time not null,
  end_time time not null,
  check (end_time > start_time),
  created_at timestamptz not null default now()
);
create index practice_hours_practice_idx on public.practice_hours(practice_id);

create table public.practice_closed_days (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  date_from date not null,
  date_to date not null,
  check (date_to >= date_from),
  note text check (note is null or length(note) <= 200),
  created_at timestamptz not null default now()
);
create index practice_closed_days_practice_idx on public.practice_closed_days(practice_id, date_from);

create table public.practice_settings (
  practice_id uuid primary key references public.practices(id),
  block_outside_hours boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Root tables: the client sets practice_id. Everyone reads, owners write.
alter table public.practice_hours enable row level security;
alter table public.practice_closed_days enable row level security;
alter table public.practice_settings enable row level security;

create policy practice_hours_select on public.practice_hours for select
  using (practice_id = public.current_practice_id());
create policy practice_hours_insert on public.practice_hours for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy practice_hours_update on public.practice_hours for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy practice_hours_delete on public.practice_hours for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

create policy practice_closed_days_select on public.practice_closed_days for select
  using (practice_id = public.current_practice_id());
create policy practice_closed_days_insert on public.practice_closed_days for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy practice_closed_days_update on public.practice_closed_days for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy practice_closed_days_delete on public.practice_closed_days for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

create policy practice_settings_select on public.practice_settings for select
  using (practice_id = public.current_practice_id());
create policy practice_settings_insert on public.practice_settings for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy practice_settings_update on public.practice_settings for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy practice_settings_delete on public.practice_settings for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

alter table public.appointments
  add column source text not null default 'staff' check (source in ('staff', 'online'));

-- True when [p_start, p_end) lies inside one clinic period on one day
-- (Europe/Ljubljana time) and the clinic isn't closed that day. A practice
-- with no hours set accepts everything.
create or replace function public.within_practice_hours(p_practice_id uuid, p_start timestamptz, p_end timestamptz)
returns boolean
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  ls timestamp := p_start at time zone 'Europe/Ljubljana';
  le timestamp := p_end at time zone 'Europe/Ljubljana';
begin
  if not exists (select 1 from public.practice_hours where practice_id = p_practice_id) then
    return true;
  end if;
  if ls::date <> (le - interval '1 microsecond')::date then
    return false; -- spans midnight
  end if;
  if exists (
    select 1 from public.practice_closed_days
    where practice_id = p_practice_id and ls::date between date_from and date_to
  ) then
    return false;
  end if;
  return exists (
    select 1 from public.practice_hours
    where practice_id = p_practice_id
      and weekday = extract(isodow from ls)
      and start_time <= ls::time
      and (case when le::time = time '00:00' then time '24:00' else le::time end) <= end_time
  );
end;
$$;
revoke all on function public.within_practice_hours(uuid, timestamptz, timestamptz) from public;

-- Runs before set_appointment_practice_id_trigger (alphabetical), so the
-- practice is read from the patient, not from new.practice_id.
create or replace function public.check_appointment_hours()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
  v_block boolean;
begin
  if new.status = 'cancelled' then
    return new;
  end if;
  select practice_id into v_practice from public.patients where id = new.patient_id;
  if v_practice is null or public.within_practice_hours(v_practice, new.starts_at, new.ends_at) then
    return new;
  end if;
  if new.source = 'online' then
    raise exception 'Termin je izven delovnega časa ambulante.' using errcode = 'P0001';
  end if;
  select block_outside_hours into v_block from public.practice_settings where practice_id = v_practice;
  if coalesce(v_block, false) then
    raise exception 'Naročanje izven delovnega časa ambulante ni mogoče.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger check_appointment_hours_trigger
  before insert or update of starts_at, ends_at, source on public.appointments
  for each row execute function public.check_appointment_hours();


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/049_closed_days_yearly.sql.
-- ---------------------------------------------------------------------------
alter table public.practice_closed_days
  add column repeat_yearly boolean not null default false;
alter table public.practice_closed_days
  add constraint practice_closed_days_yearly_span
  check (not repeat_yearly or date_to < date_from + interval '1 year');

-- Is the clinic closed on this date (one-off or yearly entry)?
create or replace function public.practice_closed_on(p_practice_id uuid, p_date date)
returns boolean
language sql stable security definer set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.practice_closed_days c
    where c.practice_id = p_practice_id
      and (
        (not c.repeat_yearly and p_date between c.date_from and c.date_to)
        or (
          c.repeat_yearly and p_date >= c.date_from
          and case
            when to_char(c.date_from, 'MMDD') <= to_char(c.date_to, 'MMDD')
              then to_char(p_date, 'MMDD') between to_char(c.date_from, 'MMDD') and to_char(c.date_to, 'MMDD')
            else to_char(p_date, 'MMDD') >= to_char(c.date_from, 'MMDD')
              or to_char(p_date, 'MMDD') <= to_char(c.date_to, 'MMDD')
          end
        )
      )
  )
$$;
revoke all on function public.practice_closed_on(uuid, date) from public;

-- Same as 048, the closed-day test now via practice_closed_on().
create or replace function public.within_practice_hours(p_practice_id uuid, p_start timestamptz, p_end timestamptz)
returns boolean
language plpgsql stable security definer set search_path = public, pg_temp
as $$
declare
  ls timestamp := p_start at time zone 'Europe/Ljubljana';
  le timestamp := p_end at time zone 'Europe/Ljubljana';
begin
  if not exists (select 1 from public.practice_hours where practice_id = p_practice_id) then
    return true;
  end if;
  if ls::date <> (le - interval '1 microsecond')::date then
    return false; -- spans midnight
  end if;
  if public.practice_closed_on(p_practice_id, ls::date) then
    return false;
  end if;
  return exists (
    select 1 from public.practice_hours
    where practice_id = p_practice_id
      and weekday = extract(isodow from ls)
      and start_time <= ls::time
      and (case when le::time = time '00:00' then time '24:00' else le::time end) <= end_time
  );
end;
$$;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/050_online_booking.sql.
-- ---------------------------------------------------------------------------
alter table public.patients alter column dob drop not null;
alter table public.patients
  add column source text not null default 'staff' check (source in ('staff', 'online'));

create table public.online_booking_settings (
  practice_id uuid primary key references public.practices(id),
  enabled boolean not null default false,
  -- Public, unguessable id in the embed URL (?k=…); identifies the practice.
  public_key text not null unique default replace(gen_random_uuid()::text, '-', ''),
  booking_window_days smallint not null default 28 check (booking_window_days between 1 and 180),
  min_notice_hours smallint not null default 24 check (min_notice_hours between 0 and 336),
  slot_step_minutes smallint not null default 15 check (slot_step_minutes in (5, 10, 15, 20, 30, 60)),
  consent_text text check (consent_text is null or length(consent_text) <= 1000),
  privacy_policy_url text check (privacy_policy_url is null or privacy_policy_url ~ '^https://'),
  phone text check (phone is null or length(phone) <= 40), -- "pokličite nas" in the form
  updated_at timestamptz not null default now()
);

create table public.online_visit_types (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  name text not null check (length(trim(name)) between 1 and 80),
  description text check (description is null or length(description) <= 300),
  duration_minutes smallint not null check (duration_minutes between 5 and 480),
  active boolean not null default true,
  sort_order integer not null default 0,
  created_at timestamptz not null default now()
);
create index online_visit_types_practice_idx on public.online_visit_types(practice_id);

create table public.online_visit_type_therapists (
  visit_type_id uuid not null references public.online_visit_types(id) on delete cascade,
  therapist_id uuid not null references public.therapists(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  primary key (visit_type_id, therapist_id)
);

-- Both ends must belong to the inserting practice (same idea as
-- check_therapist_refs).
create or replace function public.check_online_visit_type_therapist()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not exists (select 1 from public.online_visit_types where id = new.visit_type_id and practice_id = new.practice_id)
     or not exists (select 1 from public.therapists where id = new.therapist_id and practice_id = new.practice_id) then
    raise exception 'Vrsta obiska in terapevt morata pripadati isti ordinaciji.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;
create trigger check_online_visit_type_therapist_trigger
  before insert or update on public.online_visit_type_therapists
  for each row execute function public.check_online_visit_type_therapist();

alter table public.appointments
  add column online_visit_type_id uuid references public.online_visit_types(id) on delete set null;

-- Written only by the Edge Function (service role) — no client write policies.
create table public.online_booking_consents (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  patient_id uuid references public.patients(id) on delete set null,
  appointment_id uuid references public.appointments(id) on delete set null,
  consent_text text not null,
  privacy_policy_url text,
  ip_hash text,
  created_at timestamptz not null default now()
);
create index online_booking_consents_practice_idx on public.online_booking_consents(practice_id, created_at);

-- Rate limiting for the public endpoint (hashed IP, no personal data).
-- Service role only.
create table public.online_booking_attempts (
  id bigint generated always as identity primary key,
  ip_hash text not null,
  kind text not null check (kind in ('slots', 'book', 'code_send', 'code_check')), -- 089: email code
  created_at timestamptz not null default now()
);
create index online_booking_attempts_ip_idx on public.online_booking_attempts(ip_hash, created_at);

alter table public.online_booking_settings enable row level security;
alter table public.online_visit_types enable row level security;
alter table public.online_visit_type_therapists enable row level security;
alter table public.online_booking_consents enable row level security;
alter table public.online_booking_attempts enable row level security; -- no policies

-- Everyone in the practice reads, owners write.
create policy online_booking_settings_select on public.online_booking_settings for select
  using (practice_id = public.current_practice_id());
create policy online_booking_settings_insert on public.online_booking_settings for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy online_booking_settings_update on public.online_booking_settings for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy online_booking_settings_delete on public.online_booking_settings for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

create policy online_visit_types_select on public.online_visit_types for select
  using (practice_id = public.current_practice_id());
create policy online_visit_types_insert on public.online_visit_types for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy online_visit_types_update on public.online_visit_types for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy online_visit_types_delete on public.online_visit_types for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

create policy online_visit_type_therapists_select on public.online_visit_type_therapists for select
  using (practice_id = public.current_practice_id());
create policy online_visit_type_therapists_insert on public.online_visit_type_therapists for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy online_visit_type_therapists_delete on public.online_visit_type_therapists for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

create policy online_booking_consents_select on public.online_booking_consents for select
  using (practice_id = public.current_practice_id());

-- Starter visit types (the current widget's two) for every existing practice.
insert into public.online_visit_types (practice_id, name, duration_minutes, sort_order)
select p.id, v.name, v.duration, v.sort_order
from public.practices p
cross join (values ('Pregled', 30, 10), ('Čiščenje zobnega kamna', 45, 20)) as v(name, duration, sort_order);


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/051_appointment_durations.sql.
-- ---------------------------------------------------------------------------
alter table public.practice_settings
  add column appointment_durations smallint[]
  check (
    appointment_durations is null
    or (
      cardinality(appointment_durations) between 1 and 20
      and 5 <= all (appointment_durations)
      and 480 >= all (appointment_durations)
    )
  );


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/052_appointment_confirm_token.sql.
-- ---------------------------------------------------------------------------
alter table public.appointments
  add column confirm_token text unique check (confirm_token is null or length(confirm_token) between 8 and 64);


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/053_reminder_email_before_sms.sql.
-- ---------------------------------------------------------------------------
alter table public.email_templates
  add constraint email_templates_reminder_before_sms check (
    template_key <> 'appointment_reminder'
    or coalesce(timing_value, 2) > 2
    or (coalesce(timing_value, 2) = 2 and coalesce(send_hour, 9) < 14)
  );


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/054_reminder_report.sql.
-- ---------------------------------------------------------------------------
alter table public.practice_settings
  add column reminder_report_enabled boolean not null default true,
  add column reminder_report_email text
    check (reminder_report_email is null or reminder_report_email ~ '^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$'),
  add column reminder_report_last_sent date;

-- Hourly, like the other email jobs; the function itself waits for 17:00
-- Ljubljana (pg_cron has no time zones).
select cron.schedule(
  'send-reminder-report-hourly',
  '0 * * * *',
  $$
  select net.http_post(
    url := public.edge_function_url('send-reminder-report'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := '{}'::jsonb
  );
  $$
);


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/055_confirm_request_and_contact_email.sql.
-- ---------------------------------------------------------------------------
-- ---- 1. Contact email
create or replace function public.set_practice_contact_email(p_email text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_email text := nullif(trim(p_email), '');
begin
  if public.current_practice_role() is distinct from 'owner' then
    raise exception 'Samo lastnik lahko spremeni kontaktni naslov.' using errcode = '42501';
  end if;
  if v_email is not null and v_email !~ '^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$' then
    raise exception 'E-poštni naslov ni pravilen.' using errcode = '22023';
  end if;
  update public.practices set contact_email = lower(v_email) where id = public.current_practice_id();
end;
$$;
revoke all on function public.set_practice_contact_email(text) from public;
grant execute on function public.set_practice_contact_email(text) to authenticated;

-- ---- 2. Confirmation request
alter table public.appointments add column confirm_requested_at timestamptz;

drop index public.appointment_reminders_appointment_id_idx;
create index appointment_reminders_appointment_id_idx on public.appointment_reminders(appointment_id, sent_at);
-- The SMS now carries the appointment's own token (052), so a second SMS for
-- the same appointment repeats it.
alter table public.appointment_reminders drop constraint appointment_reminders_confirm_token_key;
create index appointment_reminders_confirm_token_idx on public.appointment_reminders(confirm_token);

drop index public.email_log_appointment_id_email_type_idx;
create unique index email_log_appointment_id_email_type_idx
  on public.email_log(appointment_id, email_type)
  where appointment_id is not null and email_type not in ('appointment_rescheduled', 'appointment_reminder');
create index email_log_appointment_reminder_idx
  on public.email_log(appointment_id, sent_at)
  where email_type = 'appointment_reminder';

-- Ticking the box (insert or update) sends the reminder email right away.
create or replace function public.send_confirm_request_email()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if new.confirm_requested_at is not null
     and (tg_op = 'INSERT' or new.confirm_requested_at is distinct from old.confirm_requested_at) then
    perform net.http_post(
      url := public.edge_function_url('send-appointment-reminder-emails'),
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
      ),
      body := jsonb_build_object('appointmentId', new.id)
    );
  end if;
  return new;
end;
$$;
create trigger send_confirm_request_email_trigger
  after insert or update of confirm_requested_at on public.appointments
  for each row execute function public.send_confirm_request_email();

-- The SMS job runs every 15 minutes (the 2-hour SMS shouldn't wait up to an
-- hour); its regular 14:00 send still happens once — it skips appointments
-- that already got an SMS.
select cron.alter_job(
  (select jobid from cron.job where jobname = 'send-appointment-reminders-hourly'),
  schedule := '*/15 * * * *'
);


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/056_signed_visits_and_audit_log.sql.
-- ---------------------------------------------------------------------------
-- Signed visits and the audit log (Gregor, 2026-11-12; roadmap item 1).
--
-- 1. SIGNED VISITS. The dentist ends a visit with "Podpiši": the visit's
--    record (visits.notes, the "Zapis obiska") and every tooth_records row
--    of that visit are locked from then on — nothing, not even the service
--    role, can change or delete them. A correction is a visible addendum
--    (visit_addenda), which can't be changed or deleted either. Signing goes
--    through sign_visit() so who signed and when can't be faked.
--    Closed but unsigned visits stay as they were (editable in the database,
--    listed as "Nepodpisano" in the app until signed).
--
-- 2. AUDIT LOG. audit_log records who created, changed or deleted patient
--    data (database triggers — can't be skipped by the app) and who viewed,
--    printed or emailed it (log_patient_access(), called by the app). Rows
--    can't be changed or deleted by anyone; only owners can read their own
--    practice's log. Changed rows store the names of the changed fields,
--    never the values (the log must not become a second copy of the record).
--
-- Additive for older app versions: the only behaviour change they can see is
-- that a signed visit can't be written to, and they never sign.

-- ---------------------------------------------------------------- 1. Signing
alter table public.visits
  add column signed_at timestamptz,
  add column signed_by uuid references auth.users(id),
  add column signed_by_name text;

create index visits_unsigned_idx on public.visits(practice_id) where signed_at is null and closed_at is not null;

-- A signed visit never changes again; signing itself (signed_at null → set)
-- is the one allowed update.
create or replace function public.guard_signed_visit()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if old.signed_at is not null then
      raise exception 'Podpisanega obiska ni mogoče izbrisati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if old.signed_at is not null then
    raise exception 'Obisk je podpisan in ga ni mogoče spreminjati — dodajte dopolnilo.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger guard_signed_visit_trigger
  before update or delete on public.visits
  for each row execute function public.guard_signed_visit();

create or replace function public.guard_signed_tooth_record()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
declare
  v_visit uuid := case when tg_op = 'DELETE' then old.visit_id else new.visit_id end;
begin
  if exists (select 1 from public.visits where id = v_visit and signed_at is not null)
     or (tg_op = 'UPDATE' and exists (select 1 from public.visits where id = old.visit_id and signed_at is not null)) then
    raise exception 'Obisk je podpisan in ga ni mogoče spreminjati — dodajte dopolnilo.' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
create trigger guard_signed_tooth_record_trigger
  before insert or update or delete on public.tooth_records
  for each row execute function public.guard_signed_tooth_record();

-- The signer's name as shown on the record: Moj profil name, else the login.
create or replace function public.current_user_display_name()
returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select coalesce(
    nullif(trim((select full_name from public.user_profiles where user_id = auth.uid())), ''),
    (select email from auth.users where id = auth.uid())
  )
$$;
revoke all on function public.current_user_display_name() from public;

-- Signs a visit of the caller's practice: saves the visit record text, closes
-- the visit if still open, records who and when. Refuses an empty visit.
create or replace function public.sign_visit(p_visit_id uuid, p_note text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_visit public.visits%rowtype;
  v_note text := nullif(trim(p_note), '');
begin
  select * into v_visit from public.visits where id = p_visit_id for update;
  if not found or v_visit.practice_id is distinct from public.current_practice_id() then
    raise exception 'Obiska ni mogoče najti.' using errcode = '42501';
  end if;
  if v_visit.signed_at is not null then
    raise exception 'Obisk je že podpisan.' using errcode = '22023';
  end if;
  if v_note is not null and length(v_note) > 20000 then
    raise exception 'Zapis obiska je predolg.' using errcode = '22023';
  end if;
  if v_note is null
     and not exists (select 1 from public.tooth_records where visit_id = p_visit_id)
     and not exists (select 1 from public.material_usages where visit_id = p_visit_id) then
    raise exception 'Obisk nima vpisov — ni česa podpisati.' using errcode = '22023';
  end if;
  update public.visits
     set notes = v_note,
         closed_at = coalesce(closed_at, now()),
         signed_at = now(),
         signed_by = auth.uid(),
         signed_by_name = public.current_user_display_name()
   where id = p_visit_id;
end;
$$;
revoke all on function public.sign_visit(uuid, text) from public;
grant execute on function public.sign_visit(uuid, text) to authenticated;

-- Addenda to a signed visit: append-only.
create table public.visit_addenda (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  visit_id uuid not null references public.visits(id),
  body text not null check (length(trim(body)) between 1 and 20000),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  created_by_name text
);
create index visit_addenda_visit_id_idx on public.visit_addenda(visit_id);
alter table public.visit_addenda enable row level security;
create policy visit_addenda_select on public.visit_addenda for select
  using (practice_id = public.current_practice_id());
-- No insert/update/delete policies: add_visit_addendum() is the only way in.

create or replace function public.guard_visit_addendum()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  raise exception 'Dopolnila ni mogoče spreminjati ali izbrisati.' using errcode = '42501';
end;
$$;
create trigger guard_visit_addendum_trigger
  before update or delete on public.visit_addenda
  for each row execute function public.guard_visit_addendum();

create or replace function public.add_visit_addendum(p_visit_id uuid, p_body text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_visit public.visits%rowtype;
  v_id uuid;
begin
  select * into v_visit from public.visits where id = p_visit_id;
  if not found or v_visit.practice_id is distinct from public.current_practice_id() then
    raise exception 'Obiska ni mogoče najti.' using errcode = '42501';
  end if;
  if v_visit.signed_at is null then
    raise exception 'Dopolnilo je mogoče dodati le podpisanemu obisku.' using errcode = '22023';
  end if;
  if p_body is null or length(trim(p_body)) = 0 then
    raise exception 'Dopolnilo je prazno.' using errcode = '22023';
  end if;
  insert into public.visit_addenda (practice_id, visit_id, body, created_by, created_by_name)
  values (v_visit.practice_id, p_visit_id, trim(p_body), auth.uid(), public.current_user_display_name())
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.add_visit_addendum(uuid, text) from public;
grant execute on function public.add_visit_addendum(uuid, text) to authenticated;

-- ---------------------------------------------------------------- 2. Audit log
create table public.audit_log (
  id bigint generated always as identity primary key,
  practice_id uuid not null references public.practices(id),
  occurred_at timestamptz not null default now(),
  user_id uuid,
  -- The login's email, or 'sistem' for automatic work (reminders, online
  -- booking, delivery reports …).
  actor text not null,
  action text not null check (action in ('insert', 'update', 'delete', 'view', 'print', 'email', 'sign', 'addendum')),
  entity text not null,
  record_id text,
  patient_id uuid,
  details jsonb
);
create index audit_log_practice_time_idx on public.audit_log(practice_id, occurred_at desc);
create index audit_log_patient_idx on public.audit_log(practice_id, patient_id, occurred_at desc);
alter table public.audit_log enable row level security;
create policy audit_log_select on public.audit_log for select
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
-- No write policies: only the triggers and log_patient_access() below write.

create or replace function public.guard_audit_log()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  raise exception 'Revizijske sledi ni mogoče spreminjati ali brisati.' using errcode = '42501';
end;
$$;
create trigger guard_audit_log_trigger
  before update or delete on public.audit_log
  for each row execute function public.guard_audit_log();

create or replace function public.audit_actor()
returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select coalesce((select email from auth.users where id = auth.uid()), 'sistem')
$$;
revoke all on function public.audit_actor() from public;

-- One trigger function for every audited table; it knows how each table
-- reaches its patient.
create or replace function public.audit_row_change()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_changed text[];
  v_patient uuid;
  v_action text := lower(tg_op);
begin
  if tg_op = 'UPDATE' then
    select array_agg(key order by key) into v_changed
      from jsonb_each(v_row) n
     where n.value is distinct from (v_old -> n.key);
    if v_changed is null then
      return null;  -- nothing actually changed
    end if;
    -- Signing is its own action, not a plain update.
    if tg_table_name = 'visits' and (v_old ->> 'signed_at') is null and (v_row ->> 'signed_at') is not null then
      v_action := 'sign';
    end if;
  end if;

  v_patient := case tg_table_name
    when 'patients' then (v_row ->> 'id')::uuid
    when 'tooth_records' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    when 'visit_addenda' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    else (v_row ->> 'patient_id')::uuid
  end;
  if tg_table_name = 'visit_addenda' then v_action := 'addendum'; end if;

  insert into public.audit_log (practice_id, user_id, actor, action, entity, record_id, patient_id, details)
  values (
    (v_row ->> 'practice_id')::uuid,
    auth.uid(),
    public.audit_actor(),
    v_action,
    tg_table_name,
    v_row ->> 'id',
    v_patient,
    case
      when tg_table_name = 'tooth_records' then jsonb_build_object('tooth', v_row ->> 'tooth_id', 'fields', to_jsonb(v_changed))
      when v_changed is not null then jsonb_build_object('fields', to_jsonb(v_changed))
    end
  );
  return null;
end;
$$;

create trigger audit_patients after insert or update or delete on public.patients
  for each row execute function public.audit_row_change();
create trigger audit_visits after insert or update or delete on public.visits
  for each row execute function public.audit_row_change();
create trigger audit_tooth_records after insert or update or delete on public.tooth_records
  for each row execute function public.audit_row_change();
create trigger audit_appointments after insert or update or delete on public.appointments
  for each row execute function public.audit_row_change();
create trigger audit_health_questionnaires after insert or update or delete on public.health_questionnaires
  for each row execute function public.audit_row_change();
create trigger audit_invoices after insert or update or delete on public.invoices
  for each row execute function public.audit_row_change();
create trigger audit_visit_addenda after insert on public.visit_addenda
  for each row execute function public.audit_row_change();

-- Views, printouts and emails, reported by the app.
create or replace function public.log_patient_access(p_patient_id uuid, p_action text, p_details jsonb default null)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
begin
  if p_action not in ('view', 'print', 'email') then
    raise exception 'Neznano dejanje.' using errcode = '22023';
  end if;
  select practice_id into v_practice from public.patients where id = p_patient_id;
  if v_practice is null or v_practice is distinct from public.current_practice_id() then
    raise exception 'Pacienta ni mogoče najti.' using errcode = '42501';
  end if;
  insert into public.audit_log (practice_id, user_id, actor, action, entity, record_id, patient_id, details)
  values (v_practice, auth.uid(), public.audit_actor(), p_action, 'patients', p_patient_id::text, p_patient_id,
          case when p_details is not null and length(p_details::text) <= 2000 then p_details end);
end;
$$;
revoke all on function public.log_patient_access(uuid, text, jsonb) from public;
grant execute on function public.log_patient_access(uuid, text, jsonb) to authenticated;



-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/057_audit_log_less_noise.sql.
-- ---------------------------------------------------------------------------
-- Less noise in the audit log (Gregor, 2026-11-12). Two technical events of
-- the visit lifecycle are no longer logged:
--   * a visit being created — the app opens an empty visit every time a
--     patient's record is opened (and right after signing); it only matters
--     once something is recorded in it, and that is logged;
--   * a visit being closed (closed_at only) — happens on leaving the record.
-- Signing a visit, its record text and every chart change stay logged.
-- Only the trigger function changes; additive for every app version.

create or replace function public.audit_row_change()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_changed text[];
  v_patient uuid;
  v_action text := lower(tg_op);
begin
  if tg_table_name = 'visits' and tg_op = 'INSERT' then
    return null;  -- an empty visit being opened
  end if;
  if tg_op = 'UPDATE' then
    select array_agg(key order by key) into v_changed
      from jsonb_each(v_row) n
     where n.value is distinct from (v_old -> n.key);
    if v_changed is null then
      return null;  -- nothing actually changed
    end if;
    if tg_table_name = 'visits' and v_changed <@ array['closed_at'] then
      return null;  -- the visit being closed on leaving the record
    end if;
    -- Signing is its own action, not a plain update.
    if tg_table_name = 'visits' and (v_old ->> 'signed_at') is null and (v_row ->> 'signed_at') is not null then
      v_action := 'sign';
    end if;
  end if;

  v_patient := case tg_table_name
    when 'patients' then (v_row ->> 'id')::uuid
    when 'tooth_records' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    when 'visit_addenda' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    else (v_row ->> 'patient_id')::uuid
  end;
  if tg_table_name = 'visit_addenda' then v_action := 'addendum'; end if;

  insert into public.audit_log (practice_id, user_id, actor, action, entity, record_id, patient_id, details)
  values (
    (v_row ->> 'practice_id')::uuid,
    auth.uid(),
    public.audit_actor(),
    v_action,
    tg_table_name,
    v_row ->> 'id',
    v_patient,
    case
      when tg_table_name = 'tooth_records' then jsonb_build_object('tooth', v_row ->> 'tooth_id', 'fields', to_jsonb(v_changed))
      when v_changed is not null then jsonb_build_object('fields', to_jsonb(v_changed))
    end
  );
  return null;
end;
$$;



-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/058_patient_consents.sql.
-- ---------------------------------------------------------------------------
-- Informed consents (soglasja k posegu) — Gregor, 2026-11-12.
--
--   consent_templates  the practice's library of consent forms (editable in
--                      Nastavitve → Soglasja). Every practice starts with six
--                      DRAFT texts written by Claude (needs_review = true) for
--                      the dentist to review before use.
--   patient_consents   one consent for one patient: a frozen copy of the text
--                      (title, body, plus the procedure details staff add,
--                      e.g. "zob 36"), signed by the patient with a drawn
--                      signature — on a tablet in the practice or through an
--                      emailed link (docs/patient-consent.html) — and confirmed
--                      by the dentist who explained it ("Pojasnil").
--
-- A signed consent never changes and can't be deleted; the dentist's
-- confirmation can still be added once afterwards. Signing, confirming and
-- cancelling go through functions so who/when can't be faked; a browser can
-- only create a consent (signature fields forced empty).
-- Additive for older app versions.

-- ---------------------------------------------------------------- Library
create table public.consent_templates (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  title text not null check (length(trim(title)) between 1 and 160),
  -- Plain text like aftercare topics: blank line = paragraph, **bold** the
  -- only markup. Never HTML.
  body text not null default '' check (length(body) <= 30000),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  needs_review boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index consent_templates_practice_id_idx on public.consent_templates(practice_id);
alter table public.consent_templates enable row level security;
create policy consent_templates_select on public.consent_templates for select
  using (practice_id = public.current_practice_id());
create policy consent_templates_insert on public.consent_templates for insert
  with check (practice_id = public.current_practice_id());
create policy consent_templates_update on public.consent_templates for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy consent_templates_delete on public.consent_templates for delete
  using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Consents
create table public.patient_consents (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete cascade,
  template_id uuid references public.consent_templates(id) on delete set null,
  title text not null check (length(trim(title)) between 1 and 160),
  body text not null check (length(body) <= 30000),
  -- What exactly is planned, added by staff (e.g. "zob 36, implantat").
  details text check (details is null or length(details) <= 2000),
  -- The emailed link's credential (64 hex characters).
  token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  expires_at timestamptz not null default (now() + interval '30 days'),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  sent_at timestamptz,
  explained_at timestamptz,
  explained_by uuid references auth.users(id),
  explained_by_name text,
  signed_at timestamptz,
  signed_via text check (signed_via in ('tablet', 'link', 'device')),
  signer_name text check (signer_name is null or length(trim(signer_name)) between 2 and 120),
  -- The drawn signature as a PNG data URL.
  signature_png text check (signature_png is null or (signature_png like 'data:image/png;base64,%' and length(signature_png) <= 400000)),
  signer_user_agent text,
  cancelled_at timestamptz,
  check ((signed_at is null) = (signature_png is null))
);
create index patient_consents_patient_idx on public.patient_consents(patient_id, created_at desc);
create index patient_consents_practice_idx on public.patient_consents(practice_id);
alter table public.patient_consents enable row level security;
create policy patient_consents_select on public.patient_consents for select
  using (practice_id = public.current_practice_id());
create policy patient_consents_insert on public.patient_consents for insert
  with check (practice_id = public.current_practice_id());
-- No update/delete policies: the functions below are the only way to change one.

-- A new consent: practice from the patient, creator from the session, and
-- nothing pre-signed or pre-confirmed.
create or replace function public.prepare_patient_consent()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  select practice_id into new.practice_id from public.patients where id = new.patient_id;
  new.created_by := auth.uid();
  new.created_by_name := public.current_user_display_name();
  new.created_at := now();
  new.sent_at := null;
  new.explained_at := null;
  new.explained_by := null;
  new.explained_by_name := null;
  new.signed_at := null;
  new.signed_via := null;
  new.signer_name := null;
  new.signature_png := null;
  new.signer_user_agent := null;
  new.cancelled_at := null;
  if new.template_id is not null
     and not exists (select 1 from public.consent_templates where id = new.template_id and practice_id = new.practice_id) then
    raise exception 'Predloga soglasja ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger prepare_patient_consent_trigger
  before insert on public.patient_consents
  for each row execute function public.prepare_patient_consent();

-- Signed = frozen. Allowed afterwards: only the dentist's confirmation (once).
create or replace function public.guard_patient_consent()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if old.signed_at is not null then
      raise exception 'Podpisanega soglasja ni mogoče izbrisati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if old.signed_at is not null then
    if old.explained_at is null and new.explained_at is not null
       and (to_jsonb(new) - array['explained_at', 'explained_by', 'explained_by_name'])
           = (to_jsonb(old) - array['explained_at', 'explained_by', 'explained_by_name']) then
      return new;
    end if;
    raise exception 'Soglasje je podpisano in ga ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if old.cancelled_at is not null then
    raise exception 'Soglasje je preklicano.' using errcode = '42501';
  end if;
  if old.explained_at is not null and new.explained_at is distinct from old.explained_at then
    raise exception 'Pojasnilo je že potrjeno.' using errcode = '42501';
  end if;
  -- The text itself never changes once created.
  if new.title is distinct from old.title or new.body is distinct from old.body
     or new.details is distinct from old.details or new.patient_id is distinct from old.patient_id
     or new.practice_id is distinct from old.practice_id or new.token is distinct from old.token then
    raise exception 'Besedila soglasja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger guard_patient_consent_trigger
  before update or delete on public.patient_consents
  for each row execute function public.guard_patient_consent();

-- The dentist confirms they explained the procedure.
create or replace function public.confirm_consent_explained(p_consent_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v public.patient_consents%rowtype;
begin
  select * into v from public.patient_consents where id = p_consent_id;
  if not found or v.practice_id is distinct from public.current_practice_id() then
    raise exception 'Soglasja ni mogoče najti.' using errcode = '42501';
  end if;
  if v.explained_at is not null then return; end if;
  update public.patient_consents
     set explained_at = now(), explained_by = auth.uid(), explained_by_name = public.current_user_display_name()
   where id = p_consent_id;
end;
$$;
revoke all on function public.confirm_consent_explained(uuid) from public;
grant execute on function public.confirm_consent_explained(uuid) to authenticated;

-- Withdrawing an unsigned consent request (the link stops working).
create or replace function public.cancel_patient_consent(p_consent_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v public.patient_consents%rowtype;
begin
  select * into v from public.patient_consents where id = p_consent_id;
  if not found or v.practice_id is distinct from public.current_practice_id() then
    raise exception 'Soglasja ni mogoče najti.' using errcode = '42501';
  end if;
  if v.signed_at is not null then raise exception 'Podpisanega soglasja ni mogoče preklicati.' using errcode = '22023'; end if;
  update public.patient_consents set cancelled_at = now() where id = p_consent_id and cancelled_at is null;
end;
$$;
revoke all on function public.cancel_patient_consent(uuid) from public;
grant execute on function public.cancel_patient_consent(uuid) to authenticated;

-- Audit log (056): consents are patient data; a patient signing one is
-- logged as a signature, like a signed visit.
create or replace function public.audit_row_change()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_changed text[];
  v_patient uuid;
  v_action text := lower(tg_op);
begin
  if tg_table_name = 'visits' and tg_op = 'INSERT' then
    return null;  -- an empty visit being opened
  end if;
  if tg_op = 'UPDATE' then
    select array_agg(key order by key) into v_changed
      from jsonb_each(v_row) n
     where n.value is distinct from (v_old -> n.key);
    if v_changed is null then
      return null;  -- nothing actually changed
    end if;
    if tg_table_name = 'visits' and v_changed <@ array['closed_at'] then
      return null;  -- the visit being closed on leaving the record
    end if;
    -- Signing (a visit, or a patient's consent — 058) is its own action.
    if tg_table_name in ('visits', 'patient_consents') and (v_old ->> 'signed_at') is null and (v_row ->> 'signed_at') is not null then
      v_action := 'sign';
    end if;
  end if;

  v_patient := case tg_table_name
    when 'patients' then (v_row ->> 'id')::uuid
    when 'tooth_records' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    when 'visit_addenda' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    else (v_row ->> 'patient_id')::uuid
  end;
  if tg_table_name = 'visit_addenda' then v_action := 'addendum'; end if;

  insert into public.audit_log (practice_id, user_id, actor, action, entity, record_id, patient_id, details)
  values (
    (v_row ->> 'practice_id')::uuid,
    auth.uid(),
    public.audit_actor(),
    v_action,
    tg_table_name,
    v_row ->> 'id',
    v_patient,
    case
      when tg_table_name = 'tooth_records' then jsonb_build_object('tooth', v_row ->> 'tooth_id', 'fields', to_jsonb(v_changed))
      when v_changed is not null then jsonb_build_object('fields', to_jsonb(v_changed))
    end
  );
  return null;
end;
$$;

create trigger audit_patient_consents after insert or update or delete on public.patient_consents
  for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------- Email
alter table public.email_log drop constraint if exists email_log_email_type_check;
alter table public.email_log add constraint email_log_email_type_check check (email_type in (
  'appointment_confirmation', 'appointment_reminder', 'appointment_cancelled', 'appointment_rescheduled',
  'post_visit', 'recall', 'health_questionnaire', 'invoice', 'aftercare', 'marketing_consent', 'patient_consent'
));

alter table public.email_templates drop constraint if exists email_templates_template_key_check;
alter table public.email_templates add constraint email_templates_template_key_check check (template_key in (
  'appointment_confirmation', 'appointment_reminder', 'appointment_cancelled', 'appointment_rescheduled',
  'post_visit', 'recall', 'health_questionnaire', 'invoice', 'credit_note', 'aftercare', 'patient_consent'
));

-- ---------------------------------------------------------------- Drafts
-- Six starter forms, DRAFTS written by Claude (general guidance, not legal
-- advice) — marked "Osnutek — preglejte" until the dentist saves them.
create or replace function public.seed_default_consent_templates(p_practice_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if exists (select 1 from public.consent_templates where practice_id = p_practice_id) then
    return;
  end if;
  insert into public.consent_templates (practice_id, title, body, sort_order, needs_review) values
  (p_practice_id, 'Soglasje k vstavitvi zobnega implantata', $t$**Opis posega**
Zobni implantat je titanov vsadek, ki ga v lokalni anesteziji vstavimo v čeljustno kost in nadomesti korenino manjkajočega zoba. Po vgradnji implantat praviloma 2 do 6 mesecev vrašča v kost, nato nanj izdelamo protetično nadomestilo (krono, most ali protezo). Kadar kosti ni dovolj, je lahko potrebna tudi nadgradnja kosti ali dvig sinusa.

**Pričakovane koristi**
Nadomestitev manjkajočega zoba brez brušenja sosednjih zob, boljše žvečenje, govor in videz.

**Možna tveganja in zapleti**
Po posegu so pogosti oteklina, bolečina, modrica in rahla krvavitev, ki praviloma izzvenijo v nekaj dneh. Redkeje se pojavijo okužba, poškodba sosednjih zob, začasna ali izjemoma trajna okvara živca (mravljinčenje ali neobčutljivost ustnice, brade ali jezika), odprtje v čeljustno votlino ali neuspešno vraščanje implantata, zaradi česar ga je treba odstraniti. Tudi pri uspešno vraščenem implantatu lahko kasneje pride do vnetja tkiv okoli implantata (periimplantitis). Tveganje za zaplete povečujejo kajenje, slabo urejena sladkorna bolezen, nekatera zdravila (npr. zdravila za osteoporozo) in slaba ustna higiena.

**Druge možnosti zdravljenja**
Most, delna ali celotna snemna proteza ali opustitev nadomestitve zoba.

**Moje obveznosti**
Upošteval/a bom navodila po posegu, redno skrbel/a za ustno higieno in prihajal/a na kontrolne preglede.

**Izjava**
Zobozdravnik mi je razumljivo pojasnil potek posega, pričakovane koristi, možna tveganja in druge možnosti zdravljenja ter predvidene stroške. Imel/a sem možnost postavljati vprašanja in na vsa sem dobil/a odgovor. Seznanjen/a sem, da uspeha zdravljenja ni mogoče zagotoviti. S posegom prostovoljno soglašam in vem, da lahko soglasje kadarkoli pred posegom prekličem.$t$, 10, true),
  (p_practice_id, 'Soglasje k puljenju zoba', $t$**Opis posega**
Zob odstranimo v lokalni anesteziji. Kadar zoba ni mogoče izpuliti v celoti, je lahko potreben kirurški pristop (razrez dlesni, odstranitev dela kosti, razdelitev zoba) in šivanje rane. To velja predvsem za modrostne in zlomljene zobe.

**Pričakovane koristi**
Odstranitev vira bolečine ali okužbe oziroma priprava na nadaljnje zdravljenje.

**Možna tveganja in zapleti**
Po posegu so pogosti bolečina, oteklina, modrica, krvavitev in omejeno odpiranje ust, ki praviloma izzvenijo v nekaj dneh. Redkeje se pojavijo suha jamica (boleče vnetje jamice), okužba, zlom korenine, ki ostane v kosti, poškodba sosednjih zob ali zalivk, odprtje v čeljustno votlino pri zgornjih zobeh ter začasna ali izjemoma trajna okvara živca (mravljinčenje ali neobčutljivost ustnice, brade ali jezika), predvsem pri spodnjih modrostnih zobeh. Izjemoma redek zaplet je zlom čeljusti.

**Druge možnosti zdravljenja**
Ohranitveno zdravljenje zoba (npr. endodontsko zdravljenje), kadar je mogoče, ali opustitev posega z možnimi posledicami (bolečina, širjenje okužbe).

**Izjava**
Zobozdravnik mi je razumljivo pojasnil potek posega, pričakovane koristi, možna tveganja in druge možnosti zdravljenja. Imel/a sem možnost postavljati vprašanja in na vsa sem dobil/a odgovor. Upošteval/a bom navodila po posegu. S posegom prostovoljno soglašam in vem, da lahko soglasje kadarkoli pred posegom prekličem.$t$, 20, true),
  (p_practice_id, 'Soglasje k endodontskemu zdravljenju', $t$**Opis posega**
Pri endodontskem zdravljenju (zdravljenju koreninskih kanalov) v lokalni anesteziji odstranimo vneto ali odmrlo zobno pulpo, kanale očistimo, razkužimo in zapolnimo. Zdravljenje lahko poteka v več obiskih. Po zdravljenju zob praviloma potrebuje trajno restavracijo, pogosto krono.

**Pričakovane koristi**
Ohranitev zoba in odprava bolečine oziroma okužbe.

**Možna tveganja in zapleti**
Po posegu je lahko zob nekaj dni občutljiv. Redkeje se pojavijo zlom instrumenta v kanalu, predrtje stene korenine, zamašen ali zelo ukrivljen kanal, ki ga ni mogoče v celoti obdelati, poslabšanje vnetja (oteklina) ter kasnejši zlom oslabljenega zoba. Zdravljenje kljub pravilni izvedbi ni vedno uspešno; v tem primeru so lahko potrebni ponovno zdravljenje, kirurški poseg (resekcija korenine) ali odstranitev zoba.

**Druge možnosti zdravljenja**
Puljenje zoba in morebitna kasnejša nadomestitev (implantat, most, proteza) ali opustitev zdravljenja z možnimi posledicami (bolečina, širjenje okužbe).

**Izjava**
Zobozdravnik mi je razumljivo pojasnil potek zdravljenja, pričakovane koristi, možna tveganja in druge možnosti zdravljenja ter predvidene stroške. Imel/a sem možnost postavljati vprašanja in na vsa sem dobil/a odgovor. Z zdravljenjem prostovoljno soglašam in vem, da lahko soglasje kadarkoli prekličem.$t$, 30, true),
  (p_practice_id, 'Soglasje k oralnokirurškemu posegu', $t$**Opis posega**
Oralnokirurški poseg (npr. resekcija korenine, odstranitev ciste, nadgradnja kosti, dvig sinusa ali kirurška odstranitev zoba) opravimo v lokalni anesteziji. Poseg vključuje razrez dlesni, delo na kosti in šivanje rane. Natančen obseg posega je opisan spodaj.

**Pričakovane koristi**
Odprava vzroka težav oziroma priprava ustreznih pogojev za nadaljnje zdravljenje.

**Možna tveganja in zapleti**
Po posegu so pogosti bolečina, oteklina, modrica in krvavitev, ki praviloma izzvenijo v nekaj dneh. Redkeje se pojavijo okužba, slabše celjenje rane, poškodba sosednjih zob, odprtje v čeljustno votlino, neuspeh nadgradnje kosti ter začasna ali izjemoma trajna okvara živca (mravljinčenje ali neobčutljivost ustnice, brade ali jezika). Tveganje za zaplete povečujeta kajenje in slaba ustna higiena.

**Druge možnosti zdravljenja**
Zobozdravnik mi je predstavil druge možnosti, ki so v mojem primeru na voljo, in posledice opustitve posega.

**Izjava**
Zobozdravnik mi je razumljivo pojasnil potek posega, pričakovane koristi, možna tveganja in druge možnosti zdravljenja ter predvidene stroške. Imel/a sem možnost postavljati vprašanja in na vsa sem dobil/a odgovor. Upošteval/a bom navodila po posegu. S posegom prostovoljno soglašam in vem, da lahko soglasje kadarkoli pred posegom prekličem.$t$, 40, true),
  (p_practice_id, 'Soglasje k lokalni anesteziji', $t$**Opis posega**
Lokalno anestezijo (omrtvičenje) vbrizgamo v dlesen ali ob živec, da je poseg neboleč. Učinek traja praviloma 1 do 4 ure.

**Možna tveganja in zapleti**
Dokler omrtvičenje traja, se lahko ugriznete v ustnico, lice ali jezik — do takrat ne jejte in ne pijte vročega. Redkeje se pojavijo bolečina ali modrica na mestu vboda, pospešeno bitje srca, omotica ali slabost. Izjemoma redki so alergijska reakcija, okužba na mestu vboda in začasna ali izjemoma trajna okvara živca.

**Moje obveznosti**
Zobozdravnika sem obvestil/a o svojih boleznih, zdravilih, alergijah in morebitni nosečnosti.

**Izjava**
Zobozdravnik mi je razumljivo pojasnil namen in možna tveganja lokalne anestezije. Imel/a sem možnost postavljati vprašanja in na vsa sem dobil/a odgovor. Z lokalno anestezijo prostovoljno soglašam.$t$, 50, true),
  (p_practice_id, 'Soglasje k rentgenskemu slikanju med nosečnostjo', $t$**Opis posega**
Zobni rentgenski posnetek (intraoralni ali panoramski) je potreben za postavitev diagnoze oziroma varno zdravljenje. Odmerek sevanja pri zobnem slikanju je zelo majhen, žarek je usmerjen na zobe in čeljust, ne na trebuh. Za dodatno zaščito uporabimo zaščitni predpasnik.

**Pričakovane koristi**
Zanesljiva diagnoza in varnejše zdravljenje; brez posnetka bolezni ni vedno mogoče prepoznati ali pravilno zdraviti.

**Možna tveganja**
Po današnjem znanju je tveganje za plod pri zobnem rentgenskem slikanju zanemarljivo, vendar ga ni mogoče povsem izključiti. Slikanje opravimo le, kadar je za vaše zdravljenje potrebno, in ga ne odlagamo, če bi odlog ogrozil vaše zdravje.

**Druge možnosti**
Odložitev slikanja in zdravljenja po porodu, kadar to zdravstveno stanje dopušča.

**Izjava**
Zobozdravnik mi je razumljivo pojasnil, zakaj je posnetek potreben, ter možna tveganja in druge možnosti. Imela sem možnost postavljati vprašanja in na vsa sem dobila odgovor. S slikanjem prostovoljno soglašam.$t$, 60, true);
end;
$$;
revoke all on function public.seed_default_consent_templates(uuid) from public, anon, authenticated;

-- Existing practices get the drafts now; a new practice (or one that deleted
-- them all) adds them with "Dodaj osnutke" in Nastavitve → Soglasja.
do $$
declare
  p record;
begin
  for p in select id from public.practices loop
    perform public.seed_default_consent_templates(p.id);
  end loop;
end;
$$;

create or replace function public.add_default_consent_templates()
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.current_practice_id() is null then
    raise exception 'Ordinacija ni najdena.' using errcode = '42501';
  end if;
  perform public.seed_default_consent_templates(public.current_practice_id());
end;
$$;
revoke all on function public.add_default_consent_templates() from public;
grant execute on function public.add_default_consent_templates() to authenticated;




-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/061_treatment_plans.sql.
-- ---------------------------------------------------------------------------
-- Treatment plans / predračun (Gregor, 2026-11-12; roadmap item 4).
--
--   treatment_plans          one predračun for a patient: number PR-YYYY-NNNN
--                            (per practice and year), valid until, note; once
--                            accepted, which variant, how (signed through the
--                            link / QR code, or verbally recorded by staff),
--                            the drawn signature.
--   treatment_plan_variants  alternatives ("Implantat", "Most" …), each with
--   treatment_plan_items     its own items: a price-list service picked by
--                            hand (never matched from the chart automatically),
--                            tooth, quantity, price incl. VAT, discount.
--
-- The patient accepts ONE variant by signing (or staff record a verbal yes);
-- the others are "not chosen". From then on the plan, its variants and items
-- are frozen — the agreed prices. The accepted items go on invoices with one
-- click ("Dodaj iz predračuna"): invoice_lines.treatment_plan_item_id; an item
-- counts as invoiced while it's on a non-cancelled invoice (a storno frees it).
--
-- Acceptance and cancellation only through the functions below. Additive.

-- ---------------------------------------------------------------- Plans
create table public.treatment_plans (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete cascade,
  number text not null,
  title text not null default 'Predračun' check (length(trim(title)) between 1 and 160),
  note text check (note is null or length(note) <= 4000),
  valid_until date not null default (current_date + 30),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  updated_at timestamptz not null default now(),
  -- The signing link's credential (64 hex characters).
  token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  sent_at timestamptz,
  accepted_at timestamptz,
  accepted_variant_id uuid,
  accepted_via text check (accepted_via in ('link', 'verbal')),
  -- Staff who recorded a verbal acceptance.
  accepted_by_name text,
  signer_name text,
  signature_png text check (signature_png is null or (signature_png like 'data:image/png;base64,%' and length(signature_png) <= 400000)),
  signer_user_agent text,
  cancelled_at timestamptz,
  unique (practice_id, number)
);
create index treatment_plans_patient_idx on public.treatment_plans(patient_id, created_at desc);

create table public.treatment_plan_variants (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  plan_id uuid not null references public.treatment_plans(id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 120),
  sort_order integer not null default 0
);
create index treatment_plan_variants_plan_idx on public.treatment_plan_variants(plan_id);
alter table public.treatment_plans
  add constraint treatment_plans_accepted_variant_fk foreign key (accepted_variant_id) references public.treatment_plan_variants(id);

create table public.treatment_plan_items (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  plan_id uuid not null references public.treatment_plans(id) on delete cascade,
  variant_id uuid not null references public.treatment_plan_variants(id) on delete cascade,
  service_id uuid references public.services(id) on delete set null,
  code text,
  name text not null check (length(trim(name)) between 1 and 300),
  unit text not null default 'kos',
  vat_rate numeric(5,2) not null default 0 check (vat_rate >= 0 and vat_rate < 100),
  tooth_fdi text check (tooth_fdi is null or length(tooth_fdi) <= 40),
  quantity numeric(10,2) not null default 1 check (quantity > 0),
  unit_price_eur numeric(10,2) not null check (unit_price_eur >= 0),
  discount_percent numeric(5,2) not null default 0 check (discount_percent >= 0 and discount_percent <= 100),
  sort_order integer not null default 0
);
create index treatment_plan_items_variant_idx on public.treatment_plan_items(variant_id);
create index treatment_plan_items_plan_idx on public.treatment_plan_items(plan_id);

-- Numbering: PR-2026-0001, per practice and year.
create table public.treatment_plan_sequences (
  practice_id uuid not null references public.practices(id),
  year integer not null,
  last_number integer not null default 0,
  primary key (practice_id, year)
);
alter table public.treatment_plan_sequences enable row level security;
-- No policies: only the trigger below touches it.

-- ---------------------------------------------------------------- Triggers
create or replace function public.prepare_treatment_plan()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_year integer := extract(year from (now() at time zone 'Europe/Ljubljana'))::int;
  v_seq integer;
begin
  select practice_id into new.practice_id from public.patients where id = new.patient_id;
  if new.practice_id is null then raise exception 'Pacienta ni mogoče najti.' using errcode = '42501'; end if;
  insert into public.treatment_plan_sequences (practice_id, year, last_number) values (new.practice_id, v_year, 1)
  on conflict (practice_id, year) do update set last_number = public.treatment_plan_sequences.last_number + 1
  returning last_number into v_seq;
  new.number := 'PR-' || v_year || '-' || lpad(v_seq::text, 4, '0');
  new.created_by := auth.uid();
  new.created_by_name := public.current_user_display_name();
  new.created_at := now();
  new.updated_at := now();
  new.sent_at := null;
  new.accepted_at := null;
  new.accepted_variant_id := null;
  new.accepted_via := null;
  new.accepted_by_name := null;
  new.signer_name := null;
  new.signature_png := null;
  new.signer_user_agent := null;
  new.cancelled_at := null;
  return new;
end;
$$;
create trigger prepare_treatment_plan_trigger
  before insert on public.treatment_plans
  for each row execute function public.prepare_treatment_plan();

-- Acceptance/cancellation fields change only inside the functions below
-- (they set app.treatment_plan_action for their own transaction); an accepted
-- or cancelled plan doesn't change at all otherwise.
create or replace function public.guard_treatment_plan()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
declare
  v_action boolean := coalesce(current_setting('app.treatment_plan_action', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if old.accepted_at is not null then
      raise exception 'Sprejetega predračuna ni mogoče izbrisati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if v_action then return new; end if;
  if old.accepted_at is not null or old.cancelled_at is not null then
    -- The send function may still note that a link went out.
    if (to_jsonb(new) - 'sent_at') = (to_jsonb(old) - 'sent_at') then return new; end if;
    raise exception 'Predračun je sprejet ali preklican in ga ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if new.accepted_at is distinct from old.accepted_at or new.accepted_variant_id is distinct from old.accepted_variant_id
     or new.accepted_via is distinct from old.accepted_via or new.accepted_by_name is distinct from old.accepted_by_name
     or new.signer_name is distinct from old.signer_name or new.signature_png is distinct from old.signature_png
     or new.signer_user_agent is distinct from old.signer_user_agent or new.cancelled_at is distinct from old.cancelled_at
     or new.number is distinct from old.number or new.token is distinct from old.token
     or new.patient_id is distinct from old.patient_id or new.practice_id is distinct from old.practice_id
     or new.created_by is distinct from old.created_by then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger guard_treatment_plan_trigger
  before update or delete on public.treatment_plans
  for each row execute function public.guard_treatment_plan();

-- Variants and items: practice from the plan; frozen once the plan is
-- accepted or cancelled.
create or replace function public.prepare_treatment_plan_part()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_plan public.treatment_plans%rowtype;
  v_plan_id uuid := case when tg_op = 'DELETE' then old.plan_id else new.plan_id end;
begin
  select * into v_plan from public.treatment_plans where id = v_plan_id;
  if not found then
    return case when tg_op = 'DELETE' then old else new end;  -- the plan itself is being deleted
  end if;
  if v_plan.accepted_at is not null or v_plan.cancelled_at is not null then
    raise exception 'Predračun je sprejet ali preklican in ga ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'UPDATE' and new.plan_id is distinct from old.plan_id then
    raise exception 'Postavke ni mogoče prestaviti v drug predračun.' using errcode = '42501';
  end if;
  new.practice_id := v_plan.practice_id;
  if tg_table_name = 'treatment_plan_items' then
    if not exists (select 1 from public.treatment_plan_variants where id = new.variant_id and plan_id = new.plan_id) then
      raise exception 'Možnost ne pripada temu predračunu.' using errcode = '42501';
    end if;
    if new.service_id is not null and not exists (select 1 from public.services where id = new.service_id and practice_id = v_plan.practice_id) then
      raise exception 'Storitev ne pripada tej ordinaciji.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
create trigger prepare_treatment_plan_variant_trigger
  before insert or update or delete on public.treatment_plan_variants
  for each row execute function public.prepare_treatment_plan_part();
create trigger prepare_treatment_plan_item_trigger
  before insert or update or delete on public.treatment_plan_items
  for each row execute function public.prepare_treatment_plan_part();

-- ---------------------------------------------------------------- RLS
alter table public.treatment_plans enable row level security;
create policy treatment_plans_select on public.treatment_plans for select using (practice_id = public.current_practice_id());
create policy treatment_plans_insert on public.treatment_plans for insert with check (practice_id = public.current_practice_id());
create policy treatment_plans_update on public.treatment_plans for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy treatment_plans_delete on public.treatment_plans for delete using (practice_id = public.current_practice_id());

alter table public.treatment_plan_variants enable row level security;
create policy treatment_plan_variants_select on public.treatment_plan_variants for select using (practice_id = public.current_practice_id());
create policy treatment_plan_variants_insert on public.treatment_plan_variants for insert with check (practice_id = public.current_practice_id());
create policy treatment_plan_variants_update on public.treatment_plan_variants for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy treatment_plan_variants_delete on public.treatment_plan_variants for delete using (practice_id = public.current_practice_id());

alter table public.treatment_plan_items enable row level security;
create policy treatment_plan_items_select on public.treatment_plan_items for select using (practice_id = public.current_practice_id());
create policy treatment_plan_items_insert on public.treatment_plan_items for insert with check (practice_id = public.current_practice_id());
create policy treatment_plan_items_update on public.treatment_plan_items for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy treatment_plan_items_delete on public.treatment_plan_items for delete using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Actions
-- Staff record a verbal acceptance of one variant.
create or replace function public.accept_treatment_plan_verbally(p_plan_id uuid, p_variant_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v public.treatment_plans%rowtype;
begin
  select * into v from public.treatment_plans where id = p_plan_id for update;
  if not found or v.practice_id is distinct from public.current_practice_id() then
    raise exception 'Predračuna ni mogoče najti.' using errcode = '42501';
  end if;
  if v.accepted_at is not null then raise exception 'Predračun je že sprejet.' using errcode = '22023'; end if;
  if v.cancelled_at is not null then raise exception 'Predračun je preklican.' using errcode = '22023'; end if;
  if not exists (select 1 from public.treatment_plan_variants where id = p_variant_id and plan_id = p_plan_id) then
    raise exception 'Možnost ne pripada temu predračunu.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.treatment_plan_items where variant_id = p_variant_id) then
    raise exception 'Izbrana možnost nima postavk.' using errcode = '22023';
  end if;
  perform set_config('app.treatment_plan_action', 'on', true);
  update public.treatment_plans
     set accepted_at = now(), accepted_variant_id = p_variant_id, accepted_via = 'verbal',
         accepted_by_name = public.current_user_display_name()
   where id = p_plan_id;
  perform set_config('app.treatment_plan_action', 'off', true);
end;
$$;
revoke all on function public.accept_treatment_plan_verbally(uuid, uuid) from public;
grant execute on function public.accept_treatment_plan_verbally(uuid, uuid) to authenticated;

-- The patient signs through the link / QR code (treatment-plan function,
-- service role only).
create or replace function public.sign_treatment_plan(p_token text, p_variant_id uuid, p_signer_name text, p_signature_png text, p_user_agent text)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v public.treatment_plans%rowtype;
begin
  select * into v from public.treatment_plans where token = p_token for update;
  if not found then raise exception 'not_found' using errcode = '22023'; end if;
  if v.accepted_at is not null then raise exception 'already_accepted' using errcode = '22023'; end if;
  if v.cancelled_at is not null then raise exception 'cancelled' using errcode = '22023'; end if;
  if v.valid_until < (now() at time zone 'Europe/Ljubljana')::date then raise exception 'expired' using errcode = '22023'; end if;
  if not exists (select 1 from public.treatment_plan_variants where id = p_variant_id and plan_id = v.id)
     or not exists (select 1 from public.treatment_plan_items where variant_id = p_variant_id) then
    raise exception 'invalid_variant' using errcode = '22023';
  end if;
  perform set_config('app.treatment_plan_action', 'on', true);
  update public.treatment_plans
     set accepted_at = now(), accepted_variant_id = p_variant_id, accepted_via = 'link',
         signer_name = left(trim(p_signer_name), 120), signature_png = p_signature_png, signer_user_agent = left(p_user_agent, 400)
   where id = v.id;
  perform set_config('app.treatment_plan_action', 'off', true);
  return v.id;
end;
$$;
revoke all on function public.sign_treatment_plan(text, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.sign_treatment_plan(text, uuid, text, text, text) to service_role;

create or replace function public.cancel_treatment_plan(p_plan_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v public.treatment_plans%rowtype;
begin
  select * into v from public.treatment_plans where id = p_plan_id;
  if not found or v.practice_id is distinct from public.current_practice_id() then
    raise exception 'Predračuna ni mogoče najti.' using errcode = '42501';
  end if;
  if v.cancelled_at is not null then return; end if;
  if exists (
    select 1 from public.invoice_lines l join public.invoices i on i.id = l.invoice_id
     join public.treatment_plan_items t on t.id = l.treatment_plan_item_id
     where t.plan_id = p_plan_id and i.kind = 'invoice' and i.cancelled_at is null
  ) then
    raise exception 'Predračun ima zaračunane postavke — najprej stornirajte račun.' using errcode = '22023';
  end if;
  perform set_config('app.treatment_plan_action', 'on', true);
  update public.treatment_plans set cancelled_at = now() where id = p_plan_id;
  perform set_config('app.treatment_plan_action', 'off', true);
end;
$$;
revoke all on function public.cancel_treatment_plan(uuid) from public;
grant execute on function public.cancel_treatment_plan(uuid) to authenticated;

-- The QR code: the plan's token (refused once accepted, cancelled or expired).
create or replace function public.prepare_treatment_plan_link(p_plan_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v public.treatment_plans%rowtype;
begin
  select * into v from public.treatment_plans where id = p_plan_id;
  if not found or v.practice_id is distinct from public.current_practice_id() then
    raise exception 'Predračuna ni mogoče najti.' using errcode = '42501';
  end if;
  if v.accepted_at is not null then raise exception 'Predračun je že sprejet.' using errcode = '22023'; end if;
  if v.cancelled_at is not null then raise exception 'Predračun je preklican.' using errcode = '22023'; end if;
  if v.valid_until < (now() at time zone 'Europe/Ljubljana')::date then
    raise exception 'Predračun je potekel — podaljšajte veljavnost.' using errcode = '22023';
  end if;
  return v.token;
end;
$$;
revoke all on function public.prepare_treatment_plan_link(uuid) from public;
grant execute on function public.prepare_treatment_plan_link(uuid) to authenticated;

-- ---------------------------------------------------------------- Invoices
alter table public.invoice_lines add column treatment_plan_item_id uuid references public.treatment_plan_items(id) on delete set null;
create index invoice_lines_treatment_plan_item_idx on public.invoice_lines(treatment_plan_item_id) where treatment_plan_item_id is not null;

-- A line may bill an item of an ACCEPTED plan's chosen variant, same practice.
create or replace function public.check_invoice_line_plan_item()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if new.treatment_plan_item_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.treatment_plan_item_id is not distinct from old.treatment_plan_item_id then return new; end if;
  if not exists (
    select 1 from public.treatment_plan_items t join public.treatment_plans p on p.id = t.plan_id
     where t.id = new.treatment_plan_item_id and p.practice_id = new.practice_id
       and p.accepted_variant_id = t.variant_id and p.cancelled_at is null
  ) then
    raise exception 'Postavka ni iz sprejetega predračuna te ordinacije.' using errcode = '42501';
  end if;
  return new;
end;
$$;
-- After prepare_invoice_line_trigger (alphabetical), so practice_id is set.
create trigger z_check_invoice_line_plan_item_trigger
  before insert or update on public.invoice_lines
  for each row execute function public.check_invoice_line_plan_item();

-- ---------------------------------------------------------------- Email
alter table public.email_log drop constraint if exists email_log_email_type_check;
alter table public.email_log add constraint email_log_email_type_check check (email_type in (
  'appointment_confirmation', 'appointment_reminder', 'appointment_cancelled', 'appointment_rescheduled',
  'post_visit', 'recall', 'health_questionnaire', 'invoice', 'aftercare', 'marketing_consent', 'patient_consent',
  'treatment_plan'
));
alter table public.email_templates drop constraint if exists email_templates_template_key_check;
alter table public.email_templates add constraint email_templates_template_key_check check (template_key in (
  'appointment_confirmation', 'appointment_reminder', 'appointment_cancelled', 'appointment_rescheduled',
  'post_visit', 'recall', 'health_questionnaire', 'invoice', 'credit_note', 'aftercare', 'patient_consent',
  'treatment_plan'
));

-- ---------------------------------------------------------------- Audit log
-- Plans are patient data; acceptance is logged as a signature.
create or replace function public.audit_row_change()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_changed text[];
  v_patient uuid;
  v_action text := lower(tg_op);
begin
  if tg_table_name = 'visits' and tg_op = 'INSERT' then
    return null;  -- an empty visit being opened
  end if;
  if tg_op = 'UPDATE' then
    select array_agg(key order by key) into v_changed
      from jsonb_each(v_row) n
     where n.value is distinct from (v_old -> n.key);
    if v_changed is null then
      return null;  -- nothing actually changed
    end if;
    if tg_table_name = 'visits' and v_changed <@ array['closed_at'] then
      return null;  -- the visit being closed on leaving the record
    end if;
    -- Signing (a visit, a patient's consent — 058, a predračun accepted — 061)
    -- is its own action.
    if (tg_table_name in ('visits', 'patient_consents') and (v_old ->> 'signed_at') is null and (v_row ->> 'signed_at') is not null)
       or (tg_table_name = 'treatment_plans' and (v_old ->> 'accepted_at') is null and (v_row ->> 'accepted_at') is not null) then
      v_action := 'sign';
    end if;
  end if;

  v_patient := case tg_table_name
    when 'patients' then (v_row ->> 'id')::uuid
    when 'tooth_records' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    when 'visit_addenda' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    else (v_row ->> 'patient_id')::uuid
  end;
  if tg_table_name = 'visit_addenda' then v_action := 'addendum'; end if;

  insert into public.audit_log (practice_id, user_id, actor, action, entity, record_id, patient_id, details)
  values (
    (v_row ->> 'practice_id')::uuid,
    auth.uid(),
    public.audit_actor(),
    v_action,
    tg_table_name,
    v_row ->> 'id',
    v_patient,
    case
      when tg_table_name = 'tooth_records' then jsonb_build_object('tooth', v_row ->> 'tooth_id', 'fields', to_jsonb(v_changed))
      when v_changed is not null then jsonb_build_object('fields', to_jsonb(v_changed))
    end
  );
  return null;
end;
$$;
create trigger audit_treatment_plans after insert or update or delete on public.treatment_plans
  for each row execute function public.audit_row_change();



-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/062_patient_dentition.sql.
-- ---------------------------------------------------------------------------
-- Milk teeth (Gregor, 2026-11-13): which tooth each chart position shows, per
-- patient. The chart keeps its 32 positions; only the exceptions are stored,
-- keyed by the position's permanent FDI ('11'…'48'):
--   'deciduous'  the milk tooth is there (position 14 shows 54),
--   'unerupted'  the permanent tooth hasn't come through yet.
-- Empty = an adult. Chosen on a new patient's chart ("Zobovje: Mlečno"),
-- then changed tooth by tooth. Records stay under the tooth's own number (54
-- vs 14). Audited through the existing patients trigger. Additive.

alter table public.patients add column dentition jsonb not null default '{}'::jsonb;

-- Only position keys 11–48 (no 9/0 slots) with the two allowed values.
create or replace function public.valid_dentition(p jsonb)
returns boolean
language sql immutable
as $$
  select jsonb_typeof(p) = 'object'
     and not exists (
       select 1 from jsonb_each_text(p) e
        where e.key !~ '^[1-4][1-8]$' or e.value not in ('deciduous', 'unerupted')
           or (e.value = 'deciduous' and substr(e.key, 2, 1)::int > 5)
     )
$$;
alter table public.patients add constraint patients_dentition_valid check (public.valid_dentition(dentition));

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/063_material_traceability.sql.
-- ---------------------------------------------------------------------------
-- Materials and medical devices (MDR/IVDR traceability, ZMedPri-1; Gregor,
-- 2026-11-18; roadmap item 3).
--
--   material_products  the practice's own catalogue: a product code read from
--                      a UDI barcode (GS1 GTIN, or HIBC LIC+PCN) and the name
--                      staff gave it the first time it was scanned.
--                      track_mdr = MDR data is recorded for it on patients
--                      (otherwise it's only stock: FEFO and expiry warnings).
--                      single_use = one package per patient (implant, bone
--                      graft, membrane): used up when recorded on a patient.
--   material_items     stock — one row per physical package, common to the
--                      whole clinic: scanned on arrival (in_stock), scanned
--                      again when opened (open, in the room — ordinacija —
--                      where it'll be used; null = the practice has no rooms),
--                      used up / discarded. Opening a package closes the
--                      previously open package of the same product in the
--                      same room, so each room has one current lot.
--   material_usages    a package used in a visit: picked from the room's open
--                      packages, or scanned at the patient. Lot, serial and
--                      expiry are copied from the stock package. Locked
--                      together with its visit once the visit is signed. A
--                      recall ("which patients got lot X?") is a search on
--                      product code + lot.
--   material_settings  mdr_enabled (off = stock only, nothing recorded on
--                      patients); expiry notifications: how many days ahead, email on/off
--                      and recipient; the daily job marks each package once
--                      when it enters the warning window and once when it
--                      expires (Edge Function send-material-expiry).
--   invoices.materials snapshot of the materials listed on an invoice
--                      (written while a draft, frozen on issue like the rest).
--
-- Additive.

-- ---------------------------------------------------------------- Catalogue
create table public.material_products (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  code_type text not null check (code_type in ('gs1', 'hibc')),
  product_code text not null check (length(product_code) between 1 and 40),
  name text not null check (length(trim(name)) between 1 and 200),
  track_mdr boolean not null default true,
  single_use boolean not null default false,
  created_at timestamptz not null default now(),
  unique (practice_id, code_type, product_code)
);
alter table public.material_products enable row level security;
create policy material_products_select on public.material_products for select
  using (practice_id = public.current_practice_id());
create policy material_products_insert on public.material_products for insert
  with check (practice_id = public.current_practice_id());
create policy material_products_update on public.material_products for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy material_products_delete on public.material_products for delete
  using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Stock
create table public.material_items (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  product_id uuid not null references public.material_products(id),
  code_type text not null check (code_type in ('gs1', 'hibc')),
  product_code text not null check (length(product_code) between 1 and 40),
  lot text check (lot is null or length(lot) <= 40),
  serial text check (serial is null or length(serial) <= 40),
  expiry_date date,
  production_date date,
  raw_code text not null check (length(raw_code) between 1 and 300),
  status text not null default 'in_stock' check (status in ('in_stock', 'open', 'used_up', 'discarded')),
  room_id uuid references public.rooms(id) on delete set null,
  received_at timestamptz not null default now(),
  received_by_name text,
  opened_at timestamptz,
  opened_by_name text,
  closed_at timestamptz,
  closed_by_name text,
  -- Set by the expiry job (service role) so each package is reported once.
  expiry_warned_at timestamptz,
  expired_warned_at timestamptz
);
create index material_items_status_idx on public.material_items(practice_id, status, product_id, expiry_date);
create index material_items_code_idx on public.material_items(practice_id, product_code, lot);

-- Product and room must belong to the practice; who received / opened /
-- closed it and when is stamped here, never taken from the browser.
create or replace function public.prepare_material_item()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not exists (select 1 from public.material_products where id = new.product_id and practice_id = new.practice_id) then
    raise exception 'Izdelek ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    new.received_at := now();
    new.received_by_name := public.current_user_display_name();
    new.expiry_warned_at := null;
    new.expired_warned_at := null;
    if new.status = 'in_stock' then
      new.opened_at := null; new.opened_by_name := null; new.closed_at := null; new.closed_by_name := null;
    end if;
  else
    if new.practice_id <> old.practice_id then
      raise exception 'Paketa ni mogoče prestaviti v drugo ordinacijo.' using errcode = '42501';
    end if;
    new.received_at := old.received_at;
    new.received_by_name := old.received_by_name;
    -- The package's identity never changes once received.
    new.product_id := old.product_id; new.code_type := old.code_type; new.product_code := old.product_code;
    new.lot := old.lot; new.serial := old.serial; new.expiry_date := old.expiry_date;
    new.production_date := old.production_date; new.raw_code := old.raw_code;
    if auth.uid() is not null then
      new.expiry_warned_at := old.expiry_warned_at;
      new.expired_warned_at := old.expired_warned_at;
    end if;
  end if;
  -- Status stamps.
  if new.status = 'in_stock' then
    new.opened_at := null; new.opened_by_name := null; new.closed_at := null; new.closed_by_name := null;
  elsif new.status = 'open' then
    if tg_op = 'INSERT' or old.status <> 'open' then
      new.opened_at := now();
      new.opened_by_name := public.current_user_display_name();
    else
      new.opened_at := old.opened_at; new.opened_by_name := old.opened_by_name;
    end if;
    new.closed_at := null; new.closed_by_name := null;
  else
    if tg_op = 'INSERT' or old.status not in ('used_up', 'discarded') then
      new.closed_at := now();
      new.closed_by_name := public.current_user_display_name();
    else
      new.closed_at := old.closed_at; new.closed_by_name := old.closed_by_name;
    end if;
    if tg_op = 'UPDATE' then
      new.opened_at := old.opened_at; new.opened_by_name := old.opened_by_name;
    end if;
  end if;
  return new;
end;
$$;
create trigger prepare_material_item_trigger
  before insert or update on public.material_items
  for each row execute function public.prepare_material_item();

alter table public.material_items enable row level security;
create policy material_items_select on public.material_items for select
  using (practice_id = public.current_practice_id());
create policy material_items_insert on public.material_items for insert
  with check (practice_id = public.current_practice_id());
create policy material_items_update on public.material_items for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
-- Deleting only for a package received by mistake and never used.
create policy material_items_delete on public.material_items for delete
  using (practice_id = public.current_practice_id() and status = 'in_stock');

create trigger audit_material_items after insert or update or delete on public.material_items
  for each row execute function public.audit_row_change();

-- Opens a package in a room: the package that was open there for the same
-- product is closed as used up (one current lot per product per room).
-- Returns how many packages were closed.
create or replace function public.open_material_item(p_item_id uuid, p_room_id uuid)
returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_item public.material_items%rowtype;
  v_closed integer;
begin
  select * into v_item from public.material_items where id = p_item_id for update;
  if not found or v_item.practice_id is distinct from public.current_practice_id() then
    raise exception 'Paketa ni mogoče najti.' using errcode = '42501';
  end if;
  if v_item.status in ('used_up', 'discarded') then
    raise exception 'Paket je že porabljen ali zavržen.' using errcode = '22023';
  end if;
  if p_room_id is not null and not exists (select 1 from public.rooms where id = p_room_id and practice_id = v_item.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  update public.material_items
     set status = 'used_up'
   where practice_id = v_item.practice_id
     and product_id = v_item.product_id
     and room_id is not distinct from p_room_id
     and status = 'open'
     and id <> p_item_id;
  get diagnostics v_closed = row_count;
  update public.material_items set status = 'open', room_id = p_room_id where id = p_item_id;
  return v_closed;
end;
$$;
revoke all on function public.open_material_item(uuid, uuid) from public;
grant execute on function public.open_material_item(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- Usages
create table public.material_usages (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),       -- stamped from the visit
  patient_id uuid not null references public.patients(id) on delete cascade,  -- stamped from the visit
  visit_id uuid not null references public.visits(id) on delete cascade,
  item_id uuid references public.material_items(id) on delete set null,  -- the stock package, when known
  room_id uuid references public.rooms(id) on delete set null,           -- where it was used
  product_id uuid references public.material_products(id) on delete set null,
  code_type text not null check (code_type in ('gs1', 'hibc')),
  product_code text not null check (length(product_code) between 1 and 40),
  -- The product's name when it was used (kept even if the catalogue changes).
  product_name text check (product_name is null or length(product_name) <= 200),
  lot text check (lot is null or length(lot) <= 40),
  serial text check (serial is null or length(serial) <= 40),
  expiry_date date,
  production_date date,
  raw_code text not null check (length(raw_code) between 1 and 300),
  teeth text[] not null default '{}' check (cardinality(teeth) <= 32),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text
);
create index material_usages_visit_idx on public.material_usages(visit_id);
create index material_usages_patient_idx on public.material_usages(patient_id, created_at desc);
create index material_usages_recall_idx on public.material_usages(practice_id, product_code, lot);
create index material_usages_item_idx on public.material_usages(item_id);

-- Stamp practice/patient from the visit and who recorded it; copy the
-- package's identity from the stock package; refuse a product, package or
-- room of another practice; lock the row once its visit is signed.
create or replace function public.prepare_material_usage()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_visit uuid := case when tg_op = 'DELETE' then old.visit_id else new.visit_id end;
  v_item public.material_items%rowtype;
begin
  if exists (select 1 from public.visits where id = v_visit and signed_at is not null)
     or (tg_op = 'UPDATE' and exists (select 1 from public.visits where id = old.visit_id and signed_at is not null)) then
    raise exception 'Obisk je podpisan in ga ni mogoče spreminjati — dodajte dopolnilo.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'UPDATE' and new.visit_id <> old.visit_id then
    raise exception 'Material ni mogoče prestaviti v drug obisk.' using errcode = '42501';
  end if;
  select practice_id, patient_id into new.practice_id, new.patient_id from public.visits where id = new.visit_id;
  if new.practice_id is null then
    raise exception 'Obiska ni mogoče najti.' using errcode = '42501';
  end if;
  if new.item_id is not null then
    select * into v_item from public.material_items where id = new.item_id;
    if not found or v_item.practice_id <> new.practice_id then
      raise exception 'Paket ne pripada tej ordinaciji.' using errcode = '42501';
    end if;
    new.product_id := v_item.product_id;
    new.code_type := v_item.code_type;
    new.product_code := v_item.product_code;
    new.lot := v_item.lot;
    new.serial := v_item.serial;
    new.expiry_date := v_item.expiry_date;
    new.production_date := v_item.production_date;
    new.raw_code := v_item.raw_code;
  end if;
  if new.product_id is not null and not exists (
    select 1 from public.material_products where id = new.product_id and practice_id = new.practice_id
  ) then
    raise exception 'Izdelek ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    new.created_by_name := old.created_by_name;
  end if;
  return new;
end;
$$;
create trigger prepare_material_usage_trigger
  before insert or update or delete on public.material_usages
  for each row execute function public.prepare_material_usage();

alter table public.material_usages enable row level security;
create policy material_usages_select on public.material_usages for select
  using (practice_id = public.current_practice_id());
create policy material_usages_insert on public.material_usages for insert
  with check (practice_id = public.current_practice_id());
create policy material_usages_update on public.material_usages for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy material_usages_delete on public.material_usages for delete
  using (practice_id = public.current_practice_id());

create trigger audit_material_usages after insert or update or delete on public.material_usages
  for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------- Expiry notifications
create table public.material_settings (
  practice_id uuid primary key references public.practices(id),
  mdr_enabled boolean not null default true,
  warn_days integer not null default 30 check (warn_days between 1 and 365),
  email_enabled boolean not null default true,
  -- null = practices.contact_email (the reply address on the E-pošta page).
  email_to text check (email_to is null or email_to ~ '^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$'),
  updated_at timestamptz not null default now()
);
alter table public.material_settings enable row level security;
create policy material_settings_select on public.material_settings for select
  using (practice_id = public.current_practice_id());
create policy material_settings_insert on public.material_settings for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy material_settings_update on public.material_settings for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy material_settings_delete on public.material_settings for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

-- Daily at 07:00 Ljubljana (the function checks the hour; pg_cron has no
-- time zones). Needs the Edge Function send-material-expiry deployed.
select cron.schedule(
  'send-material-expiry-hourly',
  '5 * * * *',
  $$
  select net.http_post(
    url := public.edge_function_url('send-material-expiry'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := '{}'::jsonb
  );
  $$
);

-- ---------------------------------------------------------------- Invoices
-- [{name, code, lot, serial, expiry, teeth}] — shown on the printed invoice.
alter table public.invoices
  add column materials jsonb check (materials is null or jsonb_typeof(materials) = 'array');


-- ---- Izdajatelji (issuers) --------------------------------------------------------
-- Baked in from supabase/migrations/065_issuers.sql.

-- ---------------------------------------------------------------- Issuers
create table public.issuers (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  short_name text check (short_name is null or length(trim(short_name)) between 1 and 60),
  legal_name text,
  address text,
  postal_code text,
  city text,
  tax_number text,
  registration_number text,
  vat_payer boolean not null default true,
  iban text,
  bank_name text,
  premise_code text not null default 'P1',
  device_code text not null default 'B1',
  vat_exempt_note text not null default 'Oproščeno plačila DDV po 2. točki 1. odstavka 42. člena ZDDV-1.',
  payment_due_days integer not null default 8 check (payment_due_days between 0 and 365),
  footer_note text,
  phone text,
  email text,
  website text,
  show_phone boolean not null default true,
  show_email boolean not null default true,
  show_website boolean not null default true,
  logo_data_url text check (logo_data_url is null or length(logo_data_url) <= 700000),
  -- Which payment methods this issuer accepts; the default is preselected.
  payment_methods text[] not null default array['cash', 'card', 'transfer']
    check (cardinality(payment_methods) >= 1 and payment_methods <@ array['cash', 'card', 'transfer']),
  default_payment_method text not null default 'cash'
    check (default_payment_method in ('cash', 'card', 'transfer')),
  is_default boolean not null default false,
  archived_at timestamptz,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (default_payment_method = any (payment_methods)),
  check (not (is_default and archived_at is not null))
);
create index issuers_practice_id_idx on public.issuers(practice_id);
create unique index issuers_one_default_idx on public.issuers(practice_id) where is_default;

-- The default flag only moves through set_default_issuer(); the first issuer
-- of a practice becomes the default by itself.
create or replace function public.prepare_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(current_setting('app.issuer_default_change', true), '') <> 'on' then
    if tg_op = 'INSERT' then
      new.is_default := not exists (select 1 from public.issuers where practice_id = new.practice_id and is_default);
    else
      new.is_default := old.is_default;
    end if;
  end if;
  if tg_op = 'UPDATE' and new.practice_id <> old.practice_id then
    raise exception 'issuer_practice_immutable' using errcode = '42501';
  end if;
  if new.is_default and new.archived_at is not null then
    raise exception 'issuer_default_cannot_be_archived' using errcode = '22023';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger prepare_issuer_trigger
  before insert or update on public.issuers
  for each row execute function public.prepare_issuer();

alter table public.issuers enable row level security;
create policy issuers_select on public.issuers for select
  using (practice_id = public.current_practice_id());
create policy issuers_insert on public.issuers for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy issuers_update on public.issuers for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy issuers_delete on public.issuers for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner' and not is_default);

create or replace function public.set_default_issuer(p_issuer_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.issuers;
begin
  select * into v from public.issuers where id = p_issuer_id and practice_id = public.current_practice_id() for update;
  if v.id is null then raise exception 'issuer_not_found' using errcode = '42501'; end if;
  if public.current_practice_role() is distinct from 'owner' then raise exception 'owner_only' using errcode = '42501'; end if;
  if v.archived_at is not null then raise exception 'issuer_archived' using errcode = '22023'; end if;
  perform set_config('app.issuer_default_change', 'on', true);
  update public.issuers set is_default = false where practice_id = v.practice_id and is_default and id <> v.id;
  update public.issuers set is_default = true where id = v.id;
  perform set_config('app.issuer_default_change', 'off', true);
end;
$$;
revoke all on function public.set_default_issuer(uuid) from public;
grant execute on function public.set_default_issuer(uuid) to authenticated;

-- ---------------------------------------------------------------- invoice_settings ⇄ default issuer
-- issuers → invoice_settings (for code that still reads invoice_settings).
create or replace function public.mirror_default_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(current_setting('app.issuer_sync', true), '') = 'on' or not new.is_default then
    return null;
  end if;
  perform set_config('app.issuer_sync', 'on', true);
  insert into public.invoice_settings (
    practice_id, legal_name, address, postal_code, city, tax_number, registration_number, vat_payer, iban, bank_name,
    premise_code, device_code, vat_exempt_note, payment_due_days, footer_note, phone, email, website,
    show_phone, show_email, show_website, logo_data_url, updated_at
  ) values (
    new.practice_id, new.legal_name, new.address, new.postal_code, new.city, new.tax_number, new.registration_number,
    new.vat_payer, new.iban, new.bank_name, new.premise_code, new.device_code, new.vat_exempt_note, new.payment_due_days,
    new.footer_note, new.phone, new.email, new.website, new.show_phone, new.show_email, new.show_website,
    new.logo_data_url, now()
  )
  on conflict (practice_id) do update set
    legal_name = excluded.legal_name, address = excluded.address, postal_code = excluded.postal_code,
    city = excluded.city, tax_number = excluded.tax_number, registration_number = excluded.registration_number,
    vat_payer = excluded.vat_payer, iban = excluded.iban, bank_name = excluded.bank_name,
    premise_code = excluded.premise_code, device_code = excluded.device_code,
    vat_exempt_note = excluded.vat_exempt_note, payment_due_days = excluded.payment_due_days,
    footer_note = excluded.footer_note, phone = excluded.phone, email = excluded.email, website = excluded.website,
    show_phone = excluded.show_phone, show_email = excluded.show_email, show_website = excluded.show_website,
    logo_data_url = excluded.logo_data_url, updated_at = now();
  perform set_config('app.issuer_sync', 'off', true);
  return null;
end;
$$;
create trigger mirror_default_issuer_trigger
  after insert or update on public.issuers
  for each row execute function public.mirror_default_issuer();

-- invoice_settings → default issuer (an older app version saving its settings).
create or replace function public.sync_settings_to_default_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(current_setting('app.issuer_sync', true), '') = 'on' then
    return null;
  end if;
  perform set_config('app.issuer_sync', 'on', true);
  update public.issuers set
    legal_name = new.legal_name, address = new.address, postal_code = new.postal_code, city = new.city,
    tax_number = new.tax_number, registration_number = new.registration_number, vat_payer = new.vat_payer,
    iban = new.iban, bank_name = new.bank_name, premise_code = new.premise_code, device_code = new.device_code,
    vat_exempt_note = new.vat_exempt_note, payment_due_days = new.payment_due_days, footer_note = new.footer_note,
    phone = new.phone, email = new.email, website = new.website, show_phone = new.show_phone,
    show_email = new.show_email, show_website = new.show_website, logo_data_url = new.logo_data_url
  where practice_id = new.practice_id and is_default;
  if not found then
    insert into public.issuers (
      practice_id, legal_name, address, postal_code, city, tax_number, registration_number, vat_payer, iban, bank_name,
      premise_code, device_code, vat_exempt_note, payment_due_days, footer_note, phone, email, website,
      show_phone, show_email, show_website, logo_data_url
    ) values (
      new.practice_id, new.legal_name, new.address, new.postal_code, new.city, new.tax_number, new.registration_number,
      new.vat_payer, new.iban, new.bank_name, new.premise_code, new.device_code, new.vat_exempt_note,
      new.payment_due_days, new.footer_note, new.phone, new.email, new.website, new.show_phone, new.show_email,
      new.show_website, new.logo_data_url
    );
  end if;
  perform set_config('app.issuer_sync', 'off', true);
  return null;
end;
$$;
create trigger sync_settings_to_default_issuer_trigger
  after insert or update on public.invoice_settings
  for each row execute function public.sync_settings_to_default_issuer();

-- Existing settings → each practice's default issuer.
insert into public.issuers (
  practice_id, legal_name, address, postal_code, city, tax_number, registration_number, vat_payer, iban, bank_name,
  premise_code, device_code, vat_exempt_note, payment_due_days, footer_note, phone, email, website,
  show_phone, show_email, show_website, logo_data_url
)
select practice_id, legal_name, address, postal_code, city, tax_number, registration_number, vat_payer, iban, bank_name,
       premise_code, device_code, vat_exempt_note, payment_due_days, footer_note, phone, email, website,
       show_phone, show_email, show_website, logo_data_url
from public.invoice_settings;

-- ---------------------------------------------------------------- Invoices
alter table public.invoices add column issuer_id uuid references public.issuers(id);
create index invoices_issuer_id_idx on public.invoices(issuer_id);

-- Assigning existing invoices touches issued ones too, so the guard and audit
-- triggers are switched off for this one statement.
alter table public.invoices disable trigger user;
update public.invoices i set issuer_id = x.id
  from public.issuers x
 where x.practice_id = i.practice_id and x.is_default and i.issuer_id is null;
alter table public.invoices enable trigger user;

-- Numbers are unique per issuer now (two issuers may both use P1-B1).
drop index if exists public.invoices_number_idx;
create unique index invoices_issuer_number_idx
  on public.invoices(issuer_id, premise_code, year, sequence_number) where sequence_number is not null;

-- No issuer given → the practice's default. A draft may move to another
-- (active) issuer of the same practice; an issued invoice can't (guard_invoice).
-- A new draft starts with its issuer's default payment method; a draft moved
-- to another issuer gets that one's default when its own isn't accepted.
create or replace function public.set_invoice_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.issuers;
begin
  if new.issuer_id is null then
    select id into new.issuer_id from public.issuers where practice_id = new.practice_id and is_default;
  elsif tg_op = 'INSERT' or new.issuer_id is distinct from old.issuer_id then
    if not exists (
      select 1 from public.issuers
       where id = new.issuer_id and practice_id = new.practice_id
         and (archived_at is null or public.invoice_issuing_in_progress())
    ) then
      raise exception 'issuer_not_in_practice' using errcode = '42501';
    end if;
  end if;
  if new.status = 'draft' and new.kind = 'invoice' and new.issuer_id is not null
     and (tg_op = 'INSERT' or new.issuer_id is distinct from old.issuer_id) then
    select * into v from public.issuers where id = new.issuer_id;
    if tg_op = 'INSERT' or not (new.payment_method = any (v.payment_methods)) then
      new.payment_method := v.default_payment_method;
    end if;
  end if;
  return new;
end;
$$;
create trigger zz_set_invoice_issuer_trigger
  before insert or update of issuer_id, practice_id on public.invoices
  for each row execute function public.set_invoice_issuer();

-- ---------------------------------------------------------------- Price list
alter table public.services add column issuer_id uuid references public.issuers(id);
create index services_issuer_id_idx on public.services(issuer_id);
update public.services s set issuer_id = x.id
  from public.issuers x
 where x.practice_id = s.practice_id and x.is_default and s.issuer_id is null;

create or replace function public.set_service_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.issuer_id is null then
    select id into new.issuer_id from public.issuers where practice_id = new.practice_id and is_default;
  elsif not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'issuer_not_in_practice' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger set_service_issuer_trigger
  before insert or update of issuer_id on public.services
  for each row execute function public.set_service_issuer();

-- A line from the price list must belong to the invoice's issuer.
create or replace function public.check_invoice_line_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_issuer uuid;
  v_invoice_issuer uuid;
begin
  if new.service_id is null then return new; end if;
  select issuer_id into v_service_issuer from public.services where id = new.service_id;
  select issuer_id into v_invoice_issuer from public.invoices where id = new.invoice_id;
  if v_service_issuer is not null and v_invoice_issuer is not null and v_service_issuer <> v_invoice_issuer then
    raise exception 'invoice_line_wrong_issuer' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger z_check_invoice_line_issuer_trigger
  before insert or update of service_id, invoice_id on public.invoice_lines
  for each row execute function public.check_invoice_line_issuer();

-- ---------------------------------------------------------------- Numbering
-- RLS on, no policies: only the issuing function touches it.
create table public.issuer_invoice_sequences (
  issuer_id uuid not null references public.issuers(id),
  premise_code text not null,
  year integer not null,
  last_number integer not null,
  primary key (issuer_id, premise_code, year)
);
alter table public.issuer_invoice_sequences enable row level security;

insert into public.issuer_invoice_sequences (issuer_id, premise_code, year, last_number)
select x.id, s.premise_code, s.year, s.last_number
  from public.invoice_sequences s
  join public.issuers x on x.practice_id = s.practice_id and x.is_default;

-- ---------------------------------------------------------------- FURS premises
alter table public.furs_premises add column issuer_id uuid references public.issuers(id);
update public.furs_premises f set issuer_id = x.id
  from public.issuers x
 where x.practice_id = f.practice_id and x.is_default and f.issuer_id is null;

create or replace function public.set_furs_premise_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.issuer_id is null then
    select id into new.issuer_id from public.issuers where practice_id = new.practice_id and is_default;
  end if;
  return new;
end;
$$;
create trigger set_furs_premise_issuer_trigger
  before insert or update on public.furs_premises
  for each row execute function public.set_furs_premise_issuer();

-- ---------------------------------------------------------------- Issuing
create or replace function public.issue_invoice_internal(p_invoice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  inv public.invoices;
  s public.issuers;
  p public.patients;
  v_now timestamptz := now();
  v_year integer;
  v_number integer;
  v_total numeric(12,2);
  v_breakdown jsonb;
begin
  select * into inv from public.invoices where id = p_invoice_id for update;
  if inv.id is null then raise exception 'invoice_not_found'; end if;
  if inv.status <> 'draft' then raise exception 'invoice_not_draft'; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = inv.id) then
    raise exception 'invoice_no_lines';
  end if;

  select * into s from public.issuers
   where id = coalesce(inv.issuer_id, (select id from public.issuers where practice_id = inv.practice_id and is_default))
     and practice_id = inv.practice_id;
  if s.id is null or coalesce(trim(s.legal_name), '') = '' or coalesce(trim(s.tax_number), '') = '' then
    raise exception 'invoice_settings_incomplete';
  end if;
  if inv.kind = 'invoice' and not (inv.payment_method = any (s.payment_methods)) then
    raise exception 'payment_method_not_allowed';
  end if;
  if exists (
    select 1 from public.invoice_lines l join public.services sv on sv.id = l.service_id
     where l.invoice_id = inv.id and sv.issuer_id is not null and sv.issuer_id <> s.id
  ) then
    raise exception 'invoice_line_wrong_issuer';
  end if;
  select * into p from public.patients where id = inv.patient_id;
  -- A payer must be known: entered on the draft, or the linked patient.
  if coalesce(trim(inv.buyer ->> 'name'), '') = '' and p.id is null then
    raise exception 'invoice_no_buyer';
  end if;

  perform set_config('app.invoice_issuing', 'on', true);

  -- Gapless per issuer: the upsert takes a row lock, so two invoices issued at
  -- the same moment on two computers queue up rather than share a number.
  v_year := extract(year from (v_now at time zone 'Europe/Ljubljana'))::integer;
  insert into public.issuer_invoice_sequences (issuer_id, premise_code, year, last_number)
  values (s.id, s.premise_code, v_year, 1)
  on conflict (issuer_id, premise_code, year)
    do update set last_number = public.issuer_invoice_sequences.last_number + 1
  returning last_number into v_number;

  -- Totals from the lines (line_total_eur is already server-computed).
  -- Prices include VAT: vat = gross * rate / (100 + rate).
  select coalesce(sum(line_total_eur), 0) into v_total from public.invoice_lines where invoice_id = inv.id;
  select coalesce(jsonb_agg(jsonb_build_object('rate', rate, 'gross', gross, 'vat', vat, 'net', gross - vat) order by rate), '[]'::jsonb)
    into v_breakdown
  from (
    select vat_rate as rate, sum(line_total_eur) as gross,
           round(sum(line_total_eur) * vat_rate / (100 + vat_rate), 2) as vat
    from public.invoice_lines where invoice_id = inv.id group by vat_rate
  ) g;

  update public.invoices set
    status = 'issued',
    issuer_id = s.id,
    premise_code = s.premise_code,
    device_code = s.device_code,
    year = v_year,
    sequence_number = v_number,
    number = s.premise_code || '-' || s.device_code || '-' || v_number,
    issued_at = v_now,
    issued_by = auth.uid(),
    issued_by_email = auth.jwt() ->> 'email',
    due_date = case when inv.payment_method = 'transfer'
                    then (v_now at time zone 'Europe/Ljubljana')::date + s.payment_due_days end,
    -- Cash/card are settled on the spot; so is a credit note.
    paid_at = case when inv.payment_method in ('cash','card') or inv.kind = 'credit_note' then v_now end,
    -- The logo is left out of the snapshot (it's an image, and copying it into
    -- every invoice row would bloat the table); prints use the issuer's
    -- current logo.
    issuer = to_jsonb(s) - 'id' - 'practice_id' - 'created_at' - 'updated_at' - 'logo_data_url'
             - 'payment_methods' - 'default_payment_method' - 'is_default' - 'archived_at' - 'sort_order',
    buyer = coalesce(inv.buyer, jsonb_build_object(
      'name', trim(p.first_name || ' ' || p.last_name),
      'address', p.address,
      'postal_code', p.postal_code,
      'city', p.city,
      'tax_number', nullif(trim(inv.buyer_tax_number), ''))),
    total_eur = v_total,
    vat_breakdown = v_breakdown
  where id = inv.id;

  perform set_config('app.invoice_issuing', 'off', true);
end;
$$;
revoke execute on function public.issue_invoice_internal(uuid) from public, anon, authenticated;

-- A credit note is issued by the same issuer as the invoice it cancels.
create or replace function public.cancel_invoice(p_invoice_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  orig public.invoices;
  v_new uuid;
begin
  select * into orig from public.invoices
  where id = p_invoice_id and practice_id = public.current_practice_id()
  for update;
  if orig.id is null then raise exception 'invoice_not_found'; end if;
  if orig.status <> 'issued' or orig.kind <> 'invoice' then raise exception 'invoice_not_cancellable'; end if;
  if orig.cancelled_at is not null then raise exception 'invoice_already_cancelled'; end if;

  perform set_config('app.invoice_issuing', 'on', true);

  insert into public.invoices (practice_id, patient_id, appointment_id, kind, original_invoice_id, service_date, payment_method, buyer, note, issuer_id)
  values (orig.practice_id, orig.patient_id, orig.appointment_id, 'credit_note', orig.id, orig.service_date, orig.payment_method, orig.buyer,
          'Storno računa ' || orig.number, orig.issuer_id)
  returning id into v_new;

  insert into public.invoice_lines (invoice_id, position, service_id, code, name, unit, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent, performed_service_id)
  select v_new, position, service_id, code, name, unit, vat_rate, tooth_fdi, -quantity, unit_price_eur, discount_percent, performed_service_id
  from public.invoice_lines where invoice_id = orig.id;

  perform public.issue_invoice_internal(v_new);

  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set cancelled_at = now() where id = orig.id;
  perform set_config('app.invoice_issuing', 'off', true);
  return v_new;
end;
$$;
revoke execute on function public.cancel_invoice(uuid) from public, anon;
grant execute on function public.cancel_invoice(uuid) to authenticated;


-- ---- FURS per issuer (certificates, premises) ---------------------------------------
-- Baked in from supabase/migrations/066_issuer_furs.sql.

-- ---------------------------------------------------------------- Certificates
create table public.issuer_furs_certificates (
  issuer_id uuid primary key references public.issuers(id),
  practice_id uuid not null references public.practices(id),
  subject text not null,          -- RFC 2253, as FURS expects in the JWS header
  issuer_name text not null,      -- RFC 2253
  serial text not null check (serial ~ '^[0-9]+$'),  -- decimal
  tax_number text not null,       -- the tax number the certificate was issued for
  valid_from timestamptz,
  valid_to timestamptz,
  secret_id uuid not null,        -- vault.secrets row holding certificate + key
  uploaded_at timestamptz not null default now(),
  uploaded_by uuid references auth.users(id)
);
alter table public.issuer_furs_certificates enable row level security;
-- Read-only for the practice (public certificate details); only the
-- furs-certificate function (service role) writes.
create policy issuer_furs_certificates_select on public.issuer_furs_certificates for select
  using (practice_id = public.current_practice_id());

-- Stores (or replaces) an issuer's certificate + key in Vault. Service role only.
create or replace function public.set_issuer_furs_certificate(
  p_issuer_id uuid,
  p_secret text,
  p_subject text,
  p_issuer_name text,
  p_serial text,
  p_tax_number text,
  p_valid_from timestamptz,
  p_valid_to timestamptz,
  p_user uuid
)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_practice uuid;
  v_secret uuid;
begin
  select practice_id into v_practice from public.issuers where id = p_issuer_id;
  if v_practice is null then raise exception 'issuer_not_found'; end if;
  select secret_id into v_secret from public.issuer_furs_certificates where issuer_id = p_issuer_id;
  if v_secret is null then
    v_secret := vault.create_secret(p_secret, 'furs_certificate_' || p_issuer_id::text, 'FURS certificate + key of an issuer');
  else
    perform vault.update_secret(v_secret, p_secret);
  end if;
  insert into public.issuer_furs_certificates (issuer_id, practice_id, subject, issuer_name, serial, tax_number, valid_from, valid_to, secret_id, uploaded_at, uploaded_by)
  values (p_issuer_id, v_practice, p_subject, p_issuer_name, p_serial, p_tax_number, p_valid_from, p_valid_to, v_secret, now(), p_user)
  on conflict (issuer_id) do update set
    subject = excluded.subject, issuer_name = excluded.issuer_name, serial = excluded.serial,
    tax_number = excluded.tax_number, valid_from = excluded.valid_from, valid_to = excluded.valid_to,
    secret_id = excluded.secret_id, uploaded_at = now(), uploaded_by = excluded.uploaded_by;
end;
$$;
revoke all on function public.set_issuer_furs_certificate(uuid, text, text, text, text, text, timestamptz, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.set_issuer_furs_certificate(uuid, text, text, text, text, text, timestamptz, timestamptz, uuid) to service_role;

-- Reads an issuer's certificate + key from Vault (null = none uploaded). Service role only.
create or replace function public.get_issuer_furs_certificate(p_issuer_id uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select s.decrypted_secret
    from public.issuer_furs_certificates c
    join vault.decrypted_secrets s on s.id = c.secret_id
   where c.issuer_id = p_issuer_id;
$$;
revoke all on function public.get_issuer_furs_certificate(uuid) from public, anon, authenticated;
grant execute on function public.get_issuer_furs_certificate(uuid) to service_role;

-- ---------------------------------------------------------------- Premises per issuer
update public.furs_premises f set issuer_id = x.id
  from public.issuers x
 where x.practice_id = f.practice_id and x.is_default and f.issuer_id is null;
alter table public.furs_premises alter column issuer_id set not null;
alter table public.furs_premises drop constraint furs_premises_pkey;
alter table public.furs_premises add primary key (issuer_id, premise_code);
create index if not exists furs_premises_practice_idx on public.furs_premises(practice_id);

-- ---------------------------------------------------------------- ZZZS per issuer
-- The ZZZS šifrant is for dental services, so it's switched on per issuer
-- (Nastavitve → Cenik → that issuer). invoice_settings.use_zzzs_sifrant
-- stays as "any issuer uses it" (chart → invoice links read it).
alter table public.issuers add column use_zzzs_sifrant boolean not null default false;
update public.issuers i set use_zzzs_sifrant = s.use_zzzs_sifrant
  from public.invoice_settings s
 where s.practice_id = i.practice_id and i.is_default;


-- ---- One bill, several invoices -------------------------------------------------
-- Baked in from supabase/migrations/067_split_bill.sql.

alter table public.invoices add column bill_id uuid;
create index invoices_bill_id_idx on public.invoices(bill_id) where bill_id is not null;

-- A DRAFT may now hold other issuers' price-list items (issue_bill() splits
-- them); a line of another issuer on an issued invoice is still refused
-- (issue_invoice_internal checks it too).
create or replace function public.check_invoice_line_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_issuer uuid;
  v_invoice_issuer uuid;
  v_status text;
begin
  if new.service_id is null then return new; end if;
  select issuer_id into v_service_issuer from public.services where id = new.service_id;
  select issuer_id, status into v_invoice_issuer, v_status from public.invoices where id = new.invoice_id;
  if v_status = 'draft' then return new; end if;
  if v_service_issuer is not null and v_invoice_issuer is not null and v_service_issuer <> v_invoice_issuer then
    raise exception 'invoice_line_wrong_issuer' using errcode = '22023';
  end if;
  return new;
end;
$$;

-- Issues a draft — split per issuer when it holds several issuers' items.
-- p_methods: {"<issuer id>": "cash" | "card" | "transfer"} for the issuers
-- whose payment method differs from the draft's own (missing = the draft's
-- method when that issuer accepts it, else that issuer's default).
-- Returns the issued invoice ids, the draft's own first. A draft with only
-- another issuer's items simply becomes that issuer's invoice.
create or replace function public.issue_bill(p_invoice_id uuid, p_methods jsonb default '{}'::jsonb)
returns uuid[] language plpgsql security definer set search_path = public, pg_temp as $$
declare
  inv public.invoices;
  v_main_issuer uuid;
  v_other uuid;
  v_bill uuid;
  v_new uuid;
  v_ids uuid[] := array[]::uuid[];
  v_method text;
  v_issuer public.issuers;
begin
  select * into inv from public.invoices
   where id = p_invoice_id and practice_id = public.current_practice_id()
   for update;
  if inv.id is null then raise exception 'invoice_not_found'; end if;
  if inv.status <> 'draft' then raise exception 'invoice_not_draft'; end if;
  v_main_issuer := coalesce(inv.issuer_id, (select id from public.issuers where practice_id = inv.practice_id and is_default));

  -- Nothing would stay with the draft's own issuer (only another issuer's
  -- items): the draft simply becomes that issuer's invoice.
  if not exists (
    select 1 from public.invoice_lines l left join public.services sv on sv.id = l.service_id
     where l.invoice_id = inv.id and (sv.issuer_id is null or sv.issuer_id = v_main_issuer)
  ) then
    select sv.issuer_id into v_main_issuer
      from public.invoice_lines l join public.services sv on sv.id = l.service_id
     where l.invoice_id = inv.id
     order by l.position limit 1;
    if v_main_issuer is null then raise exception 'invoice_no_lines'; end if;
    update public.invoices set issuer_id = v_main_issuer where id = inv.id;  -- the trigger fixes the payment method
    select payment_method into inv.payment_method from public.invoices where id = inv.id;
  end if;

  -- The draft's own payment method, if one was given for its issuer.
  if p_methods ? v_main_issuer::text then
    perform set_config('app.invoice_issuing', 'on', true);
    update public.invoices set payment_method = p_methods ->> v_main_issuer::text where id = inv.id;
    perform set_config('app.invoice_issuing', 'off', true);
    inv.payment_method := p_methods ->> v_main_issuer::text;
  end if;

  for v_other in
    select distinct sv.issuer_id
      from public.invoice_lines l
      join public.services sv on sv.id = l.service_id
     where l.invoice_id = inv.id and sv.issuer_id is not null and sv.issuer_id <> v_main_issuer
  loop
    select * into v_issuer from public.issuers where id = v_other and practice_id = inv.practice_id;
    if v_issuer.id is null then raise exception 'issuer_not_in_practice'; end if;
    v_bill := coalesce(v_bill, gen_random_uuid());
    v_method := coalesce(
      p_methods ->> v_other::text,
      case when inv.payment_method = any (v_issuer.payment_methods) then inv.payment_method end,
      v_issuer.default_payment_method
    );

    perform set_config('app.invoice_issuing', 'on', true);
    insert into public.invoices (practice_id, patient_id, appointment_id, kind, service_date, buyer, buyer_tax_number, issuer_id, bill_id)
    values (inv.practice_id, inv.patient_id, inv.appointment_id, 'invoice', inv.service_date, inv.buyer, inv.buyer_tax_number, v_other, v_bill)
    returning id into v_new;
    -- After the insert: the insert trigger starts a draft on the issuer's default method.
    update public.invoices set payment_method = v_method where id = v_new;

    insert into public.invoice_lines (invoice_id, position, service_id, code, name, unit, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent, performed_service_id, treatment_plan_item_id)
    select v_new, row_number() over (order by l.position) - 1, l.service_id, l.code, l.name, l.unit, l.vat_rate, l.tooth_fdi, l.quantity, l.unit_price_eur, l.discount_percent, l.performed_service_id, l.treatment_plan_item_id
      from public.invoice_lines l
      join public.services sv on sv.id = l.service_id
     where l.invoice_id = inv.id and sv.issuer_id = v_other;
    delete from public.invoice_lines l
     using public.services sv
     where sv.id = l.service_id and l.invoice_id = inv.id and sv.issuer_id = v_other;
    perform set_config('app.invoice_issuing', 'off', true);

    v_ids := v_ids || v_new;
  end loop;

  if v_bill is not null then
    perform set_config('app.invoice_issuing', 'on', true);
    update public.invoices set bill_id = v_bill where id = inv.id;
    perform set_config('app.invoice_issuing', 'off', true);
  end if;

  -- The draft itself (it always keeps at least one line — see above).
  perform public.issue_invoice_internal(inv.id);
  v_ids := array[inv.id] || v_ids;

  foreach v_new in array v_ids loop
    if v_new <> inv.id then perform public.issue_invoice_internal(v_new); end if;
  end loop;
  return v_ids;
end;
$$;
revoke execute on function public.issue_bill(uuid, jsonb) from public, anon;
grant execute on function public.issue_bill(uuid, jsonb) to authenticated;


-- ---- Skladišče (phase 1) --------------------------------------------------------
-- Baked in from supabase/migrations/068_warehouse.sql. Its last block (existing
-- packages → an opening document) finds nothing in a new project.

-- ---------------------------------------------------------------- Articles
alter table public.material_products
  alter column code_type drop not null,
  alter column product_code drop not null,
  add column issuer_id uuid references public.issuers(id),
  add column sku text check (sku is null or length(trim(sku)) between 1 and 40),
  add column unit text not null default 'kos' check (length(trim(unit)) between 1 and 20),
  add column ean text check (ean is null or ean ~ '^[0-9]{8,14}$'),
  add column sale_price numeric(10,2) check (sale_price is null or sale_price >= 0),
  add column vat_rate numeric(4,1) not null default 0 check (vat_rate between 0 and 100),
  add column for_sale boolean not null default false,
  add column consumable boolean not null default true,
  add column min_stock numeric(12,3) check (min_stock is null or min_stock >= 0),
  add column location text check (location is null or length(location) <= 60),
  add column last_purchase_price numeric(12,4),   -- supplier's net unit price on the last receipt
  add column archived_at timestamptz,
  add constraint material_products_code_pair check ((code_type is null) = (product_code is null));
create index material_products_issuer_idx on public.material_products(issuer_id);
create unique index material_products_sku_idx on public.material_products(issuer_id, lower(sku)) where sku is not null;
create unique index material_products_ean_idx on public.material_products(issuer_id, ean) where ean is not null;

update public.material_products p
   set issuer_id = i.id
  from public.issuers i
 where i.practice_id = p.practice_id and i.is_default and p.issuer_id is null;

-- Issuer: the default one when not given, must belong to the practice, and
-- can't change once the article is on a document. No UDI code = no MDR.
create or replace function public.prepare_material_product()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.issuer_id is null then
    select id into new.issuer_id from public.issuers where practice_id = new.practice_id and is_default;
  elsif not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if new.practice_id <> old.practice_id then
      raise exception 'Artikla ni mogoče prestaviti v drugo ordinacijo.' using errcode = '42501';
    end if;
    if new.issuer_id is distinct from old.issuer_id
       and exists (select 1 from public.stock_document_lines where article_id = old.id) then
      raise exception 'Artikel je že na dokumentih skladišča — izdajatelja ni mogoče zamenjati.' using errcode = '22023';
    end if;
    -- The UDI code identifies scanned packages: fixed once set.
    if old.product_code is not null then
      new.code_type := old.code_type;
      new.product_code := old.product_code;
    end if;
  end if;
  if new.product_code is null then
    new.track_mdr := false;
    new.single_use := false;
  end if;
  new.sku := nullif(trim(new.sku), '');
  new.location := nullif(trim(new.location), '');
  new.unit := trim(new.unit);
  return new;
end;
$$;
create trigger prepare_material_product_trigger
  before insert or update on public.material_products
  for each row execute function public.prepare_material_product();

-- ---------------------------------------------------------------- Suppliers
create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  name text not null check (length(trim(name)) between 1 and 200),
  tax_number text check (tax_number is null or length(tax_number) <= 20),
  vat_registered boolean not null default true,
  address text check (address is null or length(address) <= 200),
  postal_code text check (postal_code is null or length(postal_code) <= 20),
  city text check (city is null or length(city) <= 100),
  country text not null default 'SI' check (length(country) between 2 and 60),
  email text check (email is null or length(email) <= 200),
  phone text check (phone is null or length(phone) <= 40),
  note text check (note is null or length(note) <= 1000),
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index suppliers_practice_idx on public.suppliers(practice_id);
alter table public.suppliers enable row level security;
create policy suppliers_select on public.suppliers for select using (practice_id = public.current_practice_id());
create policy suppliers_insert on public.suppliers for insert with check (practice_id = public.current_practice_id());
create policy suppliers_update on public.suppliers for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
-- Archived, never deleted (documents point at them).

-- ---------------------------------------------------------------- Warehouses
create table public.warehouses (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  issuer_id uuid not null references public.issuers(id),
  name text not null check (length(trim(name)) between 1 and 100),
  note text check (note is null or length(note) <= 500),
  sort_order integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index warehouses_issuer_idx on public.warehouses(issuer_id);

create or replace function public.prepare_warehouse()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if new.practice_id <> old.practice_id or new.issuer_id <> old.issuer_id then
      raise exception 'Skladišča ni mogoče prestaviti k drugemu izdajatelju.' using errcode = '22023';
    end if;
    if new.archived_at is not null and old.archived_at is null
       and exists (select 1 from public.stock_balances where warehouse_id = old.id and quantity <> 0) then
      raise exception 'V skladišču je še zaloga — arhivirati ga ni mogoče.' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
create trigger prepare_warehouse_trigger
  before insert or update on public.warehouses
  for each row execute function public.prepare_warehouse();

alter table public.warehouses enable row level security;
create policy warehouses_select on public.warehouses for select using (practice_id = public.current_practice_id());
create policy warehouses_insert on public.warehouses for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy warehouses_update on public.warehouses for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

-- Every issuer gets a main warehouse.
create or replace function public.create_issuer_warehouse()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.warehouses (practice_id, issuer_id, name) values (new.practice_id, new.id, 'Glavno skladišče');
  return null;
end;
$$;
create trigger create_issuer_warehouse_trigger
  after insert on public.issuers
  for each row execute function public.create_issuer_warehouse();
insert into public.warehouses (practice_id, issuer_id, name)
select practice_id, id, 'Glavno skladišče' from public.issuers;

-- ---------------------------------------------------------------- Documents
create table public.stock_documents (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  issuer_id uuid not null references public.issuers(id),
  warehouse_id uuid not null references public.warehouses(id),
  kind text not null check (kind in ('receipt', 'opening')),
  status text not null default 'draft' check (status in ('draft', 'posted', 'cancelled')),
  number text,
  year integer,
  seq integer,
  doc_date date not null default (now() at time zone 'Europe/Ljubljana')::date,
  supplier_id uuid references public.suppliers(id),
  supplier_doc_number text check (supplier_doc_number is null or length(supplier_doc_number) <= 60),
  supplier_doc_date date,
  note text check (note is null or length(note) <= 2000),
  total_net numeric(12,2),
  total_vat numeric(12,2),
  total_cost numeric(12,2),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  posted_at timestamptz,
  posted_by_name text,
  cancelled_at timestamptz,
  cancelled_by_name text
);
create index stock_documents_issuer_idx on public.stock_documents(issuer_id, doc_date desc);
create unique index stock_documents_number_idx on public.stock_documents(issuer_id, year, seq) where seq is not null;

create table public.stock_document_lines (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.stock_documents(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  position integer not null default 0,
  article_id uuid not null references public.material_products(id),
  quantity numeric(12,3) not null check (quantity > 0 and quantity <= 100000),
  unit_price numeric(12,4) not null default 0 check (unit_price >= 0),   -- supplier's net price per unit
  discount_percent numeric(5,2) not null default 0 check (discount_percent between 0 and 100),
  vat_rate numeric(4,1) not null default 0 check (vat_rate between 0 and 100),
  lot text check (lot is null or length(lot) <= 40),
  serial text check (serial is null or length(serial) <= 40),
  expiry_date date,
  production_date date,
  raw_code text check (raw_code is null or length(raw_code) <= 300),
  -- Set on posting.
  line_net numeric(12,2),
  line_vat numeric(12,2),
  line_cost numeric(12,2)
);
create index stock_document_lines_document_idx on public.stock_document_lines(document_id, position);
create index stock_document_lines_article_idx on public.stock_document_lines(article_id);
create index stock_document_lines_lot_idx on public.stock_document_lines(practice_id, lot) where lot is not null;

create table public.stock_doc_sequences (
  issuer_id uuid not null references public.issuers(id),
  year integer not null,
  last_seq integer not null default 0,
  primary key (issuer_id, year)
);
alter table public.stock_doc_sequences enable row level security;  -- no policies: functions only

create table public.stock_balances (
  warehouse_id uuid not null references public.warehouses(id),
  article_id uuid not null references public.material_products(id),
  practice_id uuid not null references public.practices(id),
  issuer_id uuid not null references public.issuers(id),
  quantity numeric(14,3) not null default 0,
  value numeric(14,2) not null default 0,
  primary key (warehouse_id, article_id)
);
create index stock_balances_issuer_idx on public.stock_balances(issuer_id, article_id);
alter table public.stock_balances enable row level security;
create policy stock_balances_select on public.stock_balances for select using (practice_id = public.current_practice_id());

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  issuer_id uuid not null references public.issuers(id),
  warehouse_id uuid not null references public.warehouses(id),
  article_id uuid not null references public.material_products(id),
  kind text not null check (kind in ('receipt', 'opening', 'consumption', 'writeoff', 'back_to_stock', 'cancel')),
  quantity numeric(14,3) not null,          -- + in, − out
  value numeric(14,2) not null,             -- + in, − out
  quantity_after numeric(14,3) not null,    -- warehouse balance after this movement
  value_after numeric(14,2) not null,
  document_id uuid references public.stock_documents(id),
  line_id uuid references public.stock_document_lines(id),
  item_id uuid references public.material_items(id) on delete set null,
  room_id uuid references public.rooms(id) on delete set null,
  occurred_on date not null,
  created_at timestamptz not null default now(),
  created_by_name text
);
create index stock_movements_article_idx on public.stock_movements(article_id, occurred_on, created_at);
create index stock_movements_issuer_idx on public.stock_movements(issuer_id, occurred_on);
alter table public.stock_movements enable row level security;
create policy stock_movements_select on public.stock_movements for select using (practice_id = public.current_practice_id());

-- Packages know where they came from.
alter table public.material_items
  add column warehouse_id uuid references public.warehouses(id),
  add column document_line_id uuid references public.stock_document_lines(id);
create index material_items_line_idx on public.material_items(document_line_id);

-- ---------------------------------------------------------------- Guards
-- Browsers create and edit DRAFT receipts only; posting, numbers, totals and
-- cancelling go through the functions below (flag app.stock_posting).
create or replace function public.guard_stock_document()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče izbrisati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.warehouses where id = new.warehouse_id and issuer_id = new.issuer_id) then
    raise exception 'Skladišče ne pripada temu izdajatelju.' using errcode = '42501';
  end if;
  if new.supplier_id is not null and not exists (select 1 from public.suppliers where id = new.supplier_id and practice_id = new.practice_id) then
    raise exception 'Dobavitelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_internal then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind <> 'receipt' then
      raise exception 'Te vrste dokumenta ni mogoče ustvariti.' using errcode = '42501';
    end if;
    new.status := 'draft';
    new.number := null; new.year := null; new.seq := null;
    new.total_net := null; new.total_vat := null; new.total_cost := null;
    new.posted_at := null; new.posted_by_name := null; new.cancelled_at := null; new.cancelled_by_name := null;
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
    return new;
  end if;
  if old.status <> 'draft' then
    raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if new.practice_id <> old.practice_id or new.issuer_id <> old.issuer_id or new.kind <> old.kind then
    raise exception 'Izdajatelja in vrste dokumenta ni mogoče spremeniti.' using errcode = '22023';
  end if;
  new.status := 'draft';
  new.number := null; new.year := null; new.seq := null;
  new.total_net := null; new.total_vat := null; new.total_cost := null;
  new.posted_at := null; new.posted_by_name := null; new.cancelled_at := null; new.cancelled_by_name := null;
  new.created_at := old.created_at; new.created_by := old.created_by; new.created_by_name := old.created_by_name;
  return new;
end;
$$;
create trigger guard_stock_document_trigger
  before insert or update or delete on public.stock_documents
  for each row execute function public.guard_stock_document();

alter table public.stock_documents enable row level security;
create policy stock_documents_select on public.stock_documents for select using (practice_id = public.current_practice_id());
create policy stock_documents_insert on public.stock_documents for insert with check (practice_id = public.current_practice_id());
create policy stock_documents_update on public.stock_documents for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy stock_documents_delete on public.stock_documents for delete
  using (practice_id = public.current_practice_id() and status = 'draft');
create trigger audit_stock_documents after insert or update or delete on public.stock_documents
  for each row execute function public.audit_row_change();

create or replace function public.guard_stock_document_line()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_article public.material_products%rowtype;
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  select * into v_doc from public.stock_documents
   where id = case when tg_op = 'DELETE' then old.document_id else new.document_id end;
  if tg_op = 'DELETE' then
    -- A draft's lines go with it; a posted document's lines stay.
    if found and v_doc.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not found then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if not v_internal then
    if v_doc.status <> 'draft' then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.document_id <> old.document_id then
      raise exception 'Vrstice ni mogoče prestaviti na drug dokument.' using errcode = '22023';
    end if;
    new.line_net := null; new.line_vat := null; new.line_cost := null;
  end if;
  new.practice_id := v_doc.practice_id;
  select * into v_article from public.material_products where id = new.article_id;
  if not found or v_article.practice_id <> v_doc.practice_id then
    raise exception 'Artikel ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_article.issuer_id is distinct from v_doc.issuer_id then
    raise exception 'Artikel »%« pripada drugemu izdajatelju.', v_article.name using errcode = '22023';
  end if;
  if v_article.product_code is null then
    -- Kept by quantity: no package details.
    new.lot := null; new.serial := null; new.expiry_date := null; new.production_date := null; new.raw_code := null;
  else
    if new.quantity <> trunc(new.quantity) then
      raise exception 'Artikel »%« se vodi po paketih — količina mora biti celo število.', v_article.name using errcode = '22023';
    end if;
    if new.serial is not null and new.quantity <> 1 and not v_internal then
      raise exception 'Paket s serijsko številko je en sam — količina mora biti 1.' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
create trigger guard_stock_document_line_trigger
  before insert or update or delete on public.stock_document_lines
  for each row execute function public.guard_stock_document_line();

alter table public.stock_document_lines enable row level security;
create policy stock_document_lines_select on public.stock_document_lines for select using (practice_id = public.current_practice_id());
create policy stock_document_lines_insert on public.stock_document_lines for insert with check (practice_id = public.current_practice_id());
create policy stock_document_lines_update on public.stock_document_lines for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy stock_document_lines_delete on public.stock_document_lines for delete using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Ledger core
-- One change of stock: updates the warehouse balance and writes the movement.
-- p_value null = at the average price (out) / the average or last purchase
-- price (back in). Refuses to go below zero. Returns the movement's value.
create or replace function public._stock_apply(
  p_warehouse_id uuid, p_article_id uuid, p_quantity numeric, p_value numeric, p_kind text,
  p_document_id uuid, p_line_id uuid, p_item_id uuid, p_room_id uuid, p_on date
) returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_wh public.warehouses%rowtype;
  v_bal public.stock_balances%rowtype;
  v_value numeric;
  v_last numeric;
  v_name text;
begin
  select * into v_wh from public.warehouses where id = p_warehouse_id;
  insert into public.stock_balances (warehouse_id, article_id, practice_id, issuer_id)
  values (p_warehouse_id, p_article_id, v_wh.practice_id, v_wh.issuer_id)
  on conflict (warehouse_id, article_id) do nothing;
  select * into v_bal from public.stock_balances where warehouse_id = p_warehouse_id and article_id = p_article_id for update;
  if p_quantity < 0 then
    if v_bal.quantity + p_quantity < 0 then
      select name into v_name from public.material_products where id = p_article_id;
      raise exception 'Na zalogi ni dovolj: »%« (na zalogi %).', v_name, v_bal.quantity using errcode = '22023';
    end if;
    if v_bal.quantity + p_quantity = 0 then
      v_value := -v_bal.value;                       -- the last pieces take what's left
    elsif p_value is not null then
      v_value := p_value;
    else
      v_value := -round(-p_quantity * v_bal.value / v_bal.quantity, 2);
    end if;
  else
    if p_value is not null then
      v_value := p_value;
    elsif v_bal.quantity > 0 then
      v_value := round(p_quantity * v_bal.value / v_bal.quantity, 2);
    else
      select last_purchase_price into v_last from public.material_products where id = p_article_id;
      v_value := round(p_quantity * coalesce(v_last, 0), 2);
    end if;
  end if;
  update public.stock_balances
     set quantity = quantity + p_quantity, value = value + v_value
   where warehouse_id = p_warehouse_id and article_id = p_article_id
   returning * into v_bal;
  insert into public.stock_movements (
    practice_id, issuer_id, warehouse_id, article_id, kind, quantity, value, quantity_after, value_after,
    document_id, line_id, item_id, room_id, occurred_on, created_by_name
  ) values (
    v_wh.practice_id, v_wh.issuer_id, p_warehouse_id, p_article_id, p_kind, p_quantity, v_value, v_bal.quantity, v_bal.value,
    p_document_id, p_line_id, p_item_id, p_room_id,
    coalesce(p_on, (now() at time zone 'Europe/Ljubljana')::date),
    coalesce(public.current_user_display_name(), 'sistem')
  );
  return v_value;
end;
$$;
revoke all on function public._stock_apply(uuid, uuid, numeric, numeric, text, uuid, uuid, uuid, uuid, date) from public;

-- Books a draft: numbers it, computes line values (net + VAT for an issuer
-- that isn't a VAT payer), writes the movements, creates one stock package
-- per piece of a UDI-coded article (unless p_create_packages is false — the
-- migration's opening document reuses the existing packages).
create or replace function public._post_stock_document(p_document_id uuid, p_create_packages boolean)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_vat_payer boolean;
  v_line record;
  v_net numeric; v_vat numeric; v_cost numeric;
  v_year integer;
  v_seq integer;
  v_number text;
  v_total_net numeric := 0; v_total_vat numeric := 0; v_total_cost numeric := 0;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if v_doc.status <> 'draft' then
    raise exception 'Dokument je že potrjen.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_document_lines where document_id = p_document_id) then
    raise exception 'Dokument nima vrstic.' using errcode = '22023';
  end if;
  if v_doc.kind = 'receipt' and v_doc.supplier_id is null then
    raise exception 'Izberite dobavitelja.' using errcode = '22023';
  end if;
  select vat_payer into v_vat_payer from public.issuers where id = v_doc.issuer_id;
  perform set_config('app.stock_posting', 'on', true);

  v_year := extract(year from v_doc.doc_date)::integer;
  insert into public.stock_doc_sequences (issuer_id, year, last_seq) values (v_doc.issuer_id, v_year, 1)
  on conflict (issuer_id, year) do update set last_seq = public.stock_doc_sequences.last_seq + 1
  returning last_seq into v_seq;
  v_number := lpad((v_year % 100)::text, 2, '0') || '-' || lpad(v_seq::text, 4, '0');

  for v_line in
    select l.*, a.product_code, a.code_type
      from public.stock_document_lines l join public.material_products a on a.id = l.article_id
     where l.document_id = p_document_id order by l.position, l.id
  loop
    v_net := round(v_line.quantity * v_line.unit_price * (1 - v_line.discount_percent / 100), 2);
    v_vat := round(v_net * v_line.vat_rate / 100, 2);
    v_cost := v_net + case when coalesce(v_vat_payer, true) then 0 else v_vat end;
    update public.stock_document_lines set line_net = v_net, line_vat = v_vat, line_cost = v_cost where id = v_line.id;
    perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, v_line.quantity, v_cost, v_doc.kind,
                                v_doc.id, v_line.id, null, null, v_doc.doc_date);
    if v_line.quantity > 0 then
      -- The supplier's net price per unit after discount (prefills the next receipt).
      update public.material_products set last_purchase_price = round(v_net / v_line.quantity, 4)
       where id = v_line.article_id and v_doc.kind = 'receipt';
    end if;
    if p_create_packages and v_line.product_code is not null then
      insert into public.material_items (
        practice_id, product_id, code_type, product_code, lot, serial, expiry_date, production_date, raw_code,
        status, warehouse_id, document_line_id
      )
      select v_doc.practice_id, v_line.article_id, v_line.code_type, v_line.product_code, v_line.lot, v_line.serial,
             v_line.expiry_date, v_line.production_date, coalesce(v_line.raw_code, v_line.product_code),
             'in_stock', v_doc.warehouse_id, v_line.id
        from generate_series(1, v_line.quantity::integer);
    end if;
    v_total_net := v_total_net + v_net;
    v_total_vat := v_total_vat + v_vat;
    v_total_cost := v_total_cost + v_cost;
  end loop;

  update public.stock_documents
     set status = 'posted', number = v_number, year = v_year, seq = v_seq,
         total_net = v_total_net, total_vat = v_total_vat, total_cost = v_total_cost,
         posted_at = now(), posted_by_name = coalesce(public.current_user_display_name(), 'sistem')
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
  return v_number;
end;
$$;
revoke all on function public._post_stock_document(uuid, boolean) from public, anon, authenticated;

create or replace function public.post_stock_document(p_document_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.stock_documents where id = p_document_id and practice_id = public.current_practice_id()) then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  return public._post_stock_document(p_document_id, true);
end;
$$;
revoke all on function public.post_stock_document(uuid) from public;
grant execute on function public.post_stock_document(uuid) to authenticated;

-- Cancels a posted receipt while nothing from it has been used: its stock
-- goes out again at the value it came in with, its packages are removed.
create or replace function public.cancel_stock_document(p_document_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_line record;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if not found or v_doc.practice_id is distinct from public.current_practice_id() then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if v_doc.status <> 'posted' then
    raise exception 'Stornirati je mogoče le potrjen dokument.' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.material_items i join public.stock_document_lines l on l.id = i.document_line_id
     where l.document_id = p_document_id and i.status <> 'in_stock'
  ) then
    raise exception 'Nekateri paketi iz tega dokumenta so že odprti, porabljeni ali zavrženi — storno ni mogoč.' using errcode = '22023';
  end if;
  perform set_config('app.stock_posting', 'on', true);
  for v_line in select * from public.stock_document_lines where document_id = p_document_id order by position, id loop
    perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, -v_line.quantity, -coalesce(v_line.line_cost, 0), 'cancel',
                                v_doc.id, v_line.id, null, null, null);
  end loop;
  delete from public.material_items i using public.stock_document_lines l
   where l.id = i.document_line_id and l.document_id = p_document_id;
  update public.stock_documents
     set status = 'cancelled', cancelled_at = now(), cancelled_by_name = public.current_user_display_name()
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
end;
$$;
revoke all on function public.cancel_stock_document(uuid) from public;
grant execute on function public.cancel_stock_document(uuid) to authenticated;

-- Stock on a date (Zaloga), as seen by the caller (RLS applies).
create or replace function public.stock_report(p_issuer_id uuid, p_warehouse_id uuid, p_date date)
returns table (article_id uuid, qty_in numeric, qty_out numeric, quantity numeric, value numeric)
language sql stable security invoker set search_path = public, pg_temp as $$
  select m.article_id,
         sum(greatest(m.quantity, 0)),
         sum(greatest(-m.quantity, 0)),
         sum(m.quantity),
         sum(m.value)
    from public.stock_movements m
   where m.issuer_id = p_issuer_id
     and (p_warehouse_id is null or m.warehouse_id = p_warehouse_id)
     and m.occurred_on <= p_date
   group by m.article_id
$$;
grant execute on function public.stock_report(uuid, uuid, date) to authenticated;

-- ---------------------------------------------------------------- Packages
-- As in 063/064, plus: the warehouse and document line are set only by
-- posting (flag), and never change afterwards.
create or replace function public.prepare_material_item()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  if not exists (select 1 from public.material_products where id = new.product_id and practice_id = new.practice_id) then
    raise exception 'Izdelek ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    new.received_at := now();
    new.received_by_name := public.current_user_display_name();
    new.expiry_warned_at := null;
    new.expired_warned_at := null;
    if not v_internal then
      new.warehouse_id := null;
      new.document_line_id := null;
    end if;
    if new.status = 'in_stock' then
      new.opened_at := null; new.opened_by_name := null; new.closed_at := null; new.closed_by_name := null;
    end if;
  else
    if new.practice_id <> old.practice_id then
      raise exception 'Paketa ni mogoče prestaviti v drugo ordinacijo.' using errcode = '42501';
    end if;
    new.received_at := old.received_at;
    new.received_by_name := old.received_by_name;
    -- The package's identity never changes once received.
    new.product_id := old.product_id; new.code_type := old.code_type; new.product_code := old.product_code;
    new.lot := old.lot; new.serial := old.serial; new.expiry_date := old.expiry_date;
    new.production_date := old.production_date; new.raw_code := old.raw_code;
    if not v_internal then
      new.warehouse_id := old.warehouse_id;
      new.document_line_id := old.document_line_id;
    end if;
    if auth.uid() is not null then
      new.expiry_warned_at := old.expiry_warned_at;
      new.expired_warned_at := old.expired_warned_at;
    end if;
  end if;
  -- Status stamps.
  if new.status = 'in_stock' then
    new.opened_at := null; new.opened_by_name := null; new.closed_at := null; new.closed_by_name := null;
  elsif new.status = 'open' then
    if tg_op = 'INSERT' or old.status <> 'open' then
      new.opened_at := now();
      new.opened_by_name := public.current_user_display_name();
    else
      new.opened_at := old.opened_at; new.opened_by_name := old.opened_by_name;
    end if;
    new.closed_at := null; new.closed_by_name := null;
  else
    if tg_op = 'INSERT' or old.status not in ('used_up', 'discarded') then
      new.closed_at := now();
      new.closed_by_name := public.current_user_display_name();
    else
      new.closed_at := old.closed_at; new.closed_by_name := old.closed_by_name;
    end if;
    if tg_op = 'UPDATE' then
      new.opened_at := old.opened_at; new.opened_by_name := old.opened_by_name;
    end if;
  end if;
  return new;
end;
$$;

-- A booked package leaving stock (opened / used / discarded) takes one unit
-- out at the average price; coming back (a single-use package removed from a
-- patient) puts one back.
create or replace function public.material_item_stock_movement()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.warehouse_id is null or new.status = old.status
     or coalesce(current_setting('app.stock_posting', true), '') = 'on' then
    return null;
  end if;
  if old.status = 'in_stock' then
    perform public._stock_apply(new.warehouse_id, new.product_id, -1, null,
                                case when new.status = 'discarded' then 'writeoff' else 'consumption' end,
                                null, null, new.id, new.room_id, null);
  elsif new.status = 'in_stock' then
    perform public._stock_apply(new.warehouse_id, new.product_id, 1, null, 'back_to_stock', null, null, new.id, null, null);
  end if;
  return null;
end;
$$;
create trigger material_item_stock_movement_trigger
  after update of status on public.material_items
  for each row execute function public.material_item_stock_movement();

-- A booked package is in the ledger: corrected by discarding (write-off) or by
-- cancelling its receipt, never deleted.
drop policy if exists material_items_delete on public.material_items;
create policy material_items_delete on public.material_items for delete
  using (practice_id = public.current_practice_id() and status = 'in_stock' and warehouse_id is null);

-- ---------------------------------------------------------------- Existing packages → opening stock
do $$
declare
  r record;
  g record;
  v_doc uuid;
  v_wh uuid;
  v_line uuid;
  v_pos integer;
begin
  perform set_config('app.stock_posting', 'on', true);
  for r in
    select distinct p.issuer_id, p.practice_id
      from public.material_items i join public.material_products p on p.id = i.product_id
     where i.status = 'in_stock' and i.warehouse_id is null and p.issuer_id is not null
  loop
    select id into v_wh from public.warehouses where issuer_id = r.issuer_id order by sort_order, created_at limit 1;
    insert into public.stock_documents (practice_id, issuer_id, warehouse_id, kind, note, created_by_name)
    values (r.practice_id, r.issuer_id, v_wh, 'opening',
            'Začetno stanje — paketi, prevzeti pred uvedbo skladišča (brez nabavnih cen).', 'sistem')
    returning id into v_doc;
    v_pos := 0;
    for g in
      select i.product_id, i.lot, i.expiry_date, i.serial, min(i.raw_code) as raw_code, count(*) as n
        from public.material_items i join public.material_products p on p.id = i.product_id
       where p.issuer_id = r.issuer_id and i.status = 'in_stock' and i.warehouse_id is null
       group by i.product_id, i.lot, i.expiry_date, i.serial
    loop
      v_pos := v_pos + 1;
      insert into public.stock_document_lines (document_id, practice_id, position, article_id, quantity, unit_price, lot, serial, expiry_date, raw_code)
      values (v_doc, r.practice_id, v_pos, g.product_id, g.n, 0, g.lot, g.serial, g.expiry_date, g.raw_code)
      returning id into v_line;
      update public.material_items
         set warehouse_id = v_wh, document_line_id = v_line
       where product_id = g.product_id and status = 'in_stock' and warehouse_id is null
         and lot is not distinct from g.lot and expiry_date is not distinct from g.expiry_date
         and serial is not distinct from g.serial;
    end loop;
    perform public._post_stock_document(v_doc, false);
    perform set_config('app.stock_posting', 'on', true);
  end loop;
  perform set_config('app.stock_posting', 'off', true);
end;
$$;


-- ---- Prevzem amounts like an invoice -----------------------------------------------
-- Baked in from supabase/migrations/069_receipt_amounts.sql.

alter table public.stock_documents
  add column delivery_note_number text check (delivery_note_number is null or length(delivery_note_number) <= 60),
  add column doc_discount_percent numeric(5,2) not null default 0 check (doc_discount_percent between 0 and 100),
  add column extra_costs numeric(12,2) not null default 0 check (extra_costs between 0 and 1000000),
  add column extra_costs_vat_rate numeric(4,1) not null default 22 check (extra_costs_vat_rate between 0 and 100),
  add column vat_adjustment numeric(12,2) not null default 0 check (vat_adjustment between -5 and 5),
  add column invoice_total numeric(12,2) check (invoice_total is null or invoice_total between 0 and 10000000),
  add column total_extra numeric(12,2),
  add column total_extra_vat numeric(12,2);

alter table public.stock_document_lines
  add column net_amount numeric(12,2) check (net_amount is null or net_amount between 0 and 10000000),
  add column line_extra numeric(12,2),
  add column line_extra_vat numeric(12,2);

-- ---------------------------------------------------------------- Guards (as in 068, + the new computed columns)
create or replace function public.guard_stock_document()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče izbrisati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.warehouses where id = new.warehouse_id and issuer_id = new.issuer_id) then
    raise exception 'Skladišče ne pripada temu izdajatelju.' using errcode = '42501';
  end if;
  if new.supplier_id is not null and not exists (select 1 from public.suppliers where id = new.supplier_id and practice_id = new.practice_id) then
    raise exception 'Dobavitelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_internal then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind <> 'receipt' then
      raise exception 'Te vrste dokumenta ni mogoče ustvariti.' using errcode = '42501';
    end if;
    new.status := 'draft';
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
  else
    if old.status <> 'draft' then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if new.practice_id <> old.practice_id or new.issuer_id <> old.issuer_id or new.kind <> old.kind then
      raise exception 'Izdajatelja in vrste dokumenta ni mogoče spremeniti.' using errcode = '22023';
    end if;
    new.status := 'draft';
    new.created_at := old.created_at; new.created_by := old.created_by; new.created_by_name := old.created_by_name;
  end if;
  new.number := null; new.year := null; new.seq := null;
  new.total_net := null; new.total_vat := null; new.total_cost := null; new.total_extra := null; new.total_extra_vat := null;
  new.posted_at := null; new.posted_by_name := null; new.cancelled_at := null; new.cancelled_by_name := null;
  return new;
end;
$$;

create or replace function public.guard_stock_document_line()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_article public.material_products%rowtype;
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  select * into v_doc from public.stock_documents
   where id = case when tg_op = 'DELETE' then old.document_id else new.document_id end;
  if tg_op = 'DELETE' then
    if found and v_doc.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not found then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if not v_internal then
    if v_doc.status <> 'draft' then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.document_id <> old.document_id then
      raise exception 'Vrstice ni mogoče prestaviti na drug dokument.' using errcode = '22023';
    end if;
    new.line_net := null; new.line_vat := null; new.line_cost := null; new.line_extra := null; new.line_extra_vat := null;
  end if;
  new.practice_id := v_doc.practice_id;
  select * into v_article from public.material_products where id = new.article_id;
  if not found or v_article.practice_id <> v_doc.practice_id then
    raise exception 'Artikel ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_article.issuer_id is distinct from v_doc.issuer_id then
    raise exception 'Artikel »%« pripada drugemu izdajatelju.', v_article.name using errcode = '22023';
  end if;
  if v_article.product_code is null then
    new.lot := null; new.serial := null; new.expiry_date := null; new.production_date := null; new.raw_code := null;
  else
    if new.quantity <> trunc(new.quantity) then
      raise exception 'Artikel »%« se vodi po paketih — količina mora biti celo število.', v_article.name using errcode = '22023';
    end if;
    if new.serial is not null and new.quantity <> 1 and not v_internal then
      raise exception 'Paket s serijsko številko je en sam — količina mora biti 1.' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------- Spreading
-- Splits p_amount over the weights: each part round(amount × w / Σw, 2), the
-- largest weight (first such) takes the rest; all weights 0 → all to the first.
create or replace function public._stock_allocate(p_amount numeric, p_weights numeric[])
returns numeric[]
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  n integer := coalesce(array_length(p_weights, 1), 0);
  v_total numeric := 0;
  v_big integer := 1;
  v_res numeric[] := '{}';
  v_sum numeric := 0;
  i integer;
begin
  if n = 0 then
    return v_res;
  end if;
  for i in 1..n loop
    v_total := v_total + p_weights[i];
    if p_weights[i] > p_weights[v_big] then v_big := i; end if;
  end loop;
  for i in 1..n loop
    if v_total = 0 then
      v_res[i] := case when i = 1 then p_amount else 0 end;
    elsif i = v_big then
      v_res[i] := 0;
    else
      v_res[i] := round(p_amount * p_weights[i] / v_total, 2);
    end if;
    v_sum := v_sum + v_res[i];
  end loop;
  if v_total <> 0 then
    v_res[v_big] := p_amount - v_sum;
  end if;
  return v_res;
end;
$$;
revoke all on function public._stock_allocate(numeric, numeric[]) from public;

-- ---------------------------------------------------------------- Posting (as in 068, with the new amounts)
create or replace function public._post_stock_document(p_document_id uuid, p_create_packages boolean)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_vat_payer boolean;
  v_ids uuid[];
  v_base numeric[];
  v_rates numeric[];
  v_net numeric[] := '{}';
  v_vat numeric[] := '{}';
  v_extra numeric[];
  v_extra_vat numeric[];
  v_alloc numeric[];
  v_weights numeric[];
  v_disc numeric;
  v_rate numeric;
  v_big integer := 1;
  n integer;
  i integer;
  v_line record;
  v_cost numeric;
  v_year integer;
  v_seq integer;
  v_number text;
  v_total_cost numeric := 0;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if v_doc.status <> 'draft' then
    raise exception 'Dokument je že potrjen.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_document_lines where document_id = p_document_id) then
    raise exception 'Dokument nima vrstic.' using errcode = '22023';
  end if;
  if v_doc.kind = 'receipt' and v_doc.supplier_id is null then
    raise exception 'Izberite dobavitelja.' using errcode = '22023';
  end if;
  select vat_payer into v_vat_payer from public.issuers where id = v_doc.issuer_id;
  perform set_config('app.stock_posting', 'on', true);

  -- Line values before the document discount.
  select array_agg(id order by position, id),
         array_agg(coalesce(net_amount, round(quantity * unit_price * (1 - discount_percent / 100), 2)) order by position, id),
         array_agg(vat_rate order by position, id)
    into v_ids, v_base, v_rates
    from public.stock_document_lines where document_id = p_document_id;
  n := array_length(v_ids, 1);

  -- Document discount, spread by value.
  v_disc := round((select sum(x) from unnest(v_base) x) * v_doc.doc_discount_percent / 100, 2);
  v_alloc := public._stock_allocate(v_disc, v_base);
  for i in 1..n loop
    v_net[i] := v_base[i] - v_alloc[i];
    v_vat[i] := 0;
    if v_net[i] > v_net[v_big] then v_big := i; end if;
  end loop;

  -- VAT per rate on the total, spread over that rate's lines.
  for v_rate in select distinct r from unnest(v_rates) r loop
    v_weights := '{}';
    for i in 1..n loop
      v_weights[i] := case when v_rates[i] = v_rate then v_net[i] else 0 end;
    end loop;
    v_alloc := public._stock_allocate(round((select sum(x) from unnest(v_weights) x) * v_rate / 100, 2), v_weights);
    for i in 1..n loop
      v_vat[i] := v_vat[i] + v_alloc[i];
    end loop;
  end loop;
  v_vat[v_big] := v_vat[v_big] + v_doc.vat_adjustment;

  -- Extra costs and their VAT, spread by value.
  v_extra := public._stock_allocate(v_doc.extra_costs, v_net);
  v_extra_vat := public._stock_allocate(round(v_doc.extra_costs * v_doc.extra_costs_vat_rate / 100, 2), v_net);

  v_year := extract(year from v_doc.doc_date)::integer;
  insert into public.stock_doc_sequences (issuer_id, year, last_seq) values (v_doc.issuer_id, v_year, 1)
  on conflict (issuer_id, year) do update set last_seq = public.stock_doc_sequences.last_seq + 1
  returning last_seq into v_seq;
  v_number := lpad((v_year % 100)::text, 2, '0') || '-' || lpad(v_seq::text, 4, '0');

  for i in 1..n loop
    select l.*, a.product_code, a.code_type into v_line
      from public.stock_document_lines l join public.material_products a on a.id = l.article_id
     where l.id = v_ids[i];
    v_cost := v_net[i] + v_extra[i] + case when coalesce(v_vat_payer, true) then 0 else v_vat[i] + v_extra_vat[i] end;
    update public.stock_document_lines
       set line_net = v_net[i], line_vat = v_vat[i], line_extra = v_extra[i], line_extra_vat = v_extra_vat[i], line_cost = v_cost
     where id = v_line.id;
    perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, v_line.quantity, v_cost, v_doc.kind,
                                v_doc.id, v_line.id, null, null, v_doc.doc_date);
    if v_doc.kind = 'receipt' and v_line.quantity > 0 then
      -- The supplier's net price per unit after all discounts (prefills the next receipt).
      update public.material_products set last_purchase_price = round(v_net[i] / v_line.quantity, 4) where id = v_line.article_id;
    end if;
    if p_create_packages and v_line.product_code is not null then
      insert into public.material_items (
        practice_id, product_id, code_type, product_code, lot, serial, expiry_date, production_date, raw_code,
        status, warehouse_id, document_line_id
      )
      select v_doc.practice_id, v_line.article_id, v_line.code_type, v_line.product_code, v_line.lot, v_line.serial,
             v_line.expiry_date, v_line.production_date, coalesce(v_line.raw_code, v_line.product_code),
             'in_stock', v_doc.warehouse_id, v_line.id
        from generate_series(1, v_line.quantity::integer);
    end if;
    v_total_cost := v_total_cost + v_cost;
  end loop;

  update public.stock_documents
     set status = 'posted', number = v_number, year = v_year, seq = v_seq,
         total_net = (select sum(x) from unnest(v_net) x),
         total_vat = (select sum(x) from unnest(v_vat) x),
         total_extra = v_doc.extra_costs,
         total_extra_vat = (select sum(x) from unnest(v_extra_vat) x),
         total_cost = v_total_cost,
         posted_at = now(), posted_by_name = coalesce(public.current_user_display_name(), 'sistem')
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
  return v_number;
end;
$$;
revoke all on function public._post_stock_document(uuid, boolean) from public, anon, authenticated;

-- ============================================================================
-- Baked in from supabase/migrations/070_warehouse_sales.sql.
-- ============================================================================

-- ---------------------------------------------------------------- Columns
alter table public.issuers add column anonymous_buyer boolean not null default false;

alter table public.invoice_lines
  add column article_id uuid references public.material_products(id),
  add column warehouse_id uuid references public.warehouses(id),
  -- Purchase value of the goods on this line (positive), set on issuing;
  -- copied onto the credit note so a storno returns exactly that value.
  add column stock_cost numeric(14,2),
  add constraint invoice_lines_service_or_article check (service_id is null or article_id is null);
create index invoice_lines_article_idx on public.invoice_lines(article_id) where article_id is not null;

alter table public.stock_movements
  add column invoice_line_id uuid references public.invoice_lines(id) on delete set null;
create index stock_movements_invoice_line_idx on public.stock_movements(invoice_line_id) where invoice_line_id is not null;
alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements add constraint stock_movements_kind_check
  check (kind in ('receipt', 'opening', 'consumption', 'writeoff', 'back_to_stock', 'cancel', 'sale', 'sale_return'));

-- ---------------------------------------------------------------- Ledger core
-- As in 068, plus: p_invoice_line_id (a sale), and the flag
-- app.stock_allow_negative (set only by the invoice functions) lets stock go
-- below zero; an outflow with nothing (or less) in stock is valued at the
-- average price while there is stock, else at the last purchase price.
drop function public._stock_apply(uuid, uuid, numeric, numeric, text, uuid, uuid, uuid, uuid, date);
create or replace function public._stock_apply(
  p_warehouse_id uuid, p_article_id uuid, p_quantity numeric, p_value numeric, p_kind text,
  p_document_id uuid, p_line_id uuid, p_item_id uuid, p_room_id uuid, p_on date,
  p_invoice_line_id uuid default null
) returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_wh public.warehouses%rowtype;
  v_bal public.stock_balances%rowtype;
  v_value numeric;
  v_last numeric;
  v_name text;
  v_allow_negative boolean := coalesce(current_setting('app.stock_allow_negative', true), '') = 'on';
begin
  select * into v_wh from public.warehouses where id = p_warehouse_id;
  insert into public.stock_balances (warehouse_id, article_id, practice_id, issuer_id)
  values (p_warehouse_id, p_article_id, v_wh.practice_id, v_wh.issuer_id)
  on conflict (warehouse_id, article_id) do nothing;
  select * into v_bal from public.stock_balances where warehouse_id = p_warehouse_id and article_id = p_article_id for update;
  select last_purchase_price, name into v_last, v_name from public.material_products where id = p_article_id;
  if p_quantity < 0 then
    if v_bal.quantity + p_quantity < 0 and not v_allow_negative then
      raise exception 'Na zalogi ni dovolj: »%« (na zalogi %).', v_name, v_bal.quantity using errcode = '22023';
    end if;
    if v_bal.quantity + p_quantity = 0 then
      v_value := -v_bal.value;                       -- the last pieces take what's left
    elsif p_value is not null then
      v_value := p_value;
    elsif v_bal.quantity > 0 then
      v_value := -round(-p_quantity * v_bal.value / v_bal.quantity, 2);
    else
      v_value := -round(-p_quantity * coalesce(v_last, 0), 2);
    end if;
  else
    if p_value is not null then
      v_value := p_value;
    elsif v_bal.quantity > 0 then
      v_value := round(p_quantity * v_bal.value / v_bal.quantity, 2);
    else
      v_value := round(p_quantity * coalesce(v_last, 0), 2);
    end if;
  end if;
  update public.stock_balances
     set quantity = quantity + p_quantity, value = value + v_value
   where warehouse_id = p_warehouse_id and article_id = p_article_id
   returning * into v_bal;
  insert into public.stock_movements (
    practice_id, issuer_id, warehouse_id, article_id, kind, quantity, value, quantity_after, value_after,
    document_id, line_id, item_id, room_id, invoice_line_id, occurred_on, created_by_name
  ) values (
    v_wh.practice_id, v_wh.issuer_id, p_warehouse_id, p_article_id, p_kind, p_quantity, v_value, v_bal.quantity, v_bal.value,
    p_document_id, p_line_id, p_item_id, p_room_id, p_invoice_line_id,
    coalesce(p_on, (now() at time zone 'Europe/Ljubljana')::date),
    coalesce(public.current_user_display_name(), 'sistem')
  );
  return v_value;
end;
$$;
revoke all on function public._stock_apply(uuid, uuid, numeric, numeric, text, uuid, uuid, uuid, uuid, date, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------- Invoice lines
-- As in 033, plus: an article must belong to the practice and be kept by
-- quantity; warehouse/stock value are set only by the invoice functions; the
-- stock step after issuing may write those two columns on an issued line.
create or replace function public.prepare_invoice_line()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_status text;
  v_practice uuid;
  v_article public.material_products%rowtype;
begin
  if tg_op = 'DELETE' then
    select status into v_status from public.invoices where id = old.invoice_id;
    -- v_status is null while the parent itself is being deleted (cascade).
    if v_status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
    return old;
  end if;

  if tg_op = 'UPDATE' and coalesce(current_setting('app.invoice_stock', true), '') = 'on' then
    -- Only the stock columns, from invoice_stock_on_issue().
    if (to_jsonb(new) - 'warehouse_id' - 'stock_cost') is distinct from (to_jsonb(old) - 'warehouse_id' - 'stock_cost') then
      raise exception 'invoice_issued_immutable';
    end if;
    return new;
  end if;

  select status, practice_id into v_status, v_practice from public.invoices where id = new.invoice_id;
  if v_practice is null then raise exception 'invoice not found'; end if;
  if v_status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
  if tg_op = 'UPDATE' and new.invoice_id <> old.invoice_id then raise exception 'cannot move a line'; end if;
  if new.service_id is not null and not exists (
    select 1 from public.services s where s.id = new.service_id and s.practice_id = v_practice
  ) then
    raise exception 'service does not belong to this practice';
  end if;
  if new.performed_service_id is not null and not exists (
    select 1 from public.performed_services p where p.id = new.performed_service_id and p.practice_id = v_practice
  ) then
    raise exception 'performed service does not belong to this practice';
  end if;
  if new.article_id is not null then
    select * into v_article from public.material_products where id = new.article_id;
    if not found or v_article.practice_id <> v_practice then
      raise exception 'article does not belong to this practice';
    end if;
    if v_article.product_code is not null then
      raise exception 'article_kept_in_packages';
    end if;
  end if;
  if not public.invoice_issuing_in_progress() then
    new.warehouse_id := null;
    new.stock_cost := null;
  end if;

  new.practice_id := v_practice;
  new.line_total_eur := round(new.quantity * new.unit_price_eur * (1 - new.discount_percent / 100), 2);
  return new;
end;
$$;

-- The issuer of a line: its price-list item's or article's (null = the invoice's own).
create or replace function public.invoice_line_issuer(p_service_id uuid, p_article_id uuid)
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select issuer_id from public.services where id = p_service_id),
    (select issuer_id from public.material_products where id = p_article_id)
  )
$$;
-- Used only inside the security-definer functions and triggers below.
revoke all on function public.invoice_line_issuer(uuid, uuid) from public, anon, authenticated;

-- As in 067 (a draft may hold other issuers' items), for articles too.
create or replace function public.check_invoice_line_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_line_issuer uuid;
  v_invoice_issuer uuid;
  v_status text;
begin
  if new.service_id is null and new.article_id is null then return new; end if;
  v_line_issuer := public.invoice_line_issuer(new.service_id, new.article_id);
  select issuer_id, status into v_invoice_issuer, v_status from public.invoices where id = new.invoice_id;
  if v_status = 'draft' then return new; end if;
  if v_line_issuer is not null and v_invoice_issuer is not null and v_line_issuer <> v_invoice_issuer then
    raise exception 'invoice_line_wrong_issuer' using errcode = '22023';
  end if;
  return new;
end;
$$;
drop trigger z_check_invoice_line_issuer_trigger on public.invoice_lines;
create trigger z_check_invoice_line_issuer_trigger
  before insert or update of service_id, article_id, invoice_id on public.invoice_lines
  for each row execute function public.check_invoice_line_issuer();

-- ---------------------------------------------------------------- Split bill
-- As in 067, with the line's issuer taken from its service OR article, and
-- the article copied onto the other issuer's invoice.
create or replace function public.issue_bill(p_invoice_id uuid, p_methods jsonb default '{}'::jsonb)
returns uuid[] language plpgsql security definer set search_path = public, pg_temp as $$
declare
  inv public.invoices;
  v_main_issuer uuid;
  v_other uuid;
  v_bill uuid;
  v_new uuid;
  v_ids uuid[] := array[]::uuid[];
  v_method text;
  v_issuer public.issuers;
begin
  select * into inv from public.invoices
   where id = p_invoice_id and practice_id = public.current_practice_id()
   for update;
  if inv.id is null then raise exception 'invoice_not_found'; end if;
  if inv.status <> 'draft' then raise exception 'invoice_not_draft'; end if;
  v_main_issuer := coalesce(inv.issuer_id, (select id from public.issuers where practice_id = inv.practice_id and is_default));

  -- Nothing would stay with the draft's own issuer: the draft simply becomes
  -- that other issuer's invoice.
  if not exists (
    select 1 from public.invoice_lines l
     where l.invoice_id = inv.id
       and coalesce(public.invoice_line_issuer(l.service_id, l.article_id), v_main_issuer) = v_main_issuer
  ) then
    select public.invoice_line_issuer(l.service_id, l.article_id) into v_main_issuer
      from public.invoice_lines l
     where l.invoice_id = inv.id
     order by l.position limit 1;
    if v_main_issuer is null then raise exception 'invoice_no_lines'; end if;
    update public.invoices set issuer_id = v_main_issuer where id = inv.id;  -- the trigger fixes the payment method
    select payment_method into inv.payment_method from public.invoices where id = inv.id;
  end if;

  if p_methods ? v_main_issuer::text then
    perform set_config('app.invoice_issuing', 'on', true);
    update public.invoices set payment_method = p_methods ->> v_main_issuer::text where id = inv.id;
    perform set_config('app.invoice_issuing', 'off', true);
    inv.payment_method := p_methods ->> v_main_issuer::text;
  end if;

  for v_other in
    select distinct public.invoice_line_issuer(l.service_id, l.article_id)
      from public.invoice_lines l
     where l.invoice_id = inv.id
       and public.invoice_line_issuer(l.service_id, l.article_id) is not null
       and public.invoice_line_issuer(l.service_id, l.article_id) <> v_main_issuer
  loop
    select * into v_issuer from public.issuers where id = v_other and practice_id = inv.practice_id;
    if v_issuer.id is null then raise exception 'issuer_not_in_practice'; end if;
    v_bill := coalesce(v_bill, gen_random_uuid());
    v_method := coalesce(
      p_methods ->> v_other::text,
      case when inv.payment_method = any (v_issuer.payment_methods) then inv.payment_method end,
      v_issuer.default_payment_method
    );

    perform set_config('app.invoice_issuing', 'on', true);
    insert into public.invoices (practice_id, patient_id, appointment_id, kind, service_date, buyer, buyer_tax_number, issuer_id, bill_id)
    values (inv.practice_id, inv.patient_id, inv.appointment_id, 'invoice', inv.service_date, inv.buyer, inv.buyer_tax_number, v_other, v_bill)
    returning id into v_new;
    update public.invoices set payment_method = v_method where id = v_new;

    insert into public.invoice_lines (invoice_id, position, service_id, article_id, code, name, unit, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent, performed_service_id, treatment_plan_item_id)
    select v_new, row_number() over (order by l.position) - 1, l.service_id, l.article_id, l.code, l.name, l.unit, l.vat_rate, l.tooth_fdi, l.quantity, l.unit_price_eur, l.discount_percent, l.performed_service_id, l.treatment_plan_item_id
      from public.invoice_lines l
     where l.invoice_id = inv.id and public.invoice_line_issuer(l.service_id, l.article_id) = v_other;
    delete from public.invoice_lines l
     where l.invoice_id = inv.id and public.invoice_line_issuer(l.service_id, l.article_id) = v_other;
    perform set_config('app.invoice_issuing', 'off', true);

    v_ids := v_ids || v_new;
  end loop;

  if v_bill is not null then
    perform set_config('app.invoice_issuing', 'on', true);
    update public.invoices set bill_id = v_bill where id = inv.id;
    perform set_config('app.invoice_issuing', 'off', true);
  end if;

  perform public.issue_invoice_internal(inv.id);
  v_ids := array[inv.id] || v_ids;

  foreach v_new in array v_ids loop
    if v_new <> inv.id then perform public.issue_invoice_internal(v_new); end if;
  end loop;
  return v_ids;
end;
$$;
revoke execute on function public.issue_bill(uuid, jsonb) from public, anon;
grant execute on function public.issue_bill(uuid, jsonb) to authenticated;

-- As in 065, plus the article, warehouse and stock value copied onto the credit note.
create or replace function public.cancel_invoice(p_invoice_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  orig public.invoices;
  v_new uuid;
begin
  select * into orig from public.invoices
  where id = p_invoice_id and practice_id = public.current_practice_id()
  for update;
  if orig.id is null then raise exception 'invoice_not_found'; end if;
  if orig.status <> 'issued' or orig.kind <> 'invoice' then raise exception 'invoice_not_cancellable'; end if;
  if orig.cancelled_at is not null then raise exception 'invoice_already_cancelled'; end if;

  perform set_config('app.invoice_issuing', 'on', true);

  insert into public.invoices (practice_id, patient_id, appointment_id, kind, original_invoice_id, service_date, payment_method, buyer, note, issuer_id)
  values (orig.practice_id, orig.patient_id, orig.appointment_id, 'credit_note', orig.id, orig.service_date, orig.payment_method, orig.buyer,
          'Storno računa ' || orig.number, orig.issuer_id)
  returning id into v_new;

  insert into public.invoice_lines (invoice_id, position, service_id, article_id, warehouse_id, stock_cost, code, name, unit, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent, performed_service_id)
  select v_new, position, service_id, article_id, warehouse_id, stock_cost, code, name, unit, vat_rate, tooth_fdi, -quantity, unit_price_eur, discount_percent, performed_service_id
  from public.invoice_lines where invoice_id = orig.id;

  perform public.issue_invoice_internal(v_new);

  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set cancelled_at = now() where id = orig.id;
  perform set_config('app.invoice_issuing', 'off', true);
  return v_new;
end;
$$;
revoke execute on function public.cancel_invoice(uuid) from public, anon;
grant execute on function public.cancel_invoice(uuid) to authenticated;

-- ---------------------------------------------------------------- On issue
-- "Računi brez imena kupca": the buyer becomes "Končni kupec" and the invoice
-- isn't linked to a patient (a named company with a tax number is kept).
create or replace function public.invoice_anonymous_buyer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.status = 'draft' and new.status = 'issued' and new.kind = 'invoice'
     and exists (select 1 from public.issuers where id = new.issuer_id and anonymous_buyer)
     and coalesce(trim(new.buyer ->> 'tax_number'), '') = '' then
    new.buyer := jsonb_build_object('name', 'Končni kupec');
    new.buyer_tax_number := null;
    new.patient_id := null;
    new.appointment_id := null;
  end if;
  return new;
end;
$$;
create trigger zzz_invoice_anonymous_buyer_trigger
  before update of status on public.invoices
  for each row execute function public.invoice_anonymous_buyer();

-- Articles leave (or, on a credit note, return to) the issuer's main
-- warehouse once the invoice is issued.
create or replace function public.invoice_stock_on_issue()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_line record;
  v_wh uuid;
  v_value numeric;
  v_on date := (coalesce(new.issued_at, now()) at time zone 'Europe/Ljubljana')::date;
begin
  if not (old.status = 'draft' and new.status = 'issued') then return null; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = new.id and article_id is not null) then return null; end if;
  perform set_config('app.stock_allow_negative', 'on', true);
  perform set_config('app.invoice_stock', 'on', true);
  for v_line in
    select * from public.invoice_lines where invoice_id = new.id and article_id is not null order by position, id
  loop
    v_wh := v_line.warehouse_id;
    if v_wh is null then
      select w.id into v_wh from public.warehouses w
       where w.issuer_id = new.issuer_id and w.archived_at is null
       order by w.sort_order, w.created_at limit 1;
    end if;
    if v_wh is null then raise exception 'issuer_has_no_warehouse'; end if;
    if v_line.quantity > 0 then
      v_value := public._stock_apply(v_wh, v_line.article_id, -v_line.quantity, null, 'sale',
                                     null, null, null, null, v_on, v_line.id);
      update public.invoice_lines set warehouse_id = v_wh, stock_cost = -v_value where id = v_line.id;
    else
      -- A credit note: back at the value it left with (null = average/last price).
      v_value := public._stock_apply(v_wh, v_line.article_id, -v_line.quantity, v_line.stock_cost, 'sale_return',
                                     null, null, null, null, v_on, v_line.id);
      update public.invoice_lines set warehouse_id = v_wh, stock_cost = v_value where id = v_line.id;
    end if;
  end loop;
  perform set_config('app.invoice_stock', 'off', true);
  perform set_config('app.stock_allow_negative', 'off', true);
  return null;
end;
$$;
create trigger invoice_stock_on_issue_trigger
  after update of status on public.invoices
  for each row execute function public.invoice_stock_on_issue();

-- ============================================================================
-- Baked in from supabase/migrations/071_stock_outflows.sql.
-- ============================================================================

-- ---------------------------------------------------------------- Columns
alter table public.stock_documents drop constraint stock_documents_kind_check;
alter table public.stock_documents add constraint stock_documents_kind_check
  check (kind in ('receipt', 'opening', 'writeoff', 'return', 'issue'));
alter table public.stock_documents
  add column reason text check (reason is null or reason in ('damaged', 'expired', 'lost', 'sample', 'own_use', 'other')),
  add column room_id uuid references public.rooms(id);

alter table public.stock_document_lines
  add column item_id uuid references public.material_items(id);
create unique index stock_document_lines_item_idx on public.stock_document_lines(document_id, item_id) where item_id is not null;

alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements add constraint stock_movements_kind_check
  check (kind in ('receipt', 'opening', 'consumption', 'writeoff', 'back_to_stock', 'cancel', 'sale', 'sale_return', 'return', 'issue'));

alter table public.material_items drop constraint material_items_status_check;
alter table public.material_items add constraint material_items_status_check
  check (status in ('in_stock', 'open', 'used_up', 'discarded', 'returned'));

-- ---------------------------------------------------------------- Guards
-- As in 069; browsers may now create the three outflow documents too.
create or replace function public.guard_stock_document()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče izbrisati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.warehouses where id = new.warehouse_id and issuer_id = new.issuer_id) then
    raise exception 'Skladišče ne pripada temu izdajatelju.' using errcode = '42501';
  end if;
  if new.supplier_id is not null and not exists (select 1 from public.suppliers where id = new.supplier_id and practice_id = new.practice_id) then
    raise exception 'Dobavitelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_internal then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind not in ('receipt', 'writeoff', 'return', 'issue') then
      raise exception 'Te vrste dokumenta ni mogoče ustvariti.' using errcode = '42501';
    end if;
    new.status := 'draft';
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
  else
    if old.status <> 'draft' then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if new.practice_id <> old.practice_id or new.issuer_id <> old.issuer_id or new.kind <> old.kind then
      raise exception 'Izdajatelja in vrste dokumenta ni mogoče spremeniti.' using errcode = '22023';
    end if;
    new.status := 'draft';
    new.created_at := old.created_at; new.created_by := old.created_by; new.created_by_name := old.created_by_name;
  end if;
  new.number := null; new.year := null; new.seq := null;
  new.total_net := null; new.total_vat := null; new.total_cost := null; new.total_extra := null; new.total_extra_vat := null;
  new.posted_at := null; new.posted_by_name := null; new.cancelled_at := null; new.cancelled_by_name := null;
  return new;
end;
$$;

-- As in 069, plus: on an outflow document a packaged article names its
-- package (item_id, quantity 1, details copied from the package); a quantity
-- article has none. Poraba takes quantity articles only.
create or replace function public.guard_stock_document_line()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_article public.material_products%rowtype;
  v_item public.material_items%rowtype;
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  select * into v_doc from public.stock_documents
   where id = case when tg_op = 'DELETE' then old.document_id else new.document_id end;
  if tg_op = 'DELETE' then
    if found and v_doc.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not found then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if not v_internal then
    if v_doc.status <> 'draft' then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.document_id <> old.document_id then
      raise exception 'Vrstice ni mogoče prestaviti na drug dokument.' using errcode = '22023';
    end if;
    new.line_net := null; new.line_vat := null; new.line_cost := null; new.line_extra := null; new.line_extra_vat := null;
  end if;
  new.practice_id := v_doc.practice_id;
  select * into v_article from public.material_products where id = new.article_id;
  if not found or v_article.practice_id <> v_doc.practice_id then
    raise exception 'Artikel ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_article.issuer_id is distinct from v_doc.issuer_id then
    raise exception 'Artikel »%« pripada drugemu izdajatelju.', v_article.name using errcode = '22023';
  end if;

  if v_doc.kind in ('writeoff', 'return', 'issue') then
    new.unit_price := 0; new.discount_percent := 0; new.vat_rate := 0; new.net_amount := null;
    if v_article.product_code is null then
      new.item_id := null;
      new.lot := null; new.serial := null; new.expiry_date := null; new.production_date := null; new.raw_code := null;
    else
      if v_doc.kind = 'issue' then
        raise exception 'Paket »%« se v porabo vzame z odpiranjem (Materiali → Zaloga), ne s porabo.', v_article.name using errcode = '22023';
      end if;
      if new.item_id is null then
        raise exception 'Artikel »%« se vodi po paketih — skenirajte ali izberite paket.', v_article.name using errcode = '22023';
      end if;
      select * into v_item from public.material_items where id = new.item_id;
      if not found or v_item.practice_id <> v_doc.practice_id or v_item.product_id <> new.article_id then
        raise exception 'Paket ne pripada temu artiklu.' using errcode = '42501';
      end if;
      if not v_internal and (v_item.status <> 'in_stock' or v_item.warehouse_id is distinct from v_doc.warehouse_id) then
        raise exception 'Paket »%« (LOT %) ni na zalogi v tem skladišču.', v_article.name, coalesce(v_item.lot, '—') using errcode = '22023';
      end if;
      new.quantity := 1;
      new.lot := v_item.lot; new.serial := v_item.serial; new.expiry_date := v_item.expiry_date;
      new.production_date := v_item.production_date; new.raw_code := v_item.raw_code;
    end if;
    return new;
  end if;

  new.item_id := null;
  if v_article.product_code is null then
    -- (083) a quantity article keeps the LOT / expiry / SN it came with (from
    -- the supplier's delivery note code) — traceability of supplies; no
    -- packages are made from them. Only the raw package code is dropped.
    new.raw_code := null;
  else
    if new.quantity <> trunc(new.quantity) then
      raise exception 'Artikel »%« se vodi po paketih — količina mora biti celo število.', v_article.name using errcode = '22023';
    end if;
    if new.serial is not null and new.quantity <> 1 and not v_internal then
      raise exception 'Paket s serijsko številko je en sam — količina mora biti 1.' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------- Packages
-- As in 068, plus: "returned" (to the supplier) is set only by posting a
-- Vračilo, and a returned package can't be opened, used or discarded.
create or replace function public.prepare_material_item()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  if not exists (select 1 from public.material_products where id = new.product_id and practice_id = new.practice_id) then
    raise exception 'Izdelek ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not v_internal then
    if new.status = 'returned' and (tg_op = 'INSERT' or old.status <> 'returned') then
      raise exception 'Paket se dobavitelju vrne z dokumentom »Vračilo dobavitelju« (Skladišče → Dokumenti).' using errcode = '22023';
    end if;
    if tg_op = 'UPDATE' and old.status = 'returned' and new.status <> 'returned' then
      raise exception 'Paket je bil vrnjen dobavitelju — ni ga mogoče odpreti ali porabiti.' using errcode = '22023';
    end if;
  end if;
  if tg_op = 'INSERT' then
    new.received_at := now();
    new.received_by_name := public.current_user_display_name();
    new.expiry_warned_at := null;
    new.expired_warned_at := null;
    if not v_internal then
      new.warehouse_id := null;
      new.document_line_id := null;
    end if;
    if new.status = 'in_stock' then
      new.opened_at := null; new.opened_by_name := null; new.closed_at := null; new.closed_by_name := null;
    end if;
  else
    if new.practice_id <> old.practice_id then
      raise exception 'Paketa ni mogoče prestaviti v drugo ordinacijo.' using errcode = '42501';
    end if;
    new.received_at := old.received_at;
    new.received_by_name := old.received_by_name;
    new.product_id := old.product_id; new.code_type := old.code_type; new.product_code := old.product_code;
    new.lot := old.lot; new.serial := old.serial; new.expiry_date := old.expiry_date;
    new.production_date := old.production_date; new.raw_code := old.raw_code;
    if not v_internal then
      new.warehouse_id := old.warehouse_id;
      new.document_line_id := old.document_line_id;
    end if;
    if auth.uid() is not null then
      new.expiry_warned_at := old.expiry_warned_at;
      new.expired_warned_at := old.expired_warned_at;
    end if;
  end if;
  if new.status = 'in_stock' then
    new.opened_at := null; new.opened_by_name := null; new.closed_at := null; new.closed_by_name := null;
  elsif new.status = 'open' then
    if tg_op = 'INSERT' or old.status <> 'open' then
      new.opened_at := now();
      new.opened_by_name := public.current_user_display_name();
    else
      new.opened_at := old.opened_at; new.opened_by_name := old.opened_by_name;
    end if;
    new.closed_at := null; new.closed_by_name := null;
  else
    if tg_op = 'INSERT' or old.status not in ('used_up', 'discarded', 'returned') then
      new.closed_at := now();
      new.closed_by_name := public.current_user_display_name();
    else
      new.closed_at := old.closed_at; new.closed_by_name := old.closed_by_name;
    end if;
    if tg_op = 'UPDATE' then
      new.opened_at := old.opened_at; new.opened_by_name := old.opened_by_name;
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------- Posting
-- An outflow document: numbers it, takes every line out at the average price
-- (never below zero), marks its packages discarded / returned.
create or replace function public._post_stock_outflow(p_document_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_line record;
  v_item public.material_items%rowtype;
  v_value numeric;
  v_movement text;
  v_year integer;
  v_seq integer;
  v_number text;
  v_total numeric := 0;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if v_doc.status <> 'draft' then
    raise exception 'Dokument je že potrjen.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_document_lines where document_id = p_document_id) then
    raise exception 'Dokument nima vrstic.' using errcode = '22023';
  end if;
  if v_doc.kind = 'return' and v_doc.supplier_id is null then
    raise exception 'Izberite dobavitelja, ki mu blago vračate.' using errcode = '22023';
  end if;
  if v_doc.kind = 'writeoff' and v_doc.reason is null then
    raise exception 'Izberite razlog odpisa.' using errcode = '22023';
  end if;
  if v_doc.kind = 'issue' and v_doc.room_id is null then
    raise exception 'Izberite ordinacijo, v katero gre material.' using errcode = '22023';
  end if;
  v_movement := v_doc.kind;  -- 'writeoff' / 'return' / 'issue'
  perform set_config('app.stock_posting', 'on', true);

  v_year := extract(year from v_doc.doc_date)::integer;
  insert into public.stock_doc_sequences (issuer_id, year, last_seq) values (v_doc.issuer_id, v_year, 1)
  on conflict (issuer_id, year) do update set last_seq = public.stock_doc_sequences.last_seq + 1
  returning last_seq into v_seq;
  v_number := lpad((v_year % 100)::text, 2, '0') || '-' || lpad(v_seq::text, 4, '0');

  for v_line in
    select * from public.stock_document_lines where document_id = p_document_id order by position, id
  loop
    if v_line.item_id is not null then
      select * into v_item from public.material_items where id = v_line.item_id for update;
      if v_item.status <> 'in_stock' or v_item.warehouse_id is distinct from v_doc.warehouse_id then
        raise exception 'Paket (LOT %) ni več na zalogi v tem skladišču — odstranite ga z dokumenta.', coalesce(v_item.lot, '—') using errcode = '22023';
      end if;
      update public.material_items
         set status = case when v_doc.kind = 'return' then 'returned' else 'discarded' end
       where id = v_item.id;
    end if;
    v_value := public._stock_apply(v_doc.warehouse_id, v_line.article_id, -v_line.quantity, null, v_movement,
                                   v_doc.id, v_line.id, v_line.item_id, v_doc.room_id, v_doc.doc_date);
    update public.stock_document_lines set line_net = 0, line_vat = 0, line_cost = -v_value where id = v_line.id;
    v_total := v_total - v_value;
  end loop;

  update public.stock_documents
     set status = 'posted', number = v_number, year = v_year, seq = v_seq,
         total_net = 0, total_vat = 0, total_cost = v_total,
         posted_at = now(), posted_by_name = coalesce(public.current_user_display_name(), 'sistem')
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
  return v_number;
end;
$$;
revoke all on function public._post_stock_outflow(uuid) from public, anon, authenticated;

create or replace function public.post_stock_document(p_document_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_kind text;
begin
  select kind into v_kind from public.stock_documents where id = p_document_id and practice_id = public.current_practice_id();
  if v_kind is null then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if v_kind in ('writeoff', 'return', 'issue') then
    return public._post_stock_outflow(p_document_id);
  end if;
  return public._post_stock_document(p_document_id, true);
end;
$$;
revoke all on function public.post_stock_document(uuid) from public;
grant execute on function public.post_stock_document(uuid) to authenticated;

-- As in 068 for a receipt; an outflow document's stock comes back at the value
-- it left with and its packages go back on the shelf.
create or replace function public.cancel_stock_document(p_document_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_line record;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if not found or v_doc.practice_id is distinct from public.current_practice_id() then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if v_doc.status <> 'posted' then
    raise exception 'Stornirati je mogoče le potrjen dokument.' using errcode = '22023';
  end if;
  perform set_config('app.stock_posting', 'on', true);

  if v_doc.kind in ('writeoff', 'return', 'issue') then
    if exists (
      select 1 from public.stock_document_lines l join public.material_items i on i.id = l.item_id
       where l.document_id = p_document_id
         and i.status <> case when v_doc.kind = 'return' then 'returned' else 'discarded' end
    ) then
      raise exception 'Nekateri paketi s tega dokumenta so bili medtem spremenjeni — storno ni mogoč.' using errcode = '22023';
    end if;
    for v_line in select * from public.stock_document_lines where document_id = p_document_id order by position, id loop
      perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, v_line.quantity, coalesce(v_line.line_cost, 0), 'cancel',
                                  v_doc.id, v_line.id, v_line.item_id, v_doc.room_id, null);
      if v_line.item_id is not null then
        update public.material_items set status = 'in_stock', room_id = null where id = v_line.item_id;
      end if;
    end loop;
  else
    if exists (
      select 1 from public.material_items i join public.stock_document_lines l on l.id = i.document_line_id
       where l.document_id = p_document_id and i.status <> 'in_stock'
    ) then
      raise exception 'Nekateri paketi iz tega dokumenta so že odprti, porabljeni ali zavrženi — storno ni mogoč.' using errcode = '22023';
    end if;
    for v_line in select * from public.stock_document_lines where document_id = p_document_id order by position, id loop
      perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, -v_line.quantity, -coalesce(v_line.line_cost, 0), 'cancel',
                                  v_doc.id, v_line.id, null, null, null);
    end loop;
    -- These packages are all still in stock, so only a DRAFT outflow document
    -- can name one: drop those lines before the packages go.
    delete from public.stock_document_lines l
     using public.material_items i, public.stock_document_lines r
     where l.item_id = i.id and r.id = i.document_line_id and r.document_id = p_document_id
       and l.document_id <> p_document_id;
    delete from public.material_items i using public.stock_document_lines l
     where l.id = i.document_line_id and l.document_id = p_document_id;
  end if;

  update public.stock_documents
     set status = 'cancelled', cancelled_at = now(), cancelled_by_name = public.current_user_display_name()
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
end;
$$;
revoke all on function public.cancel_stock_document(uuid) from public;
grant execute on function public.cancel_stock_document(uuid) to authenticated;

-- ============================================================================
-- Baked in from supabase/migrations/072_article_scan_code.sql.
-- ============================================================================

alter table public.material_products
  add column scan_code text check (scan_code is null or length(scan_code) between 3 and 80);
create unique index material_products_scan_code_idx on public.material_products(practice_id, scan_code) where scan_code is not null;

-- As in 068, plus the scan code rules.
create or replace function public.prepare_material_product()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_other text;
begin
  if new.issuer_id is null then
    select id into new.issuer_id from public.issuers where practice_id = new.practice_id and is_default;
  elsif not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if new.practice_id <> old.practice_id then
      raise exception 'Artikla ni mogoče prestaviti v drugo ordinacijo.' using errcode = '42501';
    end if;
    if new.issuer_id is distinct from old.issuer_id
       and exists (select 1 from public.stock_document_lines where article_id = old.id) then
      raise exception 'Artikel je že na dokumentih skladišča — izdajatelja ni mogoče zamenjati.' using errcode = '22023';
    end if;
    -- The UDI code identifies scanned packages: fixed once set (except the
    -- switch to quantity below).
    if old.product_code is not null and coalesce(current_setting('app.article_convert', true), '') <> 'on' then
      new.code_type := old.code_type;
      new.product_code := old.product_code;
    end if;
  end if;
  if new.product_code is null then
    new.track_mdr := false;
    new.single_use := false;
  end if;
  new.scan_code := nullif(trim(new.scan_code), '');
  if new.scan_code is not null and new.product_code is not null then
    raise exception 'Artikel s kodo UDI se vodi po paketih — druge kode ni mogoče dodati.' using errcode = '22023';
  end if;
  if new.scan_code is not null then
    select name into v_other from public.material_products
     where practice_id = new.practice_id and id <> new.id and code_type || ':' || product_code = new.scan_code;
    if v_other is not null then
      raise exception 'To kodo ima artikel »%«, ki se vodi po paketih.', v_other using errcode = '22023';
    end if;
  end if;
  if new.product_code is not null then
    select name into v_other from public.material_products
     where practice_id = new.practice_id and id <> new.id and scan_code = new.code_type || ':' || new.product_code;
    if v_other is not null then
      raise exception 'To kodo ima artikel »%«, ki se vodi po količini — porabo vnesite v Skladišče → Zaloga → Odpiši.', v_other using errcode = '22023';
    end if;
  end if;
  new.sku := nullif(trim(new.sku), '');
  new.location := nullif(trim(new.location), '');
  new.unit := trim(new.unit);
  return new;
end;
$$;

-- A packaged article that never had a package → kept by quantity.
create or replace function public.article_to_quantity(p_article_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.material_products%rowtype;
begin
  select * into v from public.material_products where id = p_article_id and practice_id = public.current_practice_id() for update;
  if not found then
    raise exception 'Artikla ni mogoče najti.' using errcode = '42501';
  end if;
  if v.product_code is null then
    return;
  end if;
  if exists (select 1 from public.material_items where product_id = v.id)
     or exists (select 1 from public.stock_document_lines where article_id = v.id) then
    raise exception 'Artikel že ima pakete ali dokumente — vodi se po paketih in ga ni mogoče preklopiti.' using errcode = '22023';
  end if;
  perform set_config('app.article_convert', 'on', true);
  update public.material_products
     set scan_code = code_type || ':' || product_code, code_type = null, product_code = null
   where id = v.id;
  perform set_config('app.article_convert', 'off', true);
end;
$$;
revoke all on function public.article_to_quantity(uuid) from public, anon;
grant execute on function public.article_to_quantity(uuid) to authenticated;

-- ============================================================================
-- Baked in from supabase/migrations/073_article_codes.sql.
-- ============================================================================

create table public.article_codes (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  article_id uuid not null references public.material_products(id) on delete cascade,
  code text not null check (code ~ '^(gs1|hibc):.{3,76}$'),
  note text check (note is null or length(note) <= 100),
  created_at timestamptz not null default now(),
  created_by_name text
);
create unique index article_codes_code_idx on public.article_codes(practice_id, code);
create index article_codes_article_idx on public.article_codes(article_id);

-- Which article (other than p_except) holds this normalised code, if any.
create or replace function public._article_code_owner(p_practice uuid, p_code text, p_except uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select name from (
    select p.name from public.material_products p
     where p.practice_id = p_practice and p.id is distinct from p_except
       and (p.scan_code = p_code
            or (p.ean is not null and 'gs1:' || lpad(p.ean, 14, '0') = p_code)
            or (p.product_code is not null and p.code_type || ':' || p.product_code = p_code))
    union all
    select p.name from public.article_codes c join public.material_products p on p.id = c.article_id
     where c.practice_id = p_practice and c.code = p_code and c.article_id is distinct from p_except
  ) x limit 1
$$;
revoke all on function public._article_code_owner(uuid, text, uuid) from public, anon, authenticated;

create or replace function public.prepare_article_code()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_article public.material_products%rowtype;
  v_owner text;
begin
  select * into v_article from public.material_products where id = new.article_id;
  if not found or v_article.practice_id <> new.practice_id then
    raise exception 'Artikel ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  -- (080) packaged articles may have extra codes too — they only find the article.
  v_owner := public._article_code_owner(new.practice_id, new.code, new.article_id);
  if v_owner is not null then
    raise exception 'To kodo že ima artikel »%«.', v_owner using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by_name := public.current_user_display_name();
  end if;
  return new;
end;
$$;
create trigger prepare_article_code_trigger
  before insert or update on public.article_codes
  for each row execute function public.prepare_article_code();

alter table public.article_codes enable row level security;
create policy article_codes_select on public.article_codes for select using (practice_id = public.current_practice_id());
create policy article_codes_insert on public.article_codes for insert with check (practice_id = public.current_practice_id());
create policy article_codes_update on public.article_codes for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy article_codes_delete on public.article_codes for delete using (practice_id = public.current_practice_id());

-- An article's own EAN / scan code / UDI-DI may not be another article's extra code.
create or replace function public.check_article_own_codes()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_owner text;
begin
  select p.name into v_owner
    from public.article_codes c join public.material_products p on p.id = c.article_id
   where c.practice_id = new.practice_id and c.article_id <> new.id
     and c.code in (
       new.scan_code,
       case when new.ean is not null then 'gs1:' || lpad(new.ean, 14, '0') end,
       case when new.product_code is not null then new.code_type || ':' || new.product_code end
     )
   limit 1;
  if v_owner is not null then
    raise exception 'To kodo že ima artikel »%« (kot dodatno kodo).', v_owner using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger z_check_article_own_codes_trigger
  before insert or update of ean, scan_code, product_code on public.material_products
  for each row execute function public.check_article_own_codes();

-- ============================================================================
-- Baked in from supabase/migrations/074_inventory_count.sql.
-- ============================================================================

alter table public.stock_documents drop constraint stock_documents_kind_check;
alter table public.stock_documents add constraint stock_documents_kind_check
  check (kind in ('receipt', 'opening', 'writeoff', 'return', 'issue', 'inventory'));

alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements add constraint stock_movements_kind_check
  check (kind in ('receipt', 'opening', 'consumption', 'writeoff', 'back_to_stock', 'cancel', 'sale', 'sale_return', 'return', 'issue', 'inventory'));

create table public.stock_count_lines (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.stock_documents(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  article_id uuid not null references public.material_products(id),
  item_id uuid references public.material_items(id),
  counted numeric(12,3) check (counted is null or counted between 0 and 1000000),
  -- Set on posting (article rows).
  expected numeric(14,3),
  difference numeric(14,3),
  value numeric(14,2),
  created_at timestamptz not null default now(),
  check ((item_id is null) = (counted is not null))
);
create unique index stock_count_lines_article_idx on public.stock_count_lines(document_id, article_id) where item_id is null;
create unique index stock_count_lines_item_idx on public.stock_count_lines(document_id, item_id) where item_id is not null;
create index stock_count_lines_document_idx on public.stock_count_lines(document_id);

create or replace function public.guard_stock_count_line()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_article public.material_products%rowtype;
  v_item public.material_items%rowtype;
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  select * into v_doc from public.stock_documents
   where id = case when tg_op = 'DELETE' then old.document_id else new.document_id end;
  if tg_op = 'DELETE' then
    if found and v_doc.status <> 'draft' and not v_internal then
      raise exception 'Potrjene inventure ni mogoče spreminjati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not found or v_doc.kind <> 'inventory' then
    raise exception 'Inventure ni mogoče najti.' using errcode = '42501';
  end if;
  if not v_internal then
    if v_doc.status <> 'draft' then
      raise exception 'Potrjene inventure ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.document_id <> old.document_id then
      raise exception 'Vrstice ni mogoče prestaviti.' using errcode = '22023';
    end if;
    new.expected := null; new.difference := null; new.value := null;
  end if;
  new.practice_id := v_doc.practice_id;
  select * into v_article from public.material_products where id = new.article_id;
  if not found or v_article.practice_id <> v_doc.practice_id then
    raise exception 'Artikel ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_article.issuer_id is distinct from v_doc.issuer_id then
    raise exception 'Artikel »%« pripada drugemu izdajatelju.', v_article.name using errcode = '22023';
  end if;
  if new.item_id is not null then
    select * into v_item from public.material_items where id = new.item_id;
    if not found or v_item.practice_id <> v_doc.practice_id or v_item.product_id <> new.article_id then
      raise exception 'Paket ne pripada temu artiklu.' using errcode = '42501';
    end if;
  elsif v_article.product_code is not null and new.counted <> trunc(new.counted) then
    raise exception 'Artikel »%« se vodi po paketih — štejejo se paketi.', v_article.name using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then new.created_at := now(); end if;
  return new;
end;
$$;
create trigger guard_stock_count_line_trigger
  before insert or update or delete on public.stock_count_lines
  for each row execute function public.guard_stock_count_line();

alter table public.stock_count_lines enable row level security;
create policy stock_count_lines_select on public.stock_count_lines for select using (practice_id = public.current_practice_id());
create policy stock_count_lines_insert on public.stock_count_lines for insert with check (practice_id = public.current_practice_id());
create policy stock_count_lines_update on public.stock_count_lines for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy stock_count_lines_delete on public.stock_count_lines for delete using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Document guard (as in 071, + 'inventory')
create or replace function public.guard_stock_document()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče izbrisati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.warehouses where id = new.warehouse_id and issuer_id = new.issuer_id) then
    raise exception 'Skladišče ne pripada temu izdajatelju.' using errcode = '42501';
  end if;
  if new.supplier_id is not null and not exists (select 1 from public.suppliers where id = new.supplier_id and practice_id = new.practice_id) then
    raise exception 'Dobavitelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_internal then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind not in ('receipt', 'writeoff', 'return', 'issue', 'inventory') then
      raise exception 'Te vrste dokumenta ni mogoče ustvariti.' using errcode = '42501';
    end if;
    new.status := 'draft';
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
  else
    if old.status <> 'draft' then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if new.practice_id <> old.practice_id or new.issuer_id <> old.issuer_id or new.kind <> old.kind then
      raise exception 'Izdajatelja in vrste dokumenta ni mogoče spremeniti.' using errcode = '22023';
    end if;
    -- A count's warehouse is fixed once something is counted.
    if new.kind = 'inventory' and new.warehouse_id <> old.warehouse_id
       and exists (select 1 from public.stock_count_lines where document_id = old.id) then
      raise exception 'Skladišča ni mogoče zamenjati, ko je že kaj prešteto.' using errcode = '22023';
    end if;
    new.status := 'draft';
    new.created_at := old.created_at; new.created_by := old.created_by; new.created_by_name := old.created_by_name;
  end if;
  new.number := null; new.year := null; new.seq := null;
  new.total_net := null; new.total_vat := null; new.total_cost := null; new.total_extra := null; new.total_extra_vat := null;
  new.posted_at := null; new.posted_by_name := null; new.cancelled_at := null; new.cancelled_by_name := null;
  return new;
end;
$$;

-- ---------------------------------------------------------------- Posting a count
create or replace function public._post_stock_count(p_document_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_row record;
  v_item record;
  v_expected numeric;
  v_diff numeric;
  v_value numeric;
  v_total numeric := 0;
  v_year integer;
  v_seq integer;
  v_number text;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if v_doc.status <> 'draft' then
    raise exception 'Inventura je že potrjena.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_count_lines where document_id = p_document_id and item_id is null) then
    raise exception 'Nič ni prešteto.' using errcode = '22023';
  end if;
  perform set_config('app.stock_posting', 'on', true);

  v_year := extract(year from v_doc.doc_date)::integer;
  insert into public.stock_doc_sequences (issuer_id, year, last_seq) values (v_doc.issuer_id, v_year, 1)
  on conflict (issuer_id, year) do update set last_seq = public.stock_doc_sequences.last_seq + 1
  returning last_seq into v_seq;
  v_number := lpad((v_year % 100)::text, 2, '0') || '-' || lpad(v_seq::text, 4, '0');

  for v_row in
    select l.*, a.product_code
      from public.stock_count_lines l join public.material_products a on a.id = l.article_id
     where l.document_id = p_document_id and l.item_id is null
     order by a.name
  loop
    v_value := 0;
    if v_row.product_code is not null then
      -- Packages: every package in stock here that wasn't found is a shortage.
      select count(*) into v_expected from public.material_items
       where product_id = v_row.article_id and warehouse_id = v_doc.warehouse_id and status = 'in_stock';
      v_diff := 0;
      for v_item in
        select i.id from public.material_items i
         where i.product_id = v_row.article_id and i.warehouse_id = v_doc.warehouse_id and i.status = 'in_stock'
           and not exists (select 1 from public.stock_count_lines f where f.document_id = p_document_id and f.item_id = i.id)
         for update
      loop
        update public.material_items set status = 'discarded' where id = v_item.id;
        v_value := v_value + public._stock_apply(v_doc.warehouse_id, v_row.article_id, -1, null, 'inventory',
                                                 v_doc.id, null, v_item.id, null, v_doc.doc_date);
        v_diff := v_diff - 1;
      end loop;
      update public.stock_count_lines
         set counted = v_expected + v_diff, expected = v_expected, difference = v_diff, value = v_value
       where id = v_row.id;
    else
      select coalesce(quantity, 0) into v_expected from public.stock_balances
       where warehouse_id = v_doc.warehouse_id and article_id = v_row.article_id;
      v_expected := coalesce(v_expected, 0);
      v_diff := v_row.counted - v_expected;
      if v_diff <> 0 then
        v_value := public._stock_apply(v_doc.warehouse_id, v_row.article_id, v_diff, null, 'inventory',
                                       v_doc.id, null, null, null, v_doc.doc_date);
      end if;
      update public.stock_count_lines set expected = v_expected, difference = v_diff, value = v_value where id = v_row.id;
    end if;
    v_total := v_total + v_value;
  end loop;

  update public.stock_documents
     set status = 'posted', number = v_number, year = v_year, seq = v_seq,
         total_net = 0, total_vat = 0, total_cost = v_total,
         posted_at = now(), posted_by_name = coalesce(public.current_user_display_name(), 'sistem')
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
  return v_number;
end;
$$;
revoke all on function public._post_stock_count(uuid) from public, anon, authenticated;

create or replace function public.post_stock_document(p_document_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_kind text;
begin
  select kind into v_kind from public.stock_documents where id = p_document_id and practice_id = public.current_practice_id();
  if v_kind is null then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if v_kind = 'inventory' then
    return public._post_stock_count(p_document_id);
  end if;
  if v_kind in ('writeoff', 'return', 'issue') then
    return public._post_stock_outflow(p_document_id);
  end if;
  return public._post_stock_document(p_document_id, true);
end;
$$;
revoke all on function public.post_stock_document(uuid) from public;
grant execute on function public.post_stock_document(uuid) to authenticated;

-- As in 071, plus a count: each of its movements is reversed at its value,
-- written-off packages go back on the shelf.
create or replace function public.cancel_stock_document(p_document_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_line record;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if not found or v_doc.practice_id is distinct from public.current_practice_id() then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if v_doc.status <> 'posted' then
    raise exception 'Stornirati je mogoče le potrjen dokument.' using errcode = '22023';
  end if;
  perform set_config('app.stock_posting', 'on', true);

  if v_doc.kind = 'inventory' then
    if exists (
      select 1 from public.stock_movements m join public.material_items i on i.id = m.item_id
       where m.document_id = p_document_id and m.kind = 'inventory' and i.status <> 'discarded'
    ) then
      raise exception 'Nekateri paketi s te inventure so bili medtem spremenjeni — storno ni mogoč.' using errcode = '22023';
    end if;
    for v_line in
      select * from public.stock_movements where document_id = p_document_id and kind = 'inventory' order by created_at desc
    loop
      perform public._stock_apply(v_line.warehouse_id, v_line.article_id, -v_line.quantity, -v_line.value, 'cancel',
                                  v_doc.id, null, v_line.item_id, null, null);
      if v_line.item_id is not null then
        update public.material_items set status = 'in_stock', room_id = null where id = v_line.item_id;
      end if;
    end loop;
  elsif v_doc.kind in ('writeoff', 'return', 'issue') then
    if exists (
      select 1 from public.stock_document_lines l join public.material_items i on i.id = l.item_id
       where l.document_id = p_document_id
         and i.status <> case when v_doc.kind = 'return' then 'returned' else 'discarded' end
    ) then
      raise exception 'Nekateri paketi s tega dokumenta so bili medtem spremenjeni — storno ni mogoč.' using errcode = '22023';
    end if;
    for v_line in select * from public.stock_document_lines where document_id = p_document_id order by position, id loop
      perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, v_line.quantity, coalesce(v_line.line_cost, 0), 'cancel',
                                  v_doc.id, v_line.id, v_line.item_id, v_doc.room_id, null);
      if v_line.item_id is not null then
        update public.material_items set status = 'in_stock', room_id = null where id = v_line.item_id;
      end if;
    end loop;
  else
    if exists (
      select 1 from public.material_items i join public.stock_document_lines l on l.id = i.document_line_id
       where l.document_id = p_document_id and i.status <> 'in_stock'
    ) then
      raise exception 'Nekateri paketi iz tega dokumenta so že odprti, porabljeni ali zavrženi — storno ni mogoč.' using errcode = '22023';
    end if;
    for v_line in select * from public.stock_document_lines where document_id = p_document_id order by position, id loop
      perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, -v_line.quantity, -coalesce(v_line.line_cost, 0), 'cancel',
                                  v_doc.id, v_line.id, null, null, null);
    end loop;
    delete from public.stock_document_lines l
     using public.material_items i, public.stock_document_lines r
     where l.item_id = i.id and r.id = i.document_line_id and r.document_id = p_document_id
       and l.document_id <> p_document_id;
    -- Found-package rows of a draft count go with the packages too.
    delete from public.stock_count_lines c
     using public.material_items i, public.stock_document_lines r
     where c.item_id = i.id and r.id = i.document_line_id and r.document_id = p_document_id;
    delete from public.material_items i using public.stock_document_lines l
     where l.id = i.document_line_id and l.document_id = p_document_id;
  end if;

  update public.stock_documents
     set status = 'cancelled', cancelled_at = now(), cancelled_by_name = public.current_user_display_name()
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
end;
$$;
revoke all on function public.cancel_stock_document(uuid) from public;
grant execute on function public.cancel_stock_document(uuid) to authenticated;

-- ============================================================================
-- Baked in from supabase/migrations/075_opening_stock_import.sql.
-- ============================================================================
create or replace function public.guard_stock_document()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče izbrisati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.warehouses where id = new.warehouse_id and issuer_id = new.issuer_id) then
    raise exception 'Skladišče ne pripada temu izdajatelju.' using errcode = '42501';
  end if;
  if new.supplier_id is not null and not exists (select 1 from public.suppliers where id = new.supplier_id and practice_id = new.practice_id) then
    raise exception 'Dobavitelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_internal then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind not in ('receipt', 'opening', 'writeoff', 'return', 'issue', 'inventory') then
      raise exception 'Te vrste dokumenta ni mogoče ustvariti.' using errcode = '42501';
    end if;
    new.status := 'draft';
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
  else
    if old.status <> 'draft' then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if new.practice_id <> old.practice_id or new.issuer_id <> old.issuer_id or new.kind <> old.kind then
      raise exception 'Izdajatelja in vrste dokumenta ni mogoče spremeniti.' using errcode = '22023';
    end if;
    -- A count's warehouse is fixed once something is counted.
    if new.kind = 'inventory' and new.warehouse_id <> old.warehouse_id
       and exists (select 1 from public.stock_count_lines where document_id = old.id) then
      raise exception 'Skladišča ni mogoče zamenjati, ko je že kaj prešteto.' using errcode = '22023';
    end if;
    new.status := 'draft';
    new.created_at := old.created_at; new.created_by := old.created_by; new.created_by_name := old.created_by_name;
  end if;
  new.number := null; new.year := null; new.seq := null;
  new.total_net := null; new.total_vat := null; new.total_cost := null; new.total_extra := null; new.total_extra_vat := null;
  new.posted_at := null; new.posted_by_name := null; new.cancelled_at := null; new.cancelled_by_name := null;
  return new;
end;
$$;

-- ============================================================================
-- Baked in from supabase/migrations/076_patient_images.sql.
-- ============================================================================
-- ---------------------------------------------------------------- Storage bucket
insert into storage.buckets (id, name, public)
values ('patient-images', 'patient-images', false)
on conflict (id) do nothing;

-- ---------------------------------------------------------------- Images
create or replace function public.valid_tooth_list(p_teeth text[])
returns boolean
language sql immutable
as $$
  select coalesce(bool_and(t ~ '^[1-8][1-8]$'), true) and coalesce(array_length(p_teeth, 1), 0) <= 32
  from unnest(p_teeth) t
$$;

create table public.patient_images (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  -- An image is a medical record: a patient with images can't be deleted.
  patient_id uuid not null references public.patients(id) on delete restrict,
  kind text not null check (kind in ('xray', 'photo')),
  category text not null default 'other' check (
    (kind = 'xray' and category in ('periapical', 'bitewing', 'panoramic', 'cephalometric', 'cbct', 'other'))
    or (kind = 'photo' and category in ('intraoral', 'extraoral', 'smile', 'model', 'other'))
  ),
  -- Photos only: part of a before / after pair.
  stage text check (stage is null or (kind = 'photo' and stage in ('before', 'after'))),
  teeth text[] not null default '{}' check (public.valid_tooth_list(teeth)),
  taken_on date not null default current_date,
  description text check (description is null or length(description) <= 500),
  storage_path text not null unique,
  thumb_path text unique,
  file_name text check (file_name is null or length(file_name) <= 255),
  mime_type text not null check (length(mime_type) <= 100),
  size_bytes bigint not null check (size_bytes >= 0),
  is_dicom boolean not null default false,
  -- A few technical DICOM fields (modality, study date, size) — never the
  -- patient data a DICOM file carries.
  dicom_meta jsonb,
  width integer,
  height integer,
  source text not null default 'upload' check (source in ('upload', 'phone', 'studio', 'device')),
  uploaded_at timestamptz not null default now(),
  uploaded_by uuid default auth.uid(),
  uploaded_by_name text,
  archived_at timestamptz,
  archived_by_name text
);
create index patient_images_patient_idx on public.patient_images(patient_id, kind, taken_on desc);
create index patient_images_practice_idx on public.patient_images(practice_id);
alter table public.patient_images enable row level security;
create policy patient_images_select on public.patient_images for select
  using (practice_id = public.current_practice_id());
create policy patient_images_insert on public.patient_images for insert
  with check (practice_id = public.current_practice_id());
create policy patient_images_update on public.patient_images for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
-- No delete policy: archive instead.

create or replace function public.prepare_patient_image()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
begin
  if tg_op = 'INSERT' then
    select practice_id into v_practice from public.patients where id = new.patient_id;
    if v_practice is null then
      raise exception 'Pacienta ni mogoče najti.' using errcode = '23503';
    end if;
    new.practice_id := v_practice;
    if new.storage_path not like v_practice::text || '/' || new.patient_id::text || '/%'
       or (new.thumb_path is not null and new.thumb_path not like v_practice::text || '/' || new.patient_id::text || '/%') then
      raise exception 'Napačna pot datoteke.' using errcode = '22023';
    end if;
    new.uploaded_at := now();
    new.archived_at := null;
    new.archived_by_name := null;
    if auth.uid() is not null then
      new.uploaded_by := auth.uid();
      new.uploaded_by_name := public.current_user_display_name();
      new.source := case when new.source in ('upload', 'device') then new.source else 'upload' end;
    end if;
    return new;
  end if;

  -- UPDATE: only the description fields, the preview (once) and archiving.
  if new.patient_id is distinct from old.patient_id
     or new.practice_id is distinct from old.practice_id
     or new.kind is distinct from old.kind
     or new.storage_path is distinct from old.storage_path
     or new.mime_type is distinct from old.mime_type
     or new.size_bytes is distinct from old.size_bytes
     or new.is_dicom is distinct from old.is_dicom
     or new.source is distinct from old.source
     or new.uploaded_at is distinct from old.uploaded_at
     or new.uploaded_by is distinct from old.uploaded_by
     or new.uploaded_by_name is distinct from old.uploaded_by_name
     or new.file_name is distinct from old.file_name then
    raise exception 'Datoteke slike ni mogoče spremeniti.' using errcode = '42501';
  end if;
  if new.thumb_path is distinct from old.thumb_path then
    if old.thumb_path is not null
       or new.thumb_path not like old.practice_id::text || '/' || old.patient_id::text || '/%' then
      raise exception 'Predogleda ni mogoče spremeniti.' using errcode = '42501';
    end if;
  end if;
  if new.archived_at is distinct from old.archived_at then
    if new.archived_at is not null then
      new.archived_at := now();
      new.archived_by_name := public.current_user_display_name();
    else
      new.archived_by_name := null;
    end if;
  elsif new.archived_by_name is distinct from old.archived_by_name then
    new.archived_by_name := old.archived_by_name;
  end if;
  return new;
end;
$$;
create trigger prepare_patient_image_trigger
  before insert or update on public.patient_images
  for each row execute function public.prepare_patient_image();

create trigger audit_patient_images after insert or update on public.patient_images
  for each row execute function public.audit_row_change();

-- ---------------------------------------------------------------- Storage policies
-- Folder 1 of the object name is the practice.
create policy patient_images_objects_select on storage.objects for select to authenticated
  using (bucket_id = 'patient-images' and (storage.foldername(name))[1] = public.current_practice_id()::text);
create policy patient_images_objects_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'patient-images' and (storage.foldername(name))[1] = public.current_practice_id()::text);
-- Only an orphan (a file no image row points at, i.e. a failed upload).
create policy patient_images_objects_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'patient-images'
    and (storage.foldername(name))[1] = public.current_practice_id()::text
    and not exists (
      select 1 from public.patient_images i where i.storage_path = storage.objects.name or i.thumb_path = storage.objects.name
    )
  );
-- No update policy: an uploaded file never changes.

-- ---------------------------------------------------------------- Phone upload links
create table public.image_upload_links (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete cascade,
  kind text not null default 'photo' check (kind in ('xray', 'photo')),
  token text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  closed_at timestamptz,
  uploaded_count integer not null default 0
);
create index image_upload_links_patient_idx on public.image_upload_links(patient_id, created_at desc);
alter table public.image_upload_links enable row level security;
create policy image_upload_links_select on public.image_upload_links for select
  using (practice_id = public.current_practice_id());
-- No write policies: the two functions below (and the upload function, with
-- the service role) are the only way to change one.

-- A new 30-minute link for this patient; returns the token.
create or replace function public.create_image_upload_link(p_patient_id uuid, p_kind text default 'photo')
returns table (id uuid, token text, expires_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
begin
  if p_kind not in ('xray', 'photo') then
    raise exception 'Neznana vrsta.' using errcode = '22023';
  end if;
  select practice_id into v_practice from public.patients where patients.id = p_patient_id;
  if v_practice is null or v_practice is distinct from public.current_practice_id() then
    raise exception 'Pacienta ni mogoče najti.' using errcode = '42501';
  end if;
  return query
    insert into public.image_upload_links as l (practice_id, patient_id, kind, created_by, created_by_name)
    values (v_practice, p_patient_id, p_kind, auth.uid(), public.current_user_display_name())
    returning l.id, l.token, l.expires_at;
end;
$$;
revoke all on function public.create_image_upload_link(uuid, text) from public;
grant execute on function public.create_image_upload_link(uuid, text) to authenticated;

-- "Zaključi" — the link stops working at once.
create or replace function public.close_image_upload_link(p_link_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.image_upload_links
     set closed_at = coalesce(closed_at, now())
   where image_upload_links.id = p_link_id and practice_id = public.current_practice_id();
end;
$$;
revoke all on function public.close_image_upload_link(uuid) from public;
grant execute on function public.close_image_upload_link(uuid) to authenticated;

-- ================================================================ 077 imaging devices
-- 077 — X-rays from the practice's imaging software (imaging, step 2).
--
-- A small Windows helper ("Prevzem slik", tools/imaging-helper) runs on the
-- PC with CLINIVIEW (or any X-ray software that can export to a folder). It
-- watches the export folder and sends each new file to the imaging-device
-- Edge Function with its own device key. The function decides where the file
-- goes:
--   1. a patient waiting for X-rays ("Prevzemi iz CLINIVIEW" on the patient
--      record — image_capture_sessions), unless the patient data in a DICOM
--      file clearly belongs to someone else;
--   2. else the patient whose name and birth date match the DICOM file;
--   3. else "Nerazvrščeni posnetki" (image_inbox), assigned by hand.
--
-- * imaging_devices: one row per helper, its key stored only as a SHA-256
--   hash (the key is made in the browser and shown once). Owners add / revoke.
-- * Files arrive under <practice>/device/<id>.<ext> in the patient-images
--   bucket; an image row may point there (prepare_patient_image now allows it
--   for the service role and for assign_inbox_image()).
-- * image_inbox keeps the patient data read from the file (name, birth date,
--   ID) only until the image is assigned or discarded.
--
-- Additive: older app versions are unaffected.

-- ---------------------------------------------------------------- Devices
create table public.imaging_devices (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  name text not null check (length(trim(name)) between 1 and 80),
  key_prefix text not null,
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  -- Reported by the helper (service role).
  last_seen_at timestamptz,
  last_upload_at timestamptz,
  upload_count integer not null default 0,
  helper_version text,
  watch_folder text,
  revoked_at timestamptz
);
create index imaging_devices_practice_idx on public.imaging_devices(practice_id);
alter table public.imaging_devices enable row level security;
create policy imaging_devices_select on public.imaging_devices for select
  using (practice_id = public.current_practice_id());
create policy imaging_devices_insert on public.imaging_devices for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy imaging_devices_update on public.imaging_devices for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
-- No delete policy: revoke instead.

-- Browsers may set only the name and revoke a device (once).
create or replace function public.guard_imaging_device()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    return new; -- the imaging-device function (service role)
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
    new.last_seen_at := null;
    new.last_upload_at := null;
    new.upload_count := 0;
    new.helper_version := null;
    new.watch_folder := null;
    new.revoked_at := null;
    return new;
  end if;
  new.practice_id := old.practice_id;
  new.key_prefix := old.key_prefix;
  new.key_hash := old.key_hash;
  new.created_at := old.created_at;
  new.created_by := old.created_by;
  new.created_by_name := old.created_by_name;
  new.last_seen_at := old.last_seen_at;
  new.last_upload_at := old.last_upload_at;
  new.upload_count := old.upload_count;
  new.helper_version := old.helper_version;
  new.watch_folder := old.watch_folder;
  if old.revoked_at is not null then
    new.revoked_at := old.revoked_at;
  elsif new.revoked_at is not null then
    new.revoked_at := now();
  end if;
  return new;
end;
$$;
create trigger guard_imaging_device_trigger
  before insert or update on public.imaging_devices
  for each row execute function public.guard_imaging_device();

-- ---------------------------------------------------------------- Waiting for X-rays
-- "Prevzemi iz CLINIVIEW": the practice's next exported files go to this
-- patient. One open session per practice — starting a new one closes the
-- previous. Valid 30 minutes, closed by "Zaključi".
create table public.image_capture_sessions (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete cascade,
  kind text not null default 'xray' check (kind in ('xray', 'photo')),
  category text,
  teeth text[] not null default '{}' check (public.valid_tooth_list(teeth)),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  expires_at timestamptz not null default (now() + interval '30 minutes'),
  closed_at timestamptz,
  received_count integer not null default 0
);
create index image_capture_sessions_practice_idx on public.image_capture_sessions(practice_id, created_at desc);
alter table public.image_capture_sessions enable row level security;
create policy image_capture_sessions_select on public.image_capture_sessions for select
  using (practice_id = public.current_practice_id());
-- No write policies: the functions below and the imaging-device function.

create or replace function public.start_image_capture(p_patient_id uuid, p_category text default null, p_teeth text[] default '{}')
returns table (id uuid, expires_at timestamptz, replaced_patient text)
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
  v_replaced text;
begin
  select practice_id into v_practice from public.patients where patients.id = p_patient_id;
  if v_practice is null or v_practice is distinct from public.current_practice_id() then
    raise exception 'Pacienta ni mogoče najti.' using errcode = '42501';
  end if;
  if p_category is not null and p_category not in ('periapical', 'bitewing', 'panoramic', 'cephalometric', 'cbct', 'other') then
    raise exception 'Neznana vrsta posnetka.' using errcode = '22023';
  end if;
  -- Close whatever the practice was waiting for before (any patient).
  with closed as (
    update public.image_capture_sessions s
       set closed_at = now()
     where s.practice_id = v_practice and s.closed_at is null and s.expires_at > now()
    returning s.patient_id
  )
  select string_agg(distinct p.first_name || ' ' || p.last_name, ', ')
    into v_replaced
    from closed c join public.patients p on p.id = c.patient_id
   where c.patient_id <> p_patient_id;

  return query
    insert into public.image_capture_sessions as s (practice_id, patient_id, kind, category, teeth, created_by, created_by_name)
    values (v_practice, p_patient_id, 'xray', p_category, coalesce(p_teeth, '{}'), auth.uid(), public.current_user_display_name())
    returning s.id, s.expires_at, v_replaced;
end;
$$;
revoke all on function public.start_image_capture(uuid, text, text[]) from public;
grant execute on function public.start_image_capture(uuid, text, text[]) to authenticated;

create or replace function public.close_image_capture(p_session_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  update public.image_capture_sessions
     set closed_at = coalesce(closed_at, now())
   where image_capture_sessions.id = p_session_id and practice_id = public.current_practice_id();
end;
$$;
revoke all on function public.close_image_capture(uuid) from public;
grant execute on function public.close_image_capture(uuid) to authenticated;

-- ---------------------------------------------------------------- Unassigned
create table public.image_inbox (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  device_id uuid references public.imaging_devices(id) on delete set null,
  device_name text,
  storage_path text not null unique,
  file_name text check (file_name is null or length(file_name) <= 255),
  mime_type text not null check (length(mime_type) <= 100),
  size_bytes bigint not null check (size_bytes >= 0),
  is_dicom boolean not null default false,
  dicom_meta jsonb,
  width integer,
  height integer,
  study_date date,
  -- What the file says about its patient (name, birth_date, id) — only kept
  -- until the image is assigned or discarded.
  file_patient jsonb,
  reason text not null check (reason in ('no_session', 'no_match', 'ambiguous', 'mismatch')),
  note text,
  received_at timestamptz not null default now()
);
create index image_inbox_practice_idx on public.image_inbox(practice_id, received_at desc);
alter table public.image_inbox enable row level security;
create policy image_inbox_select on public.image_inbox for select
  using (practice_id = public.current_practice_id());
-- No write policies: assign_inbox_image() / discard_inbox_image() and the
-- imaging-device function.

-- ---------------------------------------------------------------- Images from devices
-- Same as 076, plus: a file under <practice>/device/ may be recorded by the
-- service role (the imaging-device function) or by assign_inbox_image().
create or replace function public.prepare_patient_image()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
  v_patient_dir text;
  v_device_dir text;
  v_device_ok boolean;
begin
  if tg_op = 'INSERT' then
    select practice_id into v_practice from public.patients where id = new.patient_id;
    if v_practice is null then
      raise exception 'Pacienta ni mogoče najti.' using errcode = '23503';
    end if;
    new.practice_id := v_practice;
    v_patient_dir := v_practice::text || '/' || new.patient_id::text || '/';
    v_device_dir := v_practice::text || '/device/';
    v_device_ok := auth.uid() is null or coalesce(current_setting('app.assigning_inbox_image', true), '') = 'on';
    if not (new.storage_path like v_patient_dir || '%' or (v_device_ok and new.storage_path like v_device_dir || '%'))
       or (new.thumb_path is not null
           and not (new.thumb_path like v_patient_dir || '%' or (v_device_ok and new.thumb_path like v_device_dir || '%'))) then
      raise exception 'Napačna pot datoteke.' using errcode = '22023';
    end if;
    new.uploaded_at := now();
    new.archived_at := null;
    new.archived_by_name := null;
    if auth.uid() is not null then
      new.uploaded_by := auth.uid();
      new.uploaded_by_name := public.current_user_display_name();
      new.source := case when new.source in ('upload', 'device') then new.source else 'upload' end;
    end if;
    return new;
  end if;

  -- UPDATE: only the description fields, the preview (once) and archiving.
  if new.patient_id is distinct from old.patient_id
     or new.practice_id is distinct from old.practice_id
     or new.kind is distinct from old.kind
     or new.storage_path is distinct from old.storage_path
     or new.mime_type is distinct from old.mime_type
     or new.size_bytes is distinct from old.size_bytes
     or new.is_dicom is distinct from old.is_dicom
     or new.source is distinct from old.source
     or new.uploaded_at is distinct from old.uploaded_at
     or new.uploaded_by is distinct from old.uploaded_by
     or new.uploaded_by_name is distinct from old.uploaded_by_name
     or new.file_name is distinct from old.file_name then
    raise exception 'Datoteke slike ni mogoče spremeniti.' using errcode = '42501';
  end if;
  if new.thumb_path is distinct from old.thumb_path then
    if old.thumb_path is not null
       or not (new.thumb_path like old.practice_id::text || '/' || old.patient_id::text || '/%'
               or (old.storage_path like old.practice_id::text || '/device/%'
                   and new.thumb_path like old.practice_id::text || '/device/%')) then
      raise exception 'Predogleda ni mogoče spremeniti.' using errcode = '42501';
    end if;
  end if;
  if new.archived_at is distinct from old.archived_at then
    if new.archived_at is not null then
      new.archived_at := now();
      new.archived_by_name := public.current_user_display_name();
    else
      new.archived_by_name := null;
    end if;
  elsif new.archived_by_name is distinct from old.archived_by_name then
    new.archived_by_name := old.archived_by_name;
  end if;
  return new;
end;
$$;

-- "Dodeli pacientu": the unassigned file becomes an X-ray of this patient.
create or replace function public.assign_inbox_image(
  p_inbox_id uuid,
  p_patient_id uuid,
  p_category text default 'other',
  p_teeth text[] default '{}',
  p_taken_on date default null,
  p_description text default null
)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  r public.image_inbox;
  v_patient_practice uuid;
  v_id uuid;
begin
  select * into r from public.image_inbox
   where image_inbox.id = p_inbox_id and practice_id = public.current_practice_id()
   for update;
  if not found then
    raise exception 'Posnetka ni mogoče najti.' using errcode = '42501';
  end if;
  select practice_id into v_patient_practice from public.patients where patients.id = p_patient_id;
  if v_patient_practice is distinct from r.practice_id then
    raise exception 'Pacienta ni mogoče najti.' using errcode = '42501';
  end if;
  perform set_config('app.assigning_inbox_image', 'on', true);
  insert into public.patient_images (
    practice_id, patient_id, kind, category, teeth, taken_on, description, storage_path, file_name,
    mime_type, size_bytes, is_dicom, dicom_meta, width, height, source
  ) values (
    r.practice_id, p_patient_id, 'xray', coalesce(p_category, 'other'), coalesce(p_teeth, '{}'),
    coalesce(p_taken_on, r.study_date, current_date), nullif(trim(coalesce(p_description, '')), ''),
    r.storage_path, r.file_name, r.mime_type, r.size_bytes, r.is_dicom, r.dicom_meta, r.width, r.height, 'device'
  ) returning id into v_id;
  perform set_config('app.assigning_inbox_image', 'off', true);
  delete from public.image_inbox where image_inbox.id = r.id;
  return v_id;
end;
$$;
revoke all on function public.assign_inbox_image(uuid, uuid, text, text[], date, text) from public;
grant execute on function public.assign_inbox_image(uuid, uuid, text, text[], date, text) to authenticated;

-- "Zavrzi": a file exported by mistake. Returns its path so the app can
-- remove the file (allowed once nothing points at it).
create or replace function public.discard_inbox_image(p_inbox_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_path text;
begin
  delete from public.image_inbox
   where image_inbox.id = p_inbox_id and practice_id = public.current_practice_id()
  returning storage_path into v_path;
  if v_path is null then
    raise exception 'Posnetka ni mogoče najti.' using errcode = '42501';
  end if;
  return v_path;
end;
$$;
revoke all on function public.discard_inbox_image(uuid) from public;
grant execute on function public.discard_inbox_image(uuid) to authenticated;

-- ---------------------------------------------------------------- Storage
-- A file waiting in image_inbox isn't an orphan either.
drop policy if exists patient_images_objects_delete on storage.objects;
create policy patient_images_objects_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'patient-images'
    and (storage.foldername(name))[1] = public.current_practice_id()::text
    and not exists (
      select 1 from public.patient_images i where i.storage_path = storage.objects.name or i.thumb_path = storage.objects.name
    )
    and not exists (
      select 1 from public.image_inbox b where b.storage_path = storage.objects.name
    )
  );

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/078_patient_messages.sql.
-- ---------------------------------------------------------------------------
alter table public.email_log drop constraint if exists email_log_email_type_check;
alter table public.email_log add constraint email_log_email_type_check check (email_type in (
  'appointment_confirmation', 'appointment_reminder', 'appointment_cancelled', 'appointment_rescheduled',
  'post_visit', 'recall', 'health_questionnaire', 'invoice', 'aftercare', 'marketing_consent', 'patient_consent',
  'treatment_plan', 'patient_message'
));
-- Who typed a hand-written email (shown in the history).
alter table public.email_log add column if not exists sent_by_name text;

create table public.patient_messages (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete cascade,
  channel text not null check (channel in ('sms', 'email')),
  direction text not null default 'out' check (direction in ('out', 'in')),
  -- Phone number or email address (the patient's, as used).
  address text not null,
  subject text,
  body text not null check (length(body) between 1 and 5000),
  status text not null check (status in ('sent', 'failed', 'received')),
  -- Lertify's delivery report: SENT / DELIVERED / FAILED / REJECTED / UNKNOWN / CANCELLED.
  delivery_status text,
  provider_message_id text,
  error_message text,
  sent_by uuid,
  sent_by_name text,
  created_at timestamptz not null default now()
);
create index patient_messages_patient_idx on public.patient_messages(patient_id, created_at desc);
create index patient_messages_practice_idx on public.patient_messages(practice_id, created_at desc);
create index patient_messages_provider_idx on public.patient_messages(provider_message_id) where provider_message_id is not null;
create unique index patient_messages_incoming_provider_unique on public.patient_messages(provider_message_id) where direction = 'in' and provider_message_id is not null;

alter table public.patient_messages enable row level security;
create policy patient_messages_select on public.patient_messages for select
  using (practice_id = public.current_practice_id());
-- No write policies: only the send-patient-message function (service role)
-- and the delivery webhook write.

-- Patient data: changes go to the audit log like the other patient tables.
create trigger audit_patient_messages
  after insert or update or delete on public.patient_messages
  for each row execute function public.audit_row_change();

-- Live in the Sporočila tab (RLS applies to Realtime too).
alter publication supabase_realtime add table public.patient_messages;

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/079_email_replies.sql.
-- ---------------------------------------------------------------------------
alter table public.patients add column if not exists reply_token text;
update public.patients set reply_token = substr(replace(gen_random_uuid()::text, '-', ''), 1, 24) where reply_token is null;
alter table public.patients alter column reply_token set default substr(replace(gen_random_uuid()::text, '-', ''), 1, 24);
alter table public.patients alter column reply_token set not null;
create unique index if not exists patients_reply_token_idx on public.patients(reply_token);

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/081_supplier_article_codes.sql.
-- ---------------------------------------------------------------------------
alter table public.suppliers
  add column if not exists customer_number text
    check (customer_number is null or length(customer_number) between 1 and 40);

create table if not exists public.supplier_article_codes (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  supplier_id uuid not null references public.suppliers(id) on delete cascade,
  supplier_code text not null check (length(supplier_code) between 1 and 60),
  article_id uuid not null references public.material_products(id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by_name text
);
create unique index if not exists supplier_article_codes_code_idx
  on public.supplier_article_codes(practice_id, supplier_id, supplier_code);
create index if not exists supplier_article_codes_article_idx on public.supplier_article_codes(article_id);

-- Supplier and article must belong to the row's practice.
create or replace function public.prepare_supplier_article_code()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.suppliers where id = new.supplier_id and practice_id = new.practice_id) then
    raise exception 'Dobavitelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.material_products where id = new.article_id and practice_id = new.practice_id) then
    raise exception 'Artikel ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  new.supplier_code := trim(new.supplier_code);
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by_name := public.current_user_display_name();
  end if;
  return new;
end;
$$;
drop trigger if exists prepare_supplier_article_code_trigger on public.supplier_article_codes;
create trigger prepare_supplier_article_code_trigger
  before insert or update on public.supplier_article_codes
  for each row execute function public.prepare_supplier_article_code();

alter table public.supplier_article_codes enable row level security;
drop policy if exists supplier_article_codes_select on public.supplier_article_codes;
drop policy if exists supplier_article_codes_insert on public.supplier_article_codes;
drop policy if exists supplier_article_codes_update on public.supplier_article_codes;
drop policy if exists supplier_article_codes_delete on public.supplier_article_codes;
create policy supplier_article_codes_select on public.supplier_article_codes for select
  using (practice_id = public.current_practice_id());
create policy supplier_article_codes_insert on public.supplier_article_codes for insert
  with check (practice_id = public.current_practice_id());
create policy supplier_article_codes_update on public.supplier_article_codes for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy supplier_article_codes_delete on public.supplier_article_codes for delete
  using (practice_id = public.current_practice_id());


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/082_delivery_note_scan_state.sql.
-- ---------------------------------------------------------------------------
alter table public.stock_documents
  add column if not exists delivery_note_scan jsonb
    check (delivery_note_scan is null or octet_length(delivery_note_scan::text) <= 65536);

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/084_review_fixes.sql (the revokes and the
-- unique patient_messages index are applied where those objects are created).
-- ---------------------------------------------------------------------------
create or replace function public.imaging_count_upload(p_device_id uuid, p_session_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update imaging_devices
     set upload_count = upload_count + 1, last_upload_at = now(), last_seen_at = now()
   where id = p_device_id;
  if p_session_id is not null then
    update image_capture_sessions set received_count = received_count + 1 where id = p_session_id;
  end if;
end;
$$;
revoke all on function public.imaging_count_upload(uuid, uuid) from public, anon, authenticated;
grant execute on function public.imaging_count_upload(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/085_furs_send_claim.sql.
-- ---------------------------------------------------------------------------
alter table public.invoices add column if not exists furs_sending_until timestamptz;

create or replace function public.claim_invoice_furs(p_invoice_id uuid, p_seconds integer default 180)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_claimed boolean;
begin
  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices
     set furs_sending_until = now() + make_interval(secs => greatest(30, least(p_seconds, 600)))
   where id = p_invoice_id
     and status = 'issued'
     and furs_status is distinct from 'confirmed'
     and (furs_sending_until is null or furs_sending_until < now())
  returning true into v_claimed;
  perform set_config('app.invoice_issuing', 'off', true);
  return coalesce(v_claimed, false);
end;
$$;
revoke all on function public.claim_invoice_furs(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_invoice_furs(uuid, integer) to service_role;

create or replace function public.record_invoice_furs(
  p_invoice_id uuid,
  p_status text,
  p_zoi text,
  p_eor text,
  p_qr text,
  p_operator_tax_number text,
  p_error text
)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set
    furs_status = p_status,
    furs_zoi = coalesce(furs_zoi, p_zoi),  -- the ZOI never changes once set
    furs_eor = coalesce(p_eor, furs_eor),
    furs_qr = coalesce(furs_qr, p_qr),
    furs_operator_tax_number = coalesce(furs_operator_tax_number, p_operator_tax_number),
    furs_error = p_error,
    furs_attempts = furs_attempts + case when p_status = 'confirmed' or p_error is not null then 1 else 0 end,
    furs_last_attempt_at = case when p_status = 'confirmed' or p_error is not null then now() else furs_last_attempt_at end,
    furs_confirmed_at = case when p_status = 'confirmed' then now() else furs_confirmed_at end,
    -- An answer (or a final error) ends the claim; storing the ZOI before
    -- sending (pending, no error) keeps it.
    furs_sending_until = case when p_status = 'confirmed' or p_error is not null then null else furs_sending_until end
  where id = p_invoice_id and status = 'issued';
  perform set_config('app.invoice_issuing', 'off', true);
end;
$$;
revoke execute on function public.record_invoice_furs(uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_invoice_furs(uuid, text, text, text, text, text, text) to service_role;

create or replace function public.audit_row_change()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_changed text[];
  v_patient uuid;
  v_action text := lower(tg_op);
begin
  if tg_table_name = 'visits' and tg_op = 'INSERT' then
    return null;  -- an empty visit being opened
  end if;
  if tg_op = 'UPDATE' then
    select array_agg(key order by key) into v_changed
      from jsonb_each(v_row) n
     where n.value is distinct from (v_old -> n.key);
    if v_changed is null then
      return null;  -- nothing actually changed
    end if;
    if tg_table_name = 'visits' and v_changed <@ array['closed_at'] then
      return null;  -- the visit being closed on leaving the record
    end if;
    if tg_table_name = 'invoices' and v_changed <@ array['furs_sending_until'] then
      return null;  -- an invoice being claimed for sending to FURS (085)
    end if;
    -- Signing (a visit, a patient's consent — 058, a predračun accepted — 061)
    -- is its own action.
    if (tg_table_name in ('visits', 'patient_consents') and (v_old ->> 'signed_at') is null and (v_row ->> 'signed_at') is not null)
       or (tg_table_name = 'treatment_plans' and (v_old ->> 'accepted_at') is null and (v_row ->> 'accepted_at') is not null) then
      v_action := 'sign';
    end if;
  end if;

  v_patient := case tg_table_name
    when 'patients' then (v_row ->> 'id')::uuid
    when 'tooth_records' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    when 'visit_addenda' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    else (v_row ->> 'patient_id')::uuid
  end;
  if tg_table_name = 'visit_addenda' then v_action := 'addendum'; end if;

  insert into public.audit_log (practice_id, user_id, actor, action, entity, record_id, patient_id, details)
  values (
    (v_row ->> 'practice_id')::uuid,
    auth.uid(),
    public.audit_actor(),
    v_action,
    tg_table_name,
    v_row ->> 'id',
    v_patient,
    case
      when tg_table_name = 'tooth_records' then jsonb_build_object('tooth', v_row ->> 'tooth_id', 'fields', to_jsonb(v_changed))
      when v_changed is not null then jsonb_build_object('fields', to_jsonb(v_changed))
    end
  );
  return null;
end;
$$;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/086_public_function_fixes.sql.
-- ---------------------------------------------------------------------------
create or replace function public.book_online_appointment(
  p_patient_id uuid,
  p_therapist_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_service text,
  p_notes text,
  p_visit_type_id uuid
)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
begin
  -- One booking at a time per therapist; held until this transaction ends.
  perform pg_advisory_xact_lock(hashtextextended('online-booking:' || p_therapist_id::text, 0));
  if exists (
    select 1 from public.appointments
     where therapist_id = p_therapist_id
       and status not in ('cancelled', 'no_show')
       and starts_at < p_ends_at
       and ends_at > p_starts_at
  ) then
    return null;
  end if;
  insert into public.appointments (patient_id, therapist_id, starts_at, ends_at, status, service, notes, source, online_visit_type_id)
  values (p_patient_id, p_therapist_id, p_starts_at, p_ends_at, 'scheduled', p_service, p_notes, 'online', p_visit_type_id)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.book_online_appointment(uuid, uuid, timestamptz, timestamptz, text, text, uuid) from public, anon, authenticated;
grant execute on function public.book_online_appointment(uuid, uuid, timestamptz, timestamptz, text, text, uuid) to service_role;

create or replace function public.image_link_count(p_link_id uuid, p_delta integer, p_max integer)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_done boolean;
begin
  update public.image_upload_links
     set uploaded_count = greatest(0, uploaded_count + p_delta)
   where id = p_link_id
     and (p_delta <= 0 or uploaded_count + p_delta <= p_max)
  returning true into v_done;
  return coalesce(v_done, false);
end;
$$;
revoke all on function public.image_link_count(uuid, integer, integer) from public, anon, authenticated;
grant execute on function public.image_link_count(uuid, integer, integer) to service_role;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/087_email_retry.sql.
-- ---------------------------------------------------------------------------
drop index if exists public.email_log_appointment_id_email_type_idx;
create unique index email_log_appointment_id_email_type_idx
  on public.email_log(appointment_id, email_type)
  where appointment_id is not null
    and email_type not in ('appointment_rescheduled', 'appointment_reminder')
    and status <> 'failed';


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/088_review_round7.sql.
-- ---------------------------------------------------------------------------
-- ---- 1. FURS ----------------------------------------------------------------
create or replace function public.record_invoice_furs(
  p_invoice_id uuid,
  p_status text,
  p_zoi text,
  p_eor text,
  p_qr text,
  p_operator_tax_number text,
  p_error text
)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set
    furs_status = p_status,
    furs_zoi = coalesce(furs_zoi, p_zoi),  -- the ZOI never changes once set
    furs_eor = coalesce(p_eor, furs_eor),
    furs_qr = coalesce(furs_qr, p_qr),
    furs_operator_tax_number = coalesce(furs_operator_tax_number, p_operator_tax_number),
    furs_error = p_error,
    furs_attempts = furs_attempts + case when p_status = 'confirmed' or p_error is not null then 1 else 0 end,
    furs_last_attempt_at = case when p_status = 'confirmed' or p_error is not null then now() else furs_last_attempt_at end,
    furs_confirmed_at = case when p_status = 'confirmed' then now() else furs_confirmed_at end,
    furs_sending_until = case when p_status = 'confirmed' or p_error is not null then null else furs_sending_until end
  where id = p_invoice_id
    and status = 'issued'
    -- Once confirmed, stays confirmed (088).
    and (furs_status is distinct from 'confirmed' or p_status = 'confirmed');
  perform set_config('app.invoice_issuing', 'off', true);
end;
$$;
revoke execute on function public.record_invoice_furs(uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_invoice_furs(uuid, text, text, text, text, text, text) to service_role;

create or replace function public.release_invoice_furs(p_invoice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set furs_sending_until = null where id = p_invoice_id and furs_sending_until is not null;
  perform set_config('app.invoice_issuing', 'off', true);
end;
$$;
revoke all on function public.release_invoice_furs(uuid) from public, anon, authenticated;
grant execute on function public.release_invoice_furs(uuid) to service_role;

-- ---- 2. Online booking ----------------------------------------------------------
create or replace function public.book_online_appointment(
  p_patient_id uuid,
  p_therapist_id uuid,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_service text,
  p_notes text,
  p_visit_type_id uuid
)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid;
begin
  if p_therapist_id is null then
    raise exception 'book_online_appointment needs a therapist';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('online-booking:' || p_therapist_id::text, 0));
  if exists (
    select 1 from public.appointments
     where therapist_id = p_therapist_id
       and status not in ('cancelled', 'no_show')
       and starts_at < p_ends_at
       and ends_at > p_starts_at
  ) then
    return null;
  end if;
  insert into public.appointments (patient_id, therapist_id, starts_at, ends_at, status, service, notes, source, online_visit_type_id)
  values (p_patient_id, p_therapist_id, p_starts_at, p_ends_at, 'scheduled', p_service, p_notes, 'online', p_visit_type_id)
  returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.book_online_appointment(uuid, uuid, timestamptz, timestamptz, text, text, uuid) from public, anon, authenticated;
grant execute on function public.book_online_appointment(uuid, uuid, timestamptz, timestamptz, text, text, uuid) to service_role;

-- The whole online booking in one transaction. p_patient_id = the matched
-- patient, or null for a new one built from p_first_name … p_email. Returns
-- {"appointment_id", "patient_id"}, or null when the time is taken (then
-- nothing was written). An appointment outside clinic hours raises (the
-- check_appointment_hours trigger), which also undoes the new patient.
create or replace function public.book_online(
  p_practice_id uuid,
  p_patient_id uuid,
  p_first_name text,
  p_last_name text,
  p_phone text,
  p_email text,
  p_therapist_id uuid,
  p_therapist_name text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_service text,
  p_notes text,
  p_visit_type_id uuid
)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_patient uuid := p_patient_id;
  v_id uuid;
begin
  if p_therapist_id is null then
    raise exception 'book_online needs a therapist';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('online-booking:' || p_therapist_id::text, 0));
  if exists (
    select 1 from public.appointments
     where therapist_id = p_therapist_id
       and status not in ('cancelled', 'no_show')
       and starts_at < p_ends_at
       and ends_at > p_starts_at
  ) then
    return null;
  end if;

  if v_patient is null then
    insert into public.patients (practice_id, first_name, last_name, phone, email, source, assigned_therapist_id, assigned_dentist)
    values (p_practice_id, p_first_name, p_last_name, p_phone, p_email, 'online', p_therapist_id, p_therapist_name)
    returning id into v_patient;
  else
    -- Same as the calendar: a patient without a therapist gets this one.
    update public.patients
       set assigned_therapist_id = p_therapist_id, assigned_dentist = p_therapist_name
     where id = v_patient and practice_id = p_practice_id and assigned_therapist_id is null;
  end if;

  insert into public.appointments (patient_id, therapist_id, starts_at, ends_at, status, service, notes, source, online_visit_type_id)
  values (v_patient, p_therapist_id, p_starts_at, p_ends_at, 'scheduled', p_service, p_notes, 'online', p_visit_type_id)
  returning id into v_id;
  return jsonb_build_object('appointment_id', v_id, 'patient_id', v_patient);
end;
$$;
revoke all on function public.book_online(uuid, uuid, text, text, text, text, uuid, text, timestamptz, timestamptz, text, text, uuid) from public, anon, authenticated;
grant execute on function public.book_online(uuid, uuid, text, text, text, text, uuid, text, timestamptz, timestamptz, text, text, uuid) to service_role;

-- ---- 3. One sender per appointment email ---------------------------------------
create table if not exists public.appointment_email_claims (
  appointment_id uuid not null references public.appointments(id) on delete cascade,
  email_type text not null,
  claimed_until timestamptz not null,
  primary key (appointment_id, email_type)
);
alter table public.appointment_email_claims enable row level security;
-- No policies: only the functions below (service role) touch it.

create or replace function public.claim_appointment_email(p_appointment_id uuid, p_email_type text, p_seconds integer default 300)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_claimed boolean;
begin
  insert into public.appointment_email_claims (appointment_id, email_type, claimed_until)
  values (p_appointment_id, p_email_type, now() + make_interval(secs => greatest(30, least(p_seconds, 900))))
  on conflict (appointment_id, email_type) do update
    set claimed_until = excluded.claimed_until
    where public.appointment_email_claims.claimed_until < now()
  returning true into v_claimed;
  return coalesce(v_claimed, false);
end;
$$;
revoke all on function public.claim_appointment_email(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.claim_appointment_email(uuid, text, integer) to service_role;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/090_lab_orders.sql (lab orders, labs as
-- their own tenant kind, MDR statement for custom-made devices).
-- ---------------------------------------------------------------------------
-- ---------------------------------------------------------------- Tenant kind
alter table public.practices
  add column if not exists kind text not null default 'clinic' check (kind in ('clinic', 'lab'));

create or replace function public.current_practice_kind()
returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select kind from public.practices where id = public.current_practice_id()
$$;
revoke all on function public.current_practice_kind() from public, anon;
grant execute on function public.current_practice_kind() to authenticated;

-- ---------------------------------------------------------------- Labs (practice's list)
create table public.labs (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  name text not null check (length(trim(name)) between 1 and 160),
  address text check (address is null or length(address) <= 300),
  email text check (email is null or (email = lower(trim(email)) and email like '%@%' and length(email) <= 254)),
  phone text check (phone is null or length(phone) <= 40),
  registration_no text check (registration_no is null or length(registration_no) <= 60),
  note text check (note is null or length(note) <= 2000),
  -- The lab's own tenant, once it accepted the invitation (set only by the
  -- signup trigger or the lab-invite function).
  lab_practice_id uuid references public.practices(id),
  invited_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index labs_practice_idx on public.labs(practice_id);
create index labs_lab_practice_idx on public.labs(lab_practice_id);

alter table public.labs enable row level security;
create policy labs_select on public.labs for select
  using (practice_id = public.current_practice_id());
create policy labs_insert on public.labs for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner'
              and public.current_practice_kind() = 'clinic');
create policy labs_update on public.labs for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
-- No delete: archive (orders point at it).

create or replace function public.guard_lab()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('app.lab_link', true), '') = 'on' or auth.role() = 'service_role' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.lab_practice_id := null;
    new.invited_at := null;
    new.created_at := now();
  elsif new.lab_practice_id is distinct from old.lab_practice_id or new.invited_at is distinct from old.invited_at
     or new.practice_id is distinct from old.practice_id then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger guard_lab_trigger
  before insert or update on public.labs
  for each row execute function public.guard_lab();

-- Invitations for a lab that has no account yet. Written only by the
-- lab-invite function; read by the signup trigger.
create table public.lab_invitations (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),  -- the inviting practice
  lab_id uuid not null references public.labs(id),
  email text not null check (email = lower(trim(email)) and email like '%@%'),
  full_name text,
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  linked_at timestamptz,
  user_id uuid references auth.users(id) on delete set null
);
create index lab_invitations_pending_email_idx on public.lab_invitations(email) where linked_at is null;
alter table public.lab_invitations enable row level security;
create policy lab_invitations_select on public.lab_invitations for select
  using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Lab's own details
create table public.lab_settings (
  practice_id uuid primary key references public.practices(id),
  legal_name text check (legal_name is null or length(legal_name) <= 200),
  address text check (address is null or length(address) <= 300),
  registration_no text check (registration_no is null or length(registration_no) <= 60),  -- JAZMP
  responsible_person text check (responsible_person is null or length(responsible_person) <= 120),
  statement_place text check (statement_place is null or length(statement_place) <= 80),
  updated_at timestamptz not null default now()
);
alter table public.lab_settings enable row level security;
create policy lab_settings_select on public.lab_settings for select
  using (practice_id = public.current_practice_id());
create policy lab_settings_insert on public.lab_settings for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner'
              and public.current_practice_kind() = 'lab');
create policy lab_settings_update on public.lab_settings for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

-- The lab's list of materials (quick pick when recording an order's materials).
create table public.lab_materials (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),  -- the lab
  name text not null check (length(trim(name)) between 1 and 160),
  manufacturer text check (manufacturer is null or length(manufacturer) <= 120),
  ce_mark text check (ce_mark is null or length(ce_mark) <= 40),  -- e.g. "CE 0123"
  product_code text check (product_code is null or length(product_code) <= 120),  -- codeKey() of a scanned code
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index lab_materials_practice_idx on public.lab_materials(practice_id);
alter table public.lab_materials enable row level security;
create policy lab_materials_select on public.lab_materials for select
  using (practice_id = public.current_practice_id());
create policy lab_materials_insert on public.lab_materials for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_kind() = 'lab');
create policy lab_materials_update on public.lab_materials for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy lab_materials_delete on public.lab_materials for delete
  using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Orders
-- Teeth: FDI permanent 11–48 and milk 51–85.
create or replace function public.valid_lab_teeth(p_teeth text[])
returns boolean
language sql immutable
as $$
  select coalesce(bool_and(t ~ '^([1-4][1-8]|[5-8][1-5])$'), true) and coalesce(array_length(p_teeth, 1), 0) <= 32
  from unnest(p_teeth) t
$$;

create table public.lab_orders (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),       -- the practice (clinic)
  lab_id uuid not null references public.labs(id),
  lab_practice_id uuid references public.practices(id),            -- set on sending
  number text not null,                                            -- LN-2026-0001 per practice
  status text not null default 'draft' check (status in
    ('draft', 'sent', 'accepted', 'tryin', 'completed', 'received', 'fitted', 'cancelled')),
  -- What the lab sees about the patient (Gregor: initials, never the name).
  patient_initials text not null check (length(patient_initials) <= 12),
  patient_age integer check (patient_age is null or patient_age between 0 and 130),
  patient_sex text check (patient_sex in ('M', 'F')),
  -- The prescriber and the practice, as on the paper form (frozen on sending).
  prescriber_therapist_id uuid references public.therapists(id) on delete set null,
  prescriber_name text check (prescriber_name is null or length(prescriber_name) <= 160),
  clinic_name text check (clinic_name is null or length(clinic_name) <= 200),
  clinic_address text check (clinic_address is null or length(clinic_address) <= 300),
  -- The order.
  teeth text[] not null default '{}' check (public.valid_lab_teeth(teeth)),
  shade text check (shade is null or length(shade) <= 60),
  shape text check (shape in ('square', 'oval', 'triangle')),
  enclosures text[] not null default '{}' check (enclosures <@ array[
    'bite_registration', 'working_impression', 'antagonist_impression', 'study_model',
    'face_bow', 'photo', 'digital_scan']::text[]),
  payer text check (payer in ('insurance', 'self')),
  due_at timestamptz,
  note text check (note is null or length(note) <= 4000),
  -- The lab's.
  lab_work_order text check (lab_work_order is null or length(lab_work_order) <= 60),
  -- Lifecycle.
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  accepted_at timestamptz,
  completed_at timestamptz,
  received_at timestamptz,
  fitted_at timestamptz,
  cancelled_at timestamptz,
  unique (practice_id, number)
);
create index lab_orders_practice_idx on public.lab_orders(practice_id, created_at desc);
create index lab_orders_lab_idx on public.lab_orders(lab_practice_id, status) where lab_practice_id is not null;

create table public.lab_order_sequences (
  practice_id uuid not null references public.practices(id),
  year integer not null,
  last_number integer not null default 0,
  primary key (practice_id, year)
);
alter table public.lab_order_sequences enable row level security;
-- No policies: only create_lab_order() touches it.

-- Which side the signed-in user is on for an order: 'clinic', 'lab' (never a
-- draft) or null. SECURITY DEFINER so policies of the child tables and the
-- storage bucket can use it without re-evaluating lab_orders' own RLS.
create or replace function public.lab_order_side(p_order_id uuid)
returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select case
    when o.practice_id = public.current_practice_id() then 'clinic'
    when o.lab_practice_id = public.current_practice_id() and o.status <> 'draft' then 'lab'
  end
  from public.lab_orders o where o.id = p_order_id
$$;
revoke all on function public.lab_order_side(uuid) from public, anon;
grant execute on function public.lab_order_side(uuid) to authenticated;

-- Same, for a storage folder name (folder 1 = the order id); never casts a
-- name that isn't a uuid (other buckets' paths pass through these policies).
create or replace function public.lab_order_folder_side(p_folder text)
returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select case when p_folder ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then public.lab_order_side(p_folder::uuid) end
$$;
revoke all on function public.lab_order_folder_side(text) from public, anon;
grant execute on function public.lab_order_folder_side(text) to authenticated;

alter table public.lab_orders enable row level security;
create policy lab_orders_select on public.lab_orders for select
  using (practice_id = public.current_practice_id()
         or (lab_practice_id = public.current_practice_id() and status <> 'draft'));
-- Created only through create_lab_order(); edited directly only by the
-- practice while it is a draft (guard below); deleted only as a draft.
create policy lab_orders_update on public.lab_orders for update
  using (practice_id = public.current_practice_id() and status = 'draft')
  with check (practice_id = public.current_practice_id());
create policy lab_orders_delete on public.lab_orders for delete
  using (practice_id = public.current_practice_id() and status = 'draft');

create or replace function public.guard_lab_order()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('app.lab_order_action', true), '') = 'on' then
    if tg_op = 'UPDATE' then new.updated_at := now(); end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Nalog se ustvari s funkcijo create_lab_order.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Poslanega naloga ni mogoče izbrisati.' using errcode = '42501'; end if;
    return old;
  end if;
  if old.status <> 'draft' then
    raise exception 'Nalog je poslan in ga ni mogoče spreminjati — pošljite sporočilo.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status or new.number is distinct from old.number
     or new.practice_id is distinct from old.practice_id or new.lab_practice_id is distinct from old.lab_practice_id
     or new.lab_work_order is distinct from old.lab_work_order or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
     or new.sent_at is distinct from old.sent_at or new.accepted_at is distinct from old.accepted_at
     or new.completed_at is distinct from old.completed_at or new.received_at is distinct from old.received_at
     or new.fitted_at is distinct from old.fitted_at or new.cancelled_at is distinct from old.cancelled_at then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if new.lab_id is distinct from old.lab_id
     and not exists (select 1 from public.labs where id = new.lab_id and practice_id = old.practice_id and archived_at is null) then
    raise exception 'Laboratorija ni mogoče najti.' using errcode = '42501';
  end if;
  if new.prescriber_therapist_id is distinct from old.prescriber_therapist_id and new.prescriber_therapist_id is not null
     and not exists (select 1 from public.therapists where id = new.prescriber_therapist_id and practice_id = old.practice_id) then
    raise exception 'Terapevta ni mogoče najti.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger guard_lab_order_trigger
  before insert or update or delete on public.lab_orders
  for each row execute function public.guard_lab_order();

create trigger audit_lab_orders after insert or update or delete on public.lab_orders
  for each row execute function public.audit_row_change();

-- Which patient (practice only — the lab never reads this table).
create table public.lab_order_patients (
  order_id uuid primary key references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete restrict,
  fitted_visit_id uuid references public.visits(id) on delete set null,
  fitted_teeth text[] check (fitted_teeth is null or public.valid_lab_teeth(fitted_teeth)),
  fitted_by_name text
);
create index lab_order_patients_patient_idx on public.lab_order_patients(patient_id);
alter table public.lab_order_patients enable row level security;
create policy lab_order_patients_select on public.lab_order_patients for select
  using (practice_id = public.current_practice_id());
-- Written only by create_lab_order() / fit_lab_order().

create trigger audit_lab_order_patients after insert or update on public.lab_order_patients
  for each row execute function public.audit_row_change();

-- Order lines (the practice's, while a draft).
create table public.lab_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  quantity numeric(10,2) not null default 1 check (quantity > 0),
  code text check (code is null or length(code) <= 40),
  description text not null check (length(trim(description)) between 1 and 300),
  teeth text[] not null default '{}' check (public.valid_lab_teeth(teeth)),
  sort_order integer not null default 0
);
create index lab_order_items_order_idx on public.lab_order_items(order_id);
alter table public.lab_order_items enable row level security;
create policy lab_order_items_select on public.lab_order_items for select
  using (public.lab_order_side(order_id) is not null);
create policy lab_order_items_insert on public.lab_order_items for insert
  with check (public.lab_order_side(order_id) = 'clinic');
create policy lab_order_items_update on public.lab_order_items for update
  using (public.lab_order_side(order_id) = 'clinic')
  with check (public.lab_order_side(order_id) = 'clinic');
create policy lab_order_items_delete on public.lab_order_items for delete
  using (public.lab_order_side(order_id) = 'clinic');

-- Practice from the order; only while the order is a draft.
create or replace function public.prepare_lab_order_item()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
begin
  select * into v_order from public.lab_orders
   where id = case when tg_op = 'DELETE' then old.order_id else new.order_id end;
  if tg_op = 'DELETE' and v_order.id is null then return old; end if;  -- the order itself is being deleted
  if v_order.status is distinct from 'draft' then
    raise exception 'Nalog je poslan in ga ni mogoče spreminjati — pošljite sporočilo.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'UPDATE' and new.order_id is distinct from old.order_id then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  new.practice_id := v_order.practice_id;
  return new;
end;
$$;
create trigger prepare_lab_order_item_trigger
  before insert or update or delete on public.lab_order_items
  for each row execute function public.prepare_lab_order_item();

-- Timeline: status changes and messages, both sides. Written only by the
-- functions below.
create table public.lab_order_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  side text not null check (side in ('clinic', 'lab', 'system')),
  kind text not null check (kind in ('sent', 'accepted', 'due_changed', 'tryin', 'returned', 'completed',
                                     'received', 'fitted', 'cancelled', 'message', 'statement_rejected')),
  body text check (body is null or length(body) <= 4000),
  due_at timestamptz,
  author_name text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index lab_order_events_order_idx on public.lab_order_events(order_id, created_at);
alter table public.lab_order_events enable row level security;
create policy lab_order_events_select on public.lab_order_events for select
  using (public.lab_order_side(order_id) is not null);

-- Files (photos, X-rays without the DICOM header, scans, documents). Bucket
-- 'lab-orders', path <order id>/<file id>.<ext>. Statement PDFs live in
-- lab_statements, written by the Edge Function.
create table public.lab_order_files (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  side text not null check (side in ('clinic', 'lab')),
  kind text not null default 'document' check (kind in ('photo', 'xray', 'scan', 'document')),
  name text not null check (length(trim(name)) between 1 and 200),
  storage_path text not null unique,
  content_type text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  created_by uuid default auth.uid(),
  created_by_name text,
  created_at timestamptz not null default now()
);
create index lab_order_files_order_idx on public.lab_order_files(order_id);
alter table public.lab_order_files enable row level security;
create policy lab_order_files_select on public.lab_order_files for select
  using (public.lab_order_side(order_id) is not null);
create policy lab_order_files_insert on public.lab_order_files for insert
  with check (public.lab_order_side(order_id) is not null);
create policy lab_order_files_delete on public.lab_order_files for delete
  using (public.lab_order_side(order_id) = side);

create or replace function public.prepare_lab_order_file()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
  v_side text;
begin
  select * into v_order from public.lab_orders
   where id = case when tg_op = 'DELETE' then old.order_id else new.order_id end;
  if tg_op = 'DELETE' and v_order.id is null then return old; end if;
  v_side := public.lab_order_side(v_order.id);
  if v_order.status in ('completed', 'received', 'fitted', 'cancelled') then
    raise exception 'Nalog je zaključen.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if v_side is null then raise exception 'Naloga ni mogoče najti.' using errcode = '42501'; end if;
  if new.storage_path not like v_order.id::text || '/%' then
    raise exception 'Napačna pot datoteke.' using errcode = '42501';
  end if;
  new.practice_id := v_order.practice_id;
  new.side := v_side;
  new.created_by := auth.uid();
  new.created_by_name := public.current_user_display_name();
  new.created_at := now();
  return new;
end;
$$;
create trigger prepare_lab_order_file_trigger
  before insert or delete on public.lab_order_files
  for each row execute function public.prepare_lab_order_file();

-- Materials the lab used (LOT / CE) — the lab writes them while working.
create table public.lab_order_materials (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  lab_material_id uuid references public.lab_materials(id) on delete set null,
  name text not null check (length(trim(name)) between 1 and 160),
  manufacturer text check (manufacturer is null or length(manufacturer) <= 120),
  ce_mark text check (ce_mark is null or length(ce_mark) <= 40),
  lot text check (lot is null or length(lot) <= 60),
  expiry date,
  quantity text check (quantity is null or length(quantity) <= 40),
  raw_code text check (raw_code is null or length(raw_code) <= 500),
  sort_order integer not null default 0,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index lab_order_materials_order_idx on public.lab_order_materials(order_id);
create index lab_order_materials_lot_idx on public.lab_order_materials(practice_id, lower(lot));
alter table public.lab_order_materials enable row level security;
create policy lab_order_materials_select on public.lab_order_materials for select
  using (public.lab_order_side(order_id) is not null);
create policy lab_order_materials_insert on public.lab_order_materials for insert
  with check (public.lab_order_side(order_id) = 'lab');
create policy lab_order_materials_update on public.lab_order_materials for update
  using (public.lab_order_side(order_id) = 'lab')
  with check (public.lab_order_side(order_id) = 'lab');
create policy lab_order_materials_delete on public.lab_order_materials for delete
  using (public.lab_order_side(order_id) = 'lab');

create or replace function public.prepare_lab_order_material()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
begin
  select * into v_order from public.lab_orders
   where id = case when tg_op = 'DELETE' then old.order_id else new.order_id end;
  if tg_op = 'DELETE' and v_order.id is null then return old; end if;
  if v_order.status not in ('accepted', 'tryin') then
    raise exception 'Materiale lahko laboratorij vpisuje le, dokler je nalog v delu.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'UPDATE' and new.order_id is distinct from old.order_id then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if new.lab_material_id is not null
     and not exists (select 1 from public.lab_materials where id = new.lab_material_id and practice_id = v_order.lab_practice_id) then
    raise exception 'Materiala ni mogoče najti.' using errcode = '42501';
  end if;
  new.practice_id := v_order.practice_id;
  if tg_op = 'INSERT' then
    new.created_by_name := public.current_user_display_name();
    new.created_at := now();
  end if;
  return new;
end;
$$;
create trigger prepare_lab_order_material_trigger
  before insert or update or delete on public.lab_order_materials
  for each row execute function public.prepare_lab_order_material();

-- The statement (MDR Annex XIII) — prepared and checked by the lab-statement
-- Edge Function only; no browser writes. A signed one is locked.
create table public.lab_statements (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.lab_orders(id) on delete restrict,
  practice_id uuid not null references public.practices(id),
  lab_practice_id uuid not null references public.practices(id),
  unsigned_path text not null,
  signed_path text,
  signer_name text,
  signer_subject text,
  issuer_name text,
  cert_serial text,
  signed_at timestamptz,
  qualified boolean,
  verified_at timestamptz,
  uploaded_by_name text,
  created_at timestamptz not null default now()
);
create index lab_statements_order_idx on public.lab_statements(order_id, created_at desc);
alter table public.lab_statements enable row level security;
create policy lab_statements_select on public.lab_statements for select
  using (public.lab_order_side(order_id) is not null);

create or replace function public.guard_lab_statement()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if old.verified_at is not null then raise exception 'Podpisane izjave ni mogoče izbrisati.' using errcode = '42501'; end if;
    return old;
  end if;
  if old.verified_at is not null then
    raise exception 'Podpisane izjave ni mogoče spreminjati.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger guard_lab_statement_trigger
  before update or delete on public.lab_statements
  for each row execute function public.guard_lab_statement();

-- ---------------------------------------------------------------- Storage
insert into storage.buckets (id, name, public, file_size_limit)
values ('lab-orders', 'lab-orders', false, 52428800)
on conflict (id) do nothing;

-- Folder 1 = the order. Statement PDFs (folder <order>/statements/) are
-- written by the Edge Function only.
create policy lab_orders_objects_select on storage.objects for select to authenticated
  using (bucket_id = 'lab-orders' and public.lab_order_folder_side((storage.foldername(name))[1]) is not null);
create policy lab_orders_objects_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'lab-orders'
    and coalesce((storage.foldername(name))[2], '') <> 'statements'
    and public.lab_order_folder_side((storage.foldername(name))[1]) is not null
  );
-- Only an orphan (a failed upload) or a file row deleted first.
create policy lab_orders_objects_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'lab-orders'
    and coalesce((storage.foldername(name))[2], '') <> 'statements'
    and public.lab_order_folder_side((storage.foldername(name))[1]) is not null
    and not exists (select 1 from public.lab_order_files f where f.storage_path = storage.objects.name)
  );

-- ---------------------------------------------------------------- Functions
-- Event helper (inside the functions below only).
create or replace function public._lab_order_event(p_order public.lab_orders, p_side text, p_kind text, p_body text, p_due timestamptz)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  insert into public.lab_order_events (order_id, practice_id, side, kind, body, due_at, author_name)
  values (p_order.id, p_order.practice_id, p_side, p_kind, nullif(trim(p_body), ''), p_due,
          case when p_side = 'system' then null else public.current_user_display_name() end)
$$;
revoke all on function public._lab_order_event(public.lab_orders, text, text, text, timestamptz) from public, anon, authenticated;

-- A new draft for a patient of the caller's practice. Initials, age and sex
-- come from the patient; the practice's name and address from the default
-- issuer; the prescriber from the patient's therapist (all editable).
create or replace function public.create_lab_order(p_patient_id uuid, p_lab_id uuid)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid := public.current_practice_id();
  v_patient public.patients%rowtype;
  v_issuer public.issuers%rowtype;
  v_therapist public.therapists%rowtype;
  v_year integer := extract(year from (now() at time zone 'Europe/Ljubljana'))::int;
  v_seq integer;
  v_id uuid;
begin
  if v_practice is null or public.current_practice_kind() <> 'clinic' then
    raise exception 'Ni dovoljeno.' using errcode = '42501';
  end if;
  select * into v_patient from public.patients where id = p_patient_id and practice_id = v_practice;
  if v_patient.id is null then raise exception 'Pacienta ni mogoče najti.' using errcode = '42501'; end if;
  if not exists (select 1 from public.labs where id = p_lab_id and practice_id = v_practice and archived_at is null) then
    raise exception 'Laboratorija ni mogoče najti.' using errcode = '42501';
  end if;
  select * into v_issuer from public.issuers where practice_id = v_practice and is_default;
  select * into v_therapist from public.therapists
   where id = v_patient.assigned_therapist_id and practice_id = v_practice and archived_at is null;

  insert into public.lab_order_sequences (practice_id, year, last_number) values (v_practice, v_year, 1)
  on conflict (practice_id, year) do update set last_number = public.lab_order_sequences.last_number + 1
  returning last_number into v_seq;

  perform set_config('app.lab_order_action', 'on', true);
  insert into public.lab_orders (
    practice_id, lab_id, number, patient_initials, patient_age, patient_sex,
    prescriber_therapist_id, prescriber_name, clinic_name, clinic_address, created_by_name
  ) values (
    v_practice, p_lab_id, 'LN-' || v_year || '-' || lpad(v_seq::text, 4, '0'),
    upper(left(trim(v_patient.first_name), 1)) || '. ' || upper(left(trim(v_patient.last_name), 1)) || '.',
    case when v_patient.dob is not null then extract(year from age(current_date, v_patient.dob))::int end,
    v_patient.sex,
    v_therapist.id,
    case when v_therapist.id is not null then trim(v_therapist.name || coalesce(', ' || nullif(trim(v_therapist.title), ''), '')) end,
    coalesce(nullif(trim(v_issuer.legal_name), ''), (select name from public.practices where id = v_practice)),
    nullif(trim(concat_ws(', ', nullif(trim(v_issuer.address), ''),
                          nullif(trim(concat_ws(' ', v_issuer.postal_code, v_issuer.city)), ''))), ''),
    public.current_user_display_name()
  ) returning id into v_id;
  insert into public.lab_order_patients (order_id, practice_id, patient_id) values (v_id, v_practice, p_patient_id);
  perform set_config('app.lab_order_action', 'off', true);
  return v_id;
end;
$$;
revoke all on function public.create_lab_order(uuid, uuid) from public, anon;
grant execute on function public.create_lab_order(uuid, uuid) to authenticated;

-- One state change with its event. p_from = allowed current statuses.
create or replace function public._lab_order_step(
  p_order_id uuid, p_side text, p_from text[], p_to text, p_kind text, p_body text, p_due timestamptz
) returns public.lab_orders
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
begin
  select * into v_order from public.lab_orders where id = p_order_id for update;
  if v_order.id is null or public.lab_order_side(p_order_id) is distinct from p_side then
    raise exception 'Naloga ni mogoče najti.' using errcode = '42501';
  end if;
  if not (v_order.status = any(p_from)) then
    raise exception 'Tega pri nalogu v tem stanju ni mogoče narediti.' using errcode = '42501';
  end if;
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set
    status = coalesce(p_to, status),
    due_at = coalesce(p_due, due_at),
    accepted_at = case when p_to = 'accepted' and accepted_at is null then now() else accepted_at end,
    received_at = case when p_to = 'received' then now() else received_at end,
    cancelled_at = case when p_to = 'cancelled' then now() else cancelled_at end
  where id = p_order_id
  returning * into v_order;
  perform set_config('app.lab_order_action', 'off', true);
  perform public._lab_order_event(v_order, p_side, p_kind, p_body, p_due);
  return v_order;
end;
$$;
revoke all on function public._lab_order_step(uuid, text, text[], text, text, text, timestamptz) from public, anon, authenticated;

-- Practice: send a draft. Needs a connected lab, at least one line and a due date.
create or replace function public.send_lab_order(p_order_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
  v_lab_practice uuid;
begin
  select * into v_order from public.lab_orders where id = p_order_id for update;
  if v_order.id is null or public.lab_order_side(p_order_id) is distinct from 'clinic' then
    raise exception 'Naloga ni mogoče najti.' using errcode = '42501';
  end if;
  if v_order.status <> 'draft' then raise exception 'Nalog je že poslan.' using errcode = '42501'; end if;
  select lab_practice_id into v_lab_practice from public.labs where id = v_order.lab_id and archived_at is null;
  if v_lab_practice is null then
    raise exception 'Laboratorij še nima računa v aplikaciji — povabite ga ali nalog natisnite.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.lab_order_items where order_id = p_order_id) then
    raise exception 'Vpišite vsaj eno delo.' using errcode = 'P0001';
  end if;
  if v_order.due_at is null then raise exception 'Vpišite rok.' using errcode = 'P0001'; end if;
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set status = 'sent', sent_at = now(), lab_practice_id = v_lab_practice
   where id = p_order_id returning * into v_order;
  perform set_config('app.lab_order_action', 'off', true);
  perform public._lab_order_event(v_order, 'clinic', 'sent', null, v_order.due_at);
end;
$$;
revoke all on function public.send_lab_order(uuid) from public, anon;
grant execute on function public.send_lab_order(uuid) to authenticated;

-- Lab: accept (optionally with another due date — the practice sees it).
create or replace function public.accept_lab_order(p_order_id uuid, p_due_at timestamptz, p_note text)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  select public._lab_order_step(p_order_id, 'lab', array['sent'], 'accepted', 'accepted', p_note, p_due_at);
$$;
revoke all on function public.accept_lab_order(uuid, timestamptz, text) from public, anon;
grant execute on function public.accept_lab_order(uuid, timestamptz, text) to authenticated;

-- Lab: its own work order number (while working).
create or replace function public.set_lab_work_order(p_order_id uuid, p_work_order text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.lab_order_side(p_order_id) is distinct from 'lab' then
    raise exception 'Naloga ni mogoče najti.' using errcode = '42501';
  end if;
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set lab_work_order = left(nullif(trim(p_work_order), ''), 60)
   where id = p_order_id and status in ('sent', 'accepted', 'tryin');
  if not found then raise exception 'Nalog je zaključen.' using errcode = '42501'; end if;
  perform set_config('app.lab_order_action', 'off', true);
end;
$$;
revoke all on function public.set_lab_work_order(uuid, text) from public, anon;
grant execute on function public.set_lab_work_order(uuid, text) to authenticated;

-- Lab → practice for a try-in; practice → lab again with a note / new date.
create or replace function public.lab_order_to_tryin(p_order_id uuid, p_note text)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  select public._lab_order_step(p_order_id, 'lab', array['accepted'], 'tryin', 'tryin', p_note, null);
$$;
revoke all on function public.lab_order_to_tryin(uuid, text) from public, anon;
grant execute on function public.lab_order_to_tryin(uuid, text) to authenticated;

create or replace function public.lab_order_return(p_order_id uuid, p_note text, p_due_at timestamptz)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  select public._lab_order_step(p_order_id, 'clinic', array['tryin'], 'accepted', 'returned', p_note, p_due_at);
$$;
revoke all on function public.lab_order_return(uuid, text, timestamptz) from public, anon;
grant execute on function public.lab_order_return(uuid, text, timestamptz) to authenticated;

-- Practice: a new due date while the lab works (the lab sees it as an event).
create or replace function public.change_lab_order_due(p_order_id uuid, p_due_at timestamptz, p_note text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_side text := public.lab_order_side(p_order_id);
begin
  if v_side is null then raise exception 'Naloga ni mogoče najti.' using errcode = '42501'; end if;
  if p_due_at is null then raise exception 'Vpišite rok.' using errcode = 'P0001'; end if;
  perform public._lab_order_step(p_order_id, v_side, array['sent', 'accepted', 'tryin'], null, 'due_changed', p_note, p_due_at);
end;
$$;
revoke all on function public.change_lab_order_due(uuid, timestamptz, text) from public, anon;
grant execute on function public.change_lab_order_due(uuid, timestamptz, text) to authenticated;

-- Practice: the finished work arrived (scan of the box label or a button).
create or replace function public.receive_lab_order(p_order_id uuid)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  select public._lab_order_step(p_order_id, 'clinic', array['completed'], 'received', 'received', null, null);
$$;
revoke all on function public.receive_lab_order(uuid) from public, anon;
grant execute on function public.receive_lab_order(uuid) to authenticated;

-- Practice: fitted on the patient in a visit (MDR record on the patient).
create or replace function public.fit_lab_order(p_order_id uuid, p_visit_id uuid, p_teeth text[])
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_link public.lab_order_patients%rowtype;
begin
  select * into v_link from public.lab_order_patients where order_id = p_order_id;
  if v_link.order_id is null or v_link.practice_id <> public.current_practice_id() then
    raise exception 'Naloga ni mogoče najti.' using errcode = '42501';
  end if;
  if p_visit_id is not null and not exists (
    select 1 from public.visits where id = p_visit_id and patient_id = v_link.patient_id
  ) then
    raise exception 'Obiska ni mogoče najti.' using errcode = '42501';
  end if;
  if not public.valid_lab_teeth(coalesce(p_teeth, '{}')) then
    raise exception 'Napačni zobje.' using errcode = 'P0001';
  end if;
  perform public._lab_order_step(p_order_id, 'clinic', array['completed', 'received'], 'fitted', 'fitted', null, null);
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set fitted_at = now() where id = p_order_id;
  perform set_config('app.lab_order_action', 'off', true);
  update public.lab_order_patients
     set fitted_visit_id = p_visit_id, fitted_teeth = coalesce(p_teeth, '{}'),
         fitted_by_name = public.current_user_display_name()
   where order_id = p_order_id;
end;
$$;
revoke all on function public.fit_lab_order(uuid, uuid, text[]) from public, anon;
grant execute on function public.fit_lab_order(uuid, uuid, text[]) to authenticated;

-- Practice: cancel before the lab finished (the lab sees why).
create or replace function public.cancel_lab_order(p_order_id uuid, p_reason text)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  select public._lab_order_step(p_order_id, 'clinic', array['sent', 'accepted', 'tryin'], 'cancelled', 'cancelled', p_reason, null);
$$;
revoke all on function public.cancel_lab_order(uuid, text) from public, anon;
grant execute on function public.cancel_lab_order(uuid, text) to authenticated;

-- Either side: a message (not on a draft — the lab can't see it yet).
create or replace function public.add_lab_order_message(p_order_id uuid, p_body text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
  v_side text := public.lab_order_side(p_order_id);
begin
  if v_side is null then raise exception 'Naloga ni mogoče najti.' using errcode = '42501'; end if;
  if nullif(trim(p_body), '') is null then raise exception 'Sporočilo je prazno.' using errcode = 'P0001'; end if;
  select * into v_order from public.lab_orders where id = p_order_id;
  if v_order.status = 'draft' then raise exception 'Nalog še ni poslan.' using errcode = 'P0001'; end if;
  perform public._lab_order_event(v_order, v_side, 'message', left(p_body, 4000), null);
end;
$$;
revoke all on function public.add_lab_order_message(uuid, text) from public, anon;
grant execute on function public.add_lab_order_message(uuid, text) to authenticated;

-- lab-statement Edge Function (service role): a verified signed statement
-- completes the order.
create or replace function public.complete_lab_order(p_order_id uuid, p_statement_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
begin
  select * into v_order from public.lab_orders where id = p_order_id for update;
  if v_order.status not in ('accepted', 'tryin') then
    raise exception 'Nalog ni v delu.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.lab_statements
                  where id = p_statement_id and order_id = p_order_id and verified_at is not null) then
    raise exception 'Izjava ni podpisana.' using errcode = 'P0001';
  end if;
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set status = 'completed', completed_at = now() where id = p_order_id returning * into v_order;
  perform set_config('app.lab_order_action', 'off', true);
  perform public._lab_order_event(v_order, 'lab', 'completed', null, null);
end;
$$;
revoke all on function public.complete_lab_order(uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_lab_order(uuid, uuid) to service_role;

-- lab-invite Edge Function (service role): link a lab row to an existing lab tenant.
create or replace function public.link_lab(p_lab_id uuid, p_lab_practice_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not exists (select 1 from public.practices where id = p_lab_practice_id and kind = 'lab') then
    raise exception 'To ni laboratorij.' using errcode = 'P0001';
  end if;
  perform set_config('app.lab_link', 'on', true);
  update public.labs set lab_practice_id = p_lab_practice_id, invited_at = coalesce(invited_at, now()) where id = p_lab_id;
  perform set_config('app.lab_link', 'off', true);
end;
$$;
revoke all on function public.link_lab(uuid, uuid) from public, anon, authenticated;
grant execute on function public.link_lab(uuid, uuid) to service_role;

-- ---------------------------------------------------------------- Signup
-- 036's version, plus: a pending LAB invitation creates a lab tenant (kind
-- 'lab', no price-list categories / aftercare topics), fills its details from
-- the practice's lab row and links that row to it.
create or replace function public.handle_new_user_practice()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  new_practice_id uuid;
  practice_name text;
  inv public.practice_invitations;
  lab_inv public.lab_invitations;
  v_lab public.labs;
begin
  select * into inv from public.practice_invitations
  where email = lower(trim(new.email)) and linked_at is null
  order by created_at desc
  limit 1;
  if inv.id is not null then
    insert into practice_members (practice_id, user_id, role) values (inv.practice_id, new.id, inv.role)
      on conflict do nothing;
    update public.practice_invitations set linked_at = now(), user_id = new.id where id = inv.id;
    if nullif(trim(inv.full_name), '') is not null then
      insert into public.user_profiles (user_id, practice_id, full_name)
      values (new.id, inv.practice_id, trim(inv.full_name))
      on conflict (user_id) do nothing;
    end if;
    return new;
  end if;

  select * into lab_inv from public.lab_invitations
  where email = lower(trim(new.email)) and linked_at is null
  order by created_at desc
  limit 1;
  if lab_inv.id is not null then
    select * into v_lab from public.labs where id = lab_inv.lab_id;
    insert into practices (name, kind) values (left(coalesce(nullif(trim(v_lab.name), ''), 'Laboratorij'), 200), 'lab')
      returning id into new_practice_id;
    insert into practice_members (practice_id, user_id, role) values (new_practice_id, new.id, 'owner');
    insert into public.lab_settings (practice_id, legal_name, address, registration_no)
    values (new_practice_id, v_lab.name, v_lab.address, v_lab.registration_no);
    if nullif(trim(lab_inv.full_name), '') is not null then
      insert into public.user_profiles (user_id, practice_id, full_name)
      values (new.id, new_practice_id, trim(lab_inv.full_name))
      on conflict (user_id) do nothing;
    end if;
    perform set_config('app.lab_link', 'on', true);
    update public.labs set lab_practice_id = new_practice_id where id = lab_inv.lab_id and lab_practice_id is null;
    perform set_config('app.lab_link', 'off', true);
    update public.lab_invitations set linked_at = now(), user_id = new.id where id = lab_inv.id;
    return new;
  end if;

  practice_name := coalesce(nullif(trim(new.raw_user_meta_data->>'practice_name'), ''), 'New practice');
  practice_name := left(practice_name, 200);
  insert into practices (name) values (practice_name) returning id into new_practice_id;
  insert into practice_members (practice_id, user_id, role) values (new_practice_id, new.id, 'owner');
  perform public.seed_default_service_categories(new_practice_id);
  perform public.seed_default_aftercare_topics(new_practice_id);
  return new;
end;
$$;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/091_lab_order_reads.sql (lab order
-- conversation in the app: read state, unread counts, live timeline).
-- ---------------------------------------------------------------------------
create table public.lab_order_reads (
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),  -- the reader (practice or lab)
  read_at timestamptz not null default now(),
  primary key (order_id, practice_id)
);
alter table public.lab_order_reads enable row level security;
create policy lab_order_reads_select on public.lab_order_reads for select
  using (practice_id = public.current_practice_id());
create policy lab_order_reads_insert on public.lab_order_reads for insert
  with check (practice_id = public.current_practice_id() and public.lab_order_side(order_id) is not null);
create policy lab_order_reads_update on public.lab_order_reads for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id() and public.lab_order_side(order_id) is not null);

-- Marks an order read by the caller's side (now).
create or replace function public.mark_lab_order_read(p_order_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.lab_order_side(p_order_id) is null then
    raise exception 'Naloga ni mogoče najti.' using errcode = '42501';
  end if;
  insert into public.lab_order_reads (order_id, practice_id, read_at)
  values (p_order_id, public.current_practice_id(), now())
  on conflict (order_id, practice_id) do update set read_at = excluded.read_at;
end;
$$;
revoke all on function public.mark_lab_order_read(uuid) from public, anon;
grant execute on function public.mark_lab_order_read(uuid) to authenticated;

-- Unread events from the OTHER side per order the caller can see (RLS of the
-- caller applies: security invoker).
create or replace function public.lab_orders_unread()
returns table (order_id uuid, unread integer)
language sql stable security invoker set search_path = public, pg_temp
as $$
  select e.order_id, count(*)::int
    from public.lab_order_events e
    left join public.lab_order_reads r
      on r.order_id = e.order_id and r.practice_id = public.current_practice_id()
   where e.side in ('clinic', 'lab')
     and e.side is distinct from public.lab_order_side(e.order_id)
     and e.created_at > coalesce(r.read_at, '-infinity'::timestamptz)
   group by e.order_id
$$;
revoke all on function public.lab_orders_unread() from public, anon;
grant execute on function public.lab_orders_unread() to authenticated;

-- Live timeline (RLS still decides who receives what).
alter publication supabase_realtime add table public.lab_order_events;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/092_lab_order_approve.sql (approve the
-- work at the try-in; unread = messages only).
-- ---------------------------------------------------------------------------
alter table public.lab_orders add column if not exists approved_at timestamptz;

alter table public.lab_order_events drop constraint if exists lab_order_events_kind_check;
alter table public.lab_order_events add constraint lab_order_events_kind_check check (kind in
  ('sent', 'accepted', 'due_changed', 'tryin', 'returned', 'approved', 'completed',
   'received', 'fitted', 'cancelled', 'message', 'statement_rejected'));

-- 090's guard, plus approved_at (set only by approve_lab_order()).
create or replace function public.guard_lab_order()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('app.lab_order_action', true), '') = 'on' then
    if tg_op = 'UPDATE' then new.updated_at := now(); end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Nalog se ustvari s funkcijo create_lab_order.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Poslanega naloga ni mogoče izbrisati.' using errcode = '42501'; end if;
    return old;
  end if;
  if old.status <> 'draft' then
    raise exception 'Nalog je poslan in ga ni mogoče spreminjati — pošljite sporočilo.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status or new.number is distinct from old.number
     or new.practice_id is distinct from old.practice_id or new.lab_practice_id is distinct from old.lab_practice_id
     or new.lab_work_order is distinct from old.lab_work_order or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
     or new.sent_at is distinct from old.sent_at or new.accepted_at is distinct from old.accepted_at
     or new.approved_at is distinct from old.approved_at
     or new.completed_at is distinct from old.completed_at or new.received_at is distinct from old.received_at
     or new.fitted_at is distinct from old.fitted_at or new.cancelled_at is distinct from old.cancelled_at then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if new.lab_id is distinct from old.lab_id
     and not exists (select 1 from public.labs where id = new.lab_id and practice_id = old.practice_id and archived_at is null) then
    raise exception 'Laboratorija ni mogoče najti.' using errcode = '42501';
  end if;
  if new.prescriber_therapist_id is distinct from old.prescriber_therapist_id and new.prescriber_therapist_id is not null
     and not exists (select 1 from public.therapists where id = new.prescriber_therapist_id and practice_id = old.practice_id) then
    raise exception 'Terapevta ni mogoče najti.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

-- Practice: the work on try-in fits. Back to the lab (to sign the statement),
-- marked approved; the work stays at the practice.
create or replace function public.approve_lab_order(p_order_id uuid, p_note text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform public._lab_order_step(p_order_id, 'clinic', array['tryin'], 'accepted', 'approved', p_note, null);
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set approved_at = now() where id = p_order_id;
  perform set_config('app.lab_order_action', 'off', true);
end;
$$;
revoke all on function public.approve_lab_order(uuid, text) from public, anon;
grant execute on function public.approve_lab_order(uuid, text) to authenticated;

-- Sent back for corrections after all: no longer approved.
create or replace function public.lab_order_return(p_order_id uuid, p_note text, p_due_at timestamptz)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform public._lab_order_step(p_order_id, 'clinic', array['tryin'], 'accepted', 'returned', p_note, p_due_at);
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set approved_at = null where id = p_order_id;
  perform set_config('app.lab_order_action', 'off', true);
end;
$$;

-- Unread = messages from the other side after the caller last read the order.
create or replace function public.lab_orders_unread()
returns table (order_id uuid, unread integer)
language sql stable security invoker set search_path = public, pg_temp
as $$
  select e.order_id, count(*)::int
    from public.lab_order_events e
    left join public.lab_order_reads r
      on r.order_id = e.order_id and r.practice_id = public.current_practice_id()
   where e.kind = 'message'
     and e.side in ('clinic', 'lab')
     and e.side is distinct from public.lab_order_side(e.order_id)
     and e.created_at > coalesce(r.read_at, '-infinity'::timestamptz)
   group by e.order_id
$$;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/093_lab_statement_email.sql (the signed
-- lab statement emailed to the patient).
-- ---------------------------------------------------------------------------
alter table public.email_log drop constraint if exists email_log_email_type_check;
alter table public.email_log add constraint email_log_email_type_check check (email_type in (
  'appointment_confirmation', 'appointment_reminder', 'appointment_cancelled', 'appointment_rescheduled',
  'post_visit', 'recall', 'health_questionnaire', 'invoice', 'aftercare', 'marketing_consent', 'patient_consent',
  'treatment_plan', 'patient_message', 'lab_statement'
));

-- ---------------------------------------------------------------- 094
-- Signing the statement for a custom-made device IN THE APP (Gregor,
-- 2026-12-21): no download / Acrobat / upload. The lab clicks "Podpiši s
-- potrdilom"; the browser opens the Windows program "Podpis izjav"
-- (podpis-izjav:// link with a one-time token), which signs with the
-- certificate in the Windows store. The server prepares the PDF and builds the
-- signature (CMS) around the program's RSA signature — lab-statement
-- (sign_request) and lab-sign (the program's calls, token only).
--
-- One row per attempt. Written only by the Edge Functions (service role);
-- the lab's browser reads it to show progress.


create table public.lab_sign_requests (
  id uuid primary key default gen_random_uuid(),
  statement_id uuid not null references public.lab_statements(id) on delete cascade,
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  lab_practice_id uuid not null references public.practices(id),
  token_hash text not null,               -- SHA-256 (hex) of the one-time token
  created_by uuid,
  created_by_name text,
  status text not null default 'waiting'
    check (status in ('waiting', 'opened', 'prepared', 'signed', 'failed', 'cancelled')),
  message text,                           -- why it failed / was cancelled
  prepared_path text,                     -- the PDF with the signature placeholder
  byte_range integer[],                   -- its /ByteRange
  signed_attrs text,                      -- base64 DER of the CMS signed attributes
  cert_chain text[],                      -- base64 DER, signer first
  signer_name text,
  expires_at timestamptz not null default now() + interval '15 minutes',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index lab_sign_requests_statement_idx on public.lab_sign_requests(statement_id, created_at desc);
alter table public.lab_sign_requests enable row level security;

-- Only the lab sees its signing attempts; no browser writes.
create policy lab_sign_requests_select on public.lab_sign_requests for select
  using (public.lab_order_side(order_id) = 'lab');

-- signed_in_app: the statement was signed through "Podpis izjav", not uploaded.
alter table public.lab_statements add column if not exists signed_in_app boolean not null default false;

-- ---------------------------------------------------------------- 096
-- Google Calendar sync (roadmap item 5, Gregor 2026-12-22): every team member
-- can see their own appointments in a Google calendar. One calendar per
-- person, made by the practice in Google Calendar and shared with this app's
-- Google service account ("Make changes to events") and with the person. The
-- app's calendar stays the master: app → Google only; an entry shows only the
-- patient's INITIALS and the time (no service, phone or notes).
--
-- - therapists.google_calendar_id: that calendar's ID, set through the
--   google-calendar-sync function ("connect" checks the service account can
--   write to it first); google_calendar_error / _checked_at: the last result.
-- - appointment_google_events: which Google event belongs to which
--   appointment. No foreign key to appointments on purpose — the row must
--   outlive a deleted appointment so its event can still be removed.
-- - A trigger on appointments calls google-calendar-sync (pg_net) when the
--   time, therapist, status or patient changes, only in practices that use
--   the sync. A cron job retries failed ones every 15 minutes.


alter table public.therapists
  add column if not exists google_calendar_id text
    check (google_calendar_id is null or length(google_calendar_id) between 5 and 255),
  add column if not exists google_calendar_error text,
  add column if not exists google_calendar_checked_at timestamptz;

create table public.appointment_google_events (
  appointment_id uuid primary key,
  practice_id uuid not null references public.practices(id),
  therapist_id uuid,
  calendar_id text not null,
  event_id text not null,
  status text not null default 'ok' check (status in ('ok', 'error')),
  last_error text,
  attempts integer not null default 0,
  updated_at timestamptz not null default now()
);
create index appointment_google_events_practice_idx on public.appointment_google_events(practice_id);
create index appointment_google_events_errors_idx on public.appointment_google_events(status) where status = 'error';
alter table public.appointment_google_events enable row level security;
create policy appointment_google_events_select on public.appointment_google_events for select
  using (practice_id = public.current_practice_id());
-- No write policies: only the google-calendar-sync function (service role) writes.

create or replace function public.google_calendar_sync_appointment()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_row public.appointments;
  v_key text;
begin
  v_row := case when tg_op = 'DELETE' then old else new end;
  if tg_op = 'UPDATE'
     and new.starts_at is not distinct from old.starts_at
     and new.ends_at is not distinct from old.ends_at
     and new.therapist_id is not distinct from old.therapist_id
     and new.status is not distinct from old.status
     and new.patient_id is not distinct from old.patient_id then
    return null;
  end if;
  -- Only practices that use the sync (or appointments that already have an event).
  if not exists (
       select 1 from public.therapists
        where practice_id = v_row.practice_id and google_calendar_id is not null
     ) and not exists (
       select 1 from public.appointment_google_events where appointment_id = v_row.id
     ) then
    return null;
  end if;
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'edge_function_service_role_key';
  if v_key is not null then
    perform net.http_post(
      url := public.edge_function_url('google-calendar-sync'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
      body := jsonb_build_object('action', 'sync', 'appointmentId', v_row.id)
    );
  end if;
  return null;
end;
$$;
revoke all on function public.google_calendar_sync_appointment() from public, anon, authenticated;
create trigger google_calendar_sync_appointment_trigger
  after insert or update or delete on public.appointments
  for each row execute function public.google_calendar_sync_appointment();

select cron.schedule(
  'google-calendar-retry',
  '*/15 * * * *',
  $$
  select net.http_post(
    url := public.edge_function_url('google-calendar-sync'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := '{"action":"retry"}'::jsonb
  )
  where exists (select 1 from public.appointment_google_events where status = 'error' and attempts < 10);
  $$
);

-- ---------------------------------------------------------------- 097
-- Reports (roadmap items 11 + 12, Gregor 2026-12-22): accounting export,
-- dentist commissions and a KPI overview on the new "Poročila" page (owners).
--
-- - invoices.therapist_id ("Izvajalec"): which team member the invoice's work
--   counts for. Internal only — not printed, not part of the invoice's legal
--   content — so it may still be corrected after issue (guard_invoice now
--   leaves it out of the "issued = frozen" comparison). Filled in on insert
--   from the appointment's therapist, else the patient's chosen therapist;
--   existing invoices are filled the same way.
-- - therapist_commissions: each team member's commission rate (% of the net
--   value of SERVICES, articles for sale excluded). Owners only — read too.


alter table public.invoices
  add column if not exists therapist_id uuid references public.therapists(id) on delete set null;
create index if not exists invoices_therapist_idx on public.invoices(therapist_id);

-- Issued invoices stay frozen except paid_at / cancelled_at and the internal
-- therapist_id (same function as before, one more key left out).
create or replace function public.guard_invoice()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
    return old;
  end if;

  if public.invoice_issuing_in_progress() then return new; end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' or new.kind <> 'invoice' or new.original_invoice_id is not null
       or new.number is not null or new.sequence_number is not null or new.issued_at is not null
       or new.paid_at is not null or new.cancelled_at is not null then
      raise exception 'invoice_must_start_as_draft';
    end if;
    return new;
  end if;

  -- UPDATE
  if old.status = 'issued' then
    if (to_jsonb(new) - 'paid_at' - 'cancelled_at' - 'therapist_id')
       is distinct from (to_jsonb(old) - 'paid_at' - 'cancelled_at' - 'therapist_id') then
      raise exception 'invoice_issued_immutable';
    end if;
    if old.cancelled_at is not null and new.cancelled_at is distinct from old.cancelled_at then
      raise exception 'invoice_issued_immutable';
    end if;
    if old.cancelled_at is null and new.cancelled_at is not null then
      raise exception 'use_cancel_invoice';
    end if;
    return new;
  end if;

  -- A draft stays a draft with no number until issue_invoice() runs.
  if new.status <> 'draft' or new.kind is distinct from old.kind
     or new.original_invoice_id is distinct from old.original_invoice_id
     or new.number is not null or new.sequence_number is not null or new.issued_at is not null
     or new.paid_at is not null or new.cancelled_at is not null then
    raise exception 'use_issue_invoice';
  end if;
  return new;
end;
$$;

-- Default and integrity: the therapist must belong to the invoice's practice;
-- empty on insert → the appointment's therapist, else the patient's, else the
-- original invoice's (a credit note).
create or replace function public.prepare_invoice_therapist()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' and new.therapist_id is null then
    if new.appointment_id is not null then
      select therapist_id into new.therapist_id from public.appointments where id = new.appointment_id;
    end if;
    if new.therapist_id is null and new.original_invoice_id is not null then
      select therapist_id into new.therapist_id from public.invoices where id = new.original_invoice_id;
    end if;
    if new.therapist_id is null and new.patient_id is not null then
      select assigned_therapist_id into new.therapist_id from public.patients where id = new.patient_id;
    end if;
  end if;
  if new.therapist_id is not null and not exists (
    select 1 from public.therapists where id = new.therapist_id and practice_id = new.practice_id
  ) then
    if tg_op = 'INSERT' then
      new.therapist_id := null; -- a default that doesn't fit is simply left empty
    else
      raise exception 'Izvajalec ne pripada tej ordinaciji.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
-- BEFORE triggers run in name order: "zz_" runs after set_invoice_practice_id
-- has stamped practice_id (and before zzz_invoice_anonymous_buyer).
create trigger zz_prepare_invoice_therapist
  before insert or update of therapist_id on public.invoices
  for each row execute function public.prepare_invoice_therapist();

-- Existing invoices: appointment's therapist, else the patient's. This touches
-- issued ones too, so the guard and audit triggers are off for these two
-- statements (as in migration 065).
alter table public.invoices disable trigger user;
update public.invoices i
   set therapist_id = coalesce(
         (select a.therapist_id from public.appointments a where a.id = i.appointment_id),
         (select p.assigned_therapist_id from public.patients p where p.id = i.patient_id)
       )
 where i.therapist_id is null and i.original_invoice_id is null;
update public.invoices c
   set therapist_id = o.therapist_id
  from public.invoices o
 where c.original_invoice_id = o.id and c.therapist_id is null and o.therapist_id is not null;
alter table public.invoices enable trigger user;

-- ------------------------------------------------------------ commissions
create table public.therapist_commissions (
  therapist_id uuid primary key references public.therapists(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  percent numeric(5,2) not null check (percent between 0 and 100),
  updated_at timestamptz not null default now()
);
alter table public.therapist_commissions enable row level security;
create policy therapist_commissions_select on public.therapist_commissions for select
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_commissions_insert on public.therapist_commissions for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_commissions_update on public.therapist_commissions for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_commissions_delete on public.therapist_commissions for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

create or replace function public.check_therapist_commission()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.therapists where id = new.therapist_id and practice_id = new.practice_id) then
    raise exception 'Član ekipe ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger check_therapist_commission_trigger
  before insert or update on public.therapist_commissions
  for each row execute function public.check_therapist_commission();

-- ---------------------------------------------------------------- 098
-- Patient import (roadmap item 13, Gregor 2026-12-22): a practice moving from
-- another program or from Excel imports its patients from a CSV / Excel file
-- (patient list → "Uvozi paciente", owners). The browser reads the file,
-- shows a preview and skips duplicates; import_patients() inserts the rows in
-- one transaction.
--
-- A phone number on a new patient normally sends the SMS consent request at
-- once (request_sms_consent_on_phone_change). An import of hundreds of
-- patients must not text them all: unless the owner ticks "send the consent
-- request", import_patients() sets a transaction-local flag that the trigger
-- honours (consent stays 'unknown', nothing is sent). set_config isn't
-- reachable through the API, so only this function can set it.


alter table public.patients drop constraint if exists patients_source_check;
alter table public.patients
  add constraint patients_source_check check (source in ('staff', 'online', 'import'));

create or replace function request_sms_consent_on_phone_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_role_key text;
begin
  if new.phone is null or trim(new.phone) = '' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.phone is not distinct from new.phone then
    return new;
  end if;
  -- A patient import without the consent request (import_patients, 098).
  if coalesce(current_setting('app.patient_import_quiet', true), '') = 'on' then
    return new;
  end if;

  select decrypted_secret into v_service_role_key
    from vault.decrypted_secrets where name = 'edge_function_service_role_key';

  new.sms_consent_status := 'pending';
  new.sms_consent_requested_at := now();
  new.sms_consent_responded_at := null;

  if v_service_role_key is not null then
    perform net.http_post(
      url := public.edge_function_url('request-sms-consent'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_service_role_key),
      body := jsonb_build_object('patientId', new.id)
    );
  end if;

  return new;
end;
$$;

-- p_rows: [{first_name, last_name, dob (YYYY-MM-DD or null), sex ('M' / 'F' /
-- null), phone (E.164 or null), email, address, postal_code, city,
-- health_card_number, internal_record_number}] — already checked by the
-- browser; checked again here. All or nothing. Owners only.
create or replace function public.import_patients(p_rows jsonb, p_request_sms_consent boolean default false)
returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid := public.current_practice_id();
  v_row jsonb;
  v_count integer := 0;
  v_first text;
  v_last text;
  v_sex text;
begin
  if v_practice is null then
    raise exception 'Ni ordinacije.' using errcode = '42501';
  end if;
  if public.current_practice_role() is distinct from 'owner' then
    raise exception 'Paciente uvaža lastnik ordinacije.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'Ni pacientov za uvoz.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 5000 then
    raise exception 'Največ 5000 pacientov naenkrat — razdelite datoteko.' using errcode = '22023';
  end if;
  if not coalesce(p_request_sms_consent, false) then
    perform set_config('app.patient_import_quiet', 'on', true);
  end if;

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_first := left(trim(coalesce(v_row ->> 'first_name', '')), 100);
    v_last := left(trim(coalesce(v_row ->> 'last_name', '')), 100);
    if v_first = '' or v_last = '' then
      raise exception 'Vrstica brez imena ali priimka.' using errcode = '22023';
    end if;
    v_sex := nullif(v_row ->> 'sex', '');
    if v_sex is not null and v_sex not in ('M', 'F') then
      v_sex := null;
    end if;
    insert into public.patients (
      practice_id, first_name, last_name, dob, sex, phone, email, address, postal_code, city,
      health_card_number, internal_record_number, source
    ) values (
      v_practice, v_first, v_last,
      nullif(v_row ->> 'dob', '')::date,
      v_sex,
      nullif(left(trim(coalesce(v_row ->> 'phone', '')), 30), ''),
      nullif(lower(left(trim(coalesce(v_row ->> 'email', '')), 200)), ''),
      nullif(left(trim(coalesce(v_row ->> 'address', '')), 200), ''),
      nullif(left(trim(coalesce(v_row ->> 'postal_code', '')), 20), ''),
      nullif(left(trim(coalesce(v_row ->> 'city', '')), 100), ''),
      nullif(left(trim(coalesce(v_row ->> 'health_card_number', '')), 20), ''),
      nullif(left(trim(coalesce(v_row ->> 'internal_record_number', '')), 50), ''),
      'import'
    );
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.import_patients(jsonb, boolean) from public, anon;
grant execute on function public.import_patients(jsonb, boolean) to authenticated;

-- ---------------------------------------------------------------- 099
-- Future appointments import (roadmap item 13, Gregor 2026-12-22): a practice
-- moving from another program brings its booked appointments along (Koledar →
-- "Uvozi termine", owners). The browser reads the file, matches patients and
-- team members and shows a preview; import_appointments() inserts the rows in
-- one transaction.
--
-- These appointments were booked earlier, so during an import:
-- - no confirmation email (send_appointment_confirmation_email) — patients
--   would get "your appointment is confirmed" for something booked weeks ago;
-- - no "outside working hours" refusal (check_appointment_hours) — the old
--   program already accepted them.
-- Both honour a transaction-local flag only import_appointments() sets
-- (set_config isn't reachable through the API). Reminders 2 days before,
-- Google Calendar sync and the audit log work as for any appointment.


create or replace function send_appointment_confirmation_email()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_role_key text;
begin
  -- An appointment import (import_appointments, 099): no confirmation emails.
  if coalesce(current_setting('app.appointment_import', true), '') = 'on' then
    return new;
  end if;

  select decrypted_secret into v_service_role_key
    from vault.decrypted_secrets where name = 'edge_function_service_role_key';

  if v_service_role_key is not null then
    perform net.http_post(
      url := public.edge_function_url('send-appointment-confirmation-email'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_service_role_key),
      body := jsonb_build_object('appointmentId', new.id)
    );
  end if;

  return new;
end;
$$;

create or replace function public.check_appointment_hours()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid;
  v_block boolean;
begin
  if new.status = 'cancelled' then
    return new;
  end if;
  -- An appointment import (099): booked earlier, accepted as it is.
  if new.source = 'staff' and coalesce(current_setting('app.appointment_import', true), '') = 'on' then
    return new;
  end if;
  select practice_id into v_practice from public.patients where id = new.patient_id;
  if v_practice is null or public.within_practice_hours(v_practice, new.starts_at, new.ends_at) then
    return new;
  end if;
  if new.source = 'online' then
    raise exception 'Termin je izven delovnega časa ambulante.' using errcode = 'P0001';
  end if;
  select block_outside_hours into v_block from public.practice_settings where practice_id = v_practice;
  if coalesce(v_block, false) then
    raise exception 'Naročanje izven delovnega časa ambulante ni mogoče.' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- p_rows: [{patient_id, therapist_id (or null), starts_at, ends_at (ISO with
-- time zone), service, notes}] — already matched by the browser; checked
-- again here (own practice, in the future, end after start). All or
-- nothing. Owners only.
create or replace function public.import_appointments(p_rows jsonb)
returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid := public.current_practice_id();
  v_row jsonb;
  v_count integer := 0;
  v_patient uuid;
  v_therapist uuid;
  v_start timestamptz;
  v_end timestamptz;
begin
  if v_practice is null then
    raise exception 'Ni ordinacije.' using errcode = '42501';
  end if;
  if public.current_practice_role() is distinct from 'owner' then
    raise exception 'Termine uvaža lastnik ordinacije.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'Ni terminov za uvoz.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 5000 then
    raise exception 'Največ 5000 terminov naenkrat — razdelite datoteko.' using errcode = '22023';
  end if;
  perform set_config('app.appointment_import', 'on', true);

  for v_row in select value from jsonb_array_elements(p_rows) loop
    v_patient := (v_row ->> 'patient_id')::uuid;
    v_therapist := nullif(v_row ->> 'therapist_id', '')::uuid;
    v_start := (v_row ->> 'starts_at')::timestamptz;
    v_end := (v_row ->> 'ends_at')::timestamptz;
    if not exists (select 1 from public.patients where id = v_patient and practice_id = v_practice) then
      raise exception 'Pacient ne pripada tej ordinaciji.' using errcode = '42501';
    end if;
    if v_therapist is not null and not exists (
      select 1 from public.therapists where id = v_therapist and practice_id = v_practice
    ) then
      raise exception 'Član ekipe ne pripada tej ordinaciji.' using errcode = '42501';
    end if;
    if v_start is null or v_end is null or v_end <= v_start then
      raise exception 'Termin brez veljavnega začetka in konca.' using errcode = '22023';
    end if;
    if v_start < now() - interval '1 hour' then
      raise exception 'Uvažajo se samo prihodnji termini.' using errcode = '22023';
    end if;
    insert into public.appointments (patient_id, therapist_id, starts_at, ends_at, status, service, notes, source)
    values (
      v_patient, v_therapist, v_start, v_end, 'scheduled',
      nullif(left(trim(coalesce(v_row ->> 'service', '')), 200), ''),
      nullif(left(trim(coalesce(v_row ->> 'notes', '')), 1000), ''),
      'staff'
    );
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.import_appointments(jsonb) from public, anon;
grant execute on function public.import_appointments(jsonb) to authenticated;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/100_sms_templates.sql.
-- ---------------------------------------------------------------------------
create table public.sms_templates (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  template_key text not null check (template_key in ('sms_consent', 'sms_reminder', 'sms_confirm_request')),
  body text check (body is null or (length(body) between 1 and 400 and position('{povezava}' in body) > 0)),
  enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (practice_id, template_key)
);

-- Root table: the client sets practice_id. Everyone reads, owners write.
alter table public.sms_templates enable row level security;
create policy sms_templates_select on public.sms_templates for select
  using (practice_id = public.current_practice_id());
create policy sms_templates_insert on public.sms_templates for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy sms_templates_update on public.sms_templates for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy sms_templates_delete on public.sms_templates for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

alter table public.practice_settings
  add column sms_sender_name text check (sms_sender_name is null or length(trim(sms_sender_name)) between 1 and 40),
  add column sms_require_consent boolean not null default true;

-- The texts said "Zobozdravstvo Goslar" until now; keep that for Monika's
-- practice (dev project). A new practice uses its own name.
insert into public.practice_settings (practice_id, sms_sender_name)
select id, 'Zobozdravstvo Goslar' from public.practices where name = 'Monikina ordinacija'
on conflict (practice_id) do update set sms_sender_name = excluded.sms_sender_name;

-- The consent request is skipped while sms_consent is switched off.
create or replace function request_sms_consent_on_phone_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_role_key text;
begin
  if new.phone is null or trim(new.phone) = '' then
    return new;
  end if;
  if tg_op = 'UPDATE' and old.phone is not distinct from new.phone then
    return new;
  end if;
  -- A patient import without the consent request (import_patients, 098).
  if coalesce(current_setting('app.patient_import_quiet', true), '') = 'on' then
    return new;
  end if;
  -- The consent SMS switched off in menu SMS (100): nothing sent, consent
  -- status left as it is.
  if exists (
    select 1 from public.sms_templates t
    where t.practice_id = new.practice_id and t.template_key = 'sms_consent' and not t.enabled
  ) then
    return new;
  end if;

  select decrypted_secret into v_service_role_key
    from vault.decrypted_secrets where name = 'edge_function_service_role_key';

  new.sms_consent_status := 'pending';
  new.sms_consent_requested_at := now();
  new.sms_consent_responded_at := null;

  if v_service_role_key is not null then
    perform net.http_post(
      url := public.edge_function_url('request-sms-consent'),
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_service_role_key),
      body := jsonb_build_object('patientId', new.id)
    );
  end if;

  return new;
end;
$$;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/101_one_email_on_booking.sql.
-- ---------------------------------------------------------------------------
create or replace function public.send_confirm_request_email()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if new.confirm_requested_at is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.confirm_requested_at is not distinct from old.confirm_requested_at then
    return new;
  end if;
  if tg_op = 'INSERT' and not exists (
    select 1 from public.email_templates t
    where t.practice_id = new.practice_id and t.template_key = 'appointment_confirmation' and not t.enabled
  ) then
    return new;
  end if;
  perform net.http_post(
    url := public.edge_function_url('send-appointment-reminder-emails'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := jsonb_build_object('appointmentId', new.id)
  );
  return new;
end;
$$;


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/102_auto_completed_status.sql (+ 103).
-- ---------------------------------------------------------------------------
update public.appointments set status = 'scheduled' where status = 'sent';

alter table public.appointments drop constraint appointments_status_check;
alter table public.appointments
  add constraint appointments_status_check check (status in ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show'));

-- (The automatic "Opravljen" job from 102 was removed again by 103.)


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/104_no_show_invoice.sql.
-- ---------------------------------------------------------------------------
alter table public.practice_settings
  add column no_show_service_id uuid references public.services(id) on delete set null;

-- The remembered item must be the practice's own.
create or replace function public.check_no_show_service()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.no_show_service_id is not null and not exists (
    select 1 from public.services s where s.id = new.no_show_service_id and s.practice_id = new.practice_id
  ) then
    raise exception 'Storitev ne pripada tej ordinaciji.';
  end if;
  return new;
end;
$$;
revoke all on function public.check_no_show_service() from public, anon, authenticated;

create trigger check_no_show_service_trigger
  before insert or update of no_show_service_id on public.practice_settings
  for each row execute function public.check_no_show_service();


-- ---------------------------------------------------------------------------
-- Baked in from supabase/migrations/105_completed_from_invoice_and_signature.sql.
-- ---------------------------------------------------------------------------
create or replace function public.complete_appointment_for_day(p_patient_id uuid, p_day date, p_appointment_id uuid default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.appointments
     set status = 'completed'
   where status in ('scheduled', 'confirmed')
     and starts_at <= now()
     and (
       (p_appointment_id is not null and id = p_appointment_id)
       or (
         p_appointment_id is null and p_patient_id is not null
         and patient_id = p_patient_id
         and (starts_at at time zone 'Europe/Ljubljana')::date = p_day
       )
     );
end;
$$;
revoke all on function public.complete_appointment_for_day(uuid, date, uuid) from public, anon, authenticated;

-- A. Invoice issued.
create or replace function public.complete_appointment_on_invoice()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'issued' and old.status is distinct from 'issued' and new.kind = 'invoice'
     and (new.appointment_id is not null or new.patient_id is not null) then
    perform public.complete_appointment_for_day(new.patient_id, new.service_date, new.appointment_id);
  end if;
  return new;
end;
$$;
revoke all on function public.complete_appointment_on_invoice() from public, anon, authenticated;

create trigger complete_appointment_on_invoice_trigger
  after update of status on public.invoices
  for each row execute function public.complete_appointment_on_invoice();

-- B. Visit signed.
create or replace function public.complete_appointment_on_signature()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.signed_at is not null and old.signed_at is null then
    perform public.complete_appointment_for_day(new.patient_id, new.date, null);
  end if;
  return new;
end;
$$;
revoke all on function public.complete_appointment_on_signature() from public, anon, authenticated;

create trigger complete_appointment_on_signature_trigger
  after update of signed_at on public.visits
  for each row execute function public.complete_appointment_on_signature();
