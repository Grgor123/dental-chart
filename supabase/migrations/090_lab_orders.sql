-- Lab orders and the statement for a custom-made device (Gregor, 2026-12-18).
-- Phase 1 of "Laboratorij": a practice sends an order (laboratorijski nalog)
-- to a dental lab that has its OWN account in the app (a tenant of kind
-- 'lab'); the lab records the materials (LOT / CE), signs the MDR Annex XIII
-- statement with a qualified SIGEN-CA signature (checked by an Edge
-- Function), and the practice records the fitted device on the patient.
--
-- Rules:
-- * A lab never sees patients, charts or anything else of the practice — only
--   orders sent to it, with the patient's INITIALS, age and sex (Gregor).
--   Which patient an order belongs to is in lab_order_patients (practice only).
-- * `practice_id` on every order table is the PRACTICE (clinic); the lab is
--   `lab_practice_id`. Access goes through lab_order_side(): 'clinic' / 'lab'.
-- * Status changes, messages and the lab's own fields go only through the
--   functions below (they set app.lab_order_action). The statement is written
--   only by the lab-statement Edge Function (service role).
-- * No patient data in any email (Gregor) — notifications only link to the app.
begin;

-- ---------------------------------------------------------------- Tenant kind
alter table public.practices
  add column if not exists kind text not null default 'clinic' check (kind in ('clinic', 'lab'));

create or replace function public.current_practice_kind()
returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select kind from public.practices where id = public.current_practice_id()
$$;
revoke all on function public.current_practice_kind() from public, anon;
grant execute on function public.current_practice_kind() to authenticated;

-- ---------------------------------------------------------------- Labs (practice's list)
create table public.labs (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  name text not null check (length(trim(name)) between 1 and 160),
  address text check (address is null or length(address) <= 300),
  email text check (email is null or (email = lower(trim(email)) and email like '%@%' and length(email) <= 254)),
  phone text check (phone is null or length(phone) <= 40),
  registration_no text check (registration_no is null or length(registration_no) <= 60),
  note text check (note is null or length(note) <= 2000),
  -- The lab's own tenant, once it accepted the invitation (set only by the
  -- signup trigger or the lab-invite function).
  lab_practice_id uuid references public.practices(id),
  invited_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index labs_practice_idx on public.labs(practice_id);
create index labs_lab_practice_idx on public.labs(lab_practice_id);

alter table public.labs enable row level security;
create policy labs_select on public.labs for select
  using (practice_id = public.current_practice_id());
create policy labs_insert on public.labs for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner'
              and public.current_practice_kind() = 'clinic');
create policy labs_update on public.labs for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
-- No delete: archive (orders point at it).

create or replace function public.guard_lab()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('app.lab_link', true), '') = 'on' or auth.role() = 'service_role' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    new.lab_practice_id := null;
    new.invited_at := null;
    new.created_at := now();
  elsif new.lab_practice_id is distinct from old.lab_practice_id or new.invited_at is distinct from old.invited_at
     or new.practice_id is distinct from old.practice_id then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger guard_lab_trigger
  before insert or update on public.labs
  for each row execute function public.guard_lab();

-- Invitations for a lab that has no account yet. Written only by the
-- lab-invite function; read by the signup trigger.
create table public.lab_invitations (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),  -- the inviting practice
  lab_id uuid not null references public.labs(id),
  email text not null check (email = lower(trim(email)) and email like '%@%'),
  full_name text,
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  linked_at timestamptz,
  user_id uuid references auth.users(id) on delete set null
);
create index lab_invitations_pending_email_idx on public.lab_invitations(email) where linked_at is null;
alter table public.lab_invitations enable row level security;
create policy lab_invitations_select on public.lab_invitations for select
  using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Lab's own details
create table public.lab_settings (
  practice_id uuid primary key references public.practices(id),
  legal_name text check (legal_name is null or length(legal_name) <= 200),
  address text check (address is null or length(address) <= 300),
  registration_no text check (registration_no is null or length(registration_no) <= 60),  -- JAZMP
  responsible_person text check (responsible_person is null or length(responsible_person) <= 120),
  statement_place text check (statement_place is null or length(statement_place) <= 80),
  updated_at timestamptz not null default now()
);
alter table public.lab_settings enable row level security;
create policy lab_settings_select on public.lab_settings for select
  using (practice_id = public.current_practice_id());
create policy lab_settings_insert on public.lab_settings for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner'
              and public.current_practice_kind() = 'lab');
create policy lab_settings_update on public.lab_settings for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

-- The lab's list of materials (quick pick when recording an order's materials).
create table public.lab_materials (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),  -- the lab
  name text not null check (length(trim(name)) between 1 and 160),
  manufacturer text check (manufacturer is null or length(manufacturer) <= 120),
  ce_mark text check (ce_mark is null or length(ce_mark) <= 40),  -- e.g. "CE 0123"
  product_code text check (product_code is null or length(product_code) <= 120),  -- codeKey() of a scanned code
  archived_at timestamptz,
  created_at timestamptz not null default now()
);
create index lab_materials_practice_idx on public.lab_materials(practice_id);
alter table public.lab_materials enable row level security;
create policy lab_materials_select on public.lab_materials for select
  using (practice_id = public.current_practice_id());
