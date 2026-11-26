-- 069: Prevzem amounts like a supplier's invoice (Gregor, 2026-11-24).
--
--   * A line's net value can be typed directly (net_amount) instead of being
--     computed from price × quantity − discount — for suppliers that calculate
--     in their own way; the unit price shown is then derived from it.
--   * A discount on the whole document (doc_discount_percent) and extra costs
--     (extra_costs, e.g. shipping, with their own VAT rate) are spread over the
--     lines by value — both become part of the purchase value.
--   * VAT is computed per rate on the document total (as invoices do) and then
--     spread over the lines, so totals match the invoice to the cent.
--   * invoice_total ("Za plačilo po računu") is a check against the paper; a
--     small difference can be absorbed as vat_adjustment ("Uskladi").
--   * Separate invoice (supplier_doc_number / _date) and delivery note
--     (delivery_note_number) numbers.
--
-- Spreading rule (same in the app, src/hooks/useWarehouse.ts): every line
-- gets round(amount × its value / total value); the line with the largest
-- value (the first such) takes what's left, so the parts add up exactly.
--
-- Additive.
begin;

alter table public.stock_documents
  add column delivery_note_number text check (delivery_note_number is null or length(delivery_note_number) <= 60),
  add column doc_discount_percent numeric(5,2) not null default 0 check (doc_discount_percent between 0 and 100),
  add column extra_costs numeric(12,2) not null default 0 check (extra_costs between 0 and 1000000),
  add column extra_costs_vat_rate numeric(4,1) not null default 22 check (extra_costs_vat_rate between 0 and 100),
  add column vat_adjustment numeric(12,2) not null default 0 check (vat_adjustment between -5 and 5),
  add column invoice_total numeric(12,2) check (invoice_total is null or invoice_total between 0 and 10000000),
  add column total_extra numeric(12,2),
  add column total_extra_vat numeric(12,2);

alter table public.stock_document_lines
  add column net_amount numeric(12,2) check (net_amount is null or net_amount between 0 and 10000000),
  add column line_extra numeric(12,2),
  add column line_extra_vat numeric(12,2);

-- ---------------------------------------------------------------- Guards (as in 068, + the new computed columns)
create or replace function public.guard_stock_document()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče izbrisati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.warehouses where id = new.warehouse_id and issuer_id = new.issuer_id) then
    raise exception 'Skladišče ne pripada temu izdajatelju.' using errcode = '42501';
  end if;
  if new.supplier_id is not null and not exists (select 1 from public.suppliers where id = new.supplier_id and practice_id = new.practice_id) then
    raise exception 'Dobavitelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_internal then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind <> 'receipt' then
      raise exception 'Te vrste dokumenta ni mogoče ustvariti.' using errcode = '42501';
    end if;
    new.status := 'draft';
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
  else
    if old.status <> 'draft' then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if new.practice_id <> old.practice_id or new.issuer_id <> old.issuer_id or new.kind <> old.kind then
      raise exception 'Izdajatelja in vrste dokumenta ni mogoče spremeniti.' using errcode = '22023';
    end if;
    new.status := 'draft';
    new.created_at := old.created_at; new.created_by := old.created_by; new.created_by_name := old.created_by_name;
  end if;
  new.number := null; new.year := null; new.seq := null;
  new.total_net := null; new.total_vat := null; new.total_cost := null; new.total_extra := null; new.total_extra_vat := null;
  new.posted_at := null; new.posted_by_name := null; new.cancelled_at := null; new.cancelled_by_name := null;
  return new;
end;
$$;

