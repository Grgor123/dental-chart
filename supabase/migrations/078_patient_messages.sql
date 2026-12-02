-- 078 — Messages written by hand to a patient (phone step 3, Gregor
-- 2026-12-02): an SMS or an email typed by staff on the patient record's
-- Sporočila tab, on the computer or the phone.
--
-- * Hand-written EMAILS are logged in email_log as the new type
--   'patient_message' (delivery reports and bounces already update it; the
--   webhook "email_sent" never fires for it — it isn't in any webhook's
--   email_types, and the content stays private).
-- * Hand-written SMS go to patient_messages (Lertify's delivery report
--   updates delivery_status). The same table will hold incoming email
--   replies later (direction 'in').
-- * Only the send-patient-message Edge Function writes (service role): it
--   checks the patient through the user's own RLS, refuses an SMS to a
--   patient who declined SMS ('declined') and an email to one who
--   unsubscribed, and records who sent it. Browsers can only read.
--
-- Additive: older app versions are unaffected.
begin;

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

commit;
