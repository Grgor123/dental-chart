-- 071: Skladišče phase 3 — documents that take stock out.
--
-- Gregor's decisions (2026-11-26):
--   * Odpis (writeoff) — damaged, expired, lost, sample/gift, own use, other;
--   * Vračilo dobavitelju (return) — to a supplier;
--   * Poraba (issue) — consumables kept by quantity (gloves, cotton rolls …)
--     taken into use in an ordinacija.
--   * Everything leaves at the average purchase price (also a return — the
--     supplier's credit note isn't tracked, no payment tracking).
--   * Packaged (UDI) articles on Odpis / Vračilo: the exact package is scanned
--     or picked (one line per package); posting marks it discarded / returned,
--     so MDR traceability stays exact. Poraba is for quantity articles only
--     (a package is taken into use by opening it, as before).
--   * No room transfers between warehouses for now.
--   * Unlike a sale, these documents never take stock below zero.
--
-- Additive.
begin;

-- ---------------------------------------------------------------- Columns
alter table public.stock_documents drop constraint stock_documents_kind_check;
alter table public.stock_documents add constraint stock_documents_kind_check
  check (kind in ('receipt', 'opening', 'writeoff', 'return', 'issue'));
alter table public.stock_documents
  add column reason text check (reason is null or reason in ('damaged', 'expired', 'lost', 'sample', 'own_use', 'other')),
  add column room_id uuid references public.rooms(id);

alter table public.stock_document_lines
  add column item_id uuid references public.material_items(id);
create unique index stock_document_lines_item_idx on public.stock_document_lines(document_id, item_id) where item_id is not null;

alter table public.stock_movements drop constraint stock_movements_kind_check;
alter table public.stock_movements add constraint stock_movements_kind_check
  check (kind in ('receipt', 'opening', 'consumption', 'writeoff', 'back_to_stock', 'cancel', 'sale', 'sale_return', 'return', 'issue'));

alter table public.material_items drop constraint material_items_status_check;
alter table public.material_items add constraint material_items_status_check
  check (status in ('in_stock', 'open', 'used_up', 'discarded', 'returned'));

-- ---------------------------------------------------------------- Guards
-- As in 069; browsers may now create the three outflow documents too.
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
    if new.kind not in ('receipt', 'writeoff', 'return', 'issue') then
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

-- As in 069, plus: on an outflow document a packaged article names its
-- package (item_id, quantity 1, details copied from the package); a quantity
-- article has none. Poraba takes quantity articles only.
create or replace function public.guard_stock_document_line()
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

  if v_doc.kind in ('writeoff', 'return', 'issue') then
    new.unit_price := 0; new.discount_percent := 0; new.vat_rate := 0; new.net_amount := null;
    if v_article.product_code is null then
      new.item_id := null;
      new.lot := null; new.serial := null; new.expiry_date := null; new.production_date := null; new.raw_code := null;
    else
      if v_doc.kind = 'issue' then
        raise exception 'Paket »%« se v porabo vzame z odpiranjem (Materiali → Zaloga), ne s porabo.', v_article.name using errcode = '22023';
      end if;
      if new.item_id is null then
        raise exception 'Artikel »%« se vodi po paketih — skenirajte ali izberite paket.', v_article.name using errcode = '22023';
      end if;
      select * into v_item from public.material_items where id = new.item_id;
      if not found or v_item.practice_id <> v_doc.practice_id or v_item.product_id <> new.article_id then
        raise exception 'Paket ne pripada temu artiklu.' using errcode = '42501';
      end if;
      if not v_internal and (v_item.status <> 'in_stock' or v_item.warehouse_id is distinct from v_doc.warehouse_id) then
        raise exception 'Paket »%« (LOT %) ni na zalogi v tem skladišču.', v_article.name, coalesce(v_item.lot, '—') using errcode = '22023';
      end if;
      new.quantity := 1;
      new.lot := v_item.lot; new.serial := v_item.serial; new.expiry_date := v_item.expiry_date;
      new.production_date := v_item.production_date; new.raw_code := v_item.raw_code;
    end if;
    return new;
  end if;

  new.item_id := null;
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

