-- The signed statement for a custom-made device sent to the patient by email
-- (lab orders, Gregor 2026-12-18): a new email_log type, shown in Sporočila.
begin;

alter table public.email_log drop constraint if exists email_log_email_type_check;
alter table public.email_log add constraint email_log_email_type_check check (email_type in (
  'appointment_confirmation', 'appointment_reminder', 'appointment_cancelled', 'appointment_rescheduled',
  'post_visit', 'recall', 'health_questionnaire', 'invoice', 'aftercare', 'marketing_consent', 'patient_consent',
  'treatment_plan', 'patient_message', 'lab_statement'
));

commit;
