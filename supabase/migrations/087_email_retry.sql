-- 087: a failed appointment email can be sent again (code review 2026-12-08).
--
-- The "one email of each type per appointment" index also counted rows with
-- status 'failed', so after one SES error the hourly jobs (thank-you,
-- recall, reminder) could never send that email. Failed rows are left out of
-- the index now; sendAppointmentEmail() retries up to 3 times.

begin;

drop index if exists public.email_log_appointment_id_email_type_idx;
create unique index email_log_appointment_id_email_type_idx
  on public.email_log(appointment_id, email_type)
  where appointment_id is not null
    and email_type not in ('appointment_rescheduled', 'appointment_reminder')
    and status <> 'failed';

commit;