create policy lab_materials_insert on public.lab_materials for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_kind() = 'lab');
create policy lab_materials_update on public.lab_materials for update
  using (practice_id = public.current_practice_id())
  with check (practice_id = public.current_practice_id());
create policy lab_materials_delete on public.lab_materials for delete
  using (practice_id = public.current_practice_id());

-- ---------------------------------------------------------------- Orders
-- Teeth: FDI permanent 11–48 and milk 51–85.
create or replace function public.valid_lab_teeth(p_teeth text[])
returns boolean
language sql immutable
as $$
  select coalesce(bool_and(t ~ '^([1-4][1-8]|[5-8][1-5])$'), true) and coalesce(array_length(p_teeth, 1), 0) <= 32
  from unnest(p_teeth) t
$$;

create table public.lab_orders (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),       -- the practice (clinic)
  lab_id uuid not null references public.labs(id),
  lab_practice_id uuid references public.practices(id),            -- set on sending
  number text not null,                                            -- LN-2026-0001 per practice
  status text not null default 'draft' check (status in
    ('draft', 'sent', 'accepted', 'tryin', 'completed', 'received', 'fitted', 'cancelled')),
  -- What the lab sees about the patient (Gregor: initials, never the name).
  patient_initials text not null check (length(patient_initials) <= 12),
  patient_age integer check (patient_age is null or patient_age between 0 and 130),
  patient_sex text check (patient_sex in ('M', 'F')),
  -- The prescriber and the practice, as on the paper form (frozen on sending).
  prescriber_therapist_id uuid references public.therapists(id) on delete set null,
  prescriber_name text check (prescriber_name is null or length(prescriber_name) <= 160),
  clinic_name text check (clinic_name is null or length(clinic_name) <= 200),
  clinic_address text check (clinic_address is null or length(clinic_address) <= 300),
  -- The order.
  teeth text[] not null default '{}' check (public.valid_lab_teeth(teeth)),
  shade text check (shade is null or length(shade) <= 60),
  shape text check (shape in ('square', 'oval', 'triangle')),
  enclosures text[] not null default '{}' check (enclosures <@ array[
    'bite_registration', 'working_impression', 'antagonist_impression', 'study_model',
    'face_bow', 'photo', 'digital_scan']::text[]),
  payer text check (payer in ('insurance', 'self')),
  due_at timestamptz,
  note text check (note is null or length(note) <= 4000),
  -- The lab's.
  lab_work_order text check (lab_work_order is null or length(lab_work_order) <= 60),
  -- Lifecycle.
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  created_by_name text,
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  accepted_at timestamptz,
  completed_at timestamptz,
  received_at timestamptz,
  fitted_at timestamptz,
  cancelled_at timestamptz,
  unique (practice_id, number)
);
create index lab_orders_practice_idx on public.lab_orders(practice_id, created_at desc);
create index lab_orders_lab_idx on public.lab_orders(lab_practice_id, status) where lab_practice_id is not null;

create table public.lab_order_sequences (
  practice_id uuid not null references public.practices(id),
  year integer not null,
  last_number integer not null default 0,
  primary key (practice_id, year)
);
alter table public.lab_order_sequences enable row level security;
-- No policies: only create_lab_order() touches it.

-- Which side the signed-in user is on for an order: 'clinic', 'lab' (never a
-- draft) or null. SECURITY DEFINER so policies of the child tables and the
-- storage bucket can use it without re-evaluating lab_orders' own RLS.
create or replace function public.lab_order_side(p_order_id uuid)
returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select case
    when o.practice_id = public.current_practice_id() then 'clinic'
    when o.lab_practice_id = public.current_practice_id() and o.status <> 'draft' then 'lab'
  end
  from public.lab_orders o where o.id = p_order_id
$$;
revoke all on function public.lab_order_side(uuid) from public, anon;
grant execute on function public.lab_order_side(uuid) to authenticated;

-- Same, for a storage folder name (folder 1 = the order id); never casts a
-- name that isn't a uuid (other buckets' paths pass through these policies).
create or replace function public.lab_order_folder_side(p_folder text)
returns text
language sql stable security definer set search_path = public, pg_temp
as $$
  select case when p_folder ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then public.lab_order_side(p_folder::uuid) end
$$;
revoke all on function public.lab_order_folder_side(text) from public, anon;
grant execute on function public.lab_order_folder_side(text) to authenticated;

alter table public.lab_orders enable row level security;
create policy lab_orders_select on public.lab_orders for select
  using (practice_id = public.current_practice_id()
         or (lab_practice_id = public.current_practice_id() and status <> 'draft'));
-- Created only through create_lab_order(); edited directly only by the
-- practice while it is a draft (guard below); deleted only as a draft.
create policy lab_orders_update on public.lab_orders for update
  using (practice_id = public.current_practice_id() and status = 'draft')
  with check (practice_id = public.current_practice_id());
