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
begin;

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

commit;
