-- Reports (roadmap items 11 + 12, Gregor 2026-12-22): accounting export,
-- dentist commissions and a KPI overview on the new "Poročila" page (owners).
--
-- - invoices.therapist_id ("Izvajalec"): which team member the invoice's work
--   counts for. Internal only — not printed, not part of the invoice's legal
--   content — so it may still be corrected after issue (guard_invoice now
--   leaves it out of the "issued = frozen" comparison). Filled in on insert
--   from the appointment's therapist, else the patient's chosen therapist;
--   existing invoices are filled the same way.
-- - therapist_commissions: each team member's commission rate (% of the net
--   value of SERVICES, articles for sale excluded). Owners only — read too.
begin;

alter table public.invoices
  add column if not exists therapist_id uuid references public.therapists(id) on delete set null;
create index if not exists invoices_therapist_idx on public.invoices(therapist_id);

-- Issued invoices stay frozen except paid_at / cancelled_at and the internal
-- therapist_id (same function as before, one more key left out).
create or replace function public.guard_invoice()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'issued' then raise exception 'invoice_issued_immutable'; end if;
    return old;
  end if;

  if public.invoice_issuing_in_progress() then return new; end if;

  if tg_op = 'INSERT' then
    if new.status <> 'draft' or new.kind <> 'invoice' or new.original_invoice_id is not null
       or new.number is not null or new.sequence_number is not null or new.issued_at is not null
       or new.paid_at is not null or new.cancelled_at is not null then
      raise exception 'invoice_must_start_as_draft';
    end if;
    return new;
  end if;

  -- UPDATE
  if old.status = 'issued' then
    if (to_jsonb(new) - 'paid_at' - 'cancelled_at' - 'therapist_id')
       is distinct from (to_jsonb(old) - 'paid_at' - 'cancelled_at' - 'therapist_id') then
      raise exception 'invoice_issued_immutable';
    end if;
    if old.cancelled_at is not null and new.cancelled_at is distinct from old.cancelled_at then
      raise exception 'invoice_issued_immutable';
    end if;
    if old.cancelled_at is null and new.cancelled_at is not null then
      raise exception 'use_cancel_invoice';
    end if;
    return new;
  end if;

  -- A draft stays a draft with no number until issue_invoice() runs.
  if new.status <> 'draft' or new.kind is distinct from old.kind
     or new.original_invoice_id is distinct from old.original_invoice_id
     or new.number is not null or new.sequence_number is not null or new.issued_at is not null
     or new.paid_at is not null or new.cancelled_at is not null then
    raise exception 'use_issue_invoice';
  end if;
  return new;
end;
$$;

-- Default and integrity: the therapist must belong to the invoice's practice;
-- empty on insert → the appointment's therapist, else the patient's, else the
-- original invoice's (a credit note).
create or replace function public.prepare_invoice_therapist()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'INSERT' and new.therapist_id is null then
    if new.appointment_id is not null then
      select therapist_id into new.therapist_id from public.appointments where id = new.appointment_id;
    end if;
    if new.therapist_id is null and new.original_invoice_id is not null then
      select therapist_id into new.therapist_id from public.invoices where id = new.original_invoice_id;
    end if;
    if new.therapist_id is null and new.patient_id is not null then
      select assigned_therapist_id into new.therapist_id from public.patients where id = new.patient_id;
    end if;
  end if;
  if new.therapist_id is not null and not exists (
    select 1 from public.therapists where id = new.therapist_id and practice_id = new.practice_id
  ) then
    if tg_op = 'INSERT' then
      new.therapist_id := null; -- a default that doesn't fit is simply left empty
    else
      raise exception 'Izvajalec ne pripada tej ordinaciji.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;
-- BEFORE triggers run in name order: "zz_" runs after set_invoice_practice_id
-- has stamped practice_id (and before zzz_invoice_anonymous_buyer).
create trigger zz_prepare_invoice_therapist
  before insert or update of therapist_id on public.invoices
  for each row execute function public.prepare_invoice_therapist();

-- Existing invoices: appointment's therapist, else the patient's. This touches
-- issued ones too, so the guard and audit triggers are off for these two
-- statements (as in migration 065).
alter table public.invoices disable trigger user;
update public.invoices i
   set therapist_id = coalesce(
         (select a.therapist_id from public.appointments a where a.id = i.appointment_id),
         (select p.assigned_therapist_id from public.patients p where p.id = i.patient_id)
       )
 where i.therapist_id is null and i.original_invoice_id is null;
update public.invoices c
   set therapist_id = o.therapist_id
  from public.invoices o
 where c.original_invoice_id = o.id and c.therapist_id is null and o.therapist_id is not null;
alter table public.invoices enable trigger user;

-- ------------------------------------------------------------ commissions
create table public.therapist_commissions (
  therapist_id uuid primary key references public.therapists(id) on delete cascade,
  practice_id uuid not null references public.practices(id),
  percent numeric(5,2) not null check (percent between 0 and 100),
  updated_at timestamptz not null default now()
);
alter table public.therapist_commissions enable row level security;
create policy therapist_commissions_select on public.therapist_commissions for select
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_commissions_insert on public.therapist_commissions for insert
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_commissions_update on public.therapist_commissions for update
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner')
  with check (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');
create policy therapist_commissions_delete on public.therapist_commissions for delete
  using (practice_id = public.current_practice_id() and public.current_practice_role() = 'owner');

create or replace function public.check_therapist_commission()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not exists (select 1 from public.therapists where id = new.therapist_id and practice_id = new.practice_id) then
    raise exception 'Član ekipe ne pripada tej ordinaciji.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger check_therapist_commission_trigger
  before insert or update on public.therapist_commissions
  for each row execute function public.check_therapist_commission();

commit;
