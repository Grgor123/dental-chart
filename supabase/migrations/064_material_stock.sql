-- 064: material stock, FEFO, expiry warnings, MDR switch.
--
-- Catch-up for databases that ran the FIRST version of 063 (catalogue +
-- patient usages only). 063 in the repo now contains all of this too — a new
-- project runs schema.sql, which has it baked in; don't run both 063 (new
-- version) and 064 on the same database.
--
-- Additive.
begin;

alter table public.material_products
  add column if not exists track_mdr boolean not null default true,
  add column if not exists single_use boolean not null default false;

-- ---------------------------------------------------------------- Stock
create table public.material_items (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  product_id uuid not null references public.material_products(id),
  code_type text not null check (code_type in ('gs1', 'hibc')),
  product_code text not null check (length(product_code) between 1 and 40),
  lot text check (lot is null or length(lot) <= 40),
  serial text check (serial is null or length(serial) <= 40),
  expiry_date date,
  production_date date,
  raw_code text not null check (length(raw_code) between 1 and 300),
  status text not null default 'in_stock' check (status in ('in_stock', 'open', 'used_up', 'discarded')),
  room_id uuid references public.rooms(id) on delete set null,
  received_at timestamptz not null default now(),
  received_by_name text,
  opened_at timestamptz,
  opened_by_name text,
  closed_at timestamptz,
  closed_by_name text,
  -- Set by the expiry job (service role) so each package is reported once.
  expiry_warned_at timestamptz,
  expired_warned_at timestamptz
);
create index material_items_status_idx on public.material_items(practice_id, status, product_id, expiry_date);
create index material_items_code_idx on public.material_items(practice_id, product_code, lot);

-- Product and room must belong to the practice; who received / opened /
-- closed it and when is stamped here, never taken from the browser.
create or replace function public.prepare_material_item()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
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
create trigger prepare_material_item_trigger
  before insert or update on public.material_items
  for each row execute function public.prepare_material_item();

alter table public.material_items enable row level security;
create policy material_items_select on public.material_items for select
  using (practice_id = public.current_practice_id());
create policy material_items_insert on public.material_items for insert
  with check (practice_id = public.current_practice_id());
create policy material_items_update on public.material_items for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
-- Deleting only for a package received by mistake and never used.
create policy material_items_delete on public.material_items for delete
  using (practice_id = public.current_practice_id() and status = 'in_stock');

create trigger audit_material_items after insert or update or delete on public.material_items
  for each row execute function public.audit_row_change();

-- Opens a package in a room: the package that was open there for the same
-- product is closed as used up (one current lot per product per room).
-- Returns how many packages were closed.
create or replace function public.open_material_item(p_item_id uuid, p_room_id uuid)
returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_item public.material_items%rowtype;
  v_closed integer;
