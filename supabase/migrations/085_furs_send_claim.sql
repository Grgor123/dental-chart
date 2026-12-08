-- 085: one sender per invoice at FURS (code review 2026-12-08).
--
-- The browser (right after "Izdaj") and the 10-minute retry job could both
-- pick the same pending invoice and send it to FURS twice. Each sender now
-- claims the invoice first: claim_invoice_furs() sets furs_sending_until a
-- few minutes ahead in one statement and answers true only to the first
-- caller; record_invoice_furs() clears it with the result. A claim that is
-- never released (a crashed function) simply runs out.
--
-- The claim isn't a change anyone needs in the audit log, so the audit
-- trigger skips an update that touches only furs_sending_until.

begin;

alter table public.invoices add column if not exists furs_sending_until timestamptz;

create or replace function public.claim_invoice_furs(p_invoice_id uuid, p_seconds integer default 180)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_claimed boolean;
begin
  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices
     set furs_sending_until = now() + make_interval(secs => greatest(30, least(p_seconds, 600)))
   where id = p_invoice_id
     and status = 'issued'
     and furs_status is distinct from 'confirmed'
     and (furs_sending_until is null or furs_sending_until < now())
  returning true into v_claimed;
  perform set_config('app.invoice_issuing', 'off', true);
  return coalesce(v_claimed, false);
end;
$$;
revoke all on function public.claim_invoice_furs(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_invoice_furs(uuid, integer) to service_role;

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
    -- An answer (or a final error) ends the claim; storing the ZOI before
    -- sending (pending, no error) keeps it.
    furs_sending_until = case when p_status = 'confirmed' or p_error is not null then null else furs_sending_until end
  where id = p_invoice_id and status = 'issued';
  perform set_config('app.invoice_issuing', 'off', true);
end;
$$;
revoke execute on function public.record_invoice_furs(uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_invoice_furs(uuid, text, text, text, text, text, text) to service_role;

create or replace function public.audit_row_change()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_row jsonb := to_jsonb(case when tg_op = 'DELETE' then old else new end);
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_changed text[];
  v_patient uuid;
  v_action text := lower(tg_op);
begin
  if tg_table_name = 'visits' and tg_op = 'INSERT' then
    return null;  -- an empty visit being opened
  end if;
  if tg_op = 'UPDATE' then
    select array_agg(key order by key) into v_changed
      from jsonb_each(v_row) n
     where n.value is distinct from (v_old -> n.key);
    if v_changed is null then
      return null;  -- nothing actually changed
    end if;
    if tg_table_name = 'visits' and v_changed <@ array['closed_at'] then
      return null;  -- the visit being closed on leaving the record
    end if;
    if tg_table_name = 'invoices' and v_changed <@ array['furs_sending_until'] then
      return null;  -- an invoice being claimed for sending to FURS (085)
    end if;
    -- Signing (a visit, a patient's consent — 058, a predračun accepted — 061)
    -- is its own action.
    if (tg_table_name in ('visits', 'patient_consents') and (v_old ->> 'signed_at') is null and (v_row ->> 'signed_at') is not null)
       or (tg_table_name = 'treatment_plans' and (v_old ->> 'accepted_at') is null and (v_row ->> 'accepted_at') is not null) then
      v_action := 'sign';
    end if;
  end if;

  v_patient := case tg_table_name
    when 'patients' then (v_row ->> 'id')::uuid
    when 'tooth_records' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    when 'visit_addenda' then (select patient_id from public.visits where id = (v_row ->> 'visit_id')::uuid)
    else (v_row ->> 'patient_id')::uuid
  end;
  if tg_table_name = 'visit_addenda' then v_action := 'addendum'; end if;

  insert into public.audit_log (practice_id, user_id, actor, action, entity, record_id, patient_id, details)
  values (
    (v_row ->> 'practice_id')::uuid,
    auth.uid(),
    public.audit_actor(),
    v_action,
    tg_table_name,
    v_row ->> 'id',
    v_patient,
    case
      when tg_table_name = 'tooth_records' then jsonb_build_object('tooth', v_row ->> 'tooth_id', 'fields', to_jsonb(v_changed))
      when v_changed is not null then jsonb_build_object('fields', to_jsonb(v_changed))
    end
  );
  return null;
end;
$$;

commit;