create or replace function public.guard_stock_document_line()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_article public.material_products%rowtype;
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  select * into v_doc from public.stock_documents
   where id = case when tg_op = 'DELETE' then old.document_id else new.document_id end;
  if tg_op = 'DELETE' then
    if found and v_doc.status <> 'draft' and not v_internal then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not found then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if not v_internal then
    if v_doc.status <> 'draft' then
      raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.document_id <> old.document_id then
      raise exception 'Vrstice ni mogoče prestaviti na drug dokument.' using errcode = '22023';
    end if;
    new.line_net := null; new.line_vat := null; new.line_cost := null; new.line_extra := null; new.line_extra_vat := null;
  end if;
  new.practice_id := v_doc.practice_id;
  select * into v_article from public.material_products where id = new.article_id;
  if not found or v_article.practice_id <> v_doc.practice_id then
    raise exception 'Artikel ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_article.issuer_id is distinct from v_doc.issuer_id then
    raise exception 'Artikel »%« pripada drugemu izdajatelju.', v_article.name using errcode = '22023';
  end if;
  if v_article.product_code is null then
    new.lot := null; new.serial := null; new.expiry_date := null; new.production_date := null; new.raw_code := null;
  else
    if new.quantity <> trunc(new.quantity) then
      raise exception 'Artikel »%« se vodi po paketih — količina mora biti celo število.', v_article.name using errcode = '22023';
    end if;
    if new.serial is not null and new.quantity <> 1 and not v_internal then
      raise exception 'Paket s serijsko številko je en sam — količina mora biti 1.' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------- Spreading
-- Splits p_amount over the weights: each part round(amount × w / Σw, 2), the
-- largest weight (first such) takes the rest; all weights 0 → all to the first.
create or replace function public._stock_allocate(p_amount numeric, p_weights numeric[])
returns numeric[]
language plpgsql immutable set search_path = public, pg_temp as $$
declare
  n integer := coalesce(array_length(p_weights, 1), 0);
  v_total numeric := 0;
  v_big integer := 1;
  v_res numeric[] := '{}';
  v_sum numeric := 0;
  i integer;
begin
  if n = 0 then
    return v_res;
  end if;
  for i in 1..n loop
    v_total := v_total + p_weights[i];
    if p_weights[i] > p_weights[v_big] then v_big := i; end if;
  end loop;
  for i in 1..n loop
    if v_total = 0 then
      v_res[i] := case when i = 1 then p_amount else 0 end;
    elsif i = v_big then
      v_res[i] := 0;
    else
      v_res[i] := round(p_amount * p_weights[i] / v_total, 2);
    end if;
    v_sum := v_sum + v_res[i];
  end loop;
  if v_total <> 0 then
    v_res[v_big] := p_amount - v_sum;
  end if;
  return v_res;
end;
$$;
revoke all on function public._stock_allocate(numeric, numeric[]) from public;