begin
  select * into v_item from public.material_items where id = p_item_id for update;
  if not found or v_item.practice_id is distinct from public.current_practice_id() then
    raise exception 'Paketa ni mogoče najti.' using errcode = '42501';
  end if;
  if v_item.status in ('used_up', 'discarded') then
    raise exception 'Paket je že porabljen ali zavržen.' using errcode = '22023';
  end if;
  if p_room_id is not null and not exists (select 1 from public.rooms where id = p_room_id and practice_id = v_item.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  update public.material_items
     set status = 'used_up'
   where practice_id = v_item.practice_id
     and product_id = v_item.product_id
     and room_id is not distinct from p_room_id
     and status = 'open'
     and id <> p_item_id;
  get diagnostics v_closed = row_count;
  update public.material_items set status = 'open', room_id = p_room_id where id = p_item_id;
  return v_closed;
end;
$$;
revoke all on function public.open_material_item(uuid, uuid) from public;
grant execute on function public.open_material_item(uuid, uuid) to authenticated;

-- ---------------------------------------------------------------- Usages: link to the stock package
alter table public.material_usages
  add column if not exists item_id uuid references public.material_items(id) on delete set null,
  add column if not exists room_id uuid references public.rooms(id) on delete set null;
create index if not exists material_usages_item_idx on public.material_usages(item_id);

-- Stamp practice/patient from the visit and who recorded it; copy the
-- package's identity from the stock package; refuse a product, package or
-- room of another practice; lock the row once its visit is signed.
create or replace function public.prepare_material_usage()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_visit uuid := case when tg_op = 'DELETE' then old.visit_id else new.visit_id end;
  v_item public.material_items%rowtype;
begin
  if exists (select 1 from public.visits where id = v_visit and signed_at is not null)
     or (tg_op = 'UPDATE' and exists (select 1 from public.visits where id = old.visit_id and signed_at is not null)) then
    raise exception 'Obisk je podpisan in ga ni mogoče spreminjati — dodajte dopolnilo.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  if tg_op = 'UPDATE' and new.visit_id <> old.visit_id then
    raise exception 'Material ni mogoče prestaviti v drug obisk.' using errcode = '42501';
  end if;
  select practice_id, patient_id into new.practice_id, new.patient_id from public.visits where id = new.visit_id;
  if new.practice_id is null then
    raise exception 'Obiska ni mogoče najti.' using errcode = '42501';
  end if;
  if new.item_id is not null then
    select * into v_item from public.material_items where id = new.item_id;
    if not found or v_item.practice_id <> new.practice_id then
      raise exception 'Paket ne pripada tej ordinaciji.' using errcode = '42501';
    end if;
    new.product_id := v_item.product_id;
    new.code_type := v_item.code_type;
    new.product_code := v_item.product_code;
    new.lot := v_item.lot;
    new.serial := v_item.serial;
    new.expiry_date := v_item.expiry_date;
    new.production_date := v_item.production_date;
    new.raw_code := v_item.raw_code;
  end if;
  if new.product_id is not null and not exists (
    select 1 from public.material_products where id = new.product_id and practice_id = new.practice_id
  ) then
    raise exception 'Izdelek ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if new.room_id is not null and not exists (select 1 from public.rooms where id = new.room_id and practice_id = new.practice_id) then
    raise exception 'Ordinacija ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.created_by := auth.uid();
    new.created_by_name := public.current_user_display_name();
  else
    new.created_at := old.created_at;
    new.created_by := old.created_by;
    new.created_by_name := old.created_by_name;
  end if;
  return new;
end;
$$;
drop trigger if exists prepare_material_usage_trigger on public.material_usages;
create trigger prepare_material_usage_trigger
  before insert or update or delete on public.material_usages
  for each row execute function public.prepare_material_usage();

-- ---------------------------------------------------------------- Expiry notifications
create table public.material_settings (
  practice_id uuid primary key references public.practices(id),
  mdr_enabled boolean not null default true,
  warn_days integer not null default 30 check (warn_days between 1 and 365),
  email_enabled boolean not null default true,
  -- null = practices.contact_email (the reply address on the E-pošta page).
  email_to text check (email_to is null or email_to ~ '^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$'),
  updated_at timestamptz not null default now()
);
alter table public.material_settings enable row level security;
create policy material_settings_select on public.material_settings for select
  using (practice_id = public.current_practice_id());
create policy material_settings_insert on public.material_settings for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy material_settings_update on public.material_settings for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy material_settings_delete on public.material_settings for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

-- Daily at 07:00 Ljubljana (the function checks the hour; pg_cron has no
-- time zones). Needs the Edge Function send-material-expiry deployed.
select cron.schedule(
  'send-material-expiry-hourly',
  '5 * * * *',
  $$
  select net.http_post(
    url := public.edge_function_url('send-material-expiry'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'edge_function_service_role_key')
    ),
    body := '{}'::jsonb
  );
  $$
);

-- A visit with only materials recorded can be signed too.
create or replace function public.sign_visit(p_visit_id uuid, p_note text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_visit public.visits%rowtype;
  v_note text := nullif(trim(p_note), '');
begin
  select * into v_visit from public.visits where id = p_visit_id for update;
  if not found or v_visit.practice_id is distinct from public.current_practice_id() then
    raise exception 'Obiska ni mogoče najti.' using errcode = '42501';
  end if;
  if v_visit.signed_at is not null then
    raise exception 'Obisk je že podpisan.' using errcode = '22023';
  end if;
  if v_note is not null and length(v_note) > 20000 then
    raise exception 'Zapis obiska je predolg.' using errcode = '22023';
  end if;
  if v_note is null
     and not exists (select 1 from public.tooth_records where visit_id = p_visit_id)
     and not exists (select 1 from public.material_usages where visit_id = p_visit_id) then
    raise exception 'Obisk nima vpisov — ni česa podpisati.' using errcode = '22023';
  end if;
  update public.visits
     set notes = v_note,
         closed_at = coalesce(closed_at, now()),
         signed_at = now(),
         signed_by = auth.uid(),
         signed_by_name = public.current_user_display_name()
   where id = p_visit_id;
end;
$$;

commit;
