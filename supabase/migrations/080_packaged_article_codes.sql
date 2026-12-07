-- 080: extra codes (EAN, a product-only GS1 / HIBC code) also for articles kept
-- in packages (Gregor, 2026-12-04). A product often carries both a UDI
-- DataMatrix and a retail EAN (seen on Zeiss lenses: the EAN and the
-- DataMatrix GTIN differ). The UDI stays the article's own code (product_code)
-- and is still what receiving / opening / MDR need, because only it carries
-- LOT and expiry; an extra code on a packaged article only FINDS the article
-- (Poglej artikel shows it; receipt / count / write-off ask for the UDI).
-- One code = one article still holds (_article_code_owner, unchanged).
begin;

create or replace function public.prepare_article_code()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_article public.material_products%rowtype;
  v_owner text;
begin
  select * into v_article from public.material_products where id = new.article_id;
  if not found or v_article.practice_id <> new.practice_id then
    raise exception 'Artikel ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  v_owner := public._article_code_owner(new.practice_id, new.code, new.article_id);
  if v_owner is not null then
    raise exception 'To kodo že ima artikel »%«.', v_owner using errcode = '22023';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by_name := public.current_user_display_name();
  end if;
  return new;
end;
$$;

commit;
