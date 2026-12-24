-- "Opravljen" from clear proof that the visit happened (Gregor 2026-12-24):
--   A. an invoice (not a credit note) is issued for the patient, and
--   B. the dentist signs the visit ("Podpiši obisk").
-- Either one marks the patient's appointment of that day "Opravljen":
--   - A: the invoice's own appointment (appointment_id), else the patient's
--     appointment on the invoice's service date;
--   - B: the patient's appointment on the visit's date.
-- Safety: only appointments that have already started and are still
-- "Naročen" / "Potrjen" — never over "Ni se zglasil/-a" or "Odpovedan" (so
-- the no-show invoice leaves its appointment alone). Everything else stays
-- manual. Days are Europe/Ljubljana.
begin;

create or replace function public.complete_appointment_for_day(p_patient_id uuid, p_day date, p_appointment_id uuid default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.appointments
     set status = 'completed'
   where status in ('scheduled', 'confirmed')
     and starts_at <= now()
     and (
       (p_appointment_id is not null and id = p_appointment_id)
       or (
         p_appointment_id is null and p_patient_id is not null
         and patient_id = p_patient_id
         and (starts_at at time zone 'Europe/Ljubljana')::date = p_day
       )
     );
end;
$$;
revoke all on function public.complete_appointment_for_day(uuid, date, uuid) from public, anon, authenticated;

-- A. Invoice issued.
create or replace function public.complete_appointment_on_invoice()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'issued' and old.status is distinct from 'issued' and new.kind = 'invoice'
     and (new.appointment_id is not null or new.patient_id is not null) then
    perform public.complete_appointment_for_day(new.patient_id, new.service_date, new.appointment_id);
  end if;
  return new;
end;
$$;
revoke all on function public.complete_appointment_on_invoice() from public, anon, authenticated;

create trigger complete_appointment_on_invoice_trigger
  after update of status on public.invoices
  for each row execute function public.complete_appointment_on_invoice();

-- B. Visit signed.
create or replace function public.complete_appointment_on_signature()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.signed_at is not null and old.signed_at is null then
    perform public.complete_appointment_for_day(new.patient_id, new.date, null);
  end if;
  return new;
end;
$$;
revoke all on function public.complete_appointment_on_signature() from public, anon, authenticated;

create trigger complete_appointment_on_signature_trigger
  after update of signed_at on public.visits
  for each row execute function public.complete_appointment_on_signature();

commit;
