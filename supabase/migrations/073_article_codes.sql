-- 073: Several barcodes per article.
--
-- Gregor (2026-11-27): the same consumable (e.g. gloves S, 200 pcs) comes
-- from several producers, each with its own barcode — they should all count
-- as the one article. article_codes holds any number of extra codes for an
-- article kept by quantity (a packaged article is identified by its own UDI).
--
-- Codes are stored normalised, the same way the app compares them:
--   'gs1:<GTIN-14>'  — an EAN-8/12/13 and the GTIN inside a GS1 DataMatrix are
--                      the same number once padded to 14 digits, so a box's
--                      linear EAN and its DataMatrix find the same article;
--   'hibc:<LIC + product + unit>'.
-- One code belongs to one article: not another's EAN, scan code, UDI-DI or
-- extra code (checked both ways).
--
-- Additive.
begin;

create table public.article_codes (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  article_id uuid not null references public.material_products(id) on delete cascade,
  code text not null check (code ~ '^(gs1|hibc):.{3,76}$'),
  note text check (note is null or length(note) <= 100),
  created_at timestamptz not null default now(),
  created_by_name text
);
create unique index article_codes_code_idx on public.article_codes(practice_id, code);
create index article_codes_article_idx on public.article_codes(article_id);

-- Which article (other than p_except) holds this normalised code, if any.
create or replace function public._article_code_owner(p_practice uuid, p_code text, p_except uuid)
returns text language sql stable security definer set search_path = public, pg_temp as $$
  select name from (
    select p.name from public.material_products p
     where p.practice_id = p_practice and p.id is distinct from p_except
       and (p.scan_code = p_code
            or (p.ean is not null and 'gs1:' || lpad(p.ean, 14, '0') = p_code)
            or (p.product_code is not null and p.code_type || ':' || p.product_code = p_code))
    union all
    select p.name from public.article_codes c join public.material_products p on p.id = c.article_id
     where c.practice_id = p_practice and c.code = p_code and c.article_id is distinct from p_except
  ) x limit 1
$$;
revoke all on function public._article_code_owner(uuid, text, uuid) from public, anon, authenticated;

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
  if v_article.product_code is not null then
    raise exception 'Artikel »%« se vodi po paketih (koda UDI) — dodatne kode ima le artikel, ki se vodi po količini.', v_article.name using errcode = '22023';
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
create trigger prepare_article_code_trigger
  before insert or update on public.article_codes
  for each row execute function public.prepare_article_code();

alter table public.article_codes enable row level security;
create policy article_codes_select on public.article_codes for select using (practice_id = public.current_practice_id());
create policy article_codes_insert on public.article_codes for insert with check (practice_id = public.current_practice_id());
create policy article_codes_update on public.article_codes for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy article_codes_delete on public.article_codes for delete using (practice_id = public.current_practice_id());

-- An article's own EAN / scan code / UDI-DI may not be another article's extra code.
create or replace function public.check_article_own_codes()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_owner text;
begin
  select p.name into v_owner
    from public.article_codes c join public.material_products p on p.id = c.article_id
   where c.practice_id = new.practice_id and c.article_id <> new.id
     and c.code in (
       new.scan_code,
       case when new.ean is not null then 'gs1:' || lpad(new.ean, 14, '0') end,
       case when new.product_code is not null then new.code_type || ':' || new.product_code end
     )
   limit 1;
  if v_owner is not null then
    raise exception 'To kodo že ima artikel »%« (kot dodatno kodo).', v_owner using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger z_check_article_own_codes_trigger
  before insert or update of ean, scan_code, product_code on public.material_products
  for each row execute function public.check_article_own_codes();

commit;
