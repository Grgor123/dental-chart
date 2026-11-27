-- 074: Skladišče phase 4 — inventura (stock count).
--
-- Gregor's decisions (2026-11-27): a count sheet in the app (Skladišče →
-- Inventura); a count can be saved half-done; "Potrdi" books the differences
-- — shortage out, surplus in — at the average purchase price (a surplus of an
-- article with no stock at its last purchase price). UDI-packaged articles
-- are counted by scanning / ticking each package; packages not found are
-- written off as "manjko" (discarded), so MDR traceability stays exact.
--
-- A count is a stock document of kind 'inventory'; what was counted lives in
-- stock_count_lines:
--   * an article row (item_id null, counted = what was counted) — only
--     counted articles change; an article without a row is left alone;
--   * a package row (item_id, counted null) for each package found.
-- Posting fills in expected / difference / value on the article rows.
--
-- Additive.
begin;

alter table public.stock_documents drop constraint stock_documents_kind_check;
alter table public.stock_documents add constraint stock_documents_kind_check
  check (kind in ('receipt', 'opening', 'writeoff', 'return', 'issue', 'inventory'));

alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements add constraint stock_movements_kind_check
  check (kind in ('receipt', 'opening', 'consumption', 'writeoff', 'back_to_stock', 'cancel', 'sale', 'sale_return', 'return', 'issue', 'inventory'));

