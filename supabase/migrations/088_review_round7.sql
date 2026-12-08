-- 088: fixes from the database code review (2026-12-08).
--
-- 1. FURS: a confirmed invoice never goes back to 'pending' / 'failed' — a
--    late answer from a sender whose claim had run out could undo a
--    confirmation and get the invoice registered again. release_invoice_furs()
--    lets a sender give its claim back when it fails before recording.
-- 2. Online booking: book_online() does the whole booking in one transaction
--    under the therapist lock — a new patient record, a therapist for an
--    existing patient without one, the appointment. When the time is taken
--    nothing is written at all (before, the patient was created first and the
--    SMS consent request had already gone out; an existing patient got a
--    therapist even though the booking failed). book_online_appointment()
--    (086) refuses a missing therapist instead of booking without a lock.
-- 3. Automatic appointment emails: claim_appointment_email() lets only one
--    sender at a time send a given email for an appointment (a job and a
--    manual send retrying the same failed email could both send it).
--
-- All for the Edge Functions only (service role).

begin;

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

commit;
