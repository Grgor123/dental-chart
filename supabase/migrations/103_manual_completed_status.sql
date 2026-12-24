-- "Opravljen" stays a manual choice (Gregor 2026-12-24): a no-show may need
-- an invoice for the missed appointment, so staff decide per visit between
-- "Opravljen" and "Ni se zglasil/-a". Undoes the automatic job from 102
-- ("Poslano" stays removed). Nothing had been changed by the job yet.
begin;

select cron.unschedule('complete-past-appointments')
where exists (select 1 from cron.job where jobname = 'complete-past-appointments');
drop function if exists public.complete_past_appointments();

commit;
