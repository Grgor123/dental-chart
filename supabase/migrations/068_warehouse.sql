-- 068: Skladišče, phase 1 (Gregor, 2026-11-24) — supply-side stock for
-- consumables and for goods sold by an issuer (e.g. the zavod).
--
--   material_products   becomes the article catalogue (Artikli): every article
--                       belongs to an issuer (whose stock it is) and gains a
--                       šifra, unit, EAN, sale price + VAT, "za prodajo" /
--                       "potrošni material", minimum stock, location. An
--                       article with a UDI code (product_code) is kept in
--                       packages with LOT / expiry / serial (material_items,
--                       MDR as before); one without (most goods for sale) is
--                       kept by quantity only.
--   suppliers           Dobavitelji.
--   warehouses          Skladišča, each belonging to one issuer; every issuer
--                       gets "Glavno skladišče".
--   stock_documents     numbered per issuer and year (26-0001); phase 1:
--   + _lines            'receipt' (Prevzem from a supplier) and 'opening'
--                       (Začetno stanje). Drafts are edited freely; posting
--                       (post_stock_document) books them and can't be undone
--                       except by cancelling (cancel_stock_document) while
--                       nothing from it has been used.
--   stock_movements     the immutable ledger (Dnevnik): one row per change of
--                       stock, with its value.
--   stock_balances      current quantity + value per warehouse and article.
--
-- Valuation: weighted average purchase price per warehouse (Gregor). The
-- value of a receipt line is its net amount, plus the VAT when the issuer is
-- not a VAT payer (it can't deduct the supplier's VAT — Gregor).
--
-- Packages (material_items) received through a document carry its warehouse
-- and line; when such a package leaves stock (opened, used on a patient,
-- discarded) one unit goes out of stock at the average price, and back in
-- when it returns. Packages received before this migration are booked as one
-- posted 'opening' document per issuer, at value 0.
--
-- Additive.
begin;

-- ---------------------------------------------------------------- Articles
alter table public.material_products
  alter column code_type drop not null,
  alter column product_code drop not null,
  add column issuer_id uuid references public.issuers(id),
  add column sku text check (sku is null or length(trim(sku)) between 1 and 40),
  add column unit text not null default 'kos' check (length(trim(unit)) between 1 and 20),
  add column ean text check (ean is null or ean ~ '^[0-9]{8,14}$'),
  add column sale_price numeric(10,2) check (sale_price is null or sale_price >= 0),
  add column vat_rate numeric(4,1) not null default 0 check (vat_rate between 0 and 100),
  add column for_sale boolean not null default false,
  add column consumable boolean not null default true,
  add column min_stock numeric(12,3) check (min_stock is null or min_stock >= 0),
  add column location text check (location is null or length(location) <= 60),
  add column last_purchase_price numeric(12,4),   -- supplier's net unit price on the last receipt
  add column archived_at timestamptz,
  add constraint material_products_code_pair check ((code_type is null) = (product_code is null));
create index material_products_issuer_idx on public.material_products(issuer_id);
create unique index material_products_sku_idx on public.material_products(issuer_id, lower(sku)) where sku is not null;
create unique index material_products_ean_idx on public.material_products(issuer_id, ean) where ean is not null;

update public.material_products p
   set issuer_id = i.id
  from public.issuers i
 where i.practice_id = p.practice_id and i.is_default and p.issuer_id is null;

-- Issuer: the default one when not given, must belong to the practice, and
-- can't change once the article is on a document. No UDI code = no MDR.
create or replace function public.prepare_material_product()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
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
    -- The UDI code identifies scanned packages: fixed once set.
    if old.product_code is not null then
      new.code_type := old.code_type;
      new.product_code := old.product_code;
    end if;
  end if;
  if new.product_code is null then
    new.track_mdr := false;
    new.single_use := false;
  end if;
  new.sku := nullif(trim(new.sku), '');
  new.location := nullif(trim(new.location), '');
  new.unit := trim(new.unit);
  return new;
end;
$$;
create trigger prepare_material_product_trigger
  before insert or update on public.material_products
  for each row execute function public.prepare_material_product();

