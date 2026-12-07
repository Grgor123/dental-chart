-- 081: reading a supplier's delivery note code (Gregor, 2026-12-07).
-- Dentalversender prints an ISO 15434 DataMatrix (DESADV) on its delivery
-- notes: delivery note number, our customer number, and per line its own
-- article number, quantity, LOT, expiry and serial. To fill a receipt from it
-- the app must know
--   * which supplier a note is from: suppliers.customer_number = our customer
--     number with that supplier (the code's "9V");
--   * which of our articles a supplier's article number is:
--     supplier_article_codes, remembered the first time staff pick the article.
begin;

alter table public.suppliers
  add column if not exists customer_number text
    check (customer_number is null or length(customer_number) between 1 and 40);

create table if not exists public.supplier_article_codes (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  supplier_id uuid not null references public.suppliers(id) on delete cascade,
  supplier_code text not null check (length(supplier_code) between 1 and 60),
  article_id uuid not null references public.material_products(id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by_name text
);
create unique index if not exists supplier_article_codes_code_idx
  on public.supplier_article_codes(practice_id, supplier_id, supplier_code);
create index if not exists supplier_article_codes_article_idx on public.supplier_article_codes(article_id);

-- Supplier and article must belong to the row's practice.
create or replace function public.prepare_supplier_article_code()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.suppliers where id = new.supplier_id and practice_id = new.practice_id) then
    raise exception 'Dobavitelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.material_products where id = new.article_id and practice_id = new.practice_id) then
    raise exception 'Artikel ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  new.supplier_code := trim(new.supplier_code);
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by_name := public.current_user_display_name();
  end if;
  return new;
end;
$$;
drop trigger if exists prepare_supplier_article_code_trigger on public.supplier_article_codes;
create trigger prepare_supplier_article_code_trigger
  before insert or update on public.supplier_article_codes
  for each row execute function public.prepare_supplier_article_code();

alter table public.supplier_article_codes enable row level security;
drop policy if exists supplier_article_codes_select on public.supplier_article_codes;
drop policy if exists supplier_article_codes_insert on public.supplier_article_codes;
drop policy if exists supplier_article_codes_update on public.supplier_article_codes;
drop policy if exists supplier_article_codes_delete on public.supplier_article_codes;
create policy supplier_article_codes_select on public.supplier_article_codes for select
  using (practice_id = public.current_practice_id());
create policy supplier_article_codes_insert on public.supplier_article_codes for insert
  with check (practice_id = public.current_practice_id());
create policy supplier_article_codes_update on public.supplier_article_codes for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy supplier_article_codes_delete on public.supplier_article_codes for delete
  using (practice_id = public.current_practice_id());

commit;