create policy lab_orders_delete on public.lab_orders for delete
  using (practice_id = public.current_practice_id() and status = 'draft');

create or replace function public.guard_lab_order()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if coalesce(current_setting('app.lab_order_action', true), '') = 'on' then
    if tg_op = 'UPDATE' then new.updated_at := now(); end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Nalog se ustvari s funkcijo create_lab_order.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'Poslanega naloga ni mogoče izbrisati.' using errcode = '42501'; end if;
    return old;
  end if;
  if old.status <> 'draft' then
    raise exception 'Nalog je poslan in ga ni mogoče spreminjati — pošljite sporočilo.' using errcode = '42501';
  end if;
  if new.status is distinct from old.status or new.number is distinct from old.number
     or new.practice_id is distinct from old.practice_id or new.lab_practice_id is distinct from old.lab_practice_id
     or new.lab_work_order is distinct from old.lab_work_order or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at
     or new.sent_at is distinct from old.sent_at or new.accepted_at is distinct from old.accepted_at
     or new.completed_at is distinct from old.completed_at or new.received_at is distinct from old.received_at
     or new.fitted_at is distinct from old.fitted_at or new.cancelled_at is distinct from old.cancelled_at then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if new.lab_id is distinct from old.lab_id
     and not exists (select 1 from public.labs where id = new.lab_id and practice_id = old.practice_id and archived_at is null) then
    raise exception 'Laboratorija ni mogoče najti.' using errcode = '42501';
  end if;
  if new.prescriber_therapist_id is distinct from old.prescriber_therapist_id and new.prescriber_therapist_id is not null
     and not exists (select 1 from public.therapists where id = new.prescriber_therapist_id and practice_id = old.practice_id) then
    raise exception 'Terapevta ni mogoče najti.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger guard_lab_order_trigger
  before insert or update or delete on public.lab_orders
  for each row execute function public.guard_lab_order();

create trigger audit_lab_orders after insert or update or delete on public.lab_orders
  for each row execute function public.audit_row_change();

-- Which patient (practice only — the lab never reads this table).
create table public.lab_order_patients (
  order_id uuid primary key references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  patient_id uuid not null references public.patients(id) on delete restrict,
  fitted_visit_id uuid references public.visits(id) on delete set null,
  fitted_teeth text[] check (fitted_teeth is null or public.valid_lab_teeth(fitted_teeth)),
  fitted_by_name text
);
create index lab_order_patients_patient_idx on public.lab_order_patients(patient_id);
alter table public.lab_order_patients enable row level security;
create policy lab_order_patients_select on public.lab_order_patients for select
  using (practice_id = public.current_practice_id());
-- Written only by create_lab_order() / fit_lab_order().

create trigger audit_lab_order_patients after insert or update on public.lab_order_patients
  for each row execute function public.audit_row_change();

-- Order lines (the practice's, while a draft).
create table public.lab_order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  quantity numeric(10,2) not null default 1 check (quantity > 0),
  code text check (code is null or length(code) <= 40),
  description text not null check (length(trim(description)) between 1 and 300),
  teeth text[] not null default '{}' check (public.valid_lab_teeth(teeth)),
  sort_order integer not null default 0
);
create index lab_order_items_order_idx on public.lab_order_items(order_id);
alter table public.lab_order_items enable row level security;
create policy lab_order_items_select on public.lab_order_items for select
  using (public.lab_order_side(order_id) is not null);
create policy lab_order_items_insert on public.lab_order_items for insert
  with check (public.lab_order_side(order_id) = 'clinic');
create policy lab_order_items_update on public.lab_order_items for update
  using (public.lab_order_side(order_id) = 'clinic')
  with check (public.lab_order_side(order_id) = 'clinic');
create policy lab_order_items_delete on public.lab_order_items for delete
  using (public.lab_order_side(order_id) = 'clinic');

-- Practice from the order; only while the order is a draft.
create or replace function public.prepare_lab_order_item()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
begin
  select * into v_order from public.lab_orders
   where id = case when tg_op = 'DELETE' then old.order_id else new.order_id end;
  if tg_op = 'DELETE' and v_order.id is null then return old; end if;  -- the order itself is being deleted
  if v_order.status is distinct from 'draft' then
    raise exception 'Nalog je poslan in ga ni mogoče spreminjati — pošljite sporočilo.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'UPDATE' and new.order_id is distinct from old.order_id then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  new.practice_id := v_order.practice_id;
  return new;
end;
$$;
create trigger prepare_lab_order_item_trigger
  before insert or update or delete on public.lab_order_items
  for each row execute function public.prepare_lab_order_item();

-- Timeline: status changes and messages, both sides. Written only by the
-- functions below.
create table public.lab_order_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  side text not null check (side in ('clinic', 'lab', 'system')),
  kind text not null check (kind in ('sent', 'accepted', 'due_changed', 'tryin', 'returned', 'completed',
                                     'received', 'fitted', 'cancelled', 'message', 'statement_rejected')),
  body text check (body is null or length(body) <= 4000),
  due_at timestamptz,
  author_name text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index lab_order_events_order_idx on public.lab_order_events(order_id, created_at);
