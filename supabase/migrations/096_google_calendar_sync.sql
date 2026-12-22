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
begin;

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

commit;