create table public.stock_count_lines (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.stock_documents(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  article_id uuid not null references public.material_products(id),
  item_id uuid references public.material_items(id),
  counted numeric(12,3) check (counted is null or counted between 0 and 1000000),
  -- Set on posting (article rows).
  expected numeric(14,3),
  difference numeric(14,3),
  value numeric(14,2),
  created_at timestamptz not null default now(),
  check ((item_id is null) = (counted is not null))
);
create unique index stock_count_lines_article_idx on public.stock_count_lines(document_id, article_id) where item_id is null;
create unique index stock_count_lines_item_idx on public.stock_count_lines(document_id, item_id) where item_id is not null;
create index stock_count_lines_document_idx on public.stock_count_lines(document_id);

create or replace function public.guard_stock_count_line()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_article public.material_products%rowtype;
  v_item public.material_items%rowtype;
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  select * into v_doc from public.stock_documents
   where id = case when tg_op = 'DELETE' then old.document_id else new.document_id end;
  if tg_op = 'DELETE' then
    if found and v_doc.status <> 'draft' and not v_internal then
      raise exception 'Potrjene inventure ni mogoče spreminjati.' using errcode = '42501';
    end if;
    return old;
  end if;
  if not found or v_doc.kind <> 'inventory' then
    raise exception 'Inventure ni mogoče najti.' using errcode = '42501';
  end if;
  if not v_internal then
    if v_doc.status <> 'draft' then
      raise exception 'Potrjene inventure ni mogoče spreminjati.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.document_id <> old.document_id then
      raise exception 'Vrstice ni mogoče prestaviti.' using errcode = '22023';
    end if;
    new.expected := null; new.difference := null; new.value := null;
  end if;
  new.practice_id := v_doc.practice_id;
  select * into v_article from public.material_products where id = new.article_id;
  if not found or v_article.practice_id <> v_doc.practice_id then
    raise exception 'Artikel ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_article.issuer_id is distinct from v_doc.issuer_id then
    raise exception 'Artikel »%« pripada drugemu izdajatelju.', v_article.name using errcode = '22023';
  end if;
  if new.item_id is not null then
    select * into v_item from public.material_items where id = new.item_id;
    if not found or v_item.practice_id <> v_doc.practice_id or v_item.product_id <> new.article_id then
      raise exception 'Paket ne pripada temu artiklu.' using errcode = '42501';
    end if;
  elsif v_article.product_code is not null and new.counted <> trunc(new.counted) then
    raise exception 'Artikel »%« se vodi po paketih — štejejo se paketi.', v_article.name using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then new.created_at := now(); end if;
  return new;
end;
$$;
create trigger guard_stock_count_line_trigger
  before insert or update or delete on public.stock_count_lines
  for each row execute function public.guard_stock_count_line();

alter table public.stock_count_lines enable row level security;
create policy stock_count_lines_select on public.stock_count_lines for select using (practice_id = public.current_practice_id());
create policy stock_count_lines_insert on public.stock_count_lines for insert with check (practice_id = public.current_practice_id());
create policy stock_count_lines_update on public.stock_count_lines for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy stock_count_lines_delete on public.stock_count_lines for delete using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Document guard (as in 071, + 'inventory')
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
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if v_internal then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.kind not in ('receipt', 'writeoff', 'return', 'issue', 'inventory') then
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
    -- A count's warehouse is fixed once something is counted.
    if new.kind = 'inventory' and new.warehouse_id <> old.warehouse_id
       and exists (select 1 from public.stock_count_lines where document_id = old.id) then
      raise exception 'Skladišča ni mogoče zamenjati, ko je že kaj prešteto.' using errcode = '22023';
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

-- ---------------------------------------------------------------- Posting a count
create or replace function public._post_stock_count(p_document_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_row record;
  v_item record;
  v_expected numeric;
  v_diff numeric;
  v_value numeric;
  v_total numeric := 0;
  v_year integer;
  v_seq integer;
  v_number text;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if v_doc.status <> 'draft' then
    raise exception 'Inventura je že potrjena.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_count_lines where document_id = p_document_id and item_id is null) then
    raise exception 'Nič ni prešteto.' using errcode = '22023';
  end if;
  perform set_config('app.stock_posting', 'on', true);

  v_year := extract(year from v_doc.doc_date)::integer;
  insert into public.stock_doc_sequences (issuer_id, year, last_seq) values (v_doc.issuer_id, v_year, 1)
  on conflict (issuer_id, year) do update set last_seq = public.stock_doc_sequences.last_seq + 1
  returning last_seq into v_seq;
  v_number := lpad((v_year % 100)::text, 2, '0') || '-' || lpad(v_seq::text, 4, '0');

  for v_row in
    select l.*, a.product_code
      from public.stock_count_lines l join public.material_products a on a.id = l.article_id
     where l.document_id = p_document_id and l.item_id is null
     order by a.name
  loop
    v_value := 0;
    if v_row.product_code is not null then
      -- Packages: every package in stock here that wasn't found is a shortage.
      select count(*) into v_expected from public.material_items
       where product_id = v_row.article_id and warehouse_id = v_doc.warehouse_id and status = 'in_stock';
      v_diff := 0;
      for v_item in
        select i.id from public.material_items i
         where i.product_id = v_row.article_id and i.warehouse_id = v_doc.warehouse_id and i.status = 'in_stock'
           and not exists (select 1 from public.stock_count_lines f where f.document_id = p_document_id and f.item_id = i.id)
         for update
      loop
        update public.material_items set status = 'discarded' where id = v_item.id;
        v_value := v_value + public._stock_apply(v_doc.warehouse_id, v_row.article_id, -1, null, 'inventory',
                                                 v_doc.id, null, v_item.id, null, v_doc.doc_date);
        v_diff := v_diff - 1;
      end loop;
      update public.stock_count_lines
         set counted = v_expected + v_diff, expected = v_expected, difference = v_diff, value = v_value
       where id = v_row.id;
    else
      select coalesce(quantity, 0) into v_expected from public.stock_balances
       where warehouse_id = v_doc.warehouse_id and article_id = v_row.article_id;
      v_expected := coalesce(v_expected, 0);
      v_diff := v_row.counted - v_expected;
      if v_diff <> 0 then
        v_value := public._stock_apply(v_doc.warehouse_id, v_row.article_id, v_diff, null, 'inventory',
                                       v_doc.id, null, null, null, v_doc.doc_date);
      end if;
      update public.stock_count_lines set expected = v_expected, difference = v_diff, value = v_value where id = v_row.id;
    end if;
    v_total := v_total + v_value;
  end loop;

  update public.stock_documents
     set status = 'posted', number = v_number, year = v_year, seq = v_seq,
         total_net = 0, total_vat = 0, total_cost = v_total,
         posted_at = now(), posted_by_name = coalesce(public.current_user_display_name(), 'sistem')
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
  return v_number;
end;
$$;
revoke all on function public._post_stock_count(uuid) from public;

create or replace function public.post_stock_document(p_document_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_kind text;
begin
  select kind into v_kind from public.stock_documents where id = p_document_id and practice_id = public.current_practice_id();
  if v_kind is null then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if v_kind = 'inventory' then
    return public._post_stock_count(p_document_id);
  end if;
  if v_kind in ('writeoff', 'return', 'issue') then
    return public._post_stock_outflow(p_document_id);
  end if;
  return public._post_stock_document(p_document_id, true);
end;
$$;
revoke all on function public.post_stock_document(uuid) from public;
grant execute on function public.post_stock_document(uuid) to authenticated;

-- As in 071, plus a count: each of its movements is reversed at its value,
-- written-off packages go back on the shelf.
create or replace function public.cancel_stock_document(p_document_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_line record;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if not found or v_doc.practice_id is distinct from public.current_practice_id() then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  if v_doc.status <> 'posted' then
    raise exception 'Stornirati je mogoče le potrjen dokument.' using errcode = '22023';
  end if;
  perform set_config('app.stock_posting', 'on', true);

  if v_doc.kind = 'inventory' then
    if exists (
      select 1 from public.stock_movements m join public.material_items i on i.id = m.item_id
       where m.document_id = p_document_id and m.kind = 'inventory' and i.status <> 'discarded'
    ) then
      raise exception 'Nekateri paketi s te inventure so bili medtem spremenjeni — storno ni mogoč.' using errcode = '22023';
    end if;
    for v_line in
      select * from public.stock_movements where document_id = p_document_id and kind = 'inventory' order by created_at desc
    loop
      perform public._stock_apply(v_line.warehouse_id, v_line.article_id, -v_line.quantity, -v_line.value, 'cancel',
                                  v_doc.id, null, v_line.item_id, null, null);
      if v_line.item_id is not null then
        update public.material_items set status = 'in_stock', room_id = null where id = v_line.item_id;
      end if;
    end loop;
  elsif v_doc.kind in ('writeoff', 'return', 'issue') then
    if exists (
      select 1 from public.stock_document_lines l join public.material_items i on i.id = l.item_id
       where l.document_id = p_document_id
         and i.status <> case when v_doc.kind = 'return' then 'returned' else 'discarded' end
    ) then
      raise exception 'Nekateri paketi s tega dokumenta so bili medtem spremenjeni — storno ni mogoč.' using errcode = '22023';
    end if;
    for v_line in select * from public.stock_document_lines where document_id = p_document_id order by position, id loop
      perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, v_line.quantity, coalesce(v_line.line_cost, 0), 'cancel',
                                  v_doc.id, v_line.id, v_line.item_id, v_doc.room_id, null);
      if v_line.item_id is not null then
        update public.material_items set status = 'in_stock', room_id = null where id = v_line.item_id;
      end if;
    end loop;
  else
    if exists (
      select 1 from public.material_items i join public.stock_document_lines l on l.id = i.document_line_id
       where l.document_id = p_document_id and i.status <> 'in_stock'
    ) then
      raise exception 'Nekateri paketi iz tega dokumenta so že odprti, porabljeni ali zavrženi — storno ni mogoč.' using errcode = '22023';
    end if;
    for v_line in select * from public.stock_document_lines where document_id = p_document_id order by position, id loop
      perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, -v_line.quantity, -coalesce(v_line.line_cost, 0), 'cancel',
                                  v_doc.id, v_line.id, null, null, null);
    end loop;
    delete from public.stock_document_lines l
     using public.material_items i, public.stock_document_lines r
     where l.item_id = i.id and r.id = i.document_line_id and r.document_id = p_document_id
       and l.document_id <> p_document_id;
    -- Found-package rows of a draft count go with the packages too.
    delete from public.stock_count_lines c
     using public.material_items i, public.stock_document_lines r
     where c.item_id = i.id and r.id = i.document_line_id and r.document_id = p_document_id;
    delete from public.material_items i using public.stock_document_lines l
     where l.id = i.document_line_id and l.document_id = p_document_id;
  end if;

  update public.stock_documents
     set status = 'cancelled', cancelled_at = now(), cancelled_by_name = public.current_user_display_name()
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
end;
$$;
revoke all on function public.cancel_stock_document(uuid) from public;
grant execute on function public.cancel_stock_document(uuid) to authenticated;

commit;
