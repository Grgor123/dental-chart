-- 065: Izdajatelji — several issuers (legal entities) in one practice.
--
-- A practice can issue invoices as more than one legal entity, e.g. a dental
-- s.p. for treatment and a zavod that sells oral-care products. Each issuer
-- has its own details (name, tax number, IBAN, logo …), allowed payment
-- methods, invoice numbering and price-list items. Patients, calendar, chart
-- and users stay shared by the whole practice.
--
--   issuers                    one row per issuer; exactly one is the default
--   invoices.issuer_id         who issues it (default issuer when not given)
--   services.issuer_id         who sells it (default issuer when not given)
--   issuer_invoice_sequences   gapless numbering per issuer + premise + year
--   furs_premises.issuer_id    which issuer a registered premise belongs to
--
-- Compatibility (Monika's version on main shares this database): the old
-- invoice_settings row stays and is kept in sync with the DEFAULT issuer in
-- both directions, so code that still reads or saves invoice_settings keeps
-- working. invoice_settings also keeps the practice-wide print settings
-- (default print format, receipt width) and the ZZZS switches.
--
-- Existing data: each practice's invoice_settings row becomes its default
-- issuer; all existing invoices, services, numbering and premises are
-- assigned to it. Nothing about an issued invoice changes.
--
-- Additive.
begin;

-- ---------------------------------------------------------------- Issuers
create table public.issuers (
  id uuid primary key default gen_random_uuid(),
  practice_id uuid not null references public.practices(id),
  short_name text check (short_name is null or length(trim(short_name)) between 1 and 60),
  legal_name text,
  address text,
  postal_code text,
  city text,
  tax_number text,
  registration_number text,
  vat_payer boolean not null default true,
  iban text,
  bank_name text,
  premise_code text not null default 'P1',
  device_code text not null default 'B1',
  vat_exempt_note text not null default 'Oproščeno plačila DDV po 2. točki 1. odstavka 42. člena ZDDV-1.',
  payment_due_days integer not null default 8 check (payment_due_days between 0 and 365),
  footer_note text,
  phone text,
  email text,
  website text,
  show_phone boolean not null default true,
  show_email boolean not null default true,
  show_website boolean not null default true,
  logo_data_url text check (logo_data_url is null or length(logo_data_url) <= 700000),
  -- Which payment methods this issuer accepts; the default is preselected.
  payment_methods text[] not null default array['cash', 'card', 'transfer']
    check (cardinality(payment_methods) >= 1 and payment_methods <@ array['cash', 'card', 'transfer']),
  default_payment_method text not null default 'cash'
    check (default_payment_method in ('cash', 'card', 'transfer')),
  is_default boolean not null default false,
  archived_at timestamptz,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (default_payment_method = any (payment_methods)),
  check (not (is_default and archived_at is not null))
);
create index issuers_practice_id_idx on public.issuers(practice_id);
create unique index issuers_one_default_idx on public.issuers(practice_id) where is_default;

-- The default flag only moves through set_default_issuer(); the first issuer
-- of a practice becomes the default by itself.
create or replace function public.prepare_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(current_setting('app.issuer_default_change', true), '') <> 'on' then
    if tg_op = 'INSERT' then
      new.is_default := not exists (select 1 from public.issuers where practice_id = new.practice_id and is_default);
    else
      new.is_default := old.is_default;
    end if;
  end if;
  if tg_op = 'UPDATE' and new.practice_id <> old.practice_id then
    raise exception 'issuer_practice_immutable' using errcode = '42501';
  end if;
  if new.is_default and new.archived_at is not null then
    raise exception 'issuer_default_cannot_be_archived' using errcode = '22023';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger prepare_issuer_trigger
  before insert or update on public.issuers
  for each row execute function public.prepare_issuer();

alter table public.issuers enable row level security;
create policy issuers_select on public.issuers for select
  using (practice_id = public.current_practice_id());
create policy issuers_insert on public.issuers for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy issuers_update on public.issuers for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy issuers_delete on public.issuers for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner' and not is_default);

create or replace function public.set_default_issuer(p_issuer_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.issuers;
begin
  select * into v from public.issuers where id = p_issuer_id and practice_id = public.current_practice_id() for update;
  if v.id is null then raise exception 'issuer_not_found' using errcode = '42501'; end if;
  if public.current_practice_role() is distinct from 'owner' then raise exception 'owner_only' using errcode = '42501'; end if;
  if v.archived_at is not null then raise exception 'issuer_archived' using errcode = '22023'; end if;
  perform set_config('app.issuer_default_change', 'on', true);
  update public.issuers set is_default = false where practice_id = v.practice_id and is_default and id <> v.id;
  update public.issuers set is_default = true where id = v.id;
  perform set_config('app.issuer_default_change', 'off', true);
end;
$$;
revoke all on function public.set_default_issuer(uuid) from public;
grant execute on function public.set_default_issuer(uuid) to authenticated;

-- ---------------------------------------------------------------- invoice_settings ⇄ default issuer
-- issuers → invoice_settings (for code that still reads invoice_settings).
create or replace function public.mirror_default_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(current_setting('app.issuer_sync', true), '') = 'on' or not new.is_default then
    return null;
  end if;
  perform set_config('app.issuer_sync', 'on', true);
  insert into public.invoice_settings (
    practice_id, legal_name, address, postal_code, city, tax_number, registration_number, vat_payer, iban, bank_name,
    premise_code, device_code, vat_exempt_note, payment_due_days, footer_note, phone, email, website,
    show_phone, show_email, show_website, logo_data_url, updated_at
  ) values (
    new.practice_id, new.legal_name, new.address, new.postal_code, new.city, new.tax_number, new.registration_number,
    new.vat_payer, new.iban, new.bank_name, new.premise_code, new.device_code, new.vat_exempt_note, new.payment_due_days,
    new.footer_note, new.phone, new.email, new.website, new.show_phone, new.show_email, new.show_website,
    new.logo_data_url, now()
  )
  on conflict (practice_id) do update set
    legal_name = excluded.legal_name, address = excluded.address, postal_code = excluded.postal_code,
    city = excluded.city, tax_number = excluded.tax_number, registration_number = excluded.registration_number,
    vat_payer = excluded.vat_payer, iban = excluded.iban, bank_name = excluded.bank_name,
    premise_code = excluded.premise_code, device_code = excluded.device_code,
    vat_exempt_note = excluded.vat_exempt_note, payment_due_days = excluded.payment_due_days,
    footer_note = excluded.footer_note, phone = excluded.phone, email = excluded.email, website = excluded.website,
    show_phone = excluded.show_phone, show_email = excluded.show_email, show_website = excluded.show_website,
    logo_data_url = excluded.logo_data_url, updated_at = now();
  perform set_config('app.issuer_sync', 'off', true);
  return null;
end;
$$;
create trigger mirror_default_issuer_trigger
  after insert or update on public.issuers
  for each row execute function public.mirror_default_issuer();

-- invoice_settings → default issuer (an older app version saving its settings).
create or replace function public.sync_settings_to_default_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if coalesce(current_setting('app.issuer_sync', true), '') = 'on' then
    return null;
  end if;
  perform set_config('app.issuer_sync', 'on', true);
  update public.issuers set
    legal_name = new.legal_name, address = new.address, postal_code = new.postal_code, city = new.city,
    tax_number = new.tax_number, registration_number = new.registration_number, vat_payer = new.vat_payer,
    iban = new.iban, bank_name = new.bank_name, premise_code = new.premise_code, device_code = new.device_code,
    vat_exempt_note = new.vat_exempt_note, payment_due_days = new.payment_due_days, footer_note = new.footer_note,
    phone = new.phone, email = new.email, website = new.website, show_phone = new.show_phone,
    show_email = new.show_email, show_website = new.show_website, logo_data_url = new.logo_data_url
  where practice_id = new.practice_id and is_default;
  if not found then
    insert into public.issuers (
      practice_id, legal_name, address, postal_code, city, tax_number, registration_number, vat_payer, iban, bank_name,
      premise_code, device_code, vat_exempt_note, payment_due_days, footer_note, phone, email, website,
      show_phone, show_email, show_website, logo_data_url
    ) values (
      new.practice_id, new.legal_name, new.address, new.postal_code, new.city, new.tax_number, new.registration_number,
      new.vat_payer, new.iban, new.bank_name, new.premise_code, new.device_code, new.vat_exempt_note,
      new.payment_due_days, new.footer_note, new.phone, new.email, new.website, new.show_phone, new.show_email,
      new.show_website, new.logo_data_url
    );
  end if;
  perform set_config('app.issuer_sync', 'off', true);
  return null;
end;
$$;
create trigger sync_settings_to_default_issuer_trigger
  after insert or update on public.invoice_settings
  for each row execute function public.sync_settings_to_default_issuer();

-- Existing settings → each practice's default issuer.
insert into public.issuers (
  practice_id, legal_name, address, postal_code, city, tax_number, registration_number, vat_payer, iban, bank_name,
  premise_code, device_code, vat_exempt_note, payment_due_days, footer_note, phone, email, website,
  show_phone, show_email, show_website, logo_data_url
)
select practice_id, legal_name, address, postal_code, city, tax_number, registration_number, vat_payer, iban, bank_name,
       premise_code, device_code, vat_exempt_note, payment_due_days, footer_note, phone, email, website,
       show_phone, show_email, show_website, logo_data_url
from public.invoice_settings;

-- ---------------------------------------------------------------- Invoices
alter table public.invoices add column issuer_id uuid references public.issuers(id);
create index invoices_issuer_id_idx on public.invoices(issuer_id);

-- Assigning existing invoices touches issued ones too, so the guard and audit
-- triggers are switched off for this one statement.
alter table public.invoices disable trigger user;
update public.invoices i set issuer_id = x.id
  from public.issuers x
 where x.practice_id = i.practice_id and x.is_default and i.issuer_id is null;
alter table public.invoices enable trigger user;

-- Numbers are unique per issuer now (two issuers may both use P1-B1).
drop index if exists public.invoices_number_idx;
create unique index invoices_issuer_number_idx
  on public.invoices(issuer_id, premise_code, year, sequence_number) where sequence_number is not null;

-- No issuer given → the practice's default. A draft may move to another
-- (active) issuer of the same practice; an issued invoice can't (guard_invoice).
-- A new draft starts with its issuer's default payment method; a draft moved
-- to another issuer gets that one's default when its own isn't accepted.
create or replace function public.set_invoice_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v public.issuers;
begin
  if new.issuer_id is null then
    select id into new.issuer_id from public.issuers where practice_id = new.practice_id and is_default;
  elsif tg_op = 'INSERT' or new.issuer_id is distinct from old.issuer_id then
    if not exists (
      select 1 from public.issuers
       where id = new.issuer_id and practice_id = new.practice_id
         and (archived_at is null or public.invoice_issuing_in_progress())
    ) then
      raise exception 'issuer_not_in_practice' using errcode = '42501';
    end if;
  end if;
  if new.status = 'draft' and new.kind = 'invoice' and new.issuer_id is not null
     and (tg_op = 'INSERT' or new.issuer_id is distinct from old.issuer_id) then
    select * into v from public.issuers where id = new.issuer_id;
    if tg_op = 'INSERT' or not (new.payment_method = any (v.payment_methods)) then
      new.payment_method := v.default_payment_method;
    end if;
  end if;
  return new;
end;
$$;
create trigger zz_set_invoice_issuer_trigger
  before insert or update of issuer_id, practice_id on public.invoices
  for each row execute function public.set_invoice_issuer();

-- ---------------------------------------------------------------- Price list
alter table public.services add column issuer_id uuid references public.issuers(id);
create index services_issuer_id_idx on public.services(issuer_id);
update public.services s set issuer_id = x.id
  from public.issuers x
 where x.practice_id = s.practice_id and x.is_default and s.issuer_id is null;

create or replace function public.set_service_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.issuer_id is null then
    select id into new.issuer_id from public.issuers where practice_id = new.practice_id and is_default;
  elsif not exists (select 1 from public.issuers where id = new.issuer_id and practice_id = new.practice_id) then
    raise exception 'issuer_not_in_practice' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger set_service_issuer_trigger
  before insert or update of issuer_id on public.services
  for each row execute function public.set_service_issuer();

-- A line from the price list must belong to the invoice's issuer.
create or replace function public.check_invoice_line_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_service_issuer uuid;
  v_invoice_issuer uuid;
begin
  if new.service_id is null then return new; end if;
  select issuer_id into v_service_issuer from public.services where id = new.service_id;
  select issuer_id into v_invoice_issuer from public.invoices where id = new.invoice_id;
  if v_service_issuer is not null and v_invoice_issuer is not null and v_service_issuer <> v_invoice_issuer then
    raise exception 'invoice_line_wrong_issuer' using errcode = '22023';
  end if;
  return new;
end;
$$;
create trigger z_check_invoice_line_issuer_trigger
  before insert or update of service_id, invoice_id on public.invoice_lines
  for each row execute function public.check_invoice_line_issuer();

-- ---------------------------------------------------------------- Numbering
-- RLS on, no policies: only the issuing function touches it.
create table public.issuer_invoice_sequences (
  issuer_id uuid not null references public.issuers(id),
  premise_code text not null,
  year integer not null,
  last_number integer not null,
  primary key (issuer_id, premise_code, year)
);
alter table public.issuer_invoice_sequences enable row level security;

insert into public.issuer_invoice_sequences (issuer_id, premise_code, year, last_number)
select x.id, s.premise_code, s.year, s.last_number
  from public.invoice_sequences s
  join public.issuers x on x.practice_id = s.practice_id and x.is_default;

-- ---------------------------------------------------------------- FURS premises
alter table public.furs_premises add column issuer_id uuid references public.issuers(id);
update public.furs_premises f set issuer_id = x.id
  from public.issuers x
 where x.practice_id = f.practice_id and x.is_default and f.issuer_id is null;

create or replace function public.set_furs_premise_issuer()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.issuer_id is null then
    select id into new.issuer_id from public.issuers where practice_id = new.practice_id and is_default;
  end if;
  return new;
end;
$$;
create trigger set_furs_premise_issuer_trigger
  before insert or update on public.furs_premises
  for each row execute function public.set_furs_premise_issuer();

-- ---------------------------------------------------------------- Issuing
create or replace function public.issue_invoice_internal(p_invoice_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  inv public.invoices;
  s public.issuers;
  p public.patients;
  v_now timestamptz := now();
  v_year integer;
  v_number integer;
  v_total numeric(12,2);
  v_breakdown jsonb;
begin
  select * into inv from public.invoices where id = p_invoice_id for update;
  if inv.id is null then raise exception 'invoice_not_found'; end if;
  if inv.status <> 'draft' then raise exception 'invoice_not_draft'; end if;
  if not exists (select 1 from public.invoice_lines where invoice_id = inv.id) then
    raise exception 'invoice_no_lines';
  end if;

  select * into s from public.issuers
   where id = coalesce(inv.issuer_id, (select id from public.issuers where practice_id = inv.practice_id and is_default))
     and practice_id = inv.practice_id;
  if s.id is null or coalesce(trim(s.legal_name), '') = '' or coalesce(trim(s.tax_number), '') = '' then
    raise exception 'invoice_settings_incomplete';
  end if;
  if inv.kind = 'invoice' and not (inv.payment_method = any (s.payment_methods)) then
    raise exception 'payment_method_not_allowed';
  end if;
  if exists (
    select 1 from public.invoice_lines l join public.services sv on sv.id = l.service_id
     where l.invoice_id = inv.id and sv.issuer_id is not null and sv.issuer_id <> s.id
  ) then
    raise exception 'invoice_line_wrong_issuer';
  end if;
  select * into p from public.patients where id = inv.patient_id;
  -- A payer must be known: entered on the draft, or the linked patient.
  if coalesce(trim(inv.buyer ->> 'name'), '') = '' and p.id is null then
    raise exception 'invoice_no_buyer';
  end if;

  perform set_config('app.invoice_issuing', 'on', true);

  -- Gapless per issuer: the upsert takes a row lock, so two invoices issued at
  -- the same moment on two computers queue up rather than share a number.
  v_year := extract(year from (v_now at time zone 'Europe/Ljubljana'))::integer;
  insert into public.issuer_invoice_sequences (issuer_id, premise_code, year, last_number)
  values (s.id, s.premise_code, v_year, 1)
  on conflict (issuer_id, premise_code, year)
    do update set last_number = public.issuer_invoice_sequences.last_number + 1
  returning last_number into v_number;

  -- Totals from the lines (line_total_eur is already server-computed).
  -- Prices include VAT: vat = gross * rate / (100 + rate).
  select coalesce(sum(line_total_eur), 0) into v_total from public.invoice_lines where invoice_id = inv.id;
  select coalesce(jsonb_agg(jsonb_build_object('rate', rate, 'gross', gross, 'vat', vat, 'net', gross - vat) order by rate), '[]'::jsonb)
    into v_breakdown
  from (
    select vat_rate as rate, sum(line_total_eur) as gross,
           round(sum(line_total_eur) * vat_rate / (100 + vat_rate), 2) as vat
    from public.invoice_lines where invoice_id = inv.id group by vat_rate
  ) g;

  update public.invoices set
    status = 'issued',
    issuer_id = s.id,
    premise_code = s.premise_code,
    device_code = s.device_code,
    year = v_year,
    sequence_number = v_number,
    number = s.premise_code || '-' || s.device_code || '-' || v_number,
    issued_at = v_now,
    issued_by = auth.uid(),
    issued_by_email = auth.jwt() ->> 'email',
    due_date = case when inv.payment_method = 'transfer'
                    then (v_now at time zone 'Europe/Ljubljana')::date + s.payment_due_days end,
    -- Cash/card are settled on the spot; so is a credit note.
    paid_at = case when inv.payment_method in ('cash','card') or inv.kind = 'credit_note' then v_now end,
    -- The logo is left out of the snapshot (it's an image, and copying it into
    -- every invoice row would bloat the table); prints use the issuer's
    -- current logo.
    issuer = to_jsonb(s) - 'id' - 'practice_id' - 'created_at' - 'updated_at' - 'logo_data_url'
             - 'payment_methods' - 'default_payment_method' - 'is_default' - 'archived_at' - 'sort_order',
    buyer = coalesce(inv.buyer, jsonb_build_object(
      'name', trim(p.first_name || ' ' || p.last_name),
      'address', p.address,
      'postal_code', p.postal_code,
      'city', p.city,
      'tax_number', nullif(trim(inv.buyer_tax_number), ''))),
    total_eur = v_total,
    vat_breakdown = v_breakdown
  where id = inv.id;

  perform set_config('app.invoice_issuing', 'off', true);
end;
$$;
revoke execute on function public.issue_invoice_internal(uuid) from public, anon, authenticated;

-- A credit note is issued by the same issuer as the invoice it cancels.
create or replace function public.cancel_invoice(p_invoice_id uuid)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  orig public.invoices;
  v_new uuid;
begin
  select * into orig from public.invoices
  where id = p_invoice_id and practice_id = public.current_practice_id()
  for update;
  if orig.id is null then raise exception 'invoice_not_found'; end if;
  if orig.status <> 'issued' or orig.kind <> 'invoice' then raise exception 'invoice_not_cancellable'; end if;
  if orig.cancelled_at is not null then raise exception 'invoice_already_cancelled'; end if;

  perform set_config('app.invoice_issuing', 'on', true);

  insert into public.invoices (practice_id, patient_id, appointment_id, kind, original_invoice_id, service_date, payment_method, buyer, note, issuer_id)
  values (orig.practice_id, orig.patient_id, orig.appointment_id, 'credit_note', orig.id, orig.service_date, orig.payment_method, orig.buyer,
          'Storno računa ' || orig.number, orig.issuer_id)
  returning id into v_new;

  insert into public.invoice_lines (invoice_id, position, service_id, code, name, unit, vat_rate, tooth_fdi, quantity, unit_price_eur, discount_percent, performed_service_id)
  select v_new, position, service_id, code, name, unit, vat_rate, tooth_fdi, -quantity, unit_price_eur, discount_percent, performed_service_id
  from public.invoice_lines where invoice_id = orig.id;

  perform public.issue_invoice_internal(v_new);

  perform set_config('app.invoice_issuing', 'on', true);
  update public.invoices set cancelled_at = now() where id = orig.id;
  perform set_config('app.invoice_issuing', 'off', true);
  return v_new;
end;
$$;
revoke execute on function public.cancel_invoice(uuid) from public, anon;
grant execute on function public.cancel_invoice(uuid) to authenticated;

commit;
