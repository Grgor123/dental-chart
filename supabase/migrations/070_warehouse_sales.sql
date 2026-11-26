-- 070: Skladišče phase 2 — selling articles on invoices.
--
-- Gregor's decisions (2026-11-26):
--   * Articles for sale (Skladišče → Artikli, "za prodajo") are picked
--     directly on an invoice (invoice_lines.article_id) — Cenik stays for
--     services. An article line belongs to the article's issuer, so a
--     patient's bill with a toothbrush of the zavod is split as before (067).
--   * Issuing takes the articles out of the issuer's main warehouse at the
--     average price (movement kind 'sale'); a storno (credit note) puts them
--     back at exactly the value they left with ('sale_return').
--   * Stock bookkeeping never blocks a sale: stock may go below zero (the
--     draft warns; Zaloga shows it red until a receipt or inventura).
--   * Per-issuer "Računi brez imena kupca" (issuers.anonymous_buyer): such an
--     issuer's invoices show "Končni kupec" (unless the draft names a buyer
--     with a tax number — a company wanting the invoice on its name) and
--     aren't linked to the patient record (GDPR between separate entities).
--   * Articles kept in packages (UDI code) aren't sold through invoices yet.
--
-- Additive.
begin;

-- ---------------------------------------------------------------- Columns
alter table public.issuers add column anonymous_buyer boolean not null default false;

alter table public.invoice_lines
  add column article_id uuid references public.material_products(id),
  add column warehouse_id uuid references public.warehouses(id),
  -- Purchase value of the goods on this line (positive), set on issuing;
  -- copied onto the credit note so a storno returns exactly that value.
  add column stock_cost numeric(14,2),
  add constraint invoice_lines_service_or_article check (service_id is null or article_id is null);
create index invoice_lines_article_idx on public.invoice_lines(article_id) where article_id is not null;

alter table public.stock_movements
  add column invoice_line_id uuid references public.invoice_lines(id) on delete set null;
create index stock_movements_invoice_line_idx on public.stock_movements(invoice_line_id) where invoice_line_id is not null;
alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements add constraint stock_movements_kind_check
  check (kind in ('receipt', 'opening', 'consumption', 'writeoff', 'back_to_stock', 'cancel', 'sale', 'sale_return'));

-- ---------------------------------------------------------------- Ledger core
-- As in 068, plus: p_invoice_line_id (a sale), and the flag
-- app.stock_allow_negative (set only by the invoice functions) lets stock go
-- below zero; an outflow with nothing (or less) in stock is valued at the
-- average price while there is stock, else at the last purchase price.
drop function public._stock_apply(uuid, uuid, numeric, numeric, text, uuid, uuid, uuid, uuid, date);
create or replace function public._stock_apply(
  p_warehouse_id uuid, p_article_id uuid, p_quantity numeric, p_value numeric, p_kind text,
  p_document_id uuid, p_line_id uuid, p_item_id uuid, p_room_id uuid, p_on date,
  p_invoice_line_id uuid default null
) returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_wh public.warehouses%rowtype;
  v_bal public.stock_balances%rowtype;
  v_value numeric;
  v_last numeric;
  v_name text;
  v_allow_negative boolean := coalesce(current_setting('app.stock_allow_negative', true), '') = 'on';
