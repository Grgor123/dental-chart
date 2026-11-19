-- 067: One bill, several invoices (phase 5 of Izdajatelji).
--
-- A draft may hold price-list items of several issuers (e.g. a check-up from
-- the dental s.p. and a toothbrush from the zavod). issue_bill() issues it
-- as one invoice per issuer: the draft keeps its own issuer's lines (and
-- lines without a price-list item), every other issuer's lines are copied to
-- a new invoice of that issuer, and all of them are issued together — each
-- with its own number and payment method. They share invoices.bill_id, so
-- they're shown, printed and sent together. Each is cancelled with its own
-- credit note, as before.
--
-- A single-issuer draft goes through issue_bill() exactly like through
-- issue_invoice().
--
-- Additive.
begin;

alter table public.invoices add column bill_id uuid;
create index invoices_bill_id_idx on public.invoices(bill_id) where bill_id is not null;

-- A DRAFT may now hold other issuers' price-list items (issue_bill() splits
-- them); a line of another issuer on an issued invoice is still refused
-- (issue_invoice_internal checks it too).
create or replace function public.check_invoice_line_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_issuer uuid;
  v_invoice_issuer uuid;
  v_status text;
begin
  if new.service_id is null then return new; end if;
  select issuer_id into v_service_issuer from public.services where id = new.service_id;
  select issuer_id, status into v_invoice_issuer, v_status from public.invoices where id = new.invoice_id;
  if v_status = 'draft' then return new; end if;
  if v_service_issuer is not null and v_invoice_issuer is not null and v_service_issuer <> v_invoice_issuer then
    raise exception 'invoice_line_wrong_issuer' using errcode = '22023';
  end if;
  return new;
end;
$$;

-- Issues a draft — split per issuer when it holds several issuers' items.
-- p_methods: {"<issuer id>": "cash" | "card" | "transfer"} for the issuers
-- whose payment method differs from the draft's own (missing = the draft's
-- method when that issuer accepts it, else that issuer's default).
-- Returns the issued invoice ids, the draft's own first. A draft with only
-- another issuer's items simply becomes that issuer's invoice.
create or replace function public.issue_bill(p_invoice_id uuid, p_methods jsonb default '{}'::jsonb)
returns uuid[] language plpgsql security definer set search_path = public, pg_temp as $$
declare
  inv public.invoices;
  v_main_issuer uuid;
  v_other uuid;
  v_bill uuid;
  v_new uuid;
  v_ids uuid[] := array[]::uuid[];
  v_method text;
  v_issuer public.issuers;
begin
  select * into inv from public.invoices
   where id = p_invoice_id and practice_id = public.current_practice_id()
   for update;
  if inv.id is null then raise exception 'invoice_not_found'; end if;
  if inv.status <> 'draft' then raise exception 'invoice_not_draft'; end if;
  v_main_issuer := coalesce(inv.issuer_id, (select id from public.issuers where practice_id = inv.practice_id and is_default));

  -- Nothing would stay with the draft's own issuer (only another issuer's
  -- items): the draft simply becomes that issuer's invoice.
  if not exists (
    select 1 from public.invoice_lines l left join public.services sv on sv.id = l.service_id
     where l.invoice_id = inv.id and (sv.issuer_id is null or sv.issuer_id = v_main_issuer)
  ) then
    select sv.issuer_id into v_main_issuer
      from public.invoice_lines l join public.services sv on sv.id = l.service_id
     where l.invoice_id = inv.id
     order by l.position limit 1;
    if v_main_issuer is null then raise exception 'invoice_no_lines'; end if;
    update public.invoices set issuer_id = v_main_issuer where id = inv.id;  -- the trigger fixes the payment method
    select payment_method into inv.payment_method from public.invoices where id = inv.id;
  end if;

  -- The draft's own payment method, if one was given for its issuer.
  if p_methods ? v_main_issuer::text then
    perform set_config('app.invoice_issuing', 'on', true);
    update public.invoices set payment_method = p_methods ->> v_main_issuer::text where id = inv.id;
    perform set_config('app.invoice_issuing', 'off', true);
    inv.payment_method := p_methods ->> v_main_issuer::text;
  end if;

  for v_other in
    select distinct sv.issuer_id
      from public.invoice_lines l
      join public.services sv on sv.id = l.service_id
     where l.invoice_id = inv.id and sv.issuer_id is not null and sv.issuer_id <> v_main_issuer
  loop
    select * into v_issuer from public.issuers where id = v_other and practice_id = inv.practice_id;
    if v_issuer.id is null then raise exception 'issuer_not_in_practice'; end if;
    v_bill := coalesce(v_bill, gen_random_uuid());
    v_method := coalesce(
      p_methods ->> v_other::text,
      case when inv.payment_method = any (v_issuer.payment_methods) then inv.payment_method end,
      v_issuer.default_payment_method
    );

    perform set_config('app.invoice_issuing', 'on', true);
    insert into public.invoices (practice_id, patient_id, appointment_id, kind, service_date, buyer, buyer_tax_number, issuer_id, bill_id)
    values (inv.practice_id, inv.patient_id, inv.appointment_id, 'invoice', inv.service_date, inv.buyer, inv.buyer_tax_number, v_other, v_bill)
    returning id into v_new;
    -- After the insert: the insert trigger starts a draft on the issuer's default method.
    update public.invoices set payment_method = v_method where id = v_new;

    insert into public.invoice_lines (invoice_id, position, service_id, code, name, unit, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent, performed_service_id, treatment_plan_item_id)
    select v_new, row_number() over (order by l.position) - 1, l.service_id, l.code, l.name, l.unit, l.vat_rate, l.tooth_fdi, l.quantity, l.unit_price_eur, l.discount_percent, l.performed_service_id, l.treatment_plan_item_id
      from public.invoice_lines l
      join public.services sv on sv.id = l.service_id
     where l.invoice_id = inv.id and sv.issuer_id = v_other;
    delete from public.invoice_lines l
     using public.services sv
     where sv.id = l.service_id and l.invoice_id = inv.id and sv.issuer_id = v_other;
    perform set_config('app.invoice_issuing', 'off', true);

    v_ids := v_ids || v_new;
  end loop;

  if v_bill is not null then
    perform set_config('app.invoice_issuing', 'on', true);
    update public.invoices set bill_id = v_bill where id = inv.id;
    perform set_config('app.invoice_issuing', 'off', true);
  end if;

  -- The draft itself (it always keeps at least one line — see above).
  perform public.issue_invoice_internal(inv.id);
  v_ids := array[inv.id] || v_ids;

  foreach v_new in array v_ids loop
    if v_new <> inv.id then perform public.issue_invoice_internal(v_new); end if;
  end loop;
  return v_ids;
end;
$$;
revoke execute on function public.issue_bill(uuid, jsonb) from public, anon;
grant execute on function public.issue_bill(uuid, jsonb) to authenticated;

commit;
