-- 072: Scan codes for articles kept by quantity.
--
-- Gregor (2026-11-26): everyday consumables (gloves, disinfecting wipes …)
-- carry an HIBC / GS1 code too — often the product only, no LOT or expiry
-- (e.g. Metrex wipes: +H97147311600B). They aren't part of MDR, but their
-- stock should be tracked so they're ordered on time. Such an article stays
-- "by quantity" and simply remembers its code in scan_code
-- ("<gs1|hibc>:<product code>", as udi.ts reads it), so scanning finds it on a
-- receipt, a write-off or a sale. product_code keeps meaning "kept in
-- packages (LOT, expiry, MDR)".
--
-- One code belongs to one article: a code can't be both one article's UDI-DI
-- and another's scan code. article_to_quantity() switches a packaged article
-- that never had a package to quantity (its code moves to scan_code).
--
-- Additive.
begin;

alter table public.material_products
  add column scan_code text check (scan_code is null or length(scan_code) between 3 and 80);
create unique index material_products_scan_code_idx on public.material_products(practice_id, scan_code) where scan_code is not null;

-- As in 068, plus the scan code rules.
create or replace function public.prepare_material_product()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_other text;
begin
  if new.issuer_id is null then
    select id into new.issuer_id from public.issuers where practice_id = new.practice_id and is_default;
  elsif not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if new.practice_id <> old.practice_id then
      raise exception 'Artikla ni mogoče prestaviti v drugo ordinacijo.' using errcode = '42501';
    end if;
    if new.issuer_id is distinct from old.issuer_id
       and exists (select 1 from public.stock_document_lines where article_id = old.id) then
      raise exception 'Artikel je že na dokumentih skladišča — izdajatelja ni mogoče zamenjati.' using errcode = '22023';
    end if;
    -- The UDI code identifies scanned packages: fixed once set (except the
    -- switch to quantity below).
    if old.product_code is not null and coalesce(current_setting('app.article_convert', true), '') <> 'on' then
      new.code_type := old.code_type;
      new.product_code := old.product_code;
    end if;
  end if;
  if new.product_code is null then
    new.track_mdr := false;
    new.single_use := false;
  end if;
  new.scan_code := nullif(trim(new.scan_code), '');
  if new.scan_code is not null and new.product_code is not null then
    raise exception 'Artikel s kodo UDI se vodi po paketih — druge kode ni mogoče dodati.' using errcode = '22023';
  end if;
  if new.scan_code is not null then
    select name into v_other from public.material_products
     where practice_id = new.practice_id and id <> new.id and code_type || ':' || product_code = new.scan_code;
    if v_other is not null then
      raise exception 'To kodo ima artikel »%«, ki se vodi po paketih.', v_other using errcode = '22023';
    end if;
  end if;
  if new.product_code is not null then
    select name into v_other from public.material_products
     where practice_id = new.practice_id and id <> new.id and scan_code = new.code_type || ':' || new.product_code;
    if v_other is not null then
      raise exception 'To kodo ima artikel »%«, ki se vodi po količini — porabo vnesite v Skladišče → Zaloga → Odpiši.', v_other using errcode = '22023';
    end if;
  end if;
  new.sku := nullif(trim(new.sku), '');
  new.location := nullif(trim(new.location), '');
  new.unit := trim(new.unit);
  return new;
end;
$$;

-- A packaged article that never had a package → kept by quantity.
create or replace function public.article_to_quantity(p_article_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.material_products%rowtype;
begin
  select * into v from public.material_products where id = p_article_id and practice_id = public.current_practice_id() for update;
  if not found then
    raise exception 'Artikla ni mogoče najti.' using errcode = '42501';
  end if;
  if v.product_code is null then
    return;
  end if;
  if exists (select 1 from public.material_items where product_id = v.id)
     or exists (select 1 from public.stock_document_lines where article_id = v.id) then
    raise exception 'Artikel že ima pakete ali dokumente — vodi se po paketih in ga ni mogoče preklopiti.' using errcode = '22023';
  end if;
  perform set_config('app.article_convert', 'on', true);
  update public.material_products
     set scan_code = code_type || ':' || product_code, code_type = null, product_code = null
   where id = v.id;
  perform set_config('app.article_convert', 'off', true);
end;
$$;
revoke all on function public.article_to_quantity(uuid) from public, anon;
grant execute on function public.article_to_quantity(uuid) to authenticated;

commit;
