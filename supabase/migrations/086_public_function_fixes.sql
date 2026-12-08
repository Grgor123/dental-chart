-- 086: fixes from the code review of the public functions (2026-12-08).
--
-- 1. Online booking: two patients booking the same time with the same
--    therapist at the same moment both got through the check, and the later
--    appointment was deleted after its confirmation email had already been
--    queued. book_online_appointment() checks and inserts in one transaction,
--    under a lock on the therapist, so the loser never gets an appointment
--    (and no email). Returns the new id, or null when the time is taken.
--
-- 2. Phone photo upload ("Slikaj s telefonom"): the per-link counter and its
--    200 limit were read-modify-write from parallel requests. One statement
--    now takes or gives back a place.
--
-- Both are for the Edge Functions only (service role).

begin;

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

commit;