begin
  select * into v_wh from public.warehouses where id = p_warehouse_id;
  insert into public.stock_balances (warehouse_id, article_id, practice_id, issuer_id)
  values (p_warehouse_id, p_article_id, v_wh.practice_id, v_wh.issuer_id)
  on conflict (warehouse_id, article_id) do nothing;
  select * into v_bal from public.stock_balances where warehouse_id = p_warehouse_id and article_id = p_article_id for update;
  select last_purchase_price, name into v_last, v_name from public.material_products where id = p_article_id;
  if p_quantity < 0 then
    if v_bal.quantity + p_quantity < 0 and not v_allow_negative then
      raise exception 'Na zalogi ni dovolj: »%« (na zalogi %).', v_name, v_bal.quantity using errcode = '22023';
    end if;
    if v_bal.quantity + p_quantity = 0 then
      v_value := -v_bal.value;                       -- the last pieces take what's left
    elsif p_value is not null then
      v_value := p_value;
    elsif v_bal.quantity > 0 then
      v_value := -round(-p_quantity * v_bal.value / v_bal.quantity, 2);
    else
      v_value := -round(-p_quantity * coalesce(v_last, 0), 2);
    end if;
  else
    if p_value is not null then
      v_value := p_value;
    elsif v_bal.quantity > 0 then
      v_value := round(p_quantity * v_bal.value / v_bal.quantity, 2);
    else
      v_value := round(p_quantity * coalesce(v_last, 0), 2);
    end if;
  end if;
  update public.stock_balances
     set quantity = quantity + p_quantity, value = value + v_value
   where warehouse_id = p_warehouse_id and article_id = p_article_id
   returning * into v_bal;
  insert into public.stock_movements (
    practice_id, issuer_id, warehouse_id, article_id, kind, quantity, value, quantity_after, value_after,
    document_id, line_id, item_id, room_id, invoice_line_id, occurred_on, created_by_name
  ) values (
    v_wh.practice_id, v_wh.issuer_id, p_warehouse_id, p_article_id, p_kind, p_quantity, v_value, v_bal.quantity, v_bal.value,
    p_document_id, p_line_id, p_item_id, p_room_id, p_invoice_line_id,
    coalesce(p_on, (now() at time zone 'Europe/Ljubljana')::date),
    coalesce(public.current_user_display_name(), 'sistem')
  );
  return v_value;
end;
$$;
revoke all on function public._stock_apply(uuid, uuid, numeric, numeric, text, uuid, uuid, uuid, uuid, date, uuid) from public;

-- ---------------------------------------------------------------- Invoice lines
-- As in 033, plus: an article must belong to the practice and be kept by
-- quantity; warehouse/stock value are set only by the invoice functions; the
-- stock step after issuing may write those two columns on an issued line.
create or replace function public.prepare_invoice_line()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_status text;
  v_practice uuid;
  v_article public.material_products%rowtype;
begin
  if tg_op = 'DELETE' then
    select status into v_status from public.invoices where id = old.invoice_id;
    -- v_status is null while the parent itself is being deleted (cascade).
    if v_status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
    return old;
  end if;

  if tg_op = 'UPDATE' and coalesce(current_setting('app.invoice_stock', true), '') = 'on' then
    -- Only the stock columns, from invoice_stock_on_issue().
    if (to_jsonb(new) - 'warehouse_id' - 'stock_cost') is distinct from (to_jsonb(old) - 'warehouse_id' - 'stock_cost') then
      raise exception 'invoice_issued_immutable';
    end if;
    return new;
  end if;

  select status, practice_id into v_status, v_practice from public.invoices where id = new.invoice_id;
  if v_practice is null then raise exception 'invoice not found'; end if;
  if v_status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
  if tg_op = 'UPDATE' and new.invoice_id <> old.invoice_id then raise exception 'cannot move a line'; end if;
  if new.service_id is not null and not exists (
    select 1 from public.services s where s.id = new.service_id and s.practice_id = v_practice
  ) then
    raise exception 'service does not belong to this practice';
  end if;
  if new.performed_service_id is not null and not exists (
    select 1 from public.performed_services p where p.id = new.performed_service_id and p.practice_id = v_practice
  ) then
    raise exception 'performed service does not belong to this practice';
  end if;
  if new.article_id is not null then
    select * into v_article from public.material_products where id = new.article_id;
    if not found or v_article.practice_id <> v_practice then
      raise exception 'article does not belong to this practice';
    end if;
    if v_article.product_code is not null then
      raise exception 'article_kept_in_packages';
    end if;
  end if;
  if not public.invoice_issuing_in_progress() then
    new.warehouse_id := null;
    new.stock_cost := null;
  end if;

  new.practice_id := v_practice;
  new.line_total_eur := round(new.quantity * new.unit_price_eur * (1 - new.discount_percent / 100), 2);
  return new;
end;
$$;

