-- Appointment statuses (Gregor 2026-12-23):
--  1. "Opravljen" automatically: an appointment still "Naročen" or "Potrjen"
--     one hour after it ends becomes "Opravljen" (job every 15 minutes). Staff
--     only mark no-shows ("Ni se zglasil/-a") by hand — and can still change
--     the status afterwards. The thank-you email, the recall invitation and
--     Poročila all count "Opravljen" visits, so they now work without staff
--     marking every visit.
--     Only appointments that ended in the last 2 days are touched: older ones
--     stay as they are, so turning this on never rewrites history (and never
--     starts recall emails for visits from months ago).
--  2. "Poslano" is gone: the calendar circle already shows that the reminder
--     email / SMS went out. Any appointment still "Poslano" becomes "Naročen".
begin;

update public.appointments set status = 'scheduled' where status = 'sent';

alter table public.appointments drop constraint appointments_status_check;
alter table public.appointments
  add constraint appointments_status_check check (status in ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show'));

create or replace function public.complete_past_appointments()
returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_count integer;
begin
  update public.appointments
     set status = 'completed'
   where status in ('scheduled', 'confirmed')
     and ends_at <= now() - interval '1 hour'
     and ends_at > now() - interval '2 days';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
revoke all on function public.complete_past_appointments() from public, anon, authenticated;

select cron.schedule('complete-past-appointments', '*/15 * * * *', 'select public.complete_past_appointments()');

commit;
