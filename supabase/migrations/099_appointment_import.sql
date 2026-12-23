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
begin;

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

commit;