alter table public.lab_order_events enable row level security;
create policy lab_order_events_select on public.lab_order_events for select
  using (public.lab_order_side(order_id) is not null);

-- Files (photos, X-rays without the DICOM header, scans, documents). Bucket
-- 'lab-orders', path <order id>/<file id>.<ext>. Statement PDFs live in
-- lab_statements, written by the Edge Function.
create table public.lab_order_files (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  side text not null check (side in ('clinic', 'lab')),
  kind text not null default 'document' check (kind in ('photo', 'xray', 'scan', 'document')),
  name text not null check (length(trim(name)) between 1 and 200),
  storage_path text not null unique,
  content_type text,
  size_bytes bigint check (size_bytes is null or size_bytes >= 0),
  created_by uuid default auth.uid(),
  created_by_name text,
  created_at timestamptz not null default now()
);
create index lab_order_files_order_idx on public.lab_order_files(order_id);
alter table public.lab_order_files enable row level security;
create policy lab_order_files_select on public.lab_order_files for select
  using (public.lab_order_side(order_id) is not null);
create policy lab_order_files_insert on public.lab_order_files for insert
  with check (public.lab_order_side(order_id) is not null);
create policy lab_order_files_delete on public.lab_order_files for delete
  using (public.lab_order_side(order_id) = side);

create or replace function public.prepare_lab_order_file()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
  v_side text;
begin
  select * into v_order from public.lab_orders
   where id = case when tg_op = 'DELETE' then old.order_id else new.order_id end;
  if tg_op = 'DELETE' and v_order.id is null then return old; end if;
  v_side := public.lab_order_side(v_order.id);
  if v_order.status in ('completed', 'received', 'fitted', 'cancelled') then
    raise exception 'Nalog je zaključen.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if v_side is null then raise exception 'Naloga ni mogoče najti.' using errcode = '42501'; end if;
  if new.storage_path not like v_order.id::text || '/%' then
    raise exception 'Napačna pot datoteke.' using errcode = '42501';
  end if;
  new.practice_id := v_order.practice_id;
  new.side := v_side;
  new.created_by := auth.uid();
  new.created_by_name := public.current_user_display_name();
  new.created_at := now();
  return new;
end;
$$;
create trigger prepare_lab_order_file_trigger
  before insert or delete on public.lab_order_files
  for each row execute function public.prepare_lab_order_file();