-- ---------------------------------------------------------------- Posting (as in 068, with the new amounts)
create or replace function public._post_stock_document(p_document_id uuid, p_create_packages boolean)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_vat_payer boolean;
  v_ids uuid[];
  v_base numeric[];
  v_rates numeric[];
  v_net numeric[] := '{}';
  v_vat numeric[] := '{}';
  v_extra numeric[];
  v_extra_vat numeric[];
  v_alloc numeric[];
  v_weights numeric[];
  v_disc numeric;
  v_rate numeric;
  v_big integer := 1;
  n integer;
  i integer;
  v_line record;
  v_cost numeric;
  v_year integer;
  v_seq integer;
  v_number text;
  v_total_cost numeric := 0;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if v_doc.status <> 'draft' then
    raise exception 'Dokument je že potrjen.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_document_lines where document_id = p_document_id) then
    raise exception 'Dokument nima vrstic.' using errcode = '22023';
  end if;
  if v_doc.kind = 'receipt' and v_doc.supplier_id is null then
    raise exception 'Izberite dobavitelja.' using errcode = '22023';
  end if;
  select vat_payer into v_vat_payer from public.issuers where id = v_doc.issuer_id;
  perform set_config('app.stock_posting', 'on', true);

  -- Line values before the document discount.
  select array_agg(id order by position, id),
         array_agg(coalesce(net_amount, round(quantity * unit_price * (1 - discount_percent / 100), 2)) order by position, id),
         array_agg(vat_rate order by position, id)
    into v_ids, v_base, v_rates
    from public.stock_document_lines where document_id = p_document_id;
  n := array_length(v_ids, 1);

  -- Document discount, spread by value.
  v_disc := round((select sum(x) from unnest(v_base) x) * v_doc.doc_discount_percent / 100, 2);
  v_alloc := public._stock_allocate(v_disc, v_base);
  for i in 1..n loop
    v_net[i] := v_base[i] - v_alloc[i];
    v_vat[i] := 0;
    if v_net[i] > v_net[v_big] then v_big := i; end if;
  end loop;

  -- VAT per rate on the total, spread over that rate's lines.
  for v_rate in select distinct r from unnest(v_rates) r loop
    v_weights := '{}';
    for i in 1..n loop
      v_weights[i] := case when v_rates[i] = v_rate then v_net[i] else 0 end;
    end loop;
    v_alloc := public._stock_allocate(round((select sum(x) from unnest(v_weights) x) * v_rate / 100, 2), v_weights);
    for i in 1..n loop
      v_vat[i] := v_vat[i] + v_alloc[i];
    end loop;
  end loop;
  v_vat[v_big] := v_vat[v_big] + v_doc.vat_adjustment;

  -- Extra costs and their VAT, spread by value.
  v_extra := public._stock_allocate(v_doc.extra_costs, v_net);
  v_extra_vat := public._stock_allocate(round(v_doc.extra_costs * v_doc.extra_costs_vat_rate / 100, 2), v_net);

  v_year := extract(year from v_doc.doc_date)::integer;
  insert into public.stock_doc_sequences (issuer_id, year, last_seq) values (v_doc.issuer_id, v_year, 1)
  on conflict (issuer_id, year) do update set last_seq = public.stock_doc_sequences.last_seq + 1
  returning last_seq into v_seq;
  v_number := lpad((v_year % 100)::text, 2, '0') || '-' || lpad(v_seq::text, 4, '0');

  for i in 1..n loop
    select l.*, a.product_code, a.code_type into v_line
      from public.stock_document_lines l join public.material_products a on a.id = l.article_id
     where l.id = v_ids[i];
    v_cost := v_net[i] + v_extra[i] + case when coalesce(v_vat_payer, true) then 0 else v_vat[i] + v_extra_vat[i] end;
    update public.stock_document_lines
       set line_net = v_net[i], line_vat = v_vat[i], line_extra = v_extra[i], line_extra_vat = v_extra_vat[i], line_cost = v_cost
     where id = v_line.id;
    perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, v_line.quantity, v_cost, v_doc.kind,
                                v_doc.id, v_line.id, null, null, v_doc.doc_date);
    if v_doc.kind = 'receipt' and v_line.quantity > 0 then
      -- The supplier's net price per unit after all discounts (prefills the next receipt).
      update public.material_products set last_purchase_price = round(v_net[i] / v_line.quantity, 4) where id = v_line.article_id;
    end if;
    if p_create_packages and v_line.product_code is not null then
      insert into public.material_items (
        practice_id, product_id, code_type, product_code, lot, serial, expiry_date, production_date, raw_code,
        status, warehouse_id, document_line_id
      )
      select v_doc.practice_id, v_line.article_id, v_line.code_type, v_line.product_code, v_line.lot, v_line.serial,
             v_line.expiry_date, v_line.production_date, coalesce(v_line.raw_code, v_line.product_code),
             'in_stock', v_doc.warehouse_id, v_line.id
        from generate_series(1, v_line.quantity::integer);
    end if;
    v_total_cost := v_total_cost + v_cost;
  end loop;

  update public.stock_documents
     set status = 'posted', number = v_number, year = v_year, seq = v_seq,
         total_net = (select sum(x) from unnest(v_net) x),
         total_vat = (select sum(x) from unnest(v_vat) x),
         total_extra = v_doc.extra_costs,
         total_extra_vat = (select sum(x) from unnest(v_extra_vat) x),
         total_cost = v_total_cost,
         posted_at = now(), posted_by_name = coalesce(public.current_user_display_name(), 'sistem')
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
  return v_number;
end;
$$;
revoke all on function public._post_stock_document(uuid, boolean) from public;

commit;