-- ---------------------------------------------------------------- Packages
-- As in 068, plus: "returned" (to the supplier) is set only by posting a
-- Vračilo, and a returned package can't be opened, used or discarded.
create or replace function public.prepare_material_item()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_internal boolean := coalesce(current_setting('app.stock_posting', true), '') = 'on';
begin
  if not exists (select 1 from public.material_products where id = new.product_id and practice_id = new.practice_id) then
    raise exception 'Izdelek ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not v_internal then
    if new.status = 'returned' and (tg_op = 'INSERT' or old.status <> 'returned') then
      raise exception 'Paket se dobavitelju vrne z dokumentom »Vračilo dobavitelju« (Skladišče → Dokumenti).' using errcode = '22023';
    end if;
    if tg_op = 'UPDATE' and old.status = 'returned' and new.status <> 'returned' then
      raise exception 'Paket je bil vrnjen dobavitelju — ni ga mogoče odpreti ali porabiti.' using errcode = '22023';
    end if;
  end if;
  if tg_op = 'INSERT' then
    new.received_at := now();
    new.received_by_name := public.current_user_display_name();
    new.expiry_warned_at := null;
    new.expired_warned_at := null;
    if not v_internal then
      new.warehouse_id := null;
      new.document_line_id := null;
    end if;
    if new.status = 'in_stock' then
      new.opened_at := null; new.opened_by_name := null; new.closed_at := null; new.closed_by_name := null;
    end if;
  else
    if new.practice_id <> old.practice_id then
      raise exception 'Paketa ni mogoče prestaviti v drugo ordinacijo.' using errcode = '42501';
    end if;
    new.received_at := old.received_at;
    new.received_by_name := old.received_by_name;
    new.product_id := old.product_id; new.code_type := old.code_type; new.product_code := old.product_code;
    new.lot := old.lot; new.serial := old.serial; new.expiry_date := old.expiry_date;
    new.production_date := old.production_date; new.raw_code := old.raw_code;
    if not v_internal then
      new.warehouse_id := old.warehouse_id;
      new.document_line_id := old.document_line_id;
    end if;
    if auth.uid() is not null then
      new.expiry_warned_at := old.expiry_warned_at;
      new.expired_warned_at := old.expired_warned_at;
    end if;
  end if;
  if new.status = 'in_stock' then
    new.opened_at := null; new.opened_by_name := null; new.closed_at := null; new.closed_by_name := null;
  elsif new.status = 'open' then
    if tg_op = 'INSERT' or old.status <> 'open' then
      new.opened_at := now();
      new.opened_by_name := public.current_user_display_name();
    else
      new.opened_at := old.opened_at; new.opened_by_name := old.opened_by_name;
    end if;
    new.closed_at := null; new.closed_by_name := null;
  else
    if tg_op = 'INSERT' or old.status not in ('used_up', 'discarded', 'returned') then
      new.closed_at := now();
      new.closed_by_name := public.current_user_display_name();
    else
      new.closed_at := old.closed_at; new.closed_by_name := old.closed_by_name;
    end if;
    if tg_op = 'UPDATE' then
      new.opened_at := old.opened_at; new.opened_by_name := old.opened_by_name;
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------- Posting
-- An outflow document: numbers it, takes every line out at the average price
-- (never below zero), marks its packages discarded / returned.
create or replace function public._post_stock_outflow(p_document_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_line record;
  v_item public.material_items%rowtype;
  v_value numeric;
  v_movement text;
  v_year integer;
  v_seq integer;
  v_number text;
  v_total numeric := 0;
begin
  select * into v_doc from public.stock_documents where id = p_document_id for update;
  if v_doc.status <> 'draft' then
    raise exception 'Dokument je že potrjen.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.stock_document_lines where document_id = p_document_id) then
    raise exception 'Dokument nima vrstic.' using errcode = '22023';
  end if;
  if v_doc.kind = 'return' and v_doc.supplier_id is null then
    raise exception 'Izberite dobavitelja, ki mu blago vračate.' using errcode = '22023';
  end if;
  if v_doc.kind = 'writeoff' and v_doc.reason is null then
    raise exception 'Izberite razlog odpisa.' using errcode = '22023';
  end if;
  if v_doc.kind = 'issue' and v_doc.room_id is null then
    raise exception 'Izberite ordinacijo, v katero gre material.' using errcode = '22023';
  end if;
  v_movement := v_doc.kind;  -- 'writeoff' / 'return' / 'issue'
  perform set_config('app.stock_posting', 'on', true);

  v_year := extract(year from v_doc.doc_date)::integer;
  insert into public.stock_doc_sequences (issuer_id, year, last_seq) values (v_doc.issuer_id, v_year, 1)
  on conflict (issuer_id, year) do update set last_seq = public.stock_doc_sequences.last_seq + 1
  returning last_seq into v_seq;
  v_number := lpad((v_year % 100)::text, 2, '0') || '-' || lpad(v_seq::text, 4, '0');

  for v_line in
    select * from public.stock_document_lines where document_id = p_document_id order by position, id
  loop
    if v_line.item_id is not null then
      select * into v_item from public.material_items where id = v_line.item_id for update;
      if v_item.status <> 'in_stock' or v_item.warehouse_id is distinct from v_doc.warehouse_id then
        raise exception 'Paket (LOT %) ni več na zalogi v tem skladišču — odstranite ga z dokumenta.', coalesce(v_item.lot, '—') using errcode = '22023';
      end if;
      update public.material_items
         set status = case when v_doc.kind = 'return' then 'returned' else 'discarded' end
       where id = v_item.id;
    end if;
    v_value := public._stock_apply(v_doc.warehouse_id, v_line.article_id, -v_line.quantity, null, v_movement,
                                   v_doc.id, v_line.id, v_line.item_id, v_doc.room_id, v_doc.doc_date);
    update public.stock_document_lines set line_net = 0, line_vat = 0, line_cost = -v_value where id = v_line.id;
    v_total := v_total - v_value;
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
revoke all on function public._post_stock_outflow(uuid) from public;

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
  if v_kind in ('writeoff', 'return', 'issue') then
    return public._post_stock_outflow(p_document_id);
  end if;
  return public._post_stock_document(p_document_id, true);
end;
$$;
revoke all on function public.post_stock_document(uuid) from public;
grant execute on function public.post_stock_document(uuid) to authenticated;

-- As in 068 for a receipt; an outflow document's stock comes back at the value
-- it left with and its packages go back on the shelf.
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

  if v_doc.kind in ('writeoff', 'return', 'issue') then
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
    -- These packages are all still in stock, so only a DRAFT outflow document
    -- can name one: drop those lines before the packages go.
    delete from public.stock_document_lines l
     using public.material_items i, public.stock_document_lines r
     where l.item_id = i.id and r.id = i.document_line_id and r.document_id = p_document_id
       and l.document_id <> p_document_id;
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