-- The issuer of a line: its price-list item's or article's (null = the invoice's own).
create or replace function public.invoice_line_issuer(p_service_id uuid, p_article_id uuid)
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(
    (select issuer_id from public.services where id = p_service_id),
    (select issuer_id from public.material_products where id = p_article_id)
  )
$$;
-- Used only inside the security-definer functions and triggers below.
revoke all on function public.invoice_line_issuer(uuid, uuid) from public, anon, authenticated;

-- As in 067 (a draft may hold other issuers' items), for articles too.
create or replace function public.check_invoice_line_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_line_issuer uuid;
  v_invoice_issuer uuid;
  v_status text;
begin
  if new.service_id is null and new.article_id is null then return new; end if;
  v_line_issuer := public.invoice_line_issuer(new.service_id, new.article_id);
  select issuer_id, status into v_invoice_issuer, v_status from public.invoices where id = new.invoice_id;
  if v_status = 'draft' then return new; end if;
  if v_line_issuer is not null and v_invoice_issuer is not null and v_line_issuer <> v_invoice_issuer then
    raise exception 'invoice_line_wrong_issuer' using errcode = '22023';
  end if;
  return new;
end;
$$;
drop trigger z_check_invoice_line_issuer_trigger on public.invoice_lines;
create trigger z_check_invoice_line_issuer_trigger
  before insert or update of service_id, article_id, invoice_id on public.invoice_lines
  for each row execute function public.check_invoice_line_issuer();

-- ---------------------------------------------------------------- Split bill
-- As in 067, with the line's issuer taken from its service OR article, and
-- the article copied onto the other issuer's invoice.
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

  -- Nothing would stay with the draft's own issuer: the draft simply becomes
  -- that other issuer's invoice.
  if not exists (
    select 1 from public.invoice_lines l
     where l.invoice_id = inv.id
       and coalesce(public.invoice_line_issuer(l.service_id, l.article_id), v_main_issuer) = v_main_issuer
  ) then
    select public.invoice_line_issuer(l.service_id, l.article_id) into v_main_issuer
      from public.invoice_lines l
     where l.invoice_id = inv.id
     order by l.position limit 1;
    if v_main_issuer is null then raise exception 'invoice_no_lines'; end if;
    update public.invoices set issuer_id = v_main_issuer where id = inv.id;  -- the trigger fixes the payment method
    select payment_method into inv.payment_method from public.invoices where id = inv.id;
  end if;

  if p_methods ? v_main_issuer::text then
    perform set_config('app.invoice_issuing', 'on', true);
    update public.invoices set payment_method = p_methods ->> v_main_issuer::text where id = inv.id;
    perform set_config('app.invoice_issuing', 'off', true);
    inv.payment_method := p_methods ->> v_main_issuer::text;
  end if;

  for v_other in
    select distinct public.invoice_line_issuer(l.service_id, l.article_id)
      from public.invoice_lines l
     where l.invoice_id = inv.id
       and public.invoice_line_issuer(l.service_id, l.article_id) is not null
       and public.invoice_line_issuer(l.service_id, l.article_id) <> v_main_issuer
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
    update public.invoices set payment_method = v_method where id = v_new;

    insert into public.invoice_lines (invoice_id, position, service_id, article_id, code, name, unit, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent, performed_service_id, treatment_plan_item_id)
    select v_new, row_number() over (order by l.position) - 1, l.service_id, l.article_id, l.code, l.name, l.unit, l.vat_rate, l.tooth_fdi, l.quantity, l.unit_price_eur, l.discount_percent, l.performed_service_id, l.treatment_plan_item_id
      from public.invoice_lines l
     where l.invoice_id = inv.id and public.invoice_line_issuer(l.service_id, l.article_id) = v_other;
    delete from public.invoice_lines l
     where l.invoice_id = inv.id and public.invoice_line_issuer(l.service_id, l.article_id) = v_other;
    perform set_config('app.invoice_issuing', 'off', true);

    v_ids := v_ids || v_new;
  end loop;

  if v_bill is not null then
    perform set_config('app.invoice_issuing', 'on', true);
    update public.invoices set bill_id = v_bill where id = inv.id;
    perform set_config('app.invoice_issuing', 'off', true);
  end if;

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

-- As in 065, plus the article, warehouse and stock value copied onto the credit note.
create or replace function public.cancel_invoice(p_invoice_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  orig public.invoices;
  v_new uuid;
begin
  select * into orig from public.invoices
  where id = p_invoice_id and practice_id = public.current_practice_id()
  for update;
  if orig.id is null then raise exception 'invoice_not_found'; end if;
  if orig.status <> 'issued' or orig.kind <> 'invoice' then raise exception 'invoice_not_cancellable'; end if;
  if orig.cancelled_at is not null then raise exception 'invoice_already_cancelled'; end if;

  perform set_config('app.invoice_issuing', 'on', true);

  insert into public.invoices (practice_id, patient_id, appointment_id, kind, original_invoice_id, service_date, payment_method, buyer, note, issuer_id)
  values (orig.practice_id, orig.patient_id, orig.appointment_id, 'credit_note', orig.id, orig.service_date, orig.payment_method, orig.buyer,
          'Storno računa ' || orig.number, orig.issuer_id)
  returning id into v_new;

  insert into public.invoice_lines (invoice_id, position, service_id, article_id, warehouse_id, stock_cost, code, name, unit, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent, performed_service_id)
  select v_new, position, service_id, article_id, warehouse_id, stock_cost, code, name, unit, vat_rate, tooth_fdi, -quantity, unit_price_eur, discount_percent, performed_service_id
  from public.invoice_lines where invoice_id = orig.id;

  perform public.issue_invoice_internal(v_new);

  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set cancelled_at = now() where id = orig.id;
  perform set_config('app.invoice_issuing', 'off', true);
  return v_new;
end;
$$;
revoke execute on function public.cancel_invoice(uuid) from public, anon;
grant execute on function public.cancel_invoice(uuid) to authenticated;

-- ---------------------------------------------------------------- On issue
-- "Računi brez imena kupca": the buyer becomes "Končni kupec" and the invoice
-- isn't linked to a patient (a named company with a tax number is kept).
create or replace function public.invoice_anonymous_buyer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if old.status = 'draft' and new.status = 'issued' and new.kind = 'invoice'
     and exists (select 1 from public.issuers where id = new.issuer_id and anonymous_buyer)
     and coalesce(trim(new.buyer ->> 'tax_number'), '') = '' then
    new.buyer := jsonb_build_object('name', 'Končni kupec');
    new.buyer_tax_number := null;
    new.patient_id := null;
    new.appointment_id := null;
  end if;
  return new;
end;
$$;
create trigger zzz_invoice_anonymous_buyer_trigger
  before update of status on public.invoices
  for each row execute function public.invoice_anonymous_buyer();

-- Articles leave (or, on a credit note, return to) the issuer's main
-- warehouse once the invoice is issued.
create or replace function public.invoice_stock_on_issue()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_line record;
  v_wh uuid;
  v_value numeric;
  v_on date := (coalesce(new.issued_at, now()) at time zone 'Europe/Ljubljana')::date;
begin
  if not (old.status = 'draft' and new.status = 'issued') then return null; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = new.id and article_id is not null) then return null; end if;
  perform set_config('app.stock_allow_negative', 'on', true);
  perform set_config('app.invoice_stock', 'on', true);
  for v_line in
    select * from public.invoice_lines where invoice_id = new.id and article_id is not null order by position, id
  loop
    v_wh := v_line.warehouse_id;
    if v_wh is null then
      select w.id into v_wh from public.warehouses w
       where w.issuer_id = new.issuer_id and w.archived_at is null
       order by w.sort_order, w.created_at limit 1;
    end if;
    if v_wh is null then raise exception 'issuer_has_no_warehouse'; end if;
    if v_line.quantity > 0 then
      v_value := public._stock_apply(v_wh, v_line.article_id, -v_line.quantity, null, 'sale',
                                     null, null, null, null, v_on, v_line.id);
      update public.invoice_lines set warehouse_id = v_wh, stock_cost = -v_value where id = v_line.id;
    else
      -- A credit note: back at the value it left with (null = average/last price).
      v_value := public._stock_apply(v_wh, v_line.article_id, -v_line.quantity, v_line.stock_cost, 'sale_return',
                                     null, null, null, null, v_on, v_line.id);
      update public.invoice_lines set warehouse_id = v_wh, stock_cost = v_value where id = v_line.id;
    end if;
  end loop;
  perform set_config('app.invoice_stock', 'off', true);
  perform set_config('app.stock_allow_negative', 'off', true);
  return null;
end;
$$;
create trigger invoice_stock_on_issue_trigger
  after update of status on public.invoices
  for each row execute function public.invoice_stock_on_issue();

commit;