-- ---------------------------------------------------------------- Suppliers
create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  name text not null check (length(trim(name)) between 1 and 200),
  tax_number text check (tax_number is null or length(tax_number) <= 20),
  vat_registered boolean not null default true,
  address text check (address is null or length(address) <= 200),
  postal_code text check (postal_code is null or length(postal_code) <= 20),
  city text check (city is null or length(city) <= 100),
  country text not null default 'SI' check (length(country) between 2 and 60),
  email text check (email is null or length(email) <= 200),
  phone text check (phone is null or length(phone) <= 40),
  note text check (note is null or length(note) <= 1000),
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index suppliers_practice_idx on public.suppliers(practice_id);
alter table public.suppliers enable row level security;
create policy suppliers_select on public.suppliers for select using (practice_id = public.current_practice_id());
create policy suppliers_insert on public.suppliers for insert with check (practice_id = public.current_practice_id());
create policy suppliers_update on public.suppliers for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
-- Archived, never deleted (documents point at them).

-- ---------------------------------------------------------------- Warehouses
create table public.warehouses (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  issuer_id uuid not null references public.issuers(id),
  name text not null check (length(trim(name)) between 1 and 100),
  note text check (note is null or length(note) <= 500),
  sort_order integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index warehouses_issuer_idx on public.warehouses(issuer_id);

create or replace function public.prepare_warehouse()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'Izdajatelj ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' then
    if new.practice_id <> old.practice_id or new.issuer_id <> old.issuer_id then
      raise exception 'Skladišča ni mogoče prestaviti k drugemu izdajatelju.' using errcode = '22023';
    end if;
    if new.archived_at is not null and old.archived_at is null
       and exists (select 1 from public.stock_balances where warehouse_id = old.id and quantity <> 0) then
      raise exception 'V skladišču je še zaloga — arhivirati ga ni mogoče.' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$$;
create trigger prepare_warehouse_trigger
  before insert or update on public.warehouses
  for each row execute function public.prepare_warehouse();

alter table public.warehouses enable row level security;
create policy warehouses_select on public.warehouses for select using (practice_id = public.current_practice_id());
create policy warehouses_insert on public.warehouses for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy warehouses_update on public.warehouses for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

-- Every issuer gets a main warehouse.
create or replace function public.create_issuer_warehouse()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  insert into public.warehouses (practice_id, issuer_id, name) values (new.practice_id, new.id, 'Glavno skladišče');
  return null;
end;
$$;
create trigger create_issuer_warehouse_trigger
  after insert on public.issuers
  for each row execute function public.create_issuer_warehouse();
insert into public.warehouses (practice_id, issuer_id, name)
select practice_id, id, 'Glavno skladišče' from public.issuers;

-- ---------------------------------------------------------------- Documents
create table public.stock_documents (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  issuer_id uuid not null references public.issuers(id),
  warehouse_id uuid not null references public.warehouses(id),
  kind text not null check (kind in ('receipt', 'opening')),
  status text not null default 'draft' check (status in ('draft', 'posted', 'cancelled')),
  number text,
  year integer,
  seq integer,
  doc_date date not null default (now() at time zone 'Europe/Ljubljana')::date,
  supplier_id uuid references public.suppliers(id),
  supplier_doc_number text check (supplier_doc_number is null or length(supplier_doc_number) <= 60),
  supplier_doc_date date,
  note text check (note is null or length(note) <= 2000),
  total_net numeric(12,2),
  total_vat numeric(12,2),
  total_cost numeric(12,2),
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  posted_at timestamptz,
  posted_by_name text,
  cancelled_at timestamptz,
  cancelled_by_name text
);
create index stock_documents_issuer_idx on public.stock_documents(issuer_id, doc_date desc);
create unique index stock_documents_number_idx on public.stock_documents(issuer_id, year, seq) where seq is not null;

create table public.stock_document_lines (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.stock_documents(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  position integer not null default 0,
  article_id uuid not null references public.material_products(id),
  quantity numeric(12,3) not null check (quantity > 0 and quantity <= 100000),
  unit_price numeric(12,4) not null default 0 check (unit_price >= 0),   -- supplier's net price per unit
  discount_percent numeric(5,2) not null default 0 check (discount_percent between 0 and 100),
  vat_rate numeric(4,1) not null default 0 check (vat_rate between 0 and 100),
  lot text check (lot is null or length(lot) <= 40),
  serial text check (serial is null or length(serial) <= 40),
  expiry_date date,
  production_date date,
  raw_code text check (raw_code is null or length(raw_code) <= 300),
  -- Set on posting.
  line_net numeric(12,2),
  line_vat numeric(12,2),
  line_cost numeric(12,2)
);
create index stock_document_lines_document_idx on public.stock_document_lines(document_id, position);
create index stock_document_lines_article_idx on public.stock_document_lines(article_id);
create index stock_document_lines_lot_idx on public.stock_document_lines(practice_id, lot) where lot is not null;

create table public.stock_doc_sequences (
  issuer_id uuid not null references public.issuers(id),
  year integer not null,
  last_seq integer not null default 0,
  primary key (issuer_id, year)
);
alter table public.stock_doc_sequences enable row level security;  -- no policies: functions only

create table public.stock_balances (
  warehouse_id uuid not null references public.warehouses(id),
  article_id uuid not null references public.material_products(id),
  practice_id uuid not null references public.practices(id),
  issuer_id uuid not null references public.issuers(id),
  quantity numeric(14,3) not null default 0,
  value numeric(14,2) not null default 0,
  primary key (warehouse_id, article_id)
);
create index stock_balances_issuer_idx on public.stock_balances(issuer_id, article_id);
alter table public.stock_balances enable row level security;
create policy stock_balances_select on public.stock_balances for select using (practice_id = public.current_practice_id());

create table public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  issuer_id uuid not null references public.issuers(id),
  warehouse_id uuid not null references public.warehouses(id),
  article_id uuid not null references public.material_products(id),
  kind text not null check (kind in ('receipt', 'opening', 'consumption', 'writeoff', 'back_to_stock', 'cancel')),
  quantity numeric(14,3) not null,          -- + in, − out
  value numeric(14,2) not null,             -- + in, − out
  quantity_after numeric(14,3) not null,    -- warehouse balance after this movement
  value_after numeric(14,2) not null,
  document_id uuid references public.stock_documents(id),
  line_id uuid references public.stock_document_lines(id),
  item_id uuid references public.material_items(id) on delete set null,
  room_id uuid references public.rooms(id) on delete set null,
  occurred_on date not null,
  created_at timestamptz not null default now(),
  created_by_name text
);
create index stock_movements_article_idx on public.stock_movements(article_id, occurred_on, created_at);
create index stock_movements_issuer_idx on public.stock_movements(issuer_id, occurred_on);
alter table public.stock_movements enable row level security;
create policy stock_movements_select on public.stock_movements for select using (practice_id = public.current_practice_id());

-- Packages know where they came from.
alter table public.material_items
  add column warehouse_id uuid references public.warehouses(id),
  add column document_line_id uuid references public.stock_document_lines(id);
create index material_items_line_idx on public.material_items(document_line_id);

-- ---------------------------------------------------------------- Guards
-- Browsers create and edit DRAFT receipts only; posting, numbers, totals and
-- cancelling go through the functions below (flag app.stock_posting).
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
    new.number := null; new.year := null; new.seq := null;
    new.total_net := null; new.total_vat := null; new.total_cost := null;
    new.posted_at := null; new.posted_by_name := null; new.cancelled_at := null; new.cancelled_by_name := null;
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
    return new;
  end if;
  if old.status <> 'draft' then
    raise exception 'Potrjenega dokumenta ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if new.practice_id <> old.practice_id or new.issuer_id <> old.issuer_id or new.kind <> old.kind then
    raise exception 'Izdajatelja in vrste dokumenta ni mogoče spremeniti.' using errcode = '22023';
  end if;
  new.status := 'draft';
  new.number := null; new.year := null; new.seq := null;
  new.total_net := null; new.total_vat := null; new.total_cost := null;
  new.posted_at := null; new.posted_by_name := null; new.cancelled_at := null; new.cancelled_by_name := null;
  new.created_at := old.created_at; new.created_by := old.created_by; new.created_by_name := old.created_by_name;
  return new;
end;
$$;
create trigger guard_stock_document_trigger
  before insert or update or delete on public.stock_documents
  for each row execute function public.guard_stock_document();

alter table public.stock_documents enable row level security;
create policy stock_documents_select on public.stock_documents for select using (practice_id = public.current_practice_id());
create policy stock_documents_insert on public.stock_documents for insert with check (practice_id = public.current_practice_id());
create policy stock_documents_update on public.stock_documents for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy stock_documents_delete on public.stock_documents for delete
  using (practice_id = public.current_practice_id() and status = 'draft');
create trigger audit_stock_documents after insert or update or delete on public.stock_documents
  for each row execute function public.audit_row_change();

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
    -- A draft's lines go with it; a posted document's lines stay.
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
    new.line_net := null; new.line_vat := null; new.line_cost := null;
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
    -- Kept by quantity: no package details.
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
create trigger guard_stock_document_line_trigger
  before insert or update or delete on public.stock_document_lines
  for each row execute function public.guard_stock_document_line();

alter table public.stock_document_lines enable row level security;
create policy stock_document_lines_select on public.stock_document_lines for select using (practice_id = public.current_practice_id());
create policy stock_document_lines_insert on public.stock_document_lines for insert with check (practice_id = public.current_practice_id());
create policy stock_document_lines_update on public.stock_document_lines for update
  using (practice_id = public.current_practice_id()) with check (practice_id = public.current_practice_id());
create policy stock_document_lines_delete on public.stock_document_lines for delete using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Ledger core
-- One change of stock: updates the warehouse balance and writes the movement.
-- p_value null = at the average price (out) / the average or last purchase
-- price (back in). Refuses to go below zero. Returns the movement's value.
create or replace function public._stock_apply(
  p_warehouse_id uuid, p_article_id uuid, p_quantity numeric, p_value numeric, p_kind text,
  p_document_id uuid, p_line_id uuid, p_item_id uuid, p_room_id uuid, p_on date
) returns numeric
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_wh public.warehouses%rowtype;
  v_bal public.stock_balances%rowtype;
  v_value numeric;
  v_last numeric;
  v_name text;
begin
  select * into v_wh from public.warehouses where id = p_warehouse_id;
  insert into public.stock_balances (warehouse_id, article_id, practice_id, issuer_id)
  values (p_warehouse_id, p_article_id, v_wh.practice_id, v_wh.issuer_id)
  on conflict (warehouse_id, article_id) do nothing;
  select * into v_bal from public.stock_balances where warehouse_id = p_warehouse_id and article_id = p_article_id for update;
  if p_quantity < 0 then
    if v_bal.quantity + p_quantity < 0 then
      select name into v_name from public.material_products where id = p_article_id;
      raise exception 'Na zalogi ni dovolj: »%« (na zalogi %).', v_name, v_bal.quantity using errcode = '22023';
    end if;
    if v_bal.quantity + p_quantity = 0 then
      v_value := -v_bal.value;                       -- the last pieces take what's left
    elsif p_value is not null then
      v_value := p_value;
    else
      v_value := -round(-p_quantity * v_bal.value / v_bal.quantity, 2);
    end if;
  else
    if p_value is not null then
      v_value := p_value;
    elsif v_bal.quantity > 0 then
      v_value := round(p_quantity * v_bal.value / v_bal.quantity, 2);
    else
      select last_purchase_price into v_last from public.material_products where id = p_article_id;
      v_value := round(p_quantity * coalesce(v_last, 0), 2);
    end if;
  end if;
  update public.stock_balances
     set quantity = quantity + p_quantity, value = value + v_value
   where warehouse_id = p_warehouse_id and article_id = p_article_id
   returning * into v_bal;
  insert into public.stock_movements (
    practice_id, issuer_id, warehouse_id, article_id, kind, quantity, value, quantity_after, value_after,
    document_id, line_id, item_id, room_id, occurred_on, created_by_name
  ) values (
    v_wh.practice_id, v_wh.issuer_id, p_warehouse_id, p_article_id, p_kind, p_quantity, v_value, v_bal.quantity, v_bal.value,
    p_document_id, p_line_id, p_item_id, p_room_id,
    coalesce(p_on, (now() at time zone 'Europe/Ljubljana')::date),
    coalesce(public.current_user_display_name(), 'sistem')
  );
  return v_value;
end;
$$;
revoke all on function public._stock_apply(uuid, uuid, numeric, numeric, text, uuid, uuid, uuid, uuid, date) from public;

-- Books a draft: numbers it, computes line values (net + VAT for an issuer
-- that isn't a VAT payer), writes the movements, creates one stock package
-- per piece of a UDI-coded article (unless p_create_packages is false — the
-- migration's opening document reuses the existing packages).
create or replace function public._post_stock_document(p_document_id uuid, p_create_packages boolean)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_doc public.stock_documents%rowtype;
  v_vat_payer boolean;
  v_line record;
  v_net numeric; v_vat numeric; v_cost numeric;
  v_year integer;
  v_seq integer;
  v_number text;
  v_total_net numeric := 0; v_total_vat numeric := 0; v_total_cost numeric := 0;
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

  v_year := extract(year from v_doc.doc_date)::integer;
  insert into public.stock_doc_sequences (issuer_id, year, last_seq) values (v_doc.issuer_id, v_year, 1)
  on conflict (issuer_id, year) do update set last_seq = public.stock_doc_sequences.last_seq + 1
  returning last_seq into v_seq;
  v_number := lpad((v_year % 100)::text, 2, '0') || '-' || lpad(v_seq::text, 4, '0');

  for v_line in
    select l.*, a.product_code, a.code_type
      from public.stock_document_lines l join public.material_products a on a.id = l.article_id
     where l.document_id = p_document_id order by l.position, l.id
  loop
    v_net := round(v_line.quantity * v_line.unit_price * (1 - v_line.discount_percent / 100), 2);
    v_vat := round(v_net * v_line.vat_rate / 100, 2);
    v_cost := v_net + case when coalesce(v_vat_payer, true) then 0 else v_vat end;
    update public.stock_document_lines set line_net = v_net, line_vat = v_vat, line_cost = v_cost where id = v_line.id;
    perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, v_line.quantity, v_cost, v_doc.kind,
                                v_doc.id, v_line.id, null, null, v_doc.doc_date);
    if v_line.quantity > 0 then
      -- The supplier's net price per unit after discount (prefills the next receipt).
      update public.material_products set last_purchase_price = round(v_net / v_line.quantity, 4)
       where id = v_line.article_id and v_doc.kind = 'receipt';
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
    v_total_net := v_total_net + v_net;
    v_total_vat := v_total_vat + v_vat;
    v_total_cost := v_total_cost + v_cost;
  end loop;

  update public.stock_documents
     set status = 'posted', number = v_number, year = v_year, seq = v_seq,
         total_net = v_total_net, total_vat = v_total_vat, total_cost = v_total_cost,
         posted_at = now(), posted_by_name = coalesce(public.current_user_display_name(), 'sistem')
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
  return v_number;
end;
$$;
revoke all on function public._post_stock_document(uuid, boolean) from public;

create or replace function public.post_stock_document(p_document_id uuid)
returns text
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.stock_documents where id = p_document_id and practice_id = public.current_practice_id()) then
    raise exception 'Dokumenta ni mogoče najti.' using errcode = '42501';
  end if;
  return public._post_stock_document(p_document_id, true);
end;
$$;
revoke all on function public.post_stock_document(uuid) from public;
grant execute on function public.post_stock_document(uuid) to authenticated;

-- Cancels a posted receipt while nothing from it has been used: its stock
-- goes out again at the value it came in with, its packages are removed.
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
  if exists (
    select 1 from public.material_items i join public.stock_document_lines l on l.id = i.document_line_id
     where l.document_id = p_document_id and i.status <> 'in_stock'
  ) then
    raise exception 'Nekateri paketi iz tega dokumenta so že odprti, porabljeni ali zavrženi — storno ni mogoč.' using errcode = '22023';
  end if;
  perform set_config('app.stock_posting', 'on', true);
  for v_line in select * from public.stock_document_lines where document_id = p_document_id order by position, id loop
    perform public._stock_apply(v_doc.warehouse_id, v_line.article_id, -v_line.quantity, -coalesce(v_line.line_cost, 0), 'cancel',
                                v_doc.id, v_line.id, null, null, null);
  end loop;
  delete from public.material_items i using public.stock_document_lines l
   where l.id = i.document_line_id and l.document_id = p_document_id;
  update public.stock_documents
     set status = 'cancelled', cancelled_at = now(), cancelled_by_name = public.current_user_display_name()
   where id = p_document_id;
  perform set_config('app.stock_posting', 'off', true);
end;
$$;
revoke all on function public.cancel_stock_document(uuid) from public;
grant execute on function public.cancel_stock_document(uuid) to authenticated;

-- Stock on a date (Zaloga), as seen by the caller (RLS applies).
create or replace function public.stock_report(p_issuer_id uuid, p_warehouse_id uuid, p_date date)
returns table (article_id uuid, qty_in numeric, qty_out numeric, quantity numeric, value numeric)
language sql stable security invoker set search_path = public, pg_temp as $$
  select m.article_id,
         sum(greatest(m.quantity, 0)),
         sum(greatest(-m.quantity, 0)),
         sum(m.quantity),
         sum(m.value)
    from public.stock_movements m
   where m.issuer_id = p_issuer_id
     and (p_warehouse_id is null or m.warehouse_id = p_warehouse_id)
     and m.occurred_on <= p_date
   group by m.article_id
$$;
grant execute on function public.stock_report(uuid, uuid, date) to authenticated;

-- ---------------------------------------------------------------- Packages
-- As in 063/064, plus: the warehouse and document line are set only by
-- posting (flag), and never change afterwards.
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
    -- The package's identity never changes once received.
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
  -- Status stamps.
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
    if tg_op = 'INSERT' or old.status not in ('used_up', 'discarded') then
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

-- A booked package leaving stock (opened / used / discarded) takes one unit
-- out at the average price; coming back (a single-use package removed from a
-- patient) puts one back.
create or replace function public.material_item_stock_movement()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.warehouse_id is null or new.status = old.status
     or coalesce(current_setting('app.stock_posting', true), '') = 'on' then
    return null;
  end if;
  if old.status = 'in_stock' then
    perform public._stock_apply(new.warehouse_id, new.product_id, -1, null,
                                case when new.status = 'discarded' then 'writeoff' else 'consumption' end,
                                null, null, new.id, new.room_id, null);
  elsif new.status = 'in_stock' then
    perform public._stock_apply(new.warehouse_id, new.product_id, 1, null, 'back_to_stock', null, null, new.id, null, null);
  end if;
  return null;
end;
$$;
create trigger material_item_stock_movement_trigger
  after update of status on public.material_items
  for each row execute function public.material_item_stock_movement();

-- A booked package is in the ledger: corrected by discarding (write-off) or by
-- cancelling its receipt, never deleted.
drop policy if exists material_items_delete on public.material_items;
create policy material_items_delete on public.material_items for delete
  using (practice_id = public.current_practice_id() and status = 'in_stock' and warehouse_id is null);

-- ---------------------------------------------------------------- Existing packages → opening stock
do $$
declare
  r record;
  g record;
  v_doc uuid;
  v_wh uuid;
  v_line uuid;
  v_pos integer;
begin
  perform set_config('app.stock_posting', 'on', true);
  for r in
    select distinct p.issuer_id, p.practice_id
      from public.material_items i join public.material_products p on p.id = i.product_id
     where i.status = 'in_stock' and i.warehouse_id is null and p.issuer_id is not null
  loop
    select id into v_wh from public.warehouses where issuer_id = r.issuer_id order by sort_order, created_at limit 1;
    insert into public.stock_documents (practice_id, issuer_id, warehouse_id, kind, note, created_by_name)
    values (r.practice_id, r.issuer_id, v_wh, 'opening',
            'Začetno stanje — paketi, prevzeti pred uvedbo skladišča (brez nabavnih cen).', 'sistem')
    returning id into v_doc;
    v_pos := 0;
    for g in
      select i.product_id, i.lot, i.expiry_date, i.serial, min(i.raw_code) as raw_code, count(*) as n
        from public.material_items i join public.material_products p on p.id = i.product_id
       where p.issuer_id = r.issuer_id and i.status = 'in_stock' and i.warehouse_id is null
       group by i.product_id, i.lot, i.expiry_date, i.serial
    loop
      v_pos := v_pos + 1;
      insert into public.stock_document_lines (document_id, practice_id, position, article_id, quantity, unit_price, lot, serial, expiry_date, raw_code)
      values (v_doc, r.practice_id, v_pos, g.product_id, g.n, 0, g.lot, g.serial, g.expiry_date, g.raw_code)
      returning id into v_line;
      update public.material_items
         set warehouse_id = v_wh, document_line_id = v_line
       where product_id = g.product_id and status = 'in_stock' and warehouse_id is null
         and lot is not distinct from g.lot and expiry_date is not distinct from g.expiry_date
         and serial is not distinct from g.serial;
    end loop;
    perform public._post_stock_document(v_doc, false);
    perform set_config('app.stock_posting', 'on', true);
  end loop;
  perform set_config('app.stock_posting', 'off', true);
end;
$$;

commit;