-- Materials the lab used (LOT / CE) — the lab writes them while working.
create table public.lab_order_materials (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.lab_orders(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  lab_material_id uuid references public.lab_materials(id) on delete set null,
  name text not null check (length(trim(name)) between 1 and 160),
  manufacturer text check (manufacturer is null or length(manufacturer) <= 120),
  ce_mark text check (ce_mark is null or length(ce_mark) <= 40),
  lot text check (lot is null or length(lot) <= 60),
  expiry date,
  quantity text check (quantity is null or length(quantity) <= 40),
  raw_code text check (raw_code is null or length(raw_code) <= 500),
  sort_order integer not null default 0,
  created_by_name text,
  created_at timestamptz not null default now()
);
create index lab_order_materials_order_idx on public.lab_order_materials(order_id);
create index lab_order_materials_lot_idx on public.lab_order_materials(practice_id, lower(lot));
alter table public.lab_order_materials enable row level security;
create policy lab_order_materials_select on public.lab_order_materials for select
  using (public.lab_order_side(order_id) is not null);
create policy lab_order_materials_insert on public.lab_order_materials for insert
  with check (public.lab_order_side(order_id) = 'lab');
create policy lab_order_materials_update on public.lab_order_materials for update
  using (public.lab_order_side(order_id) = 'lab')
  with check (public.lab_order_side(order_id) = 'lab');
create policy lab_order_materials_delete on public.lab_order_materials for delete
  using (public.lab_order_side(order_id) = 'lab');

create or replace function public.prepare_lab_order_material()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
begin
  select * into v_order from public.lab_orders
   where id = case when tg_op = 'DELETE' then old.order_id else new.order_id end;
  if tg_op = 'DELETE' and v_order.id is null then return old; end if;
  if v_order.status not in ('accepted', 'tryin') then
    raise exception 'Materiale lahko laboratorij vpisuje le, dokler je nalog v delu.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  if tg_op = 'UPDATE' and new.order_id is distinct from old.order_id then
    raise exception 'Tega polja ni mogoče spreminjati.' using errcode = '42501';
  end if;
  if new.lab_material_id is not null
     and not exists (select 1 from public.lab_materials where id = new.lab_material_id and practice_id = v_order.lab_practice_id) then
    raise exception 'Materiala ni mogoče najti.' using errcode = '42501';
  end if;
  new.practice_id := v_order.practice_id;
  if tg_op = 'INSERT' then
    new.created_by_name := public.current_user_display_name();
    new.created_at := now();
  end if;
  return new;
end;
$$;
create trigger prepare_lab_order_material_trigger
  before insert or update or delete on public.lab_order_materials
  for each row execute function public.prepare_lab_order_material();

-- The statement (MDR Annex XIII) — prepared and checked by the lab-statement
-- Edge Function only; no browser writes. A signed one is locked.
create table public.lab_statements (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.lab_orders(id) on delete restrict,
  practice_id uuid not null references public.practices(id),
  lab_practice_id uuid not null references public.practices(id),
  unsigned_path text not null,
  signed_path text,
  signer_name text,
  signer_subject text,
  issuer_name text,
  cert_serial text,
  signed_at timestamptz,
  qualified boolean,
  verified_at timestamptz,
  uploaded_by_name text,
  created_at timestamptz not null default now()
);
create index lab_statements_order_idx on public.lab_statements(order_id, created_at desc);
alter table public.lab_statements enable row level security;
create policy lab_statements_select on public.lab_statements for select
  using (public.lab_order_side(order_id) is not null);

create or replace function public.guard_lab_statement()
returns trigger
language plpgsql set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    if old.verified_at is not null then raise exception 'Podpisane izjave ni mogoče izbrisati.' using errcode = '42501'; end if;
    return old;
  end if;
  if old.verified_at is not null then
    raise exception 'Podpisane izjave ni mogoče spreminjati.' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger guard_lab_statement_trigger
  before update or delete on public.lab_statements
  for each row execute function public.guard_lab_statement();

-- ---------------------------------------------------------------- Storage
insert into storage.buckets (id, name, public, file_size_limit)
values ('lab-orders', 'lab-orders', false, 52428800)
on conflict (id) do nothing;

-- Folder 1 = the order. Statement PDFs (folder <order>/statements/) are
-- written by the Edge Function only.
create policy lab_orders_objects_select on storage.objects for select to authenticated
  using (bucket_id = 'lab-orders' and public.lab_order_folder_side((storage.foldername(name))[1]) is not null);
create policy lab_orders_objects_insert on storage.objects for insert to authenticated
  with check (
    bucket_id = 'lab-orders'
    and coalesce((storage.foldername(name))[2], '') <> 'statements'
    and public.lab_order_folder_side((storage.foldername(name))[1]) is not null
  );
-- Only an orphan (a failed upload) or a file row deleted first.
create policy lab_orders_objects_delete on storage.objects for delete to authenticated
  using (
    bucket_id = 'lab-orders'
    and coalesce((storage.foldername(name))[2], '') <> 'statements'
    and public.lab_order_folder_side((storage.foldername(name))[1]) is not null
    and not exists (select 1 from public.lab_order_files f where f.storage_path = storage.objects.name)
  );

-- ---------------------------------------------------------------- Functions
-- Event helper (inside the functions below only).
create or replace function public._lab_order_event(p_order public.lab_orders, p_side text, p_kind text, p_body text, p_due timestamptz)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  insert into public.lab_order_events (order_id, practice_id, side, kind, body, due_at, author_name)
  values (p_order.id, p_order.practice_id, p_side, p_kind, nullif(trim(p_body), ''), p_due,
          case when p_side = 'system' then null else public.current_user_display_name() end)
$$;
revoke all on function public._lab_order_event(public.lab_orders, text, text, text, timestamptz) from public, anon, authenticated;

-- A new draft for a patient of the caller's practice. Initials, age and sex
-- come from the patient; the practice's name and address from the default
-- issuer; the prescriber from the patient's therapist (all editable).
create or replace function public.create_lab_order(p_patient_id uuid, p_lab_id uuid)
returns uuid
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_practice uuid := public.current_practice_id();
  v_patient public.patients%rowtype;
  v_issuer public.issuers%rowtype;
  v_therapist public.therapists%rowtype;
  v_year integer := extract(year from (now() at time zone 'Europe/Ljubljana'))::int;
  v_seq integer;
  v_id uuid;
begin
  if v_practice is null or public.current_practice_kind() <> 'clinic' then
    raise exception 'Ni dovoljeno.' using errcode = '42501';
  end if;
  select * into v_patient from public.patients where id = p_patient_id and practice_id = v_practice;
  if v_patient.id is null then raise exception 'Pacienta ni mogoče najti.' using errcode = '42501'; end if;
  if not exists (select 1 from public.labs where id = p_lab_id and practice_id = v_practice and archived_at is null) then
    raise exception 'Laboratorija ni mogoče najti.' using errcode = '42501';
  end if;
  select * into v_issuer from public.issuers where practice_id = v_practice and is_default;
  select * into v_therapist from public.therapists
   where id = v_patient.assigned_therapist_id and practice_id = v_practice and archived_at is null;

  insert into public.lab_order_sequences (practice_id, year, last_number) values (v_practice, v_year, 1)
  on conflict (practice_id, year) do update set last_number = public.lab_order_sequences.last_number + 1
  returning last_number into v_seq;

  perform set_config('app.lab_order_action', 'on', true);
  insert into public.lab_orders (
    practice_id, lab_id, number, patient_initials, patient_age, patient_sex,
    prescriber_therapist_id, prescriber_name, clinic_name, clinic_address, created_by_name
  ) values (
    v_practice, p_lab_id, 'LN-' || v_year || '-' || lpad(v_seq::text, 4, '0'),
    upper(left(trim(v_patient.first_name), 1)) || '. ' || upper(left(trim(v_patient.last_name), 1)) || '.',
    case when v_patient.dob is not null then extract(year from age(current_date, v_patient.dob))::int end,
    v_patient.sex,
    v_therapist.id,
    case when v_therapist.id is not null then trim(v_therapist.name || coalesce(', ' || nullif(trim(v_therapist.title), ''), '')) end,
    coalesce(nullif(trim(v_issuer.legal_name), ''), (select name from public.practices where id = v_practice)),
    nullif(trim(concat_ws(', ', nullif(trim(v_issuer.address), ''),
                          nullif(trim(concat_ws(' ', v_issuer.postal_code, v_issuer.city)), ''))), ''),
    public.current_user_display_name()
  ) returning id into v_id;
  insert into public.lab_order_patients (order_id, practice_id, patient_id) values (v_id, v_practice, p_patient_id);
  perform set_config('app.lab_order_action', 'off', true);
  return v_id;
end;
$$;
revoke all on function public.create_lab_order(uuid, uuid) from public, anon;
grant execute on function public.create_lab_order(uuid, uuid) to authenticated;

-- One state change with its event. p_from = allowed current statuses.
create or replace function public._lab_order_step(
  p_order_id uuid, p_side text, p_from text[], p_to text, p_kind text, p_body text, p_due timestamptz
) returns public.lab_orders
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
begin
  select * into v_order from public.lab_orders where id = p_order_id for update;
  if v_order.id is null or public.lab_order_side(p_order_id) is distinct from p_side then
    raise exception 'Naloga ni mogoče najti.' using errcode = '42501';
  end if;
  if not (v_order.status = any(p_from)) then
    raise exception 'Tega pri nalogu v tem stanju ni mogoče narediti.' using errcode = '42501';
  end if;
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set
    status = coalesce(p_to, status),
    due_at = coalesce(p_due, due_at),
    accepted_at = case when p_to = 'accepted' and accepted_at is null then now() else accepted_at end,
    received_at = case when p_to = 'received' then now() else received_at end,
    cancelled_at = case when p_to = 'cancelled' then now() else cancelled_at end
  where id = p_order_id
  returning * into v_order;
  perform set_config('app.lab_order_action', 'off', true);
  perform public._lab_order_event(v_order, p_side, p_kind, p_body, p_due);
  return v_order;
end;
$$;
revoke all on function public._lab_order_step(uuid, text, text[], text, text, text, timestamptz) from public, anon, authenticated;

-- Practice: send a draft. Needs a connected lab, at least one line and a due date.
create or replace function public.send_lab_order(p_order_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
  v_lab_practice uuid;
begin
  select * into v_order from public.lab_orders where id = p_order_id for update;
  if v_order.id is null or public.lab_order_side(p_order_id) is distinct from 'clinic' then
    raise exception 'Naloga ni mogoče najti.' using errcode = '42501';
  end if;
  if v_order.status <> 'draft' then raise exception 'Nalog je že poslan.' using errcode = '42501'; end if;
  select lab_practice_id into v_lab_practice from public.labs where id = v_order.lab_id and archived_at is null;
  if v_lab_practice is null then
    raise exception 'Laboratorij še nima računa v aplikaciji — povabite ga ali nalog natisnite.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.lab_order_items where order_id = p_order_id) then
    raise exception 'Vpišite vsaj eno delo.' using errcode = 'P0001';
  end if;
  if v_order.due_at is null then raise exception 'Vpišite rok.' using errcode = 'P0001'; end if;
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set status = 'sent', sent_at = now(), lab_practice_id = v_lab_practice
   where id = p_order_id returning * into v_order;
  perform set_config('app.lab_order_action', 'off', true);
  perform public._lab_order_event(v_order, 'clinic', 'sent', null, v_order.due_at);
end;
$$;
revoke all on function public.send_lab_order(uuid) from public, anon;
grant execute on function public.send_lab_order(uuid) to authenticated;

-- Lab: accept (optionally with another due date — the practice sees it).
create or replace function public.accept_lab_order(p_order_id uuid, p_due_at timestamptz, p_note text)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  select public._lab_order_step(p_order_id, 'lab', array['sent'], 'accepted', 'accepted', p_note, p_due_at);
$$;
revoke all on function public.accept_lab_order(uuid, timestamptz, text) from public, anon;
grant execute on function public.accept_lab_order(uuid, timestamptz, text) to authenticated;

-- Lab: its own work order number (while working).
create or replace function public.set_lab_work_order(p_order_id uuid, p_work_order text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if public.lab_order_side(p_order_id) is distinct from 'lab' then
    raise exception 'Naloga ni mogoče najti.' using errcode = '42501';
  end if;
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set lab_work_order = left(nullif(trim(p_work_order), ''), 60)
   where id = p_order_id and status in ('sent', 'accepted', 'tryin');
  if not found then raise exception 'Nalog je zaključen.' using errcode = '42501'; end if;
  perform set_config('app.lab_order_action', 'off', true);
end;
$$;
revoke all on function public.set_lab_work_order(uuid, text) from public, anon;
grant execute on function public.set_lab_work_order(uuid, text) to authenticated;

-- Lab → practice for a try-in; practice → lab again with a note / new date.
create or replace function public.lab_order_to_tryin(p_order_id uuid, p_note text)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  select public._lab_order_step(p_order_id, 'lab', array['accepted'], 'tryin', 'tryin', p_note, null);
$$;
revoke all on function public.lab_order_to_tryin(uuid, text) from public, anon;
grant execute on function public.lab_order_to_tryin(uuid, text) to authenticated;

create or replace function public.lab_order_return(p_order_id uuid, p_note text, p_due_at timestamptz)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  select public._lab_order_step(p_order_id, 'clinic', array['tryin'], 'accepted', 'returned', p_note, p_due_at);
$$;
revoke all on function public.lab_order_return(uuid, text, timestamptz) from public, anon;
grant execute on function public.lab_order_return(uuid, text, timestamptz) to authenticated;

-- Practice: a new due date while the lab works (the lab sees it as an event).
create or replace function public.change_lab_order_due(p_order_id uuid, p_due_at timestamptz, p_note text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_side text := public.lab_order_side(p_order_id);
begin
  if v_side is null then raise exception 'Naloga ni mogoče najti.' using errcode = '42501'; end if;
  if p_due_at is null then raise exception 'Vpišite rok.' using errcode = 'P0001'; end if;
  perform public._lab_order_step(p_order_id, v_side, array['sent', 'accepted', 'tryin'], null, 'due_changed', p_note, p_due_at);
end;
$$;
revoke all on function public.change_lab_order_due(uuid, timestamptz, text) from public, anon;
grant execute on function public.change_lab_order_due(uuid, timestamptz, text) to authenticated;

-- Practice: the finished work arrived (scan of the box label or a button).
create or replace function public.receive_lab_order(p_order_id uuid)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  select public._lab_order_step(p_order_id, 'clinic', array['completed'], 'received', 'received', null, null);
$$;
revoke all on function public.receive_lab_order(uuid) from public, anon;
grant execute on function public.receive_lab_order(uuid) to authenticated;

-- Practice: fitted on the patient in a visit (MDR record on the patient).
create or replace function public.fit_lab_order(p_order_id uuid, p_visit_id uuid, p_teeth text[])
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_link public.lab_order_patients%rowtype;
begin
  select * into v_link from public.lab_order_patients where order_id = p_order_id;
  if v_link.order_id is null or v_link.practice_id <> public.current_practice_id() then
    raise exception 'Naloga ni mogoče najti.' using errcode = '42501';
  end if;
  if p_visit_id is not null and not exists (
    select 1 from public.visits where id = p_visit_id and patient_id = v_link.patient_id
  ) then
    raise exception 'Obiska ni mogoče najti.' using errcode = '42501';
  end if;
  if not public.valid_lab_teeth(coalesce(p_teeth, '{}')) then
    raise exception 'Napačni zobje.' using errcode = 'P0001';
  end if;
  perform public._lab_order_step(p_order_id, 'clinic', array['completed', 'received'], 'fitted', 'fitted', null, null);
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set fitted_at = now() where id = p_order_id;
  perform set_config('app.lab_order_action', 'off', true);
  update public.lab_order_patients
     set fitted_visit_id = p_visit_id, fitted_teeth = coalesce(p_teeth, '{}'),
         fitted_by_name = public.current_user_display_name()
   where order_id = p_order_id;
end;
$$;
revoke all on function public.fit_lab_order(uuid, uuid, text[]) from public, anon;
grant execute on function public.fit_lab_order(uuid, uuid, text[]) to authenticated;

-- Practice: cancel before the lab finished (the lab sees why).
create or replace function public.cancel_lab_order(p_order_id uuid, p_reason text)
returns void
language sql security definer set search_path = public, pg_temp
as $$
  select public._lab_order_step(p_order_id, 'clinic', array['sent', 'accepted', 'tryin'], 'cancelled', 'cancelled', p_reason, null);
$$;
revoke all on function public.cancel_lab_order(uuid, text) from public, anon;
grant execute on function public.cancel_lab_order(uuid, text) to authenticated;

-- Either side: a message (not on a draft — the lab can't see it yet).
create or replace function public.add_lab_order_message(p_order_id uuid, p_body text)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
  v_side text := public.lab_order_side(p_order_id);
begin
  if v_side is null then raise exception 'Naloga ni mogoče najti.' using errcode = '42501'; end if;
  if nullif(trim(p_body), '') is null then raise exception 'Sporočilo je prazno.' using errcode = 'P0001'; end if;
  select * into v_order from public.lab_orders where id = p_order_id;
  if v_order.status = 'draft' then raise exception 'Nalog še ni poslan.' using errcode = 'P0001'; end if;
  perform public._lab_order_event(v_order, v_side, 'message', left(p_body, 4000), null);
end;
$$;
revoke all on function public.add_lab_order_message(uuid, text) from public, anon;
grant execute on function public.add_lab_order_message(uuid, text) to authenticated;

-- lab-statement Edge Function (service role): a verified signed statement
-- completes the order.
create or replace function public.complete_lab_order(p_order_id uuid, p_statement_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  v_order public.lab_orders%rowtype;
begin
  select * into v_order from public.lab_orders where id = p_order_id for update;
  if v_order.status not in ('accepted', 'tryin') then
    raise exception 'Nalog ni v delu.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.lab_statements
                  where id = p_statement_id and order_id = p_order_id and verified_at is not null) then
    raise exception 'Izjava ni podpisana.' using errcode = 'P0001';
  end if;
  perform set_config('app.lab_order_action', 'on', true);
  update public.lab_orders set status = 'completed', completed_at = now() where id = p_order_id returning * into v_order;
  perform set_config('app.lab_order_action', 'off', true);
  perform public._lab_order_event(v_order, 'lab', 'completed', null, null);
end;
$$;
revoke all on function public.complete_lab_order(uuid, uuid) from public, anon, authenticated;
grant execute on function public.complete_lab_order(uuid, uuid) to service_role;

-- lab-invite Edge Function (service role): link a lab row to an existing lab tenant.
create or replace function public.link_lab(p_lab_id uuid, p_lab_practice_id uuid)
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not exists (select 1 from public.practices where id = p_lab_practice_id and kind = 'lab') then
    raise exception 'To ni laboratorij.' using errcode = 'P0001';
  end if;
  perform set_config('app.lab_link', 'on', true);
  update public.labs set lab_practice_id = p_lab_practice_id, invited_at = coalesce(invited_at, now()) where id = p_lab_id;
  perform set_config('app.lab_link', 'off', true);
end;
$$;
revoke all on function public.link_lab(uuid, uuid) from public, anon, authenticated;
grant execute on function public.link_lab(uuid, uuid) to service_role;

-- ---------------------------------------------------------------- Signup
-- 036's version, plus: a pending LAB invitation creates a lab tenant (kind
-- 'lab', no price-list categories / aftercare topics), fills its details from
-- the practice's lab row and links that row to it.
create or replace function public.handle_new_user_practice()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  new_practice_id uuid;
  practice_name text;
  inv public.practice_invitations;
  lab_inv public.lab_invitations;
  v_lab public.labs;
begin
  select * into inv from public.practice_invitations
  where email = lower(trim(new.email)) and linked_at is null
  order by created_at desc
  limit 1;
  if inv.id is not null then
    insert into practice_members (practice_id, user_id, role) values (inv.practice_id, new.id, inv.role)
      on conflict do nothing;
    update public.practice_invitations set linked_at = now(), user_id = new.id where id = inv.id;
    if nullif(trim(inv.full_name), '') is not null then
      insert into public.user_profiles (user_id, practice_id, full_name)
      values (new.id, inv.practice_id, trim(inv.full_name))
      on conflict (user_id) do nothing;
    end if;
    return new;
  end if;

  select * into lab_inv from public.lab_invitations
  where email = lower(trim(new.email)) and linked_at is null
  order by created_at desc
  limit 1;
  if lab_inv.id is not null then
    select * into v_lab from public.labs where id = lab_inv.lab_id;
    insert into practices (name, kind) values (left(coalesce(nullif(trim(v_lab.name), ''), 'Laboratorij'), 200), 'lab')
      returning id into new_practice_id;
    insert into practice_members (practice_id, user_id, role) values (new_practice_id, new.id, 'owner');
    insert into public.lab_settings (practice_id, legal_name, address, registration_no)
    values (new_practice_id, v_lab.name, v_lab.address, v_lab.registration_no);
    if nullif(trim(lab_inv.full_name), '') is not null then
      insert into public.user_profiles (user_id, practice_id, full_name)
      values (new.id, new_practice_id, trim(lab_inv.full_name))
      on conflict (user_id) do nothing;
    end if;
    perform set_config('app.lab_link', 'on', true);
    update public.labs set lab_practice_id = new_practice_id where id = lab_inv.lab_id and lab_practice_id is null;
    perform set_config('app.lab_link', 'off', true);
    update public.lab_invitations set linked_at = now(), user_id = new.id where id = lab_inv.id;
    return new;
  end if;

  practice_name := coalesce(nullif(trim(new.raw_user_meta_data->>'practice_name'), ''), 'New practice');
  practice_name := left(practice_name, 200);
  insert into practices (name) values (practice_name) returning id into new_practice_id;
  insert into practice_members (practice_id, user_id, role) values (new_practice_id, new.id, 'owner');
  perform public.seed_default_service_categories(new_practice_id);
  perform public.seed_default_aftercare_topics(new_practice_id);
  return new;
end;
$$;

commit;
