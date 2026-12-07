-- 083: a receipt line of an article kept by quantity keeps its LOT, expiry
-- and serial (Gregor, 2026-12-07). Until now the database dropped them —
-- such articles had no LOT by design (068). With the supplier's delivery
-- note code (081) one scan brings LOT and expiry for every delivered line,
-- and they should stay for traceability (Sledljivost → Dobave finds them by
-- LOT). Nothing else changes: no packages are made for quantity articles,
-- stock stays a quantity. Outflow documents (Odpis / Vračilo / Poraba) still
-- carry no LOT for quantity articles.
-- guard_stock_document_line() as in 071, except the receipt branch.
begin;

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
    -- (083) a quantity article keeps the LOT / expiry / SN it came with (from
    -- the supplier's delivery note code) — traceability of supplies; no
    -- packages are made from them. Only the raw package code is dropped.
    new.raw_code := null;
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

commit;
